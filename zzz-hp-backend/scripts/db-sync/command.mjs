import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { loadCatalog, paths } from './catalog.mjs'
import { synchronize } from './synchronize.mjs'
import { installHooks } from './hooks.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const git = (...args) => execFileSync('git', args,
  { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function print(report) {
  const rows = Object.entries(report.tables)
  console.log('项目 ' + report.source.commit + '，本机 ' + report.database.name + '，端口 ' + report.database.port)
  for (const [name, diff] of Object.entries(report.before ?? report.tables)) {
    if (diff.missing.length || diff.extra.length || diff.changed.length) {
      console.log(name + ' 库中缺少 ' + diff.missing.length + '，库中多出 ' + diff.extra.length + '，字段不同 ' + diff.changed.length)
      console.log(JSON.stringify({ missing: diff.missing.slice(0, 5), extra: diff.extra.slice(0, 5), changed: diff.changed.slice(0, 5) }))
    }
  }
  for (const migration of report.migrations) console.log(migration)
  if (report.hasDifferences) {
    console.error('数据库未同步。npm run db:check -- --json 可查看完整主键和字段清单。')
    if (report.decision === 'conflict') {
      console.error('本机有未确认的内容。请先核对并保留需要的改动。只有确认以仓库覆盖所列差异时才执行')
      console.error('npm run db:sync -- --accept=' + report.confirmation)
    } else console.error('请执行 npm run db:sync')
  } else {
    console.log(rows.length + ' 张表一致，共 ' + rows.reduce((n, [, r]) => n + r.source, 0) +
      ' 行，本次写入 ' + report.writes + ' 行。业务数据 SHA-256 ' + report.actualHash)
  }
}

export async function main() {
  const { values: flags } = parseArgs({ options: {
    apply: { type: 'boolean' }, backup: { type: 'boolean' }, json: { type: 'boolean' },
    accept: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } })
  if (flags.help) {
    console.log('node scripts/db-sync.mjs [--json] [--backup] [--apply [--accept=差异确认码]]')
    return
  }
  if (flags.accept !== undefined && (!flags.apply || !flags.accept)) throw new Error('确认码仅用于写入')
  const file = resolve(root, '.env')
  const env = { ...(existsSync(file) ? dotenv.parse(readFileSync(file)) : {}), ...process.env }
  const host = env.DB_HOST || 'localhost'
  const database = env.DB_NAME || 'zzz'
  if (!['localhost', '127.0.0.1', '::1'].includes(host) || database !== 'zzz') throw new Error('仅限本机 zzz')
  const connect = () => mysql.createConnection({
    host, database, port: Number(env.DB_PORT || 3306), user: env.DB_USER || 'root',
    password: env.DB_PASSWORD, charset: 'utf8mb4', dateStrings: true, connectTimeout: 5000,
  })
  const source = { commit: git('rev-parse', 'HEAD'), paths }
  const directory = resolve(root, git('rev-parse', '--absolute-git-dir'), 'zzz-db-sync')
  const assertCurrent = () => {
    if (git('rev-parse', 'HEAD') !== source.commit) throw new Error('同步期间项目版本发生变化')
    const inputs = [...Object.values(paths), 'scripts/db-sync', 'scripts/db-sync.mjs', 'src']
    if (git('status', '--porcelain', '--untracked-files=all', '--', ...inputs)) {
      throw new Error('同步来源或后端逻辑尚未提交，请先核对工作区')
    }
    git('ls-files', '--error-unmatch', '--', ...Object.values(paths), 'scripts/db-sync/schema.sql')
  }
  assertCurrent()
  const report = await synchronize({ connect, directory, source, expected: loadCatalog(), assertCurrent,
    ...flags, onBackup: b => console.error('写入前备份 ' + b.file + ' SHA-256 ' + b.sha256) })
  if (flags.apply && !report.hasDifferences) installHooks()
  if (flags.json) console.log(JSON.stringify(report, null, 2))
  else print(report)
  if (report.hasDifferences) process.exitCode = 2
}
