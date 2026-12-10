/**
 * 附加伤害独立招式（T38 P4b）目标库定向事务与定向回退。
 *
 * 依据 Spec v0.4 §4、§6.5 与 Plan v0.1 的 P4/P5，复用 P4a
 * `migrate-additional-damage-snapshot.mjs` 的固定映射和新招式定义：
 * - 只在命令行显式指定的数据库中工作；缺省模式为只读预演，不写任何数据；
 * - 应用时在同一个 InnoDB 事务内用 `FOR UPDATE` 核对前置值，插入 7 个稳定 ID
 *   的独立招式，只更新柳、卡芙卡、知更鸟三行的 mindscape_buffs 与 raw_json
 *   对应影画镜像，其余列和其它记录保持原值；
 * - 提交前写出可回放的整行备份与 SHA-256，备份落盘并回读校验通过后才提交；
 *   重跑沿用第一份备份，不重复新增；
 * - 回退只删除本工具本次新增且定义精确匹配的 7 个招式，并按备份恢复三行的
 *   mindscape_buffs 与 raw_json；当前值既不是迁移后状态也不是原值时拒绝覆盖。
 *
 * 用法：
 *   node scripts/migrate-additional-damage-db.mjs --database <库名>                      # 只读预演
 *   node scripts/migrate-additional-damage-db.mjs --database <库名> --mode apply         # 事务应用
 *   node scripts/migrate-additional-damage-db.mjs --database <库名> --mode rollback \
 *     --backup <备份文件>                                                              # 定向回退
 *   node scripts/migrate-additional-damage-db.mjs --mode verify-backup --backup <文件>  # 只校验备份
 *
 * 备份默认写到 `zzz-hp-backend/migration-backups/additional-damage-db/<库名>.json`；
 * 校验方式见 `--help` 输出。连接参数沿用 zzz-hp-backend/.env 的既有 DB_* 配置，
 * 不读取或打印密码。`zzz` 库默认禁止 apply/rollback，需显式 --allow-live-database。
 *
 * 退出码：0 = 成功（含无需改动）；1 = 参数、前置值、备份或写入失败。
 */
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

import dotenv from 'dotenv'

import {
  ADDITIONAL_DAMAGE_AFFECTED_AGENT_IDS,
  ADDITIONAL_DAMAGE_SKILL_MAPPINGS,
  LEGACY_ADDITIONAL_DAMAGE_EFFECT_IDS,
  STAGGER_FLOOR_EFFECT,
  STAGGER_FLOOR_EFFECT_ID,
  buildAdditionalDamageSkillDefinition,
  buildAdditionalDamageSkillId,
  buildPreviouslyNamedAdditionalDamageSkillDefinition,
  canonicalize,
  convertCharacterMindscapeBuffs,
  inspectAdditionalDamageEffects,
} from './migrate-additional-damage-snapshot.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BACKEND_DIR = resolvePath(__dirname, '..')

const SKILL_TABLE = 'calculator_skills'
const CHARACTER_TABLE = 'character'
const LIVE_DATABASE_NAMES = new Set(['zzz'])

/** 本次迁移只触及三行角色：两行旧效果角色与卡芙卡的失衡下限条件。 */
const AFFECTED_CHARACTER_IDS = ADDITIONAL_DAMAGE_AFFECTED_AGENT_IDS
const TARGET_SKILL_IDS = Object.freeze(
  ADDITIONAL_DAMAGE_SKILL_MAPPINGS.map((mapping) => buildAdditionalDamageSkillId(mapping.sourceSkillId)),
)
const SOURCE_SKILL_IDS = Object.freeze(
  ADDITIONAL_DAMAGE_SKILL_MAPPINGS.map((mapping) => mapping.sourceSkillId),
)

/** 本脚本写入 calculator_skills 的列；其余列一律不动。 */
const SKILL_WRITE_COLUMNS = Object.freeze([
  'id',
  'agent_id',
  'name',
  'damage_type',
  'skill_types',
  'base_mult',
  'settlement_mult',
  'sort_order',
  'element',
  'owner_group_id',
  'note',
  'mult_source',
  'damage_percentage',
  'damage_percentage_growth',
  'radiance_talent_key',
  'intrinsic_multipliers',
  'creation_source',
  'cloned_from_skill_id',
  'multiplier_mode',
  'multiplier_talent_level_key',
  'multiplier_correction_percent',
  'is_polar_disorder',
  'clone_relation_mode',
  'definition_revision',
  'clone_source_revision',
])
const CHARACTER_WRITE_COLUMNS = Object.freeze(['mindscape_buffs', 'raw_json'])
const NUMERIC_SKILL_COLUMNS = new Set([
  'base_mult',
  'settlement_mult',
  'sort_order',
  'damage_percentage',
  'damage_percentage_growth',
  'multiplier_correction_percent',
  'is_polar_disorder',
])

class AdditionalDamageDatabaseError extends Error {
  constructor(message, code = 'MIGRATION_FAILED', details = null) {
    super(message)
    this.name = 'AdditionalDamageDatabaseError'
    this.code = code
    this.details = details
  }
}

function parseJsonColumn(value) {
  if (value == null || value === '') return null
  if (Buffer.isBuffer(value)) {
    try {
      return JSON.parse(value.toString('utf8'))
    } catch {
      return null
    }
  }
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch {
    return null
  }
}

function sameCanonical(left, right) {
  return canonicalize(left) === canonicalize(right)
}

function toJsonSafe(value) {
  if (Buffer.isBuffer(value)) return { $base64: value.toString('base64') }
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(toJsonSafe)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, child] of Object.entries(value)) out[key] = toJsonSafe(child)
    return out
  }
  return value
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function expectedSkillRow(definition) {
  return {
    id: definition.id,
    agent_id: definition.agentId,
    name: definition.name,
    damage_type: definition.damageType,
    skill_types: JSON.stringify(definition.skillTypes),
    base_mult: definition.baseMult,
    settlement_mult: definition.settlementMult,
    sort_order: 0,
    element: definition.element,
    owner_group_id: definition.ownerGroupId,
    note: definition.note,
    mult_source: definition.multSource,
    damage_percentage: null,
    damage_percentage_growth: null,
    radiance_talent_key: null,
    intrinsic_multipliers: null,
    creation_source: definition.creationSource,
    cloned_from_skill_id: definition.clonedFromSkillId,
    multiplier_mode: definition.multiplierMode,
    multiplier_talent_level_key: definition.multiplierTalentLevelKey,
    multiplier_correction_percent: definition.multiplierCorrectionPercent,
    is_polar_disorder: definition.isPolarDisorder ? 1 : 0,
    clone_relation_mode: definition.cloneRelationMode,
    definition_revision: definition.definitionRevision,
    clone_source_revision: definition.cloneSourceRevision,
  }
}

function buildExpectedSkills() {
  return ADDITIONAL_DAMAGE_SKILL_MAPPINGS.map((mapping) => {
    const definition = buildAdditionalDamageSkillDefinition(mapping)
    return {
      mapping,
      definition,
      row: expectedSkillRow(definition),
      previouslyNamedRow: expectedSkillRow(buildPreviouslyNamedAdditionalDamageSkillDefinition(mapping)),
    }
  })
}

const EXPECTED_SKILLS = buildExpectedSkills()

function sameColumnValue(column, left, right) {
  if (column === 'skill_types') {
    return sameCanonical(parseJsonColumn(left) ?? [], parseJsonColumn(right) ?? [])
  }
  if (left == null && right == null) return true
  if (left == null || right == null) return false
  if (NUMERIC_SKILL_COLUMNS.has(column)) return Number(left) === Number(right)
  return String(left) === String(right)
}

/** 返回首个不匹配的列；完全一致返回 null。只比较本脚本定义的列。 */
function findSkillColumnMismatch(row, item) {
  const expected = row.name === item.previouslyNamedRow.name ? item.previouslyNamedRow : item.row
  for (const column of SKILL_WRITE_COLUMNS) {
    if (!sameColumnValue(column, row?.[column], expected[column])) return column
  }
  return null
}


function addConflict(conflicts, message) {
  if (!conflicts.includes(message)) conflicts.push(message)
}

/**
 * 纯函数：由锁定的行构造迁移计划。不连接数据库、不写文件。
 */
export function buildAdditionalDamageDatabasePlan(input) {
  const sourceSkillRows = Array.isArray(input?.sourceSkillRows) ? input.sourceSkillRows : []
  const targetSkillRows = Array.isArray(input?.targetSkillRows) ? input.targetSkillRows : []
  const characterRows = Array.isArray(input?.characterRows) ? input.characterRows : []

  const sourceById = new Map(sourceSkillRows.map((row) => [String(row.id), row]))
  const targetById = new Map(targetSkillRows.map((row) => [String(row.id), row]))
  const characterById = new Map(characterRows.map((row) => [String(row.id), row]))
  const conflicts = []
  const sourceChecks = []
  const skillChecks = []
  const skillsToInsert = []
  const existingTargets = []

  for (const mapping of ADDITIONAL_DAMAGE_SKILL_MAPPINGS) {
    const row = sourceById.get(mapping.sourceSkillId)
    if (!row) {
      addConflict(conflicts, `缺少源招式：${mapping.sourceSkillId}`)
      sourceChecks.push({ id: mapping.sourceSkillId, status: 'missing' })
      continue
    }
    const nameMatches = String(row.name) === mapping.sourceSkillName
    const agentMatches = String(row.agent_id) === mapping.agentId
    if (!nameMatches) {
      addConflict(
        conflicts,
        `源招式名称不符：${mapping.sourceSkillId} 期望「${mapping.sourceSkillName}」，实际「${row.name}」`,
      )
    }
    if (!agentMatches) {
      addConflict(
        conflicts,
        `源招式归属不符：${mapping.sourceSkillId} 期望 ${mapping.agentId}，实际 ${row.agent_id}`,
      )
    }
    sourceChecks.push({
      id: row.id,
      name: row.name,
      agentId: row.agent_id,
      damageType: row.damage_type,
      status: nameMatches && agentMatches ? 'ok' : 'conflict',
    })
  }

  for (const item of EXPECTED_SKILLS) {
    const id = item.definition.id
    if (id.length > 64) addConflict(conflicts, `新招式 ID 超过 64 字符：${id}`)
    const row = targetById.get(id)
    if (!row) {
      skillsToInsert.push(item.row)
      skillChecks.push({
        id,
        name: item.definition.name,
        agentId: item.definition.agentId,
        baseMult: item.definition.baseMult,
        status: 'insert',
      })
      continue
    }
    const mismatchColumn = findSkillColumnMismatch(row, item)
    if (mismatchColumn) {
      addConflict(conflicts, `新招式 ID 已存在但定义不一致：${id} 列 ${mismatchColumn}`)
      skillChecks.push({
        id,
        status: 'conflict',
        mismatchColumn,
        current: toJsonSafe(row[mismatchColumn]),
        expected: toJsonSafe(item.row[mismatchColumn]),
      })
      continue
    }
    existingTargets.push(row)
    skillChecks.push({ id, status: 'existing-matching' })
  }

  const characters = []
  for (const id of AFFECTED_CHARACTER_IDS) {
    const row = characterById.get(id)
    if (!row) {
      addConflict(conflicts, `缺少受影响角色行：${id}`)
      continue
    }
    const mindscape = parseJsonColumn(row.mindscape_buffs)
    const raw = parseJsonColumn(row.raw_json)
    if (!Array.isArray(mindscape)) {
      addConflict(conflicts, `角色 mindscape_buffs 不是数组：${id}`)
    }
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.mindscapeBuffs)) {
      addConflict(conflicts, `角色 raw_json 缺少 mindscapeBuffs 镜像：${id}`)
    } else if (Array.isArray(mindscape) && !sameCanonical(mindscape, raw.mindscapeBuffs)) {
      addConflict(conflicts, `角色 mindscape_buffs 与 raw_json 镜像不一致：${id}`)
    }
    characters.push({ id, row, mindscape, raw })
  }
  const inspection = inspectAdditionalDamageEffects(
    characters.map((character) => ({
      ownerId: character.id,
      mindscapeBuffs: Array.isArray(character.mindscape) ? character.mindscape : [],
    })),
  )
  for (const conflict of inspection.conflicts) addConflict(conflicts, conflict)
  const state = inspection.state

  const characterChecks = []
  const characterUpdates = []
  for (const character of characters) {
    if (!Array.isArray(character.mindscape) || !character.raw?.mindscapeBuffs) continue
    let converted
    let rawConverted
    try {
      converted = convertCharacterMindscapeBuffs(character.mindscape)
      rawConverted = convertCharacterMindscapeBuffs(character.raw.mindscapeBuffs)
    } catch (error) {
      addConflict(conflicts, `角色影画转换失败：${character.id} ${error?.message ?? error}`)
      continue
    }
    const nextMindscape = converted.mindscapeBuffs
    const nextRaw = { ...character.raw, mindscapeBuffs: rawConverted.mindscapeBuffs }
    if (!sameCanonical(nextMindscape, nextRaw.mindscapeBuffs)) {
      addConflict(conflicts, `迁移后 raw_json 镜像与列不一致：${character.id}`)
    }
    if (state === 'before' && !converted.changed) {
      addConflict(conflicts, `迁移前角色未检出需清理的旧效果：${character.id}`)
    }
    if (state === 'after' && converted.changed) {
      addConflict(conflicts, `迁移后角色仍检出旧效果：${character.id}`)
    }
    const changed =
      !sameCanonical(nextMindscape, character.mindscape) ||
      !sameCanonical(nextRaw, character.raw)
    characterChecks.push({
      id: character.id,
      changed,
      removedEffects: converted.removedEffects,
      extendedConditions: converted.extendedConditions,
    })
    if (changed) {
      characterUpdates.push({ id: character.id, after: { mindscape_buffs: nextMindscape, raw_json: nextRaw } })
    }
  }
  if (state === 'after' && skillsToInsert.length > 0) {
    addConflict(conflicts, `旧效果已清理但缺少 ${skillsToInsert.length} 个新招式，无法判定为已迁移`)
  }

  const alreadyMigrated =
    state === 'after' &&
    skillsToInsert.length === 0 &&
    characterUpdates.length === 0 &&
    conflicts.length === 0
  return {
    state,
    conflicts,
    alreadyMigrated,
    skillsToInsert,
    existingTargets,
    characterUpdates,
    summary: {
      skillsToInsert: skillsToInsert.length,
      skillsExisting: existingTargets.length,
      charactersToUpdate: characterUpdates.length,
      legacyEffectsToRemove: inspection.retiredEffects.length,
      legacyEffectCopiesToRemove: inspection.retiredEffects.length * 2,
      staggerConditionsToExtend: state === 'before' && !inspection.staggerFloor.extended ? 1 : 0,
    },
    report: {
      sourceChecks,
      skillChecks,
      characterChecks,
      legacyEffects: inspection.retiredEffects,
      staggerFloorCondition: {
        effectId: STAGGER_FLOOR_EFFECT_ID,
        agentId: STAGGER_FLOOR_EFFECT.agentId,
        damageTypesBefore: inspection.staggerFloor.damageTypesBefore,
        damageTypesAfter: inspection.staggerFloor.damageTypesAfter,
      },
    },
  }
}

function computeBackupSha256(backup) {
  const payload = { ...backup }
  delete payload.sha256
  return sha256(canonicalize(payload))
}

function loadBackupFile(backupPath) {
  const absolute = resolvePath(backupPath)
  if (!existsSync(absolute)) {
    throw new AdditionalDamageDatabaseError(`备份文件不存在：${absolute}`, 'BACKUP_MISSING')
  }
  let backup
  try {
    backup = JSON.parse(readFileSync(absolute, 'utf8'))
  } catch (error) {
    throw new AdditionalDamageDatabaseError(`备份文件无法解析：${absolute}`, 'BACKUP_INVALID', String(error))
  }
  if (backup?.kind !== 'zzz-hp-additional-damage-db-backup') {
    throw new AdditionalDamageDatabaseError(`不是本工具的备份文件：${absolute}`, 'BACKUP_INVALID')
  }
  if (typeof backup.sha256 !== 'string' || backup.sha256.length !== 64) {
    throw new AdditionalDamageDatabaseError(`备份缺少 SHA-256：${absolute}`, 'BACKUP_INVALID')
  }
  const actual = computeBackupSha256(backup)
  if (actual !== backup.sha256) {
    throw new AdditionalDamageDatabaseError(
      `备份 SHA-256 不符：${absolute} 期望 ${backup.sha256}，实际 ${actual}`,
      'BACKUP_HASH_MISMATCH',
    )
  }
  for (const key of ['characterRows', 'targetSkillsBefore', 'postCharacters', 'createdSkillIds']) {
    if (!Array.isArray(backup[key])) {
      throw new AdditionalDamageDatabaseError(`备份缺少 ${key}：${absolute}`, 'BACKUP_INVALID')
    }
  }
  return { backup, path: absolute }
}

function writeBackupFile(backupPath, backup) {
  const absolute = resolvePath(backupPath)
  mkdirSync(dirname(absolute), { recursive: true })
  const payload = { ...backup, sha256: computeBackupSha256(backup) }
  const text = `${JSON.stringify(payload, null, 2)}\n`
  writeFileSync(absolute, text, 'utf8')
  const fd = openSync(absolute, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  const reread = loadBackupFile(absolute)
  if (reread.backup.sha256 !== payload.sha256) {
    throw new AdditionalDamageDatabaseError(`备份回读校验失败：${absolute}`, 'BACKUP_HASH_MISMATCH')
  }
  return { backup: reread.backup, path: absolute }
}

function buildBackupPayload(database, state, plan) {
  return {
    kind: 'zzz-hp-additional-damage-db-backup',
    schemaVersion: 1,
    database,
    createdAt: new Date().toISOString(),
    affectedCharacterIds: [...AFFECTED_CHARACTER_IDS],
    legacyEffectIds: [...LEGACY_ADDITIONAL_DAMAGE_EFFECT_IDS],
    targetSkillIds: [...TARGET_SKILL_IDS],
    createdSkillIds: plan.skillsToInsert.map((row) => String(row.id)),
    characterRows: state.characterRows.map(toJsonSafe),
    targetSkillsBefore: state.targetSkillRows.map(toJsonSafe),
    postCharacters: plan.characterUpdates.map((update) => ({
      id: update.id,
      mindscape_buffs: toJsonSafe(update.after.mindscape_buffs),
      raw_json: toJsonSafe(update.after.raw_json),
    })),
    note: '回退按 id 恢复 mindscape_buffs/raw_json，并仅删除 createdSkillIds 中定义精确匹配的新增招式',
  }
}

function comparableCharacterRow(row) {
  return {
    id: String(row.id),
    mindscape_buffs: toJsonSafe(parseJsonColumn(row.mindscape_buffs)),
    raw_json: toJsonSafe(parseJsonColumn(row.raw_json)),
  }
}

function comparableSkillRow(row) {
  const out = {}
  for (const column of SKILL_WRITE_COLUMNS) {
    out[column] = column === 'skill_types' ? parseJsonColumn(row[column]) ?? [] : toJsonSafe(row[column])
  }
  return out
}

function assertBackupMatchesLiveState(backup, state, database) {
  if (backup.database !== database) {
    throw new AdditionalDamageDatabaseError(
      `备份库名不符：${backup.database} ≠ ${database}`,
      'BACKUP_DATABASE_MISMATCH',
    )
  }
  const currentCharacters = state.characterRows.map(comparableCharacterRow)
  const backupCharacters = backup.characterRows.map(comparableCharacterRow)
  if (!sameCanonical(backupCharacters, currentCharacters)) {
    throw new AdditionalDamageDatabaseError(
      '备份中的角色影画字段与当前库不一致，拒绝覆盖第一份备份',
      'BACKUP_STATE_MISMATCH',
    )
  }
  const currentTargets = state.targetSkillRows.map(comparableSkillRow)
  const backupTargets = backup.targetSkillsBefore.map(comparableSkillRow)
  if (!sameCanonical(backupTargets, currentTargets)) {
    throw new AdditionalDamageDatabaseError(
      '备份中的新招式行与当前库不一致，拒绝覆盖第一份备份',
      'BACKUP_STATE_MISMATCH',
    )
  }
}

function defaultBackupPath(database) {
  const safeDatabase = String(database).replace(/[^A-Za-z0-9_.-]/g, '_')
  return join(BACKEND_DIR, 'migration-backups', 'additional-damage-db', `${safeDatabase}.json`)
}

async function assertDatabaseIdentity(connection, requestedDatabase) {
  const [[databaseRow]] = await connection.query('SELECT DATABASE() AS name')
  const actual = databaseRow?.name ?? null
  if (actual !== requestedDatabase) {
    throw new AdditionalDamageDatabaseError(
      `连接库与 --database 不符：实际 ${actual ?? 'NULL'}，请求 ${requestedDatabase}`,
      'DATABASE_MISMATCH',
    )
  }
  const [tableRows] = await connection.query(
    `SELECT TABLE_NAME AS tableName, ENGINE AS engine
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?)`,
    [CHARACTER_TABLE, SKILL_TABLE],
  )
  const tableByName = new Map(tableRows.map((row) => [String(row.tableName), row]))
  for (const table of [CHARACTER_TABLE, SKILL_TABLE]) {
    const row = tableByName.get(table)
    if (!row) {
      throw new AdditionalDamageDatabaseError(`目标库缺少表：${table}`, 'SCHEMA_MISMATCH')
    }
    if (String(row.engine).toLowerCase() !== 'innodb') {
      throw new AdditionalDamageDatabaseError(`目标表不是 InnoDB：${table}`, 'SCHEMA_MISMATCH')
    }
  }
  const [columnRows] = await connection.query(
    `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?)`,
    [CHARACTER_TABLE, SKILL_TABLE],
  )
  const columnsByTable = new Map()
  for (const row of columnRows) {
    const table = String(row.tableName)
    if (!columnsByTable.has(table)) columnsByTable.set(table, new Set())
    columnsByTable.get(table).add(String(row.columnName))
  }
  const required = [
    [CHARACTER_TABLE, ['id', 'mindscape_buffs', 'raw_json']],
    [SKILL_TABLE, SKILL_WRITE_COLUMNS],
  ]
  for (const [table, columns] of required) {
    const present = columnsByTable.get(table) ?? new Set()
    const missing = columns.filter((column) => !present.has(column))
    if (missing.length > 0) {
      throw new AdditionalDamageDatabaseError(
        `目标表缺少列：${table}.${missing.join('、')}`,
        'SCHEMA_MISMATCH',
      )
    }
  }
  return {
    database: actual,
    tables: [CHARACTER_TABLE, SKILL_TABLE],
    columns: {
      [CHARACTER_TABLE]: [...(columnsByTable.get(CHARACTER_TABLE) ?? [])],
      [SKILL_TABLE]: [...(columnsByTable.get(SKILL_TABLE) ?? [])],
    },
  }
}

async function loadDatabaseState(connection, { forUpdate = false } = {}) {
  const skillIds = [...SOURCE_SKILL_IDS, ...TARGET_SKILL_IDS]
  const lock = forUpdate ? ' FOR UPDATE' : ''
  const [skillRows] = await connection.query(
    `SELECT * FROM \`${SKILL_TABLE}\` WHERE id IN (${skillIds.map(() => '?').join(', ')}) ORDER BY id${lock}`,
    skillIds,
  )
  const [characterRows] = await connection.query(
    `SELECT * FROM \`${CHARACTER_TABLE}\` WHERE id IN (${AFFECTED_CHARACTER_IDS.map(() => '?').join(', ')}) ORDER BY id${lock}`,
    [...AFFECTED_CHARACTER_IDS],
  )
  const sourceSet = new Set(SOURCE_SKILL_IDS)
  const targetSet = new Set(TARGET_SKILL_IDS)
  return {
    skillRows,
    sourceSkillRows: skillRows.filter((row) => sourceSet.has(String(row.id))),
    targetSkillRows: skillRows.filter((row) => targetSet.has(String(row.id))),
    characterRows,
  }
}

function planFromState(state) {
  return buildAdditionalDamageDatabasePlan({
    sourceSkillRows: state.sourceSkillRows,
    targetSkillRows: state.targetSkillRows,
    characterRows: state.characterRows,
  })
}

function throwIfConflicts(plan) {
  if (plan.conflicts.length > 0) {
    throw new AdditionalDamageDatabaseError(
      `前置值核对失败（${plan.conflicts.length} 项），未写入`,
      'PRECONDITION_CONFLICT',
      plan.conflicts,
    )
  }
}

function insertSkillRow(connection, row) {
  const columns = SKILL_WRITE_COLUMNS
  return connection.query(
    `INSERT INTO \`${SKILL_TABLE}\` (${columns.map((column) => `\`${column}\``).join(', ')})
     VALUES (${columns.map(() => '?').join(', ')})`,
    columns.map((column) => row[column]),
  )
}

function updateCharacterRow(connection, id, mindscapeBuffs, rawJson) {
  return connection.query(
    `UPDATE \`${CHARACTER_TABLE}\`
        SET mindscape_buffs = ?, raw_json = ?
      WHERE id = ?`,
    [JSON.stringify(mindscapeBuffs), JSON.stringify(rawJson), id],
  )
}

async function applyDatabaseMigration(connection, { database, backupPath }) {
  await connection.beginTransaction()
  try {
    const state = await loadDatabaseState(connection, { forUpdate: true })
    const plan = planFromState(state)
    throwIfConflicts(plan)
    if (plan.alreadyMigrated) {
      await connection.rollback()
      return {
        committed: false,
        skipped: '无需迁移（新招式已存在且旧效果已清理）',
        plan: summarizePlan(plan),
        backup: null,
      }
    }

    const finalBackupPath = backupPath
      ? resolvePath(backupPath)
      : defaultBackupPath(database)
    const payload = buildBackupPayload(database, state, plan)
    let backupInfo
    if (existsSync(finalBackupPath)) {
      const loaded = loadBackupFile(finalBackupPath)
      assertBackupMatchesLiveState(loaded.backup, state, database)
      backupInfo = loaded
    } else {
      backupInfo = writeBackupFile(finalBackupPath, payload)
    }

    for (const row of plan.skillsToInsert) {
      await insertSkillRow(connection, row)
    }
    for (const update of plan.characterUpdates) {
      const [outcome] = await updateCharacterRow(
        connection,
        update.id,
        update.after.mindscape_buffs,
        update.after.raw_json,
      )
      if (outcome.affectedRows !== 1) {
        throw new AdditionalDamageDatabaseError(
          `角色行更新数异常：${update.id} affectedRows=${outcome.affectedRows}`,
          'WRITE_ROW_COUNT_MISMATCH',
        )
      }
    }

    const afterState = await loadDatabaseState(connection)
    const afterPlan = planFromState(afterState)
    if (!afterPlan.alreadyMigrated || afterPlan.conflicts.length > 0) {
      throw new AdditionalDamageDatabaseError(
        `提交前回读未达到迁移后状态：${afterPlan.conflicts.join('；') || afterPlan.state}`,
        'POST_WRITE_VERIFY_FAILED',
      )
    }
    await connection.commit()

    let postCommitVerified = false
    let postCommitError = null
    try {
      const readBackState = await loadDatabaseState(connection)
      const readBackPlan = planFromState(readBackState)
      postCommitVerified = readBackPlan.alreadyMigrated && readBackPlan.conflicts.length === 0
    } catch (error) {
      postCommitError = String(error?.message ?? error)
    }
    return {
      committed: true,
      insertedSkills: plan.skillsToInsert.map((row) => String(row.id)),
      updatedCharacters: plan.characterUpdates.map((item) => item.id),
      retainedTargetSkills: plan.existingTargets.map((row) => String(row.id)),
      backup: { path: backupInfo.path, sha256: backupInfo.backup.sha256 },
      postCommitVerified,
      postCommitError,
      plan: summarizePlan(plan),
    }
  } catch (error) {
    try {
      await connection.rollback()
    } catch {
      // 连接已断时 InnoDB 会自行回滚；保留原始错误。
    }
    throw error
  }
}

function summarizePlan(plan) {
  return { state: plan.state, summary: plan.summary, ...plan.report, conflicts: plan.conflicts }
}

async function rollbackDatabaseMigration(connection, { database, backupPath }) {
  const { backup, path } = loadBackupFile(backupPath)
  if (backup.database !== database) {
    throw new AdditionalDamageDatabaseError(
      `备份库名不符：${backup.database} ≠ ${database}`,
      'BACKUP_DATABASE_MISMATCH',
    )
  }
  const createdIds = new Set(backup.createdSkillIds.map(String))
  const beforeTargetIds = new Set(backup.targetSkillsBefore.map((row) => String(row.id)))
  const postByCharacterId = new Map(backup.postCharacters.map((item) => [String(item.id), item]))

  await connection.beginTransaction()
  try {
    const state = await loadDatabaseState(connection, { forUpdate: true })
    const targetById = new Map(state.targetSkillRows.map((row) => [String(row.id), row]))
    const characterById = new Map(state.characterRows.map((row) => [String(row.id), row]))
    const conflicts = []
    const deleteIds = []
    const retainedTargetIds = []
    const alreadyRolledBackTargets = []

    for (const item of EXPECTED_SKILLS) {
      const id = item.definition.id
      const row = targetById.get(id)
      if (row) {
        const mismatch = findSkillColumnMismatch(row, item)
        if (mismatch) {
          addConflict(conflicts, `回退目标定义不一致，拒绝删除：${id} 列 ${mismatch}`)
          continue
        }
        if (createdIds.has(id)) deleteIds.push(id)
        else retainedTargetIds.push(id)
        continue
      }
      if (createdIds.has(id)) alreadyRolledBackTargets.push(id)
      else if (beforeTargetIds.has(id)) {
        addConflict(conflicts, `迁移前已存在的新招式当前缺失：${id}`)
      }
    }

    const restores = []
    const alreadyOriginalCharacters = []
    for (const originalRow of backup.characterRows) {
      const id = String(originalRow.id)
      const current = characterById.get(id)
      if (!current) {
        addConflict(conflicts, `回退缺少受影响角色行：${id}`)
        continue
      }
      const originalMindscape = parseJsonColumn(originalRow.mindscape_buffs)
      const originalRaw = parseJsonColumn(originalRow.raw_json)
      const currentMindscape = parseJsonColumn(current.mindscape_buffs)
      const currentRaw = parseJsonColumn(current.raw_json)
      if (!Array.isArray(originalMindscape) || !originalRaw || typeof originalRaw !== 'object') {
        addConflict(conflicts, `备份角色行格式无效：${id}`)
        continue
      }
      if (sameCanonical(currentMindscape, originalMindscape) && sameCanonical(currentRaw, originalRaw)) {
        alreadyOriginalCharacters.push(id)
        continue
      }
      const post = postByCharacterId.get(id)
      if (!post) {
        addConflict(conflicts, `备份缺少角色 ${id} 的迁移后镜像，拒绝覆盖`)
        continue
      }
      const isPostState =
        sameCanonical(currentMindscape, post.mindscape_buffs) &&
        sameCanonical(currentRaw, post.raw_json)
      if (!isPostState) {
        addConflict(
          conflicts,
          `角色 ${id} 当前 mindscape_buffs/raw_json 既不是迁移后状态也不是原值，拒绝覆盖`,
        )
        continue
      }
      restores.push({ id, originalMindscape, originalRaw })
    }

    if (conflicts.length > 0) throwIfConflicts({ conflicts })
    if (deleteIds.length === 0 && restores.length === 0) {
      await connection.rollback()
      return {
        committed: false,
        skipped: '无需回退（新增招式已不存在且角色行已是原值）',
        backup: { path, sha256: backup.sha256 },
        alreadyOriginalCharacters,
        alreadyRolledBackTargets,
      }
    }

    for (const id of deleteIds) {
      const [outcome] = await connection.query(
        `DELETE FROM \`${SKILL_TABLE}\` WHERE id = ?`,
        [id],
      )
      if (outcome.affectedRows !== 1) {
        throw new AdditionalDamageDatabaseError(
          `回退删除行数异常：${id} affectedRows=${outcome.affectedRows}`,
          'WRITE_ROW_COUNT_MISMATCH',
        )
      }
    }
    for (const restore of restores) {
      const [outcome] = await updateCharacterRow(
        connection,
        restore.id,
        restore.originalMindscape,
        restore.originalRaw,
      )
      if (outcome.affectedRows !== 1) {
        throw new AdditionalDamageDatabaseError(
          `回退角色更新数异常：${restore.id} affectedRows=${outcome.affectedRows}`,
          'WRITE_ROW_COUNT_MISMATCH',
        )
      }
    }

    const afterState = await loadDatabaseState(connection)
    const remainingTargets = afterState.targetSkillRows.filter((row) => createdIds.has(String(row.id)))
    if (remainingTargets.length > 0) {
      throw new AdditionalDamageDatabaseError(
        `回退后仍存在本次新增招式：${remainingTargets.map((row) => row.id).join('、')}`,
        'ROLLBACK_VERIFY_FAILED',
      )
    }
    const afterCharacters = new Map(afterState.characterRows.map((row) => [String(row.id), row]))
    for (const originalRow of backup.characterRows) {
      const current = afterCharacters.get(String(originalRow.id))
      if (!current) {
        throw new AdditionalDamageDatabaseError(`回退后缺少角色行：${originalRow.id}`, 'ROLLBACK_VERIFY_FAILED')
      }
      if (
        !sameCanonical(
          parseJsonColumn(current.mindscape_buffs),
          parseJsonColumn(originalRow.mindscape_buffs),
        ) ||
        !sameCanonical(parseJsonColumn(current.raw_json), parseJsonColumn(originalRow.raw_json))
      ) {
        throw new AdditionalDamageDatabaseError(
          `回退后角色字段未恢复原值：${originalRow.id}`,
          'ROLLBACK_VERIFY_FAILED',
        )
      }
    }
    const afterPlan = planFromState(afterState)
    if (afterPlan.state !== 'before' || afterPlan.conflicts.length > 0) {
      throw new AdditionalDamageDatabaseError(
        `回退后未恢复到迁移前状态：${afterPlan.conflicts.join('；') || afterPlan.state}`,
        'ROLLBACK_VERIFY_FAILED',
      )
    }
    await connection.commit()
    return {
      committed: true,
      deletedSkills: deleteIds,
      restoredCharacters: restores.map((item) => item.id),
      retainedTargetSkills: retainedTargetIds,
      alreadyRolledBackTargets,
      alreadyOriginalCharacters,
      backup: { path, sha256: backup.sha256 },
      postCommitState: afterPlan.state,
    }
  } catch (error) {
    try {
      await connection.rollback()
    } catch {
      // 连接已断时 InnoDB 会自行回滚。
    }
    throw error
  }
}

function readOption(name) {
  const args = process.argv.slice(2)
  const index = args.indexOf(name)
  if (index !== -1) return args[index + 1] ?? null
  const prefixed = args.find((arg) => arg.startsWith(`${name}=`))
  return prefixed ? prefixed.slice(name.length + 1) : null
}

function printUsage() {
  console.log(
    [
      '用法：node scripts/migrate-additional-damage-db.mjs --database <库名> [--mode <模式>] [选项]',
      '',
      '  --database <库名>       明确指定目标库；缺省不连接、不写入',
      '  --mode <模式>           dry-run（默认，只读预演）/ apply / rollback / verify-backup',
      '  --backup <文件>         apply 时可指定备份输出；rollback 时必须指定本工具生成的备份',
      '  --report <文件>         把完整报告写成 JSON',
      '  --allow-live-database   允许对 zzz 库执行 apply/rollback（默认拒绝）',
      '  --help                  打印本说明',
      '',
      '示例：',
      '  node scripts/migrate-additional-damage-db.mjs --database zzz_t38_drill',
      '  node scripts/migrate-additional-damage-db.mjs --database zzz_t38_drill --mode apply',
      '  node scripts/migrate-additional-damage-db.mjs --database zzz_t38_drill --mode rollback \\',
      '    --backup migration-backups/additional-damage-db/zzz_t38_drill.json',
      '  node scripts/migrate-additional-damage-db.mjs --mode verify-backup \\',
      '    --backup migration-backups/additional-damage-db/zzz_t38_drill.json',
      '',
      '备份校验：脚本写入后立即回读并比对 SHA-256；可用 --mode verify-backup 复核，',
      '或 Get-FileHash <备份> -Algorithm SHA256 与报告中的 backup.sha256 对照。',
      '',
      '连接参数沿用 zzz-hp-backend/.env 的 DB_HOST/DB_PORT/DB_USER/DB_PASSWORD，',
      '库名只取自 --database，并与 SELECT DATABASE() 复核。',
    ].join('\n'),
  )
}

function parseMode() {
  const mode = readOption('--mode') ?? 'dry-run'
  if (!['dry-run', 'apply', 'rollback', 'verify-backup'].includes(mode)) {
    throw new AdditionalDamageDatabaseError(`未知模式：${mode}`, 'ARGUMENT_INVALID')
  }
  return mode
}

function assertDatabaseName(database) {
  if (!database || !/^[A-Za-z0-9_-]+$/.test(database)) {
    throw new AdditionalDamageDatabaseError(
      '必须用 --database 明确指定合法库名（字母、数字、下划线、连字符）',
      'DATABASE_REQUIRED',
    )
  }
}

async function runDryRun(connection, database) {
  const state = await loadDatabaseState(connection)
  const plan = planFromState(state)
  return {
    mode: 'dry-run',
    database,
    wouldWrite: plan.conflicts.length === 0 && !plan.alreadyMigrated,
    alreadyMigrated: plan.alreadyMigrated,
    plan: summarizePlan(plan),
  }
}

async function runVerifyBackup(backupPath) {
  const { backup, path } = loadBackupFile(backupPath)
  return {
    mode: 'verify-backup',
    valid: true,
    backup: {
      path,
      sha256: backup.sha256,
      database: backup.database,
      createdAt: backup.createdAt,
      createdSkillIds: backup.createdSkillIds,
      targetSkillsBefore: backup.targetSkillsBefore.length,
      characterRows: backup.characterRows.length,
      postCharacters: backup.postCharacters.length,
    },
  }
}

function writeReport(reportPath, report) {
  if (!reportPath) return null
  const absolute = resolvePath(reportPath)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return absolute
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    printUsage()
    return 0
  }
  const mode = parseMode()
  const backupPathOption = readOption('--backup')
  if (mode === 'verify-backup') {
    if (!backupPathOption) {
      throw new AdditionalDamageDatabaseError('verify-backup 需要 --backup <文件>', 'ARGUMENT_INVALID')
    }
    const report = await runVerifyBackup(backupPathOption)
    const reportPath = writeReport(readOption('--report'), report)
    console.log(JSON.stringify({ ...report, reportPath }, null, 2))
    return 0
  }

  const database = readOption('--database')
  assertDatabaseName(database)
  if (mode === 'rollback' && !backupPathOption) {
    throw new AdditionalDamageDatabaseError('rollback 需要 --backup <文件>', 'ARGUMENT_INVALID')
  }
  if (mode !== 'dry-run' && LIVE_DATABASE_NAMES.has(database) && !args.includes('--allow-live-database')) {
    throw new AdditionalDamageDatabaseError(
      `拒绝对现用库 ${database} 执行 ${mode}；如确需执行请显式加 --allow-live-database`,
      'LIVE_DATABASE_REFUSED',
    )
  }

  dotenv.config({ path: join(BACKEND_DIR, '.env') })
  process.env.DB_NAME = database
  const { default: pool } = await import('../src/config/db.js')
  let connection
  let report
  try {
    connection = await pool.getConnection()
    const identity = await assertDatabaseIdentity(connection, database)
    const common = {
      database,
      identity: { database: identity.database, tables: identity.tables },
      startedAt: new Date().toISOString(),
      targetSkillIds: [...TARGET_SKILL_IDS],
      affectedCharacterIds: [...AFFECTED_CHARACTER_IDS],
    }
    if (mode === 'dry-run') {
      report = { ...common, ...(await runDryRun(connection, database)) }
    } else if (mode === 'apply') {
      report = {
        ...common,
        mode: 'apply',
        result: await applyDatabaseMigration(connection, {
          database,
          backupPath: backupPathOption,
        }),
      }
    } else {
      report = {
        ...common,
        mode: 'rollback',
        result: await rollbackDatabaseMigration(connection, { database, backupPath: backupPathOption }),
      }
    }
  } finally {
    connection?.release()
    await pool.end()
  }
  report.finishedAt = new Date().toISOString()
  const reportPath = writeReport(readOption('--report'), report)
  console.log(JSON.stringify({ ...report, reportPath }, null, 2))
  if (mode === 'dry-run' && report.plan?.conflicts?.length > 0) return 1
  return 0
}

const invokedDirectly =
  process.argv[1] != null && resolvePath(process.argv[1]) === resolvePath(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      if (error instanceof AdditionalDamageDatabaseError) {
        console.error(`失败（${error.code}）：${error.message}`)
        if (Array.isArray(error.details) && error.details.length > 0) {
          for (const detail of error.details) console.error(`  - ${detail}`)
        }
      } else {
        console.error(error)
      }
      process.exitCode = 1
    })
}
