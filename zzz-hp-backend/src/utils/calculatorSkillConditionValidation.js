import { findRetiredSkillField, normalizeNewBuffSkillTarget } from '../shared/skillTargets.js'

export const LEGACY_SKILL_CONDITION_CODE = 'LEGACY_SKILL_CONDITION'

// 环境快照接受 API 返回的对象，也接受数据库 JSON 列导出的字符串。
const ENVIRONMENT_BUFF_JSON_FIELDS = new Set([
  'effectBlocks', 'effect_blocks',
  'fieldBuffEffectBlocks', 'field_buff_effect_blocks',
  'fieldBuffSets', 'field_buff_sets',
])

function legacySkillConditionError(label, detail) {
  return Object.assign(new Error(`${label}：${detail}，请先完成离线迁移。`), {
    code: LEGACY_SKILL_CONDITION_CODE,
  })
}

export function assertEffectSkillConditions(effect, label = '增益效果') {
  if (!effect || typeof effect !== 'object' || Array.isArray(effect)) return
  const retiredField = findRetiredSkillField(effect)
  if (retiredField) throw legacySkillConditionError(label, `仍含旧招式字段 ${retiredField}`)

  if (effect.skillTargets == null) return
  if (!Array.isArray(effect.skillTargets)) {
    throw new Error(`${label}：skillTargets 必须是数组`)
  }
  for (const target of effect.skillTargets) {
    if (target && typeof target === 'object' &&
      (Object.hasOwn(target, 'category') || findRetiredSkillField(target))) {
      throw legacySkillConditionError(label, 'skillTargets 仍含旧招式目标')
    }
    if (!normalizeNewBuffSkillTarget(target)) {
      throw new Error(`${label}：skillTargets 含不支持的招式目标 ${JSON.stringify(target)}`)
    }
  }
}

function decodeEnvironmentBuffJson(field, value, label) {
  if (typeof value !== 'string' || !value || !ENVIRONMENT_BUFF_JSON_FIELDS.has(field)) return value
  let parsed
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(`${label}：${field} 需要有效的 JSON`)
  }
  if (parsed !== null && typeof parsed !== 'object') {
    throw new Error(`${label}：${field} 须为 JSON 对象或数组`)
  }
  return parsed
}

/** 写入前校验整份文档，包括 SQL 导出所用的结构化 JSON 列。 */
export function assertCurrentSkillTargetDocument(value, label = '导入文件') {
  if (!value || typeof value !== 'object') return
  assertEffectSkillConditions(value, label)
  for (const [field, child] of Object.entries(value)) {
    assertCurrentSkillTargetDocument(decodeEnvironmentBuffJson(field, child, label), label)
  }
}
