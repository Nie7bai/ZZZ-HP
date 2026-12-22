import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createLegacyFlowFormulaCheck } from '../src/shared/skillFormulaMigration.js'
import { collectRecoveryDependencies, inspectSchemeDefinitions } from '../src/shared/schemeValidation.js'
import pool from '../src/config/db.js'
import {
  buildSharedSchemeRows, importSharedSchemes, listSharedSchemes, listAdminSharedSchemes,
  readSharedSchemeRecovery, updateSharedScheme, deleteSharedScheme, sharedSchemeId,
} from '../src/services/sharedSchemeService.js'

const good = (name) => ({ id: 's:/' + name, name, savedAt: 1, teamSlots: [], slots: [], panelState: {} })
const bad = { ...good('B'), teamSlots: 'malformed',
  slots: [{ prepared: [{ skillGroupId: 'group-b' }], flow: [] }], retainedOriginal: { bytes: '123' } }
const bSkill = { id: 'skill-b', name: '自建招式', damageType: 'normal', baseMult: 123, multiplierMode: 'fixed', multiplierCorrectionPercent: 100 }
const bGroup = { id: 'group-b', name: '技能组 B', members: [{ skillId: 'skill-b' }] }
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

function fakeDb(t, { failArchive = false, legacyBad = true, namedCollision = false, failRollback = false, presetSkills = [], presetGroups = [] } = {}) {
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
    if (/FROM calculator_(skills|skill_groups)\b/.test(sql)) return [sql.includes('calculator_skills') ? presetSkills : presetGroups]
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
      if (/FROM calculator_(skills|skill_groups)\b/.test(sql)) return [sql.includes('calculator_skills') ? presetSkills : presetGroups]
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
      if (/DELETE FROM calculator_shared_scheme WHERE id/.test(sql)) {
        return [{ affectedRows: Number(pending.delete(args[0])) }]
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
  return { trace, seed: (id, payload, dependencies) => live.set(id, { id, name: payload.name, enabled: 1, payload, dependencies }) }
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

test('普通行跨持有者冲突仍保留原定义，旧组按原编号追溯成员', () => {
  const skill = { id: 'public', agentId: '', damageType: 'direct' }
  const group = { id: 'old', members: [{ skillId: ' public ' }] }
  const other = { ...bSkill, note: '不相关的个人备注' }
  const original = { prepared: [{ id: 'prep', skillGroupId: ' old ' }],
    flow: [{ id: 'row', preparedId: 'prep', count: 1, ownerAgentId: 'yixuan' }] }
  const check = createLegacyFlowFormulaCheck({ customSkills: [skill, other], skillGroups: [group, bGroup],
    converted: new Map([['public', 'normal']]), professions: new Map([['yixuan', '命破']]) })
  const result = check({ teamSlots: [{ agentId: 'yixuan' }], slots: [original] }, '测试')
  const retired = result.flowVariants.variants[0]
  assert.match(retired.reason, /旧技能组.*自行重建/)
  assert.deepEqual(JSON.parse(retired.rawJson).slots, [original])
  const recovery = collectRecoveryDependencies({ customSkills: [skill, other], skillGroups: [group, bGroup] }, retired)
  assert.deepEqual(recovery.customSkills, [skill])
  assert.deepEqual(recovery.skillGroups, [group])
  const ordinary = { ...original, prepared: [{ id: 'prep', skillId: ' public ' }] }
  const conflict = check({ teamSlots: [{ agentId: 'yixuan' }], slots: [ordinary] }, '测试').flowVariants.variants[0]
  assert.match(conflict.reason, /跨持有者公式冲突/)
  const raw = JSON.parse(conflict.rawJson)
  assert.deepEqual(raw.variant.slots, [ordinary])
  assert.deepEqual(raw.customSkills, [skill])
  assert.deepEqual(raw.skillGroups, [])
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
  assert.deepEqual(publicRows[0].dependencies, { customSkills: [], skillGroups: [] })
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
  const { seed } = fakeDb(t, { legacyBad: false })
  const raw = { ...good('旧正常'), flowVariants: { activeId: 'bad', variants: [
    { id: 'bad', name: '停用', kind: 'isolated', rawJson: '{"private":"PRIVATE"}', reason: '旧数据' },
    { id: 'a', name: '新', kind: 'editable', slots: [] },
  ] } }
  seed(sharedSchemeId('', raw.name), raw, {})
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
    payload: JSON.stringify({ ...good('存量'), flowVariants: { activeId: 'bad', variants }, rawJson: 'PRIVATE' }),
  }))
  t.mock.method(pool, 'query', async sql => /CREATE TABLE/.test(sql) ? [[]] : [rows])
  const result = await listSharedSchemes()
  assert.deepEqual(result.map(x => x.id), ['0'])
  assert.deepEqual(result[0].dependencies, { customSkills: [], skillGroups: [] })
  const { slots, ...entry } = good('存量')
  assert.deepEqual(result[0].payload, { ...entry, flowVariants: { activeId: 'v', variants: [ok] } })
})

const privateSkill = { ...bSkill, id: 'x', note: 'PRIVATE-SKILL' }
const singleSlot = (fields = {}) => ({ prepared: [{ id: 'p', skillId: 'x', skillSource: 'custom' }],
  flow: [{ id: 'r', preparedId: 'p', count: 1, ...fields }] })
const brokenFlow = { id: 'broken', name: '坏', kind: 'editable', slots: [singleSlot({ critMode: 'corrupt' })] }
const mixedEntry = (broken = brokenFlow) => ({ ...good('混合'), flowVariants: { activeId: 'broken',
  variants: [broken, { id: 'ok', name: '好', kind: 'editable', slots: [] }] } })

test('只有坏单流程、缺必需字段或损坏配装的包不能替换正常库，存量也不可见', async t => {
  const { trace } = fakeDb(t, { legacyBad: false })
  const invalid = [{ slots: brokenFlow.slots }, { slots: [singleSlot({ count: 'bad' })] },
    { slots: [singleSlot({ buffOverrides: { disabledEffectIds: [42] } })] },
    { teamSlots: [{ discBuild: {} }] }, { savedAt: undefined }, { panelState: undefined }]
  const schemes = Object.fromEntries(invalid.map((value, i) => [i, { ...good('坏' + i), ...value }]))
  const summary = await importSharedSchemes({ ...pack(schemes), customSkills: [privateSkill] }, { mode: 'replace' })
  assert.deepEqual([summary.imported, summary.replaced, summary.quarantined], [0, false, invalid.length])
  assert.deepEqual((await listSharedSchemes()).map(r => r.name), ['旧正常'])
  assert.ok(!trace.includes('replace'))
  const [first] = (await listAdminSharedSchemes()).quarantined
  assert.deepEqual((await readSharedSchemeRecovery(first.id)).entries[0].dependencies.customSkills, [privateSkill])
  pool.query = async () => [Object.values(schemes).map(payload => ({ payload, dependencies: { customSkills: [privateSkill] } }))]
  assert.deepEqual(await listSharedSchemes(), [])
})

test('旧空槽保持位置，新格式空角色对象损坏不能公开', () => {
  const data = pack({ a: { ...good('A'), teamSlots: [null, { agentId: 'yixuan' }] } })
  const [old] = buildSharedSchemeRows({ ...data, version: 3 }).rows
  assert.equal(old.payload.teamSlots[0].agentId, '')
  assert.equal(old.payload.teamSlots[1].agentId, 'yixuan')
  assert.equal(buildSharedSchemeRows({ ...data, version: 5 }).rows.length, 0)
})

for (const [name, badPart, skill] of [
  ['无类型', { ...brokenFlow, kind: undefined }, privateSkill],
  ['非法伤害', brokenFlow, { ...privateSkill, damageType: 'bad' }],
  ['退役字段', brokenFlow, { ...privateSkill, skillCategory: 'old' }],
  ['仅依赖损坏', { ...brokenFlow, slots: [singleSlot()] }, { ...privateSkill, damageType: 'bad' }],
]) test('混合发布只追溯损坏流程的私有依赖，保留其他流程及方案 ' + name, async t => {
  fakeDb(t, { legacyBad: false })
  const item = mixedEntry(badPart)
  const result = await importSharedSchemes({ ...pack({ item, c: good('C') }), customSkills: [skill] })
  assert.equal(result.imported, 2)
  const pub = await listSharedSchemes()
  assert.equal(JSON.stringify(pub).includes('PRIVATE-SKILL'), false)
  assert.equal(pub.find(e => e.name === '混合').payload.flowVariants.activeId, 'ok')
  const [saved] = (await listAdminSharedSchemes()).quarantined
  const [data] = (await readSharedSchemeRecovery(saved.id)).entries
  assert.deepEqual(data.dependencies.customSkills, [skill])
  assert.deepEqual(data.raw, JSON.parse(JSON.stringify(item)))
})

for (const failArchive of [false, true]) test('删除存量混合行须先留档，失败保留原件 ' + failArchive, async t => {
  const { seed } = fakeDb(t, { legacyBad: false, failArchive })
  const item = mixedEntry()
  seed('old-good', item, { customSkills: [privateSkill] })
  if (failArchive) {
    await assert.rejects(deleteSharedScheme('old-good'), /留档写入失败/)
    assert.equal((await listSharedSchemes()).length, 1)
  } else {
    assert.equal(await deleteSharedScheme('old-good'), true)
    assert.equal((await listSharedSchemes()).length, 0)
  }
  const [record] = (await listAdminSharedSchemes()).quarantined
  const [data] = (await readSharedSchemeRecovery(record.id)).entries
  assert.deepEqual(data.raw, item)
  assert.deepEqual(data.dependencies.customSkills, [privateSkill])
})

for (const changes of [{ multiplierMode: 'forged' }, { multiplierCorrectionPercent: 0 },
  { multiplierCorrectionPercent: undefined, baseMult: 0 }]) {
  test('个人招式无效时不替换可用库，混合包保留健康流程 ' + JSON.stringify(changes), async t => {
    fakeDb(t, { legacyBad: false })
    const customSkills = [{ ...privateSkill, ...changes }]
    const invalid = { ...good('坏'), slots: [singleSlot()] }
    const result = await importSharedSchemes({ ...pack({ invalid }), customSkills }, { mode: 'replace' })
    assert.equal(result.replaced, false)
    assert.deepEqual((await listSharedSchemes()).map(r => r.name), ['旧正常'])
    await importSharedSchemes({ ...pack({ mixed: mixedEntry({ ...brokenFlow, slots: invalid.slots }) }), customSkills })
    const pub = await listSharedSchemes()
    assert.equal(pub.find(x => x.name === '混合').payload.flowVariants.variants.length, 1)
    assert.equal(JSON.stringify(pub).includes('PRIVATE-SKILL'), false)
  })
}

test('发布、存量读取和替换都拒绝同号异义组，同号同义依赖只保留一份', async t => {
  const { seed, trace } = fakeDb(t, { legacyBad: false })
  const payload = { ...good('同号组'), slots: [{ ...singleSlot(), prepared: [{ id: 'p', skillGroupId: '7' }] }] }
  const groups = [{ id: '7', name: '同号', members: [{ skillId: '42' }] },
    { id: 7, name: '同号', members: [{ skillId: 'skill-b' }] }]
  const deps = { skillGroups: groups, customSkills: [bSkill, { ...bSkill, id: '42', baseMult: 999 }] }
  for (const ordered of [groups, [...groups].reverse()]) {
    const data = { ...deps, skillGroups: ordered }
    seed('conflict', payload, data)
    await assert.rejects(importSharedSchemes({ ...pack({ payload }), ...data }, { mode: 'replace' }), /技能组.*7/)
    assert.ok(!(await listSharedSchemes()).some(r => r.id === 'conflict'))
  }
  assert.deepEqual(trace, [])
})

test('数字和字符串定义归一后只发布普通招式一次', async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  const payload = { ...good('重复'), slots: [{ ...singleSlot(), prepared: [{ id: 'p', skillId: '42' }, { id: 'old', skillGroupId: '7' }] }] }
  const data = { skillGroups: [7, '7'].map(id => ({ id, name: '重复组', members: [{ skillId: id === 7 ? 42 : '42' }] })),
    customSkills: [42, '42'].map(id => ({ ...bSkill, id })) }
  seed('double', payload, data)
  assert.deepEqual(inspectSchemeDefinitions(data).skillGroups.map(g => g.id), ['7'])
  const { rows } = buildSharedSchemeRows({ ...pack({ payload }), ...data })
  for (const row of [rows[0], (await listSharedSchemes()).find(r => r.id === 'double')]) {
    assert.deepEqual(row.dependencies.customSkills.map(s => s.id), ['42'])
    assert.deepEqual(row.dependencies.skillGroups, [])
  }
})

test('已隔离的原文只供追溯提取依赖，空原因也不能丢失', async t => {
  fakeDb(t, { legacyBad: false })
  const isolated = { id: 'bad', name: '坏', kind: 'isolated', rawJson: JSON.stringify(brokenFlow), reason: '' }
  await importSharedSchemes({ ...pack({ mixed: mixedEntry(isolated) }), customSkills: [privateSkill] })
  assert.equal(JSON.stringify(await listSharedSchemes()).includes('PRIVATE-SKILL'), false)
  const [row] = (await listAdminSharedSchemes()).quarantined
  assert.ok(row)
  const [item] = (await readSharedSchemeRecovery(row.id)).entries
  assert.deepEqual(item.dependencies.customSkills, [privateSkill])
  assert.deepEqual(item.raw.flowVariants.variants[0], isolated)
})

test('同 ID 的个人招式定义冲突不能公开，完全相同的副本可用', async t => {
  fakeDb(t, { legacyBad: false })
  const data = pack({ a: { ...good('A'), slots: [singleSlot()] } })
  data.customSkills = [privateSkill, { ...privateSkill, baseMult: 999 }]
  assert.equal((await importSharedSchemes(data, { mode: 'replace' })).replaced, false)
  data.customSkills[1].baseMult = privateSkill.baseMult
  assert.equal((await importSharedSchemes(data, { mode: 'replace' })).replaced, true)
})

test('编辑器把准备项保存到每一套时，只隔离实际使用无效倍率的流程', async t => {
  fakeDb(t, { legacyBad: false })
  const prepared = [...singleSlot().prepared, { id: 's', skillSource: 'custom', skillId: bSkill.id },
    { id: 'extra', skillSource: 'custom', skillId: 'unused' }]
  const make = id => ({ prepared, flow: [{ id: 'event', preparedId: id, count: 1 }] })
  const mixed = mixedEntry({ ...brokenFlow, slots: [make('p')] })
  mixed.flowVariants.variants[1].slots = [make('s')]
  const data = pack({ mixed })
  data.customSkills.push({ ...privateSkill, multiplierMode: 'forged' }, { ...bSkill, id: 'unused' })
  await importSharedSchemes(data)
  const pub = (await listSharedSchemes()).find(r => r.name === '混合')
  assert.ok(pub)
  assert.equal(pub.payload.flowVariants.activeId, 'ok')
  assert.deepEqual(pub.payload.flowVariants.variants[0].slots[0].prepared, prepared.slice(1))
  assert.deepEqual(pub.dependencies.customSkills.map(s => s.id), ['skill-b', 'unused'])
  const [row] = (await listAdminSharedSchemes()).quarantined
  const [saved] = (await readSharedSchemeRecovery(row.id)).entries
  assert.deepEqual(saved.raw.flowVariants, mixed.flowVariants)
})

for (const [field, value] of Object.entries({
  customSkills: { x: privateSkill }, skillGroups: { bGroup }, version: 6, dirs: [], entries: [],
})) {
  test('整包格式错误不进入覆盖事务 ' + field, async t => {
    const { trace } = fakeDb(t, { legacyBad: false })
    const before = await listSharedSchemes()
    const data = { ...pack({ x: { ...good('新'), slots: [singleSlot()] } }), [field]: value }
    await assert.rejects(importSharedSchemes(data, { mode: 'replace' }), { code: 'INVALID_SHARED_SCHEME' })
    assert.deepEqual(trace, [])
    assert.deepEqual(await listSharedSchemes(), before)
  })
}

test('损坏的技能组不能被当作空组覆盖或作为可用依赖公开', async t => {
  const { seed, trace } = fakeDb(t, { legacyBad: false })
  const item = { ...good('组'), slots: [{ ...singleSlot(), prepared: [{ id: 'p', skillGroupId: bGroup.id }] }] }
  for (const changes of [{ name: '' }, { members: {} }, { members: [...bGroup.members, { skillId: null }] }]) {
    const deps = { customSkills: [bSkill], skillGroups: [{ ...bGroup, ...changes }] }
    seed('invalid', item, deps)
    await assert.rejects(importSharedSchemes({ ...pack({ item }), ...deps }, { mode: 'replace' }), /技能组/)
    assert.ok(!(await listSharedSchemes()).some(row => row.id === 'invalid'))
  }
  assert.deepEqual(trace, [])
})

test('数字招式编号经旧组引用后保留原定义供管理追溯，发布和存量读取不公开', async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  const payload = { ...good('组'), slots: [{ ...singleSlot(), prepared: [{ id: 'p', skillGroupId: bGroup.id }] }] }
  const deps = { customSkills: [{ ...bSkill, id: 42 }], skillGroups: [{ ...bGroup, members: [{ skillId: 42 }] }] }
  seed('existing', payload, deps)
  const { rows, quarantined } = buildSharedSchemeRows({ ...pack({ payload }), ...deps })
  assert.equal(rows.length, 0)
  assert.ok(!(await listSharedSchemes()).some(r => r.id === 'existing'))
  assert.deepEqual(quarantined[0].dependencies.customSkills.map(s => [s.id, s.baseMult]), [[42, 123]])
  assert.equal(quarantined[0].dependencies.skillGroups[0].members[0].skillId, 42)
  assert.deepEqual(quarantined[0].dependencies.referencedSkillIds, ['42'])
})

for (const isolated of [false, true]) {
  test('共享准备项同时有行错误和倍率错误仍保留健康流程，预先隔离=' + isolated, async t => {
    const { seed } = fakeDb(t, { legacyBad: false })
    const prepared = [...singleSlot().prepared, { id: 's', skillSource: 'custom', skillId: bSkill.id }]
    const broken = { ...brokenFlow, slots: [{ ...brokenFlow.slots[0], prepared }] }
    const payload = mixedEntry(isolated ? { id: 'broken', name: '坏', kind: 'isolated',
      rawJson: JSON.stringify(broken), reason: '旧坏行' } : broken)
    payload.flowVariants.variants[1].slots = [{ prepared, flow: [{ id: 'hit', count: 1, preparedId: 's' }] }]
    const data = pack({ payload })
    data.customSkills.push({ ...privateSkill, multiplierMode: 'forged' })
    seed('existing', payload, { customSkills: data.customSkills, skillGroups: [] })
    const { rows, quarantined } = buildSharedSchemeRows(data)
    assert.deepEqual(quarantined[0].raw, payload)
    for (const row of [rows[0], (await listSharedSchemes()).find(r => r.id === 'existing')]) {
      assert.ok(row)
      assert.deepEqual(row.payload.flowVariants.variants.map(v => v.id), ['ok'])
      assert.deepEqual(row.payload.flowVariants.variants[0].slots[0].prepared, prepared.slice(1))
      assert.deepEqual(row.dependencies.customSkills.map(s => s.id), [bSkill.id])
      assert.ok(!JSON.stringify(row).includes('PRIVATE-SKILL'))
    }
  })
}

test('共用方案的零次与一次不可折叠，旧字段不能靠排序绕过发布校验', () => {
  const payload = { ...good('冲突'), slots: [singleSlot()] }
  const custom = { ...bSkill, id: 'x' }
  const invalid = { ...custom, skillSubcategoryId: 'retired' }
  for (const customSkills of [[custom, invalid], [invalid, custom]]) {
    const result = buildSharedSchemeRows({ ...pack({ payload }), customSkills })
    assert.equal(result.rows.length, 0)
    assert.equal(result.quarantined.length, 1)
  }
  const skillGroups = [0, 1].map(count => ({ ...bGroup, members: [{ skillId: 'x', count }] }))
  assert.throws(() => buildSharedSchemeRows({ ...pack({ payload }), skillGroups }), /技能组.*group-b/)
})

test('共用方案发布、存量读取和数据库预检都拒绝预设同号的自建招式', async t => {
  const { seed, trace } = fakeDb(t, { legacyBad: false, presetSkills: [{ id: 'x' }] })
  const payload = { ...good('冲突'), slots: [singleSlot()] }
  const deps = { customSkills: [{ ...bSkill, id: 'x' }] }
  seed('shadow', payload, deps)
  await assert.rejects(importSharedSchemes({ ...pack({ payload }), ...deps }, { mode: 'replace' }), /预设.*招式.*x/)
  assert.deepEqual(trace, ['begin', 'rollback', 'release'])
  assert.ok(!(await listSharedSchemes()).some(s => s.id === 'shadow'))
  const { planSkillFormulas } = await import('./migrate-skill-formulas.mjs')
  const db = { query: async sql => {
    if (sql.includes('information_schema.tables')) return [[{ TABLE_NAME: 'calculator_shared_scheme' }]]
    if (sql.startsWith('SHOW COLUMNS')) return [[{ Default: 'normal' }]]
    if (sql.includes('FROM calculator_skills')) return [[{ id: 'x', damageType: 'normal' }]]
    if (sql.includes('FROM calculator_shared_scheme')) return [[{ id: 'shadow', dependencies: deps, payload }]]
    return [[]]
  } }
  await assert.rejects(planSkillFormulas(db), /预设.*招式.*x/)
})

test('随包组与实际预设逐段比对，等价可用、次数不同不得覆盖', async t => {
  const preset = { id: 'g', name: '预设', members: JSON.stringify([{ skillId: 'a', count: 0 }]) }
  const { seed } = fakeDb(t, { legacyBad: false, presetGroups: [preset], presetSkills: [{ id: 'a' }] })
  const payload = { ...good('预设'), slots: [{ ...singleSlot(), prepared: [{ id: 'p', skillId: 'a' }, { id: 'old', skillGroupId: 'g' }] }] }
  const withCount = count => ({ skillGroups: [{ ...preset, members: [{ skillId: 'a', count }] }] })
  seed('same', payload, withCount(0))
  seed('changed', payload, withCount(1))
  const rows = await listSharedSchemes()
  assert.ok(rows.some(s => s.id === 'same'))
  assert.ok(!rows.some(s => s.id === 'changed'))
  await assert.rejects(importSharedSchemes({ ...pack({ payload }), ...withCount(1) }, { mode: 'replace' }), /预设技能组.*g/)
  assert.ok((await listSharedSchemes()).some(s => s.id === 'same'))
})

for (const invalid of [{ id: 'g' }, ['g'], false, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
  test('不能在定义折叠时抹掉损坏的所属组 ' + JSON.stringify(invalid), () => {
    const bad = { ...bSkill, ownerGroupId: invalid }
    for (const rows of [[bad], [bad, bSkill], [bSkill, bad]]) {
      const data = structuredClone(rows)
      assert.match(inspectSchemeDefinitions({ customSkills: data }).issue, /私有招式.*skill-b/)
      assert.deepEqual(data, rows)
    }
  })
}

const presetId = 'sk-yixuan-nk-1371010-main'
for (const [id, source, supplied] of [[presetId, 'custom', false], ['own', 'preset', true], ['lost', 'preset', false]]) {
  const label = source + '/' + id
  const presetSkills = id === presetId ? [{ id, damageType: 'normal' }] : []
  const deps = { customSkills: supplied ? [{ ...bSkill, id }] : [], skillGroups: [] }
  const slot = { ...singleSlot(), prepared: [{ id: 'p', skillId: id, skillSource: source }] }
  const mixed = mixedEntry({ ...brokenFlow, slots: [slot] })
  const row = { ...good('单套'), slots: [slot] }

  for (const existing of [false, true]) {
    test((existing ? '存量读取' : '新发布') + '在裁剪前检查实际引用的招式来源 ' + label, async t => {
      const { seed } = fakeDb(t, { legacyBad: false, presetSkills })
      if (existing) seed('stored', mixed, deps)
      else {
        const result = await importSharedSchemes({ ...pack({ mixed }), ...deps })
        assert.equal(result.imported, 1)
      }
      const exposed = (await listSharedSchemes()).find(item => item.name === '混合')
      assert.equal(exposed.payload.flowVariants.activeId, 'ok')
      assert.deepEqual(exposed.payload.flowVariants.variants.map(item => item.id), ['ok'])
      const [archived] = (await listAdminSharedSchemes()).quarantined
      assert.ok(archived.reason.includes(id), archived.reason)
      const [original] = (await readSharedSchemeRecovery(archived.id)).entries
      assert.deepEqual(original.raw, mixed)
      assert.deepEqual(original.dependencies.customSkills, deps.customSkills)
    })
  }

  test('错误来源单套不得清空原库 ' + label, async t => {
    fakeDb(t, { legacyBad: false, presetSkills })
    const result = await importSharedSchemes({ ...pack({ row }), ...deps }, { mode: 'replace' })
    assert.equal(result.imported, 0)
    assert.deepEqual((await listSharedSchemes()).map(item => item.name), ['旧正常'])
  })

  test('倍率不变时数据库预检也应检查正文实际使用的来源 ' + label, async () => {
    const { planSkillFormulas } = await import('./migrate-skill-formulas.mjs')
    const db = { query: async sql => {
      assert.match(sql, /^(SELECT|SHOW)/)
      if (sql.includes('information_schema.tables')) return [[{ TABLE_NAME: 'calculator_shared_scheme' }]]
      if (sql.startsWith('SHOW COLUMNS')) return [[{ Default: 'normal' }]]
      if (sql.includes('FROM calculator_skills')) return [presetSkills]
      if (sql.includes('FROM calculator_shared_scheme')) return [[{ id: 'sample', dependencies: supplied ? deps : null, payload: JSON.stringify(mixed) }]]
      return [[]]
    } }
    await assert.rejects(planSkillFormulas(db), new RegExp('sample.*' + id))
  })
}

for (const [reason, prepared] of [['找不到准备项', []], ['准备项缺少招式', [{ id: 'p' }]]]) {
  for (const existing of [false, true]) {
    test((existing ? '存量读取' : '新发布') + '仅隔离出招' + reason + '的流程', async t => {
      const { seed } = fakeDb(t, { legacyBad: false })
      const mixed = mixedEntry({ ...brokenFlow, slots: [{ ...singleSlot(), prepared }] })
      if (existing) seed('stored', mixed, {})
      else await importSharedSchemes(pack({ mixed }))
      const row = (await listSharedSchemes()).find(item => item.name === mixed.name)
      assert.deepEqual(row.payload.flowVariants.variants.map(item => item.id), ['ok'])
      assert.equal(row.payload.flowVariants.activeId, 'ok')
      const [record] = (await listAdminSharedSchemes()).quarantined
      assert.match(record.reason, /准备项.*p/)
      assert.deepEqual((await readSharedSchemeRecovery(record.id)).entries[0].raw, mixed)
    })
  }
}
