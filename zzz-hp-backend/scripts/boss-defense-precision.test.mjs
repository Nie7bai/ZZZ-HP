import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DEFENSE_BACKFILL,
  DEFENSE_TABLES,
  ensureDecimalColumn,
  runDefensePrecisionMigration,
  summarizeDefenseRows,
} from './migrate-boss-defense-precision.mjs'
import {
  defenseColumnNeedsUpgrade,
  normalizeDefenseColumnInfo,
} from '../src/shared/bossDefenseColumn.js'
import pool from '../src/config/db.js'
import { ensureBossDefenseSchema } from '../src/utils/bossSchema.js'

function roundToScale(value, scale) {
  const factor = 10 ** Math.max(0, Number(scale) || 0)
  return Math.round(Number(value) * factor) / factor
}

/** 模拟 boss / boss_info 的列信息与行数据，按 MySQL 的小数位舍入写入 defense。 */
function createDefenseDatabase(initial) {
  const tables = structuredClone(initial)
  const calls = []
  const connection = {
    async query(sql, params = []) {
      calls.push({ sql, params })
      if (sql.includes('information_schema.COLUMNS')) {
        const column = tables[params[0]]?.column
        return [column ? [{ ...column }] : [], []]
      }
      if (sql.startsWith('ALTER TABLE')) {
        const table = /ALTER TABLE `([^`]+)`/.exec(sql)[1]
        tables[table].column = { dataType: 'decimal', numericPrecision: 8, numericScale: 1 }
        return [{ affectedRows: 0 }, []]
      }
      if (sql.startsWith('SELECT * FROM')) {
        const table = /FROM `([^`]+)`/.exec(sql)[1]
        return [tables[table].rows.map((row) => ({ ...row })), []]
      }
      if (sql.startsWith('SELECT defense AS defense, COUNT(*) AS count')) {
        const table = /FROM `([^`]+)`/.exec(sql)[1]
        const column = tables[table].column
        const filter = sql.includes('WHERE defense IN') ? new Set(params.map(Number)) : null
        const counts = new Map()
        for (const row of tables[table].rows) {
          const value = column.dataType === 'decimal'
            ? roundToScale(row.defense, column.numericScale)
            : Number(row.defense)
          if (filter && !filter.has(value)) continue
          counts.set(value, (counts.get(value) ?? 0) + 1)
        }
        return [[...counts.entries()].map(([defense, count]) => ({ defense, count })), []]
      }
      const update = /UPDATE `([^`]+)` SET defense = \? WHERE defense = \?/.exec(sql)
      if (update) {
        const table = update[1]
        const column = tables[table].column
        const [to, from] = params.map(Number)
        const stored = column.dataType === 'decimal'
          ? roundToScale(to, column.numericScale)
          : Math.round(to)
        let affectedRows = 0
        for (const row of tables[table].rows) {
          if (Number(row.defense) !== from) continue
          if (Number(row.defense) !== stored) affectedRows += 1
          row.defense = stored
        }
        return [{ affectedRows }, []]
      }
      throw new Error('未模拟的 SQL: ' + sql)
    },
    async beginTransaction() {
      calls.push({ sql: 'BEGIN', params: [] })
    },
    async commit() {
      calls.push({ sql: 'COMMIT', params: [] })
    },
    async rollback() {
      calls.push({ sql: 'ROLLBACK', params: [] })
    },
  }
  return { connection, tables, calls }
}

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

test('列精度判定：非 DECIMAL 或小数位不足都要升级', () => {
  assert.deepEqual(
    normalizeDefenseColumnInfo({ DATA_TYPE: 'DECIMAL', NUMERIC_PRECISION: '8', NUMERIC_SCALE: '1' }),
    { dataType: 'decimal', numericPrecision: 8, numericScale: 1 },
  )
  assert.equal(
    defenseColumnNeedsUpgrade(normalizeDefenseColumnInfo({ dataType: 'int', numericPrecision: 10, numericScale: 0 })),
    true,
  )
  assert.equal(
    defenseColumnNeedsUpgrade(normalizeDefenseColumnInfo({ dataType: 'decimal', numericPrecision: 8, numericScale: 0 })),
    true,
  )
  assert.equal(
    defenseColumnNeedsUpgrade(normalizeDefenseColumnInfo({ dataType: 'decimal', numericPrecision: 8, numericScale: 1 })),
    false,
  )
  assert.equal(
    defenseColumnNeedsUpgrade(normalizeDefenseColumnInfo({ dataType: 'decimal', numericPrecision: 10, numericScale: 2 })),
    false,
  )
  assert.equal(defenseColumnNeedsUpgrade(null), false)
})

test('已有至少一位小数的 DECIMAL 列不再 ALTER', async () => {
  const db = createDefenseDatabase({
    boss: { column: { dataType: 'decimal', numericPrecision: 8, numericScale: 1 }, rows: [] },
    boss_info: { column: { dataType: 'int', numericPrecision: 10, numericScale: 0 }, rows: [] },
  })
  const result = await ensureDecimalColumn(db.connection, 'boss')
  assert.deepEqual(result, { table: 'boss', altered: false, previousType: 'decimal(8,1)' })
  assert.equal(db.calls.some((call) => call.sql.startsWith('ALTER TABLE')), false)
})

test('没有 953/477 行时 --write 仍升级旧列类型（D1）', async (t) => {
  const db = createDefenseDatabase({
    boss: {
      column: { dataType: 'int', numericPrecision: 10, numericScale: 0 },
      rows: [{ id: 1, defense: 635 }],
    },
    boss_info: {
      column: { dataType: 'int', numericPrecision: 10, numericScale: 0 },
      rows: [],
    },
  })
  const backupDir = mkdtempSync(join(tmpdir(), 'zzz-hp-defense-d1-'))
  t.after(() => rmSync(backupDir, { recursive: true, force: true }))

  const report = await runDefensePrecisionMigration(db.connection, {
    write: true,
    backupDir,
    database: { host: 'test', name: 'test' },
  })

  assert.equal(report.totalTargets, 0)
  assert.deepEqual(report.columns, {
    boss: { type: 'int', numericScale: 0 },
    boss_info: { type: 'int', numericScale: 0 },
  })
  assert.deepEqual(
    report.columnUpgrade.map((item) => [item.table, item.altered, item.previousType]),
    [
      ['boss', true, 'int'],
      ['boss_info', true, 'int'],
    ],
  )
  assert.deepEqual(db.tables.boss.column, { dataType: 'decimal', numericPrecision: 8, numericScale: 1 })
  assert.deepEqual(db.tables.boss_info.column, { dataType: 'decimal', numericPrecision: 8, numericScale: 1 })
  assert.equal(db.tables.boss.rows[0].defense, 635)
  assert.match(report.writeResult.skipped, /无需迁移/)
  assert.equal(report.backups, undefined)
  assert.deepEqual(readdirSync(backupDir), [])
})

test('DECIMAL(8,0) 先升精度再回填，477 → 476.2 不被舍入成 476（D2）', async (t) => {
  const db = createDefenseDatabase({
    boss: {
      column: { dataType: 'decimal', numericPrecision: 8, numericScale: 0 },
      rows: [
        { id: 1, defense: 477 },
        { id: 2, defense: 953 },
      ],
    },
    boss_info: {
      column: { dataType: 'decimal', numericPrecision: 8, numericScale: 0 },
      rows: [],
    },
  })
  const backupDir = mkdtempSync(join(tmpdir(), 'zzz-hp-defense-d2-'))
  t.after(() => rmSync(backupDir, { recursive: true, force: true }))

  const report = await runDefensePrecisionMigration(db.connection, {
    write: true,
    backupDir,
    database: { host: 'test', name: 'test' },
  })

  assert.deepEqual(report.columns.boss, { type: 'decimal(8,0)', numericScale: 0 })
  assert.deepEqual(
    report.columnUpgrade.map((item) => [item.table, item.altered, item.previousType]),
    [
      ['boss', true, 'decimal(8,0)'],
      ['boss_info', true, 'decimal(8,0)'],
    ],
  )
  assert.deepEqual(db.tables.boss.column, { dataType: 'decimal', numericPrecision: 8, numericScale: 1 })
  assert.deepEqual(db.tables.boss.rows.map((row) => row.defense), [476.2, 952.8])
  assert.equal(report.writeResult.committed, true)
  assert.equal(report.writeResult.error, undefined)
  assert.equal(readdirSync(backupDir).length, 2)
})

test('运行时 ensureBossDefenseSchema 同样升级小数位为 0 的 DECIMAL 列', async (t) => {
  const queries = []
  t.mock.method(pool, 'query', async (sql, params = []) => {
    queries.push({ sql, params })
    if (sql.includes('SELECT COUNT(*) AS c')) return [[{ c: 1 }], []]
    if (sql.includes('information_schema.COLUMNS')) {
      if (params[0] === 'boss') {
        return [[{ dataType: 'decimal', numericPrecision: 8, numericScale: 0 }], []]
      }
      return [[{ dataType: 'decimal', numericPrecision: 8, numericScale: 1 }], []]
    }
    return [{ affectedRows: 0 }, []]
  })

  await ensureBossDefenseSchema()

  const alters = queries.filter((query) => query.sql.startsWith('ALTER TABLE'))
  assert.equal(alters.length, 1)
  assert.match(alters[0].sql, /ALTER TABLE `boss`/)
  assert.match(alters[0].sql, /DECIMAL\(8,1\)/)
})
