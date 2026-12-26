import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { upsertSkillGroup, deleteSkillGroup } from '../src/services/skillGroupService.js'
import { readOriginalSharedSchemes, upgradeV6SharedSchemes, listSharedSchemes } from '../src/services/sharedSchemeService.js'

const first = { skillId: 'a', count: 1, order: 0, includeInFlow: true }
const group = { name: '预设', agentId: 'a', members: [first] }
function groupFixture(t) {
  const writes = []
  const query = async (sql, args) => {
    if (/^(INSERT|UPDATE|DELETE)/.test(sql.trim())) writes.push(sql)
    if (sql.includes('FROM calculator_skills')) return [['a','b','private','follow'].filter(id => args[0].includes(id)).map(id => ({
      name: id, damage_type: 'normal', multiplier_mode: 'fixed', base_mult: 1,
      multiplier_correction_percent: 100, is_polar_disorder: 0,
      ...(id === 'follow' ? { clone_relation_mode: 'follow', cloned_from_skill_id: 'missing' } : {}),
      id, agent_id: id === 'b' ? 'b' : 'a', owner_group_id: id === 'private' ? 'g' : null,
    }))]
    if (sql.includes('character')) return [[{ element: '火' }]]
    return [[{ id: args?.[0], name: group.name, agent_id: 'a', members: JSON.stringify(group.members) }]]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'getConnection', async () => ({ query, beginTransaction() {}, commit() {}, rollback() {}, release() {} }))
  return writes
}
for (const change of [{ skillId: null }, { skillId: 'missing' }, { skillId: 'private' }, { skillId: 'b' }, { skillId: 'follow' },
  { includeInFlow: false }, { count: 0 }, { count: 1.5 }, { count: '2' }, { order: 0 }, { skillSource: 'custom' }, { ownerGroupId: 'g' }, { unboundReason: '旧记录' }]) {
  test('管理员保存拒绝损坏成员 ' + JSON.stringify(change), async t => {
    const writes = groupFixture(t)
    await assert.rejects(upsertSkillGroup({ ...group, members: [first, { ...first, order: 1, ...change }] }), /成员/)
    assert.deepEqual(writes, [])
  })
}

test('删除模板不删除历史私有招式', async t => {
  const writes = groupFixture(t)
  await deleteSkillGroup('g')
  assert.ok(writes.every(sql => !sql.includes('calculator_skills')))
})

test('管理员取回 v6 共用方案及恢复资料的原始文本', async t => {
  const original = [{ payload: '{"id":9007199254740993}', enabled: 0, sort_order: 15 }]
  t.mock.method(pool, 'query', async ({sql}) => {
    assert.match(sql, /^SELECT /)
    return [sql.includes('_v6') ? original : []]
  })
  const { tables } = await readOriginalSharedSchemes()
  assert.deepEqual(tables.calculator_shared_scheme_v6, original)
  assert.deepEqual(tables.calculator_shared_scheme_v6_recovery, original)
})

test('同时创建两个同名预设，使用独立编号且不覆盖', async t => {
  const writes = groupFixture(t)
  const [a, b] = await Promise.all([upsertSkillGroup(group), upsertSkillGroup(group)])
  assert.notEqual(a.id, b.id)
  assert.deepEqual(a.members, group.members)
  assert.equal(writes.length, 2)
  assert.ok(writes.every(sql => sql.startsWith('INSERT') && !sql.includes('DUPLICATE')))
})

function upgradeFixture(t) {
  const source = [0, 1].map(enabled => ({
    id: 'scheme' + enabled, name: '旧名称' + enabled, folder: '/旧', description: '说明',
    sort_order: 17 - enabled, enabled, format_version: 6,
    payload: JSON.stringify({
      id: 'source', name: '原始方案', savedAt: 1, panelState: {}, teamSlots: [{ agentId: 'a' }],
      slots: [{ prepared: [{ id: 'p', skillId: enabled ? 's' : 'local', skillSource: enabled ? 'preset' : 'custom', triggerAgentId: 'a' }],
        flow: [{ id: 'r', count: 1, preparedId: 'p' }] }],
    }),
    dependencies: JSON.stringify({ customSkills: enabled ? [] : [
      { id: 'local', name: '自建', damageType: 'normal', multiplierMode: 'fixed', baseMult: 100 },
    ] }),
  }))
  const db = { source, live: [], fail: false, rollback: 0 }
  let staged
  const query = async (statement, args) => {
    const sql = typeof statement === 'string' ? statement : statement.sql
    if (sql.includes('CREATE TABLE') || /^SELECT [*] FROM calculator_shared_scheme(_recovery)?$/.test(sql)) return [[]]
    if (sql.startsWith('SELECT * FROM calculator_shared_scheme_v6_recovery')) return [[{ id: 'old' }]]
    if (sql.startsWith('SELECT * FROM calculator_shared_scheme_v6')) return [structuredClone(source)]
    if (sql.includes('FROM calculator_shared_scheme_v7')) {
      const rows = staged ?? db.live
      return [sql.includes('AND enabled = 1') ? rows.filter(row => row.enabled) : rows]
    }
    if (sql.includes('FROM calculator_skills')) return [args[0].includes('s') ? [{
      id: 's', name: '预设', agent_id: 'a', damage_type: 'normal', multiplier_mode: 'fixed',
      base_mult: 1, multiplier_correction_percent: 100, is_polar_disorder: 0,
    }] : []]
    if (sql.includes('calculator_shared_scheme_v7_recovery')) { db.recovery = JSON.parse(args[4]); return [[]] }
    assert.match(sql, /^INSERT INTO calculator_shared_scheme_v7 /)
    if (db.fail && staged.length) throw new Error('第二条写入失败')
    const [id, name, folder, description, payload, dependencies, sort_order, enabled, format_version] = args
    staged.push({ id, name, folder, description, payload, dependencies, sort_order, enabled, format_version })
    return [[]]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'getConnection', async () => ({
    query,
    beginTransaction() { staged = structuredClone(db.live) },
    rollback() { db.rollback++; staged = undefined },
    commit() { db.live = staged; staged = undefined },
    release() {},
  }))
  return db
}

test('v6 原件变更、写入失败均回滚，重试升级保留停用状态、排序与实际依赖，重开后不能重复发布', async t => {
  const db = upgradeFixture(t)
  const { revision } = await readOriginalSharedSchemes()
  db.source[0].sort_order++
  await assert.rejects(upgradeV6SharedSchemes(revision), /变化/)
  assert.deepEqual(db.live, [])
  const original = structuredClone(db.source)
  const current = await readOriginalSharedSchemes()
  db.fail = true
  await assert.rejects(upgradeV6SharedSchemes(current.revision), /第二条写入失败/)
  assert.deepEqual(db.live, [])
  assert.equal(db.rollback, 2)
  db.fail = false
  assert.deepEqual(await upgradeV6SharedSchemes(current.revision), { imported: 2, notices: [] })
  assert.deepEqual((await listSharedSchemes()).map(row => row.id), ['scheme1'])
  const records = await listSharedSchemes({ enabledOnly: false })
  assert.equal(records.length, 2)
  for (const [index, row] of records.entries()) {
    assert.equal(row.sortOrder, original[index].sort_order)
    assert.equal(row.name, original[index].name)
    assert.equal(row.version, 7)
    assert.equal(row.enabled, !!index)
    assert.equal(row.dependencies.customSkills.length, index ? 0 : 1)
    assert.deepEqual(row.payload.slots[0].flow, [{ id: 'r', count: 1, skillId: index ? 's' : 'local', skillSource: index ? 'preset' : 'custom', ownerAgentId: 'a', triggerAgentId: 'a' }])
  }
  await assert.rejects(upgradeV6SharedSchemes(current.revision), /未覆盖/)
  assert.deepEqual(await listSharedSchemes({ enabledOnly: false }), records)
  assert.deepEqual(db.source, original)
})

test('旧共用方案活动套损坏须选择健康套，选择前不发布整批', async t => {
  const db = upgradeFixture(t)
  const { slots, ...body } = JSON.parse(db.source[1].payload)
  const good = { id: 'good', name: '正常', kind: 'editable', slots }
  const bad = { ...good, id: 'bad', slots: [{ prepared: [], flow: slots[0].flow }] }
  db.source[1].payload = JSON.stringify({ ...body, flowVariants: { activeId: 'bad', variants: [bad, good] } })
  const { revision } = await readOriginalSharedSchemes()
  const result = await upgradeV6SharedSchemes(revision)
  assert.deepEqual(result.choice.options.map(o => o.id), ['good'])
  assert.deepEqual(db.live, [])
  await assert.rejects(upgradeV6SharedSchemes(revision, { scheme1: 'bad' }), /选择/)
  assert.deepEqual(db.live, [])
  assert.equal((await upgradeV6SharedSchemes(revision, { scheme1: 'good' })).imported, 2)
  const archive = JSON.parse(db.live[1].payload).flowVariants
  assert.equal(archive.activeId, 'good')
  assert.deepEqual(archive.variants.map(v => v.id), ['good'])
  assert.deepEqual(db.recovery.flowVariants.variants[0], bad)
})

test('空表导入保留原组 ID，多组失败整批回滚', async t => {
  const { importCalculatorBuffSnapshot } = await import('../src/services/calculatorBuffSnapshotService.js')
  const rows = new Map()
  let staged
  const query = async (sql, args) => {
    if (sql.includes('FROM calculator_skills')) return [[{ id: 'a', name: 'a', agent_id: 'a', damage_type: 'normal',
      multiplier_mode: 'fixed', base_mult: 1, multiplier_correction_percent: 100, is_polar_disorder: 0 }]]
    if (sql.includes('FROM `character`')) return [[{ element: '火' }]]
    if (sql.includes('FROM calculator_skill_groups WHERE')) return [[...staged.values()].filter(row => row.id === args[0])]
    if (sql.startsWith('INSERT INTO calculator_skill_groups')) {
      const [agent_id, name, note, members, id] = args
      if (id === 'fail') throw Error('注入第二组失败')
      staged.set(id, { id, name, agent_id, note, members })
    }
    return [[]]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'getConnection', async () => ({ query, beginTransaction() { staged = new Map(rows) },
    commit() { for (const [k,v] of staged) rows.set(k,v) }, rollback() { staged = null }, release() {} }))
  const skillGroups = ['first','fail'].map(id => ({ ...group, id }))
  await assert.rejects(importCalculatorBuffSnapshot({ skillGroups }), /注入第二组失败/)
  assert.equal(rows.size, 0)
  await importCalculatorBuffSnapshot({ skillGroups: skillGroups.slice(0,1) })
  assert.deepEqual([...rows.keys()], ['first'])
})
