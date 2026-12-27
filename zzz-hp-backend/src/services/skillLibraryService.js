import { normalizeSkillParameters, parameterSignature } from '../shared/skillParameters.js'
import { requireSkillDamageType } from '../shared/skillDefinition.js'
import { createHash, randomUUID } from 'node:crypto'
import pool from '../config/db.js'
import { assertCurrentSkillTargetDocument } from '../utils/calculatorSkillConditionValidation.js'
import { assertReviewedSkillMultipliers, canUpdateNanokaSkill } from '../utils/nanokaSkillReview.js'
import {
  SKILL_TALENT_LEVEL_KEYS,
  findIncompatibleSkillMultiplierFields,
  computeSkillGrowthBaseMultPercent,
  inferSkillCreationSourceForImport,
  inheritSkillDefinition,
  isLegacyFixedZeroSkillDefinition,
  isSkillCloneSource,
  normalizeSkillIntrinsicMultipliers,
  normalizeSkillMultiplierDefinition,
  resolveSkillMultiplierDefinition,
  resolveSkillMultiplierSettings,
  SkillMultiplierValidationError,
} from '../shared/skillDefinition.js'

const TABLE = '`calculator_skills`'

/** 与前端 `publicAnomalySkills.ts` 保持一致，用于初始化缺少定义的公共属性异常。 */
const PUBLIC_ANOMALY_SKILLS = [
  { id: 'sk-public-anomaly-wind', element: '风', name: '风属性异常', baseMult: 1250, sortOrder: 10 },
  { id: 'sk-public-anomaly-fire', element: '火', name: '火属性异常', baseMult: 50, sortOrder: 20 },
  { id: 'sk-public-anomaly-electric', element: '电', name: '电属性异常', baseMult: 125, sortOrder: 30 },
  { id: 'sk-public-anomaly-physical', element: '物理', name: '物理属性异常', baseMult: 713, sortOrder: 40 },
  { id: 'sk-public-anomaly-ether', element: '以太', name: '以太属性异常', baseMult: 62.5, sortOrder: 50 },
  { id: 'sk-public-anomaly-ice', element: '冰', name: '冰属性异常', baseMult: 500, sortOrder: 60 },
]

/** 已下线公共异常：启动时从招式库删除 */
const RETIRED_PUBLIC_ANOMALY_IDS = ['sk-public-anomaly-frost']

const CREATION_SOURCES = new Set(['nanoka', 'manual', 'clone'])
/** 存储层的显式「待选择」哨兵；旧记录保持 SQL NULL，与显式待选择可区分。 */
const PENDING_CREATION_SOURCE = 'pending'
const CLONE_RELATION_MODES = new Set(['none', 'follow', 'snapshot'])
const MULTIPLIER_MODES = new Set(['fixed', 'growth', 'event'])
const TALENT_LEVEL_KEYS = new Set(SKILL_TALENT_LEVEL_KEYS)
/** 招式库读取遇到未切换旧行：稳定错误，调用方据此提示一次性迁移而不是当空目录。 */
export class SkillLibraryMigrationRequiredError extends Error {
  constructor(ids) {
    super(
      ids.length
        ? `招式库有 ${ids.length} 条未切换的旧记录（${ids.slice(0, 5).join('、')}${ids.length > 5 ? ' 等' : ''}），需要执行一次性迁移后才能读取`
        : '招式库仍是迁移前旧格式，需要执行一次性迁移后才能读取',
    )
    this.name = 'SkillLibraryMigrationRequiredError'
    this.code = 'SKILL_MIGRATION_REQUIRED'
    this.ids = ids
  }
}

function parseRawIntrinsicMultipliers(value) {
  if (value == null || value === '') return null
  if (typeof value === 'object' && !Array.isArray(value)) return value
  try {
    const parsed = JSON.parse(String(value))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 列出物理行的旧格式标记：
 *
 * - 持久列映射检查：模式未写、修正或极性仍为 SQL NULL 即待迁移（合法 100/0 不误伤）；
 * - 退役字段复用共享 `findIncompatibleSkillMultiplierFields`，只映射 `base_mult_factor`
 *   的非默认值与已解析的决算字段对象，避免再解析一次 `intrinsic_multipliers`。
 *
 * @param {Record<string, any>} row
 * @param {Record<string, any>} doc 已由 `rowToStoredDoc` 解出的存储文档
 * @returns {string[]}
 */
export function findPhysicalLegacySkillFields(row, doc) {
  const fields = []
  if (parseMultiplierMode(row.multiplier_mode) == null) fields.push('multiplier_mode')
  if (row.multiplier_correction_percent == null) fields.push('multiplier_correction_percent')
  if (row.is_polar_disorder == null) fields.push('is_polar_disorder')
  const retirementDocument = {}
  if (row.base_mult_factor != null && Number(row.base_mult_factor) !== 100) {
    retirementDocument.baseMultFactor = row.base_mult_factor
  }
  if (doc.intrinsicMultipliers) retirementDocument.intrinsicMultipliers = doc.intrinsicMultipliers
  for (const field of findIncompatibleSkillMultiplierFields(retirementDocument)) fields.push(field)
  return fields
}

/**
 * 任一行仍为旧格式即整批拒绝，避免产生未保真的有效文档。
 *
 * @param {Array<Record<string, any>>} rows
 * @param {Array<Record<string, any>>} [docs] 与 rows 对应的存储文档，复用同一份解析结果
 * @returns {void}
 */
function assertRowsUseCurrentSkillDefinition(rows, docs) {
  const resolvedDocs = docs ?? rows.map((row) => rowToStoredDoc(row))
  const legacyIds = rows
    .filter((row, index) => findPhysicalLegacySkillFields(row, resolvedDocs[index]).length > 0)
    .map((row) => String(row.id ?? ''))
  if (legacyIds.length > 0) throw new SkillLibraryMigrationRequiredError(legacyIds)
}


let ensured = false
let publicSkillsEnsured = false

export async function ensureSkillLibrarySchema({ seedPublic = true } = {}) {
  await ensureSkillLibraryColumns()
  if (seedPublic && !publicSkillsEnsured) {
    await ensurePublicAnomalySkills()
    publicSkillsEnsured = true
  }
}

async function ensureSkillLibraryColumns() {
  if (ensured) return
  await pool.query(`
    CREATE TABLE IF NOT EXISTS calculator_skills (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      agent_id VARCHAR(64) NOT NULL DEFAULT '',
      name VARCHAR(128) NOT NULL,
      damage_type VARCHAR(32) NOT NULL DEFAULT 'normal',
      skill_types TEXT NULL,
      base_mult DOUBLE NOT NULL DEFAULT 0,
      settlement_mult DOUBLE NOT NULL DEFAULT 0,
      sort_order INT NOT NULL DEFAULT 0,
      element VARCHAR(16) NOT NULL DEFAULT '',
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `)
  const addColumn = async (sql) => {
    try {
      await pool.query(sql)
    } catch {
      // column may already exist
    }
  }
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN element VARCHAR(16) NOT NULL DEFAULT '' AFTER sort_order`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN owner_group_id VARCHAR(64) NULL AFTER element`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN note VARCHAR(255) NOT NULL DEFAULT '' AFTER owner_group_id`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN mult_source VARCHAR(16) NULL AFTER note`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN damage_percentage DOUBLE NULL AFTER mult_source`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN damage_percentage_growth DOUBLE NULL AFTER damage_percentage`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN radiance_talent_key VARCHAR(32) NULL AFTER damage_percentage_growth`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN intrinsic_multipliers TEXT NULL AFTER radiance_talent_key`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN creation_source VARCHAR(16) NULL AFTER intrinsic_multipliers`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN cloned_from_skill_id VARCHAR(64) NULL AFTER creation_source`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN multiplier_mode VARCHAR(16) NULL AFTER cloned_from_skill_id`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN multiplier_talent_level_key VARCHAR(32) NULL AFTER multiplier_mode`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN multiplier_correction_percent DOUBLE NULL AFTER multiplier_talent_level_key`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN is_polar_disorder TINYINT(1) NULL AFTER multiplier_correction_percent`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN clone_relation_mode VARCHAR(16) NOT NULL DEFAULT 'none' AFTER is_polar_disorder`)
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN definition_revision VARCHAR(64) NULL AFTER clone_relation_mode`)
  await addColumn('ALTER TABLE calculator_skills ADD COLUMN skill_parameters JSON NULL')
  await addColumn('ALTER TABLE calculator_skills ADD COLUMN nanoka_protected TINYINT(1) NOT NULL DEFAULT 0')
  await addColumn(`ALTER TABLE calculator_skills ADD COLUMN clone_source_revision VARCHAR(64) NULL AFTER definition_revision`)
  ensured = true
}

async function ensurePublicAnomalySkills() {
  const ids = PUBLIC_ANOMALY_SKILLS.map(skill => skill.id)
  const placeholders = ids.map(() => '?').join(', ')
  const [records] = await pool.query(
    `SELECT id, cloned_from_skill_id FROM ${TABLE}
     WHERE id IN (${placeholders})
        OR (clone_relation_mode IN ('follow', 'snapshot') AND cloned_from_skill_id IN (${placeholders}))`,
    [...ids, ...ids],
  )
  // 已保存定义继续生效。只要还有副本，就保留可追溯的缺源状态。
  const reserved = new Set(records.flatMap(record => [record.id, record.cloned_from_skill_id]))
  for (const skill of PUBLIC_ANOMALY_SKILLS) {
    if (reserved.has(skill.id)) continue
    await pool.query(
      `INSERT INTO calculator_skills
        (id, agent_id, name, damage_type, skill_types,
         base_mult, settlement_mult, sort_order, element, creation_source,
         multiplier_mode, multiplier_correction_percent, is_polar_disorder)
       VALUES (?, '', ?, 'attributeAnomaly', '[]', ?, 0, ?, ?, 'manual', 'fixed', 100, 0)
       ON DUPLICATE KEY UPDATE id = id`,
      [skill.id, skill.name, skill.baseMult, skill.sortOrder, skill.element],
    )
  }
  if (RETIRED_PUBLIC_ANOMALY_IDS.length) {
    await pool.query(`DELETE FROM calculator_skills WHERE id IN (${RETIRED_PUBLIC_ANOMALY_IDS.map(() => '?').join(',')})`, RETIRED_PUBLIC_ANOMALY_IDS)
  }
}

function readNumber(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

/** 读取库内原始固有倍率对象。旧七字段原样保留，未显式覆盖的写入不回写迁移。 */
function readStoredIntrinsicMultipliers(raw) {
  if (raw == null || raw === '') return undefined
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value
}

function parseSkillTypes(raw) {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : []
  } catch {
    return []
  }
}

const RADIANCE_TALENT_KEYS = new Set(SKILL_TALENT_LEVEL_KEYS)

function parseRadianceTalentKey(raw) {
  const value = String(raw ?? '').trim()
  return RADIANCE_TALENT_KEYS.has(value) ? value : null
}

function parseTalentLevelKey(raw) {
  const value = String(raw ?? '').trim()
  return TALENT_LEVEL_KEYS.has(value) ? value : null
}

function parseCreationSource(raw) {
  const value = String(raw ?? '').trim()
  if (!value) return undefined
  if (value === PENDING_CREATION_SOURCE) return null
  return CREATION_SOURCES.has(value) ? value : undefined
}

function parseRelationMode(raw) {
  const value = String(raw ?? '').trim()
  return CLONE_RELATION_MODES.has(value) ? value : 'none'
}

function parseMultiplierMode(raw) {
  const value = String(raw ?? '').trim()
  return MULTIPLIER_MODES.has(value) ? value : null
}

function hasOwn(object, key) {
  return object != null && Object.hasOwn(object, key)
}

/** 数值字段：显式空、null 或非法值返回 null。 */
function readOptionalNumber(value) {
  if (value == null || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

export function rowToStoredDoc(row) {
  const intrinsicMultipliers = readStoredIntrinsicMultipliers(row.intrinsic_multipliers)
  const damagePercentage = readOptionalNumber(row.damage_percentage)
  const damagePercentageGrowth = readOptionalNumber(row.damage_percentage_growth)
  return {
    ...(Number(row.nanoka_protected) === 1 ? { nanokaProtected: true } : {}),
    ...(row.skill_parameters ? { skillParameters: normalizeSkillParameters(row.skill_parameters) } : {}),
    id: String(row.id),
    agentId: String(row.agent_id ?? ''),
    name: String(row.name ?? ''),
    source: 'preset',
    damageType: row.damage_type,
    skillTypes: parseSkillTypes(row.skill_types),
    baseMult: readNumber(row.base_mult, 0),
    settlementMult: readNumber(row.settlement_mult, 0),
    ...(intrinsicMultipliers ? { intrinsicMultipliers } : {}),
    multSource: String(row.mult_source ?? '').trim() === 'nanoka' ? 'nanoka' : null,
    ...(damagePercentage != null ? { damagePercentage } : {}),
    ...(damagePercentageGrowth != null ? { damagePercentageGrowth } : {}),
    ...(parseRadianceTalentKey(row.radiance_talent_key)
      ? { radianceTalentKey: parseRadianceTalentKey(row.radiance_talent_key) }
      : {}),
    element: String(row.element ?? ''),
    ownerGroupId:
      row.owner_group_id == null || row.owner_group_id === ''
        ? null
        : String(row.owner_group_id),
    note: String(row.note ?? '').trim(),
    creationSource: parseCreationSource(row.creation_source),
    pendingCreationSource: String(row.creation_source ?? '').trim() === PENDING_CREATION_SOURCE,
    clonedFromSkillId:
      row.cloned_from_skill_id == null || row.cloned_from_skill_id === ''
        ? null
        : String(row.cloned_from_skill_id),
    multiplierMode: parseMultiplierMode(row.multiplier_mode),
    multiplierTalentLevelKey: parseTalentLevelKey(row.multiplier_talent_level_key),
    multiplierCorrectionPercent: readOptionalNumber(row.multiplier_correction_percent),
    isPolarDisorder:
      row.is_polar_disorder == null
        ? null
        : Number(row.is_polar_disorder) === 1 || row.is_polar_disorder === true,
    cloneRelationMode: parseRelationMode(row.clone_relation_mode),
    explicitDefinitionRevision:
      row.definition_revision == null || String(row.definition_revision).trim() === ''
        ? null
        : String(row.definition_revision),
    cloneSourceRevision:
      row.clone_source_revision == null || row.clone_source_revision === ''
        ? null
        : String(row.clone_source_revision),
  }
}

/** 有效定义字段（含自身名称，不含创建来源/关系身份字段，Spec §2.4）。 */
/** 有效定义字段（含自身名称，不含创建来源/关系身份字段，Spec §2.4）。 */
function skillDefinitionFingerprintInput(skill) {
  const definition = resolveSkillMultiplierDefinition(skill)
  const intrinsic = normalizeSkillIntrinsicMultipliers(skill.intrinsicMultipliers)
  return {
    name: String(skill.name ?? ''),
    agentId: String(skill.agentId ?? ''),
    damageType: skill.damageType,
    skillTypes: Array.isArray(skill.skillTypes) ? skill.skillTypes.map(String) : [],
    element: String(skill.element ?? ''),
    baseMult: definition.baseMult,
    settlementMult: Number(skill.settlementMult),
    intrinsicMultipliers: intrinsic ?? null,
    note: String(skill.note ?? ''),
    multiplierMode: definition.multiplierMode,
    multiplierTalentLevelKey: definition.multiplierTalentLevelKey,
    multiplierCorrectionPercent: definition.multiplierCorrectionPercent,
    isPolarDisorder: definition.isPolarDisorder,
    damagePercentage:
      definition.multiplierMode === 'growth' ? definition.damagePercentage : null,
    damagePercentageGrowth:
      definition.multiplierMode === 'growth' ? definition.damagePercentageGrowth : null,
  }
}

function skillDefinitionFingerprint(skill) {
  return JSON.stringify(skillDefinitionFingerprintInput(skill))
}

/** 可继承字段指纹（不含自身名称），用于源变化时判断跟随副本是否需换版本。 */
function skillInheritedDefinitionFingerprint(skill) {
  const { name: _name, ...inheritedFields } = skillDefinitionFingerprintInput(skill)
  return JSON.stringify(inheritedFields)
}

/** 旧记录缺版本时的稳定初始值：同一份有效定义始终得到同一版本。 */
function deriveDefinitionRevision(skill) {
  const digest = createHash('sha256').update(skillDefinitionFingerprint(skill)).digest('hex')
  return `skdef-${digest.slice(0, 24)}`
}

function storedDefinitionRevision(stored) {
  return stored.explicitDefinitionRevision ?? deriveDefinitionRevision(stored)
}

function createDefinitionRevision() {
  return `skrev-${Date.now().toString(36)}-${randomUUID().slice(0, 12)}`
}
/**
 * 把持续跟随副本合成为源的当前有效定义；保留副本 ID、名称、关联字段
 * 与自身版本。源缺失或不是有效源时保留库内自身字段。
 */
function resolveEffectiveDocs(storedDocs) {
  const byId = new Map(storedDocs.map((doc) => [doc.id, doc]))
  return storedDocs.map((doc) => {
    if (doc.cloneRelationMode !== 'follow' || !doc.clonedFromSkillId) return rowToDocFromStored(doc)
    const source = byId.get(doc.clonedFromSkillId)
    if (!source) return rowToDocFromStored(doc)
    return inheritSkillDefinition(rowToDocFromStored(source), rowToDocFromStored(doc))
  })
}

function rowToDocFromStored(stored) {
  const definition = resolveSkillMultiplierDefinition(stored)
  const intrinsic = normalizeSkillIntrinsicMultipliers(stored.intrinsicMultipliers)
  return {
    ...(stored.nanokaProtected ? { nanokaProtected: true } : {}),
    ...(stored.skillParameters ? { skillParameters: stored.skillParameters } : {}),
    id: stored.id,
    agentId: stored.agentId,
    name: stored.name,
    source: 'preset',
    damageType: stored.damageType,
    skillTypes: stored.skillTypes,
    baseMult: definition.baseMult,
    settlementMult: stored.settlementMult,
    ...(intrinsic ? { intrinsicMultipliers: intrinsic } : {}),
    multSource: stored.multSource,
    ...(definition.multiplierMode === 'growth'
      ? {
          damagePercentage: definition.damagePercentage,
          damagePercentageGrowth: definition.damagePercentageGrowth,
        }
      : {}),
    ...(stored.radianceTalentKey ? { radianceTalentKey: stored.radianceTalentKey } : {}),
    element: stored.element,
    ownerGroupId: stored.ownerGroupId,
    note: stored.note,
    ...(stored.creationSource !== undefined
      ? { creationSource: stored.creationSource }
      : {}),
    clonedFromSkillId: stored.clonedFromSkillId,
    multiplierMode: definition.multiplierMode,
    multiplierTalentLevelKey: definition.multiplierTalentLevelKey,
    multiplierCorrectionPercent: definition.multiplierCorrectionPercent,
    isPolarDisorder: definition.isPolarDisorder,
    cloneRelationMode: stored.cloneRelationMode,
    definitionRevision: storedDefinitionRevision(stored),
    cloneSourceRevision: stored.cloneSourceRevision,
  }
}

export function currentSkillDefinitionsFromRows(rows) {
  const docs = rows.map(rowToStoredDoc)
  assertRowsUseCurrentSkillDefinition(rows, docs)
  return resolveEffectiveDocs(docs)
}

export async function listSkills() {
  const [rows] = await pool.query(
    `SELECT * FROM ${TABLE} ORDER BY agent_id ASC, damage_type ASC, sort_order ASC, name ASC, id ASC`,
  )
  return currentSkillDefinitionsFromRows(rows)
}

/** 增益采集预览只读对应角色的招式，避免触发公共招式初始化。 */
export async function listAgentSkills(agentId) {
  if (!agentId) return []
  try {
    const [rows] = await pool.query(
      `SELECT * FROM ${TABLE} WHERE agent_id = ? ORDER BY damage_type, sort_order, name, id`,
      [agentId],
    )
    return currentSkillDefinitionsFromRows(rows)
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') return []
    throw err
  }
}
async function loadStoredById(executor, id, lock) {
  const [rows] = await executor.query(
    `SELECT * FROM ${TABLE} WHERE id = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [id],
  )
  if (!rows?.[0]) return null
  const doc = rowToStoredDoc(rows[0])
  assertRowsUseCurrentSkillDefinition(rows, [doc])
  return doc
}

function readString(value, fallback = '') {
  return value == null ? fallback : String(value).trim()
}

function readOwnerGroupId(value) {
  return value == null || value === '' ? null : String(value).trim()
}

async function allocateSkillId(executor, agentId, damageType) {
  const prefix = agentId || 'all'
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const suffix = `${Date.now().toString(36)}${randomUUID().replace(/-/g, '').slice(0, 8)}`
    const id = `sk-${prefix}-${damageType}-${suffix}`.slice(0, 64)
    const [rows] = await executor.query(`SELECT id FROM ${TABLE} WHERE id = ? LIMIT 1`, [id])
    if (!rows?.length) return id
  }
  throw new Error('无法分配招式 ID')
}

async function runInWriteScope(options, work) {
  if (options.connection) return work(options.connection)
  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    const result = await work(connection)
    await connection.commit()
    return result
  } catch (error) {
    try {
      await connection.rollback()
    } catch {
      // 保留原始错误
    }
    throw error
  } finally {
    connection.release()
  }
}

/** 请求中会触发现行定义规范化的字段；缺少它们时旧记录保持原存储列。 */
const CURRENT_MULTIPLIER_INPUT_FIELDS = Object.freeze([
  'multiplierMode',
  'baseMult',
  'damageType',
  'multiplierTalentLevelKey',
  'damagePercentage',
  'damagePercentageGrowth',
  'multiplierCorrectionPercent',
  'isPolarDisorder',
])

/**
 * 读取已存记录的原始倍率列。普通改名且未涉及现行倍率字段时沿用原值，
 * 让旧七字段/旧设置只由 P4 的离线迁移处理（Spec §5）。
 */
function readStoredMultiplierColumns(stored) {
  return {
    multiplierMode: stored?.multiplierMode ?? null,
    multiplierTalentLevelKey: stored?.multiplierTalentLevelKey ?? null,
    multiplierCorrectionPercent: stored?.multiplierCorrectionPercent ?? null,
    isPolarDisorder: stored?.isPolarDisorder ?? null,
    damagePercentage: stored?.damagePercentage ?? null,
    damagePercentageGrowth: stored?.damagePercentageGrowth ?? null,
  }
}

function touchesCurrentMultiplierDefinition(doc) {
  return CURRENT_MULTIPLIER_INPUT_FIELDS.some((field) => hasOwn(doc, field))
}

/**
 * 规范化写入使用的现行倍率定义（Spec §2.2）。
 *
 * 已有记录按 patch 沿用省略字段，新记录按 full 要求明确模式；显式 null 与
 * 空串仍按共享规则重置修正。请求未涉及现行字段时保留已存原始列，避免
 * 普通读写把旧记录自动迁移。持续跟随新副本直接继承源定义。
 * 完整快照（`fullDefinition`）按 full 规范化，省略的修正/极性取新定义缺省。
 */
function normalizeMultiplierSettings(doc, stored, options = {}) {
  if (
    !options.fullDefinition &&
    stored &&
    !options.previousDefinition &&
    !touchesCurrentMultiplierDefinition(doc)
  ) {
    return readStoredMultiplierColumns(stored)
  }
  const previous = options.fullDefinition
    ? null
    : (options.previousDefinition ?? (stored ? rowToDocFromStored(stored) : null))
  const damageType = doc.damageType ?? stored?.damageType ?? previous?.damageType
  if (previous) {
    return normalizeSkillMultiplierDefinition(doc, { previous, damageType })
  }
  return normalizeSkillMultiplierDefinition(doc, { damageType })
}
/** 已存成长招式与本次显式设置使用同一组一级倍率／每级成长参数。 */
function hasSameGrowthParameters(stored, settings) {
  if (!stored || settings.multiplierMode !== 'growth') return false
  const storedSettings = resolveSkillMultiplierSettings(rowToDocFromStored(stored))
  if (storedSettings.multiplierMode !== 'growth') return false
  return (
    Number(stored.damagePercentage) === Number(settings.damagePercentage) &&
    Number(stored.damagePercentageGrowth ?? 0) ===
      Number(settings.damagePercentageGrowth ?? 0)
  )
}

function resolveExistingIdentity(doc, stored) {
  const storedSource = stored.creationSource
  if (storedSource != null) {
    return {
      creationSource: storedSource,
      pendingCreationSource: false,
      clonedFromSkillId: stored.clonedFromSkillId,
      cloneRelationMode: storedSource === 'clone' ? stored.cloneRelationMode : 'none',
      cloneSourceRevision: storedSource === 'clone' ? stored.cloneSourceRevision : null,
    }
  }
  if (hasOwn(doc, 'creationSource')) {
    if (doc.creationSource === null) {
      return {
        creationSource: null,
        pendingCreationSource: true,
        clonedFromSkillId: null,
        cloneRelationMode: 'none',
        cloneSourceRevision: null,
      }
    }
    if (doc.creationSource === 'nanoka' || doc.creationSource === 'manual') {
      return {
        creationSource: doc.creationSource,
        pendingCreationSource: false,
        clonedFromSkillId: null,
        cloneRelationMode: 'none',
        cloneSourceRevision: null,
      }
    }
    if (doc.creationSource === 'clone') {
      throw new Error('已保存招式不能改为克隆来源')
    }
    throw new Error('创建来源无效')
  }
  return {
    creationSource: null,
    pendingCreationSource: stored.pendingCreationSource,
    clonedFromSkillId: null,
    cloneRelationMode: 'none',
    cloneSourceRevision: null,
  }
}

function resolveNewIdentity(doc, options = {}) {
  let creationSource
  if (hasOwn(doc, 'creationSource')) {
    if (doc.creationSource === null) creationSource = null
    else if (CREATION_SOURCES.has(doc.creationSource)) creationSource = doc.creationSource
    else throw new Error('创建来源无效')
  } else if (options.snapshot) {
    creationSource = inferSkillCreationSourceForImport(doc)
  } else {
    creationSource = String(doc.multSource ?? '').trim() === 'nanoka' ? 'nanoka' : 'manual'
  }
  if (creationSource !== 'clone') {
    return {
      creationSource,
      pendingCreationSource: creationSource == null,
      clonedFromSkillId: null,
      cloneRelationMode: 'none',
      cloneSourceRevision: null,
    }
  }
  const relation = doc.cloneRelationMode
  if (relation !== 'follow' && relation !== 'snapshot') {
    throw new Error('克隆招式需要选择持续跟随或一次克隆')
  }
  const clonedFromSkillId = readString(doc.clonedFromSkillId)
  if (!clonedFromSkillId) throw new Error('克隆招式缺少源招式 ID')
  return {
    creationSource: 'clone',
    pendingCreationSource: false,
    clonedFromSkillId,
    cloneRelationMode: relation,
    cloneSourceRevision:
      relation === 'snapshot' ? (readString(doc.cloneSourceRevision) || null) : null,
  }
}

/** 以已存字段为底、用请求显式提供的字段覆盖；缺省字段保留已存值。 */
function buildBaseSkillFields(doc, stored, fallback = {}) {
  const value = (key, defaultValue) => {
    if (hasOwn(doc, key)) return doc[key]
    if (stored && stored[key] !== undefined) return stored[key]
    if (fallback[key] !== undefined) return fallback[key]
    return defaultValue
  }
  const intrinsic = hasOwn(doc, 'intrinsicMultipliers')
    ? normalizeSkillIntrinsicMultipliers(doc.intrinsicMultipliers)
    : (stored?.intrinsicMultipliers
        ?? readStoredIntrinsicMultipliers(fallback.intrinsicMultipliers))
  return {
    agentId: readString(value('agentId', '')),
    name: readString(value('name', '')),
    damageType: value('damageType', undefined),
    skillTypes: Array.isArray(value('skillTypes', []))
      ? value('skillTypes', []).map((item) => String(item))
      : [],
    element: readString(value('element', '')),
    ownerGroupId: readOwnerGroupId(value('ownerGroupId', null)),
    baseMult: readNumber(value('baseMult', 0), 0),
    settlementMult: readNumber(value('settlementMult', 0), 0),
    note: readString(value('note', '')),
    multSource: String(value('multSource', '') ?? '').trim() === 'nanoka' ? 'nanoka' : null,
    ...(intrinsic ? { intrinsicMultipliers: intrinsic } : {}),
    ...(parseRadianceTalentKey(value('radianceTalentKey', null))
      ? { radianceTalentKey: parseRadianceTalentKey(value('radianceTalentKey', null)) }
      : {}),
  }
}
async function saveFollowCloneName(doc, stored, connection, options = {}) {
  const name = hasOwn(doc, 'name') ? readString(doc.name) : stored.name
  if (!name) throw new Error('招式名称为必填项')
  const current = rowToDocFromStored(stored)
  const nameChanged =
    skillDefinitionFingerprint({ ...current, name }) !== skillDefinitionFingerprint(current)
  const revision =
    options.deferDefinitionRevision || !nameChanged
      ? storedDefinitionRevision(stored)
      : createDefinitionRevision()
  await connection.query(
    `UPDATE ${TABLE} SET name = ?, definition_revision = ? WHERE id = ?`,
    [name, revision, stored.id],
  )
  const row = await loadStoredById(connection, stored.id, false)
  const result = rowToDocFromStored(row)
  if (stored.clonedFromSkillId) {
    const sourceStored = await loadStoredById(connection, stored.clonedFromSkillId, false)
    if (sourceStored) {
      return inheritSkillDefinition(rowToDocFromStored(sourceStored), result)
    }
  }
  return result
}

async function saveSkillCore(doc, options, connection) {
  const snapshot = options.snapshot === true
  const managementWrite = options.trustedManagementWrite === true
  const suppliedId = readString(doc.id)
  if (hasOwn(doc, 'damageType')) requireSkillDamageType(doc.damageType, suppliedId)
  let stored = suppliedId ? await loadStoredById(connection, suppliedId, true) : null
  if (readOwnerGroupId(doc.ownerGroupId) || stored?.ownerGroupId) throw new Error('历史组私有招式只供追溯，不能写入')
  if (managementWrite && suppliedId && !stored) {
    throw new Error('招式不存在，可能已被删除，请重新打开编辑')
  }
  if (stored && stored.creationSource === 'clone' && stored.cloneRelationMode === 'follow') {
    return saveFollowCloneName(doc, stored, connection, options)
  }

  const isCloneCreation = !stored && doc.creationSource === 'clone'
  const identityInput =
    managementWrite && !stored && !isCloneCreation
      ? {
          ...doc,
          creationSource: 'manual',
          clonedFromSkillId: null,
          cloneRelationMode: 'none',
          cloneSourceRevision: null,
        }
      : doc
  const id = managementWrite && !stored
    ? await allocateSkillId(
        connection,
        readString(identityInput.agentId),
        readString(identityInput.damageType, 'clone'),
      )
    : suppliedId || (await allocateSkillId(
        connection,
        readString(identityInput.agentId),
        readString(identityInput.damageType, 'clone'),
      ))
  const identity = stored
    ? resolveExistingIdentity(identityInput, stored)
    : resolveNewIdentity(identityInput, options)

  let sourceDoc = null
  if (!stored && identity.creationSource === 'clone' && identity.clonedFromSkillId) {
    const sourceStored = await loadStoredById(connection, identity.clonedFromSkillId, true)
    if (sourceStored) sourceDoc = rowToDocFromStored(sourceStored)
    if (!snapshot) {
      if (!sourceStored) throw new Error('源招式缺失，无法新建')
      if (!isSkillCloneSource(sourceDoc)) throw new Error('该招式不可作为克隆来源')
      if (identity.cloneRelationMode === 'snapshot') {
        if (!identity.cloneSourceRevision) throw new Error('一次克隆缺少源招式版本')
        if (identity.cloneSourceRevision !== sourceDoc.definitionRevision) {
          throw new Error('源招式已更新，请重新打开新建草稿')
        }
      }
    }
  }

  const newFollowClone =
    !stored &&
    identity.creationSource === 'clone' &&
    identity.cloneRelationMode === 'follow'
  let base
  if (newFollowClone && sourceDoc) {
    base = buildBaseSkillFields({}, null, sourceDoc)
    if (hasOwn(doc, 'name')) base.name = readString(doc.name)
  } else {
    base = buildBaseSkillFields(doc, stored, sourceDoc ?? {})
  }
  requireSkillDamageType(base.damageType, suppliedId)
  if (snapshot && !newFollowClone && !hasOwn(doc, 'intrinsicMultipliers')) {
    delete base.intrinsicMultipliers
  }
  if (identity.creationSource === 'clone') base.ownerGroupId = null
  if (!base.name) throw new Error('招式名称为必填项')

  const settingsInput = newFollowClone && sourceDoc ? {} : doc
  const settings = normalizeMultiplierSettings(settingsInput, stored, {
    previousDefinition: newFollowClone && sourceDoc ? sourceDoc : undefined,
    fullDefinition: snapshot && !(newFollowClone && sourceDoc),
  })
  const effective = { ...base, ...settings }
  effective.id = id
  if (
    settings.multiplierMode === 'growth' &&
    !options.preserveGrowthBaseMult &&
    !(newFollowClone && sourceDoc)
  ) {
    effective.baseMult = hasSameGrowthParameters(stored, settings)
      ? stored.baseMult
      : computeSkillGrowthBaseMultPercent(
          settings.damagePercentage,
          settings.damagePercentageGrowth,
          options.growthReferenceLevel ?? 12,
        )
  }
  if (hasOwn(doc, 'nanokaProtected') && typeof doc.nanokaProtected !== 'boolean') {
    throw new Error('采集保护必须是布尔值')
  }
  const protectedFromCollection = identity.creationSource === 'nanoka' &&
    (doc.nanokaProtected ?? stored?.nanokaProtected ?? false)
  let parameters = newFollowClone ? sourceDoc?.skillParameters :
    hasOwn(doc, 'skillParameters') ? doc.skillParameters : stored?.skillParameters ?? sourceDoc?.skillParameters
  if (managementWrite && stored && identity.creationSource === 'nanoka' && (
    parameterSignature(parameters) !== parameterSignature(stored.skillParameters) ||
    effective.baseMult !== stored.baseMult ||
    (settings.damagePercentage ?? null) !== (stored.damagePercentage ?? null) ||
    (settings.damagePercentageGrowth ?? null) !== (stored.damagePercentageGrowth ?? null)
  )) parameters = { ...parameters, status: 'manual' }
  const fingerprint = skillDefinitionFingerprint(effective)
  let definitionRevision
  if (!stored) {
    if (options.preserveDefinitionRevision && readString(doc.definitionRevision)) {
      definitionRevision = readString(doc.definitionRevision)
    } else {
      definitionRevision = createDefinitionRevision()
    }
  } else {
    const storedFingerprint = skillDefinitionFingerprint(rowToDocFromStored(stored))
    definitionRevision =
      fingerprint === storedFingerprint
        ? storedDefinitionRevision(stored)
        : createDefinitionRevision()
  }

  const creationSourceValue =
    identity.creationSource ?? (identity.pendingCreationSource ? PENDING_CREATION_SOURCE : null)
  const intrinsicValue = effective.intrinsicMultipliers
    ? JSON.stringify(effective.intrinsicMultipliers)
    : null
  const polarValue =
    settings.isPolarDisorder == null ? null : (settings.isPolarDisorder ? 1 : 0)
  await connection.query(
    `INSERT INTO calculator_skills
      (id, agent_id, name, damage_type, skill_types, base_mult,
       settlement_mult, sort_order, element, owner_group_id, note, mult_source,
       damage_percentage, damage_percentage_growth, radiance_talent_key,
       intrinsic_multipliers, creation_source, cloned_from_skill_id, multiplier_mode,
       multiplier_talent_level_key, multiplier_correction_percent, is_polar_disorder,
       clone_relation_mode, definition_revision, clone_source_revision, skill_parameters, nanoka_protected)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ${options.insertOnly ? '' : `ON DUPLICATE KEY UPDATE
       agent_id = VALUES(agent_id),
       name = VALUES(name),
       damage_type = VALUES(damage_type),
       skill_types = VALUES(skill_types),
       base_mult = VALUES(base_mult),
       settlement_mult = VALUES(settlement_mult),
       element = VALUES(element),
       owner_group_id = VALUES(owner_group_id),
       note = VALUES(note),
       mult_source = VALUES(mult_source),
       damage_percentage = VALUES(damage_percentage),
       damage_percentage_growth = VALUES(damage_percentage_growth),
       radiance_talent_key = VALUES(radiance_talent_key),
       intrinsic_multipliers = VALUES(intrinsic_multipliers),
       creation_source = VALUES(creation_source),
       cloned_from_skill_id = VALUES(cloned_from_skill_id),
       multiplier_mode = VALUES(multiplier_mode),
       multiplier_talent_level_key = VALUES(multiplier_talent_level_key),
       multiplier_correction_percent = VALUES(multiplier_correction_percent),
       is_polar_disorder = VALUES(is_polar_disorder),
       clone_relation_mode = VALUES(clone_relation_mode),
       definition_revision = VALUES(definition_revision),
       nanoka_protected = VALUES(nanoka_protected),
       skill_parameters = VALUES(skill_parameters),
       clone_source_revision = VALUES(clone_source_revision)`}`,
    [
      id,
      effective.agentId,
      effective.name,
      effective.damageType,
      JSON.stringify(effective.skillTypes),
      effective.baseMult,
      effective.settlementMult,
      effective.element,
      effective.ownerGroupId,
      effective.note,
      effective.multSource,
      settings.damagePercentage,
      settings.damagePercentageGrowth,
      effective.radianceTalentKey ?? null,
      intrinsicValue,
      creationSourceValue,
      identity.clonedFromSkillId,
      settings.multiplierMode,
      settings.multiplierTalentLevelKey,
      settings.multiplierCorrectionPercent,
      polarValue,
      identity.cloneRelationMode,
      definitionRevision,
      identity.cloneSourceRevision,
      parameterSignature(parameters),
      protectedFromCollection ? 1 : 0,
    ],
  )

  if (
    !options.skipFollowPropagation &&
    stored &&
    skillInheritedDefinitionFingerprint(effective) !==
      skillInheritedDefinitionFingerprint(rowToDocFromStored(stored)) &&
    identity.cloneRelationMode === 'none' &&
    identity.creationSource !== 'clone'
  ) {
    await refreshFollowDefinitionRevisions(connection, id)
  }

  const row = await loadStoredById(connection, id, false)
  const result = rowToDocFromStored(row)
  if (identity.creationSource === 'clone' && identity.cloneRelationMode === 'follow' && sourceDoc) {
    const inherited = inheritSkillDefinition(sourceDoc, result)
    inherited.definitionRevision = definitionRevision
    return inherited
  }
  return result
}

export async function upsertSkill(doc, options = {}) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('招式数据无效')
  assertCurrentSkillTargetDocument(doc, '招式保存')
  await ensureSkillLibrarySchema()
  return runInWriteScope(options, (connection) => saveSkillCore(doc, options, connection))
}

/**
 * 给 P2 的同连接快照写入入口：保留包内显式版本、允许已校验的缺源副本，
 * 并用字段缺省/显式 null 区分保留库值与清除。仅后端内部调用。
 */
export async function upsertSkillSnapshot(doc, options = {}) {
  return upsertSkill(doc, {
    ...options,
    snapshot: true,
    preserveDefinitionRevision: true,
    preserveGrowthBaseMult: true,
  })
}

function snapshotIdentity(doc, stored) {
  const previous = stored ? rowToDocFromStored(stored) : null
  const supplied = (key, fallback) => hasOwn(doc, key) ? doc[key] : fallback
  const creationSource = supplied('creationSource', previous?.creationSource
    ?? (stored ? null : inferSkillCreationSourceForImport(doc)))
  const relation = supplied('cloneRelationMode', previous?.cloneRelationMode ?? 'none')
  const sourceId = supplied('clonedFromSkillId', previous?.clonedFromSkillId ?? null)
  const sourceRevision = supplied('cloneSourceRevision', previous?.cloneSourceRevision ?? null)
  const ownerGroupId = readOwnerGroupId(supplied('ownerGroupId', previous?.ownerGroupId ?? null))
  const source = supplied('source', 'preset')
  const validId = (value) => typeof value === 'string' && value.trim() !== '' && value.trim() === value
  if (creationSource !== null && !CREATION_SOURCES.has(creationSource)) throw new Error('快照招式创建来源无效 ' + doc.id)
  if (creationSource === 'clone') {
    if (source !== 'preset' || ownerGroupId || !validId(sourceId) || sourceId === doc.id
      || (relation === 'snapshot' ? !validId(sourceRevision) : relation !== 'follow' || sourceRevision !== null)) {
      throw new Error('快照招式克隆关系无效 ' + doc.id)
    }
  } else if (relation !== 'none' || sourceId !== null || sourceRevision !== null) {
    throw new Error('快照普通招式不能包含克隆关系 ' + doc.id)
  }
  if (previous?.creationSource && (
    creationSource !== previous.creationSource || relation !== previous.cloneRelationMode
    || sourceId !== previous.clonedFromSkillId || sourceRevision !== previous.cloneSourceRevision
  )) throw new Error('快照不能变更已有的招式来源或克隆关系 ' + doc.id)
  return { id: doc.id, source, creationSource, cloneRelationMode: relation, clonedFromSkillId: sourceId,
    cloneSourceRevision: sourceRevision, ownerGroupId }
}

/**
 * 快照入口共用的现行招式校验（Spec §2.2）。
 *
 * 网页与 CLI 在任何业务写入前调用同一函数；非法定义抛出
 * `SkillMultiplierValidationError`，`field` 指向具体字段。快照文档是完整的
 * 现行定义，因此一律按 full 校验模式、倍率、修正和极性。
 *
 * @param {unknown} docs
 * @returns {void}
 */
export function assertValidSkillSnapshotDocuments(docs) {
  if (!Array.isArray(docs)) throw new Error('快照招式分区须为数组')
  const seen = new Set()
  for (const doc of docs) {
    const id = typeof doc?.id === 'string' ? doc.id.trim() : ''
    if (!id || seen.has(id)) throw new Error('计算器快照招式缺少 ID 或存在重复 ID')
    if (doc.id !== id) throw new Error('计算器快照招式 ID 不能有前后空白 ' + doc.id)
    seen.add(id)
    assertCurrentSkillTargetDocument(doc, '计算器快照招式')
    if (isLegacyFixedZeroSkillDefinition(doc)) {
      throw new SkillMultiplierValidationError('旧格式零倍率需要一次性迁移后导入', 'baseMult')
    }
    const damageType = requireSkillDamageType(doc.damageType, doc.id)
    normalizeSkillMultiplierDefinition(doc, { damageType })
  }
}

/** 完整目录校验与招式分区写入在同一个连接事务。 */
export async function importSkillSnapshotBatch(docs, options = {}) {
  assertValidSkillSnapshotDocuments(docs)
  if (!docs.length && !options.replace) return { created: 0, updated: 0, skipped: 0, errors: [] }
  // 传入连接时，调用方已在开始事务前完成 schema DDL。
  if (!options.connection) await ensureSkillLibrarySchema({ seedPublic: false })
  return runInWriteScope(options, async (connection) => {
    const [rows] = options.replace ? [[]] : await connection.query(`SELECT * FROM ${TABLE} FOR UPDATE`)
    const storedDocs = rows.map((row) => rowToStoredDoc(row))
    // 普通导入读出旧行后、任何写入之前先做预检；显式覆盖导入不依赖旧行。
    if (!options.replace) assertRowsUseCurrentSkillDefinition(rows, storedDocs)
    const stored = new Map(rows.map((row, index) => [String(row.id), storedDocs[index]]))
    const prepared = new Map()
    for (const doc of docs) {
      prepared.set(doc.id, snapshotIdentity(doc, stored.get(doc.id)))
    }
    const directory = new Map([...stored].map(([id, row]) => [id, rowToDocFromStored(row)]))
    for (const record of prepared.values()) directory.set(record.id, record)
    for (const record of directory.values()) {
      if (record.creationSource !== 'clone') continue
      const source = directory.get(record.clonedFromSkillId)
      if (source && !isSkillCloneSource(source)) throw new Error('快照招式不可作为克隆来源 ' + record.clonedFromSkillId)
    }
    if (options.replace) await connection.query(`DELETE FROM ${TABLE}`)
    const ordered = docs.slice().sort((first, second) =>
      Number(prepared.get(first.id).creationSource === 'clone')
      - Number(prepared.get(second.id).creationSource === 'clone'))
    const summary = { created: 0, updated: 0, skipped: 0, errors: [] }
    for (const doc of ordered) {
      await saveSkillCore(doc, {
        snapshot: true, preserveDefinitionRevision: true, preserveGrowthBaseMult: true,
      }, connection)
      if (stored.has(doc.id)) summary.updated += 1
      else summary.created += 1
    }
    return summary
  })
}

export async function deleteSkill(id) {
  await ensureSkillLibrarySchema()
  const safeId = String(id ?? '').trim()
  if (!safeId) throw new Error('缺少招式 ID')
  await pool.query(`DELETE FROM ${TABLE} WHERE id = ?`, [safeId])
  return { id: safeId }
}

function refreshFollowDefinitionRevisions(connection, sourceId) {
  return connection.query(
    `UPDATE ${TABLE}
     SET definition_revision = CONCAT('skrev-', REPLACE(UUID(), '-', ''))
     WHERE cloned_from_skill_id = ? AND clone_relation_mode = 'follow'`,
    [sourceId],
  )
}

function revisionAfterDefinitionChange(current, next) {
  return skillDefinitionFingerprint(current) === skillDefinitionFingerprint(next)
    ? current.definitionRevision
    : createDefinitionRevision()
}

/** 网页与 CLI 的倍率应用共用加锁读取、来源、旧值和实际写入校验。 */
export async function writeReviewedNanokaSkill({ action, doc, expect }) {
  assertCurrentSkillTargetDocument(doc, 'Nanoka 招式保存')
  await ensureSkillLibrarySchema()
  const id = readString(doc?.id)
  if (!id) throw new Error('Nanoka 招式缺少 ID')
  return runInWriteScope({}, async (connection) => {
    const stored = await loadStoredById(connection, id, true)
    if (action === 'create') {
      if (stored) throw new Error('Nanoka 新增招式 ID 已占用，请重新预览')
      try {
        return await saveSkillCore(
          { ...doc, creationSource: 'nanoka', ownerGroupId: null },
          { preserveGrowthBaseMult: true, insertOnly: true },
          connection,
        )
      } catch (error) {
        if (error?.code === 'ER_DUP_ENTRY') throw new Error('Nanoka 新增招式 ID 已占用，请重新预览')
        throw error
      }
    }
    if (action !== 'overwrite' || !canUpdateNanokaSkill(stored)
      || stored.agentId !== doc.agentId || stored.damageType !== doc.damageType) {
      throw new Error('招式已受保护或目标已变化，请重新预览')
    }
    const current = rowToDocFromStored(stored)
    assertReviewedSkillMultipliers(expect, current, current.name)
    const parameters = parameterSignature(doc.skillParameters ?? current.skillParameters)
    const sameDamage = doc.baseMult === current.baseMult &&
      (doc.damagePercentage ?? null) === (current.damagePercentage ?? null) &&
      (doc.damagePercentageGrowth ?? null) === (current.damagePercentageGrowth ?? null) &&
      doc.multiplierMode === current.multiplierMode && doc.multiplierTalentLevelKey === current.multiplierTalentLevelKey
    if (doc.skillParameters?.status === 'multiple' || sameDamage) {
      await connection.query('UPDATE calculator_skills SET skill_parameters = ? WHERE id = ?', [parameters, id])
      return rowToDocFromStored(await loadStoredById(connection, id, false))
    }
    const settings = normalizeMultiplierSettings(doc, stored, {})
    const baseMult = settings.baseMult !== undefined
      ? settings.baseMult
      : readNumber(doc.baseMult, current.baseMult)
    const next = {
      ...current,
      ...settings,
      baseMult,
      multiplierCorrectionPercent: current.multiplierCorrectionPercent,
      isPolarDisorder: current.isPolarDisorder,
    }
    const revision = revisionAfterDefinitionChange(current, next)
    await connection.query(
      `UPDATE ${TABLE}
       SET base_mult = ?, damage_percentage = ?, damage_percentage_growth = ?,
           multiplier_mode = ?, multiplier_talent_level_key = ?, skill_parameters = ?, definition_revision = ?
       WHERE id = ?`,
      [next.baseMult, settings.damagePercentage, settings.damagePercentageGrowth,
        settings.multiplierMode, settings.multiplierTalentLevelKey, parameters, revision, id],
    )
    if (revision !== current.definitionRevision) await refreshFollowDefinitionRevisions(connection, id)
    return rowToDocFromStored(await loadStoredById(connection, id, false))
  })
}

/** 使用锁定时的描述去重与追加，避免覆盖另一个会话的修改。 */
export async function appendNanokaSkillNote(id, merge) {
  await ensureSkillLibrarySchema()
  return runInWriteScope({}, async (connection) => {
    const stored = await loadStoredById(connection, id, true)
    if (!canUpdateNanokaSkill(stored)) {
      return { appended: false, duplicate: false, reason: '目标不存在或已受保护，已保留招式描述' }
    }
    const current = rowToDocFromStored(stored)
    const merged = merge(current.note)
    if (!merged.appended) return merged
    const revision = revisionAfterDefinitionChange(current, { ...current, note: merged.note })
    await connection.query(
      `UPDATE ${TABLE} SET note = ?, definition_revision = ? WHERE id = ?`,
      [merged.note, revision, id],
    )
    if (revision !== current.definitionRevision) await refreshFollowDefinitionRevisions(connection, id)
    return merged
  })
}
