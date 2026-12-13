import test from 'node:test'
import assert from 'node:assert/strict'
import { addChangelog, editChangelog } from '../src/controllers/changelogController.js'
import pool from '../src/config/db.js'

function responseRecorder() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(data) {
      this.body = data
      return this
    },
  }
}

const draft = { version: '3.4.1', title: '更新日志', content: '修正日志' }

test('创建和编辑更新日志：无效日期返回 400，不访问数据库', async (t) => {
  const query = t.mock.method(pool, 'query', async () => {
    throw new Error('Unexpected database access')
  })
  t.mock.method(console, 'error', () => {})

  for (const handler of [addChangelog, editChangelog]) {
    for (const publishedAt of ['not-a-date', '2026-02-30', '2026-02-30T08:00:00+08:00', 20261209]) {
      const res = responseRecorder()
      await handler({ params: { id: '1' }, body: { ...draft, publishedAt } }, res)
      assert.equal(res.statusCode, 400, String(publishedAt))
      assert.equal(res.body.message, '发布日期无效')
    }
  }
  assert.equal(query.mock.callCount(), 0)
})

test('创建更新日志：接受有效闰日、带时区时间戳和未填写的日期', async (t) => {
  const query = t.mock.method(pool, 'query', async (sql) =>
    sql.startsWith('INSERT') ? [{ insertId: 1 }] : [[{ id: 1, ...draft }]],
  )

  for (const [publishedAt, expected] of [
    ['2024-02-29', '2024-02-29T00:00:00.000Z'],
    ['2026-12-09T08:00:00+08:00', '2026-12-09T00:00:00.000Z'],
    [null, null],
  ]) {
    const before = Date.now()
    const res = responseRecorder()
    await addChangelog({ body: { ...draft, publishedAt } }, res)
    assert.equal(res.statusCode, 200)
    const insert = query.mock.calls.at(-2)
    const storedDate = insert.arguments[1][3]
    if (expected) {
      assert.equal(storedDate.toISOString(), expected)
    } else {
      assert.ok(storedDate.getTime() >= before && storedDate.getTime() <= Date.now())
    }
  }
})