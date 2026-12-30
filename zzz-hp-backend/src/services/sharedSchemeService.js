import { SCHEME_PACK_VERSION, INCOMPATIBLE_SCHEME, prepareSharedScheme, schemePackFormatError, legacySchemeStructureIssue } from '../shared/schemeValidation.js'
import { convertV8SchemePack, upgradedPresetId } from '../shared/schemeV8Conversion.js'
import { CalculatorInputError } from '../shared/calculatorInputError.js'
import { convertV7SchemePack, v7SkillDirectoryIssue } from '../shared/schemeV7Conversion.js'
import { readSchemePresets, readPreparedSchemePresets } from './schemePresets.js'
import { prepareCurrentSkillTargetDocument } from '../utils/calculatorSkillConditionValidation.js'
import crypto from 'node:crypto'
import pool from '../config/db.js'
import { isDeepStrictEqual } from 'node:util'

/**
 * 共用方案（服务端预设方案）。
 *
 * - 管理端导入现有方案库导出包（`zzz-hp-schemes`），每个方案一行；
 * - 用户侧只读，复制到本机 IndexedDB 后才是「自己的方案」；
 * - 公开依赖仅含可用流程和额外增益用到的自建招式。旧组定义仅供管理追溯。
 */

const TABLE = 'calculator_shared_scheme_v' + SCHEME_PACK_VERSION
const RECOVERY_TABLE = TABLE + '_recovery'
const V6_TABLE = 'calculator_shared_scheme_v6'
const V7_TABLE = 'calculator_shared_scheme_v7'
const V8_TABLE = 'calculator_shared_scheme_v8'
const BACKUP_TABLE = TABLE + '_upgrade_backup'
const ORIGINAL_TABLES = ['calculator_shared_scheme', 'calculator_shared_scheme_recovery',
  V6_TABLE, V6_TABLE + '_recovery', V7_TABLE, V7_TABLE + '_recovery',
  V8_TABLE, V8_TABLE + '_recovery', V8_TABLE + '_v7_backup']

// 只读追溯，不建旧表。JSON 列按原始文本返回，避免把旧档中的大整数转成 JS 数字。
async function readOriginalTables(db, { lockSource, skipSource } = {}) {
  const tables = {}
  for (const table of ORIGINAL_TABLES) {
    if (lockSource && !table.startsWith(lockSource)) continue
    if (skipSource && table.startsWith(skipSource)) continue
    try {
      const [rows] = await db.query({
        sql: 'SELECT * FROM ' + table + ([V7_TABLE, V8_TABLE].some(prefix => table.startsWith(prefix)) ? ' ORDER BY id' : '') + (lockSource ? ' FOR UPDATE' : ''),
        typeCast(field, next) {
          return ['JSON','LONGLONG','NEWDECIMAL','TIMESTAMP','DATETIME','DATE'].includes(field.type)
            ? field.string('utf8') : next()
        },
      })
      tables[table] = rows
    } catch (error) {
      if (error.code !== 'ER_NO_SUCH_TABLE') throw error
    }
  }
  return tables
}

const MAX_PACK_BYTES = 8 * 1024 * 1024
const MAX_SCHEMES = 200
const MAX_SCHEME_BYTES = 1024 * 1024
const MAX_NAME_LENGTH = 120
const MAX_FOLDER_LENGTH = 255
const MAX_DESCRIPTION_LENGTH = 500
const MAX_RECOVERY_REASON_LENGTH = 500

let ensured = false
let recoveryTableReady = false

function invalid(message) {
  return Object.assign(new CalculatorInputError(message), { code: 'INVALID_SHARED_SCHEME' })
}

function readString(value, maxLength = 0) {
  const text = typeof value === 'string' ? value.trim() : ''
  return maxLength > 0 ? text.slice(0, maxLength) : text
}

// 长编号可能挤掉末尾的错误说明。只缩短摘要，原始方案和依赖另行保存。
function recoveryReason(value) {
  const text = readString(value)
  if (text.length <= MAX_RECOVERY_REASON_LENGTH) return text
  const tailLength = Math.floor(MAX_RECOVERY_REASON_LENGTH / 2)
  return (text.slice(0, MAX_RECOVERY_REASON_LENGTH - tailLength - 1) + '…' + text.slice(-tailLength)).toWellFormed()
}

function parseJson(value, fallback) {
  if (value == null) return fallback
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return fallback
  }
}

// 只用于留档、判重和追溯下载。校验和计算仍用普通 JS 值。
function parseRecoveryJson(text) {
  return JSON.parse(text, (_key, value, context) => {
    if (typeof value === 'number' && String(value) !== context.source) {
      return JSON.rawJSON(context.source)
    }
    return value
  })
}

function recoveryOriginal(rawJson, dependenciesJson) {
  return {
    raw: parseRecoveryJson(rawJson),
    dependencies: dependenciesJson === null ? null : parseRecoveryJson(dependenciesJson),
  }
}

const agentIdFields = new Set(['agentId', 'ownerAgentId', 'triggerAgentId', 'anomalyPowerAgentId'])
const agentKeyedMaps = new Set(['slotPanels', 'anomalySlotPanels', 'skillTalentLevelsByAgent'])

// 角色改名时检查整个发布记录，覆盖旧单流程、所有可编辑套和组内覆盖。原文字符串和说明文字不参与匹配。
function referencesAgent(value, id) {
  const pending = [value]
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== 'object') continue
    for (const [key, child] of Object.entries(node)) {
      if (agentIdFields.has(key) && typeof child === 'string' && child.trim() === id) return true
      if (!child || typeof child !== 'object') continue
      if (agentKeyedMaps.has(key) && Object.hasOwn(child, id)) return true
      pending.push(child)
    }
  }
  return false
}

export async function assertSharedSchemesAllowAgentRename(conn, id) {
  // 与共用库升级保持同一加锁顺序。切换前保护 v8，切换后只读原件不再影响新版改名。
  let upgraded = false
  try {
    const [rows] = await conn.query('SELECT id FROM ' + BACKUP_TABLE + ' WHERE id = 1 FOR UPDATE')
    upgraded = rows.length > 0
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error
  }
  if (!upgraded) await checkPublishedReferences(conn, V8_TABLE, id)
  await checkPublishedReferences(conn, TABLE, id)
}

async function checkPublishedReferences(conn, table, id) {
  let rows
  try {
    // 早期发布表只有依赖列。使用改名事务的连接，不能在这里按需建表。
    rows = (await conn.query(`SELECT * FROM \`${table}\` FOR UPDATE`))[0]
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return
    throw error
  }
  for (const row of rows) {
    if (referencesAgent(parseJson(row.payload, null), id) || referencesAgent(parseJson(row.dependencies, null), id)) {
      throw new Error(`共用方案 ${row.name || row.id} 仍引用此角色，无法修改角色 ID`)
    }
  }
}

function normalizeFolder(value) {
  const text = readString(value, MAX_FOLDER_LENGTH).replace(/\\/g, '/')
  if (!text || text === '/') return ''
  return (text.startsWith('/') ? text : `/${text}`).replace(/\/+$/, '')
}

/** 稳定 id：同目录同名重复导入会命中同一行；改名视为新方案 */
export function sharedSchemeId(folder, name) {
  const hash = crypto
    .createHash('sha1')
    .update(`${normalizeFolder(folder)}\n${readString(name)}`)
    .digest('hex')
    .slice(0, 16)
  return `schv${SCHEME_PACK_VERSION}-${hash}`
}

// 发布和下载共用同一个投影。依赖列仅保留空容器。
function projectCheckedSharedPayload(prepared, presets) {
  try {
    const report = prepared.inspect(presets.definitions)
    const payload = prepareCurrentSkillTargetDocument(report.entry, '共用方案')
    return { payload, dependencies: {}, notices: report.notices,
      reason: report.reason ? recoveryReason('部分流程已隔离：' + report.reason) : '' }
  } catch (error) {
    if (!(error instanceof CalculatorInputError)) throw error
    return { reason: recoveryReason(error.message) || '方案或依赖校验失败' }
  }
}

async function inspectStoredSchemes(db, rows) {
  const originals = rows.map(row => {
    const payload = row.payload_json ?? row.payload
    const dependencies = Object.hasOwn(row, 'dependencies_json') ? row.dependencies_json : row.dependencies
    const raw = parseJson(payload, payload)
    const originalDependencies = parseJson(dependencies, dependencies)
    if (row.format_version !== SCHEME_PACK_VERSION) return { row, raw, reason: recoveryReason(row.id + ' ' + INCOMPATIBLE_SCHEME) }
    if (!isDeepStrictEqual(originalDependencies ?? {}, {})) return { row, raw, reason: '新版依赖列必须为空' }
    try {
      return { row, raw, prepared: prepareSharedScheme(structuredClone(raw)) }
    } catch (error) {
      if (!(error instanceof CalculatorInputError)) throw error
      return { row, raw, reason: recoveryReason(error.message) }
    }
  })
  const prepared = originals.filter(item => item.prepared).map(item => item.prepared)
  const presets = await readPreparedSchemePresets(db, prepared)
  return originals.map(({ row, raw, prepared, reason }) => prepared
    ? { row, raw, ...projectCheckedSharedPayload(prepared, presets) }
    : { row, raw, reason })
}

export async function preflightSharedSchemes(db) {
  const [tables] = await db.query('SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema=DATABASE() AND TABLE_NAME=?', [TABLE])
  if (!tables.some(row => row.TABLE_NAME === TABLE)) return []
  const [rows] = await db.query(`SELECT id, name, format_version, payload, dependencies FROM ${TABLE}`)
  const inspected = await inspectStoredSchemes(db, rows)
  const issues = inspected.filter(item => item.reason).map(item => item.row.id + ' ' + item.reason)
  if (issues.length) throw new Error(issues.join('；'))
  return inspected.flatMap(item => item.notices ?? [])
}

function archivedScheme(sourceKey, raw, dependencies, reason) {
  const name = readString(raw?.name, MAX_NAME_LENGTH) || readString(sourceKey.split('/').pop(), MAX_NAME_LENGTH) || '未命名'
  const id = crypto.createHash('sha256').update(JSON.stringify([sourceKey, raw, dependencies])).digest('hex')
  return { id, sourceKey, name, reason, raw, dependencies }
}

/** 先核对全部原件，结构错误不得进入依赖查询或写事务。 */
function checkSharedSchemePack(rawPack) {
  const issue = schemePackFormatError(rawPack)
  if (issue) throw invalid(issue)
  const entries = Object.entries(rawPack.schemes)
  if (!entries.length) throw invalid('方案包里没有方案')
  if (entries.length > MAX_SCHEMES) throw invalid(`方案数量过多（上限 ${MAX_SCHEMES}）`)
  if (Buffer.byteLength(JSON.stringify(rawPack), 'utf8') > MAX_PACK_BYTES) {
    throw invalid('方案包过大（上限 8MB）')
  }
  return entries.map(([key, original]) => {
    if (Buffer.byteLength(JSON.stringify(original), 'utf8') > MAX_SCHEME_BYTES) {
      throw invalid(key + ' 单条方案超出发布大小上限')
    }
    try {
      return { key, prepared: prepareSharedScheme(structuredClone(original), { publication: true }) }
    } catch (error) {
      if (!(error instanceof CalculatorInputError)) throw error
      throw invalid(key + ' ' + error.message)
    }
  })
}

export function buildSharedSchemeRows(rawPack) {
  return projectSharedSchemeRows(checkSharedSchemePack(rawPack))
}

function projectSharedSchemeRows(entries, presets = { definitions: [] }) {
  const usedIds = new Set()
  const rows = []
  const quarantined = []
  entries.forEach(({ key, prepared }, index) => {
    const { payload: entry, dependencies, reason } = projectCheckedSharedPayload(prepared, presets)
    if (!entry) throw invalid(key + ' ' + reason)
    const name = readString(entry.name, MAX_NAME_LENGTH)
    if (!name) throw invalid(key + ' 方案名为空')
    if (reason) quarantined.push(archivedScheme(key, prepared.entry, {}, reason))
    const folder = normalizeFolder(entry.folder)
    let id = sharedSchemeId(folder, name)
    if (usedIds.has(id)) {
      let suffix = 2
      while (usedIds.has(`${id}-${suffix}`)) suffix++
      id = `${id}-${suffix}`
    }
    usedIds.add(id)
    rows.push({
      id, name, folder, description: readString(entry.description, MAX_DESCRIPTION_LENGTH),
      payload: entry, dependencies,
      sortOrder: Number.isFinite(Number(entry.order)) ? Number(entry.order) : index,
    })
  })
  return { rows, skipped: entries.length - rows.length, quarantined }
}

async function ensureRecoveryTable() {
  if (recoveryTableReady) return
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${RECOVERY_TABLE} (
      id CHAR(64) NOT NULL PRIMARY KEY,
      source_key TEXT NOT NULL,
      name VARCHAR(120) NOT NULL,
      reason VARCHAR(${MAX_RECOVERY_REASON_LENGTH}) NOT NULL,
      raw_record JSON NOT NULL,
      dependencies JSON NOT NULL,
      first_seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `)
  recoveryTableReady = true
}

async function ensureTable() {
  if (ensured) return
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      format_version INT NOT NULL,
      name VARCHAR(120) NOT NULL,
      folder VARCHAR(255) NOT NULL DEFAULT '',
      description VARCHAR(500) NOT NULL DEFAULT '',
      payload JSON NOT NULL,
      dependencies JSON NULL,
      sort_order DOUBLE NOT NULL DEFAULT 0,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_enabled_sort (enabled, sort_order, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `)
  ensured = true
}

function mapRow(row) {
  return {
    id: row.id,
    version: row.format_version,
    name: row.name,
    folder: row.folder || '',
    description: row.description || '',
    sortOrder: Number(row.sort_order) || 0,
    enabled: Boolean(row.enabled),
    updatedAt: row.updated_at,
  }
}

async function writeRecoveryRow(conn, item) {
  await conn.query(
    `INSERT INTO ${RECOVERY_TABLE} (id, source_key, name, reason, raw_record, dependencies)
     VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = VALUES(id)`,
    [item.id, item.sourceKey, item.name, recoveryReason(item.reason), JSON.stringify(item.raw), JSON.stringify(item.dependencies)],
  )
}

async function runSharedSchemeWrite(write) {
  const conn = await pool.getConnection()
  let started = false
  let discard = false
  try {
    await conn.beginTransaction()
    started = true
    const result = await write(conn)
    await conn.commit()
    return result
  } catch (err) {
    if (started) {
      try {
        await conn.rollback()
      } catch (rollbackError) {
        discard = true
        throw new AggregateError([err, rollbackError], '共用方案写入失败，无法确认回滚')
      }
    }
    throw err
  } finally {
    if (discard) conn.destroy()
    else conn.release()
  }
}

function sharedSchemePath(row) {
  return JSON.stringify([normalizeFolder(row.folder), readString(row.name)])
}

async function protectStoredSchemes(conn, { mergeTargets, deleteId } = {}) {
  const targets = mergeTargets && new Map(mergeTargets.map(row => [row.id, row]))
  const ids = targets ? [...targets.keys()].sort() : deleteId ? [deleteId] : null
  const where = ids ? ' WHERE id IN (' + ids.map(() => '?').join(', ') + ')' : ''
  const [existing] = await conn.query(`
    SELECT id, name, folder, format_version, CAST(payload AS CHAR CHARACTER SET utf8mb4) AS payload_json,
           CAST(dependencies AS CHAR CHARACTER SET utf8mb4) AS dependencies_json
    FROM ${TABLE}${where} FOR UPDATE
  `, ids ?? [])
  for (const row of existing) {
    if (row.format_version !== SCHEME_PACK_VERSION) throw invalid(row.id + ' ' + INCOMPATIBLE_SCHEME)
    if (!targets) continue
    const incoming = targets.get(row.id)
    if (!incoming || sharedSchemePath(incoming) !== sharedSchemePath(row)) {
      throw invalid((incoming?.name ?? row.id) + ' 的编号已由 ' + normalizeFolder(row.folder) + '/' + row.name + ' 使用，请核对名称和目录后再合并')
    }
  }
  for (const { row, reason, payload } of await inspectStoredSchemes(conn, existing)) {
    if (deleteId && !payload) throw invalid('损坏方案只读，请导出追溯文件')
    if (!reason) continue
    const { raw, dependencies } = recoveryOriginal(row.payload_json, row.dependencies_json)
    const entry = archivedScheme(row.id, raw, dependencies, reason)
    await writeRecoveryRow(conn, { ...entry, name: row.name || entry.name })
  }
  return existing.length
}

async function readUpgradeBackup(db, locked = false) {
  try {
    const [[row]] = await db.query('SELECT snapshot FROM ' + BACKUP_TABLE + ' WHERE id = 1' + (locked ? ' FOR UPDATE' : ''))
    return row ? JSON.parse(row.snapshot) : null
  } catch (error) {
    if (locked || error.code !== 'ER_NO_SUCH_TABLE') throw error
    return null
  }
}

async function hasUpgradeTarget(db, locked) {
  for (const table of [TABLE, RECOVERY_TABLE]) {
    try {
      const [rows] = await db.query('SELECT id FROM ' + table + (locked ? ' FOR UPDATE' : ' LIMIT 1'))
      if (rows.length) return true
    } catch (error) {
      if (locked || error.code !== 'ER_NO_SUCH_TABLE') throw error
    }
  }
  return false
}

// 仅管理端显式预览和确认时运行。每条旧记录是一个独立来源。
function upgradeSource(version) {
  if (version === 7) return V7_TABLE
  if (version === 8) return V8_TABLE
  throw invalid('共用方案升级来源版本无效')
}

function inspectUpgradeSource(row, version) {
  const raw = parseJson(row.payload, null)
  const dependencies = parseJson(row.dependencies, row.dependencies == null ? {} : null)
  let v7Directory
  let issue
  if (row.format_version !== version || !raw || !dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) {
    issue = 'v' + version + ' 原件格式错误'
  } else if (version === 8 && !isDeepStrictEqual(dependencies, {})) {
    issue = 'v8 依赖列必须为空'
  } else {
    issue = legacySchemeStructureIssue(raw, version)
    if (!issue && version === 7) {
      v7Directory = { customSkills: dependencies.customSkills ?? [], skillGroups: dependencies.skillGroups ?? [] }
      issue = v7SkillDirectoryIssue(v7Directory)
    }
  }
  return { row, raw, v7Directory, issue }
}

async function planUpgrade(db, tables, version, locked) {
  const table = upgradeSource(version)
  const prefix = 'v' + version + '/'
  const originals = tables[table] ?? []
  const recovered = tables[table + '_recovery'] ?? []
  const rows = []
  const archive = []
  const assignments = []
  const rejected = []
  const notices = []
  const unassigned = []
  const conflict = await hasUpgradeTarget(db, locked) ? '新版共用库或恢复表已有数据，未覆盖现有记录' : ''
  for (const row of recovered) {
    const record = archivedScheme(prefix + 'recovery/' + row.id, row, {}, recoveryReason(row.reason) || '旧版恢复资料')
    archive.push(record)
    assignments.push({ source: 'recovery', oldId: row.id, recoveryId: record.id })
  }
  // 先逐份检查，再批量查目录。查询故障必须终止本次预检或事务，不能记作某个方案损坏。
  const sources = originals.map(row => inspectUpgradeSource(row, version))
  const usable = sources.filter(source => !source.issue)
  const entries = usable.map(source => source.raw)
  const packs = version === 8 ? entries : usable.map(source => source.v7Directory)
  const presets = await readSchemePresets(db, packs, entries, { lock: locked })
  for (const { row, raw, v7Directory, issue } of sources) {
    try {
      if (issue) throw invalid(issue)
      const pack = { type: 'zzz-hp-schemes', version, schemes: { [row.id]: raw } }
      const options = { presetSkills: presets.definitions, sourceVersion:version }
      const v8 = version === 7
        ? convertV7SchemePack({ ...pack, ...v7Directory }, options)
        : { pack, rejected: [], unassigned: [], notices: [] }
      if (v8.rejected.length) throw invalid(v8.rejected[0].reason)
      const converted = await convertV8SchemePack(v8.pack, options)
      if (converted.rejected.length) throw invalid(converted.rejected[0].reason)
      const result = projectSharedSchemeRows(checkSharedSchemePack(converted.pack), presets)
      if (result.rows.length !== 1) throw new Error('转换结果数量不符')
      const { payload } = result.rows[0]
      // 名称与目录可以被管理员修改。新身份由旧记录编号决定。
      const id = await upgradedPresetId(row.id, version)
      const assignment = { source: 'scheme', oldId: row.id, newId: id, skillIds: payload.customSkills.map(skill => skill.id) }
      for (const item of v8.unassigned) unassigned.push({ oldId: row.id, item })
      for (const message of [...v8.notices, ...converted.notices]) notices.push(row.id + ' ' + message)
      for (const item of result.quarantined) {
        const record = archivedScheme(prefix + row.id, row, {}, item.reason)
        archive.push(record)
        assignment.recoveryId = record.id
      }
      assignments.push(assignment)
      rows.push({ ...row, id, payload })
    } catch (error) {
      if (!(error instanceof CalculatorInputError)) throw error
      const reason = recoveryReason(error.message) || '无法无损升级'
      const record = archivedScheme(prefix + row.id, row, {}, reason)
      archive.push(record)
      rejected.push({ oldId: row.id, name: row.name, reason, recoveryId: record.id })
      unassigned.push({ oldId: row.id, reason, dependencies: row.dependencies })
    }
  }
  const preview = { imported: rows.length, recoveryCount: archive.length, rejected, unassigned, assignments, notices,
    conflict: conflict || (!rows.length && originals.length ? '没有可升级的有效方案，请取回原件核对' : '') }
  const source = Object.fromEntries(Object.entries(tables).filter(([name]) => name.startsWith(table)))
  const revision = preview.conflict || !originals.length ? '' :
    crypto.createHash('sha256').update(JSON.stringify([source, preview, rows])).digest('hex')
  return { source, rows, archive, preview, revision }
}

export async function readOriginalSharedSchemes(requestedVersion) {
  const backup = await readUpgradeBackup(pool)
  if (backup) {
    const older = await readOriginalTables(pool, { skipSource: upgradeSource(backup.sourceVersion) })
    return { ...backup, tables: { ...older, ...backup.tables }, archived: true, revision: '',
      reason: '升级来源为确认时的固定备份，其余版本只提供原库记录，均仅供追溯。' }
  }
  const tables = await readOriginalTables(pool)
  const sourceVersion = requestedVersion ?? (tables[V8_TABLE]?.length ? 8 : 7)
  upgradeSource(sourceVersion)
  let plan
  try {
    plan = await planUpgrade(pool, tables, sourceVersion, false)
  } catch {
    // 原表已经完整读出。预检不可用时仍可下载原件，确认入口必须关闭。
    const conflict = '升级预检失败，可下载原件或切换来源。请检查方案库和招式库后重新预览。'
    const preview = { imported: 0, recoveryCount: 0, rejected: [], unassigned: [], assignments: [], notices: [], conflict }
    return { type: 'zzz-hp-scheme-recovery', tables, sourceVersion, revision: '', preview, archived: false, reason: conflict }
  }
  const { preview, revision } = plan
  return { type: 'zzz-hp-scheme-recovery', tables, sourceVersion, revision, preview, archived: false,
    reason: '请选择一个来源升级到空库。旧版恢复资料和无法转换的记录只留档，不会发布。' }
}

export async function upgradeSharedSchemes(revision, sourceVersion) {
  const lockSource = upgradeSource(sourceVersion)
  if (!revision) throw invalid('请先预览共用库')
  await ensureTable()
  await ensureRecoveryTable()
  await pool.query(`CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
    id TINYINT NOT NULL PRIMARY KEY, snapshot LONGTEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  return runSharedSchemeWrite(async conn => {
    if (await readUpgradeBackup(conn, true)) throw invalid('本次升级已确认，请取回固定备份')
    const tables = await readOriginalTables(conn, { lockSource })
    const plan = await planUpgrade(conn, tables, sourceVersion, true)
    if (plan.preview.conflict) throw invalid(plan.preview.conflict)
    if (plan.revision !== revision) throw invalid('原共用库或转换结果已变化，请重新预览')
    const backup = { type: 'zzz-hp-scheme-recovery', sourceVersion, tables: plan.source, preview: plan.preview, sourceRevision: revision }
    const snapshot = JSON.stringify(backup)
    await conn.query(`INSERT INTO ${BACKUP_TABLE} (id, snapshot) VALUES (1, ?)`, [snapshot])
    if (JSON.stringify(await readUpgradeBackup(conn)) !== snapshot) throw invalid('升级原件备份核对失败')
    for (const row of plan.rows) {
      await conn.query(
        `INSERT INTO ${TABLE} (id, name, folder, description, payload, dependencies, sort_order, enabled, format_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.id, row.name, row.folder, row.description, JSON.stringify(row.payload), '{}', row.sort_order, row.enabled, SCHEME_PACK_VERSION],
      )
    }
    for (const record of plan.archive) await writeRecoveryRow(conn, record)
    const [saved] = await conn.query(`SELECT * FROM ${TABLE}`)
    const [archived] = await conn.query(`SELECT id FROM ${RECOVERY_TABLE}`)
    const inspected = await inspectStoredSchemes(conn, saved)
    if (saved.length !== plan.rows.length || archived.length !== plan.archive.length ||
        plan.archive.some(record => !archived.some(row => row.id === record.id)) ||
        plan.rows.some(expected => !inspected.some(({ row, payload, reason }) =>
          !reason && row.id === expected.id && row.name === expected.name && row.folder === expected.folder &&
          row.description === expected.description && row.enabled === expected.enabled && row.sort_order === expected.sort_order &&
          isDeepStrictEqual(payload, JSON.parse(JSON.stringify(expected.payload)))))) throw invalid('新版共用方案或恢复表读回核对失败')
    return plan.preview
  })
}

// 对应 planUpgrade 的两类来源编号，旧表标准编号和非标准旧编号的 32 位摘要。
const upgradedSchemeIdPattern = new RegExp('^schv' + SCHEME_PACK_VERSION + '-(?:schv[78]-|[0-9a-f]{32}$)')

// 升级记录的编号与原版关联，不一定能从目录和名称推导。合并前先锁定同名候选，
// 只有唯一对应时才更新这行，让原开关和本机共用副本的引用继续有效。
async function matchSharedMergeTargets(conn, rows) {
  const names = [...new Set(rows.map(row => row.name))].sort()
  const [stored] = await conn.query(
    `SELECT id, folder, name FROM ${TABLE} WHERE name IN (?) ORDER BY id FOR UPDATE`, [names],
  )
  const incoming = Map.groupBy(rows, sharedSchemePath)
  for (const [path, matches] of Map.groupBy(stored, sharedSchemePath)) {
    const candidates = incoming.get(path)
    if (!candidates) continue
    const first = candidates[0]
    // 普通导入允许同一包内的同名项，仍沿用目录、名称和顺序后缀。
    if (!matches.some(row => upgradedSchemeIdPattern.test(row.id))) continue
    if (matches.length !== 1 || candidates.length !== 1) {
      throw invalid(first.folder + '/' + first.name + ' 存在同名方案，无法确定升级记录，请核对后再合并')
    }
    first.id = matches[0].id
  }
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw invalid('同名合并目标冲突，请核对方案目录和名称')
}

export async function importSharedSchemes(pack, options = {}) {
  const mode = options.mode === 'replace' ? 'replace' : 'merge'
  const checked = checkSharedSchemePack(pack)
  await ensureTable()
  await ensureRecoveryTable()

  return runSharedSchemeWrite(async conn => {
    const presets = await readPreparedSchemePresets(conn, checked.map(item => item.prepared), { lock: true })
    const { rows, skipped, quarantined } = projectSharedSchemeRows(checked, presets)
    if (mode === 'merge') await matchSharedMergeTargets(conn, rows)
    await protectStoredSchemes(conn, mode === 'merge' ? { mergeTargets: rows } : {})
    if (mode === 'replace') await conn.query(`DELETE FROM ${TABLE}`)
    for (const row of rows) {
      await conn.query(
        `INSERT INTO ${TABLE}
           (id, name, folder, description, payload, dependencies, sort_order, enabled, format_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ${SCHEME_PACK_VERSION})
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           folder = VALUES(folder),
           description = VALUES(description),
           payload = VALUES(payload),
           dependencies = VALUES(dependencies),
           sort_order = VALUES(sort_order)`,
        [
          row.id,
          row.name,
          row.folder,
          row.description,
          JSON.stringify(row.payload),
          JSON.stringify(row.dependencies),
          row.sortOrder,
        ],
      )
    }
    for (const item of quarantined) await writeRecoveryRow(conn, item)
    return {
      mode, imported: rows.length, skipped, ids: rows.map((row) => row.id),
      quarantined: quarantined.length,
      replaced: mode === 'replace',
    }
  })
}

async function readSharedRows(enabledOnly) {
  await ensureTable()
  const [rows] = await pool.query(
    `SELECT id, format_version, name, folder, description, payload, dependencies, sort_order, enabled, updated_at
     FROM ${TABLE}
     WHERE format_version = ${SCHEME_PACK_VERSION} ${enabledOnly ? 'AND enabled = 1' : ''}
     ORDER BY sort_order ASC, updated_at DESC, id ASC`,
  )
  return rows
}

export async function listSharedSchemes(options = {}) {
  const rows = await readSharedRows(options.enabledOnly !== false)
  const inspected = await inspectStoredSchemes(pool, rows)
  return inspected.flatMap(({ row, payload, dependencies }) => {
    if (!payload) return []
    const item = mapRow(row)
    if (options.includePayload !== false) {
      item.payload = payload
      item.dependencies = dependencies
    }
    return [item]
  })
}

function mapRecoverySummary(row) {
  return { id: row.id, sourceKey: row.source_key, name: row.name, reason: row.reason, firstSeenAt: row.first_seen_at }
}

function publishedRecoverySummary(row, reason) {
  if (!reason) return null
  return { id: 'existing:' + row.id, sourceKey: row.id, name: row.name, reason, firstSeenAt: row.updated_at }
}

export async function listAdminSharedSchemes() {
  const rows = await readSharedRows(false)
  const inspected = await inspectStoredSchemes(pool, rows)
  await ensureRecoveryTable()
  const [archived] = await pool.query(
    `SELECT id, source_key, name, reason, first_seen_at FROM ${RECOVERY_TABLE}
     ORDER BY first_seen_at DESC, id ASC`,
  )
  const schemes = []
  const quarantined = []
  for (const { row, payload, reason } of inspected) {
    if (payload) schemes.push(mapRow(row))
    if (reason) quarantined.push(publishedRecoverySummary(row, reason))
  }
  return { schemes, quarantined: [...quarantined, ...archived.map(mapRecoverySummary)] }
}

export async function readSharedSchemeRecovery(id) {
  const key = readString(id)
  let entry
  if (key.startsWith('existing:')) {
    await ensureTable()
    const [[row]] = await pool.query(
      `SELECT id, name, format_version, updated_at,
              CAST(payload AS CHAR CHARACTER SET utf8mb4) AS payload_json,
              CAST(dependencies AS CHAR CHARACTER SET utf8mb4) AS dependencies_json
       FROM ${TABLE} WHERE id = ? LIMIT 1`, [key.slice('existing:'.length)],
    )
    if (!row) return null
    const [{ reason }] = await inspectStoredSchemes(pool, [row])
    const summary = publishedRecoverySummary(row, reason)
    if (!summary) return null
    entry = { ...summary, ...recoveryOriginal(row.payload_json, row.dependencies_json) }
  } else {
    if (!/^[a-f0-9]{64}$/.test(key)) return null
    await ensureRecoveryTable()
    const [[row]] = await pool.query(
      `SELECT id, source_key, name, reason, first_seen_at,
              CAST(raw_record AS CHAR CHARACTER SET utf8mb4) AS raw_record_json,
              CAST(dependencies AS CHAR CHARACTER SET utf8mb4) AS dependencies_json
       FROM ${RECOVERY_TABLE} WHERE id = ? LIMIT 1`, [key],
    )
    if (!row) return null
    entry = { ...mapRecoverySummary(row), ...recoveryOriginal(row.raw_record_json, row.dependencies_json) }
  }
  return { type: 'zzz-hp-scheme-recovery', version: 1, exportedAt: Date.now(), entries: [entry] }
}

async function assertWritableSharedScheme(key) {
  const [[existing]] = await pool.query(`SELECT id, name, format_version, payload, dependencies FROM ${TABLE} WHERE id = ? LIMIT 1`, [key])
  if (!existing) return false
  const [inspected] = await inspectStoredSchemes(pool, [existing])
  if (!inspected.payload) throw invalid('损坏方案只读，请导出追溯文件')
  return true
}

export async function updateSharedScheme(id, patch = {}) {
  await ensureTable()
  const key = readString(id)
  if (!key) return null
  const fields = []
  const params = []
  if (typeof patch.enabled === 'boolean') {
    fields.push('enabled = ?')
    params.push(patch.enabled ? 1 : 0)
  }
  if (patch.name != null) {
    const name = readString(patch.name, MAX_NAME_LENGTH)
    if (!name) throw invalid('方案名不能为空')
    fields.push('name = ?')
    params.push(name)
  }
  if (patch.description != null) {
    fields.push('description = ?')
    params.push(readString(patch.description, MAX_DESCRIPTION_LENGTH))
  }
  if (patch.sortOrder != null && Number.isFinite(Number(patch.sortOrder))) {
    fields.push('sort_order = ?')
    params.push(Number(patch.sortOrder))
  }
  if (!fields.length) return null
  if (!(await assertWritableSharedScheme(key))) return null
  params.push(key)
  const [result] = await pool.query(`UPDATE ${TABLE} SET ${fields.join(', ')} WHERE id = ?`, params)
  if (!result?.affectedRows) return null
  const [rows] = await pool.query(
    `SELECT id, format_version, name, folder, description, sort_order, enabled, updated_at
     FROM ${TABLE} WHERE id = ? LIMIT 1`,
    [key],
  )
  return rows[0] ? mapRow(rows[0]) : null
}

export async function deleteSharedScheme(id) {
  await ensureTable()
  const key = readString(id)
  if (!key) return false
  await ensureRecoveryTable()
  return runSharedSchemeWrite(async conn => {
    if (!await protectStoredSchemes(conn, { deleteId:key })) return false
    const [result] = await conn.query('DELETE FROM ' + TABLE + ' WHERE id = ?', [key])
    return Boolean(result?.affectedRows)
  })
}

export { TABLE as SHARED_SCHEME_TABLE, MAX_PACK_BYTES, MAX_SCHEMES }
