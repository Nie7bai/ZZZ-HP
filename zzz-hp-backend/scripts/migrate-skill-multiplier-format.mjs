/**
 * 招式倍率格式一次性迁移（部署者用）。
 *
 * 用途：把 `calculator_skills` 里还没写成现行倍率格式的存量行改成现行格式，
 * 让新版本接口不再返回 503 `SKILL_MIGRATION_REQUIRED`
 *（前端提示「招式库有 N 条未切换的旧记录…，需要执行一次性迁移后才能读取」）。
 *
 * 脚本独立实现迁移口径：转换逻辑在 `migrate-skill-multiplier-conversion.mjs`，
 * 数据库连接、列检查和行映射均在本脚本内，不导入主程序源码。
 * 同一套迁移口径已用真实存量数据及完整事务测试验证。
 *
 * 只写 Spec §5 定义的倍率列，不动 name / 归属 / 克隆关系 / 版本 / 其他分区：
 *   multiplier_mode, multiplier_talent_level_key, multiplier_correction_percent,
 *   is_polar_disorder, base_mult（事件模式归零）, intrinsic_multipliers（收成决算对象）,
 *   damage_percentage / damage_percentage_growth（仅成长行）。
 *
 * 幂等：已是现行格式的行 0 变更，重复执行安全；无旧行时 `--write` 也不会写任何一行。
 *
 * 用法：
 *   node scripts/migrate-skill-multiplier-format.mjs              # 预检，不写库（默认）
 *   node scripts/migrate-skill-multiplier-format.mjs --write      # 备份后写入并回读校验
 *
 * 选项：
 *   --write                 真正写库；缺省只预检
 *   --backup-dir=<dir>      备份目录，默认 `zzz-hp-backend/migration-backups`
 *   --report=<file>         把完整报告写成 JSON
 *   --expect=<file>         可选：与给定候选快照（`export-calculator-buffs` 导出格式）逐条对拍
 *   --help                  打印本说明
 *
 * 退出码：0 = 成功（含「无需迁移」）；1 = 失败（有拒绝行、校验失败、连接或写入错误）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import mysql from 'mysql2/promise'
import dotenv from 'dotenv'

import { resolveSkillConversion } from './migrate-skill-multiplier-conversion.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

const BACKEND_DIR = resolvePath(__dirname, '..')
dotenv.config({ path: join(BACKEND_DIR, '.env') })
const TABLE = 'calculator_skills'

/** 本脚本会写回的列；其余列一律不动。 */
export const TARGET_COLUMNS = Object.freeze([
  'multiplier_mode',
  'multiplier_talent_level_key',
  'multiplier_correction_percent',
  'is_polar_disorder',
  'base_mult',
  'intrinsic_multipliers',
  'damage_percentage',
  'damage_percentage_growth',
])

/** 倍率定义字段：缺列在库里是 SQL NULL，转换前按「未出现」处理。 */
const MULTIPLIER_DEFINITION_KEYS = Object.freeze([
  'multiplierMode',
  'multiplierTalentLevelKey',
  'multiplierCorrectionPercent',
  'isPolarDisorder',
])

function parseJson(raw) {
  if (raw == null || raw === '') return null
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(String(raw))
  } catch {
    return null
  }
}

/**
 * 目标列取值：只包含本次要写回现行格式的字段。
 *
 * @param {{ skill: Record<string, any> }} result `resolveSkillConversion` 的接受结果
 */
export function buildTargetColumns(result) {
  const skill = result.skill
  const intrinsic =
    skill.intrinsicMultipliers && typeof skill.intrinsicMultipliers === 'object'
      ? skill.intrinsicMultipliers
      : null
  const isGrowth = skill.multiplierMode === 'growth'
  return {
    multiplier_mode: skill.multiplierMode,
    multiplier_talent_level_key: isGrowth ? (skill.multiplierTalentLevelKey ?? null) : null,
    multiplier_correction_percent: Number(skill.multiplierCorrectionPercent),
    is_polar_disorder: skill.isPolarDisorder === true ? 1 : 0,
    base_mult: Number(skill.baseMult ?? 0),
    intrinsic_multipliers: intrinsic ? JSON.stringify(intrinsic) : null,
    damage_percentage:
      isGrowth && Number.isFinite(Number(skill.damagePercentage))
        ? Number(skill.damagePercentage)
        : null,
    damage_percentage_growth:
      isGrowth && Number.isFinite(Number(skill.damagePercentageGrowth))
        ? Number(skill.damagePercentageGrowth)
        : null,
  }
}

/** 列值等价判定：模式/天赋键按字符串比，决算对象按解析后的键值比，其余按数值比。 */
export function sameColumnValue(column, left, right) {
  if (column === 'intrinsic_multipliers') {
    const normalize = (value) => {
      const parsed = parseJson(value)
      if (!parsed || typeof parsed !== 'object') return null
      const keys = Object.keys(parsed).sort()
      return JSON.stringify({ keys, values: keys.map((key) => Number(parsed[key])) })
    }
    return normalize(left) === normalize(right)
  }
  if (left == null && right == null) return true
  if (left == null || right == null) return false
  if (column === 'multiplier_mode' || column === 'multiplier_talent_level_key') {
    return String(left) === String(right)
  }
  return Number(left) === Number(right)
}

const TALENT_LEVEL_KEYS = new Set(['basic', 'dodge', 'assist', 'special', 'chainUltimate'])

function readNumber(value, fallback) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : fallback
}

function readOptionalNumber(value) {
  if (value == null || value === '') return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

function parseSkillTypes(raw) {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

/** 本脚本独立实现旧行判断，不导入主程序。 */
export function findLegacySkillFields(row, doc = rowToSkillDocument(row)) {
  const fields = []
  if (!['fixed', 'growth', 'event'].includes(String(row.multiplier_mode ?? ''))) {
    fields.push('multiplier_mode')
  }
  if (row.multiplier_correction_percent == null) fields.push('multiplier_correction_percent')
  if (row.is_polar_disorder == null) fields.push('is_polar_disorder')
  if (row.base_mult_factor != null && Number(row.base_mult_factor) !== 100) {
    fields.push('baseMultFactor')
  }
  for (const field of [
    'directDmgMult', 'anomalyReleaseMult', 'disorderMult',
    'directDmgMultFactor', 'anomalyReleaseMultFactor', 'disorderMultFactor',
  ]) {
    if (Object.hasOwn(doc.intrinsicMultipliers ?? {}, field)) {
      fields.push(`intrinsicMultipliers.${field}`)
    }
  }
  return fields
}

/** 只读取转换需要的字段，其他数据库列原样保留。 */
export function rowToSkillDocument(row) {
  const intrinsic = parseJson(row.intrinsic_multipliers)
  const talentKey = String(row.multiplier_talent_level_key ?? '').trim()
  return {
    id: String(row.id),
    agentId: String(row.agent_id ?? ''),
    name: String(row.name ?? ''),
    source: 'preset',
    damageType: String(row.damage_type ?? 'direct'),
    skillTypes: parseSkillTypes(row.skill_types),
    baseMult: readNumber(row.base_mult, 0),
    settlementMult: readNumber(row.settlement_mult, 0),
    ...(intrinsic && typeof intrinsic === 'object' && !Array.isArray(intrinsic)
      ? { intrinsicMultipliers: intrinsic }
      : {}),
    multSource: String(row.mult_source ?? '').trim() === 'nanoka' ? 'nanoka' : null,
    ...(readOptionalNumber(row.damage_percentage) != null
      ? { damagePercentage: readOptionalNumber(row.damage_percentage) }
      : {}),
    ...(readOptionalNumber(row.damage_percentage_growth) != null
      ? { damagePercentageGrowth: readOptionalNumber(row.damage_percentage_growth) }
      : {}),
    element: String(row.element ?? ''),
    ownerGroupId: row.owner_group_id || null,
    note: String(row.note ?? '').trim(),
    creationSource: row.creation_source || undefined,
    clonedFromSkillId: row.cloned_from_skill_id || null,
    multiplierMode: ['fixed', 'growth', 'event'].includes(String(row.multiplier_mode ?? ''))
      ? String(row.multiplier_mode)
      : null,
    multiplierTalentLevelKey: TALENT_LEVEL_KEYS.has(talentKey) ? talentKey : null,
    multiplierCorrectionPercent: readOptionalNumber(row.multiplier_correction_percent),
    isPolarDisorder: row.is_polar_disorder == null
      ? null
      : Number(row.is_polar_disorder) === 1 || row.is_polar_disorder === true,
    cloneRelationMode: ['none', 'follow', 'snapshot'].includes(String(row.clone_relation_mode ?? ''))
      ? String(row.clone_relation_mode)
      : 'none',
    definitionRevision: row.definition_revision || null,
    cloneSourceRevision: row.clone_source_revision || null,
  }
}

/** 只补迁移所需列；不调用主程序，不创建或导入任何业务数据。 */
export async function ensureMigrationColumns(connection) {
  const addColumn = async (sql) => {
    try {
      await connection.query(sql)
    } catch {
      // 列已存在：重复执行迁移时忽略。
    }
  }
  await addColumn(`ALTER TABLE \`${TABLE}\` ADD COLUMN multiplier_mode VARCHAR(16) NULL`)
  await addColumn(`ALTER TABLE \`${TABLE}\` ADD COLUMN multiplier_talent_level_key VARCHAR(32) NULL`)
  await addColumn(`ALTER TABLE \`${TABLE}\` ADD COLUMN multiplier_correction_percent DOUBLE NULL`)
  await addColumn(`ALTER TABLE \`${TABLE}\` ADD COLUMN is_polar_disorder TINYINT(1) NULL`)
}

/** 与接口相同的旧格式判断条件，但实现独立在脚本内。 */
export function legacyFieldsOf(row) {
  return findLegacySkillFields(row)
}

/**
 * 转换输入文档。
 *
 * 数据库的 SQL NULL 在转换前按「未出现」处理，其余字段保持已验证的映射口径。
 *
 * @param {Record<string, any>} row
 */
export function toConversionDoc(row) {
  const doc = rowToSkillDocument(row)
  for (const key of MULTIPLIER_DEFINITION_KEYS) {
    if (doc[key] == null) delete doc[key]
  }
  return doc
}

/**
 * 规划单行迁移结果。不改数据库，供 CLI 与单元测试共用。
 *
 * @param {Record<string, any>} row `calculator_skills` 的物理行
 */
export function planSkillRow(row) {
  const doc = toConversionDoc(row)
  const before = {}
  for (const column of TARGET_COLUMNS) before[column] = row[column]

  const isLegacy = findLegacySkillFields(row, doc).length > 0
  const result = resolveSkillConversion(doc)
  if (result.status !== 'accepted') {
    return {
      id: String(row.id),
      status: 'rejected',
      isLegacy,
      reasons: result.reasons ?? [],
      target: null,
      changed: {},
      after: row,
    }
  }

  const target = buildTargetColumns(result)
  const changed = {}
  for (const column of TARGET_COLUMNS) {
    if (!sameColumnValue(column, before[column], target[column])) {
      changed[column] = { from: before[column] ?? null, to: target[column] }
    }
  }

  const after = { ...row, ...target }
  const remaining = findLegacySkillFields(after)
  if (remaining.length > 0) {
    return {
      id: String(row.id),
      status: 'rejected',
      isLegacy,
      reasons: remaining.map((field) => ({ field, reason: '迁移后仍为旧格式' })),
      target,
      changed: {},
      after: row,
    }
  }

  // 成长字段被清空说明这一行按固定取值（常见于缺技能等级类别、无法判定为成长）。
  // 口径按 Spec 执行，但要把「丢了哪些字段」显式报出来，不能静默丢数据。
  const droppedGrowthFields = ['damage_percentage', 'damage_percentage_growth'].filter(
    (column) => before[column] != null && target[column] == null,
  )

  return {
    id: String(row.id),
    status: Object.keys(changed).length > 0 ? 'changed' : 'unchanged',
    isLegacy,
    reasons: [],
    droppedGrowthFields,
    target,
    changed,
    after,
  }
}

/**
 * 规划整表迁移。
 *
 * @param {Array<Record<string, any>>} rows
 * @param {{ expectById?: Map<string, Record<string, any>> }} [options]
 */
export function buildMigrationPlan(rows, options = {}) {
  const expectById = options.expectById ?? null
  const report = {
    table: TABLE,
    totalRows: rows.length,
    legacyRows: 0,
    currentRows: 0,
    modeCounts: { fixed: 0, growth: 0, event: 0 },
    changedByColumn: Object.fromEntries(TARGET_COLUMNS.map((column) => [column, 0])),
    rejected: [],
    changedRows: [],
    unchangedRows: 0,
    droppedGrowth: [],
    crossCheck: { enabled: expectById != null, compared: 0, mismatched: [], missing: [] },
  }
  const plan = []

  for (const row of rows) {
    const item = planSkillRow(row)
    if (item.isLegacy) report.legacyRows += 1
    else report.currentRows += 1

    if (item.status === 'rejected') {
      report.rejected.push({ id: item.id, reasons: item.reasons })
      continue
    }
    if (item.status === 'unchanged') {
      report.unchangedRows += 1
      continue
    }

    report.modeCounts[item.target.multiplier_mode] += 1
    for (const [column, change] of Object.entries(item.changed)) {
      report.changedByColumn[column] += 1
      void change
    }
    report.changedRows.push({ id: item.id, changed: item.changed })
    if (item.droppedGrowthFields.length > 0) {
      report.droppedGrowth.push({ id: item.id, fields: item.droppedGrowthFields })
    }
    plan.push({ id: item.id, target: item.target, changed: item.changed })
  }

  if (expectById) {
    for (const item of plan) {
      const expected = expectById.get(item.id)
      if (!expected) {
        report.crossCheck.missing.push(item.id)
        continue
      }
      report.crossCheck.compared += 1
      const mismatched = []
      if (expected.multiplierMode !== item.target.multiplier_mode) mismatched.push('multiplierMode')
      if ((expected.multiplierTalentLevelKey ?? null) !== item.target.multiplier_talent_level_key) {
        mismatched.push('multiplierTalentLevelKey')
      }
      if (Number(expected.multiplierCorrectionPercent) !== item.target.multiplier_correction_percent) {
        mismatched.push('multiplierCorrectionPercent')
      }
      if ((expected.isPolarDisorder === true ? 1 : 0) !== item.target.is_polar_disorder) {
        mismatched.push('isPolarDisorder')
      }
      if (Number(expected.baseMult ?? 0) !== item.target.base_mult) mismatched.push('baseMult')
      const expectedIntrinsic = expected.intrinsicMultipliers
        ? JSON.stringify({ settlementDmgMult: expected.intrinsicMultipliers.settlementDmgMult })
        : null
      if (!sameColumnValue('intrinsic_multipliers', expectedIntrinsic, item.target.intrinsic_multipliers)) {
        mismatched.push('intrinsicMultipliers')
      }
      if (mismatched.length > 0) report.crossCheck.mismatched.push({ id: item.id, fields: mismatched })
    }
  }

  report.summary = {
    totalRows: report.totalRows,
    legacyRows: report.legacyRows,
    currentRows: report.currentRows,
    willUpdate: plan.length,
    unchanged: report.unchangedRows,
    rejected: report.rejected.length,
    modeCounts: report.modeCounts,
    changedByColumn: report.changedByColumn,
    droppedGrowth: report.droppedGrowth.length,
    crossCheckCompared: report.crossCheck.compared,
    crossCheckMismatched: report.crossCheck.mismatched.length,
    crossCheckMissing: report.crossCheck.missing.length,
  }

  return { plan, report }
}

/** 读取候选快照，供 `--expect` 逐条对拍。缺字段或格式不符按空处理。 */
function loadExpectation(file) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  const skills = Array.isArray(parsed?.skills) ? parsed.skills : Array.isArray(parsed) ? parsed : []
  if (skills.length === 0) throw new Error(`候选快照里没有招式数组：${file}`)
  return new Map(skills.map((skill) => [String(skill.id), skill]))
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

/**
 * 写库：单事务内逐行只更新有差异的列，提交前回读全表确认再无旧格式行。
 *
 * @param {import('mysql2/promise').PoolConnection} connection
 * @param {Array<{ id: string, target: Record<string, any>, changed: Record<string, any> }>} plan
 */
async function applyPlan(connection, plan) {
  await connection.beginTransaction()
  try {
    let updated = 0
    for (const item of plan) {
      const columns = Object.keys(item.changed)
      if (columns.length === 0) continue
      const assignments = columns.map((column) => `${column} = ?`).join(', ')
      const values = columns.map((column) => item.target[column])
      const [outcome] = await connection.query(
        `UPDATE \`${TABLE}\` SET ${assignments} WHERE id = ?`,
        [...values, item.id],
      )
      if (outcome.affectedRows !== 1) {
        throw new Error(`更新行数异常：${item.id} affectedRows=${outcome.affectedRows}`)
      }
      updated += 1
    }
    const [verifyRows] = await connection.query(`SELECT * FROM \`${TABLE}\``)
    const stillLegacy = verifyRows.filter((row) => legacyFieldsOf(row).length > 0)
    if (stillLegacy.length > 0) {
      throw new Error(
        `提交前回读仍有旧格式行 ${stillLegacy.length} 条，已回滚：${stillLegacy
          .slice(0, 5)
          .map((row) => row.id)
          .join('、')}`,
      )
    }
    await connection.commit()
    return { committed: true, updated, verifiedRows: verifyRows.length, stillLegacy: 0 }
  } catch (error) {
    await connection.rollback()
    return { committed: false, error: String(error?.message ?? error) }
  }
}

function printUsage() {
  console.log(
    [
      '用法： node scripts/migrate-skill-multiplier-format.mjs [--write] [选项]',
      '',
      '  --write              真正写库；缺省只预检',
      '  --backup-dir=<dir>   备份目录，默认 zzz-hp-backend/migration-backups',
      '  --report=<file>      把完整报告写成 JSON',
      '  --expect=<file>      与候选快照逐条对拍（可选）',
      '  --help               打印本说明',
    ].join('\n'),
  )
}

async function main(argv) {
  if (argv.includes('--help')) {
    printUsage()
    return 0
  }
  const write = argv.includes('--write')
  const reportPath = argv.find((arg) => arg.startsWith('--report='))?.slice('--report='.length)
  const backupDir = resolvePath(
    BACKEND_DIR,
    argv.find((arg) => arg.startsWith('--backup-dir='))?.slice('--backup-dir='.length) ??
      'migration-backups',
  )
  const expectPath = argv.find((arg) => arg.startsWith('--expect='))?.slice('--expect='.length)

  const expectById = expectPath ? loadExpectation(expectPath) : null

  // 脚本独立连接数据库，只补迁移所需列，不导入主程序、不创建业务表。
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
    await ensureMigrationColumns(connection)
    const [rows] = await connection.query(`SELECT * FROM \`${TABLE}\` ORDER BY id`)
    const { plan, report: planned } = buildMigrationPlan(rows, { expectById })
    report = planned
    report.mode = write ? 'write' : 'dry-run'
    report.database = {
      host: process.env.DB_HOST || 'localhost',
      name: process.env.DB_NAME || 'zzz',
    }
    report.plannedAt = new Date().toISOString()

    if (write) {
      if (report.rejected.length > 0) {
        report.writeResult = {
          committed: false,
          error: `存在 ${report.rejected.length} 条拒绝行，未写库；先按报告处理这些行`,
        }
      } else if (plan.length === 0) {
        report.writeResult = { committed: false, error: null, skipped: '无需迁移（已是现行格式）' }
      } else {
        mkdirSync(backupDir, { recursive: true })
        const backupPath = join(backupDir, `calculator-skills-backup-${stamp()}.json`)
        writeFileSync(
          backupPath,
          JSON.stringify(
            {
              table: TABLE,
              exportedAt: new Date().toISOString(),
              totalRows: rows.length,
              note: '迁移前全量行；回退时按 id 写回 TARGET_COLUMNS 中的列即可',
              rows,
            },
            null,
            2,
          ),
          'utf8',
        )
        report.backup = { path: backupPath, rows: rows.length }
        report.writeResult = await applyPlan(connection, plan)
      }
    }
  } finally {
    await connection.end()
  }

  const text = JSON.stringify(report, null, 2)
  if (reportPath) {
    const target = resolvePath(reportPath)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text, 'utf8')
  }
  console.log(
    JSON.stringify(
      {
        mode: report.mode,
        database: report.database,
        summary: report.summary,
        backup: report.backup ?? null,
        writeResult: report.writeResult ?? null,
        rejectedSample: report.rejected.slice(0, 5),
        droppedGrowthSample: report.droppedGrowth.slice(0, 5),
        crossCheckMismatchSample: report.crossCheck.mismatched.slice(0, 5),
        crossCheckMissingSample: report.crossCheck.missing.slice(0, 5),
      },
      null,
      2,
    ),
  )

  if (report.writeResult && report.writeResult.committed === false && report.writeResult.error) {
    console.error(`\n失败：${report.writeResult.error}`)
    return 1
  }
  if (report.rejected.length > 0) {
    console.error(`\n失败：存在 ${report.rejected.length} 条拒绝行，详见 --report 报告`)
    return 1
  }
  if (report.droppedGrowth.length > 0) {
    console.error(
      `\n注意：${report.droppedGrowth.length} 条旧行按固定倍率迁移，成长百分比会被清空` +
        `（缺技能等级类别，无法判定为成长）。确认这些行可以接受后再执行 --write，` +
        `名单见 --report 报告的 droppedGrowth 字段。`,
    )
  }
  if (!write) {
    if (report.summary.legacyRows > 0) {
      console.log(
        `\n预检完成：${report.summary.legacyRows} 条待迁移。确认无误后加 --write 执行（会先写备份）。`,
      )
    } else {
      console.log('\n预检完成：库里没有旧格式行，无需迁移。')
    }
  }
  return 0
}

const invokedDirectly =
  process.argv[1] != null && import.meta.url === pathToFileURL(resolvePath(process.argv[1])).href

if (invokedDirectly) {
  const code = await main(process.argv.slice(2))
  process.exitCode = code
}
