import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createLegacyFlowFormulaCheck } from '../src/shared/skillFormulaMigration.js'
import pool from '../src/config/db.js'
import {
  buildSharedSchemeRows, importSharedSchemes, listSharedSchemes, listAdminSharedSchemes,
  readSharedSchemeRecovery, updateSharedScheme, sharedSchemeId,
} from '../src/services/sharedSchemeService.js'

const good = (name) => ({ id: 's:/' + name, name, teamSlots: [], slots: [], panelState: {} })
const bad = { ...good('B'), teamSlots: 'malformed',
  slots: [{ prepared: [{ skillGroupId: 'group-b' }], flow: [] }], retainedOriginal: { bytes: '123' } }
const bSkill = { id: 'skill-b', name: '自建招式', damageType: 'normal' }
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

function fakeDb(t, { failArchive = false, legacyBad = true, namedCollision = false, failRollback = false } = {}) {
  const damagedId = namedCollision ? sharedSchemeId('', 'B') : 'old-bad'
  let live = new Map([
    ['old-good',{ id: 'old-good', name: '旧正常', payload: good('旧正常'), dependencies: {}, enabled: 1 }],
    [damagedId,{ id: damagedId, name: '旧损坏', payload: namedCollision ? bad : false,
      dependencies: namedCollision ? recoveredDeps : {}, enabled: 1 }],
  ])
  if (!legacyBad) live.delete(damagedId)
  if (namedCollision) live.set('unrelated-bad', {
    id: 'unrelated-bad', name: '未写入的旧损坏', payload: false, dependencies: {}, enabled: 1,
  })
  let archive = new Map()
  let pending, pendingArchive
  const trace = []
  const lookup = (rows, key) => [...rows.values()].filter((item) => !key || item.id === key)
  t.mock.method(pool, 'query', async (sql, params = []) => {
    if (/CREATE TABLE/.test(sql)) { assert.equal(pending, undefined); return [[]] }
    if (/FROM calculator_shared_scheme_recovery/.test(sql)) return [lookup(archive, params[0])]
    if (/FROM calculator_shared_scheme\b/.test(sql)) {
      return [lookup(live, params[0]).map((r) => ({ ...r, payload_json: JSON.stringify(r.payload),
        dependencies_json: JSON.stringify(r.dependencies) }))]
    }
    assert.fail('Unexpected pool query: ' + sql)
  })
  t.mock.method(pool, 'getConnection', async () => ({
    async beginTransaction() { pending = new Map(live); pendingArchive = new Map(archive); trace.push('begin') },
    async query(sql, args) {
      if (/FOR UPDATE/.test(sql)) {
        assert.ok(pending)
        const merge = /WHERE id IN/.test(sql)
        if (merge) {
          assert.ok(args.length)
          trace.push('lock targets')
        }
        return [[...pending.values()].filter((r) => !merge || args.includes(r.id)).map((r) => ({
          ...r, payload_json: JSON.stringify(r.payload), dependencies_json: JSON.stringify(r.dependencies),
        }))]
      }
      if (/DELETE FROM calculator_shared_scheme/.test(sql)) { pending.clear(); trace.push('replace'); return [[]] }
      if (/INSERT INTO calculator_shared_scheme_recovery/.test(sql)) {
        if (failArchive) throw new Error('模拟留档写入失败')
        if (namedCollision) trace.push('archive old')
        const [id, source_key, name, reason, raw_record_json, dependencies_json] = args
        pendingArchive.set(id, { id, source_key, name, reason, raw_record_json, dependencies_json })
        return [[]]
      }
      const [id, name, folder, description, raw, deps, sort_order] = args
      if (namedCollision) trace.push('upsert')
      pending.set(id, { id, name, folder, description, payload: JSON.parse(raw), dependencies: JSON.parse(deps), sort_order, enabled: 1 })
      return [[]]
    },
    async rollback() {
      trace.push('rollback')
      if (failRollback) throw new Error('模拟回滚失败')
      pending = undefined
      pendingArchive = undefined
    },
    destroy() { trace.push('destroy') },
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

test('合并同名健康项前先留档已有坏行，导出保留原文和依赖', async (t) => {
  const { trace } = fakeDb(t, { namedCollision: true })
  const id = sharedSchemeId('', 'B')
  const result = await importSharedSchemes(pack({ b: good('B') }), { mode: 'merge' })
  assert.deepEqual(result.ids, [id])
  assert.deepEqual(trace, ['begin', 'lock targets', 'archive old', 'upsert', 'commit', 'release'])
  assert.deepEqual((await listSharedSchemes()).find((item) => item.id === id).payload, good('B'))
  const { quarantined } = await listAdminSharedSchemes()
  assert.deepEqual(quarantined.map((item) => item.sourceKey).sort(), [id, 'unrelated-bad'].sort())
  assert.equal(quarantined.find((item) => item.sourceKey === 'unrelated-bad').id, 'existing:unrelated-bad')
  const exported = (await readSharedSchemeRecovery(quarantined.find((item) => item.sourceKey === id).id)).entries[0]
  assert.deepEqual(exported.raw, bad)
  assert.deepEqual(exported.dependencies, recoveredDeps)
})

test('合并旧坏行留档失败时回滚，原行仍可追溯', async (t) => {
  const { trace } = fakeDb(t, { namedCollision: true, failArchive: true })
  const id = sharedSchemeId('', 'B')
  await assert.rejects(importSharedSchemes(pack({ b: good('B') }), { mode: 'merge' }), /留档写入失败/)
  assert.deepEqual(trace, ['begin', 'lock targets', 'rollback', 'release'])
  const exported = (await readSharedSchemeRecovery('existing:' + id)).entries[0]
  assert.deepEqual(exported.raw, bad)
  assert.deepEqual(exported.dependencies, recoveredDeps)
})

test('回滚报错时保留两个错误并丢弃连接，不归还连接池', async (t) => {
  const { trace } = fakeDb(t, { namedCollision: true, failArchive: true, failRollback: true })
  await assert.rejects(importSharedSchemes(pack({ b: good('B') }), { mode: 'merge' }), (error) => {
    assert.ok(error instanceof AggregateError)
    assert.match(error.errors[0].message, /留档写入失败/)
    assert.match(error.errors[1].message, /回滚失败/)
    return true
  })
  assert.deepEqual(trace, ['begin', 'lock targets', 'rollback', 'destroy'])
})

test('只有管理员访问追溯数据，公开路由不挂该处理器', async () => {
  const route = await readFile(new URL('../src/routes/sharedSchemeRoutes.js', import.meta.url), 'utf8')
  assert.match(route, /router\.get\('\/admin\/recovery\/:id', requireAdmin, getSharedSchemeRecovery\)/)
  assert.match(route, /router\.get\('\/', getSharedSchemes\)/)
})

test('跨持有者冲突只留本流程实际引用的旧定义，含技能组成员', () => {
  const skill = { id: 'public', agentId: '', damageType: 'direct' }
  const group = { id: 'old', members: [{ skillId: ' public ' }] }
  const other = { ...bSkill, note: '不相关的个人备注' }
  const original = { prepared: [{ id: 'prep', skillGroupId: ' old ' }],
    flow: [{ id: 'row', preparedId: 'prep', count: 1, ownerAgentId: 'yixuan' }] }
  const check = createLegacyFlowFormulaCheck({ customSkills: [skill, other], skillGroups: [group, bGroup],
    converted: new Map([['public', 'normal']]), professions: new Map([['yixuan', '命破']]) })
  const result = check({ teamSlots: [{ agentId: 'yixuan' }], slots: [original] }, '测试')
  const recovery = JSON.parse(result.flowVariants.variants[0].rawJson)
  assert.deepEqual(recovery.variant.slots, [original])
  assert.deepEqual(recovery.customSkills, [skill])
  assert.deepEqual(recovery.skillGroups, [group])
})

test('公开读取新旧多流程时剔除隔离原文和多余依赖，原文仍能在管理侧追溯', async t => {
  fakeDb(t, { legacyBad: false })
  const secret = 'PRIVATE-UNRELATED'
  const old = { id: 'old', name: '旧', kind: 'isolated', reason: '公式冲突',
    rawJson: JSON.stringify({ customSkills: [{ id: 'x', note: secret }] }) }
  const broken = { id: 'bad', kind: 'editable', name: '损坏', slots: [
    { prepared: [{ id: 'b', skillId: 'x' }], flow: null, note: secret }] }
  const healthy = { id: 'ok', name: '可用', kind: 'editable',
    slots: [{ prepared: [{ id: 'a', skillGroupId: 'group-b' }], flow: [] }] }
  const mixed = { ...good('混合'), slots: [{ note: secret }], flowVariants: { activeId: 'old', variants: [old, broken, healthy] } }
  const all = { ...good('全部隔离'), flowVariants: { activeId: 'old', variants: [old] } }
  const input = pack({ mixed, all })
  input.customSkills.push({ ...bSkill, id: 'x', note: secret })
  await importSharedSchemes(input, { mode: 'replace' })
  const publicRows = await listSharedSchemes()
  assert.equal(JSON.stringify(publicRows).includes(secret), false)
  assert.deepEqual(publicRows.map(row => row.name), ['混合'])
  assert.deepEqual(publicRows[0].payload.flowVariants, { activeId: 'ok', variants: [healthy] })
  assert.equal(Object.hasOwn(publicRows[0].payload, 'slots'), false)
  assert.deepEqual(publicRows[0].dependencies, { customSkills: [bSkill], skillGroups: [bGroup] })
  assert.deepEqual((await listSharedSchemes({ includePayload: false })).map(row => row.name), ['混合'])
  const admin = await listAdminSharedSchemes()
  assert.deepEqual(admin.schemes.map(row => row.name), ['混合'])
  for (const item of [mixed, all]) {
    const record = admin.quarantined.find(row => row.name === item.name)
    const recovery = await readSharedSchemeRecovery(record.id)
    assert.deepEqual(recovery.entries[0].raw.flowVariants, item.flowVariants)
  }
})

test('存量共用方案无需重新发布即可保护隔离资料，合并覆盖后仍能追溯', async t => {
  fakeDb(t, { legacyBad: false })
  const raw = { ...good('旧正常'), flowVariants: { activeId: 'bad', variants: [
    { id: 'bad', name: '停用', kind: 'isolated', rawJson: '{"private":"PRIVATE"}', reason: '旧数据' },
    { id: 'a', name: '新', kind: 'editable', slots: [] },
  ] } }
  const data = { ...pack({ x: raw }), version: 5 }
  await importSharedSchemes(data, { mode: 'replace' })
  const [stored] = (await listAdminSharedSchemes()).quarantined
  assert.ok(stored.id.startsWith('existing:'))
  await importSharedSchemes(pack({ x: good('旧正常') }), { mode: 'merge' })
  const [retained] = (await listAdminSharedSchemes()).quarantined
  assert.ok(!retained.id.startsWith('existing:'))
  assert.deepEqual((await readSharedSchemeRecovery(retained.id)).entries[0].raw, raw)
  assert.deepEqual((await listSharedSchemes())[0].payload, good('旧正常'))
})

test('数据库已有的整库快照和全隔离行不能绕过公开过滤', async t => {
  const ok = { id: 'v', kind: 'editable', name: '主流程', slots: [] }
  const missing = { id: 'bad', kind: 'isolated', name: '旧流程', reason: '旧', rawJson: 'PRIVATE' }
  const rows = [[missing, ok], [missing]].map((variants, i) => ({
    id: String(i), name: '存量' + i, enabled: 1, dependencies: JSON.stringify(recoveredDeps),
    payload: JSON.stringify({ teamSlots: [], flowVariants: { activeId: 'bad', variants }, rawJson: 'PRIVATE' }),
  }))
  t.mock.method(pool, 'query', async sql => /CREATE TABLE/.test(sql) ? [[]] : [rows])
  const result = await listSharedSchemes()
  assert.deepEqual(result.map(x => x.id), ['0'])
  assert.deepEqual(result[0].dependencies, { customSkills: [], skillGroups: [] })
  assert.deepEqual(result[0].payload, { teamSlots: [], flowVariants: { activeId: 'v', variants: [ok] } })
})
