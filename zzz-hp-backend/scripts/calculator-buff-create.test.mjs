import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { upsertAgent, upsertBangboo, upsertDriveDisc, upsertWengine } from '../src/services/calculatorBuffService.js'

const baseUpdatedAt = '2026-11-12T05:00:00.000Z'
const doc = { id: 'ABC', name: '新名称', avatar_image: '/test.webp' }

function transaction(t, { duplicate = false, version = baseUpdatedAt, dependency } = {}) {
  const operations = []
  const outside = () => assert.fail('不能绕过事务')
  t.mock.method(pool, 'query', outside)
  t.mock.method(pool, 'execute', outside)
  t.mock.method(pool, 'getConnection', async () => ({
    async beginTransaction() { operations.push('begin') },
    async execute(sql, values) {
      if (sql.startsWith('UPDATE')) {
        operations.push('rename')
        assert.match(sql, /CAST\(id AS BINARY\)/)
        assert.deepEqual(values, ['ABC', 'abc', 'abc'])
        return [{ affectedRows: 1 }]
      }
      assert.match(sql, /^INSERT INTO/)
      assert.equal(values[0], doc.id)
      operations.push(sql.includes('ON DUPLICATE KEY UPDATE') ? 'upsert' : 'insert')
      if (duplicate) throw Object.assign(new Error(), { code: 'ER_DUP_ENTRY' })
    },
    async query(sql, values) {
      if (sql.includes('calculator_shared_scheme')) {
        assert.match(sql, /FOR UPDATE$/)
        return [dependency === 'calculator_shared_scheme' ? [{ id: 's', payload: { teamSlots: [{ agentId: 'abc' }] } }] : []]
      }
      if (sql.includes('agent_id')) {
        assert.match(sql, /FOR UPDATE$/)
        assert.deepEqual(values, sql.includes('calculator_damage_event_modes') ? ['abc', 'abc', 'abc'] : ['abc'])
        return [dependency && sql.includes(dependency) ? [{ id: 'in-use' }] : []]
      }
      if (sql.startsWith('SELECT updated_at')) {
        operations.push('lock')
        assert.match(sql, /FOR UPDATE$/)
        assert.deepEqual(values, ['abc'])
        return [[{ updated_at: version }]]
      }
      operations.push('read')
      assert.match(sql, /^SELECT \* FROM/)
      assert.deepEqual(values, [doc.id])
      return [[{ ...doc, raw_json: '{}', updated_at: version }]]
    },
    async rollback() { operations.push('rollback') },
    async commit() { operations.push('commit') },
    release() { operations.push('release') },
  }))
  return operations
}

for (const save of [upsertAgent, upsertBangboo, upsertDriveDisc, upsertWengine]) {
  test(save.name + ' 新建只插入，不能把主键冲突变成覆盖', async t => {
    const operations = transaction(t, { duplicate: true })
    await assert.rejects(save(doc, null), /已被占用/)
    assert.deepEqual(operations, ['begin', 'insert', 'rollback', 'release'])
  })

  test(save.name + ' 新建后读回新增行', async t => {
    const operations = transaction(t)
    assert.equal((await save(doc, null)).id, doc.id)
    assert.deepEqual(operations, ['begin', 'insert', 'read', 'commit', 'release'])
  })
}

test('角色只改 ID 大小写时在同一事务内锁定原行、校验版本、改名并保存', async t => {
  const operations = transaction(t)
  assert.equal((await upsertAgent({ ...doc, baseUpdatedAt }, 'abc')).id, 'ABC')
  assert.deepEqual(operations, ['begin', 'lock', 'rename', 'upsert', 'read', 'commit', 'release'])
})

test('角色版本过期时保留原 ID 和其他人的数据', async t => {
  const operations = transaction(t, { version: '2026-11-12T05:00:01.000Z' })
  await assert.rejects(upsertAgent({ ...doc, baseUpdatedAt }, 'abc'), { code: 'STALE_WRITE' })
  assert.deepEqual(operations, ['begin', 'lock', 'rollback', 'release'])
})

for (const dependency of ['calculator_skills', 'calculator_skill_groups', 'calculator_damage_event_modes', 'calculator_shared_scheme']) {
  test('角色 ID 被 ' + dependency + ' 引用时不能改名或留下失联记录', async t => {
    const operations = transaction(t, { dependency })
    await assert.rejects(upsertAgent({ ...doc, baseUpdatedAt }, 'abc'), /引用.*ID/)
    assert.deepEqual(operations, ['begin', 'lock', 'rollback', 'release'])
  })
}
