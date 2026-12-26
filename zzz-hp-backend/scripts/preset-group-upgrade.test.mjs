import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { upsertSkillGroup, deleteSkillGroup } from '../src/services/skillGroupService.js'
import { readOriginalSharedSchemes, upgradeV7SharedSchemes, listSharedSchemes } from '../src/services/sharedSchemeService.js'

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
  t.mock.method(pool, 'query', async request => {
    const sql = request.sql ?? request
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
    id: 'scheme' + enabled, name: '同名', folder: '/旧', description: '说明',
    sort_order: 17 - enabled, enabled, format_version: 7,
    payload: JSON.stringify({
      id: 'source', name: '原始方案', savedAt: 1, panelState: {}, teamSlots: [{ agentId: 'a' }],
      slots: [{ flow: [{ id: 'r', count: 1, skillId: 'local', skillSource: 'custom' }] }],
    }),
    dependencies: JSON.stringify({ customSkills: [
      { id: 'local', source: 'custom', name: '自建', damageType: 'normal', multiplierMode: 'fixed', baseMult: enabled ? 900 : 300 },
      { id: 'unused', source: 'custom', name: '未使用', damageType: 'normal', multiplierMode: 'fixed', baseMult: 100 },
    ], skillGroups: [] }),
  }))
  const db = { source, oldRecovery: [{ id: 'broken', raw_record: '{"id":9007199254740993}' }],
    target: { live: [], recovery: [], backup: [] }, fail: '', rollback: 0 }
  let staged
  const query = async (request, args) => {
    const sql = (request.sql ?? request).trim()
    const target = staged ?? db.target
    if (sql.startsWith('CREATE TABLE')) {
      assert.match(sql, /calculator_shared_scheme_v8/)
      return [[]]
    }
    if (sql.startsWith('SELECT')) {
      if (sql.includes('FROM calculator_shared_scheme_v7_recovery')) return [db.oldRecovery]
      if (sql.includes('FROM calculator_shared_scheme_v7 ')) return [source]
      if (sql.includes('FROM calculator_shared_scheme_v8_v7_backup')) return [target.backup]
      if (sql.includes('FROM calculator_shared_scheme_v8_recovery')) return [target.recovery]
      if (sql.includes('FROM calculator_shared_scheme_v8')) {
        return [target.live.filter(row => !sql.includes('AND enabled = 1') || row.enabled)]
      }
      return [[]]
    }
    assert.ok(staged)
    assert.match(sql, /^INSERT INTO calculator_shared_scheme_v8/)
    if (sql.includes('_v7_backup')) {
      if (db.fail === '备份') throw Error('备份失败')
      staged.backup.push({ snapshot: args[0] })
    } else if (sql.includes('_recovery')) {
      if (db.fail === '恢复') throw Error('恢复失败')
      staged.recovery.push({ id: args[0], source_key: args[1], raw: JSON.parse(args[4]) })
    } else {
      if (db.fail === '第二条' && staged.live.length === 1) throw Error('第二条失败')
      const [id, name, folder, description, payload, dependencies, sort_order, enabled, format_version] = args
      staged.live.push({ id, name, folder, description, payload, dependencies, sort_order, enabled, format_version })
    }
    return [[]]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'getConnection', async () => ({
    query,
    beginTransaction() { staged = structuredClone(db.target) },
    rollback() { db.rollback++; staged = undefined },
    commit() { db.target = staged; staged = undefined },
    release() {},
  }))
  return db
}

test('v7 来源、恢复表或目标变化均阻止升级，备份、主表和恢复表任一失败整批回滚', async t => {
  const db = upgradeFixture(t)
  const { revision } = await readOriginalSharedSchemes()
  db.source[0].sort_order++
  await assert.rejects(upgradeV7SharedSchemes(revision), /变化/)
  db.source[0].sort_order--
  db.oldRecovery.push({ id: 'new' })
  await assert.rejects(upgradeV7SharedSchemes(revision), /变化/)
  db.oldRecovery.pop()
  for (const rows of [db.target.recovery, db.target.live]) {
    rows.push({ id: 'new' })
    assert.equal((await readOriginalSharedSchemes()).revision, '')
    await assert.rejects(upgradeV7SharedSchemes(revision), /未覆盖/)
    rows.pop()
  }
  for (const issue of ['备份', '第二条', '恢复']) {
    db.fail = issue
    await assert.rejects(upgradeV7SharedSchemes(revision), new RegExp(issue + '失败'))
    assert.deepEqual(db.target, { live: [], recovery: [], backup: [] })
  }
  assert.equal(db.rollback, 7)
})

test('升级后同号自建定义独立，保留旧编号映射、停用、排序和固定原件，重复确认无写入', async t => {
  const db = upgradeFixture(t)
  const original = structuredClone(db.source)
  const { preview, revision } = await readOriginalSharedSchemes()
  assert.equal(preview.imported, 2, JSON.stringify(preview.rejected))
  assert.equal(preview.unassigned.length, 2)
  assert.deepEqual(await upgradeV7SharedSchemes(revision), preview)
  assert.deepEqual(db.source, original)
  assert.deepEqual(db.target.recovery.map(item => item.raw), db.oldRecovery)
  const records = await listSharedSchemes({ enabledOnly: false })
  assert.equal(records.length, 2)
  assert.notEqual(records[0].id, records[1].id)
  assert.deepEqual(await listSharedSchemes(), [records[1]])
  for (const [index, row] of records.entries()) {
    const mapping = preview.assignments.find(item => item.oldId === original[index].id)
    assert.equal(row.id, mapping.newId)
    assert.notEqual(row.id, mapping.oldId)
    assert.equal(row.sortOrder, original[index].sort_order)
    assert.equal(row.name, original[index].name)
    assert.equal(row.version, 8)
    assert.equal(row.enabled, !!index)
    assert.deepEqual(row.dependencies, {})
    assert.deepEqual(row.payload.customSkills.map(skill => skill.baseMult), [index ? 900 : 300])
  }
  db.source[0].name = '旧版后续写入'
  db.oldRecovery.length = 0
  const backup = await readOriginalSharedSchemes()
  assert.equal(backup.archived, true)
  assert.deepEqual(backup.tables.calculator_shared_scheme_v7, original)
  assert.equal(backup.tables.calculator_shared_scheme_v7_recovery[0].raw_record, '{"id":9007199254740993}')
  await assert.rejects(upgradeV7SharedSchemes(revision), /已确认/)
  assert.deepEqual(await listSharedSchemes({ enabledOnly: false }), records)
})

test('旧库无法解析的方案列明拒绝原因并随恢复资料留档，不能自动发布', async t => {
  const db = upgradeFixture(t)
  const entry = JSON.parse(db.source[1].payload)
  entry.slots[0].flow[0].skillId = 'missing-local'
  db.source[1].payload = JSON.stringify(entry)
  const { preview, revision } = await readOriginalSharedSchemes()
  assert.equal(preview.imported, 1)
  assert.equal(preview.recoveryCount, 2)
  assert.equal(preview.rejected[0].oldId, db.source[1].id)
  assert.match(preview.rejected[0].reason, /missing-local/)
  await upgradeV7SharedSchemes(revision)
  assert.equal(db.target.live.length, 1)
  assert.deepEqual(db.target.recovery.find(item => item.id === preview.rejected[0].recoveryId).raw, db.source[1])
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
