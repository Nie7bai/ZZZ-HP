import test from 'node:test'
import assert from 'node:assert/strict'
import { localSkillDefinitions, schemeStructureIssue } from '../src/shared/schemeValidation.js'
import pool from '../src/config/db.js'
import { listSkills } from '../src/services/skillLibraryService.js'
import { readSchemePresets } from '../src/services/schemePresets.js'
import { getSharedSchemeRecovery } from '../src/controllers/sharedSchemeController.js'
import {
  assertSharedSchemesAllowAgentRename, buildSharedSchemeRows, importSharedSchemes, listSharedSchemes, listAdminSharedSchemes, preflightSharedSchemes,
  readSharedSchemeRecovery, updateSharedScheme, deleteSharedScheme, sharedSchemeId,
} from '../src/services/sharedSchemeService.js'

const good = (name) => ({ customSkills: [], id: 's:/' + name, name, savedAt: 1, teamSlots: [{agentId:'a'}], panelState: {} })
const bad = { ...good('B'), teamSlots: 'malformed',
  preparation: [[{ id:'p',skillId:'skill-b',skillSource:'custom' }]], retainedOriginal: { bytes: '123' } }
const bSkill = { source: 'custom', id: 'skill-b', name: '自建招式', damageType: 'normal', baseMult: 123, multiplierMode: 'fixed', multiplierCorrectionPercent: 100 }
const bGroup = { id: 'group-b', name: '技能组 B', members: [{ skillId: 'skill-b' }] }
const recoveredDeps = { customSkills: [bSkill], skillGroups: [], referencedSkillIds: ['skill-b'], referencedGroupIds: [] }
const pack = (schemes) => ({ type: 'zzz-hp-schemes', version: 9, schemes })
const presetSkillRow = id => ({
  id, name: id, agent_id: 'a', damage_type: 'normal', base_mult: 20,
  multiplier_mode: 'fixed', multiplier_correction_percent: 100, is_polar_disorder: 0,
})

test('结构错误或含退役条件时整包拒绝', () => {
  const retired = { ...good('旧招式方案'), panelState: { extraGains: [{ effects: [
    { kind: 'fixed', stat: 'atk', skillCategory: 'special' },
  ] }] } }
  for (const [entry, reason] of [[bad, /队伍/], [retired, /迁移/]]) {
    assert.throws(() => buildSharedSchemeRows(pack({ a: good('A'), b: entry, c: good('C') })), reason)
  }
})

function fakeDb(t, { failArchive = false, legacyBad = true, namedCollision = false, failRollback = false, presetSkills = [], presetGroups = [] } = {}) {
  const damagedId = namedCollision ? sharedSchemeId('', 'B') : 'old-bad'
  let live = new Map([
    ['old-good',{ id: 'old-good', name: '旧正常', payload: good('旧正常'), dependencies: {}, enabled: 1 }],
    [damagedId,{ id: damagedId, name: namedCollision ? 'B' : '旧损坏', payload: namedCollision ? bad : false,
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
  // CAST 查询只返回别名。SQL NULL 和 JSON 文本 null 在驱动层不同。
  const storedColumns = ({ id, name, folder, payload, dependencies,
    payload_json = JSON.stringify(payload), dependencies_json = JSON.stringify(dependencies) }) =>
    ({ id, name, folder, format_version: 9, payload_json, dependencies_json })
  const presetRows = (sql, [ids]) => {
    assert.ok(ids.every(id => typeof id === 'string' && id.trim()), '只允许有效编号进入目录查询')
    return [(sql.includes('calculator_skills') ? presetSkills : presetGroups).filter(row => ids.includes(row.id))]
  }
  t.mock.method(pool, 'query', async (sql, params = []) => {
    if (/CREATE TABLE/.test(sql)) { assert.equal(pending, undefined); return [[]] }
    if (sql.includes('information_schema.tables')) return [[{ TABLE_NAME: 'calculator_shared_scheme_v9' }]]
    if (sql.includes('FROM `calculator_skills`')) return [presetSkills]
    if (/FROM calculator_(skills|skill_groups)\b/.test(sql)) return presetRows(sql, params)
    if (/FROM calculator_shared_scheme_v9_recovery/.test(sql)) {
      if (params[0]) {
        assert.match(sql, /AS raw_record_json/)
        assert.match(sql, /AS dependencies_json/)
      }
      return [lookup(archive, params[0])]
    }
    if (/FROM calculator_shared_scheme_v9\b/.test(sql)) {
      if (/WHERE id =/.test(sql) && /updated_at/.test(sql)) {
        assert.match(sql, /AS payload_json/)
        assert.match(sql, /AS dependencies_json/)
        return [lookup(live, params[0]).map(storedColumns)]
      }
      return [lookup(live, params[0]).map(r => {
        const row = { format_version: 9, ...r }
        delete row.payload_json
        delete row.dependencies_json
        return row
      })]
    }
    assert.fail('Unexpected pool query: ' + sql)
  })
  t.mock.method(pool, 'getConnection', async () => ({
    async beginTransaction() { pending = new Map(live); pendingArchive = new Map(archive); trace.push('begin') },
    async query(sql, args) {
      if (/FROM calculator_(skills|skill_groups)\b/.test(sql)) return presetRows(sql, args)
      if (/FOR UPDATE/.test(sql)) {
        assert.ok(pending)
        if (/WHERE name IN/.test(sql)) {
          return [[...pending.values()].filter(row => args[0].includes(row.name))
            .map(({ id, folder, name }) => ({ id, folder, name }))]
        }
        assert.match(sql, /AS payload_json/)
        assert.match(sql, /AS dependencies_json/)
        const merge = /WHERE id IN/.test(sql)
        if (merge) {
          assert.ok(args.length)
          trace.push('lock targets')
        }
        return [[...pending.values()].filter((r) => !merge || args.includes(r.id)).map(storedColumns)]
      }
      if (/DELETE FROM calculator_shared_scheme_v9 WHERE id/.test(sql)) {
        return [{ affectedRows: Number(pending.delete(args[0])) }]
      }
      if (/DELETE FROM calculator_shared_scheme_v9/.test(sql)) { pending.clear(); trace.push('replace'); return [[]] }
      if (/INSERT INTO calculator_shared_scheme_v9_recovery/.test(sql)) {
        if (failArchive) throw new Error('模拟留档写入失败')
        if (namedCollision) trace.push('archive old')
        const [id, source_key, name, reason, raw_record_json, dependencies_json] = args
        assert.ok(reason.length <= 500, '恢复表的原因不能超过 500 字符')
        assert.equal(typeof dependencies_json, 'string', '恢复表不接受 SQL NULL')
        if (!pendingArchive.has(id)) pendingArchive.set(id, { id, source_key, name, reason, raw_record_json, dependencies_json })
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
  return {
    trace,
    seed: (id, payload, dependencies) => live.set(id, { id, name: payload.name ?? id, enabled: 1, payload, dependencies }),
    seedJson(id, payload_json, dependencies_json) {
      const payload = JSON.parse(payload_json)
      live.set(id, { id, name: payload.name, enabled: 1, payload, dependencies: JSON.parse(dependencies_json),
        payload_json, dependencies_json })
    },
  }
}

test('共用方案按本次预检的快照发布，同号定义不跨方案或请求复用', async t => {
  fakeDb(t, { legacyBad: false })
  const make = (name, baseMult) => ({
    ...good(name), customSkills: [{ ...bSkill, baseMult }],
    flowVariants: { activeId: 'a', variants: [{ id: 'a', name: '甲', kind: 'editable', slots: [{
      flow: [{ id: 'r', skillId: bSkill.id, skillSource: 'custom', count: 1 }],
    }] }] },
  })
  const a = make('A', 123)
  const b = make('B', 456)
  const request = importSharedSchemes(pack({ a, b }), { mode: 'replace' })
  a.customSkills[0].baseMult = 789
  a.flowVariants.variants[0].slots[0].flow[0].count = 2
  await request
  const read = async () => (await listSharedSchemes()).map(({ payload }) => [
    payload.name, payload.customSkills[0].baseMult, payload.flowVariants.variants[0].slots[0].flow[0].count,
  ]).sort()
  const initial = await read()
  await importSharedSchemes(pack({ a }))
  assert.deepEqual(await read(), [['A', 789, 2], ['B', 456, 1]])
  assert.deepEqual(initial, [['A', 123, 1], ['B', 456, 1]])
})

for (const field of ['id', 'name']) test('共用发布与存量读取不补齐原文缺失的 ' + field, async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  const original = good('缺少字段')
  delete original[field]
  const issue = schemeStructureIssue(original)
  assert.match(issue, /编号或名称/)
  seed('stored', original, {})
  await assert.rejects(importSharedSchemes(pack({ valid: good('正常'), '/有路径名': original })), /编号或名称/)
  assert.deepEqual((await listSharedSchemes()).map(row => row.name), ['旧正常'])
  const { quarantined } = await listAdminSharedSchemes()
  assert.deepEqual(quarantined.map(item => item.sourceKey), ['stored'])
  for (const item of quarantined) {
    assert.equal(item.reason, issue)
    assert.deepEqual((await readSharedSchemeRecovery(item.id)).entries[0].raw, original)
  }
})

test('现行库里损坏的单套流程不参与依赖收集，其他方案仍可读取并能取回坏行', async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  const broken = { ...good('坏流程'), slots:[null] }
  seed('corrupt', broken, {})
  assert.deepEqual((await listSharedSchemes()).map(row=>row.name),['旧正常'])
  const { quarantined } = await listAdminSharedSchemes()
  assert.equal(quarantined.length,1)
  assert.match(quarantined[0].reason,/招式流程/)
  assert.deepEqual((await readSharedSchemeRecovery(quarantined[0].id)).entries[0].raw, broken)
})

test('现行库存量方案缺失或损坏自建列表时，独有预设不触发查询，原件可取回', async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  const slots = [{ flow:[{ id:'ref', count:1, skillId:'only-bad', skillSource:'preset' }] }]
  const missing = { ...good('缺失'), slots }
  delete missing.customSkills
  const originals = { missing, malformed:{ ...good('损坏'), slots, customSkills:{} } }
  for (const [id, entry] of Object.entries(originals)) seed(id, entry, {})
  assert.deepEqual((await listSharedSchemes()).map(row => row.name), ['旧正常'])
  const { quarantined } = await listAdminSharedSchemes()
  assert.deepEqual(quarantined.map(item => item.sourceKey).sort(), ['malformed', 'missing'])
  for (const item of quarantined) {
    assert.match(item.reason, /自建招式列表/)
    assert.deepEqual((await readSharedSchemeRecovery(item.id)).entries[0].raw, originals[item.sourceKey])
  }
  assert.ok(!pool.query.mock.calls.some(call => /FROM calculator_skills/.test(call.arguments[0])))
})

test('现行库的固定倍率损坏时不查该方案独有的招式，管理端可取回原件', async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  const broken = { ...good('坏倍率'), customSkills:[{ ...bSkill, baseMult:{} }] }
  seed('bad-fixed', broken, {})
  assert.deepEqual((await listSharedSchemes()).map(row => row.name), ['旧正常'])
  const { quarantined } = await listAdminSharedSchemes()
  assert.equal(quarantined.length, 1)
  assert.match(quarantined[0].reason, /skill-b.*固定倍率/)
  assert.deepEqual((await readSharedSchemeRecovery(quarantined[0].id)).entries[0].raw, broken)
  assert.ok(!pool.query.mock.calls.some(call => /FROM calculator_skills/.test(call.arguments[0])))
})

async function recoveryDownload(id) {
  const res = {
    set(name, value) { assert.deepEqual([name, value], ['Cache-Control', 'no-store']) },
    status(code) { assert.equal(code, 200); return this },
    json(envelope) { return JSON.parse(JSON.stringify(envelope)).data },
  }
  const text = await getSharedSchemeRecovery({ params: { id }, query: { format: 'json-text' } }, res)
  assert.equal(typeof text, 'string')
  const file = JSON.parse(text)
  assert.equal(file.type, 'zzz-hp-scheme-recovery')
  assert.equal(file.version, 1)
  return text
}

for (const mode of ['merge','replace']) {
  test(mode + ' 覆盖前后下载原件和依赖均保留大整数，仅完全相同的原件去重', async t => {
    const { seedJson } = fakeDb(t, { legacyBad: false })
    const key = sharedSchemeId('', 'B')
    const broken = value => ({ ...good('B'), customSkills: [{ ...bSkill, id: 'x'.repeat(510), skillTypes: { value } }] })
    const originals = [
      ['9007199254740993', null],
      ['9007199254740992', null],
      ['9007199254740993', '9007199254740993'],
      ['9007199254740993', '9007199254740992'],
    ]
    for (const [value, ref] of [...originals, originals[0]]) {
      const payload = JSON.stringify(broken('number')).replace('"number"', value)
      const dependencies = ref ? '{"ref":' + ref + '}' : '{}'
      seedJson(key, payload, dependencies)
      const stored = JSON.stringify((await readSharedSchemeRecovery('existing:' + key)).entries[0])
      assert.ok(stored.includes('"value":' + value) && stored.includes('"dependencies":' + dependencies))
      assert.match(await recoveryDownload('existing:' + key), new RegExp('"value":\\s*' + value))
      await importSharedSchemes(pack({ b: good('B') }), { mode })
    }
    const { quarantined } = await listAdminSharedSchemes()
    assert.equal(quarantined.length, originals.length)
    const downloaded = new Set()
    for (const item of quarantined) {
      const file = await recoveryDownload(item.id)
      const [entry] = JSON.parse(file, (key, value, context) =>
        key === 'value' || key === 'ref' ? context.source : value).entries
      const number = entry.raw.customSkills[0].skillTypes.value
      assert.deepEqual(entry.raw, broken(number))
      downloaded.add([number, entry.dependencies.ref].join('/'))
    }
    assert.deepEqual(downloaded, new Set(originals.map(pair => pair.join('/'))))
    assert.deepEqual((await listSharedSchemes()).find(item => item.id === key).payload, good('B'))
  })

  test(mode + ' 旧行依赖为 SQL NULL、JSON null 或空对象时均能保留原件', async t => {
    const { seedJson } = fakeDb(t, { legacyBad: false })
    for (const [name, dependencies] of [['SQL 空值', null], ['JSON 空值', 'null'], ['空对象', '{}']]) {
      const key = sharedSchemeId('', name)
      const original = { ...bad, name }
      seedJson(key, JSON.stringify(original), dependencies)
      await importSharedSchemes(pack({ entry: good(name) }), { mode })
      const archived = (await listAdminSharedSchemes()).quarantined.find(item => item.sourceKey === key)
      const [item] = (await readSharedSchemeRecovery(archived.id)).entries
      assert.deepEqual(item.raw, original)
      assert.deepEqual(item.dependencies, JSON.parse(dependencies))
    }
  })

  test(mode + ' 覆盖超长招式编号的坏倍率方案时只缩短隔离原因，正常写入并保留原件', async t => {
    const { seed } = fakeDb(t, { legacyBad:false })
    const key = sharedSchemeId('', '旧方案')
    const broken = { ...good('旧方案'), customSkills:[{ ...bSkill, id:'long-' + 'x'.repeat(505), baseMult:{} }] }
    seed(key, broken, {})
    const replacement = good('旧方案')
    const result = await importSharedSchemes(pack({ replacement }), { mode })
    assert.deepEqual(result.ids, [key])
    assert.deepEqual((await listSharedSchemes()).find(row => row.id === key).payload, replacement)
    const { quarantined } = await listAdminSharedSchemes()
    assert.equal(quarantined.length, 1)
    assert.equal(quarantined[0].sourceKey, key)
    assert.match(quarantined[0].reason, /long-.*固定倍率/)
    const [original] = (await readSharedSchemeRecovery(quarantined[0].id)).entries
    assert.deepEqual(original.raw, broken)
    assert.deepEqual(original.dependencies, {})
  })
}

test('存量共用方案复制故障直接上报，不能把健康记录列为隔离或当作旧坏行覆盖', async t => {
  const {seed,trace} = fakeDb(t, {legacyBad:false})
  const entry = good('B')
  seed(sharedSchemeId('',entry.name),entry,{})
  const clone = globalThis.structuredClone
  const fault = new Error('临时复制失败')
  const mock = t.mock.method(globalThis,'structuredClone',(value,options) => {
    if (value?.name === 'B' && value.id === entry.id) throw fault
    return clone(value,options)
  })
  await assert.rejects(listSharedSchemes(), error => error === fault)
  await assert.rejects(listAdminSharedSchemes(), error => error === fault)
  await assert.rejects(importSharedSchemes(pack({other:{ ...entry, id:'new' }})), error => error === fault)
  assert.ok(trace.includes('rollback'))
  mock.mock.restore()
  const {schemes,quarantined} = await listAdminSharedSchemes()
  assert.equal(schemes.length,2)
  assert.deepEqual(quarantined,[])
  assert.deepEqual((await listSharedSchemes()).find(row=>row.name === 'B').payload.id,entry.id)
})

for (const field of ['skillId', 'skillSource']) {
  test('存量方案的 ' + field + ' 无法转成字符串时保留原件，健康方案仍可读', async t => {
    const { seed } = fakeDb(t, { legacyBad: false })
    const row = { id:'bad-row', skillId:'x', skillSource:'preset', count:1, [field]:{toString:'invalid'} }
    const damaged = { ...good('引用损坏'), slots:[{flow:[row]}] }
    const mixed = { ...good('多套'), flowVariants:{ activeId:'ok', variants:[
      {id:'broken', name:'损坏流程', kind:'editable', slots:damaged.slots},
      {id:'ok', name:'健康流程', kind:'editable', slots:[{flow:[]}]},
    ] } }
    seed('single', damaged, {})
    seed('multiple', mixed, {})
    assert.deepEqual((await listSharedSchemes()).map(r => r.name), ['旧正常'])
    const { quarantined } = await listAdminSharedSchemes()
    assert.deepEqual(quarantined.map(r => r.sourceKey), ['single','multiple'])
    for (const item of quarantined) {
      assert.match(item.reason, /槽位 1 第 1 行.*bad-row.*招式编号或来源非法/)
      assert.doesNotMatch(item.reason, /TypeError|toString|primitive value/)
      const original = await readSharedSchemeRecovery(item.id)
      assert.deepEqual(original.entries[0].raw, item.sourceKey === 'single' ? damaged : mixed)
    }
  })
}

test('待补增益引用损坏不进入目录查询，保留可下载的整份原件', async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  const invalid = { ...good('坏引用'), panelState:{extraGains:[{effects:[{
    skillTargetsPendingReview:true, pendingCustomSkillRefs:[{skillId:[],skillSource:'custom'}],
  }]}]} }
  seed('badref', invalid, {})
  assert.deepEqual((await listSharedSchemes()).map(row => row.name),['旧正常'])
  const { quarantined } = await listAdminSharedSchemes()
  assert.equal(quarantined.length,1)
  assert.match(quarantined[0].reason,/待补证据无效/)
  assert.deepEqual((await readSharedSchemeRecovery(quarantined[0].id)).entries[0].raw,invalid)
})

test('整份替换：旧正常区替换，新损坏拒绝且旧损坏可见可导出，公开列表仅返回 A/C', async (t) => {
  fakeDb(t)
  const before = await listAdminSharedSchemes()
  assert.equal(before.quarantined[0].id, 'existing:old-bad')
  assert.equal((await readSharedSchemeRecovery('existing:old-bad')).entries[0].raw, false)
  await assert.rejects(updateSharedScheme('old-bad', { enabled: true }), /只读/)
  await assert.rejects(importSharedSchemes(pack({ a: good('A'), b: bad, c: good('C'), raw: 'true' }), { mode: 'replace' }))
  const summary = await importSharedSchemes(pack({ a: good('A'), c: good('C') }), { mode: 'replace' })
  assert.deepEqual([summary.imported, summary.quarantined, summary.replaced], [2, 0, true])
  assert.deepEqual((await listSharedSchemes()).map((x) => x.name), ['A', 'C'])
  const { schemes, quarantined } = await listAdminSharedSchemes()
  assert.deepEqual(schemes.map((x) => x.name), ['A', 'C'])
  assert.equal(quarantined.length, 1)
  assert.ok(quarantined.every((x) => !Object.hasOwn(x, 'raw')))
  assert.equal((await readSharedSchemeRecovery(quarantined[0].id)).entries[0].raw, false)
})

test('整份替换：文件里没有任何正常条目，拒绝，不清空原库', async (t) => {
  const db = fakeDb(t)
  await assert.rejects(importSharedSchemes(pack({ b: bad }), { mode: 'replace' }))
  assert.deepEqual((await listSharedSchemes()).map((x) => x.id), ['old-good'])
  assert.ok(!db.trace.includes('replace'))
})

test('合并：坏条目不覆盖旧正常方案，重复导入不重复归档', async (t) => {
  fakeDb(t, { legacyBad: false })
  await assert.rejects(importSharedSchemes(pack({ a: good('A'), b: { ...bad, name: '旧正常' } })))
  const uploaded = pack({ a: { ...mixedEntry(isolatedFlow), name: 'A' } })
  await importSharedSchemes(uploaded, { mode: 'merge' })
  await importSharedSchemes(uploaded, { mode: 'merge' })
  assert.deepEqual((await listSharedSchemes()).map((x) => x.name), ['旧正常', 'A'])
  assert.equal((await listAdminSharedSchemes()).quarantined.length, 1)
})

test('隔离留档失败则整批回滚，不能清掉旧库', async (t) => {
  const db = fakeDb(t, { failArchive: true, legacyBad: false })
  await assert.rejects(importSharedSchemes(pack({ a: good('A'), b: mixedEntry(isolatedFlow) }), { mode: 'replace' }), /留档写入失败/)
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

test('公开读取新旧多流程时剔除隔离原文并保留全部定义，原文仍能在管理侧追溯', async t => {
  fakeDb(t, { legacyBad: false })
  const secret = 'PRIVATE-UNRELATED'
  const old = { id: 'old', name: '旧', kind: 'isolated', reason: '公式冲突',
    rawJson: JSON.stringify({ customSkills: [{ id: 'x', note: secret }] }) }
  const broken = { id: 'bad', kind: 'editable', name: '损坏', slots: [
    { flow: null, note: secret }] }
  const healthy = { id: 'ok', name: '可用', kind: 'editable',
    slots: [{ flow: [] }] }
  const mixed = { ...good('混合'), flowVariants: { activeId: 'ok', variants: [old, broken, healthy] } }
  const all = { ...good('全部隔离'), flowVariants: { activeId: 'old', variants: [old] } }
  const input = pack({ mixed, all })
  mixed.customSkills.push({ ...bSkill, id: 'x', note: '已发布的定义' })
  await assert.rejects(importSharedSchemes(input, { mode: 'replace' }))
  mixed.flowVariants.variants = [old, healthy]
  await importSharedSchemes(pack({ mixed }), { mode: 'replace' })
  const publicRows = await listSharedSchemes()
  assert.equal(JSON.stringify(publicRows).includes(secret), false)
  assert.ok(publicRows[0].payload.customSkills.some(s=>s.note==='已发布的定义'))
  assert.deepEqual(publicRows.map(row => row.name), ['混合'])
  assert.deepEqual(publicRows[0].payload.flowVariants, { activeId: 'ok', variants: [healthy] })
  assert.equal(Object.hasOwn(publicRows[0].payload, 'slots'), false)
  assert.deepEqual(publicRows[0].dependencies, {})
  assert.deepEqual((await listSharedSchemes({ includePayload: false })).map(row => row.name), ['混合'])
  const admin = await listAdminSharedSchemes()
  assert.deepEqual(admin.schemes.map(row => row.name), ['混合'])
  for (const item of [mixed]) {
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
    format_version:9, id: String(i), name: '存量' + i, enabled: 1, dependencies: '{}',
    payload: JSON.stringify({ ...good('存量'), flowVariants: { activeId: 'v', variants } }),
  }))
  t.mock.method(pool, 'query', async sql => sql.includes('FROM calculator_shared_scheme_v9') ? [rows] : [[]])
  const result = await listSharedSchemes()
  assert.deepEqual(result.map(x => x.id), ['0'])
  assert.deepEqual(result[0].dependencies, {})
  const { slots, ...entry } = good('存量')
  assert.deepEqual(result[0].payload, { ...entry, flowVariants: { activeId: 'v', variants: [ok] } })
})

const privateSkill = { ...bSkill, id: 'x', note: 'PRIVATE-SKILL' }
const singleSlot = (fields = {}) => ({
  flow: [{ id: 'r', skillId: 'x', skillSource: 'custom', count: 1, ...fields }] })
const brokenFlow = { id: 'broken', name: '坏', kind: 'editable', slots: [singleSlot({ critMode: 'corrupt' })] }
const isolatedFlow = { id: 'bad', name: '坏', kind: 'isolated', rawJson: JSON.stringify(brokenFlow), reason: '旧隔离' }
const mixedEntry = (broken = brokenFlow) => ({ ...good('混合'), flowVariants: { activeId: 'ok',
  variants: [broken, { id: 'ok', name: '好', kind: 'editable', slots: [] }] } })

const presetEntry = skillId => ({ ...good('预设'), slots: [
  singleSlot({ skillId, skillSource: 'preset' }),
] })
const followingSkill = { ...presetSkillRow('copy'), cloned_from_skill_id: 'origin', clone_relation_mode: 'follow' }

test('管理列表在没有可选流程时显示实际损坏位置，同号流程不误报某一套的行错误', async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  const a = { ...brokenFlow, id: 'dup', slots: [singleSlot({ count: -1 })] }
  const b = { ...a, name: '乙', slots: [] }
  const ok = { ...b, id: 'ok', name: '可用' }
  seed('lost', { ...good('无当前套'), flowVariants: { activeId: 'gone', variants: [a] } }, {})
  const reasons = new Set()
  for (const variants of [[a, b, ok], [b, a, ok]]) {
    const entry = { ...good('重复'), flowVariants: { activeId: 'dup', variants } }
    seed('dup', entry, {})
    const { quarantined } = await listAdminSharedSchemes()
    const reason = quarantined.find(item => item.sourceKey === 'lost').reason
    assert.match(reason, /没有可用流程.*槽位 1.*次数/)
    assert.doesNotMatch(reason, /选择可用流程/)
    reasons.add(quarantined.find(item => item.sourceKey === 'dup').reason)
    assert.throws(() => buildSharedSchemeRows(pack({ entry })), error =>
      /流程编号重复/.test(error.message) && !error.message.includes('次数'))
  }
  assert.equal(reasons.size, 1)
  assert.match([...reasons][0], /流程编号重复/)
})

test('管理摘要保留单套和多套的缺失原因与位置，截短展示不截短实际引用', async t => {
  const { seed } = fakeDb(t, { legacyBad: false })
  for (const length of [300, 800]) {
    const id = 'long-' + 'x'.repeat(length - 10) + '-last'
    const single = presetEntry(id)
    const multi = { ...good('多套'), flowVariants: { activeId: 'bad', variants: [
      { id: 'bad', name: '坏套', kind: 'editable', slots: single.slots },
    ] } }
    for (const entry of [single, multi]) {
      seed('stored', entry, {})
      pool.query.mock.resetCalls()
      const [item] = (await listAdminSharedSchemes()).quarantined
      assert.ok(item.reason.length <= 500)
      assert.match(item.reason, /槽位 1.*行1.*long-.*缺少可用招式/)
      assert.ok(pool.query.mock.calls.some(({ arguments: [sql, params] }) =>
        /FROM calculator_skills/.test(sql) && params[0].includes(id)))
      assert.deepEqual((await readSharedSchemeRecovery(item.id)).entries[0].raw, entry)
    }
  }
})

for (const id of ['origin', 'copy']) test('预设或跟随源倍率未切换时，招式列表、共用发布与预检一致拒绝 ' + id, async t => {
  const presetSkills = [followingSkill, { ...presetSkillRow('origin'), multiplier_mode: null }]
  const { trace, seed } = fakeDb(t, { legacyBad: false, presetSkills })
  const payload = presetEntry(id)
  const error = { code: 'SKILL_MIGRATION_REQUIRED', ids: ['origin'] }
  await assert.rejects(listSkills(), error)
  await assert.rejects(importSharedSchemes(pack({ payload }), { mode: 'replace' }), error)
  assert.deepEqual(trace, ['begin', 'rollback', 'release'])
  assert.deepEqual((await listSharedSchemes()).map(row => row.id), ['old-good'])
  seed('stored', payload, {})
  await assert.rejects(preflightSharedSchemes(pool), error)
  await assert.rejects(listSharedSchemes(), error)
})

test('共用方案目录与招式列表返回同一份跟随源的有效定义', async t => {
  const presetSkills = [followingSkill, { ...presetSkillRow('origin'), base_mult: 80 }]
  fakeDb(t, { legacyBad: false, presetSkills })
  const payload = presetEntry('copy')
  const { definitions } = await readSchemePresets(pool, [], [payload])
  assert.deepEqual(definitions, await listSkills())
  assert.equal(definitions.find(row => row.id === 'copy').baseMult, 80)
  assert.equal((await importSharedSchemes(pack({ payload }))).imported, 1)
  assert.deepEqual(await preflightSharedSchemes(pool), [])
})

test('共用发布与预检均拒绝损坏的环境勾选及角色不匹配的专属出招', async t => {
  const { seed } = fakeDb(t, { legacyBad: false, presetSkills: [presetSkillRow('owned')] })
  const invalidChecks = { ...good('环境'), envBuffChecks: {
    team: [{ sourceKey: 'buff', effects: [{ id: 'effect', manual: 'false' }] }], bySlot: {},
  } }
  const wrongActor = { ...presetEntry('owned'), teamSlots: [{ agentId: 'b' }] }
  for (const [entry, reason] of [[invalidChecks, /环境增益/], [wrongActor, /专属招式.*a.*b/]]) {
    await assert.rejects(importSharedSchemes(pack({ entry }), { mode: 'replace' }), reason)
    seed('stored', entry, {})
    await assert.rejects(preflightSharedSchemes(pool), reason)
    assert.deepEqual((await listSharedSchemes()).map(row => row.id), ['old-good'])
  }
})

test('只有坏单流程、缺必需字段或损坏配装的包不能替换正常库，存量也不可见', async t => {
  const { trace, seed } = fakeDb(t, { legacyBad: false })
  const invalid = [{ slots: brokenFlow.slots }, { slots: [singleSlot({ count: 'bad' })] },
    { slots: [singleSlot({ buffOverrides: { disabledEffectIds: [42] } })] },
    { teamSlots: [{ discBuild: {} }] }, { savedAt: undefined }, { panelState: undefined }]
  const schemes = Object.fromEntries(invalid.map((value, i) => [i, { ...good('坏' + i), ...value }]))
  await assert.rejects(importSharedSchemes(pack(schemes), { mode: 'replace' }))
  assert.deepEqual((await listSharedSchemes()).map(r => r.name), ['旧正常'])
  assert.ok(!trace.includes('replace'))
  for (const [id, payload] of Object.entries(schemes)) seed(id, { ...payload, customSkills: [privateSkill] }, {})
  assert.deepEqual((await listSharedSchemes()).map(r => r.name), ['旧正常'])
})

for (const [name, badPart, skill] of [
  ['无类型', { ...brokenFlow, kind: undefined }, privateSkill],
]) test('拒绝未经隔离的损坏套，保留原库 ' + name, async t => {
  fakeDb(t, { legacyBad: false })
  const item = { ...mixedEntry(badPart), customSkills: [skill] }
  await assert.rejects(importSharedSchemes(pack({ item, c: good('C') })))
  assert.deepEqual((await listSharedSchemes()).map(row => row.name), ['旧正常'])
})

for (const failArchive of [false, true]) test('删除存量混合行须先留档，失败保留原件 ' + failArchive, async t => {
  const { seed } = fakeDb(t, { legacyBad: false, failArchive })
  const item = { ...mixedEntry(isolatedFlow), customSkills: [privateSkill] }
  seed('old-good', item, {})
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
  assert.deepEqual(data.raw.customSkills, [privateSkill])
})

for (const changes of [{ multiplierMode: 'forged' }, { multiplierCorrectionPercent: 0 },
  { multiplierCorrectionPercent: undefined, baseMult: 0 }]) {
  test('个人招式无效时不替换可用库，混合包保留健康流程 ' + JSON.stringify(changes), async t => {
    fakeDb(t, { legacyBad: false })
    const customSkills = [{ ...privateSkill, ...changes }]
    const invalid = { ...good('坏'), slots: [singleSlot()] }
    await assert.rejects(importSharedSchemes(pack({ invalid: { ...invalid, customSkills } }), { mode: 'replace' }))
    assert.deepEqual((await listSharedSchemes()).map(r => r.name), ['旧正常'])
  })
}

test('已隔离的原文只供追溯提取依赖，空原因也不能丢失', async t => {
  fakeDb(t, { legacyBad: false })
  const isolated = { id: 'bad', name: '坏', kind: 'isolated', rawJson: JSON.stringify(brokenFlow), reason: '' }
  await importSharedSchemes(pack({ mixed: { ...mixedEntry(isolated), customSkills: [privateSkill] } }))
  const visible = await listSharedSchemes()
  assert.equal(visible.find(item => item.name === '混合').payload.customSkills[0].id, privateSkill.id)
  assert.equal(JSON.stringify(visible).includes('rawJson'), false)
  const [row] = (await listAdminSharedSchemes()).quarantined
  assert.ok(row)
  const [item] = (await readSharedSchemeRecovery(row.id)).entries
  assert.deepEqual(item.raw.customSkills, [privateSkill])
  assert.deepEqual(item.raw.flowVariants.variants[0], isolated)
})

for (const [field, value] of Object.entries({
  customSkills: { x: privateSkill }, skillGroups: { bGroup }, version: 7, dirs: [], entries: [],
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
  const item = { ...good('组'), slots: [singleSlot({ skillId:'skill-b',skillSource:'custom' })] }
  for (const changes of [{ name: '' }, { members: {} }, { members: [...bGroup.members, { skillId: null }] }]) {
    const deps = { customSkills: [bSkill], skillGroups: [{ ...bGroup, ...changes }] }
    seed('invalid', item, deps)
    await assert.rejects(importSharedSchemes({ ...pack({ item }), ...deps }, { mode: 'replace' }), /技能组/)
    assert.ok(!(await listSharedSchemes()).some(row => row.id === 'invalid'))
  }
  assert.deepEqual(trace, [])
})

test('共用方案发布、存量读取和数据库预检都拒绝预设同号的自建招式', async t => {
  const { seed, trace } = fakeDb(t, { legacyBad: false, presetSkills: [presetSkillRow('x')] })
  const payload = { ...good('冲突'), slots: [singleSlot()], customSkills: [{ ...bSkill, id: 'x' }] }
  const deps = {}
  seed('shadow', payload, deps)
  await assert.rejects(importSharedSchemes({ ...pack({ payload }), ...deps }, { mode: 'replace' }), /官方.*冲突.*x/)
  assert.deepEqual(trace, ['begin', 'rollback', 'release'])
  assert.ok(!(await listSharedSchemes()).some(s => s.id === 'shadow'))
  const { planSkillFormulas } = await import('./migrate-skill-formulas.mjs')
  const db = { query: async sql => {
    if (sql.includes('information_schema.tables')) return [[{ TABLE_NAME: 'calculator_shared_scheme_v9' }]]
    if (sql.startsWith('SHOW COLUMNS')) return [[{ Default: 'normal' }]]
    if (sql.startsWith('SELECT * FROM calculator_skills')) return [[presetSkillRow('x')]]
    if (sql.includes('FROM calculator_skills')) return [[{ id: 'x', damageType: 'normal' }]]
    if (sql.includes('FROM calculator_shared_scheme_v9')) return [[{ id: 'shadow',format_version:9, dependencies: deps, payload }]]
    return [[]]
  } }
  await assert.rejects(planSkillFormulas(db), /官方.*冲突.*x/)
})

test('不允许任何随包组，等价副本也不能发布', async t => {
  const preset = { id: 'g', name: '预设', members: JSON.stringify([{ skillId: 'a', count: 0 }]) }
  const { seed } = fakeDb(t, { legacyBad: false, presetGroups: [preset], presetSkills: [presetSkillRow('a')] })
  const payload = { ...good('预设'), slots: [singleSlot({ skillId: 'a',skillSource:'preset' })] }
  const withCount = count => ({ skillGroups: [{ ...preset, members: [{ skillId: 'a', count }] }] })
  seed('same', payload, withCount(0))
  seed('changed', payload, withCount(1))
  const rows = await listSharedSchemes()
  assert.ok(!rows.some(s => s.id === 'same'))
  assert.ok(!rows.some(s => s.id === 'changed'))
  await assert.rejects(importSharedSchemes({ ...pack({ payload }), ...withCount(1) }, { mode: 'replace' }), /技能组/)
  assert.ok(!(await listSharedSchemes()).some(s => s.id === 'same'))
})

for (const invalid of [{ id: 'g' }, ['g'], false, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
  test('本方案拒绝损坏的所属组 ' + JSON.stringify(invalid), () => {
    const bad = { ...bSkill, ownerGroupId: invalid }
    for (const rows of [[bad], [bad, bSkill], [bSkill, bad]]) {
      const data = structuredClone(rows)
      assert.throws(() => localSkillDefinitions({ customSkills: data }))
      assert.deepEqual(data, rows)
    }
  })
}

const presetId = 'sk-yixuan-nk-1371010-main'
for (const [id, source, supplied] of [[presetId, 'custom', false], ['own', 'preset', true], ['lost', 'preset', false]]) {
  const label = source + '/' + id
  const presetSkills = id === presetId ? [presetSkillRow(id)] : []
  const customSkills = supplied ? [{ ...bSkill, id }] : []
  const slot = singleSlot({ skillId: id, skillSource: source })
  const mixed = { ...mixedEntry({ ...brokenFlow, slots: [slot] }), customSkills }
  const row = { ...good('单套'), slots: [slot], customSkills }

  for (const existing of [false, true]) {
    test((existing ? '存量读取' : '新发布') + '在裁剪前检查实际引用的招式来源 ' + label, async t => {
      const { seed } = fakeDb(t, { legacyBad: false, presetSkills })
      if (existing) seed('stored', mixed, {})
      else await assert.rejects(importSharedSchemes(pack({ mixed })))
      assert.ok(!(await listSharedSchemes()).some(item => item.name === '混合'))
      if (!existing) return
      const [archived] = (await listAdminSharedSchemes()).quarantined
      assert.ok(archived.reason.includes(id), archived.reason)
      const [original] = (await readSharedSchemeRecovery(archived.id)).entries
      assert.deepEqual(original.raw, mixed)
    })
  }

  test('错误来源单套不得清空原库 ' + label, async t => {
    fakeDb(t, { legacyBad: false, presetSkills })
    await assert.rejects(importSharedSchemes(pack({ row }), { mode: 'replace' }))
    assert.deepEqual((await listSharedSchemes()).map(item => item.name), ['旧正常'])
  })

  test('倍率不变时数据库预检也应检查正文实际使用的来源 ' + label, async () => {
    const { planSkillFormulas } = await import('./migrate-skill-formulas.mjs')
    const db = { query: async sql => {
      assert.match(sql, /^(SELECT|SHOW)/)
      if (sql.includes('information_schema.tables')) return [[{ TABLE_NAME: 'calculator_shared_scheme_v9' }]]
      if (sql.startsWith('SHOW COLUMNS')) return [[{ Default: 'normal' }]]
      if (sql.startsWith('SELECT * FROM calculator_skills')) return [presetSkills]
      if (sql.includes('FROM calculator_skills')) return [presetSkills.map(row => ({ id: row.id, damageType: row.damage_type }))]
      if (sql.includes('FROM calculator_shared_scheme_v9')) return [[{ id: 'sample', format_version:9, dependencies: {}, payload: JSON.stringify(mixed) }]]
      return [[]]
    } }
    await assert.rejects(planSkillFormulas(db), new RegExp('sample.*' + id))
  })
}

for (const [reason, fields] of [['缺少招式编号', { skillId: '' }], ['缺少来源', { skillSource: '' }]]) {
  for (const existing of [false, true]) {
    test((existing ? '存量读取' : '新发布') + '拒绝公开出招' + reason + '的流程', async t => {
      const { seed } = fakeDb(t, { legacyBad: false })
      const mixed = mixedEntry({ ...brokenFlow, slots: [singleSlot(fields)] })
      if (existing) seed('stored', mixed, {})
      else await assert.rejects(importSharedSchemes(pack({ mixed })))
      assert.ok(!(await listSharedSchemes()).some(item => item.name === mixed.name))
      if (!existing) return
      const [record] = (await listAdminSharedSchemes()).quarantined
      assert.match(record.reason, /招式编号或来源/)
      assert.deepEqual((await readSharedSchemeRecovery(record.id)).entries[0].raw, mixed)
    })
  }
}

test('管理员合并和替换整批拒绝重复角色，已存的错误原文仅对管理入口可见', async t => {
  const {seed, trace} = fakeDb(t, {legacyBad:false})
  const entry = { ...good('同一角色'), teamSlots:[{agentId:'a'}, {}, {agentId:'a'}] }
  seed('old',entry,{})
  for (const mode of ['merge','replace']) {
    await assert.rejects(importSharedSchemes(pack({ A:good('新'), 旧:entry }), {mode}), /旧.*角色 a .*1、3/)
    assert.ok(!trace.includes('commit') && !trace.includes('replace'))
    assert.deepEqual((await listSharedSchemes()).map(r=>r.id),['old-good'])
    const { quarantined } = await listAdminSharedSchemes()
    assert.match(quarantined[0].reason,/角色 a .*1、3/)
    const archive=await readSharedSchemeRecovery(quarantined[0].id)
    assert.deepEqual(archive.entries[0].raw,entry)
  }
})

test('切换前保留 v8 引用保护，完成后只检查当前发布记录，不在改名事务中建表', async () => {
  for (const upgraded of [false,true]) {
    const conn = { async query(sql) {
      assert.ok(sql.startsWith('SELECT '))
      if (sql.includes('_upgrade_backup')) {
        if (!upgraded) throw Object.assign(new Error('missing'), {code:'ER_NO_SUCH_TABLE'})
        return [[{id:1}]]
      }
      assert.match(sql,/FOR UPDATE$/)
      if (sql.includes('_v9')) return [[{name:'当前',payload:good('当前')}]]
      assert.ok(!upgraded)
      assert.match(sql,/_v8/)
      return [[{name:'原版',payload:{slotPanels:{b:{}}}}]]
    } }
    await assert.rejects(assertSharedSchemesAllowAgentRename(conn,'a'),/当前.*引用/)
    if (upgraded) await assertSharedSchemesAllowAgentRename(conn,'b')
    else await assert.rejects(assertSharedSchemesAllowAgentRename(conn,'b'),/原版.*引用/)
  }
})
