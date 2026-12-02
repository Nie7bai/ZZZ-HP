import { migrateAttributeAnomalyNamingDeep } from '@/utils/attributeAnomalyMigration'
import type {
  Skill,
  SkillDamageType,
  SkillTypeId,
} from '@/types/calculator'
import { mapEventKindToCalc } from '@/utils/damageEvent'
import {
  findIncompatibleSkillMultiplierFields,
  isLegacyFixedZeroSkillDefinition,
  normalizeSkillIntrinsicMultipliers,
  normalizeSkillMultiplierDefinition,
  resolveSkillMultiplierDefinition,
  SKILL_TALENT_LEVEL_KEYS,
  SkillMultiplierValidationError,
} from '@shared/skillDefinition.js'

const CUSTOM_KEY = 'zzz-hp-skill-library-custom'

/**
 * 个人招式存储仍是迁移前旧格式。原字节保持不变，读取方须提示一次性迁移，
 * 不能把旧记录当作可正常计算的数据。
 */
export class CustomSkillMigrationRequiredError extends Error {
  ids: string[]

  constructor(ids: string[]) {
    super(
      ids.length
        ? `个人招式存储有 ${ids.length} 条未切换的旧记录（${ids.join('、')}），需要一次性迁移后才能读取或计算`
        : '个人招式存储仍是迁移前旧格式，需要一次性迁移后才能读取或计算',
    )
    this.name = 'CustomSkillMigrationRequiredError'
    this.ids = ids
  }
}

export function isCustomSkillMigrationRequiredError(
  value: unknown,
): value is CustomSkillMigrationRequiredError {
  return (
    value instanceof CustomSkillMigrationRequiredError ||
    (value instanceof Error && value.name === 'CustomSkillMigrationRequiredError')
  )
}

/** 单条个人招式校验问题：序号、可定位 ID、出错字段与原因（Spec §2.2）。 */
export interface CustomSkillValidationIssue {
  index: number
  id: string
  field: string
  message: string
}

/** 个人招式批次校验失败。调用方据此拒绝写入并保留原存储。 */
export class CustomSkillValidationError extends Error {
  issues: CustomSkillValidationIssue[]

  constructor(issues: CustomSkillValidationIssue[]) {
    super(formatCustomSkillValidationIssues(issues))
    this.name = 'CustomSkillValidationError'
    this.issues = issues
  }
}

export function formatCustomSkillValidationIssues(issues: CustomSkillValidationIssue[]): string {
  return issues
    .map((issue) => {
      const id = issue.id ? `（${issue.id}）` : ''
      return `第 ${issue.index + 1} 条${id}字段 ${issue.field}：${issue.message}`
    })
    .join('；')
}

function readOptionalFinite(value: unknown): number | undefined {
  if (value == null || value === '') return undefined
  const num = Number(value)
  return Number.isFinite(num) ? num : undefined
}

interface SkillBaseFields {
  id: string
  name: string
  agentId: string
  damageType: SkillDamageType
  skillTypes: SkillTypeId[]
  ownerGroupId: string | null
  multSource: 'nanoka' | null
  radianceTalentKey: Skill['radianceTalentKey']
  element: string
  note: string
}

function readSkillBaseFields(raw: Record<string, unknown>): SkillBaseFields | null {
  const id = String(raw.id ?? '').trim()
  if (!id) return null
  const damageType = String(raw.damageType ?? 'direct') as SkillDamageType
  const isAnomaly = mapEventKindToCalc(damageType).damageKind === 'anomaly'
  const skillTypes = Array.isArray(raw.skillTypes)
    ? raw.skillTypes.map((item) => String(item) as SkillTypeId)
    : []
  return {
    id,
    name: String(raw.name ?? '').trim() || '未命名招式',
    agentId: String(raw.agentId ?? ''),
    damageType,
    skillTypes: isAnomaly ? [] : skillTypes,
    ownerGroupId:
      raw.ownerGroupId == null || raw.ownerGroupId === '' ? null : String(raw.ownerGroupId),
    multSource: raw.multSource === 'nanoka' ? 'nanoka' : null,
    radianceTalentKey:
      raw.radianceTalentKey === 'basic' ||
      raw.radianceTalentKey === 'dodge' ||
      raw.radianceTalentKey === 'assist' ||
      raw.radianceTalentKey === 'special' ||
      raw.radianceTalentKey === 'chainUltimate'
        ? raw.radianceTalentKey
        : null,
    element: raw.element == null || raw.element === '' ? '' : String(raw.element),
    note: typeof raw.note === 'string' ? raw.note.trim() : '',
  }
}

function readStoredMultiplierMode(raw: Record<string, unknown>): Skill['multiplierMode'] | null {
  return raw.multiplierMode === 'fixed' || raw.multiplierMode === 'growth' || raw.multiplierMode === 'event'
    ? raw.multiplierMode
    : null
}

/**
 * 列出一条记录里出现的旧字段；未写入 multiplierMode 也视为旧记录。
 * 退役非决算字段复用共享校验，本机与库层不再各抄一份旧清单。
 */
function findLegacyStoredFields(raw: Record<string, unknown>): string[] {
  const legacy: string[] = []
  if (readStoredMultiplierMode(raw) == null) legacy.push('multiplierMode')
  if (isLegacyFixedZeroSkillDefinition(raw)) legacy.push('baseMult')
  legacy.push(...findIncompatibleSkillMultiplierFields(raw))
  return legacy
}

/** 读取既有个人招式（现行定义）：只解析有效定义，旧记录抛迁移错误且不回写、不清除原字节。 */
function normalizeStoredSkill(raw: Record<string, unknown>): Skill | null {
  const base = readSkillBaseFields(raw)
  if (!base) return null
  if (findLegacyStoredFields(raw).length > 0) {
    throw new CustomSkillMigrationRequiredError([base.id])
  }
  const definition = resolveSkillMultiplierDefinition(raw)
  const intrinsicMultipliers = normalizeSkillIntrinsicMultipliers(raw.intrinsicMultipliers)
  return {
    ...base,
    source: 'custom',
    baseMult: definition.baseMult,
    ...(readOptionalFinite(raw.settlementMult) !== undefined
      ? { settlementMult: readOptionalFinite(raw.settlementMult) }
      : {}),
    ...(intrinsicMultipliers ? { intrinsicMultipliers } : {}),
    ...(definition.multiplierMode === 'growth'
      ? {
          damagePercentage: definition.damagePercentage ?? 0,
          damagePercentageGrowth: definition.damagePercentageGrowth ?? 0,
        }
      : {}),
    multiplierMode: definition.multiplierMode,
    multiplierTalentLevelKey: definition.multiplierTalentLevelKey,
    multiplierCorrectionPercent: definition.multiplierCorrectionPercent,
    isPolarDisorder: definition.isPolarDisorder,
    ...readOptionalCloneFields(raw),
  }
}

function readOptionalCloneFields(raw: Record<string, unknown>): Partial<Skill> {
  const fields: Partial<Skill> = {}
  if (raw.creationSource === 'nanoka' || raw.creationSource === 'manual' || raw.creationSource === 'clone') {
    fields.creationSource = raw.creationSource
  } else if (raw.creationSource === null) {
    fields.creationSource = null
  }
  if (raw.cloneRelationMode === 'none' || raw.cloneRelationMode === 'follow' || raw.cloneRelationMode === 'snapshot') {
    fields.cloneRelationMode = raw.cloneRelationMode
  }
  if (raw.clonedFromSkillId === null || typeof raw.clonedFromSkillId === 'string') {
    fields.clonedFromSkillId = raw.clonedFromSkillId
  }
  if (typeof raw.definitionRevision === 'string') fields.definitionRevision = raw.definitionRevision
  if (raw.cloneSourceRevision === null || typeof raw.cloneSourceRevision === 'string') {
    fields.cloneSourceRevision = raw.cloneSourceRevision
  }
  return fields
}

/** 严格规范化一条现行格式个人招式；`previous` 存在时按局部保存沿用省略字段。 */
function normalizeSkillForWrite(
  raw: Record<string, unknown>,
  previous: Skill | null,
  index: number,
): Skill {
  const base = readSkillBaseFields(raw)
  if (!base) {
    throw new CustomSkillValidationError([
      { index, id: String(raw.id ?? '').trim(), field: 'id', message: '招式 ID 不能为空' },
    ])
  }
  let definition
  try {
    definition = normalizeSkillMultiplierDefinition(
      raw,
      previous
        ? { previous: previous as unknown as Record<string, unknown>, damageType: base.damageType }
        : { damageType: base.damageType },
    )
  } catch (error) {
    if (error instanceof SkillMultiplierValidationError) {
      throw new CustomSkillValidationError([
        { index, id: base.id, field: error.field || 'skill', message: error.message },
      ])
    }
    throw error
  }
  // 局部保存：请求省略决算/结算倍率时沿用已存值；显式 null 才关闭并清除。
  const intrinsicMultipliers = Object.prototype.hasOwnProperty.call(raw, 'intrinsicMultipliers')
    ? normalizeSkillIntrinsicMultipliers(raw.intrinsicMultipliers)
    : normalizeSkillIntrinsicMultipliers(previous?.intrinsicMultipliers)
  const settlementMult = Object.prototype.hasOwnProperty.call(raw, 'settlementMult')
    ? readOptionalFinite(raw.settlementMult)
    : readOptionalFinite(previous?.settlementMult)
  return {
    ...base,
    source: 'custom',
    baseMult: definition.baseMult,
    ...(settlementMult !== undefined ? { settlementMult } : {}),
    ...(intrinsicMultipliers ? { intrinsicMultipliers } : {}),
    ...(definition.multiplierMode === 'growth'
      ? {
          damagePercentage: definition.damagePercentage ?? 0,
          damagePercentageGrowth: definition.damagePercentageGrowth ?? 0,
        }
      : {}),
    multiplierMode: definition.multiplierMode,
    multiplierTalentLevelKey: definition.multiplierTalentLevelKey,
    multiplierCorrectionPercent: definition.multiplierCorrectionPercent,
    isPolarDisorder: definition.isPolarDisorder,
    ...readOptionalCloneFields(raw),
  }
}

function collectValidationIssues(
  list: Record<string, unknown>[],
  previousList: Skill[] = [],
): { skills: Skill[]; issues: CustomSkillValidationIssue[] } {
  const skills: Skill[] = []
  const issues: CustomSkillValidationIssue[] = []
  const previousById = new Map(previousList.map((item) => [item.id, item]))
  list.forEach((raw, index) => {
    try {
      const id = String(raw.id ?? '').trim()
      const previous = id ? previousById.get(id) ?? null : null
      skills.push(normalizeSkillForWrite(raw, previous, index))
    } catch (error) {
      if (error instanceof CustomSkillValidationError) {
        issues.push(...error.issues)
        return
      }
      issues.push({
        index,
        id: String(raw.id ?? '').trim(),
        field: 'skill',
        message: error instanceof Error ? error.message : '招式数据无效',
      })
    }
  })
  return { skills, issues }
}

function throwIfInvalid(issues: CustomSkillValidationIssue[]): void {
  if (issues.length) throw new CustomSkillValidationError(issues)
}

/** 判断是否为可承载招式定义的对象记录（非数组、非 null）。 */
function isPlainSkillRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 原样读取存储数组：保留非对象记录及未切换的旧字段，供按条更新使用。 */
function readRawCustomRecords(): unknown[] | null {
  if (typeof localStorage === 'undefined') return []
  const raw = localStorage.getItem(CUSTOM_KEY)
  if (raw == null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  parsed = migrateAttributeAnomalyNamingDeep(parsed)
  return Array.isArray(parsed) ? parsed : null
}

/** 只读视角：过滤出对象记录后解析为招式，不回写、不清除原字节。 */
function readStoredCustomList(): Record<string, unknown>[] | null {
  const records = readRawCustomRecords()
  if (!records) return null
  return records.filter(isPlainSkillRecord)
}

function writeCustomSkillRecords(list: unknown[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list))
  } catch {
    /* 配额超限时静默，与方案库一致 */
  }
}

/** 任一批次只要含未切换的旧记录即拒绝，避免先写盘再抛错或把旧记录当有效数据。 */
function assertCurrentStoredRecords(records: unknown[]): void {
  const legacyIds: string[] = []
  for (const raw of records) {
    if (!isPlainSkillRecord(raw)) continue
    if (findLegacyStoredFields(raw).length === 0) continue
    legacyIds.push(String(raw.id ?? '').trim() || '未命名招式')
  }
  if (legacyIds.length > 0) throw new CustomSkillMigrationRequiredError(legacyIds)
}

export function loadCustomSkills(): Skill[] {
  const records = readStoredCustomList()
  if (!records) return []
  assertCurrentStoredRecords(records)
  return records.map(normalizeStoredSkill).filter((item): item is Skill => item !== null)
}

/** 保存整批个人招式：先整体校验现行格式，非法批次不写入并报告字段与记录。 */
export function saveCustomSkills(list: Skill[]): void {
  const records = list as unknown as Record<string, unknown>[]
  const { skills, issues } = collectValidationIssues(records)
  throwIfInvalid(issues)
  writeCustomSkillRecords(skills)
}

/** 按原位置校验一批现行格式个人招式：非对象记录报错，不跳过。 */
export function normalizeCustomSkillBatchForWrite(records: unknown[]): Skill[] {
  const skills: Skill[] = []
  const issues: CustomSkillValidationIssue[] = []
  records.forEach((raw, index) => {
    if (!isPlainSkillRecord(raw)) {
      issues.push({ index, id: '', field: 'skill', message: '招式记录必须是对象' })
      return
    }
    if (isLegacyFixedZeroSkillDefinition(raw)) {
      issues.push({
        index, id: String(raw.id ?? '').trim(), field: 'baseMult',
        message: '旧格式零倍率需要一次性迁移后导入',
      })
      return
    }
    try {
      skills.push(normalizeSkillForWrite(raw, null, index))
    } catch (error) {
      if (error instanceof CustomSkillValidationError) {
        issues.push(...error.issues)
        return
      }
      issues.push({
        index,
        id: String(raw.id ?? '').trim(),
        field: 'skill',
        message: error instanceof Error ? error.message : '招式数据无效',
      })
    }
  })
  throwIfInvalid(issues)
  return skills
}

/** 导出/导入用。`raw` 不是数组时返回 null；非法批次抛 `CustomSkillValidationError`。 */
export function parseCustomSkillList(raw: unknown): Skill[] | null {
  if (raw == null) return []
  const migrated = migrateAttributeAnomalyNamingDeep(raw)
  if (!Array.isArray(migrated)) return null
  return normalizeCustomSkillBatchForWrite(migrated)
}

/** 整批写入：先按现行格式校验，再写入；返回实际规范化列表。 */
export function replaceCustomSkills(list: Skill[]): Skill[] {
  const skills = normalizeCustomSkillBatchForWrite(list)
  writeCustomSkillRecords(skills)
  return skills
}

export function createCustomSkillId(): string {
  return `skill-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function upsertCustomSkill(skill: Skill): Skill[] {
  const records = readRawCustomRecords()
  if (records) assertCurrentStoredRecords(records)
  if (!records) {
    throw new CustomSkillValidationError([
      { index: 0, id: skill.id, field: 'storage', message: '个人招式存储不是有效数组，未写入' },
    ])
  }
  const index = records.findIndex(
    (item) => isPlainSkillRecord(item) && String(item.id ?? '').trim() === skill.id,
  )
  const previousRaw = index >= 0 ? records[index] : null
  const previous = isPlainSkillRecord(previousRaw) ? normalizeStoredSkill(previousRaw) : null
  const normalized = normalizeSkillForWrite(
    skill as unknown as Record<string, unknown>,
    previous,
    index >= 0 ? index : records.length,
  )
  // 只替换目标记录；其余记录（含未切换的旧批次）原样保留，不借机迁移。
  if (index >= 0) records[index] = normalized
  else records.push(normalized)
  writeCustomSkillRecords(records)
  return loadCustomSkills()
}

export function removeCustomSkill(id: string): Skill[] {
  const records = readRawCustomRecords()
  if (records) assertCurrentStoredRecords(records)
  // 删除只改引用集合；未切换的旧记录保持原字段，不借机迁移。
  if (records) {
    const next = records.filter(
      (item) => !(isPlainSkillRecord(item) && String(item.id ?? '').trim() === id),
    )
    if (next.length !== records.length) writeCustomSkillRecords(next)
  }
  return loadCustomSkills()
}
