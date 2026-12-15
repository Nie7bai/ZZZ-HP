/**
 * 招式倍率一次性存量转换与方案预检（Spec §5、K8–K9）。
 *
 * 纯离线模块：把旧 baseMult、baseMultFactor 和 intrinsicMultipliers 中的非决算
 * 字段转换为现行 multiplierMode、单一 multiplierCorrectionPercent、
 * isPolarDisorder 与仅含 settlementDmgMult 的决算对象。不访问数据库、服务或
 * 浏览器状态；CLI 只读写显式传入的文件。
 *
 * 三层职责：
 * - resolveSkillConversion 解析并转换单条招式，返回对拍证据或拒绝原因。
 * - convertSkillCatalogueBatch 以批次为原子单位：任一输入被拒绝时整批拒绝。
 * - precheckSchemeConversion 读取切换前真实目录和引用它的方案，把
 *   extraMods.baseMult 作为准备项加值交给同一行转换检查。
 *
 * 旧克隆版本可能已带 multiplierMode:'fixed'|'growth'，该字段本身不代表本轮
 * 现行格式：若记录仍带退役字段，按旧模式的显式 fixed/growth 解释（§5.2）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT,
  SKILL_TALENT_LEVEL_KEYS,
  computeSkillGrowthBaseMultPercent,
  findIncompatibleSkillMultiplierFields,
  isLegacyFixedZeroSkillDefinition,
  normalizeSkillIntrinsicMultipliers,
  normalizeSkillMultiplierDefinition,
  resolveSkillTalentLevelKey,
  isSkillCloneSource,
  supportsSkillGrowth,
} from '../src/shared/skillDefinition.js'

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
const LEGACY_FINAL_MULTIPLIER_DAMAGE_TYPES = new Set(['disorder', 'turbulence'])

const POLAR_DISORDER_EPSILON = 1e-9

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isPlainRecord(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 读取有限数值；接受数字或去空白后非空的数字字符串。
 *
 * @param {unknown} value
 * @returns {number | null}
 */
function readFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * @param {Record<string, any>} value
 * @returns {Record<string, any>}
 */
function cloneRecord(value) {
  return structuredClone(value)
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isSkillTalentLevelKey(value) {
  return typeof value === 'string' && SKILL_TALENT_LEVEL_KEYS.includes(value)
}

/**
 * @param {Record<string, any>} value
 * @param {string} field
 * @returns {boolean}
 */
function hasDefinedField(value, field) {
  return Object.hasOwn(value, field) && value[field] !== undefined
}

/**
 * 按旧 normalizeIntrinsicMultipliers 的读法还原旧下方值：基础值缺失回落
 * 100 / 0，null 作为 0；三个修正非正或非有限回落 100。
 *
 * @param {unknown} value
 * @returns {Record<string, number> | null}
 */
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

/**
 * 旧倍率因子的百分点读法：1–10 视为倍率比（×100），正的其他值按百分数，
 * 零、负数或非有限值默认 100。
 *
 * @param {unknown} value
 * @returns {number}
 */
export function normalizeLegacyMultiplierFactorPercent(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT
  }
  if (numeric <= 10) return numeric * 100
  return numeric
}

/**
 * 旧等级键：有效 radianceTalentKey 优先，否则按 skillTypes 推断。
 *
 * @param {Record<string, any>} skill
 * @returns {string | null}
 */
export function readLegacySkillTalentLevelKey(skill) {
  if (isSkillTalentLevelKey(skill.radianceTalentKey)) return skill.radianceTalentKey
  return resolveSkillTalentLevelKey(skill.skillTypes)
}

/**
 * 旧记录无显式模式时的推断：multSource === 'nanoka'、可成长伤害类型、可推断
 * 等级键、一级倍率有限四者同时成立才是成长；其余按旧基准倍率是否非零区分
 * 固定与事件。
 *
 * @param {Record<string, any>} skill
 * @returns {{ multiplierMode: 'fixed' | 'growth' | 'event', multiplierTalentLevelKey: string | null }}
 */
export function resolveLegacySkillMultiplierMode(skill) {
  const talentLevelKey = readLegacySkillTalentLevelKey(skill)
  const canGrow =
    skill.multSource === 'nanoka' &&
    (skill.damageType === 'direct' || supportsSkillGrowth(skill.damageType)) &&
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

/**
 * 旧克隆记录已带 multiplierMode:'fixed'|'growth' 时的显式模式解析（§5.2）。
 * 与冻结基线 resolveSkillMultiplierSettings 一致：成长需可成长类型和有效等级键，
 * 否则按旧规则回落固定。
 *
 * @param {Record<string, any>} skill
 * @returns {{ multiplierMode: 'fixed' | 'growth' | 'event', multiplierTalentLevelKey: string | null }}
 */
export function resolveExplicitLegacySkillMultiplierMode(skill) {
  if (skill.multiplierMode === 'growth') {
    const talentLevelKey = isSkillTalentLevelKey(skill.multiplierTalentLevelKey)
      ? skill.multiplierTalentLevelKey
      : null
    if ((skill.damageType === 'direct' || supportsSkillGrowth(skill.damageType)) && talentLevelKey != null) {
      return { multiplierMode: 'growth', multiplierTalentLevelKey: talentLevelKey }
    }
  }
  // 显式 fixed 但旧基准倍率为 0：旧入口按事件取值回落（§5.1 第 1 项）。
  if ((readFiniteNumber(skill.baseMult) ?? 0) === 0) {
    return { multiplierMode: 'event', multiplierTalentLevelKey: null }
  }
  return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
}

/**
 * 判定输入文档的格式种类（§2.2、§5.2）。
 *
 * - mixed-retired：带本轮才有的 multiplierCorrectionPercent / isPolarDisorder /
 *   multiplierMode:'event'，又夹带退役字段，必须拒绝。
 * - legacy-explicit：退役字段 + 旧克隆显式 fixed/growth，按旧模式解释。
 * - legacy-inferred：只带旧字段，按旧入口推断。
 * - current：无退役字段且带现行字段，走共享严格校验。
 *
 * @param {Record<string, any>} skill
 * @returns {{ kind: 'current' | 'legacy-explicit' | 'legacy-inferred' | 'mixed-retired', retiredFields: string[], currentOnlyMarkers: string[] }}
 */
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

/**
 * @param {string | null} talentLevelKey
 * @param {Record<string, number[]> | number[] | null | undefined} availableLevels
 * @returns {number[]}
 */
function resolveAvailableTalentLevels(talentLevelKey, availableLevels) {
  if (availableLevels && !Array.isArray(availableLevels) && Array.isArray(availableLevels[talentLevelKey])) {
    return availableLevels[talentLevelKey]
  }
  if (Array.isArray(availableLevels)) return availableLevels
  return DEFAULT_AVAILABLE_TALENT_LEVELS
}

/**
 * 生成对拍样本：成长模式取各可用等级，固定与事件模式取一个样本；每个等级
 * 同时核对无加值和外层按引用传入的准备项。position 只用于拒绝定位。
 *
 * @param {Record<string, any>} skill
 * @param {{ multiplierMode?: string, multiplierTalentLevelKey?: string | null, availableLevels?: Record<string, number[]> | number[] | null, preparedExtras?: Array<Record<string, any>> }} [options]
 * @returns {Array<{ level: number | null, position: unknown, effectiveBaseMult: number, extraBaseMult: number, totalBaseMult: number }>}
 */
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

/**
 * @param {Array<Record<string, any>>} samples
 * @returns {Array<Record<string, any>>}
 */
function describeTriggerSamples(samples) {
  return samples.map((sample) => ({
    level: sample.level,
    position: sample.position,
    extraBaseMult: sample.extraBaseMult,
    effectiveBaseMult: sample.effectiveBaseMult,
    totalBaseMult: sample.totalBaseMult,
  }))
}

/**
 * 用现行定义构建迁移后的招式对象，保留原 ID、关系、版本和其他非目标字段。
 *
 * @param {Record<string, any>} skill
 * @param {Record<string, any>} definition
 * @param {{ settlementDmgMult: number } | null} settlementMultipliers
 * @returns {Record<string, any>}
 */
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

/**
 * @param {unknown} preparedExtraMods
 * @param {number} index
 * @param {unknown} skill
 * @returns {Array<{ position: unknown, baseMult: number, settlementMult: number }>}
 */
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

/**
 * @param {Record<string, any>} skill
 * @param {string} field
 * @returns {unknown}
 */
function readSkillFieldForReport(skill, field) {
  if (field.startsWith('intrinsicMultipliers.')) {
    const key = field.slice('intrinsicMultipliers.'.length)
    return isPlainRecord(skill.intrinsicMultipliers)
      ? skill.intrinsicMultipliers[key]
      : undefined
  }
  return skill[field]
}

/**
 * 解析并转换单条旧格式招式。
 *
 * 只处理 §5 的三个实际倍率分支：旧 baseMultFactor 非默认覆写、确定最终倍率
 * 覆写的紊乱/乱流、以及旧下方修正/基础值。无法证明等价的输入返回拒绝原因，
 * 触发分支的样本 position 与加值一并写入原因（§5.2）。
 *
 * @param {Record<string, any>} skill
 * @param {{ multiplierMode?: 'fixed' | 'growth' | 'event', multiplierTalentLevelKey?: string | null, modeSource?: string, availableLevels?: Record<string, number[]> | number[] | null, preparedExtras?: Array<Record<string, any>> }} [options]
 * @returns {Record<string, any>}
 */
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

/**
 * 用共享规范校验已带现行字段的输入，并按同一规则重建目标字段。
 *
 * 先对原材料调用共享退役字段检查（§2.2），再规范化决算对象；不在严格校验前
 * 静默清理退役字段。
 *
 * @param {Record<string, any>} skill
 * @returns {Record<string, any>}
 */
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

/**
 * 单条招式入口：先分类输入格式，再按 §2.2 / §5.2 分派。
 *
 * @param {Record<string, any>} skill
 * @param {{ index?: number, availableLevels?: Record<string, number[]> | number[] | null, preparedExtras?: Array<Record<string, any>> }} [options]
 * @returns {Record<string, any>}
 */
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

/**
 * 列出招式上残留的退役非决算字段，用于验证转换结果。
 *
 * @param {Record<string, any>} skill
 * @returns {string[]}
 */
export function findRetiredSkillMultiplierFields(skill) {
  return findIncompatibleSkillMultiplierFields(skill)
}

/**
 * @param {Array<Record<string, any>>} results
 * @returns {{ fixedCount: number, growthCount: number, eventCount: number, settlementEnabledCount: number, polarDisorderCount: number, nonDefaultCorrectionCount: number }}
 */
function summarizeConvertedSkills(results) {
  const summary = {
    fixedCount: 0,
    growthCount: 0,
    eventCount: 0,
    settlementEnabledCount: 0,
    polarDisorderCount: 0,
    nonDefaultCorrectionCount: 0,
  }
  for (const result of results) {
    const skill = result.skill
    if (skill.multiplierMode === 'fixed') summary.fixedCount += 1
    else if (skill.multiplierMode === 'growth') summary.growthCount += 1
    else if (skill.multiplierMode === 'event') summary.eventCount += 1
    if (isPlainRecord(skill.intrinsicMultipliers)) summary.settlementEnabledCount += 1
    if (skill.isPolarDisorder === true) summary.polarDisorderCount += 1
    if (skill.multiplierCorrectionPercent !== DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT) {
      summary.nonDefaultCorrectionCount += 1
    }
  }
  return summary
}

/**
 * 技能组成员排序，与前端 `sortSkillGroupMembers` 一致（order，其次 skillId）。
 *
 * @param {unknown} members
 * @returns {Array<Record<string, any>>}
 */
function sortSkillGroupMembers(members) {
  return (Array.isArray(members) ? members.filter(isPlainRecord) : []).sort(
    (left, right) =>
      (Number(left.order) || 0) - (Number(right.order) || 0) ||
      String(left.skillId ?? '').localeCompare(String(right.skillId ?? '')),
  )
}

/**
 * @param {unknown} group
 * @returns {string}
 */
function readSkillGroupMemberSignature(group) {
  if (!isPlainRecord(group)) return ''
  return sortSkillGroupMembers(group.members)
    .map(
      (member) =>
        String(Number(member.order) || 0) +
        ':' +
        String(member.skillId ?? '') +
        ':' +
        String(Number(member.count) || 0),
    )
    .join('|')
}

/**
 * 组合方案内组与切换前预设组：预设组按实际目录优先；同 ID 成员不一致时视为
 * 无法确认实际生效组成（依据不足）。
 *
 * @param {unknown} presetGroups
 * @param {unknown} schemeGroups
 * @returns {(groupId: string) => { group: Record<string, any> | null, conflict: boolean }}
 */
function createSkillGroupResolver(presetGroups, schemeGroups) {
  const presetById = new Map()
  for (const group of Array.isArray(presetGroups) ? presetGroups : []) {
    if (isPlainRecord(group) && typeof group.id === 'string' && !presetById.has(group.id)) {
      presetById.set(group.id, group)
    }
  }
  const schemeById = new Map()
  for (const group of Array.isArray(schemeGroups) ? schemeGroups : []) {
    if (isPlainRecord(group) && typeof group.id === 'string' && !schemeById.has(group.id)) {
      schemeById.set(group.id, group)
    }
  }
  return (groupId) => {
    const preset = presetById.get(groupId) ?? null
    const scheme = schemeById.get(groupId) ?? null
    if (
      preset &&
      scheme &&
      readSkillGroupMemberSignature(preset) !== readSkillGroupMemberSignature(scheme)
    ) {
      return { group: null, conflict: true }
    }
    return { group: preset ?? scheme, conflict: false }
  }
}

/**
 * 招式的倍率相关原始签名，用于判断同 ID 跨分区定义是否一致。
 *
 * @param {Record<string, any>} skill
 * @returns {string}
 */
function createSkillDefinitionSignature(skill) {
  const intrinsic = isPlainRecord(skill?.intrinsicMultipliers)
    ? normalizeLegacyIntrinsicMultipliers(skill.intrinsicMultipliers)
    : null
  return JSON.stringify({
    damageType: String(skill?.damageType ?? ''),
    skillTypes: Array.isArray(skill?.skillTypes)
      ? [...new Set(skill.skillTypes.map(String))].sort()
      : [],
    multiplierMode: skill?.multiplierMode ?? null,
    multiplierTalentLevelKey: skill?.multiplierTalentLevelKey ?? null,
    multiplierCorrectionPercent: readFiniteNumber(skill?.multiplierCorrectionPercent),
    isPolarDisorder: skill?.isPolarDisorder === true,
    baseMult: readFiniteNumber(skill?.baseMult) ?? 0,
    baseMultFactor: readFiniteNumber(skill?.baseMultFactor) ?? 100,
    damagePercentage: readFiniteNumber(skill?.damagePercentage),
    damagePercentageGrowth: readFiniteNumber(skill?.damagePercentageGrowth),
    settlementMult: readFiniteNumber(skill?.settlementMult),
    multSource: skill?.multSource ?? null,
    intrinsic,
  })
}

/**
 * 持续跟随副本与源招式的旧语义签名：显式旧 fixed/growth 与无模式旧记录的推断
 * 结果都归一到实际模式，供判断两者是否可以明确对拍。
 *
 * @param {Record<string, any>} skill
 * @returns {string | null}
 */
function createFollowComparableSignature(skill) {
  if (!isPlainRecord(skill)) return null
  const format = classifySkillDefinitionFormat(skill)
  if (format.kind === 'current' || format.kind === 'mixed-retired') return null
  const settings =
    format.kind === 'legacy-explicit'
      ? resolveExplicitLegacySkillMultiplierMode(skill)
      : resolveLegacySkillMultiplierMode(skill)
  const intrinsic = isPlainRecord(skill.intrinsicMultipliers)
    ? normalizeLegacyIntrinsicMultipliers(skill.intrinsicMultipliers)
    : null
  return JSON.stringify({
    damageType: String(skill.damageType ?? ''),
    skillTypes: Array.isArray(skill.skillTypes)
      ? [...new Set(skill.skillTypes.map(String))].sort()
      : [],
    settings,
    baseMult: readFiniteNumber(skill.baseMult) ?? 0,
    baseMultFactor: readFiniteNumber(skill.baseMultFactor) ?? 100,
    damagePercentage: readFiniteNumber(skill.damagePercentage),
    damagePercentageGrowth: readFiniteNumber(skill.damagePercentageGrowth),
    settlementMult: readFiniteNumber(skill.settlementMult),
    intrinsic,
  })
}

/**
 * 持续跟随副本按实际有效源（预设目录）核对并转换：源缺失或副本与源定义无法
 * 明确对拍时拒绝；能对拍时沿用源的有效定义，保留副本 ID、关系与版本字段。
 *
 * @param {Record<string, any>} skill
 * @param {{ presetSkillById?: Map<string, Record<string, any>> | null, availableLevels?: Record<string, number[]> | number[] | null, preparedExtras?: Array<Record<string, any>> }} [options]
 * @returns {Record<string, any>}
 */
function resolveFollowCloneConversion(skill, options = {}) {
  const sourceId =
    typeof skill.clonedFromSkillId === 'string' ? skill.clonedFromSkillId.trim() : ''
  const reject = (reason, oldValue) => ({
    status: 'rejected',
    multiplierMode: null,
    multiplierCorrectionPercent: null,
    isPolarDisorder: null,
    reasons: [{ field: 'clonedFromSkillId', reason, oldValue }],
    evidence: { source: 'clone-follow', settlementEnabled: false },
  })
  if (!sourceId) {
    return reject('持续跟随副本缺少源招式映射，无法确认实际生效定义（依据不足）', null)
  }
  const source = options.presetSkillById?.get(sourceId) ?? null
  if (!source) {
    return reject('持续跟随副本的源招式在切换前目录中缺少定义', sourceId)
  }
  if (!isSkillCloneSource(source)) {
    return reject('持续跟随副本的源招式不是可用克隆源，无法确认实际生效定义', sourceId)
  }
  if (createFollowComparableSignature(source) !== createFollowComparableSignature(skill)) {
    return reject('持续跟随副本与源招式定义不一致，无法确认实际生效输入（依据不足）', sourceId)
  }
  const convertedSource = resolveSkillConversion(source, {
    availableLevels: options.availableLevels,
    preparedExtras: options.preparedExtras,
  })
  if (convertedSource.status !== 'accepted') {
    return {
      ...convertedSource,
      reasons: (convertedSource.reasons ?? []).map((reason) => ({
        ...reason,
        sourceSkillId: sourceId,
        reason: '持续跟随副本按源招式核对：' + reason.reason,
      })),
    }
  }
  const converted = cloneRecord(skill)
  delete converted.baseMultFactor
  for (const field of [
    'multiplierMode',
    'multiplierTalentLevelKey',
    'baseMult',
    'multiplierCorrectionPercent',
    'isPolarDisorder',
  ]) {
    converted[field] = convertedSource.skill[field]
  }
  if (convertedSource.skill.multiplierMode === 'growth') {
    converted.damagePercentage = convertedSource.skill.damagePercentage
    converted.damagePercentageGrowth = convertedSource.skill.damagePercentageGrowth
  } else {
    delete converted.damagePercentage
    delete converted.damagePercentageGrowth
  }
  if (isPlainRecord(convertedSource.skill.intrinsicMultipliers)) {
    converted.intrinsicMultipliers = { ...convertedSource.skill.intrinsicMultipliers }
  } else {
    delete converted.intrinsicMultipliers
  }
  return {
    ...convertedSource,
    skill: converted,
    evidence: {
      ...convertedSource.evidence,
      source: 'clone-follow',
      followSourceSkillId: sourceId,
    },
  }
}

/**
 * 按实际分区与 ID 优先级解析方案引用：预设优先；同 ID 跨分区定义不同时拒绝
 * 并报告依据不足；显式自建引用优先核对自建分区。
 *
 * @param {Record<string, any>} reference
 * @param {Map<string, Record<string, any>>} presetSkillById
 * @param {Map<string, Record<string, any>>} customSkillById
 * @returns {{ skill?: Record<string, any>, missing?: string, conflict?: string }}
 */
function resolveReferenceDefinition(reference, presetSkillById, customSkillById) {
  const skillId = reference?.skillId
  const preset = presetSkillById.get(skillId) ?? null
  const custom = customSkillById.get(skillId) ?? null
  const conflict =
    preset &&
    custom &&
    createSkillDefinitionSignature(preset) !== createSkillDefinitionSignature(custom)
      ? '同 ID 招式在切换前预设目录与自建分区定义不同，无法确认实际生效定义（依据不足）'
      : null
  if (reference?.skillSource === 'custom') {
    if (conflict) return { conflict }
    if (!custom) {
      return {
        missing: preset
          ? '方案引用标记为自建，但切换前自建分区缺少定义（仅预设同 ID 存在，依据不足）'
          : '方案引用的招式在切换前自建与预设目录中缺少有效定义',
      }
    }
    return { skill: custom }
  }
  if (reference?.skillSource === 'preset') {
    if (conflict) return { conflict }
    if (!preset) {
      return {
        missing: custom
          ? '方案引用标记为预设，但切换前预设目录缺少定义（仅自建同 ID 存在，依据不足）'
          : '方案引用的招式在切换前自建与预设目录中缺少有效定义',
      }
    }
    return { skill: preset }
  }
  if (conflict) return { conflict }
  if (preset) return { skill: preset }
  if (custom) return { skill: custom }
  return { missing: '方案引用的招式在切换前自建与预设目录中缺少有效定义' }
}

/**
 * 方案引用的定位信息：普通招式记 scheme/slot/prepared，组成员再加 group/member。
 *
 * @param {Record<string, any>} reference
 * @returns {Record<string, any>}
 */
function readReferencePosition(reference) {
  const position = {
    schemeId: reference.schemeId,
    slotIndex: reference.slotIndex,
    preparedIndex: reference.preparedIndex,
    preparedId: reference.preparedId,
  }
  if (reference.skillGroupId) {
    position.skillGroupId = reference.skillGroupId
    position.memberIndex = reference.memberIndex
    position.memberOrder = reference.memberOrder
  }
  return position
}

/**
 * 批次原子包装。任一输入被拒绝时整批拒绝：全部输入记为「批次拒绝」，
 * document 为 null，writeCount 为 0，并给出触发拒绝的记录。
 *
 * 外层通过 options.preparedExtraMods 按引用提供准备项加值与位置：
 * { skillIndex, skillId, position, baseMult, settlementMult }。
 *
 * @param {Record<string, any>} snapshot 含 skills 数组的快照对象
 * @param {{ availableLevels?: Record<string, number[]> | number[] | null, preparedExtraMods?: Array<Record<string, any>> }} [options]
 * @returns {Record<string, any>}
 */
/**
 * 批次原子执行：输入为跨分区条目（预设 skills 与方案 customSkills），任一输入
 * 被拒绝时整批拒绝，全部输入记为「批次拒绝」并定位触发记录。
 *
 * 持续跟随副本按预设目录中的实际有效源核对；其他输入交给单条转换入口。
 *
 * @param {Array<{ partition?: string, index: number, skill: Record<string, any> }>} entries
 * @param {{ availableLevels?: Record<string, number[]> | number[] | null, preparedExtraMods?: Array<Record<string, any>>, presetSkillById?: Map<string, Record<string, any>> | null }} [options]
 * @returns {Record<string, any>}
 */
function convertSkillBatch(entries, options = {}) {
  const preparedExtraMods = Array.isArray(options.preparedExtraMods)
    ? options.preparedExtraMods
    : []
  const availableLevels = options.availableLevels ?? null
  let presetSkillById = options.presetSkillById ?? null
  if (!presetSkillById) {
    presetSkillById = new Map()
    for (const entry of entries) {
      if ((entry.partition ?? 'skills') !== 'skills') continue
      const skill = entry.skill
      if (isPlainRecord(skill) && typeof skill.id === 'string' && !presetSkillById.has(skill.id)) {
        presetSkillById.set(skill.id, skill)
      }
    }
  }
  const results = entries.map((entry) => {
    const partition = entry.partition ?? 'skills'
    const skill = entry.skill
    const preparedExtras = collectPreparedExtrasForSkill(preparedExtraMods, entry.index, skill)
    const format = isPlainRecord(skill) ? classifySkillDefinitionFormat(skill) : null
    const followClone =
      isPlainRecord(skill) &&
      skill.cloneRelationMode === 'follow' &&
      (format.kind === 'legacy-explicit' || format.kind === 'legacy-inferred')
    const result = followClone
      ? resolveFollowCloneConversion(skill, { presetSkillById, availableLevels, preparedExtras })
      : resolveSkillConversion(skill, { index: entry.index, availableLevels, preparedExtras })
    return {
      partition,
      index: entry.index,
      skillId: isPlainRecord(skill) ? skill.id : undefined,
      ...result,
    }
  })
  const triggeringResults = results.filter((result) => result.status !== 'accepted')
  const baseReport = {
    version: OFFLINE_CONVERSION_VERSION,
    totalInputs: results.length,
  }

  if (triggeringResults.length > 0) {
    const triggerIndexes = triggeringResults.map((result) => result.index)
    return {
      ...baseReport,
      status: 'rejected',
      acceptedCount: 0,
      rejectedCount: results.length,
      writeCount: 0,
      document: null,
      documents: null,
      counts: null,
      inputs: results.map((result) =>
        result.status !== 'accepted'
          ? {
              partition: result.partition,
              index: result.index,
              skillId: result.skillId,
              status: 'batch-rejected',
              reasons: result.reasons ?? [],
            }
          : {
              partition: result.partition,
              index: result.index,
              skillId: result.skillId,
              status: 'batch-rejected',
              reasons: [
                {
                  field: 'batch',
                  reason: '同批输入 #' + triggerIndexes.join(', #') + ' 未通过预检，整批拒绝',
                  oldValue: null,
                },
              ],
            },
      ),
      triggers: triggeringResults.map((result) => ({
        partition: result.partition,
        index: result.index,
        skillId: result.skillId,
        reasons: result.reasons ?? [],
      })),
    }
  }

  const documents = { skills: [], customSkills: [] }
  for (const result of results) {
    if (result.partition === 'customSkills') documents.customSkills.push(result.skill)
    else documents.skills.push(result.skill)
  }
  return {
    ...baseReport,
    status: 'accepted',
    acceptedCount: results.length,
    rejectedCount: 0,
    writeCount: results.length,
    document: null,
    documents,
    counts: summarizeConvertedSkills(results),
    inputs: results.map((result) => ({
      partition: result.partition,
      index: result.index,
      skillId: result.skillId,
      status: 'accepted',
      multiplierMode: result.multiplierMode,
      multiplierCorrectionPercent: result.multiplierCorrectionPercent,
      isPolarDisorder: result.isPolarDisorder,
      evidence: result.evidence,
    })),
    triggers: [],
  }
}

/**
 * 目录快照批次：以 skills 数组为批次输入，通过时写回同一快照的其他分区。
 *
 * 外层通过 options.preparedExtraMods 按引用提供准备项加值与位置：
 * { skillIndex, skillId, position, baseMult, settlementMult }。
 *
 * @param {Record<string, any>} snapshot 含 skills 数组的快照对象
 * @param {{ availableLevels?: Record<string, number[]> | number[] | null, preparedExtraMods?: Array<Record<string, any>> }} [options]
 * @returns {Record<string, any>}
 */
export function convertSkillCatalogueBatch(snapshot, options = {}) {
  if (!isPlainRecord(snapshot) || !Array.isArray(snapshot.skills)) {
    throw new TypeError('convertSkillCatalogueBatch 需要包含 skills 数组的快照对象')
  }
  const entries = snapshot.skills.map((skill, index) => ({
    partition: 'skills',
    index,
    skill,
  }))
  const report = convertSkillBatch(entries, options)
  if (report.status !== 'accepted') return report
  const { documents, ...rest } = report
  return { ...rest, document: { ...snapshot, skills: documents.skills } }
}
/**
 * 从方案文档或 zzz-hp-schemes 导出包收集准备项引用，并转换为批次加值条目。
 *
 * 普通准备项按 `skillId` 取引用；准备项带 `skillGroupId` 时按组展开：组成员的
 * 全部 `skillId` 消费同一份 `extraMods.baseMult`，位置记录 scheme/slot/prepared
 * 与 group/member。组来自方案内 `skillGroups` 与切换前预设组，按实际 ID 优先
 * 组合；同 ID 成员不一致视为依据不足。
 *
 * @param {Record<string, any> | null} schemeDocument
 * @param {{ presetGroups?: unknown }} [options]
 * @returns {{ preparedExtraMods: Array<Record<string, any>>, references: Array<Record<string, any>>, missingGroups: Array<Record<string, any>>, ambiguousGroups: Array<Record<string, any>> }}
 */
export function collectSchemeSkillReferences(schemeDocument, options = {}) {
  const schemes = isPlainRecord(schemeDocument?.schemes) ? schemeDocument.schemes : null
  const resolveGroup = createSkillGroupResolver(options.presetGroups, schemeDocument?.skillGroups)
  const preparedExtraMods = []
  const references = []
  const missingGroups = []
  const ambiguousGroups = []
  if (!schemes) return { preparedExtraMods, references, missingGroups, ambiguousGroups }
  for (const [schemeId, scheme] of Object.entries(schemes)) {
    const slots = Array.isArray(scheme?.slots) ? scheme.slots : []
    slots.forEach((slot, slotIndex) => {
      const prepared = Array.isArray(slot?.prepared) ? slot.prepared : []
      prepared.forEach((entry, preparedIndex) => {
        if (!isPlainRecord(entry)) return
        const baseMult = readFiniteNumber(entry?.extraMods?.baseMult)
        const settlementMult = readFiniteNumber(entry?.extraMods?.settlementMult)
        const position = {
          schemeId,
          slotIndex,
          preparedIndex,
          preparedId: typeof entry.id === 'string' ? entry.id : null,
        }
        const groupId =
          typeof entry.skillGroupId === 'string' ? entry.skillGroupId.trim() : ''
        if (groupId) {
          const resolvedGroup = resolveGroup(groupId)
          if (resolvedGroup.conflict) {
            ambiguousGroups.push({ ...position, skillGroupId: groupId })
            return
          }
          if (!resolvedGroup.group) {
            missingGroups.push({ ...position, skillGroupId: groupId })
            return
          }
          const members = sortSkillGroupMembers(resolvedGroup.group.members)
          members.forEach((member, memberIndex) => {
            const skillId = typeof member?.skillId === 'string' ? member.skillId.trim() : ''
            if (!skillId) return
            const memberPosition = {
              ...position,
              skillGroupId: groupId,
              memberIndex,
              memberOrder: Number(member.order) || 0,
            }
            references.push({
              ...memberPosition,
              skillId,
              baseMult,
              settlementMult,
            })
            preparedExtraMods.push({
              skillId,
              position: memberPosition,
              baseMult: baseMult ?? 0,
              settlementMult: settlementMult ?? 0,
            })
          })
          return
        }
        if (typeof entry.skillId !== 'string' || entry.skillId === '') return
        references.push({
          ...position,
          skillId: entry.skillId,
          skillSource: entry.skillSource,
          baseMult,
          settlementMult,
        })
        preparedExtraMods.push({
          skillId: entry.skillId,
          position,
          baseMult: baseMult ?? 0,
          settlementMult: settlementMult ?? 0,
        })
      })
    })
  }
  return { preparedExtraMods, references, missingGroups, ambiguousGroups }
}

/**
 * 方案预检：读取切换前真实目录（预设 skills + skillGroups）与引用它的
 * `zzz-hp-schemes` 方案包（customSkills / skillGroups / schemes）。
 *
 * 个人招式的 `customSkills` 与预设 `skills` 共同参与同一批次；准备项
 * `extraMods.baseMult`（含技能组成员展开）交给同一行转换检查。任一引用缺定义、
 * 同 ID 依据不足或任一输入不可等价时整批拒绝；通过时保留原分区、组、方案与
 * 非倍率字段，`schemeDocument.customSkills` 就地换成现行定义。
 *
 * @param {{ catalogue: Record<string, any>, schemes?: Record<string, any> | null, availableLevels?: Record<string, number[]> | number[] | null }} input
 * @returns {Record<string, any>}
 */
export function precheckSchemeConversion(input) {
  const catalogue = input?.catalogue
  if (!isPlainRecord(catalogue) || !Array.isArray(catalogue.skills)) {
    throw new TypeError('precheckSchemeConversion 需要包含 skills 数组的 catalogue')
  }
  const schemeDocument = isPlainRecord(input?.schemes) ? input.schemes : null
  const customSkills = Array.isArray(schemeDocument?.customSkills)
    ? schemeDocument.customSkills
    : []
  const presetSkills = catalogue.skills

  const presetSkillById = new Map()
  for (const skill of presetSkills) {
    if (isPlainRecord(skill) && typeof skill.id === 'string' && !presetSkillById.has(skill.id)) {
      presetSkillById.set(skill.id, skill)
    }
  }
  const customSkillById = new Map()
  for (const skill of customSkills) {
    if (isPlainRecord(skill) && typeof skill.id === 'string' && !customSkillById.has(skill.id)) {
      customSkillById.set(skill.id, skill)
    }
  }

  const { preparedExtraMods, references, missingGroups, ambiguousGroups } =
    collectSchemeSkillReferences(schemeDocument, { presetGroups: catalogue.skillGroups })

  const referenceIssues = []
  for (const reference of references) {
    const resolved = resolveReferenceDefinition(reference, presetSkillById, customSkillById)
    if (resolved.skill) continue
    referenceIssues.push({
      ...reference,
      kind: resolved.missing ? 'missing-definition' : 'ambiguous-definition',
      reason: resolved.missing ?? resolved.conflict,
    })
  }

  const entries = [
    ...presetSkills.map((skill, index) => ({ partition: 'skills', index, skill })),
    ...customSkills.map((skill, index) => ({ partition: 'customSkills', index, skill })),
  ]
  const batchReport = convertSkillBatch(entries, {
    availableLevels: input?.availableLevels ?? null,
    preparedExtraMods,
    presetSkillById,
  })

  const blockingTriggers = []
  for (const item of missingGroups) {
    blockingTriggers.push({
      partition: 'schemes',
      index: null,
      skillId: null,
      reasons: [
        {
          field: 'skillGroupId',
          reason: '方案引用的技能组在切换前目录与方案副本中缺少定义',
          oldValue: item.skillGroupId,
          position: item,
        },
      ],
    })
  }
  for (const item of ambiguousGroups) {
    blockingTriggers.push({
      partition: 'schemes',
      index: null,
      skillId: null,
      reasons: [
        {
          field: 'skillGroupId',
          reason: '同 ID 技能组在切换前目录与方案副本中成员不一致，无法确认实际生效组成（依据不足）',
          oldValue: item.skillGroupId,
          position: item,
        },
      ],
    })
  }
  if (referenceIssues.length > 0) {
    blockingTriggers.push({
      partition: 'schemes',
      index: null,
      skillId: null,
      reasons: referenceIssues.map((issue) => ({
        field: 'skillId',
        reason: issue.reason,
        oldValue: issue.skillId,
        position: readReferencePosition(issue),
      })),
    })
  }

  const referencesBySkillId = new Map()
  for (const reference of references) {
    if (!referencesBySkillId.has(reference.skillId)) {
      referencesBySkillId.set(reference.skillId, [])
    }
    referencesBySkillId.get(reference.skillId).push(reference)
  }
  const missingReferences = referenceIssues.filter(
    (issue) => issue.kind === 'missing-definition',
  )
  const attachReferences = (inputResult) => ({
    ...inputResult,
    references: referencesBySkillId.get(inputResult.skillId) ?? [],
  })
  const schemeReferences = references

  if (batchReport.status !== 'accepted' || blockingTriggers.length > 0) {
    const batchReason = {
      field: 'batch',
      reason: '同批方案的引用或输入未通过预检，整批拒绝',
      oldValue: null,
    }
    return {
      ...batchReport,
      status: 'rejected',
      acceptedCount: 0,
      rejectedCount: batchReport.totalInputs,
      writeCount: 0,
      document: null,
      schemeDocument: null,
      documents: null,
      counts: null,
      missingReferences,
      schemeReferences,
      inputs: (batchReport.inputs ?? []).map((inputResult) =>
        attachReferences(
          inputResult.status === 'accepted'
            ? { ...inputResult, status: 'batch-rejected', reasons: [batchReason] }
            : inputResult,
        ),
      ),
      triggers: [
        ...(batchReport.triggers ?? []).map((trigger) => ({
          ...trigger,
          references: referencesBySkillId.get(trigger.skillId) ?? [],
        })),
        ...blockingTriggers,
      ],
    }
  }

  const documents = batchReport.documents ?? { skills: [], customSkills: [] }
  const convertedSchemeDocument = Array.isArray(schemeDocument?.customSkills)
    ? { ...schemeDocument, customSkills: documents.customSkills }
    : schemeDocument
  return {
    ...batchReport,
    document: { ...catalogue, skills: documents.skills },
    schemeDocument: convertedSchemeDocument,
    documents: null,
    missingReferences,
    schemeReferences,
    inputs: batchReport.inputs.map(attachReferences),
    triggers: [],
  }
}

/**
 * @param {string[]} argv
 * @returns {Record<string, string | boolean>}
 */
export function parseOfflineConversionArguments(argv) {
  const parsed = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (typeof token !== 'string' || !token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[index + 1]
    if (next === undefined || (typeof next === 'string' && next.startsWith('--'))) {
      parsed[key] = true
      continue
    }
    parsed[key] = next
    index += 1
  }
  return parsed
}

/**
 * 比较输出路径与源输入路径：大小写不敏感，统一分隔符。
 *
 * @param {string} path
 * @returns {string}
 */
function canonicalCliPath(path) {
  return resolvePath(path).replace(/\\/g, '/').toLowerCase()
}

/**
 * 输出路径不得覆盖任何源输入，也不得与另一输出重合。
 *
 * @param {string[]} outputPaths
 * @param {string[]} sourcePaths
 * @returns {string | null}
 */
function findOutputPathConflict(outputPaths, sourcePaths) {
  const seen = new Map()
  for (const outputPath of outputPaths) {
    const canonical = canonicalCliPath(outputPath)
    if (seen.has(canonical)) {
      return '--out 与 --report 指向同一路径：' + outputPath
    }
    seen.set(canonical, outputPath)
    for (const sourcePath of sourcePaths) {
      if (canonicalCliPath(sourcePath) === canonical) {
        return '输出路径不得指向源输入：' + outputPath
      }
    }
  }
  return null
}

/**
 * CLI：显式输入、输出和引用材料。拒绝时不写候选、不覆盖原字节；通过时写候选，
 * 重跑输出字节一致。
 *
 * 参数：
 * - --catalogue <path> 切换前目录快照（含 skills、skillGroups）。
 * - --schemes <path> 引用方案（zzz-hp-schemes 包），可选。
 * - --available-levels <path> 等级范围 JSON，可选。
 * - --out <path> 通过时写候选；拒绝时忽略。传 --schemes 时直接写现行方案文件
 *   本身（type:'zzz-hp-schemes'，customSkills 换为现行定义），未传时写原生目录
 *   快照。
 * - --report <path> 总账报告；缺省写 stdout。
 *
 * --out / --report 不得指向任一源输入或彼此同一路径。退出码：0 = 全部通过对拍；
 * 1 = 批次拒绝；2 = 参数、路径冲突或读取错误。
 *
 * @param {string[]} argv
 * @returns {number}
 */
export function runOfflineConversionCli(argv) {
  const args = parseOfflineConversionArguments(argv)
  const cataloguePath = typeof args.catalogue === 'string' ? args.catalogue : null
  if (!cataloguePath) {
    process.stderr.write('缺少 --catalogue <path>\n')
    return 2
  }
  const schemesPath = typeof args.schemes === 'string' ? args.schemes : null
  const availableLevelsPath =
    typeof args['available-levels'] === 'string' ? args['available-levels'] : null
  const outPath = typeof args.out === 'string' ? args.out : null
  const reportPath = typeof args.report === 'string' ? args.report : null
  const inputPaths = {
    catalogue: cataloguePath,
    schemes: schemesPath,
    availableLevels: availableLevelsPath,
  }
  const sourcePaths = [cataloguePath, schemesPath, availableLevelsPath].filter(
    (path) => typeof path === 'string',
  )
  const outputPaths = [outPath, reportPath].filter((path) => typeof path === 'string')
  const pathConflict = findOutputPathConflict(outputPaths, sourcePaths)
  if (pathConflict) {
    process.stderr.write('输出路径冲突：' + pathConflict + '\n')
    return 2
  }
  let catalogue
  let schemeDocument = null
  let availableLevels = null
  try {
    catalogue = JSON.parse(readFileSync(cataloguePath, 'utf8'))
    if (schemesPath) {
      schemeDocument = JSON.parse(readFileSync(schemesPath, 'utf8'))
    }
    if (availableLevelsPath) {
      availableLevels = JSON.parse(readFileSync(availableLevelsPath, 'utf8'))
    }
  } catch (error) {
    process.stderr.write('读取输入失败：' + (error instanceof Error ? error.message : String(error)) + '\n')
    return 2
  }
  let result
  try {
    result = schemeDocument
      ? precheckSchemeConversion({ catalogue, schemes: schemeDocument, availableLevels })
      : convertSkillCatalogueBatch(catalogue, { availableLevels })
  } catch (error) {
    process.stderr.write('预检失败：' + (error instanceof Error ? error.message : String(error)) + '\n')
    return 2
  }
  const candidateWritten = result.status === 'accepted' && outPath != null
  if (candidateWritten) {
    const candidate = schemeDocument ? result.schemeDocument : result.document
    writeFileSync(outPath, JSON.stringify(candidate, null, 2) + '\n', 'utf8')
  }
  const summary = {
    version: OFFLINE_CONVERSION_VERSION,
    status: result.status,
    totalInputs: result.totalInputs,
    acceptedCount: result.acceptedCount,
    rejectedCount: result.rejectedCount,
    writeCount: result.writeCount,
    candidatePath: candidateWritten ? outPath : null,
    inputPaths,
  }
  const report = { ...result, summary, candidatePath: summary.candidatePath, inputPaths }
  delete report.document
  delete report.schemeDocument
  delete report.documents
  const serializedReport = JSON.stringify(report, null, 2) + '\n'
  if (reportPath) {
    writeFileSync(reportPath, serializedReport, 'utf8')
  }
  process.stdout.write(JSON.stringify(summary) + '\n')
  return result.status === 'accepted' ? 0 : 1
}
const isCliEntry =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(process.argv[1]).href === import.meta.url

if (isCliEntry) {
  process.exitCode = runOfflineConversionCli(process.argv.slice(2))
}
