/**
 * 敌方防御精度回填（部署者用）。
 *
 * 背景：2026-12-01 起防御的精确值是 476.2 / 952.8（原 477 / 953），
 * `boss` / `boss_info` 的列已改为 DECIMAL(8,1)。老库的存量行仍是整数，
 * 只升级列类型不会改值，需要本脚本把 953 → 952.8、477 → 476.2。
 *
 * 用法：
 *   node scripts/migrate-boss-defense-precision.mjs              # 预检，不写库（默认）
 *   node scripts/migrate-boss-defense-precision.mjs --write      # 备份 → 升级列精度 → 单事务写入 → 按行回读校验
 *
 * 选项：
 *   --write                 真正写库；缺省只预检
 *   --backup-dir=<dir>      备份目录，默认 `zzz-hp-backend/migration-backups`
 *   --help                  打印本说明
 *
 * 幂等：列精度足够且没有 953/477 时无需迁移。结构修改独立提交。
 * 备份是两张表的全量行，回退时按 id 写回 defense 即可。
 * 退出码：0 = 成功（含「无需迁移」）；1 = 失败。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
import { DEFENSE_TABLES, readDefenseColumn, upgradeDefenseColumn } from '../src/utils/bossDefenseColumn.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BACKEND_DIR = resolvePath(__dirname, '..')
dotenv.config({ path: join(BACKEND_DIR, '.env') })

export { DEFENSE_TABLES }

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
      { encoding: 'utf8', flag: 'wx' },
    )
    backups.push({ table, path, rows: rows.length })
  }
  return backups
}

export async function applyBackfill(connection) {
  await connection.beginTransaction()
  try {
    const updated = {}
    for (const table of DEFENSE_TABLES) {
      updated[table] = 0
      for (const { from, to } of DEFENSE_BACKFILL) {
        const [targets] = await connection.query(
          'SELECT id FROM ?? WHERE defense = ? FOR UPDATE', [table, from],
        )
        if (!targets.length) continue
        const ids = targets.map(row => row.id)
        await connection.query('UPDATE ?? SET defense = ? WHERE id IN (?)', [table, to, ids])
        const [rows] = await connection.query('SELECT id, defense FROM ?? WHERE id IN (?)', [table, ids])
        const actual = new Map(rows.map(row => [row.id, row.defense]))
        for (const id of ids) {
          if (Number(actual.get(id)) !== to) {
            throw new Error(`${table} ID ${id} 防御回读应为 ${to}，实际为 ${actual.get(id) ?? '缺失'}`)
          }
        }
        updated[table] += ids.length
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

async function main(argv) {
  if (argv.includes('--help')) {
    console.log(
      [
        '敌方防御精度回填：953 → 952.8、477 → 476.2（boss / boss_info）',
        '',
        '  node scripts/migrate-boss-defense-precision.mjs           预检，不写库',
        '  node scripts/migrate-boss-defense-precision.mjs --write   备份 → 升级列精度 → 单事务写入 → 按行回读校验',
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
    const columns = {}
    const targets = {}
    for (const table of DEFENSE_TABLES) {
      columns[table] = await readDefenseColumn(connection, table)
      if (!columns[table]) throw new Error(`缺少 ${table}.defense，无法迁移`)
      targets[table] = await countTargets(connection, table)
    }
    const totalTargets = Object.values(targets)
      .flat()
      .reduce((total, item) => total + item.rows, 0)
    report = {
      mode: write ? 'write' : 'dry-run',
      database: {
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
      if (!totalTargets && !DEFENSE_TABLES.some(table => columns[table].needsUpgrade)) {
        report.writeResult = { committed: false, error: null, skipped: '无需迁移（列精度足够且没有 953/477 行）' }
      } else {
        report.backups = await backupTables(connection, backupDir)
        report.columnUpgrade = []
        for (const table of DEFENSE_TABLES) {
          const column = columns[table]
          await upgradeDefenseColumn(connection, table, column)
          report.columnUpgrade.push({ table, altered: column.needsUpgrade, previousType: column.type })
        }
        report.writeResult = await applyBackfill(connection)
        if (report.writeResult.committed) {
          report.distributionAfter = {}
          for (const table of DEFENSE_TABLES) {
            report.distributionAfter[table] = await defenseDistribution(connection, table)
          }
        }
      }
    }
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
