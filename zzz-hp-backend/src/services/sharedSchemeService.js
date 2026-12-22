import { readSchemePresets } from './schemePresets.js'
import { presetDefinitionIssue, privateSkillOwnerIssue, inspectSchemePack, inspectSchemeDefinitions, collectRecoveryDependencies, schemeEntryForVersion, schemeStructureIssue } from '../shared/schemeValidation.js'
import { normalizeFlowVariantArchive, normalizeLegacyFlowSlots, referencedSchemeDependencies } from '../shared/skillFlowArchive.js'
import { normalizePersonalSkill } from '../shared/personalSkill.js'
import { prepareCurrentSkillTargetDocument } from '../utils/calculatorSkillConditionValidation.js'
import crypto from 'node:crypto'
import pool from '../config/db.js'
import { migrateAttributeAnomalyNamingDeep } from '../utils/attributeAnomalyMigration.js'

/**
 * 共用方案（服务端预设方案）。
 *
 * - 管理端导入现有方案库导出包（`zzz-hp-schemes`），每个方案一行；
 * - 用户侧只读，复制到本机 IndexedDB 后才是「自己的方案」；
 * - 公开依赖仅含可用流程和额外增益用到的自建招式。旧组定义仅供管理追溯。
 */

const TABLE = 'calculator_shared_scheme'
const RECOVERY_TABLE = 'calculator_shared_scheme_recovery'
const MAX_PACK_BYTES = 8 * 1024 * 1024
const MAX_SCHEMES = 200
const MAX_SCHEME_BYTES = 1024 * 1024
const MAX_NAME_LENGTH = 120
const MAX_FOLDER_LENGTH = 255
const MAX_DESCRIPTION_LENGTH = 500

let ensured = false
let recoveryTableReady = false

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function invalid(message) {
  return Object.assign(new Error(message), { code: 'INVALID_SHARED_SCHEME' })
}

function readString(value, maxLength = 0) {
  const text = typeof value === 'string' ? value.trim() : ''
  return maxLength > 0 ? text.slice(0, maxLength) : text
}

function parseJson(value, fallback) {
  if (value == null) return fallback
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch {
    return fallback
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
  let rows
  try {
    // 早期发布表只有依赖列。使用改名事务的连接，不能在这里按需建表。
    rows = (await conn.query(`SELECT * FROM \`${TABLE}\` FOR UPDATE`))[0]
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
  return `schv1-${hash}`
}

function publicDependencies(pack, entry, presets) {
  const referenced = referencedSchemeDependencies(pack, entry, presets)
  const dependencies = migrateAttributeAnomalyNamingDeep(
    prepareCurrentSkillTargetDocument(referenced, '共用方案依赖'),
  )
  const checked = inspectSchemeDefinitions(dependencies)
  if (checked.issue || checked.skillConflict) throw invalid(checked.issue || checked.skillConflict)
  const ownerIssue = privateSkillOwnerIssue(checked.customSkills, checked.skillGroups)
  if (ownerIssue) throw invalid(ownerIssue)
  for (const skill of checked.customSkills) normalizePersonalSkill(skill, null, true)
  return { customSkills: checked.customSkills, skillGroups: checked.skillGroups }
}

// 分套存档会复制整份准备列表。判断一条坏依赖是否阻断本套只看本套出手，
// 不解析已隔离原文，也不要求另一套先通过结构校验。合法的备用准备项仍保留。
function omitBrokenSharedPreparations(pack, variant, presets) {
  return variant.slots.map(slot => {
    const active = new Set(slot.flow.map(row => row.preparedId))
    const prepared = slot.prepared.filter(item => {
      if (active.has(item.id)) return true
      try {
        publicDependencies(pack, { slots: [{ prepared: [item], flow: [] }] }, presets)
        return true
      } catch {
        return false
      }
    })
    return { ...slot, prepared }
  })
}

// 发布和存量读取共用同一投影。损坏流程只参与管理员追溯，不参与公开依赖校验。
function inspectSharedPayload(entry, pack, identity, presets) {
  const candidate = isPlainObject(entry) ? { id: identity.id, name: identity.name, ...entry } : entry
  const issue = schemeStructureIssue(candidate)
  if (issue) return { reason: issue }
  const { slots, flowVariants, rawJson, customSkills, skillGroups, ...config } = candidate
  const single = flowVariants === undefined
  const archive = single ? normalizeLegacyFlowSlots(slots) : normalizeFlowVariantArchive(flowVariants)
  const variants = []
  let reason = ''
  for (const variant of archive.variants) {
    if (variant.kind !== 'editable') {
      reason ||= variant.reason || '流程已隔离'
      continue
    }
    try {
      publicDependencies(pack, variant, presets)
      variants.push(variant)
    } catch (error) {
      reason ||= variant.name + ' ' + (error.message || '流程依赖无效')
      const projected = omitBrokenSharedPreparations(pack, variant, presets)
      if (projected.every((slot, i) => slot.prepared.length === variant.slots[i].prepared.length)) continue
      try {
        publicDependencies(pack, { slots: projected }, presets)
        variants.push({ ...variant, slots: projected })
      } catch {
        // 本套仍依赖损坏的定义，原文只留在追溯记录。
      }
    }
  }
  if (!variants.length) return { reason: readString(reason, 500) || '没有可公开的流程' }
  try {
    const payload = migrateAttributeAnomalyNamingDeep(prepareCurrentSkillTargetDocument(config, '共用方案'))
    if (single) {
      if (slots !== undefined) payload.slots = variants[0].slots
    } else {
      const activeId = variants.find(v => v.id === archive.activeId)?.id ?? variants[0].id
      payload.flowVariants = { activeId, variants }
    }
    const dependencies = publicDependencies(pack, payload, presets)
    return { payload, dependencies, reason: reason ? readString('部分流程已隔离：' + reason, 500) : '' }
  } catch (error) {
    return { reason: readString(error.message, 500) || '方案或依赖校验失败' }
  }
}

async function inspectStoredSchemes(db, rows) {
  const originals = rows.map(row => {
    const payload = row.payload_json ?? row.payload
    const dependencies = row.dependencies_json ?? row.dependencies
    return { row, raw: parseJson(payload, payload), originalDependencies: parseJson(dependencies, dependencies) }
  })
  const presets = await readSchemePresets(db, originals.map(s => s.originalDependencies), originals.map(s => s.raw))
  return originals.map(original => ({ ...original, ...inspectStoredScheme(original, presets) }))
}

function inspectStoredScheme({ row, raw, originalDependencies }, presets) {
  const definitions = inspectSchemeDefinitions(originalDependencies)
  const reason = definitions.issue || presetDefinitionIssue(definitions, presets)
  if (reason) return { reason }
  return inspectSharedPayload(raw, definitions, row, presets)
}

function archivedScheme(sourceKey, raw, dependencies, reason) {
  const name = readString(raw?.name, MAX_NAME_LENGTH) || readString(sourceKey.split('/').pop(), MAX_NAME_LENGTH) || '未命名'
  const id = crypto.createHash('sha256').update(JSON.stringify([sourceKey, raw, dependencies])).digest('hex')
  return { id, sourceKey, name, reason, raw, dependencies }
}

/** 只处理可解析的方案包；逐条校验，不把损坏条目交给发布路径。 */
function checkSharedSchemePack(rawPack) {
  const definitions = inspectSchemePack(rawPack)
  if (definitions.issue) throw invalid(definitions.issue)
  if (rawPack.type !== 'zzz-hp-schemes' || !isPlainObject(rawPack.schemes)) {
    throw invalid('文件类型错误：不是 zzz-hp-schemes 方案库导出')
  }
  const entries = Object.entries(rawPack.schemes)
  if (!entries.length) throw invalid('方案包里没有方案')
  if (entries.length > MAX_SCHEMES) throw invalid(`方案数量过多（上限 ${MAX_SCHEMES}）`)
  if (Buffer.byteLength(JSON.stringify(rawPack), 'utf8') > MAX_PACK_BYTES) {
    throw invalid('方案包过大（上限 8MB）')
  }

  return { rawPack, definitions, entries }
}

export function buildSharedSchemeRows(rawPack) {
  return projectSharedSchemeRows(checkSharedSchemePack(rawPack))
}

function projectSharedSchemeRows({ rawPack, definitions, entries }, presets) {
  const usedIds = new Set()
  const rows = []
  const quarantined = []
  entries.forEach(([key, original], index) => {
    const preserve = (reason) => quarantined.push(
      archivedScheme(key, original, collectRecoveryDependencies(rawPack, original), reason),
    )
    const name = readString(original?.name || key.split('/').pop(), MAX_NAME_LENGTH)
    if (!name) { preserve('方案名为空'); return }
    if (Buffer.byteLength(JSON.stringify(original), 'utf8') > MAX_SCHEME_BYTES) {
      preserve('单条方案超出发布大小上限')
      return
    }
    const candidate = schemeEntryForVersion(original, rawPack.version)
    const { payload: entry, dependencies, reason } = inspectSharedPayload(candidate, definitions, { id: key, name }, presets)
    if (reason) preserve(reason)
    if (!entry) return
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
      reason VARCHAR(500) NOT NULL,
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
      name VARCHAR(120) NOT NULL,
      folder VARCHAR(255) NOT NULL DEFAULT '',
      description VARCHAR(500) NOT NULL DEFAULT '',
      payload JSON NOT NULL,
      dependencies JSON NULL,
      sort_order INT NOT NULL DEFAULT 0,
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
    [item.id, item.sourceKey, item.name, item.reason, JSON.stringify(item.raw), JSON.stringify(item.dependencies)],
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

async function protectStoredSchemes(conn, ids, deleting = false) {
  const where = ids ? ' WHERE id IN (' + ids.map(() => '?').join(', ') + ')' : ''
  const [existing] = await conn.query(`
    SELECT id, name, CAST(payload AS CHAR CHARACTER SET utf8mb4) AS payload_json,
           CAST(dependencies AS CHAR CHARACTER SET utf8mb4) AS dependencies_json
    FROM ${TABLE}${where} FOR UPDATE
  `, ids ?? [])
  for (const { row, raw, originalDependencies, reason, payload } of await inspectStoredSchemes(conn, existing)) {
    if (deleting && !payload) throw invalid('损坏方案只读，请导出追溯文件')
    if (!reason) continue
    const entry = archivedScheme(row.id, raw, originalDependencies, reason)
    await writeRecoveryRow(conn, { ...entry, name: row.name || entry.name })
  }
  return existing.length
}

export async function importSharedSchemes(pack, options = {}) {
  const mode = options.mode === 'replace' ? 'replace' : 'merge'
  const checked = checkSharedSchemePack(pack)
  await ensureTable()
  await ensureRecoveryTable()

  return runSharedSchemeWrite(async conn => {
    const presets = await readSchemePresets(conn, [pack], pack.schemes)
    const conflict = presetDefinitionIssue(checked.definitions, presets)
    if (conflict) throw invalid(conflict)
    const { rows, skipped, quarantined } = projectSharedSchemeRows(checked, presets)
    if (rows.length) {
      // 合并只锁定本次会覆盖的旧行，替换则检查整库；旧坏行须先留档。
      const ids = rows.map((row) => row.id).sort()
      await protectStoredSchemes(conn, mode === 'merge' ? ids : null)
      if (mode === 'replace') await conn.query(`DELETE FROM ${TABLE}`)
    }
    for (const row of rows) {
      await conn.query(
        `INSERT INTO ${TABLE}
           (id, name, folder, description, payload, dependencies, sort_order, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)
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
      replaced: mode === 'replace' && rows.length > 0,
    }
  })
}

async function readSharedRows(enabledOnly) {
  await ensureTable()
  const [rows] = await pool.query(
    `SELECT id, name, folder, description, payload, dependencies, sort_order, enabled, updated_at
     FROM ${TABLE}
     ${enabledOnly ? 'WHERE enabled = 1' : ''}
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
      `SELECT id, name, payload, updated_at,
              CAST(payload AS CHAR CHARACTER SET utf8mb4) AS payload_json,
              CAST(dependencies AS CHAR CHARACTER SET utf8mb4) AS dependencies_json
       FROM ${TABLE} WHERE id = ? LIMIT 1`, [key.slice('existing:'.length)],
    )
    if (!row) return null
    const [{ reason, raw }] = await inspectStoredSchemes(pool, [row])
    const summary = publishedRecoverySummary(row, reason)
    if (!summary) return null
    entry = { ...summary, raw, dependencies: parseJson(row.dependencies_json, null) }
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
    entry = { ...mapRecoverySummary(row), raw: parseJson(row.raw_record_json, row.raw_record_json), dependencies: parseJson(row.dependencies_json, null) }
  }
  return { type: 'zzz-hp-scheme-recovery', version: 1, exportedAt: Date.now(), entries: [entry] }
}

async function assertWritableSharedScheme(key) {
  const [[existing]] = await pool.query(`SELECT id, name, payload, dependencies FROM ${TABLE} WHERE id = ? LIMIT 1`, [key])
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
    `SELECT id, name, folder, description, sort_order, enabled, updated_at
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
    if (!await protectStoredSchemes(conn, [key], true)) return false
    const [result] = await conn.query('DELETE FROM ' + TABLE + ' WHERE id = ?', [key])
    return Boolean(result?.affectedRows)
  })
}

export { TABLE as SHARED_SCHEME_TABLE, MAX_PACK_BYTES, MAX_SCHEMES }
