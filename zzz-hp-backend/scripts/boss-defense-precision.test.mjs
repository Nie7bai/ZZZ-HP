import test from 'node:test'
import pool from '../src/config/db.js'
import { ensureBossDefenseSchema } from '../src/utils/bossSchema.js'
import { parseSimulPeriod } from '../src/services/nanoka/nanokaSimulParser.js'
import { parseNanokaDefenseSeason } from '../src/services/nanoka/nanokaDefenseParser.js'
import { importSeasonSnapshot } from '../src/services/seasonSnapshotService.js'
import { importBossInfoSnapshot } from '../src/utils/bossInfoSnapshot.js'
import assert from 'node:assert/strict'

import {
  applyBackfill,
  DEFENSE_BACKFILL,
  DEFENSE_TABLES,
  summarizeDefenseRows,
} from './migrate-boss-defense-precision.mjs'

test('防御回填只处理指定的四个整数', () => {
  assert.deepEqual(
    DEFENSE_BACKFILL.map(({ from, to }) => [from, to]),
    [
      [953, 952.8],
      [477, 476.2],
      [952, 952.8],
      [476, 476.2],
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
      { defense: '476.0', count: 2 },
      { defense: 474, count: 3 },
      { defense: 635, count: 5 },
    ]),
    [
      { from: 953, to: 952.8, rows: 216 },
      { from: 477, to: 476.2, rows: 13 },
      { from: 952, to: 952.8, rows: 0 },
      { from: 476, to: 476.2, rows: 2 },
    ],
  )
})

test('没有旧值时全为 0（幂等预检）', () => {
  assert.deepEqual(
    summarizeDefenseRows([{ defense: 952.8, count: 216 }]).map((item) => item.rows),
    [0, 0, 0, 0],
  )
})

test('防卫战和临界推演导入时，怪物与关卡使用相同防御并保留 474 和其他小数', () => {
  for (const [raw, expected] of [[476, 476.2], ['477', 476.2], [952, 952.8], [953, 952.8],
    [476.2, 476.2], [952.8, 952.8], [474, 474], [635.24, 635.2]]) {
    const room = { monster_list: { 1: { name: '怪物', stats: { hp: 476, defence: raw } } } }
    const layer = { layer_room: { 1: room } }
    const defense = parseNanokaDefenseSeason({ zone: { 1: layer } }, { version: '2.1', phase: '1' })
    const simul = parseSimulPeriod({ id: 201, node: { 1: { battle: [{ layer }] } } })
    for (const row of [defense.bosses[0], simul.bosses[0], simul.nodes[0].layers[0].monsters[0]]) {
      assert.equal(row.defense, expected)
      assert.equal(row.hp, 476)
    }
  }
})

test('旧期数快照只修正层内怪物防御，保留同值血量和原输入', async t => {
  const layers = [{ name: '953', monsters: [{ defense: 953, hp: 953 }, { defense: 474 }, { defense: '476' }] }]
  const writes = []
  t.mock.method(pool, 'execute', async (sql, args) => {
    if (/^\s*SELECT/.test(sql)) return [[]]
    assert.match(sql, /INSERT INTO deduction_node/)
    writes.push(JSON.parse(args[8]))
    return [{ affectedRows: 1 }]
  })
  const deductionNodes = [JSON.stringify(layers), layers, '{}'].map((layers_json, i) => ({
    version: '201', phase: '1', node_id: String(i + 1), layers_json,
  }))
  const summary = await importSeasonSnapshot({ scheme: 'deduction', deductionNodes })
  assert.deepEqual(summary.deductionNodes.errors, [])
  assert.equal(writes.length, 3)
  assert.deepEqual(writes.pop(), {})
  for (const result of writes) {
    assert.deepEqual(result, [{ name: '953', monsters: [{ defense: 952.8, hp: 953 }, { defense: 474 }, { defense: 476.2 }] }])
  }
  assert.equal(layers[0].monsters[0].defense, 953)
})

test('怪物快照写入前升级零位小数列，保留更高精度列并按导入规则写防御', async t => {
  const altered = []
  t.mock.method(pool, 'execute', async () => [[]])
  t.mock.method(pool, 'query', async (sql, args) => {
    const table = args?.[0]
    if (sql.includes('COUNT(*)')) return [[{ c: 1 }]]
    if (sql.includes('information_schema.COLUMNS')) {
      return [[{ dataType: 'decimal', scale: table === 'boss_info' ? 0 : 2 }]]
    }
    if (sql.startsWith('ALTER TABLE')) altered.push(table)
    return [[]]
  })
  const inserted = []
  t.mock.method(pool, 'getConnection', async () => ({
    async beginTransaction() { assert.deepEqual(altered, ['boss_info']) },
    async execute(sql, params) {
      if (sql.startsWith('SELECT')) return [[]]
      assert.match(sql, /INSERT INTO boss_info/)
      inserted.push(params[1])
      return [{ insertId: inserted.length }]
    },
    async commit() {}, async rollback() {}, release() {},
  }))
  await importBossInfoSnapshot({ rows: [
    { bossName: '甲', defense: '476' }, { bossName: '乙', defense: 952 }, { bossName: '丙', defense: 474 },
  ] })
  assert.deepEqual(inserted, [476.2, 952.8, 474])
  await ensureBossDefenseSchema()
  assert.deepEqual(altered, ['boss_info'])
})

test('两表按原 ID 回填并回读后一起提交，重跑不再写入', async () => {
  let committed = {
    boss: new Map([[1, 477], [2, 953], [3, 477], [4, 476], [5, 474]]),
    boss_info: new Map([[1, 953], [2, 477], [3, 476.2], [4, 1588.25], [5, 952]]),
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
  assert.deepEqual(first.updated, { boss: 4, boss_info: 3 })
  assert.deepEqual(readsAtCommit, [['boss:1', 'boss:2', 'boss:3', 'boss:4', 'boss_info:1', 'boss_info:2', 'boss_info:5']])
  assert.deepEqual(committed, {
    boss: new Map([[1, 476.2], [2, 952.8], [3, 476.2], [4, 476.2], [5, 474]]),
    boss_info: new Map([[1, 952.8], [2, 476.2], [3, 476.2], [4, 1588.25], [5, 952.8]]),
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
