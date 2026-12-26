import { findRetiredSkillField } from './skillTargets.js'
import {
  isLegacyFixedZeroSkillDefinition,
  isSkillDamageType,
  normalizeSkillIntrinsicMultipliers,
  normalizeSkillMultiplierDefinition,
  resolveSkillDamageFormula,
  SkillMultiplierValidationError,
} from './skillDefinition.js'

/** 只整理招式引用。准备项和事件的自身编号是原样匹配的，隔离原文不经过这里。 */
export function skillReferenceId(value) {
  return typeof value === 'string' ? value.trim() : ''
}

// 旧定义及组成员允许安全整数。普通事件与准备项自身的编号仍遵守字符串契约。
export function definitionId(value) {
  return Number.isSafeInteger(value) ? String(value) : skillReferenceId(value)
}

export function skillDefinitionFingerprint(row) {
  // 不能先折叠掉一条待迁移定义，让发布校验的结果取决于输入顺序。
  const original = () => stableJson({ multSource: null, ...row })
  if (findRetiredSkillField(row)) return original()
  // 旧直伤尚未转换，不能用当前默认值覆盖原始定义。
  try {
    const skill = normalizePersonalSkill(row, null, true)
    return stableJson([personalSkillFingerprint(skill), skill.ownerGroupId ?? '', readOptionalCloneFields(row)])
  } catch {
    return original()
  }
}

export function readOptionalFinite(value) {
  if (value == null || value === '') return undefined
  const num = Number(value)
  return Number.isFinite(num) ? num : undefined
}

export function invalidPrivateOwner(value) {
  return value != null && value !== '' && !definitionId(value)
}

export function personalSkillBaseFields(raw) {
  const id = definitionId(raw.id)
  if (!id || invalidPrivateOwner(raw.ownerGroupId)) return null
  const damageType = String(raw.damageType)
  if (!isSkillDamageType(raw.damageType)) return null
  const isAnomaly = resolveSkillDamageFormula(damageType).damageKind === 'anomaly'
  const skillTypes = Array.isArray(raw.skillTypes)
    ? raw.skillTypes.map((item) => String(item))
    : []
  return {
    id,
    name: String(raw.name ?? '').trim() || '未命名招式',
    agentId: String(raw.agentId ?? ''),
    damageType,
    skillTypes: isAnomaly ? [] : skillTypes,
    ownerGroupId:
      definitionId(raw.ownerGroupId) || null,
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

export function readOptionalCloneFields(raw) {
  const fields = {}
  if (raw.creationSource === 'nanoka' || raw.creationSource === 'manual' || raw.creationSource === 'clone') {
    fields.creationSource = raw.creationSource
  } else if (raw.creationSource === null) {
    fields.creationSource = null
  }
  if (raw.cloneRelationMode === 'none' || raw.cloneRelationMode === 'follow' || raw.cloneRelationMode === 'snapshot') {
    fields.cloneRelationMode = raw.cloneRelationMode
  }
  if (raw.clonedFromSkillId === null || typeof raw.clonedFromSkillId === 'string') {
    fields.clonedFromSkillId = definitionId(raw.clonedFromSkillId) || null
  }
  if (typeof raw.definitionRevision === 'string') fields.definitionRevision = raw.definitionRevision
  if (raw.cloneSourceRevision === null || typeof raw.cloneSourceRevision === 'string') {
    fields.cloneSourceRevision = raw.cloneSourceRevision
  }
  return fields
}

/** 文件、个人库与共用方案使用相同的招式定义。局部写入允许沿用原值。 */
export function normalizePersonalSkill(raw, previous, importing) {
  if (importing && isLegacyFixedZeroSkillDefinition(raw)) {
    throw new SkillMultiplierValidationError('旧格式零倍率需要一次性迁移后导入', 'baseMult')
  }
  if (!isSkillDamageType(raw.damageType)) {
    throw new SkillMultiplierValidationError('伤害类型无效（原值：' + String(raw.damageType) + '）', 'damageType')
  }
  const base = personalSkillBaseFields(raw)
  if (!base) throw new SkillMultiplierValidationError('招式 ID 不能为空', 'id')
  const definition = normalizeSkillMultiplierDefinition(
    raw, previous ? { previous, damageType: base.damageType } : { damageType: base.damageType },
  )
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

export function stableJson(value) {
  if (value == null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  const record = value
  // 显式 undefined 与 JSON 落盘后的缺失键等价：否则同一份方案重读后指纹会变，重导被当成新方案。
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
}

function normalizedOptionalNumber(value) {
  if (value == null) return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function normalizedPositiveNumber(value) {
  const num = normalizedOptionalNumber(value)
  return num != null && num > 0 ? num : null
}

function intrinsicMultipliersFingerprint(value) {
  const normalized = normalizeSkillIntrinsicMultipliers(value)
  return normalized ?? null
}

export function personalSkillFingerprint(skill) {
  const types = [...new Set((skill.skillTypes ?? []).map(String))].sort()
  return stableJson({
    name: String(skill.name ?? '').trim(),
    agentId: String(skill.agentId ?? ''),
    element: String(skill.element ?? ''),
    damageType: String(skill.damageType),
    skillTypes: types,
    note: String(skill.note ?? '').trim(),
    baseMult: Number(skill.baseMult) || 0,
    settlementMult: normalizedOptionalNumber(skill.settlementMult),
    intrinsicMultipliers: intrinsicMultipliersFingerprint(skill.intrinsicMultipliers),
    multSource: skill.multSource ?? null,
    damagePercentage: normalizedOptionalNumber(skill.damagePercentage),
    damagePercentageGrowth: normalizedOptionalNumber(skill.damagePercentageGrowth),
    radianceTalentKey: skill.radianceTalentKey ?? null,
    multiplierMode: skill.multiplierMode ?? null,
    multiplierTalentLevelKey: skill.multiplierMode === 'growth' ? skill.multiplierTalentLevelKey ?? null : null,
    multiplierCorrectionPercent: normalizedPositiveNumber(skill.multiplierCorrectionPercent) ?? 100,
    isPolarDisorder: skill.isPolarDisorder === true,
  })
}
