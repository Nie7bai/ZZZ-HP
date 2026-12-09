import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { cleanupSeasonContentHandler } from '../src/controllers/seasonContentController.js'
import { cleanupSeasonContent } from '../src/services/dataService.js'
import {
  deleteDeductionPeriod,
  reorderDeductionNodes,
} from '../src/services/deductionAdminService.js'

function createConnectionDouble({ failOnExecute = 0 } = {}) {
  const calls = []
  const rows = []
  const connection = {
    calls,
    rows,
    rolledBack: false,
    async beginTransaction() {
      calls.push('BEGIN')
    },
    async commit() {
      calls.push('COMMIT')
    },
    async rollback() {
      calls.push('ROLLBACK')
      connection.rolledBack = true
      for (const row of rows) row.persisted = false
    },
    async query(sql) {
      calls.push(sql)
      return [{ affectedRows: 0 }]
    },
    async execute(sql) {
      calls.push(sql)
      if (/DELETE FROM|UPDATE deduction_node/.test(sql)) {
        rows.push({ persisted: false })
        if (failOnExecute && rows.length === failOnExecute) {
          throw new Error('模拟批量操作中途失败')
        }
      }
      return [{ affectedRows: 1 }]
    },
    release() {},
  }
  return connection
}

async function assertUsesOneTransactionConnection(t, operation) {
  const connection = createConnectionDouble({ failOnExecute: 2 })
  t.mock.method(pool, 'getConnection', async () => connection)
  t.mock.method(pool, 'query', async () => {
    throw new Error('事务语句不得直接走连接池')
  })
  t.mock.method(pool, 'execute', async () => {
    throw new Error('事务内 SQL 不得直接走连接池')
  })

  await assert.rejects(operation, /模拟批量操作中途失败/)
  assert.ok(connection.calls.includes('ROLLBACK'))
  assert.equal(connection.rolledBack, true)
  assert.equal(connection.rows.length, 2)
  assert.ok(connection.rows.every((row) => row.persisted === false))
}

test('删除临界推演期数：三张表中途失败时在同一连接回滚', async (t) => {
  await assertUsesOneTransactionConnection(t, () => deleteDeductionPeriod('test-period'))
})

test('临界推演重排：部分更新失败后在同一连接回滚', async (t) => {
  await assertUsesOneTransactionConnection(t, () => reorderDeductionNodes('test-period', [1, 2]))
})

const cleanupTables = ['boss', 'buff', 'date', 'season_content_trash']
const originalCounts = { boss: 3, buff: 2, date: 1, season_content_trash: 1 }

function createCleanupConnection(t, { failAt, failRollback = false, failSchema = false } = {}) {
  const trace = []
  const statements = []
  let committed = { ...originalCounts }
  let pending
  const failure = new Error('模拟清理失败')
  const rollbackFailure = new Error('模拟回滚失败')
  const conn = {
    async beginTransaction() {
      trace.push('begin')
      pending = { ...committed }
    },
    async execute(sql, params) {
      const table = /^DELETE FROM `?(\w+)`?/.exec(sql.trim())?.[1]
      assert.ok(cleanupTables.includes(table))
      assert.ok(pending, '清理操作必须在事务开始后执行')
      statements.push({ table, sql, params })
      trace.push(table)
      if (table === failAt) throw failure
      const affectedRows = pending[table]
      pending[table] = 0
      return [{ affectedRows }]
    },
    async commit() {
      trace.push('commit')
      if (failAt === 'commit') throw failure
      committed = pending
      pending = undefined
    },
    async rollback() {
      trace.push('rollback')
      if (failRollback) throw rollbackFailure
      pending = undefined
    },
    release() { trace.push('release') },
    destroy() { trace.push('destroy') },
  }
  t.mock.method(pool, 'query', async (sql) => {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS season_content_trash/)
    assert.equal(trace.length, 0, '建表必须发生在取得事务连接之前')
    trace.push('ensure schema')
    if (failSchema) throw failure
    return [[]]
  })
  t.mock.method(pool, 'execute', async () => {
    assert.fail('赛季清理的写操作不得直接使用连接池')
  })
  t.mock.method(pool, 'getConnection', async () => {
    trace.push('acquire')
    return conn
  })
  return { trace, statements, failure, rollbackFailure, persisted: () => committed }
}

test('赛季清理：回收表准备失败时不取得连接、不删除数据', async (t) => {
  const db = createCleanupConnection(t, { failSchema: true })
  await assert.rejects(cleanupSeasonContent('defense', '3.4', '1'), (err) => err === db.failure)
  assert.deepEqual(db.trace, ['ensure schema'])
  assert.deepEqual(db.persisted(), originalCounts)
})

for (const failAt of [...cleanupTables, 'commit']) {
  test(`赛季清理：${failAt} 失败时全部回滚并释放连接`, async (t) => {
    const db = createCleanupConnection(t, { failAt })
    await assert.rejects(cleanupSeasonContent('defense', '3.4', '1'), (err) => err === db.failure)
    const order = ['acquire', 'begin', ...cleanupTables, 'commit']
    assert.deepEqual(db.trace.filter((item) => item !== 'ensure schema'),
      [...order.slice(0, order.indexOf(failAt) + 1), 'rollback', 'release'])
    assert.deepEqual(db.persisted(), originalCounts)
  })
}

test('赛季清理：无法确认回滚时丢弃连接、不返回成功', async (t) => {
  const db = createCleanupConnection(t, { failAt: 'buff', failRollback: true })
  await assert.rejects(cleanupSeasonContent('defense', '3.4', '1'), (err) =>
    err instanceof AggregateError && err.errors[0] === db.failure && err.errors[1] === db.rollbackFailure,
  )
  assert.deepEqual(db.trace.slice(-3), ['buff', 'rollback', 'destroy'])
})

test('赛季清理：防卫战确认后一次提交并返回各项删除数量', async (t) => {
  const db = createCleanupConnection(t)
  const req = { body: { scheme: 'defense', version: '3.4', phase: '第1期', confirmText: 'defense:3.4:第1期' } }
  const res = { status(code) { this.code = code; return this }, json(body) { return body } }

  const response = await cleanupSeasonContentHandler(req, res)

  assert.equal(res.code, 200)
  assert.deepEqual(response.data, {
    scheme: 'defense', version: '3.4', phase: '1', bossesDeleted: 3, buffsDeleted: 2,
    datesDeleted: 1, alsoDeleteDates: true, action: 'cleaned',
  })
  for (const { table, sql, params } of db.statements) {
    if (table === 'season_content_trash') assert.deepEqual(params, ['defense', '3.4', '1'])
    else {
      assert.match(sql, /mode = 'defense'/)
      assert.deepEqual(params, ['3.4', '1'])
    }
  }
  assert.deepEqual(db.trace.filter((item) => item !== 'ensure schema'),
    ['acquire', 'begin', ...cleanupTables, 'commit', 'release'])
  assert.deepEqual(db.persisted(), { boss: 0, buff: 0, date: 0, season_content_trash: 0 })
})

test('赛季清理：危局可保留日期，原有危局筛选和回收标记范围不变', async (t) => {
  const db = createCleanupConnection(t)

  const result = await cleanupSeasonContent('crisis', '3.4', '2', { alsoDeleteDates: false })

  assert.equal(result.datesDeleted, 0)
  assert.equal(result.alsoDeleteDates, false)
  assert.match(db.statements[0].sql, /mode = 'crisis'/)
  assert.match(db.statements[1].sql, /mode = 'crisis'/)
  assert.deepEqual(db.statements.map(({ params }) => params), [['3.4', '2'], ['3.4', '2'], ['crisis', '3.4', '2']])
  assert.deepEqual(db.trace.filter((item) => item !== 'ensure schema'),
    ['acquire', 'begin', 'boss', 'buff', 'season_content_trash', 'commit', 'release'])
  assert.deepEqual(db.persisted(), { boss: 0, buff: 0, date: 1, season_content_trash: 0 })
})
