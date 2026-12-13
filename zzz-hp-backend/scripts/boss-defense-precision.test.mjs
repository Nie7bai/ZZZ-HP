import test from 'node:test'
import assert from 'node:assert/strict'

import {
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
