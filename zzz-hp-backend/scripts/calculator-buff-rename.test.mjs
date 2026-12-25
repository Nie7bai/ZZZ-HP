import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { upsertBangboo, upsertDriveDisc, upsertWengine } from '../src/services/calculatorBuffService.js'

const doc = { id: 'New', name: '改名', avatar_image: '/test.webp' }

function setup(t, failure) {
  const operations = []
  const unexpected = () => assert.fail('改 ID 不能绕开事务写入或读回')
  t.mock.method(pool, 'query', unexpected)
  t.mock.method(pool, 'execute', unexpected)
  t.mock.method(pool, 'getConnection', async () => ({
    async beginTransaction() { operations.push('begin') },
    async execute(sql, values) {
      if (sql.startsWith('UPDATE')) {
        operations.push('rename')
        assert.deepEqual(values, ['New', 'old', 'old'])
        assert.match(sql, /CAST\(id AS BINARY\)/)
        if (failure === 'duplicate') throw Object.assign(new Error(), { code: 'ER_DUP_ENTRY' })
        return [{ affectedRows: failure === 'missing' ? 0 : 1 }]
      }
      assert.match(sql, /^INSERT INTO/)
      assert.equal(values[0], 'New')
      operations.push('save')
      if (failure === 'write') throw new Error('写入失败')
    },
    async query(sql, values) {
      operations.push('read')
      assert.match(sql, /^SELECT \* FROM/)
      assert.deepEqual(values, ['New'])
      if (failure === 'read') throw new Error('读取失败')
      return [[{ ...doc, raw_json: '{}' }]]
    },
    async rollback() {
      operations.push('rollback')
      if (failure === 'rollback') throw new Error('回滚异常')
    },
    async commit() {
      operations.push('commit')
      if (failure === 'commit' || failure === 'rollback') throw new Error('提交失败')
    },
    destroy() { operations.push('destroy') },
    release() { operations.push('release') },
  }))
  return operations
}

for (const save of [upsertBangboo, upsertDriveDisc, upsertWengine]) {
  test(save.name + ' 改 ID、写入并读回后才提交', async t => {
    const operations = setup(t)
    assert.equal((await save(doc, 'old')).id, 'New')
    assert.deepEqual(operations, ['begin', 'rename', 'save', 'read', 'commit', 'release'])
  })
}

for (const [failure, message, steps] of [
  ['duplicate', /已被占用/, []],
  ['missing', /原 ID 已变更或不存在/, []],
  ['write', /写入失败/, ['save']],
  ['read', /读取失败/, ['save', 'read']],
  ['commit', /提交失败/, ['save', 'read', 'commit']],
]) {
  test('改 ID 失败回滚并释放连接 · ' + failure, async t => {
    const operations = setup(t, failure)
    await assert.rejects(upsertDriveDisc(doc, 'old'), message)
    assert.deepEqual(operations, ['begin', 'rename', ...steps, 'rollback', 'release'])
  })
}

test('无法确认回滚时丢弃连接', async t => {
  const operations = setup(t, 'rollback')
  await assert.rejects(upsertBangboo(doc, 'old'), /无法确认回滚/)
  assert.deepEqual(operations.slice(-3), ['commit', 'rollback', 'destroy'])
})
