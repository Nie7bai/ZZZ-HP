import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { keysOf, tables } from './catalog.mjs'
import { decide, digest, inspect } from './compare.mjs'

const names = Object.keys(tables)
const plural = values => values.map(() => '??').join(', ')
const encode = v => typeof v === 'object' && v !== null ? JSON.stringify(v) : v
const sum = bytes => createHash('sha256').update(bytes).digest('hex')

// 仅列出旧版会延迟创建、且可按现行表定义无损补齐的列。
const optionalLegacyColumns = new Set([
  'calculator_skills.skill_parameters', 'calculator_skills.nanoka_protected',
  'boss_info.weakness_sets', 'boss_info.scoring_note', 'boss_info.scoring_note_sets',
  'boss.weakness_set_id', 'boss.scoring_note', 'boss.scoring_note_set_id',
  'deduction_node.story_options_json',
])

export async function schemaPlan(connection) {
  const [columns] = await connection.query(
    'SELECT c.TABLE_NAME AS t, c.COLUMN_NAME AS k, c.COLUMN_TYPE AS typ, t.ENGINE AS engine ' +
    'FROM information_schema.COLUMNS c JOIN information_schema.TABLES t USING (TABLE_SCHEMA, TABLE_NAME) ' +
    'WHERE c.TABLE_SCHEMA=DATABASE() AND LOWER(c.TABLE_NAME) IN (?)',
    [names.map(n => n.toLowerCase())],
  )
  const plan = [], present = new Set(), structures = {}
  for (const name of names) {
    const schema = tables[name]
    const info = columns.filter(c => c.t.toLowerCase() === name.toLowerCase())
    if (!info.length) {
      plan.push({ name, sql: schema.ddl, reason: '创建缺失表 ' + name })
      continue
    }
    if (info.some(c => c.engine !== 'InnoDB')) throw new Error(name + ' 不支持事务')
    const fields = new Map(info.map(c => [c.k, c.typ]))
    for (const k of fields.keys()) {
      if (name === 'calculator_skills' && k === 'base_mult_factor') continue
      if (!Object.hasOwn(schema.fields, k)) throw new Error('存在未纳入同步的列 ' + name + '.' + k)
    }
    for (const [key, type] of Object.entries(schema.fields)) {
      const column = name + '.' + key
      if (!fields.has(key)) {
        if (!optionalLegacyColumns.has(column)) {
          throw new Error('缺少必需列，请先完成结构迁移 ' + column)
        }
        plan.push({ name, sql: 'ALTER TABLE ?? ADD COLUMN ?? ' + type, args: [name, key], reason: '新增 ' + column })
      } else if (['boss.defense', 'boss_info.defense'].includes(column) && !/^decimal\(\d+,[1-9]/i.test(fields.get(key))) {
        if (!/^int/i.test(fields.get(key))) throw new Error('无法安全升级 ' + column)
        const decimal = /^decimal\((\d+),(\d+)\)/i.exec(type)
        if (!decimal) throw new Error('无法确定目标精度 ' + column)
        const limit = 10 ** (Number(decimal[1]) - Number(decimal[2]))
        const [overflow] = await connection.query('SELECT 1 FROM ?? WHERE ?? <= ? OR ?? >= ? LIMIT 1',
          [name, key, -limit, key, limit])
        if (overflow.length) throw new Error(column + ' 超出 ' + decimal[0] + ' 范围，停止升级')
        plan.push({ name, sql: 'ALTER TABLE ?? MODIFY COLUMN ?? ' + type, args: [name, key], reason: '修正防御精度 ' + column })
      }
    }
    present.add(name)
    structures[name] = (await connection.query('SHOW CREATE TABLE ??', [name]))[0][0]['Create Table']
  }
  return { plan, present, structures }
}

export async function readTables(connection, present, lock = false) {
  const rows = {}
  for (const name of names) {
    rows[name] = present.has(name)
      ? (await connection.query('SELECT * FROM ??' + (lock ? ' FOR UPDATE' : ''), [name]))[0] : []
  }
  if (rows.calculator_skills.some(row => row.base_mult_factor != null && Number(row.base_mult_factor) !== 100)) {
    throw new Error('旧倍率列仍含非默认值，先按倍率迁移规范处理')
  }
  return rows
}

export function saveBackup(dir, info) {
  mkdirSync(dir, { recursive: true })
  const folder = mkdtempSync(join(dir, 'before-'))
  const file = join(folder, 'before.json')
  const text = JSON.stringify({ ...info, capturedAt: new Date().toISOString() }) + '\n'
  const sha256 = sum(text)
  writeFileSync(file, text, { flag: 'wx', mode: 0o600 })
  if (sum(readFileSync(file)) !== sha256) throw new Error('备份回读校验失败')
  writeFileSync(join(folder, 'before.sha256'), sha256 + '  before.json\n', { flag: 'wx' })
  return { file, sha256 }
}

async function writeAction(connection, { table, kind, fields, row }) {
  const keys = keysOf(table)
  const where = keys.map(() => '?? <=> ?').join(' AND ')
  const keyArgs = keys.flatMap(k => [k, row[k]])
  let query, args
  if (kind === 'insert') {
    const cols = Object.keys(row)
    query = 'INSERT INTO ?? (' + plural(cols) + ') VALUES (' + cols.map(() => '?').join(', ') + ')'
    args = [table, ...cols, ...cols.map(k => encode(row[k]))]
  } else if (kind === 'update') {
    query = 'UPDATE ?? SET ' + fields.map(() => '?? = ?').join(', ') + ' WHERE ' + where
    args = [table, ...fields.flatMap(k => [k, encode(row[k])]), ...keyArgs]
  } else {
    query = 'DELETE FROM ?? WHERE ' + where
    args = [table, ...keyArgs]
  }
  const [result] = await connection.query(query, args)
  if (result.affectedRows !== 1 || result.warningStatus) throw new Error(table + ' 写入未精确命中一行或有警告')
}

async function transaction(connection, readOnly, work) {
  await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
  await connection.query(readOnly ? 'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY' : 'START TRANSACTION')
  try {
    const value = await work()
    await connection.commit()
    return value
  } catch (error) {
    try { await connection.rollback() } catch (rollback) {
      connection.destroy()
      throw new AggregateError([error, rollback], '回滚失败，请从备份核对数据')
    }
    throw error
  }
}

function loadLast(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

// DDL 独立于数据事务。结构变化后先对旧列复核，避免把确认后发生的本机编辑覆盖掉。
function assertUnchanged(before, after, expected) {
  const original = {}
  for (const t of names) {
    const keys = Object.keys(before[t][0] ?? {})
    original[t] = after[t].map(row => Object.fromEntries(keys.map(k => [k, row[k]])))
  }
  if (inspect(before, original).actions.length || names.some(t => before[t].length !== after[t].length)) {
    throw new Error('备份后发生并发编辑，数据写入已停止')
  }
  return inspect(expected, after)
}

export async function synchronize({ connect, expected, directory, source, apply = false, backup = false,
  accept, assertCurrent = () => {}, onBackup = () => {} }) {
  const connection = await connect()
  const state = join(directory, 'verified.json')
  try {
    const [[database]] = await connection.query(
      'SELECT DATABASE() AS name, @@port AS port, @@server_uuid AS server, @@session.time_zone AS timeZone',
    )
    const schema = await schemaPlan(connection)
    const before = await transaction(connection, true, () => readTables(connection, schema.present))
    const snapshot = inspect(expected, before)
    const { actualHash, expectedHash } = snapshot
    const migrations = schema.plan.map(x => x.reason)
    const differences = snapshot.actions.length > 0 || migrations.length > 0
    const confirmation = digest({ source, database, actualHash, expectedHash, migrations }).slice(0, 20)
    const previous = loadLast(state)
    const decision = decide({ differences, accept, confirmation, empty: names.every(t => !before[t].length),
      lastVerified: previous?.database === digest(database) && previous?.hash === actualHash })
    const report = { source, database, tables: snapshot.tables, migrations, actualHash, expectedHash, confirmation,
      hasDifferences: differences, decision, writes: 0 }
    if (backup || (apply && differences && decision !== 'conflict')) {
      report.backup = saveBackup(directory, { source, database, tables: before, structures: schema.structures })
      await onBackup(report.backup)
    }
    assertCurrent()
    if (!apply || decision === 'conflict') return report
    if (differences) {
      await connection.query('SET SESSION innodb_lock_wait_timeout=8')
      await connection.query('SET SESSION lock_wait_timeout=8')
      for (const step of schema.plan) await connection.query(step.sql, step.args)
      const upgraded = await schemaPlan(connection)
      if (upgraded.plan.length) throw new Error('表结构升级不完整')
      report.writes = await transaction(connection, false, async () => {
        const locked = await readTables(connection, upgraded.present, true)
        const { actions } = assertUnchanged(before, locked, expected)
        for (const action of actions.filter(a => a.kind === 'delete')) await writeAction(connection, action)
        for (const action of actions.filter(a => a.kind !== 'delete')) await writeAction(connection, action)
        const result = inspect(expected, await readTables(connection, upgraded.present))
        if (result.actions.length || result.actualHash !== expectedHash) throw new Error('事务内回读不一致，撤销本轮写入')
        assertCurrent()
        return actions.length
      })
    }
    const verify = await connect()
    try {
      const current = await schemaPlan(verify)
      const rows = await transaction(verify, true, () => readTables(verify, current.present))
      const verified = inspect(expected, rows)
      if (current.plan.length || verified.actions.length || verified.actualHash !== expectedHash) {
        throw new Error('提交后复查不一致，不能标为同步完成')
      }
      assertCurrent()
      mkdirSync(directory, { recursive: true })
      const tmp = state + '.' + process.pid + '.tmp'
      writeFileSync(tmp, JSON.stringify({ database: digest(database), hash: expectedHash, commit: source.commit }) + '\n')
      renameSync(tmp, state)
      return { ...report, before: report.tables, tables: verified.tables, actualHash: verified.actualHash,
        hasDifferences: false, decision: 'verified' }
    } finally { await verify.end() }
  } finally { await connection.end() }
}
