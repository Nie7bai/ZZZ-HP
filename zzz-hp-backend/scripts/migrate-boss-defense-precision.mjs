/**
 * 敌方防御精度回填（部署者用）。
 *
 * 背景：2026-12-01 起防御的精确值是 476.2 / 952.8（原 477 / 953），
 * `boss` / `boss_info` 的列已改为 DECIMAL(8,1)。老库的存量行仍是整数，
 * 只升级列类型不会改值，需要本脚本把 953 → 952.8、477 → 476.2。
 *
 * 用法：
 *   node scripts/migrate-boss-defense-precision.mjs              # 预检，不写库（默认）
 *   node scripts/migrate-boss-defense-precision.mjs --write      # 升级列精度 → 备份 → 单事务写入 → 回读校验
 *
 * 选项：
 *   --write                 真正写库；缺省只预检
 *   --backup-dir=<dir>      备份目录，默认 `zzz-hp-backend/migration-backups`
 *   --help                  打印本说明
 *
 * 幂等：没有 953/477 的库不写任何数据行；`--write` 仍会把 `defense` 列校正为 DECIMAL(8,1)
 * （包括小数位为 0 的旧 DECIMAL 列），已符合精度的列不动。
 * 备份是两张表的全量行，回退时按 id 写回 defense 即可。
 * 退出码：0 = 成功（含「无需迁移」）；1 = 失败。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
import {
  DEFENSE_COLUMN_COMMENT,
  DEFENSE_COLUMN_DECIMAL,
  defenseColumnNeedsUpgrade,
  defenseColumnTypeLabel,
  normalizeDefenseColumnInfo,
} from '../src/shared/bossDefenseColumn.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BACKEND_DIR = resolvePath(__dirname, '..')
dotenv.config({ path: join(BACKEND_DIR, '.env') })

/** 只处理这两张带 defense 列的业务表。 */
export const DEFENSE_TABLES = Object.freeze(['boss', 'boss_info'])

/** 存量整数 → 精确值。 */
export const DEFENSE_BACKFILL = Object.freeze([
  Object.freeze({ from: 953, to: 952.8 }),
  Object.freeze({ from: 477, to: 476.2 }),
])

function stamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/** 把 `GROUP BY defense` 的结果整理成按映射表排列的分项。 */
export function summarizeDefenseRows(rows) {
  const byFrom = new Map()
  for (const row of rows) {
    const value = Number(row.defense)
    const count = Number(row.count)
    if (Number.isFinite(value) && Number.isFinite(count)) byFrom.set(value, count)
  }
  return DEFENSE_BACKFILL.map(({ from, to }) => ({
    from,
    to,
    rows: byFrom.get(from) ?? 0,
  }))
}

async function defenseColumnInfo(connection, table) {
  const [rows] = await connection.query(
    `SELECT DATA_TYPE AS dataType, NUMERIC_PRECISION AS numericPrecision, NUMERIC_SCALE AS numericScale
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'defense'`,
    [table],
  )
  return normalizeDefenseColumnInfo(rows[0])
}

export async function ensureDecimalColumn(connection, table) {
  const column = await defenseColumnInfo(connection, table)
  if (!column) return { table, altered: false, previousType: null, note: '表或 defense 列不存在，跳过' }
  const previousType = defenseColumnTypeLabel(column)
  if (!defenseColumnNeedsUpgrade(column)) return { table, altered: false, previousType }
  await connection.query(
    `ALTER TABLE \`${table}\`
     MODIFY COLUMN defense ${DEFENSE_COLUMN_DECIMAL} NOT NULL DEFAULT 0 COMMENT '${DEFENSE_COLUMN_COMMENT}'`,
  )
  return { table, altered: true, previousType }
}

async function countTargets(connection, table) {
  const [rows] = await connection.query(
    `SELECT defense AS defense, COUNT(*) AS count
     FROM \`${table}\`
     WHERE defense IN (${DEFENSE_BACKFILL.map(() => '?').join(', ')})
     GROUP BY defense`,
    DEFENSE_BACKFILL.map(({ from }) => from),
  )
  return summarizeDefenseRows(rows)
}

async function defenseDistribution(connection, table) {
  const [rows] = await connection.query(
    `SELECT defense AS defense, COUNT(*) AS count FROM \`${table}\` GROUP BY defense ORDER BY defense`,
  )
  return rows.map((row) => ({ defense: Number(row.defense), rows: Number(row.count) }))
}

async function backupTables(connection, backupDir) {
  mkdirSync(backupDir, { recursive: true })
  const backups = []
  for (const table of DEFENSE_TABLES) {
    const [rows] = await connection.query(`SELECT * FROM \`${table}\` ORDER BY id`)
    const path = join(backupDir, `boss-defense-backup-${stamp()}-${table}.json`)
    writeFileSync(
      path,
      JSON.stringify(
        {
          table,
          exportedAt: new Date().toISOString(),
          totalRows: rows.length,
          note: '迁移前全量行；回退时按 id 写回 defense 即可',
          rows,
        },
        null,
        2,
      ),
      'utf8',
    )
    backups.push({ table, path, rows: rows.length })
  }
  return backups
}

async function applyBackfill(connection) {
  await connection.beginTransaction()
  try {
    const updated = {}
    for (const table of DEFENSE_TABLES) {
      updated[table] = 0
      for (const { from, to } of DEFENSE_BACKFILL) {
        const [result] = await connection.query(
          `UPDATE \`${table}\` SET defense = ? WHERE defense = ?`,
          [to, from],
        )
        updated[table] += result.affectedRows ?? 0
      }
    }
    const leftovers = {}
    for (const table of DEFENSE_TABLES) {
      leftovers[table] = await countTargets(connection, table)
    }
    const stillLegacy = Object.values(leftovers)
      .flat()
      .reduce((total, item) => total + item.rows, 0)
    if (stillLegacy > 0) {
      await connection.rollback()
      return { committed: false, error: `回读仍有 ${stillLegacy} 行旧值，已回滚`, updated, leftovers }
    }
    await connection.commit()
    return { committed: true, updated, leftovers }
  } catch (error) {
    await connection.rollback()
    return { committed: false, error: String(error?.message ?? error) }
  }
}

/** 执行预检或写入，返回报告（不打印、不关闭连接）。 */
export async function runDefensePrecisionMigration(connection, options = {}) {
  const write = options.write === true
  const backupDir = options.backupDir ?? resolvePath(BACKEND_DIR, 'migration-backups')
  const columns = {}
  const targets = {}
  for (const table of DEFENSE_TABLES) {
    const column = await defenseColumnInfo(connection, table)
    columns[table] = {
      type: defenseColumnTypeLabel(column),
      numericScale: column?.numericScale ?? null,
    }
    targets[table] = await countTargets(connection, table)
  }
  const totalTargets = Object.values(targets)
    .flat()
    .reduce((total, item) => total + item.rows, 0)
  const report = {
    mode: write ? 'write' : 'dry-run',
    database: options.database ?? {
      host: process.env.DB_HOST || 'localhost',
      name: process.env.DB_NAME || 'zzz',
    },
    backupDir,
    mapping: DEFENSE_BACKFILL,
    columns,
    targets,
    totalTargets,
  }

  if (write) {
    report.columnUpgrade = []
    for (const table of DEFENSE_TABLES) {
      report.columnUpgrade.push(await ensureDecimalColumn(connection, table))
    }
    if (totalTargets === 0) {
      report.writeResult = { committed: false, error: null, skipped: '无需迁移（没有 953/477 行）' }
    } else {
      report.backups = await backupTables(connection, backupDir)
      report.writeResult = await applyBackfill(connection)
      if (report.writeResult.committed) {
        report.distributionAfter = {}
        for (const table of DEFENSE_TABLES) {
          report.distributionAfter[table] = await defenseDistribution(connection, table)
        }
      }
    }
  }
  return report
}

async function main(argv) {
  if (argv.includes('--help')) {
    console.log(
      [
        '敌方防御精度回填：953 → 952.8、477 → 476.2（boss / boss_info）',
        '',
        '  node scripts/migrate-boss-defense-precision.mjs           预检，不写库',
        '  node scripts/migrate-boss-defense-precision.mjs --write   升级列精度 → 备份 → 单事务写入 → 回读校验',
        '',
        '  --write               真正写库',
        '  --backup-dir=<dir>    备份目录（默认 migration-backups）',
        '  --help                打印本说明',
      ].join('\n'),
    )
    return 0
  }
  const write = argv.includes('--write')
  const backupDir = resolvePath(
    BACKEND_DIR,
    argv.find((arg) => arg.startsWith('--backup-dir='))?.slice('--backup-dir='.length) ??
      'migration-backups',
  )
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '123456',
    database: process.env.DB_NAME || 'zzz',
    charset: 'utf8mb4',
  })
  let report
  try {
    report = await runDefensePrecisionMigration(connection, {
      write,
      backupDir,
      database: {
        host: process.env.DB_HOST || 'localhost',
        name: process.env.DB_NAME || 'zzz',
      },
    })
  } finally {
    await connection.end()
  }

  console.log(JSON.stringify(report, null, 2))
  if (report.writeResult && report.writeResult.committed === false && report.writeResult.error) {
    return 1
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolvePath(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error)
      process.exit(1)
    },
  )
}
