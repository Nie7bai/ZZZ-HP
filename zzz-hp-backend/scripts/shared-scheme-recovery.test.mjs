import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import pool from '../src/config/db.js'
import {
  buildSharedSchemeRows, importSharedSchemes, listSharedSchemes, listAdminSharedSchemes,
  readSharedSchemeRecovery, updateSharedScheme,
} from '../src/services/sharedSchemeService.js'

const good = (name) => ({ id: 's:/' + name, name, teamSlots: [], slots: [], panelState: {} })
const bad = { ...good('B'), teamSlots: 'malformed',
  slots: [{ prepared: [{ skillGroupId: 'group-b' }], flow: [] }], retainedOriginal: { bytes: '123' } }
const bSkill = { id: 'skill-b', name: '自建招式' }
const bGroup = { id: 'group-b', members: [{ skillId: 'skill-b' }] }
const recoveredDeps = { customSkills: [bSkill], skillGroups: [bGroup], referencedSkillIds: ['skill-b'], referencedGroupIds: ['group-b'] }
const pack = (schemes) => ({ type: 'zzz-hp-schemes', schemes, customSkills: [bSkill], skillGroups: [bGroup] })

test('逐条校验：A、C 发布，结构坏及有退役条件的单条留原文，不中断整包', () => {
  const retired = { ...good('旧招式方案'), panelState: { extraGains: [{ effects: [
    { kind: 'fixed', stat: 'atk', skillCategory: 'special' },
  ] }] } }
  const { rows, quarantined, skipped } = buildSharedSchemeRows(pack({ a: good('A'), b: bad, c: good('C'), d: retired }))
  assert.deepEqual(rows.map((x) => x.name), ['A', 'C'])
  assert.equal(skipped, 2)
  assert.deepEqual(quarantined.map((x) => x.raw), [bad, retired])
  assert.deepEqual(quarantined[0].dependencies, recoveredDeps)
  assert.match(quarantined[0].reason, /队伍/)
  assert.match(quarantined[1].reason, /迁移/)
})

function fakeDb(t, { failArchive = false, legacyBad = true } = {}) {
  let live = new Map([
    ['old-good',{ id: 'old-good', name: '旧正常', payload: good('旧正常'), dependencies: {}, enabled: 1 }],
    ['old-bad',{ id: 'old-bad', name: '旧损坏', payload: false, dependencies: {}, enabled: 1 }],
  ])
  if (!legacyBad) live.delete('old-bad')
  let archive = new Map()
  let pending, pendingArchive
  const trace = []
  const lookup = (rows, key) => [...rows.values()].filter((item) => !key || item.id === key)
  t.mock.method(pool, 'query', async (sql, params = []) => {
    if (/CREATE TABLE/.test(sql)) { assert.equal(pending, undefined); return [[]] }
    if (/FROM calculator_shared_scheme_recovery/.test(sql)) return [lookup(archive, params[0])]
    if (/FROM calculator_shared_scheme\b/.test(sql)) {
      return [lookup(live, params[0]).map((r) => ({ ...r, payload_json: JSON.stringify(r.payload) }))]
    }
    assert.fail('Unexpected pool query: ' + sql)
  })
  t.mock.method(pool, 'getConnection', async () => ({
    async beginTransaction() { pending = new Map(live); pendingArchive = new Map(archive); trace.push('begin') },
    async query(sql, args) {
      if (/FOR UPDATE/.test(sql)) {
        assert.ok(pending)
        return [[...pending.values()].map((r) => ({
          ...r, payload_json: JSON.stringify(r.payload), dependencies_json: JSON.stringify(r.dependencies),
        }))]
      }
      if (/DELETE FROM calculator_shared_scheme/.test(sql)) { pending.clear(); trace.push('replace'); return [[]] }
      if (/INSERT INTO calculator_shared_scheme_recovery/.test(sql)) {
        if (failArchive) throw new Error('模拟留档写入失败')
        const [id, source_key, name, reason, raw_record_json, dependencies_json] = args
        pendingArchive.set(id, { id, source_key, name, reason, raw_record_json, dependencies_json })
        return [[]]
      }
      const [id, name, folder, description, raw, deps, sort_order] = args
      pending.set(id, { id, name, folder, description, payload: JSON.parse(raw), dependencies: JSON.parse(deps), sort_order, enabled: 1 })
      return [[]]
    },
    async rollback() { pending = undefined; pendingArchive = undefined; trace.push('rollback') },
    async commit() { live = pending; archive = pendingArchive; pending = undefined; pendingArchive = undefined; trace.push('commit') },
    release() { trace.push('release') },
  }))
  return { trace }
}

test('整份替换：旧正常区替换，新旧损坏可见可导出，公开列表仅返回 A/C', async (t) => {
  fakeDb(t)
  const before = await listAdminSharedSchemes()
  assert.equal(before.quarantined[0].id, 'existing:old-bad')
  assert.equal((await readSharedSchemeRecovery('existing:old-bad')).entries[0].raw, false)
  await assert.rejects(updateSharedScheme('old-bad', { enabled: true }), /只读/)
  const summary = await importSharedSchemes(pack({ a: good('A'), b: bad, c: good('C'), raw: 'true' }), { mode: 'replace' })
  assert.deepEqual([summary.imported, summary.quarantined, summary.replaced], [2, 2, true])
  assert.deepEqual((await listSharedSchemes()).map((x) => x.name), ['A', 'C'])
  const { schemes, quarantined } = await listAdminSharedSchemes()
  assert.deepEqual(schemes.map((x) => x.name), ['A', 'C'])
  assert.equal(quarantined.length, 3)
  assert.ok(quarantined.every((x) => !Object.hasOwn(x, 'raw')))
  const item = quarantined.find((x) => x.sourceKey === 'b')
  const exported = (await readSharedSchemeRecovery(item.id)).entries[0]
  assert.deepEqual(exported.raw, bad)
  assert.deepEqual(exported.dependencies, recoveredDeps)
  assert.equal((await readSharedSchemeRecovery(quarantined.find((x) => x.sourceKey === 'raw').id)).entries[0].raw, 'true')
})

test('整份替换：文件里没有任何正常条目，只归档，不清空旧库', async (t) => {
  const db = fakeDb(t)
  const summary = await importSharedSchemes(pack({ b: bad }), { mode: 'replace' })
  assert.deepEqual([summary.imported, summary.quarantined, summary.replaced], [0, 1, false])
  assert.deepEqual((await listSharedSchemes()).map((x) => x.id), ['old-good'])
  assert.ok(!db.trace.includes('replace'))
})

test('合并：坏条目不覆盖旧正常方案，重复导入不重复归档', async (t) => {
  fakeDb(t, { legacyBad: false })
  const uploaded = pack({ a: good('A'), b: { ...bad, name: '旧正常' } })
  await importSharedSchemes(uploaded, { mode: 'merge' })
  await importSharedSchemes(uploaded, { mode: 'merge' })
  assert.deepEqual((await listSharedSchemes()).map((x) => x.name), ['旧正常', 'A'])
  assert.equal((await listAdminSharedSchemes()).quarantined.length, 1)
})

test('隔离留档失败则整批回滚，不能清掉旧库', async (t) => {
  const db = fakeDb(t, { failArchive: true, legacyBad: false })
  await assert.rejects(importSharedSchemes(pack({ a: good('A'), b: bad }), { mode: 'replace' }), /留档写入失败/)
  assert.deepEqual(db.trace, ['begin', 'replace', 'rollback', 'release'])
  assert.deepEqual((await listSharedSchemes()).map((x) => x.id), ['old-good'])
})

test('只有管理员访问追溯数据，公开路由不挂该处理器', async () => {
  const route = await readFile(new URL('../src/routes/sharedSchemeRoutes.js', import.meta.url), 'utf8')
  assert.match(route, /router\.get\('\/admin\/recovery\/:id', requireAdmin, getSharedSchemeRecovery\)/)
  assert.match(route, /router\.get\('\/', getSharedSchemes\)/)
})
