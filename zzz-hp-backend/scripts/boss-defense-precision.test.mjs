import test from 'node:test'
import pool from '../src/config/db.js'
import { ensureBossDefenseSchema } from '../src/utils/bossSchema.js'
import assert from 'node:assert/strict'

import {
  applyBackfill,
  DEFENSE_BACKFILL,
  DEFENSE_TABLES,
  summarizeDefenseRows,
} from './migrate-boss-defense-precision.mjs'

test('防御回填映射：953 → 952.8、477 → 476.2', () => {
  assert.deepEqual(
    DEFENSE_BACKFILL.map(({ from, to }) => [from, to]),
    [
      [953, 952.8],
      [477, 476.2],
    ],
  )
})

test('只处理 boss / boss_info 两张表', () => {
  assert.deepEqual([...DEFENSE_TABLES], ['boss', 'boss_info'])
})

test('按映射表汇总分组结果，忽略其他防御值', () => {
  assert.deepEqual(
    summarizeDefenseRows([
      { defense: 953, count: 216 },
      { defense: 477, count: 13 },
      { defense: 635, count: 5 },
    ]),
    [
      { from: 953, to: 952.8, rows: 216 },
      { from: 477, to: 476.2, rows: 13 },
    ],
  )
})

test('没有旧值时全为 0（幂等预检）', () => {
  assert.deepEqual(
    summarizeDefenseRows([{ defense: 952.8, count: 216 }]).map((item) => item.rows),
    [0, 0],
  )
})

test('运行时只升级零位小数列，保留更高精度列', async t => {
  const altered = []
  t.mock.method(pool, 'query', async (sql, args) => {
    const table = args[0]
    if (sql.includes('COUNT(*)')) return [[{ c: 1 }]]
    if (sql.includes('information_schema.COLUMNS')) {
      return [[{ dataType: 'decimal', scale: table === 'boss' ? 0 : 2 }]]
    }
    if (sql.startsWith('ALTER TABLE')) altered.push(table)
    return [[]]
  })
  await ensureBossDefenseSchema()
  assert.deepEqual(altered, ['boss'])
})

test('两表按原 ID 回填并回读后一起提交，重跑不再写入', async () => {
  let committed = {
    boss: new Map([[1, 477], [2, 953], [3, 477], [4, 476]]),
    boss_info: new Map([[1, 953], [2, 477], [3, 476.2], [4, 1588.25]]),
  }
  let pending
  const readsAtCommit = []
  let readBack = []
  let writes = 0
  const connection = {
    async beginTransaction() {
      pending = structuredClone(committed)
      readBack = []
    },
    async commit() {
      committed = pending
      pending = undefined
      readsAtCommit.push(readBack.sort())
    },
    async rollback() { pending = undefined },
    async query(sql, args) {
      if (sql.includes('GROUP BY defense')) {
        const rows = pending[sql.match(/FROM `(\w+)`/)[1]]
        return [args.map(defense => ({
          defense, count: [...rows.values()].filter(value => value === defense).length,
        }))]
      }
      const rows = pending[args[0]]
      if (sql.includes('FOR UPDATE')) {
        const [, from] = args
        return [[...rows].filter(([, defense]) => defense === from).map(([id]) => ({ id }))]
      }
      if (sql.startsWith('UPDATE')) {
        const [, to, ids] = args
        writes++
        for (const id of ids) rows.set(id, to)
        return [{ affectedRows: ids.length }]
      }
      if (sql.startsWith('SELECT id, defense')) {
        const [table, ids] = args
        return [ids.map(id => {
          readBack.push(table + ':' + id)
          return { id, defense: String(rows.get(id)) }
        })]
      }
      throw new Error('未预期查询 ' + sql)
    },
  }
  const first = await applyBackfill(connection)
  assert.equal(first.committed, true, first.error)
  assert.deepEqual(first.updated, { boss: 3, boss_info: 2 })
  assert.deepEqual(readsAtCommit, [['boss:1', 'boss:2', 'boss:3', 'boss_info:1', 'boss_info:2']])
  assert.deepEqual(committed, {
    boss: new Map([[1, 476.2], [2, 952.8], [3, 476.2], [4, 476]]),
    boss_info: new Map([[1, 952.8], [2, 476.2], [3, 476.2], [4, 1588.25]]),
  })
  const firstWrites = writes
  const repeat = await applyBackfill(connection)
  assert.equal(repeat.committed, true, repeat.error)
  assert.deepEqual(repeat.updated, { boss: 0, boss_info: 0 })
  assert.equal(writes, firstWrites)
})

test('旧值消失但指定行仍为 476 时回滚，不能用其他行的正确值抵消', async () => {
  const transactions = []
  const connection = {
    async beginTransaction() { transactions.push('begin') },
    async commit() { transactions.push('commit') },
    async rollback() { transactions.push('rollback') },
    async query(sql, args) {
      if (sql.includes('FOR UPDATE')) return [args[1] === 477 ? [{ id: 7 }] : []]
      if (sql.startsWith('UPDATE')) return [{ affectedRows: 1 }]
      if (sql.includes('WHERE id IN')) {
        assert.deepEqual(args[1], [7])
        return [[{ id: 7, defense: '476' }]]
      }
      throw new Error('未预期查询 ' + sql)
    },
  }
  const result = await applyBackfill(connection)
  assert.equal(result.committed, false)
  assert.match(result.error, /boss.*7.*476\.2/)
  assert.deepEqual(transactions, ['begin', 'rollback'])
})
