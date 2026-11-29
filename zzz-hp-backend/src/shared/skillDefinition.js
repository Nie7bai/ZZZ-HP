/**
 * 招式定义共享纯函数（Spec §2.2–§2.4）。
 *
 * 前端 `zzz-hp/src/utils/skillTalentLevels.ts` 与后端服务共同引用本模块，
 * 让创建来源补录、倍率设置解析、源判定和克隆定义继承只有一份实现。
 * 所有函数只读取入参，不访问数据库、浏览器状态或运行时代码。
 */

/** @typedef {'basic' | 'dodge' | 'assist' | 'special' | 'chainUltimate'} SkillTalentLevelKey */
/** @typedef {'nanoka' | 'manual' | 'clone'} SkillCreationSource */
/** @typedef {'fixed' | 'growth'} SkillMultiplierMode */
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

/** @type {ReadonlyArray<SkillTalentLevelKey>} */
export const SKILL_TALENT_LEVEL_KEYS = Object.freeze([
  'basic',
  'dodge',
  'assist',
  'special',
  'chainUltimate',
])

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
/**
 * @param {unknown} value
 * @returns {value is SkillTalentLevelKey}
 */
function isSkillTalentLevelKey(value) {
  return typeof value === 'string' && SKILL_TALENT_LEVEL_KEYS.includes(value)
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
 * 旧格式记录的等效倍率设置。判定顺序与 `resolveEffectiveBaseMult` 一致：
 * `multSource === 'nanoka'`、可成长伤害类型、可推断等级键、一级倍率有限。
 * `creationSource` 不参与判定。
 *
 * @param {SkillDefinitionDocument} skill
 * @returns {SkillMultiplierSettings}
 */
function resolveLegacySkillMultiplierSettings(skill) {
  const talentKey = isSkillTalentLevelKey(skill.radianceTalentKey)
    ? skill.radianceTalentKey
    : resolveSkillTalentLevelKey(skill.skillTypes)
  const canGrow =
    skill.multSource === 'nanoka' &&
    supportsSkillGrowth(skill.damageType) &&
    talentKey != null &&
    Number.isFinite(Number(skill.damagePercentage))

  if (canGrow) {
    return { multiplierMode: 'growth', multiplierTalentLevelKey: talentKey }
  }
  return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
}

/**
 * 解析招式应使用的倍率模式与等级类别（Spec §2.3）。
 *
 * - 有明确 `multiplierMode` 时只按新设置读取；固定模式等级键为 null。
 * - 缺少新设置的旧记录按 `multSource`、伤害类型、等级键和一级倍率推断；
 *   `radianceTalentKey` 优先于 `skillTypes`，缺省回落固定模式。
 *
 * @param {SkillDefinitionDocument | null | undefined} skill
 * @returns {SkillMultiplierSettings}
 */
export function resolveSkillMultiplierSettings(skill) {
  if (!isPlainRecord(skill)) {
    return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
  }
  if (skill.multiplierMode === 'fixed') {
    return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
  }
  if (skill.multiplierMode === 'growth') {
    if (!supportsSkillGrowth(skill.damageType)) {
      return { multiplierMode: 'fixed', multiplierTalentLevelKey: null }
    }
    return {
      multiplierMode: 'growth',
      multiplierTalentLevelKey: isSkillTalentLevelKey(skill.multiplierTalentLevelKey)
        ? skill.multiplierTalentLevelKey
        : null,
    }
  }
  return resolveLegacySkillMultiplierSettings(skill)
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
 * 合成持续跟随副本的有效定义（Spec §2.4）。
 *
 * 只从源读取继承字段；副本自身 `id`、`name`、`source`、创建来源与克隆关系
 * 字段保持不变。倍率设置按共享的旧格式等效读法写入；固有倍率不存在时保持
 * 省略，存在时深拷贝，数组同样复制，下游修改不会串回源数据。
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
  assignInheritedSkillField(result, source, 'agentId')
  assignInheritedSkillField(result, source, 'damageType')
  result.skillTypes = Array.isArray(source.skillTypes)
    ? source.skillTypes.map((type) => String(type))
    : []
  assignInheritedSkillField(result, source, 'element')
  assignInheritedSkillField(result, source, 'baseMult')
  assignInheritedSkillField(result, source, 'baseMultFactor')
  assignInheritedSkillField(result, source, 'settlementMult')
  assignInheritedSkillField(result, source, 'note')

  if (isPlainRecord(source.intrinsicMultipliers)) {
    result.intrinsicMultipliers = cloneStructuredValue(source.intrinsicMultipliers)
  } else {
    delete result.intrinsicMultipliers
  }

  const settings = resolveSkillMultiplierSettings(source)
  result.multiplierMode = settings.multiplierMode
  result.multiplierTalentLevelKey = settings.multiplierTalentLevelKey
  if (settings.multiplierMode === 'growth') {
    if (Number.isFinite(Number(source.damagePercentage))) {
      result.damagePercentage = Number(source.damagePercentage)
    } else {
      delete result.damagePercentage
    }
    result.damagePercentageGrowth = Number.isFinite(Number(source.damagePercentageGrowth))
      ? Number(source.damagePercentageGrowth)
      : 0
  } else {
    delete result.damagePercentage
    delete result.damagePercentageGrowth
  }



  return result
}
