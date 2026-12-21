import { writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import mysql from 'mysql2/promise'
import { loadCatalog } from './db-sync/catalog.mjs'
import { digest, inspect } from './db-sync/compare.mjs'
import { readTables, saveBackup, schemaPlan } from './db-sync/synchronize.mjs'
import { checkLegacyZones, legacyZoneTables } from './migrate-damage-zone-config.mjs'
import {
  assertCanReplaceTable, assertSafeUpgradeNumbers, databaseOptions, planSkillFormulas, stageUpgradeTable,
  writeSharedFormulas, writeSkillFormulas,
} from './migrate-skill-formulas.mjs'

const skillTable = 'calculator_skills'
const sharedTable = 'calculator_shared_scheme'

async function preflight(db, database, catalog) {
  const [[identity]] = await db.query('SELECT DATABASE() AS name, @@port AS port, @@server_uuid AS server')
  if (!database || identity.name !== database) throw Error('目标库不符')
  const zones = await legacyZoneTables(db)
  if (zones.length) await checkLegacyZones(db)
  const formulas = await planSkillFormulas(db)
  const { plan, present, structures } = await schemaPlan(db)
  // 只升级已有表。空库初始化与业务内容同步仍由原工具负责。
  const columns = plan.filter(step => present.has(step.name))
  const replace = new Set(columns.map(step => step.name))
  if (formulas.changeSkills) replace.add(skillTable)
  if (formulas.updates.length) replace.add(sharedTable)
  const affected = [...replace, ...zones]
  const tables = await readTables(db, present)
  const differences = {}
  for (const [table, diff] of Object.entries(inspect(catalog, tables).tables)) {
    const { missing, extra, changed } = diff
    if (missing.length || extra.length || changed.length) {
      differences[table] = { missing: missing.length, extra: extra.length, changed: changed.length }
    }
  }
  for (const name of affected) {
    await assertCanReplaceTable(db, name)
    const [conflicts] = await db.query(
      'SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN (?)',
      [[name + '_upgrade_before', name + '_t40_next']],
    )
    if (conflicts.length) throw Error('已存在候选表或备份表 ' + conflicts[0].TABLE_NAME)
    if (!present.has(name)) {
      structures[name] = (await db.query('SHOW CREATE TABLE ??', [name]))[0][0]['Create Table']
      tables[name] = (await db.query('SELECT * FROM ??', [name]))[0]
    }
  }
  if (affected.length) assertSafeUpgradeNumbers(tables, 'tables')
  const summary = {
    database: identity, pending: affected, columns: columns.map(step => step.reason),
    skills: formulas.skills.length, converted: formulas.report.filter(r => r.before !== r.after).length,
    sharedSchemes: formulas.updates.length, differences,
  }
  return { summary, columns, replace, formulas, backup: { database: identity, structures, tables } }
}

function switchSql({ summary, replace }, rollbackId) {
  const moves = []
  for (const table of summary.pending) {
    if (rollbackId) {
      if (replace.has(table)) moves.push([table, table + '_upgrade_after_' + rollbackId])
      moves.push([table + '_upgrade_before', table])
    } else {
      moves.push([table, table + '_upgrade_before'])
      if (replace.has(table)) moves.push([table + '_t40_next', table])
    }
  }
  return 'RENAME TABLE ' + moves.map(pair => mysql.format('?? TO ??', pair)).join(', ')
}

export async function upgradeCalculatorDatabase(db, { database, apply, backup, onBackup = () => {} }) {
  if (apply && !backup) throw Error('--apply 必须指定 --backup 目录')
  const catalog = loadCatalog()
  const plan = await preflight(db, database, catalog)
  if (!apply || !plan.summary.pending.length) return plan.summary

  const saved = saveBackup(backup, plan.backup)
  const rollback = join(dirname(saved.file), 'rollback.sql')
  const rollbackId = basename(dirname(saved.file)).slice(-6)
  writeFileSync(rollback, mysql.format('USE ??;\n', [database]) + switchSql(plan, rollbackId) + ';\n', { flag: 'wx' })
  onBackup(saved)
  await db.query('SET SESSION lock_wait_timeout=10')
  for (const table of plan.replace) {
    const target = await stageUpgradeTable(db, table)
    for (const step of plan.columns.filter(c => c.name === table)) {
      await db.query(step.sql, [target, ...step.args.slice(1)])
    }
    if (table === skillTable) await writeSkillFormulas(db, target, plan.formulas)
    if (table === sharedTable) await writeSharedFormulas(db, target, plan.formulas)
    const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM ??', [target])
    if (Number(total) !== plan.backup.tables[table].length) throw Error(table + ' 候选表行数不符')
  }
  // 要求停写。切换前再次核对来源，任何一张表变化都保留原表。
  for (const table of new Set(['character', ...plan.summary.pending])) {
    const [rows] = await db.query('SELECT * FROM ??', [table])
    if (digest(rows) !== digest(plan.backup.tables[table])) throw Error(table + ' 备份后发生变化，停止切换')
  }
  await db.query(switchSql(plan))
  const verified = await preflight(db, database, catalog)
  if (verified.summary.pending.length) throw Error('切换后仍有待迁移项，请保持停写并检查备份')
  return { ...verified.summary, applied: plan.summary, backup: saved, rollback }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: {
      database: { type: 'string' }, apply: { type: 'boolean' }, backup: { type: 'string' },
    } })
    const config = databaseOptions(values.database)
    const db = await mysql.createConnection({ ...config, dateStrings: true, charset: 'utf8mb4' })
    try {
      const result = await upgradeCalculatorDatabase(db, {
        ...values, onBackup: info => console.error('已校验备份 ' + info.file),
      })
      console.log(JSON.stringify(result, null, 2))
    } finally { await db.end() }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
