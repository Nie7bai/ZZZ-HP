import { CalculatorInputError } from '../shared/calculatorInputError.js'
import { findRetiredSkillField, normalizeNewBuffSkillTarget } from '../shared/skillTargets.js'

export const LEGACY_SKILL_CONDITION_CODE = 'LEGACY_SKILL_CONDITION'

// 写入入口支持文件中的结构化值，以及同一字段的数据库 JSON 文本。
const BUFF_ARRAY_FIELDS = new Set([
  'mindscapeBuffs', 'mindscape_buffs', 'refinementBuffs', 'refinement_buffs',
  'refinementMods', 'refinement_mods', 'effects', 'fixedEffects', 'refinementEffects',
  'refinementEffectBlocks', 'twoPieceEffects', 'twoPieceEffectBlocks',
  'fieldBuffSets', 'field_buff_sets', 'buffs', 'buffs_json',
])
const BUFF_OBJECT_FIELDS = new Set([
  'fixedBuffs', 'fixed_buffs', 'fixedMods', 'fixed_mods', 'fourPieceBuffs', 'four_piece_buffs',
  'twoPieceMods', 'two_piece_mods', 'twoPiece', 'fourPieceMods', 'fourPiece',
  'raw', 'raw_json', 'effectJson', 'effectTemplate', 'effect_json',
])
const BUFF_BLOCK_FIELDS = new Set([
  'effectBlocks', 'effect_blocks',
  'fieldBuffEffectBlocks', 'field_buff_effect_blocks',
])

function legacySkillConditionError(label, detail) {
  return Object.assign(new CalculatorInputError(`${label}：${detail}，请先完成离线迁移。`), {
    code: LEGACY_SKILL_CONDITION_CODE,
  })
}

export function assertEffectSkillConditions(effect, label = '增益效果') {
  if (!effect || typeof effect !== 'object' || Array.isArray(effect)) return
  const retiredField = findRetiredSkillField(effect)
  if (retiredField) throw legacySkillConditionError(label, `仍含旧招式字段 ${retiredField}`)

  if (effect.skillTargets == null) return
  if (!Array.isArray(effect.skillTargets)) {
    throw new CalculatorInputError(`${label}：skillTargets 必须是数组`)
  }
  for (const target of effect.skillTargets) {
    if (target && typeof target === 'object' &&
      (Object.hasOwn(target, 'category') || findRetiredSkillField(target))) {
      throw legacySkillConditionError(label, 'skillTargets 仍含旧招式目标')
    }
    if (!normalizeNewBuffSkillTarget(target)) {
      throw new CalculatorInputError(`${label}：skillTargets 含不支持的招式目标 ${JSON.stringify(target)}`)
    }
  }
}

function decodeBuffField(field, value, label, isEffect) {
  const requiresArray = BUFF_ARRAY_FIELDS.has(field)
  const requiresObject = BUFF_OBJECT_FIELDS.has(field) || (field === 'conditions' && isEffect)
  if (!requiresArray && !requiresObject && !BUFF_BLOCK_FIELDS.has(field)) return value

  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = value.trim() ? JSON.parse(value) : null
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      throw new CalculatorInputError(`${label}：${field} 需要有效的 JSON`)
    }
  }
  if (parsed == null) return parsed
  const isArray = Array.isArray(parsed)
  if (requiresArray && !isArray) throw new CalculatorInputError(`${label}：${field} 须为 JSON 数组`)
  if (requiresObject && (isArray || typeof parsed !== 'object')) {
    throw new CalculatorInputError(`${label}：${field} 须为 JSON 对象`)
  }
  if (typeof parsed !== 'object') throw new CalculatorInputError(`${label}：${field} 须为 JSON 对象或数组`)
  if (isArray && parsed.some((item) => item != null && typeof item !== 'object')) {
    throw new CalculatorInputError(`${label}：${field} 须直接包含结构化条目`)
  }
  return parsed
}

/** 解码并校验写入使用的文档，保留无须解码的值和自由文本。 */
export function prepareCurrentSkillTargetDocument(value, label = '导入文件') {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const prepared = value.map((item) => prepareCurrentSkillTargetDocument(item, label))
    return prepared.some((item, index) => item !== value[index]) ? prepared : value
  }
  assertEffectSkillConditions(value, label)
  const isEffect = typeof value.stat === 'string' && (
    typeof value.kind === 'string' ||
    (typeof value.conditions === 'string' && Object.hasOwn(value, 'value'))
  )
  const changes = []
  for (const [field, child] of Object.entries(value)) {
    const prepared = prepareCurrentSkillTargetDocument(decodeBuffField(field, child, label, isEffect), label)
    if (prepared !== child) changes.push([field, prepared])
  }
  return changes.length ? { ...value, ...Object.fromEntries(changes) } : value
}

export function assertCurrentSkillTargetDocument(value, label) {
  prepareCurrentSkillTargetDocument(value, label)
}
