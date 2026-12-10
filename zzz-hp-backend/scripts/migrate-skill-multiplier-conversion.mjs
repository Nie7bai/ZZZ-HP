function hasDefinedField(object, key) { return Object.hasOwn(object, key) && object[key] !== undefined }
function cloneRecord(value) { return structuredClone(value) }
export const SKILL_TALENT_LEVEL_KEYS = Object.freeze([
  'basic',
  'dodge',
  'assist',
  'special',
  'chainUltimate',
])
const SKILL_TYPE_TO_TALENT_LEVEL_KEY = Object.freeze({
  basic: 'basic',
  dodge: 'dodge',
  dash: 'dodge',
  dodgeCounter: 'dodge',
  assist: 'assist',
  special: 'special',
  specialBasic: 'special',
  specialEnhanced: 'special',
  chain: 'chainUltimate',
  ultimate: 'chainUltimate',
  followUp: null,
  destruction: null,
})

/** 可随技能等级成长的伤害类型，沿用 `resolveEffectiveBaseMult` 的适用集合。 */
const GROWTH_DAMAGE_TYPES = new Set([
  'direct',
  'sharpen',
  'radiance',
  'anomalyRelease',
  'disorder',
  'turbulence',
])

/** 与前端 `DEFAULT_SKILL_TALENT_LEVEL` 一致。 */
const DEFAULT_SKILL_TALENT_LEVEL = 12

export const SKILL_MULTIPLIER_MODES = Object.freeze(['fixed', 'growth', 'event'])

/** 「倍率修正%」缺省值（Spec §2.2）。 */
export const DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT = 100

/** 旧格式非决算倍率字段，仅作 §5 迁移输入。 */
const RETIRED_NON_SETTLEMENT_MULTIPLIER_FIELDS = Object.freeze([
  'directDmgMult',
  'anomalyReleaseMult',
  'disorderMult',
  'directDmgMultFactor',
  'anomalyReleaseMultFactor',
  'disorderMultFactor',
])

export class SkillMultiplierValidationError extends Error {
  constructor(message, field) {
    super(message)
    this.name = 'SkillMultiplierValidationError'
    this.field = field
  }
}
function isSkillTalentLevelKey(value) {
  return typeof value === 'string' && SKILL_TALENT_LEVEL_KEYS.includes(value)
}
function readFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}
function hasDefinedOwn(object, key) {
  return Object.hasOwn(object, key) && object[key] !== undefined
}
function hasLegacyValue(object, key) {
  return Object.hasOwn(object, key) && object[key] !== undefined
}
function isPlainRecord(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function cloneStructuredValue(value) {
  if (Array.isArray(value)) return value.map(cloneStructuredValue)
  if (isPlainRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, cloneStructuredValue(entry)]),
    )
  }
  return value
}

export function supportsSkillGrowth(damageType) {
  return typeof damageType === 'string' && GROWTH_DAMAGE_TYPES.has(damageType)
}
export function resolveSkillTalentLevelKey(skillTypes) {
  if (!Array.isArray(skillTypes)) return null
  for (const type of skillTypes) {
    if (typeof type !== 'string') continue
    const key = SKILL_TYPE_TO_TALENT_LEVEL_KEY[type]
    if (key) return key
  }
  return null
}
export function computeSkillGrowthBaseMultPercent(percentage, growth, level) {
  const base = Number(percentage) || 0
  const perLevel = Number(growth) || 0
  const resolvedLevel = Math.max(1, Number(level) || DEFAULT_SKILL_TALENT_LEVEL)
  const raw = (base + perLevel * (resolvedLevel - 1)) / 100
  return Math.round(raw * 1000) / 1000
}

export function normalizeSkillIntrinsicMultipliers(value) {
  if (!isPlainRecord(value)) return undefined
  return {
    settlementDmgMult: readFiniteNumber(value.settlementDmgMult) ?? 0,
  }
}
export function findIncompatibleSkillMultiplierFields(skill) {
  if (!isPlainRecord(skill)) return []
  const incompatible = []
  if (hasLegacyValue(skill, 'baseMultFactor')) incompatible.push('baseMultFactor')
  const intrinsic = isPlainRecord(skill.intrinsicMultipliers)
    ? skill.intrinsicMultipliers
    : null
  if (intrinsic) {
    for (const field of RETIRED_NON_SETTLEMENT_MULTIPLIER_FIELDS) {
      if (hasLegacyValue(intrinsic, field)) {
        incompatible.push(`intrinsicMultipliers.${field}`)
      }
    }
  }
  return incompatible
}
export function isLegacyFixedZeroSkillDefinition(skill) {
  return isPlainRecord(skill) &&
    skill.multiplierMode === 'fixed' &&
    readFiniteNumber(skill.baseMult) === 0 &&
    !hasDefinedOwn(skill, 'multiplierCorrectionPercent') &&
    !hasDefinedOwn(skill, 'isPolarDisorder')
}

export function assertSkillMultiplierFieldsCompatibleForWrite(skill) {
  const fields = findIncompatibleSkillMultiplierFields(skill)
  if (fields.length > 0) {
    throw new SkillMultiplierValidationError(
      `新旧倍率字段不兼容：${fields.join('、')}`,
      fields[0],
    )
  }
}
function readRequestedMultiplierMode(request, previous, isPatch) {
  if (hasDefinedOwn(request, 'multiplierMode')) {
    const explicit = request.multiplierMode
    if (
      typeof explicit !== 'string' ||
      !SKILL_MULTIPLIER_MODES.includes(explicit)
    ) {
      throw new SkillMultiplierValidationError('倍率模式无效', 'multiplierMode')
    }
    return explicit
  }
  if (isPatch && previous) return previous.multiplierMode
  throw new SkillMultiplierValidationError(
    '新招式需要有效的倍率模式',
    'multiplierMode',
  )
}
function resolveFixedBaseMult(request, previous, isPatch) {
  const explicit = hasDefinedOwn(request, 'baseMult') ? request.baseMult : undefined
  const raw = explicit !== undefined
    ? explicit
    : (isPatch && previous && previous.multiplierMode !== 'event' ? previous.baseMult : undefined)
  const numeric = readFiniteNumber(raw)
  if (numeric == null) {
    throw new SkillMultiplierValidationError(
      '请输入有效的固定倍率',
      'baseMult',
    )
  }
  return numeric
}
function resolveGrowthNumber(request, previous, field, message) {
  const explicit = hasDefinedOwn(request, field) ? request[field] : undefined
  const raw = explicit !== undefined ? explicit : previous?.[field]
  const numeric = readFiniteNumber(raw)
  if (numeric == null) {
    throw new SkillMultiplierValidationError(message, field)
  }
  return numeric
}
function resolveCorrectionPercent(request, previous, isPatch) {
  const explicit = hasDefinedOwn(request, 'multiplierCorrectionPercent')
    ? request.multiplierCorrectionPercent
    : undefined
  if (explicit === undefined) {
    return isPatch && previous
      ? previous.multiplierCorrectionPercent
      : DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT
  }
  if (
    explicit === null ||
    (typeof explicit === 'string' && explicit.trim() === '')
  ) {
    return DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT
  }
  const numeric = readFiniteNumber(explicit)
  if (numeric == null || numeric <= 0) {
    throw new SkillMultiplierValidationError(
      '倍率修正%必须为有限正数',
      'multiplierCorrectionPercent',
    )
  }
  return numeric
}
function resolvePolarDisorder(request, previous, isPatch, damageType) {
  const explicit = hasDefinedOwn(request, 'isPolarDisorder')
    ? request.isPolarDisorder
    : undefined
  let value
  if (explicit === undefined) {
    value = isPatch && previous ? previous.isPolarDisorder === true : false
  } else if (typeof explicit !== 'boolean') {
    throw new SkillMultiplierValidationError(
      '极性紊乱必须为布尔值',
      'isPolarDisorder',
    )
  } else {
    value = explicit
  }
  if (value && damageType !== 'disorder') {
    throw new SkillMultiplierValidationError(
      '仅紊乱伤害可标记极性紊乱',
      'isPolarDisorder',
    )
  }
  return value && damageType === 'disorder'
}
function resolveDefinitionDamageType(request, previousDocument, options) {
  if (options.damageType !== undefined) return String(options.damageType ?? '')
  if (request.damageType !== undefined) return String(request.damageType ?? '')
  if (previousDocument?.damageType !== undefined) {
    return String(previousDocument.damageType ?? '')
  }
  return ''
}

export function normalizeSkillMultiplierDefinition(request, options = {}) {
  if (!isPlainRecord(request)) {
    throw new SkillMultiplierValidationError('倍率设置无效', 'multiplierMode')
  }
  const previousDocument = isPlainRecord(options.previous) ? options.previous : null
  const isPatch = previousDocument !== null
  const damageType = resolveDefinitionDamageType(
    request,
    previousDocument,
    options,
  )
  const previous = isPatch
    ? resolveSkillMultiplierDefinition({ ...previousDocument, damageType })
    : null
  assertSkillMultiplierFieldsCompatibleForWrite(request)
  const multiplierMode = readRequestedMultiplierMode(request, previous, isPatch)
  const multiplierCorrectionPercent = resolveCorrectionPercent(
    request,
    previous,
    isPatch,
  )
  const isPolarDisorder = resolvePolarDisorder(
    request,
    previous,
    isPatch,
    damageType,
  )

  if (multiplierMode === 'event') {
    const explicitBaseMult = hasDefinedOwn(request, 'baseMult')
      ? request.baseMult
      : undefined
    if (explicitBaseMult !== undefined) {
      const numeric = readFiniteNumber(explicitBaseMult)
      if (numeric == null || numeric !== 0) {
        throw new SkillMultiplierValidationError(
          '事件模式倍率必须为 0',
          'baseMult',
        )
      }
    }
    return {
      multiplierMode,
      multiplierTalentLevelKey: null,
      baseMult: 0,
      multiplierCorrectionPercent,
      isPolarDisorder,
    }
  }

  if (multiplierMode === 'fixed') {
    return {
      multiplierMode,
      multiplierTalentLevelKey: null,
      baseMult: resolveFixedBaseMult(request, previous, isPatch),
      multiplierCorrectionPercent,
      isPolarDisorder,
    }
  }

  if (!supportsSkillGrowth(damageType)) {
    throw new SkillMultiplierValidationError(
      '该伤害类型不支持按技能等级成长',
      'multiplierMode',
    )
  }
  const explicitTalentKey = hasDefinedOwn(request, 'multiplierTalentLevelKey')
    ? request.multiplierTalentLevelKey
    : undefined
  const talentKey = explicitTalentKey !== undefined
    ? explicitTalentKey
    : previous?.multiplierTalentLevelKey
  if (!isSkillTalentLevelKey(talentKey)) {
    throw new SkillMultiplierValidationError(
      '成长模式需要有效的技能等级类别',
      'multiplierTalentLevelKey',
    )
  }
  const damagePercentage = resolveGrowthNumber(
    request,
    previous,
    'damagePercentage',
    '成长模式需要有效的一级倍率',
  )
  const damagePercentageGrowth = resolveGrowthNumber(
    request,
    previous,
    'damagePercentageGrowth',
    '成长模式需要有效的每级成长',
  )
  const explicitBaseMult = hasDefinedOwn(request, 'baseMult')
    ? request.baseMult
    : undefined
  let baseMult = isPatch && previous ? previous.baseMult : 0
  if (explicitBaseMult !== undefined && explicitBaseMult !== null && explicitBaseMult !== '') {
    const numeric = readFiniteNumber(explicitBaseMult)
    if (numeric == null) {
      throw new SkillMultiplierValidationError(
        '成长模式倍率参考值必须为有限数值',
        'baseMult',
      )
    }
    baseMult = numeric
  }

  return {
    multiplierMode,
    multiplierTalentLevelKey: talentKey,
    baseMult,
    damagePercentage,
    damagePercentageGrowth,
    multiplierCorrectionPercent,
    isPolarDisorder,
  }
}
export function isSkillCloneSource(skill) {
  if (!isPlainRecord(skill)) return false
  if (typeof skill.id !== 'string' || skill.id.trim() === '') return false
  if (skill.source !== 'preset') return false
  if (skill.ownerGroupId != null && skill.ownerGroupId !== '') return false
  if (skill.creationSource === 'clone') return false
  if (skill.cloneRelationMode != null && skill.cloneRelationMode !== 'none') return false
  if (skill.clonedFromSkillId != null && skill.clonedFromSkillId !== '') return false
  if (skill.cloneSourceRevision != null) return false
  return true
}
const LEGACY_FINAL_MULTIPLIER_DAMAGE_TYPES = new Set(['disorder', 'turbulence'])
const POLAR_DISORDER_EPSILON = 1e-9

export const OFFLINE_CONVERSION_VERSION = 'skill-multiplier-offline-conversion/v2'

/** 默认各可用技能等级；外层可按等级键覆盖或直接传数组。 */
export const DEFAULT_AVAILABLE_TALENT_LEVELS = Object.freeze(
  Array.from({ length: 16 }, (_, index) => index + 1),
)

/** 旧下方基础值字段；仅在实际倍率合计为 0 时可能参与。 */
const LEGACY_BASE_FIELD_BY_DAMAGE_TYPE = Object.freeze({
  direct: 'directDmgMult',
  sharpen: 'directDmgMult',
  anomalyRelease: 'anomalyReleaseMult',
  disorder: 'disorderMult',
})

/** 旧固有修正字段；直伤、锐化和异放按有效下方百分点迁入。 */
const LEGACY_CORRECTION_FIELD_BY_DAMAGE_TYPE = Object.freeze({
  direct: 'directDmgMultFactor',
  sharpen: 'directDmgMultFactor',
  anomalyRelease: 'anomalyReleaseMultFactor',
})

/** 只有这两类在「最终倍率覆写」分支解释旧倍率因子。 */

export function normalizeLegacyIntrinsicMultipliers(value) {
  if (!isPlainRecord(value)) return null
  const readBase = (key, fallback) => {
    const numeric = Number(value[key])
    return Number.isFinite(numeric) ? numeric : fallback
  }
  const readFactor = (key) => {
    const numeric = Number(value[key])
    return Number.isFinite(numeric) && numeric > 0 ? numeric : 100
  }
  return {
    directDmgMult: readBase('directDmgMult', 100),
    settlementDmgMult: readBase('settlementDmgMult', 0),
    anomalyReleaseMult: readBase('anomalyReleaseMult', 0),
    disorderMult: readBase('disorderMult', 0),
    directDmgMultFactor: readFactor('directDmgMultFactor'),
    anomalyReleaseMultFactor: readFactor('anomalyReleaseMultFactor'),
    disorderMultFactor: readFactor('disorderMultFactor'),
  }
}
export function normalizeLegacyMultiplierFactorPercent(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT
  }
  if (numeric <= 10) return numeric * 100
  return numeric
}
export function readLegacySkillTalentLevelKey(skill) {
  if (isSkillTalentLevelKey(skill.radianceTalentKey)) return skill.radianceTalentKey
  return resolveSkillTalentLevelKey(skill.skillTypes)
}
export function resolveLegacySkillMultiplierMode(skill) {
  const talentLevelKey = readLegacySkillTalentLevelKey(skill)
  const canGrow =
    skill.multSource === 'nanoka' &&
    supportsSkillGrowth(skill.damageType) &&
    talentLevelKey != null &&
    Number.isFinite(Number(skill.damagePercentage))
  if (canGrow) {
    return { multiplierMode: 'growth', multiplierTalentLevelKey: talentLevelKey }
  }
  const baseMult = readFiniteNumber(skill.baseMult) ?? 0
  return {
    multiplierMode: baseMult !== 0 ? 'fixed' : 'event',
    multiplierTalentLevelKey: null,
  }
}
export function resolveExplicitLegacySkillMultiplierMode(skill) {
  if (skill.multiplierMode === 'growth') {
    const talentLevelKey = isSkillTalentLevelKey(skill.multiplierTalentLevelKey)
      ? skill.multiplierTalentLevelKey
      : null
    if (supportsSkillGrowth(skill.damageType) && talentLevelKey != null) {
      return { multiplierMode: 'growth', multiplierTalentLevelKey: talentLevelKey }
    }
  }
  // 显式 fixed 但旧基准倍率为 0：旧入口按事件取值回落（§5.1 第 1 项）。
  if ((readFiniteNumber(skill.baseMult) ?? 0) === 0) {
    return { multiplierMode: 'event', multiplierTalentLevelKey: null }
  }
  return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
}
export function classifySkillDefinitionFormat(skill) {
  const retiredFields = findIncompatibleSkillMultiplierFields(skill)
  const currentOnlyMarkers = []
  if (hasDefinedField(skill, 'multiplierCorrectionPercent')) {
    currentOnlyMarkers.push('multiplierCorrectionPercent')
  }
  if (hasDefinedField(skill, 'isPolarDisorder')) {
    currentOnlyMarkers.push('isPolarDisorder')
  }
  if (skill.multiplierMode === 'event') {
    currentOnlyMarkers.push('multiplierMode')
  }
  if (retiredFields.length > 0) {
    if (currentOnlyMarkers.length > 0) {
      return { kind: 'mixed-retired', retiredFields, currentOnlyMarkers }
    }
    if (skill.multiplierMode === 'fixed' || skill.multiplierMode === 'growth') {
      return { kind: 'legacy-explicit', retiredFields, currentOnlyMarkers }
    }
    return { kind: 'legacy-inferred', retiredFields, currentOnlyMarkers }
  }
  const hasAnyCurrentField =
    currentOnlyMarkers.length > 0 || hasDefinedField(skill, 'multiplierMode')
  // 旧存储用无现行标记的 fixed/0 表示按事件取值，现行固定 0 则使用实值。
  if (isLegacyFixedZeroSkillDefinition(skill)) {
    return { kind: 'legacy-explicit', retiredFields, currentOnlyMarkers }
  }
  if (hasAnyCurrentField) {
    return { kind: 'current', retiredFields, currentOnlyMarkers }
  }
  return { kind: 'legacy-inferred', retiredFields, currentOnlyMarkers }
}
function resolveAvailableTalentLevels(talentLevelKey, availableLevels) {
  if (availableLevels && !Array.isArray(availableLevels) && Array.isArray(availableLevels[talentLevelKey])) {
    return availableLevels[talentLevelKey]
  }
  if (Array.isArray(availableLevels)) return availableLevels
  return DEFAULT_AVAILABLE_TALENT_LEVELS
}
export function createSkillConversionSamples(skill, options = {}) {
  const multiplierMode = options.multiplierMode ?? resolveLegacySkillMultiplierMode(skill).multiplierMode
  const talentLevelKey =
    options.multiplierTalentLevelKey ?? readLegacySkillTalentLevelKey(skill)
  const levels =
    multiplierMode === 'growth'
      ? resolveAvailableTalentLevels(talentLevelKey, options.availableLevels)
      : [null]
  const preparedExtras = Array.isArray(options.preparedExtras) ? options.preparedExtras : []
  const extraSamples =
    preparedExtras.length > 0
      ? [{ position: null, baseMult: 0 }, ...preparedExtras]
      : [{ position: null, baseMult: 0 }]
  const samples = []
  for (const level of levels) {
    const effectiveBaseMult =
      multiplierMode === 'growth'
        ? computeSkillGrowthBaseMultPercent(
            skill.damagePercentage,
            skill.damagePercentageGrowth,
            level,
          )
        : (readFiniteNumber(skill.baseMult) ?? 0)
    for (const extra of extraSamples) {
      const extraBaseMult = readFiniteNumber(extra?.baseMult) ?? 0
      samples.push({
        level,
        position: extra?.position ?? null,
        effectiveBaseMult,
        extraBaseMult,
        totalBaseMult: effectiveBaseMult + extraBaseMult,
      })
    }
  }
  return samples
}
function describeTriggerSamples(samples) {
  return samples.map((sample) => ({
    level: sample.level,
    position: sample.position,
    extraBaseMult: sample.extraBaseMult,
    effectiveBaseMult: sample.effectiveBaseMult,
    totalBaseMult: sample.totalBaseMult,
  }))
}
function buildConvertedSkill(skill, definition, settlementMultipliers) {
  const converted = cloneRecord(skill)
  delete converted.baseMultFactor
  converted.multiplierMode = definition.multiplierMode
  converted.multiplierTalentLevelKey =
    definition.multiplierMode === 'growth' ? definition.multiplierTalentLevelKey : null
  converted.baseMult = definition.multiplierMode === 'event' ? 0 : definition.baseMult
  converted.multiplierCorrectionPercent = definition.multiplierCorrectionPercent
  converted.isPolarDisorder = definition.isPolarDisorder
  if (definition.multiplierMode === 'growth') {
    converted.damagePercentage = definition.damagePercentage
    converted.damagePercentageGrowth = definition.damagePercentageGrowth
  } else {
    delete converted.damagePercentage
    delete converted.damagePercentageGrowth
  }
  if (settlementMultipliers) {
    converted.intrinsicMultipliers = {
      settlementDmgMult: settlementMultipliers.settlementDmgMult,
    }
  } else {
    delete converted.intrinsicMultipliers
  }
  return converted
}
function collectPreparedExtrasForSkill(preparedExtraMods, index, skill) {
  if (!Array.isArray(preparedExtraMods) || preparedExtraMods.length === 0) return []
  const skillId = isPlainRecord(skill) ? skill.id : undefined
  return preparedExtraMods
    .filter(
      (entry) =>
        isPlainRecord(entry) &&
        ((Number.isInteger(entry.skillIndex) && entry.skillIndex === index) ||
          (typeof skillId === 'string' && entry.skillId === skillId)),
    )
    .map((entry) => ({
      position: entry.position ?? null,
      baseMult: readFiniteNumber(entry.baseMult) ?? 0,
      settlementMult: readFiniteNumber(entry.settlementMult) ?? 0,
    }))
}
function readSkillFieldForReport(skill, field) {
  if (field.startsWith('intrinsicMultipliers.')) {
    const key = field.slice('intrinsicMultipliers.'.length)
    return isPlainRecord(skill.intrinsicMultipliers)
      ? skill.intrinsicMultipliers[key]
      : undefined
  }
  return skill[field]
}
function resolveLegacySkillConversion(skill, options = {}) {
  const inferred = resolveLegacySkillMultiplierMode(skill)
  const multiplierMode = options.multiplierMode ?? inferred.multiplierMode
  const multiplierTalentLevelKey =
    options.multiplierTalentLevelKey ?? inferred.multiplierTalentLevelKey
  const modeSource = options.modeSource ?? 'legacy-inferred'
  const samples = createSkillConversionSamples(skill, {
    multiplierMode,
    multiplierTalentLevelKey,
    availableLevels: options.availableLevels,
    preparedExtras: options.preparedExtras,
  })
  const intrinsic = normalizeLegacyIntrinsicMultipliers(skill.intrinsicMultipliers)
  const numericFactor = Number(skill.baseMultFactor)
  const multiplierFactor = Number.isFinite(numericFactor) ? numericFactor : null
  const hasMultiplierFactorOverride = multiplierFactor != null && multiplierFactor !== 100
  const zeroTotalSamples = samples.filter((sample) => sample.totalBaseMult === 0)
  const nonzeroTotalSamples = samples.filter((sample) => sample.totalBaseMult !== 0)
  const hasZeroTotalSample = zeroTotalSamples.length > 0
  const hasNonzeroTotalSample = nonzeroTotalSamples.length > 0
  const usesFinalMultiplierOverride =
    LEGACY_FINAL_MULTIPLIER_DAMAGE_TYPES.has(skill.damageType) &&
    hasNonzeroTotalSample &&
    !hasZeroTotalSample
  const reasons = []

  if (samples.length === 0) {
    reasons.push({
      field: 'multiplierTalentLevelKey',
      reason: '缺少可用于对拍的技能等级',
      oldValue: multiplierTalentLevelKey,
    })
  }
  if (hasMultiplierFactorOverride && !usesFinalMultiplierOverride) {
    const baseField = LEGACY_BASE_FIELD_BY_DAMAGE_TYPE[skill.damageType]
    const factorField = LEGACY_CORRECTION_FIELD_BY_DAMAGE_TYPE[skill.damageType]
    reasons.push({
      field: 'baseMultFactor',
      reason:
        '旧上方 baseMultFactor 非默认写入曾覆盖面板修正，单个招式修正无法等价' +
        (factorField && intrinsic && intrinsic[factorField] !== 100
          ? '；旧下方修正 ' + intrinsic[factorField] + '% 同时存在'
          : ''),
      oldValue: multiplierFactor,
      relatedIntrinsic: intrinsic
        ? {
            baseField: baseField ? 'intrinsicMultipliers.' + baseField : null,
            baseValue: baseField ? intrinsic[baseField] : null,
            factorField: factorField ? 'intrinsicMultipliers.' + factorField : null,
            factorValue: factorField ? intrinsic[factorField] : null,
          }
        : null,
      triggerSamples: describeTriggerSamples(nonzeroTotalSamples),
    })
  }
  if (
    hasMultiplierFactorOverride &&
    usesFinalMultiplierOverride &&
    skill.damageType === 'disorder' &&
    intrinsic &&
    intrinsic.disorderMultFactor !== 100
  ) {
    reasons.push({
      field: 'intrinsicMultipliers.disorderMultFactor',
      reason: '紊乱同时存在旧上方最终倍率因子与旧下方非默认修正，无法同时等价',
      oldValue: intrinsic.disorderMultFactor,
      triggerSamples: describeTriggerSamples(nonzeroTotalSamples),
    })
  }
  if (hasZeroTotalSample) {
    const baseField = LEGACY_BASE_FIELD_BY_DAMAGE_TYPE[skill.damageType]
    if (baseField && intrinsic && intrinsic[baseField] !== 0) {
      reasons.push({
        field: 'intrinsicMultipliers.' + baseField,
        reason: '旧下方基础值在倍率合计为 0 时参与，单个基准倍率无法等价',
        oldValue: intrinsic[baseField],
        triggerSamples: describeTriggerSamples(zeroTotalSamples),
      })
    } else if (multiplierMode !== 'event') {
      reasons.push({
        field: 'baseMult',
        reason: '旧版合计为 0 时采用事件倍率，现行固定与成长按 0 结算，无法自动等价',
        oldValue: skill.baseMult,
        triggerSamples: describeTriggerSamples(zeroTotalSamples),
      })
    }
  }
  if (multiplierMode === 'event' && hasNonzeroTotalSample) {
    reasons.push({
      field: 'extraMods.baseMult',
      reason: '旧事件倍率曾由准备项覆写，现行事件模式按事件取值，无法自动等价',
      oldValue: nonzeroTotalSamples[0].extraBaseMult,
      triggerSamples: describeTriggerSamples(nonzeroTotalSamples),
    })
  }
  if (
    skill.damageType === 'disorder' &&
    intrinsic &&
    intrinsic.disorderMultFactor !== 100 &&
    hasZeroTotalSample &&
    hasNonzeroTotalSample
  ) {
    reasons.push({
      field: 'intrinsicMultipliers.disorderMultFactor',
      reason: '紊乱同时存在动态与固定输入，旧下方非默认修正无法同时等价',
      oldValue: intrinsic.disorderMultFactor,
      triggerSamples: describeTriggerSamples([...zeroTotalSamples, ...nonzeroTotalSamples]),
    })
  }

  let multiplierCorrectionPercent = DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT
  if (hasMultiplierFactorOverride && usesFinalMultiplierOverride) {
    multiplierCorrectionPercent = normalizeLegacyMultiplierFactorPercent(multiplierFactor)
  } else {
    const correctionField = LEGACY_CORRECTION_FIELD_BY_DAMAGE_TYPE[skill.damageType]
    if (correctionField && intrinsic) {
      multiplierCorrectionPercent = intrinsic[correctionField]
    } else if (skill.damageType === 'disorder' && hasZeroTotalSample && intrinsic) {
      multiplierCorrectionPercent = intrinsic.disorderMultFactor
    }
  }

  const disorderBaseMult = intrinsic ? intrinsic.disorderMult : 0
  const disorderCorrectionPercent = intrinsic
    ? intrinsic.disorderMultFactor
    : DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT
  const isPolarDisorder =
    skill.damageType === 'disorder' &&
    (disorderBaseMult !== 0 ||
      Math.abs(disorderCorrectionPercent / 100 - 1) > POLAR_DISORDER_EPSILON)

  const definition = {
    multiplierMode,
    multiplierTalentLevelKey:
      multiplierMode === 'growth' ? multiplierTalentLevelKey : null,
    baseMult:
      multiplierMode === 'event' ? 0 : (readFiniteNumber(skill.baseMult) ?? 0),
    multiplierCorrectionPercent,
    isPolarDisorder,
  }
  if (multiplierMode === 'growth') {
    definition.damagePercentage = Number(skill.damagePercentage)
    definition.damagePercentageGrowth =
      readFiniteNumber(skill.damagePercentageGrowth) ?? 0
  }

  if (reasons.length > 0) {
    return {
      status: 'rejected',
      multiplierMode,
      multiplierCorrectionPercent: null,
      isPolarDisorder: null,
      reasons,
      evidence: {
        source: modeSource,
        sampleCount: samples.length,
        zeroTotalSampleCount: zeroTotalSamples.length,
        usesFinalMultiplierOverride,
        settlementEnabled: intrinsic != null,
      },
    }
  }

  return {
    status: 'accepted',
    skill: buildConvertedSkill(skill, definition, intrinsic),
    multiplierMode,
    multiplierCorrectionPercent,
    isPolarDisorder,
    reasons: [],
    evidence: {
      source: modeSource,
      sampleCount: samples.length,
      zeroTotalSampleCount: zeroTotalSamples.length,
      usesFinalMultiplierOverride,
      settlementEnabled: intrinsic != null,
    },
  }
}
function resolveCurrentSkillConversion(skill) {
  const request = cloneRecord(skill)
  if (hasDefinedField(request, 'intrinsicMultipliers')) {
    const settlement = normalizeSkillIntrinsicMultipliers(request.intrinsicMultipliers)
    if (settlement) request.intrinsicMultipliers = settlement
    else delete request.intrinsicMultipliers
  }
  let definition
  try {
    definition = normalizeSkillMultiplierDefinition(request, {
      damageType: skill.damageType,
    })
  } catch (error) {
    const field = typeof error?.field === 'string' ? error.field : 'multiplierMode'
    return {
      status: 'rejected',
      multiplierMode: null,
      multiplierCorrectionPercent: null,
      isPolarDisorder: null,
      reasons: [
        {
          field,
          reason: String(error?.message ?? error),
          oldValue: readSkillFieldForReport(skill, field),
        },
      ],
      evidence: { source: 'current-format', settlementEnabled: false },
    }
  }
  const settlement = normalizeSkillIntrinsicMultipliers(skill.intrinsicMultipliers)
  return {
    status: 'accepted',
    skill: buildConvertedSkill(skill, definition, settlement),
    multiplierMode: definition.multiplierMode,
    multiplierCorrectionPercent: definition.multiplierCorrectionPercent,
    isPolarDisorder: definition.isPolarDisorder,
    reasons: [],
    evidence: { source: 'current-format', settlementEnabled: settlement != null },
  }
}
export function resolveSkillConversion(skill, options = {}) {
  if (!isPlainRecord(skill)) {
    return {
      status: 'rejected',
      multiplierMode: null,
      multiplierCorrectionPercent: null,
      isPolarDisorder: null,
      reasons: [{ field: 'id', reason: '招式定义不是对象', oldValue: skill }],
      evidence: { source: 'invalid', settlementEnabled: false },
    }
  }
  const format = classifySkillDefinitionFormat(skill)
  if (format.kind === 'mixed-retired') {
    return {
      status: 'rejected',
      multiplierMode: null,
      multiplierCorrectionPercent: null,
      isPolarDisorder: null,
      reasons: format.retiredFields.map((field) => ({
        field,
        reason: '新旧非决算倍率字段不兼容（Spec §2.2）',
        oldValue: readSkillFieldForReport(skill, field),
      })),
      evidence: { source: 'mixed-retired', settlementEnabled: false },
    }
  }
  if (format.kind === 'current') {
    return resolveCurrentSkillConversion(skill)
  }
  if (format.kind === 'legacy-explicit') {
    const explicit = resolveExplicitLegacySkillMultiplierMode(skill)
    return resolveLegacySkillConversion(skill, {
      ...options,
      multiplierMode: explicit.multiplierMode,
      multiplierTalentLevelKey: explicit.multiplierTalentLevelKey,
      modeSource: 'legacy-explicit',
    })
  }
  return resolveLegacySkillConversion(skill, options)
}
