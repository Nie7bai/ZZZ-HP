import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { upsertSkillGroup, deleteSkillGroup } from '../src/services/skillGroupService.js'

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

test('同时创建两个同名预设，使用独立编号且不覆盖', async t => {
  const writes = groupFixture(t)
  const [a, b] = await Promise.all([upsertSkillGroup(group), upsertSkillGroup(group)])
  assert.notEqual(a.id, b.id)
  assert.deepEqual(a.members, group.members)
  assert.equal(writes.length, 2)
  assert.ok(writes.every(sql => sql.startsWith('INSERT') && !sql.includes('DUPLICATE')))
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
