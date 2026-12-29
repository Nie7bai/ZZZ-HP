/**
 * 招式定义共享纯函数（Spec §2.2–§2.4）。
 *
 * 前端 `zzz-hp/src/utils/skillTalentLevels.ts` 与后端服务共同引用本模块，
 * 让创建来源补录、倍率设置解析、源判定和克隆定义继承只有一份实现。
 * 所有函数只读取入参，不访问数据库、浏览器状态或运行时代码。
 */

/** @typedef {'basic' | 'dodge' | 'assist' | 'special' | 'chainUltimate'} SkillTalentLevelKey */
/** @typedef {'nanoka' | 'manual' | 'clone'} SkillCreationSource */
/** @typedef {'fixed' | 'growth' | 'event'} SkillMultiplierMode */
/** @typedef {'none' | 'follow' | 'snapshot'} SkillCloneRelationMode */

/**
 * 共享的招式文档形状。字段均可缺省，以兼容未写入新字段的旧记录。
 *
 * @typedef {object} SkillDefinitionDocument
 * @property {string} [id]
 * @property {string} [name]
 * @property {string} [agentId]
 * @property {string} [source]
 * @property {string} [damageType]
 * @property {string[]} [skillTypes]
 * @property {string} [element]
 * @property {string | null} [ownerGroupId]
 * @property {number} [baseMult]
 * @property {number} [baseMultFactor]
 * @property {number} [settlementMult]
 * @property {object} [intrinsicMultipliers]
 * @property {string} [note]
 * @property {'nanoka' | null} [multSource]
 * @property {number} [damagePercentage]
 * @property {number} [damagePercentageGrowth]
 * @property {SkillTalentLevelKey | null} [radianceTalentKey]
 * @property {SkillCreationSource | null} [creationSource]
 * @property {string | null} [clonedFromSkillId]
 * @property {SkillMultiplierMode} [multiplierMode]
 * @property {SkillTalentLevelKey | null} [multiplierTalentLevelKey]
 * @property {number} [multiplierCorrectionPercent]
 * @property {boolean} [isPolarDisorder]
 * @property {SkillCloneRelationMode} [cloneRelationMode]
 * @property {string} [definitionRevision]
 * @property {string | null} [cloneSourceRevision]
 */

/**
 * 倍率设置读取结果。
 *
 * @typedef {object} SkillMultiplierSettings
 * @property {SkillMultiplierMode} multiplierMode
 * @property {SkillTalentLevelKey | null} multiplierTalentLevelKey
 */

/**
 * 现行倍率定义（Spec §2.2）。固定与事件模式省略成长参数。
 *
 * @typedef {object} SkillMultiplierDefinition
 * @property {SkillMultiplierMode} multiplierMode
 * @property {SkillTalentLevelKey | null} multiplierTalentLevelKey
 * @property {number} baseMult
 * @property {number} [damagePercentage]
 * @property {number} [damagePercentageGrowth]
 * @property {number} multiplierCorrectionPercent
 * @property {boolean} isPolarDisorder
 */

/** @type {ReadonlyArray<SkillTalentLevelKey>} */
export const SKILL_TALENT_LEVEL_KEYS = Object.freeze([
  'basic',
  'dodge',
  'assist',
  'special',
  'chainUltimate',
])

/** 影画档位对应的技能等级上下限 */
export function skillTalentLevelBoundsForRank(rank) {
  const r = Math.max(0, Math.min(6, Math.round(Number(rank) || 0)))
  if (r >= 5) return { min: 5, max: 16 }
  if (r >= 3) return { min: 3, max: 14 }
  return { min: 1, max: 12 }
}

/**
 * 招式类型到五大类等级键的映射。按 `skillTypes` 数组顺序取第一个可映射项，
 * 与 `zzz-hp/src/utils/skillTalentLevels.ts` 的 `TYPE_TO_TALENT_KEY` 一致。
 *
 * @type {Readonly<Record<string, SkillTalentLevelKey | null>>}
 */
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

/**
 * 招式伤害类型叶子 ID（Spec §2.1）。历史招式 `direct` 不属于新类型表，
 * 仅由一次性迁移与旧文件转换入口解释，不在运行时按职业补全。
 *
 * @typedef {'normal' | 'pierce' | 'sharpen' | 'attributeAnomaly' | 'disorder' | 'turbulence' | 'anomalyRelease' | 'radiance' | 'additionalDamage'} SkillDamageType
 */

/** @typedef {'normal' | 'pierce' | 'sharpen'} DirectSkillDamageType */
/** @typedef {'atk' | 'pierce' | 'def'} SkillFormulaBaseDamageSource */

/**
 * 由招式叶子 ID 唯一决定的公式映射结果（Spec §2.2）。
 *
 * @typedef {object} SkillDamageFormula
 * @property {SkillFormulaBaseDamageSource} baseDamageSource
 * @property {boolean} isMbMainAgent
 * @property {boolean} useSharpenFormula
 * @property {'direct' | 'anomaly'} damageKind
 */

/**
 * 封闭的九种招式伤害类型公式表。`damageKind` 是内部链路大类，
 * 与叶子 ID 分开保留；异常类一律取攻击力且不启用命破/锐化分支。
 *
 * @type {Readonly<Record<SkillDamageType, SkillDamageFormula>>}
 */
const SKILL_DAMAGE_FORMULA_BY_TYPE = Object.freeze({
  normal: Object.freeze({ baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'direct' }),
  pierce: Object.freeze({ baseDamageSource: 'pierce', isMbMainAgent: true, useSharpenFormula: false, damageKind: 'direct' }),
  sharpen: Object.freeze({ baseDamageSource: 'def', isMbMainAgent: false, useSharpenFormula: true, damageKind: 'direct' }),
  attributeAnomaly: Object.freeze({ baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' }),
  disorder: Object.freeze({ baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' }),
  turbulence: Object.freeze({ baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' }),
  anomalyRelease: Object.freeze({ baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' }),
  radiance: Object.freeze({ baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' }),
  additionalDamage: Object.freeze({ baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' }),
})

/** @param {unknown} value */
function describeSkillDamageTypeValue(value) {
  if (typeof value === 'string') return value
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  try {
    const serialized = JSON.stringify(value)
    return serialized === undefined ? String(value) : serialized
  } catch {
    return String(value)
  }
}

/**
 * 是否为封闭表内的合法招式伤害类型叶子 ID（Spec §2.1）。
 *
 * @param {unknown} value
 * @returns {value is SkillDamageType}
 */
export function isSkillDamageType(value) {
  return typeof value === 'string' && Object.hasOwn(SKILL_DAMAGE_FORMULA_BY_TYPE, value)
}

/**
 * 是否为三种直伤叶子 ID 之一。
 *
 * @param {unknown} value
 * @returns {value is DirectSkillDamageType}
 */
export function isDirectSkillType(value) {
  return value === 'normal' || value === 'pierce' || value === 'sharpen'
}

/**
 * 解析招式伤害类型唯一对应的公式参数（Spec §2.2）。
 * 非法类型（含缺失、历史 `direct`、未知字符串）抛出错误并保留原值。
 *
 * @param {unknown} type
 * @returns {SkillDamageFormula}
 */
export function resolveSkillDamageFormula(type) {
  if (!isSkillDamageType(type)) {
    throw new Error(`无效的招式伤害类型（原值：${describeSkillDamageTypeValue(type)}）`)
  }
  return SKILL_DAMAGE_FORMULA_BY_TYPE[type]
}

/**
 * 新建或迁移直伤招式时的职业预填类型。仅已知命破/锋御角色预填对应类型，
 * 其余职业（含未知职业）一律普通直伤；显式选择始终优先。
 *
 * @param {string | null | undefined} profession
 * @returns {DirectSkillDamageType}
 */
export function defaultDirectSkillType(profession) {
  if (profession === '命破') return 'pierce'
  if (profession === '锋御') return 'sharpen'
  return 'normal'
}

/** 可随技能等级成长的伤害类型，沿用 `resolveEffectiveBaseMult` 的适用集合。 */
const GROWTH_DAMAGE_TYPES = new Set([
  'normal',
  'pierce',
  'sharpen',
  'radiance',
  'anomalyRelease',
  'disorder',
  'turbulence',
])

export const ADDITIONAL_DAMAGE_LABEL = '精通附加伤害'

/** 仅支持固定倍率的伤害类型（Spec §3.1：精通附加伤害采用固定倍率）。 */
const FIXED_ONLY_DAMAGE_TYPES = new Set(['additionalDamage'])

/** 与前端 `DEFAULT_SKILL_TALENT_LEVEL` 一致。 */
const DEFAULT_SKILL_TALENT_LEVEL = 12

/** 现行倍率模式（Spec §2.2）。 */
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

/**
 * 现行倍率定义校验错误。`field` 只供调用方定位出错字段，不写入存储或协议。
 */
export class SkillMultiplierValidationError extends Error {
  /**
   * @param {string} message
   * @param {string} field
   */
  constructor(message, field) {
    super(message)
    this.name = 'SkillMultiplierValidationError'
    this.field = field
  }
}

/**
 * @param {unknown} value
 * @returns {value is SkillTalentLevelKey}
 */
function isSkillTalentLevelKey(value) {
  return typeof value === 'string' && SKILL_TALENT_LEVEL_KEYS.includes(value)
}

/**
 * 读取有限数值；接受数字或去空白后非空的数字字符串。
 * 布尔值、数组与对象不作为数值。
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
 * 对象是否显式拥有该字段（`undefined` 视为未提供）。
 *
 * @param {Record<string, unknown>} object
 * @param {string} key
 * @returns {boolean}
 */
function hasDefinedOwn(object, key) {
  return Object.hasOwn(object, key) && object[key] !== undefined
}

/**
 * 旧字段是否出现；显式 null 也属于该键存在，不能当作新输入。undefined 与未提供等价。
 *
 * @param {Record<string, unknown>} object
 * @param {string} key
 * @returns {boolean}
 */
function hasLegacyValue(object, key) {
  return Object.hasOwn(object, key) && object[key] !== undefined
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainRecord(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 复制数组与普通对象，避免副本的有效定义与源文档共享可变结构。
 *
 * @param {unknown} value
 * @returns {any}
 */
function cloneStructuredValue(value) {
  if (Array.isArray(value)) return value.map(cloneStructuredValue)
  if (isPlainRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, cloneStructuredValue(entry)]),
    )
  }
  return value
}

/**
 * 伤害类型是否支持按技能等级成长（Spec §2.3）。
 *
 * @param {unknown} damageType
 * @returns {boolean}
 */
export function supportsSkillGrowth(damageType) {
  return typeof damageType === 'string' && GROWTH_DAMAGE_TYPES.has(damageType)
}

/**
 * 伤害类型是否只支持固定倍率（Spec §3.1）。
 *
 * @param {unknown} damageType
 * @returns {boolean}
 */
function isFixedOnlyDamageType(damageType) {
  return typeof damageType === 'string' && FIXED_ONLY_DAMAGE_TYPES.has(damageType)
}

/**
 * 按 `skillTypes` 顺序推断五大类等级键；仅 followUp / destruction 等不可映射类型时返回 null。
 *
 * @param {unknown} skillTypes
 * @returns {SkillTalentLevelKey | null}
 */
export function resolveSkillTalentLevelKey(skillTypes) {
  if (!Array.isArray(skillTypes)) return null
  for (const type of skillTypes) {
    if (typeof type !== 'string') continue
    const key = SKILL_TYPE_TO_TALENT_LEVEL_KEY[type]
    if (key) return key
  }
  return null
}

/**
 * 技能等级成长的基础倍率百分数（Spec §3.1）。
 * `(percentage + growth × (level − 1)) / 100`，保留 3 位小数；
 * 与前端 `computeNanokaBaseMultPercent` 及导入脚本公式一致。
 *
 * @param {unknown} percentage 一级倍率，万分比整数（20000 → 200%）
 * @param {unknown} growth 每级增量，万分比整数（1000 → 每级 10 个百分点）
 * @param {unknown} level 技能等级；缺省或无效时取 12
 * @returns {number}
 */
export function computeSkillGrowthBaseMultPercent(percentage, growth, level) {
  const base = Number(percentage) || 0
  const perLevel = Number(growth) || 0
  const resolvedLevel = Math.max(1, Number(level) || DEFAULT_SKILL_TALENT_LEVEL)
  const raw = (base + perLevel * (resolvedLevel - 1)) / 100
  return Math.round(raw * 1000) / 1000
}

/**
 * 解析招式应使用的倍率模式与等级类别（Spec §2.3）。
 *
 * - 有明确 `multiplierMode` 时只按现行设置读取；固定与事件模式等级键为 null。
 * - 成长模式要求伤害类型可成长且等级键有效；否则按固定模式读取。
 * - 未写入 `multiplierMode` 的文档不做旧字段推断（不按 `multSource` 判成长）：
 *   存储与导入负责拒绝未切换的旧记录。此处返回固定模式默认对象，仅供面板预览
 *   或无持久定义的默认对象组装。
 *
 * @param {SkillDefinitionDocument | null | undefined} skill
 * @returns {SkillMultiplierSettings}
 */
export function resolveSkillMultiplierSettings(skill) {
  if (!isPlainRecord(skill)) {
    return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
  }
  if (skill.multiplierMode === 'event') {
    if (isFixedOnlyDamageType(skill.damageType)) {
      return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
    }
    return { multiplierMode: 'event', multiplierTalentLevelKey: null }
  }
  if (skill.multiplierMode === 'fixed') {
    return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
  }
  if (skill.multiplierMode === 'growth') {
    if (
      !supportsSkillGrowth(skill.damageType) ||
      !isSkillTalentLevelKey(skill.multiplierTalentLevelKey)
    ) {
      return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
    }
    return {
      multiplierMode: 'growth',
      multiplierTalentLevelKey: skill.multiplierTalentLevelKey,
    }
  }
  // 不推断旧 multSource / 创建来源；存储层须先拒绝未切换的旧行。
  return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
}

/**
 * 读取已存值的现行倍率定义（Spec §2.2）。
 *
 * 缺省修正为 100，缺省极性为 false；事件模式恒为 0 倍率且无等级键。
 * 缺少新模式的文档不做旧字段推断；读取方须先拒绝未切换的旧存储。
 * 非法已存修正回落 100，非法极性按 false 处理。
 *
 * @param {SkillDefinitionDocument | null | undefined} skill
 * @returns {SkillMultiplierDefinition}
 */
export function resolveSkillMultiplierDefinition(skill) {
  const record = isPlainRecord(skill) ? skill : {}
  const settings = resolveSkillMultiplierSettings(record)
  const correction = readFiniteNumber(record.multiplierCorrectionPercent)
  const baseMult = readFiniteNumber(record.baseMult)
  /** @type {SkillMultiplierDefinition} */
  const definition = {
    multiplierMode: settings.multiplierMode,
    multiplierTalentLevelKey: settings.multiplierTalentLevelKey,
    baseMult: settings.multiplierMode === 'event' ? 0 : (baseMult ?? 0),
    multiplierCorrectionPercent:
      correction != null && correction > 0
        ? correction
        : DEFAULT_SKILL_MULTIPLIER_CORRECTION_PERCENT,
    isPolarDisorder: record.isPolarDisorder === true && record.damageType === 'disorder',
  }
  if (settings.multiplierMode === 'growth') {
    definition.damagePercentage = readFiniteNumber(record.damagePercentage) ?? 0
    definition.damagePercentageGrowth =
      readFiniteNumber(record.damagePercentageGrowth) ?? 0
  }
  return definition
}

/**
 * 规范化决算启用对象（Spec §2.2）。启用时只保留 `settlementDmgMult`，
 * 默认 0；关闭（null / 非对象）返回 undefined，规范文档省略该对象。
 *
 * @param {unknown} value
 * @returns {{ settlementDmgMult: number } | undefined}
 */
export function normalizeSkillIntrinsicMultipliers(value) {
  if (!isPlainRecord(value)) return undefined
  return {
    settlementDmgMult: readFiniteNumber(value.settlementDmgMult) ?? 0,
  }
}

/**
 * 找出直接写入请求中的退役非决算倍率字段（Spec §2.2）。
 *
 * 生产写入只接受经 P4 离线转换后的现行格式；`baseMultFactor` 与旧固有
 * 对象中的任一退役字段都只有迁移输入用途，出现即拒绝。`settlementDmgMult`
 * 属现行决算字段，不在此列。
 *
 * @param {SkillDefinitionDocument | null | undefined} skill
 * @returns {string[]}
 */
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

/** 旧存储曾以无现行标记的 fixed/0 表示按事件取值。 */
export function isLegacyFixedZeroSkillDefinition(skill) {
  return isPlainRecord(skill) &&
    skill.multiplierMode === 'fixed' &&
    readFiniteNumber(skill.baseMult) === 0 &&
    !hasDefinedOwn(skill, 'multiplierCorrectionPercent') &&
    !hasDefinedOwn(skill, 'isPolarDisorder')
}

/**
 * 写入前拒绝新旧非决算字段混用的文档（Spec §2.2）。
 *
 * @param {SkillDefinitionDocument | null | undefined} skill
 * @returns {void}
 */
export function assertSkillMultiplierFieldsCompatibleForWrite(skill) {
  const fields = findIncompatibleSkillMultiplierFields(skill)
  if (fields.length > 0) {
    throw new SkillMultiplierValidationError(
      `新旧倍率字段不兼容：${fields.join('、')}`,
      fields[0],
    )
  }
}

/**
 * @param {Record<string, any>} request
 * @param {SkillMultiplierDefinition | null} previous
 * @param {boolean} isPatch
 * @returns {SkillMultiplierMode}
 */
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

/**
 * @param {Record<string, any>} request
 * @param {SkillMultiplierDefinition | null} previous
 * @param {boolean} isPatch
 * @returns {number}
 */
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

/**
 * @param {Record<string, any>} request
 * @param {SkillMultiplierDefinition | null} previous
 * @param {'damagePercentage' | 'damagePercentageGrowth'} field
 * @param {string} message
 * @returns {number}
 */
function resolveGrowthNumber(request, previous, field, message) {
  const explicit = hasDefinedOwn(request, field) ? request[field] : undefined
  const raw = explicit !== undefined ? explicit : previous?.[field]
  const numeric = readFiniteNumber(raw)
  if (numeric == null) {
    throw new SkillMultiplierValidationError(message, field)
  }
  return numeric
}

/**
 * @param {Record<string, any>} request
 * @param {SkillMultiplierDefinition | null} previous
 * @param {boolean} isPatch
 * @returns {number}
 */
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

/**
 * @param {Record<string, any>} request
 * @param {SkillMultiplierDefinition | null} previous
 * @param {boolean} isPatch
 * @param {string} damageType
 * @returns {boolean}
 */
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

/**
 * @param {Record<string, any>} request
 * @param {Record<string, any> | null} previousDocument
 * @param {Record<string, any>} options
 * @returns {string}
 */
function resolveDefinitionDamageType(request, previousDocument, options) {
  if (options.damageType !== undefined) return String(options.damageType ?? '')
  if (request.damageType !== undefined) return String(request.damageType ?? '')
  if (previousDocument?.damageType !== undefined) {
    return String(previousDocument.damageType ?? '')
  }
  return ''
}

/**
 * 规范化并校验现行倍率定义（Spec §2.2）。
 *
 * 传入 `options.previous` 表示局部保存（patch）：请求未提供的字段沿用已存
 * 生效定义。省略 `options.previous` 表示完整定义（full）：新定义必须显式
 * 提供有效模式。`options.damageType` 提供本次生效的伤害类型，供成长与极性
 * 校验；未提供时依次读取请求与 `previous` 的 `damageType`。
 *
 * 非法值抛出 `SkillMultiplierValidationError`，由调用方拒绝写入并定位字段。
 *
 * @param {SkillDefinitionDocument} request
 * @param {{ previous?: SkillDefinitionDocument | null, damageType?: unknown }} [options]
 * @returns {SkillMultiplierDefinition}
 */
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
  if (multiplierMode !== 'fixed' && isFixedOnlyDamageType(damageType)) {
    throw new SkillMultiplierValidationError(
      `${ADDITIONAL_DAMAGE_LABEL}招式只支持固定倍率`,
      'multiplierMode',
    )
  }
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
/**
 * 导入与一次性候选生成时补录创建来源（Spec §2.2）。
 *
 * 显式 `null` 与有效来源原样保留；缺省时 `damagePercentage` 与
 * `damagePercentageGrowth` 都是有限数值则为 `nanoka`，否则为 `manual`。
 * 有效的 0 参与判断。运行时读取已保存来源，不调用本函数。
 *
 * @param {SkillDefinitionDocument | null | undefined} skill
 * @returns {SkillCreationSource | null}
 */
export function inferSkillCreationSourceForImport(skill) {
  if (!isPlainRecord(skill)) return 'manual'
  const explicitSource = skill.creationSource
  if (
    explicitSource === null ||
    explicitSource === 'nanoka' ||
    explicitSource === 'manual' ||
    explicitSource === 'clone'
  ) {
    return explicitSource
  }
  const hasGrowthPair =
    Number.isFinite(skill.damagePercentage) &&
    Number.isFinite(skill.damagePercentageGrowth)
  return hasGrowthPair ? 'nanoka' : 'manual'
}

/**
 * 是否可作为克隆源（Spec §2.4）。
 *
 * 只接受有 ID 的非组私有预设招式；两种副本、浏览器自建招式与关系字段无效的
 * 文档均拒绝。旧文档缺少 `creationSource` / `cloneRelationMode` / 关联字段时
 * 按无关联的普通来源处理。
 *
 * @param {SkillDefinitionDocument | null | undefined} skill
 * @returns {boolean}
 */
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

/**
 * 将源字段写入副本的有效定义；源缺省时也移除副本残留的旧值。
 *
 * @param {Record<string, any>} target
 * @param {Record<string, any>} source
 * @param {string} field
 */
function assignInheritedSkillField(target, source, field) {
  if (Object.hasOwn(source, field) && source[field] !== undefined) {
    target[field] = cloneStructuredValue(source[field])
  } else {
    delete target[field]
  }
}

/**
 * 合成持续跟随副本的有效定义（Spec §2.3）。
 *
 * 只从源读取继承字段；副本自身 `id`、`name`、`source`、创建来源与克隆关系
 * 字段保持不变。倍率模式、倍率、修正与极性按现行定义写入，成长参数只在
 * 成长模式保留；决算启用状态只保留 `settlementDmgMult`。旧格式非决算字段
 * 不进入持续跟随的有效定义。
 *
 * @param {SkillDefinitionDocument | null | undefined} source
 * @param {SkillDefinitionDocument | null | undefined} clone
 * @returns {SkillDefinitionDocument}
 */
export function inheritSkillDefinition(source, clone) {
  if (!isPlainRecord(source) || !isPlainRecord(clone)) {
    throw new TypeError('inheritSkillDefinition 需要源招式与副本对象')
  }

  const result = { ...clone }
  assignInheritedSkillField(result, source, 'skillParameters')
  assignInheritedSkillField(result, source, 'agentId')
  assignInheritedSkillField(result, source, 'damageType')
  result.skillTypes = Array.isArray(source.skillTypes)
    ? source.skillTypes.map((type) => String(type))
    : []
  assignInheritedSkillField(result, source, 'element')
  assignInheritedSkillField(result, source, 'settlementMult')
  assignInheritedSkillField(result, source, 'note')

  const definition = resolveSkillMultiplierDefinition(source)
  result.multiplierMode = definition.multiplierMode
  result.multiplierTalentLevelKey = definition.multiplierTalentLevelKey
  result.baseMult = definition.baseMult
  result.multiplierCorrectionPercent = definition.multiplierCorrectionPercent
  result.isPolarDisorder = definition.isPolarDisorder
  if (definition.multiplierMode === 'growth') {
    result.damagePercentage = definition.damagePercentage
    result.damagePercentageGrowth = definition.damagePercentageGrowth
  } else {
    delete result.damagePercentage
    delete result.damagePercentageGrowth
  }

  const intrinsic = normalizeSkillIntrinsicMultipliers(source.intrinsicMultipliers)
  if (intrinsic) {
    result.intrinsicMultipliers = intrinsic
  } else {
    delete result.intrinsicMultipliers
  }

  delete result.baseMultFactor
  return result
}

export const SKILL_FORMULA_VERSION = '1'

/** @param {unknown} type @param {unknown} id */
export function requireSkillDamageType(type, id) {
  if (!isSkillDamageType(type)) {
    throw new SkillMultiplierValidationError(String(id || 'skill.damageType') + ' 伤害类型无效（原值：' + describeSkillDamageTypeValue(type) + '）', 'damageType')
  }
  return type
}
