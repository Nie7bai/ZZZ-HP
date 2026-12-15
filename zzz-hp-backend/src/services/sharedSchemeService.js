import { requireSkillDamageType } from '../shared/skillDefinition.js'
import { prepareCurrentSkillTargetDocument } from '../utils/calculatorSkillConditionValidation.js'
import crypto from 'node:crypto'
import pool from '../config/db.js'
import { migrateAttributeAnomalyNamingDeep } from '../utils/attributeAnomalyMigration.js'

/**
 * 共用方案（服务端预设方案）。
 *
 * - 管理端导入现有方案库导出包（`zzz-hp-schemes`），每个方案一行；
 * - 用户侧只读，复制到本机 localStorage 后才是「自己的方案」；
 * - 每条方案只带它真正引用的自建招式 / 技能组，避免把别人的整库带出去。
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

function collectSchemeRefs(entry) {
  const skillIds = new Set()
  const groupIds = new Set()
  const slots = entry?.flowVariants === undefined
    ? (Array.isArray(entry?.slots) ? entry.slots : [])
    : (Array.isArray(entry.flowVariants?.variants) ? entry.flowVariants.variants : [])
      .filter((variant) => variant?.kind === 'editable' && Array.isArray(variant.slots))
      .flatMap((variant) => variant.slots)
  for (const slot of slots) {
    for (const prepared of Array.isArray(slot?.prepared) ? slot.prepared : []) {
      if (prepared?.skillSource === 'custom') {
        const skillId = readString(prepared.skillId)
        if (skillId) skillIds.add(skillId)
      }
      const groupId = readString(prepared?.skillGroupId)
      if (groupId) groupIds.add(groupId)
      for (const member of Array.isArray(prepared?.memberAgents) ? prepared.memberAgents : []) {
        const skillId = readString(member?.skillId)
        if (skillId) skillIds.add(skillId)
      }
    }
    for (const flow of Array.isArray(slot?.flow) ? slot.flow : []) {
      for (const override of Array.isArray(flow?.memberOverrides) ? flow.memberOverrides : []) {
        const skillId = readString(override?.skillId)
        if (skillId) skillIds.add(skillId)
      }
    }
  }
  const extraGains = entry?.panelState?.extraGains
  for (const gain of Array.isArray(extraGains) ? extraGains : []) {
    for (const effect of Array.isArray(gain?.effects) ? gain.effects : []) {
      for (const target of Array.isArray(effect?.skillTargets) ? effect.skillTargets : []) {
        if (target?.kind !== 'skill') continue
        const skillId = readString(target.skillId)
        if (skillId) skillIds.add(skillId)
      }
    }
  }
  return { skillIds, groupIds }
}

function buildDependencies(pack, entry) {
  const { skillIds, groupIds } = collectSchemeRefs(entry)
  const customSkills = Array.isArray(pack.customSkills) ? pack.customSkills : []
  const skillGroups = Array.isArray(pack.skillGroups) ? pack.skillGroups : []
  const groups = skillGroups.filter((group) => {
    const id = readString(group?.id)
    return id && groupIds.has(id)
  })
  for (const group of groups) {
    for (const member of Array.isArray(group?.members) ? group.members : []) {
      const skillId = readString(member?.skillId)
      if (skillId) skillIds.add(skillId)
    }
  }
  return {
    customSkills: customSkills.filter((skill) => {
      const id = readString(skill?.id)
      return id && skillIds.has(id)
    }),
    skillGroups: groups,
  }
}

function recordList(value, allowEmptySlots = false) {
  return value == null || (Array.isArray(value) && value.every(
    (item) => (allowEmptySlots && item == null) || isPlainObject(item),
  ))
}

function getSchemeIssue(entry) {
  if (!isPlainObject(entry)) return '方案记录不是对象'
  if (entry.name != null && typeof entry.name !== 'string') return '方案名称格式无效'
  if (entry.folder != null && typeof entry.folder !== 'string') return '方案目录格式无效'
  if (!recordList(entry.teamSlots, true)) return '队伍槽位格式无效'
  if (entry.panelState != null && !isPlainObject(entry.panelState)) return '面板配置格式无效'
  if (entry.flowVariants === undefined && (!recordList(entry.slots) || entry.slots?.some((slot) =>
    !recordList(slot.prepared) || !recordList(slot.flow) ||
    slot.prepared?.some((row) => !recordList(row.memberAgents)) ||
    slot.flow?.some((row) => !recordList(row.memberOverrides)),
  ))) return '招式流程格式无效'
  if (!Array.isArray(entry.teamSlots) && !Array.isArray(entry.slots)) return '缺少队伍及招式流程'
  return ''
}

function collectRecoveryDependencies(pack, raw) {
  const skillIds = new Set()
  const groupIds = new Set()
  const pending = [raw]
  while (pending.length) {
    const value = pending.pop()
    if (Array.isArray(value)) {
      for (const child of value) pending.push(child)
    } else if (isPlainObject(value)) {
      const skillId = readString(value.skillId)
      const groupId = readString(value.skillGroupId)
      if (skillId) skillIds.add(skillId)
      if (groupId) groupIds.add(groupId)
      for (const child of Object.values(value)) {
        if (child && typeof child === 'object') pending.push(child)
      }
    }
  }
  const skillGroups = (Array.isArray(pack.skillGroups) ? pack.skillGroups : [])
    .filter((group) => groupIds.has(readString(group?.id)))
  for (const group of skillGroups) {
    for (const member of Array.isArray(group.members) ? group.members : []) {
      const skillId = readString(member?.skillId)
      if (skillId) skillIds.add(skillId)
    }
  }
  const customSkills = (Array.isArray(pack.customSkills) ? pack.customSkills : [])
    .filter((skill) => skillIds.has(readString(skill?.id)))
  return { customSkills, skillGroups, referencedSkillIds: [...skillIds], referencedGroupIds: [...groupIds] }
}

function archivedScheme(sourceKey, raw, dependencies, reason) {
  const name = readString(raw?.name, MAX_NAME_LENGTH) || readString(sourceKey.split('/').pop(), MAX_NAME_LENGTH) || '未命名'
  const id = crypto.createHash('sha256').update(JSON.stringify([sourceKey, raw, dependencies])).digest('hex')
  return { id, sourceKey, name, reason, raw, dependencies }
}

/** 只处理可解析的方案包；逐条校验，不把损坏条目交给发布路径。 */
export function buildSharedSchemeRows(rawPack) {
  if (!isPlainObject(rawPack)) throw invalid('文件不是 JSON 对象')
  if (rawPack.type !== 'zzz-hp-schemes' || !isPlainObject(rawPack.schemes)) {
    throw invalid('文件类型错误：不是 zzz-hp-schemes 方案库导出')
  }
  const entries = Object.entries(rawPack.schemes)
  if (!entries.length) throw invalid('方案包里没有方案')
  if (entries.length > MAX_SCHEMES) throw invalid(`方案数量过多（上限 ${MAX_SCHEMES}）`)
  if (Buffer.byteLength(JSON.stringify(rawPack), 'utf8') > MAX_PACK_BYTES) {
    throw invalid('方案包过大（上限 8MB）')
  }

  const usedIds = new Set()
  const rows = []
  const quarantined = []
  entries.forEach(([key, original], index) => {
    const rawDependencies = buildDependencies(rawPack, original)
    const preserve = (reason) => quarantined.push(
      archivedScheme(key, original, collectRecoveryDependencies(rawPack, original), reason),
    )
    const issue = getSchemeIssue(original)
    if (issue) { preserve(issue); return }
    const name = readString(original.name || key.split('/').pop(), MAX_NAME_LENGTH)
    if (!name) { preserve('方案名为空'); return }
    if (Buffer.byteLength(JSON.stringify(original), 'utf8') > MAX_SCHEME_BYTES) {
      preserve('单条方案超出发布大小上限')
      return
    }
    let entry, dependencies
    try {
      const { flowVariants, ...config } = original
      entry = migrateAttributeAnomalyNamingDeep(prepareCurrentSkillTargetDocument(config, '共用方案'))
      // 多流程的读取端逐套校验并隔离，服务端不重写任何损坏套的现场。
      if (flowVariants !== undefined) entry.flowVariants = flowVariants
      dependencies = migrateAttributeAnomalyNamingDeep(
        prepareCurrentSkillTargetDocument(rawDependencies, '共用方案依赖'),
      )
    } catch (error) {
      preserve(readString(error.message, 500) || '方案或依赖校验失败')
      return
    }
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
  return { rows, skipped: quarantined.length, quarantined }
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

function mapRow(row, includePayload) {
  const item = {
    id: row.id,
    name: row.name,
    folder: row.folder || '',
    description: row.description || '',
    sortOrder: Number(row.sort_order) || 0,
    enabled: Boolean(row.enabled),
    updatedAt: row.updated_at,
  }
  if (includePayload) {
    item.payload = parseJson(row.payload, null)
    item.dependencies = parseJson(row.dependencies, { customSkills: [], skillGroups: [] })
  }
  return item
}

async function writeRecoveryRow(conn, item) {
  await conn.query(
    `INSERT INTO ${RECOVERY_TABLE} (id, source_key, name, reason, raw_record, dependencies)
     VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = VALUES(id)`,
    [item.id, item.sourceKey, item.name, item.reason, JSON.stringify(item.raw), JSON.stringify(item.dependencies)],
  )
}

export async function importSharedSchemes(pack, options = {}) {
  const mode = options.mode === 'replace' ? 'replace' : 'merge'
  for (const skill of pack?.customSkills ?? []) requireSkillDamageType(skill.damageType, skill.id)
  const { rows, skipped, quarantined } = buildSharedSchemeRows(pack)
  await ensureTable()
  if (quarantined.length || rows.length) await ensureRecoveryTable()

  const conn = await pool.getConnection()
  let started = false
  let discard = false
  try {
    await conn.beginTransaction()
    started = true
    if (rows.length) {
      // 合并只锁定本次会覆盖的旧行，替换则检查整库；旧坏行须先留档。
      const ids = rows.map((row) => row.id).sort()
      const where = mode === 'merge' ? ` WHERE id IN (${ids.map(() => '?').join(', ')})` : ''
      const [existing] = await conn.query(`
        SELECT id, name, CAST(payload AS CHAR CHARACTER SET utf8mb4) AS payload_json,
               CAST(dependencies AS CHAR CHARACTER SET utf8mb4) AS dependencies_json
        FROM ${TABLE}${where} FOR UPDATE
      `, mode === 'merge' ? ids : [])
      for (const row of existing) {
        const raw = parseJson(row.payload_json, row.payload_json)
        const issue = getSchemeIssue(raw)
        if (!issue) continue
        const entry = archivedScheme(row.id, raw, parseJson(row.dependencies_json, null), issue)
        await writeRecoveryRow(conn, { ...entry, name: row.name || entry.name })
      }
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
    await conn.commit()
  } catch (err) {
    if (started) {
      try {
        await conn.rollback()
      } catch (rollbackError) {
        discard = true
        throw new AggregateError([err, rollbackError], '共用方案导入失败，无法确认回滚')
      }
    }
    throw err
  } finally {
    if (discard) conn.destroy()
    else conn.release()
  }

  return {
    mode, imported: rows.length, skipped, ids: rows.map((row) => row.id),
    quarantined: quarantined.length,
    replaced: mode === 'replace' && rows.length > 0,
  }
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
  return rows
    .filter((row) => !getSchemeIssue(parseJson(row.payload, null)))
    .map((row) => mapRow(row, options.includePayload !== false))
}

function mapRecoverySummary(row) {
  return { id: row.id, sourceKey: row.source_key, name: row.name, reason: row.reason, firstSeenAt: row.first_seen_at }
}

function publishedRecoverySummary(row) {
  const reason = getSchemeIssue(parseJson(row.payload, null))
  if (!reason) return null
  return { id: 'existing:' + row.id, sourceKey: row.id, name: row.name, reason, firstSeenAt: row.updated_at }
}

export async function listAdminSharedSchemes() {
  const rows = await readSharedRows(false)
  await ensureRecoveryTable()
  const [archived] = await pool.query(
    `SELECT id, source_key, name, reason, first_seen_at FROM ${RECOVERY_TABLE}
     ORDER BY first_seen_at DESC, id ASC`,
  )
  return {
    schemes: rows.filter((row) => !publishedRecoverySummary(row)).map((row) => mapRow(row, false)),
    quarantined: [...rows.map(publishedRecoverySummary).filter(Boolean), ...archived.map(mapRecoverySummary)],
  }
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
    const summary = publishedRecoverySummary(row)
    if (!summary) return null
    entry = { ...summary, raw: parseJson(row.payload_json, row.payload_json), dependencies: parseJson(row.dependencies_json, null) }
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
  const [[existing]] = await pool.query(`SELECT payload FROM ${TABLE} WHERE id = ? LIMIT 1`, [key])
  if (!existing) return false
  if (getSchemeIssue(parseJson(existing.payload, null))) throw invalid('损坏方案只读，请导出追溯文件')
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
  return rows[0] ? mapRow(rows[0], false) : null
}

export async function deleteSharedScheme(id) {
  await ensureTable()
  const key = readString(id)
  if (!key || !(await assertWritableSharedScheme(key))) return false
  const [result] = await pool.query(`DELETE FROM ${TABLE} WHERE id = ?`, [key])
  return Boolean(result?.affectedRows)
}

export { TABLE as SHARED_SCHEME_TABLE, MAX_PACK_BYTES, MAX_SCHEMES }
