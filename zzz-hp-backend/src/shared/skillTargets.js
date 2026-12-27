const SKILL_TYPE_LABELS = Object.freeze({
  basic: '普通攻击',
  dodge: '闪避',
  dash: '冲刺攻击',
  dodgeCounter: '闪避反击',
  assist: '支援技',
  special: '特殊技',
  specialBasic: '普通特殊技',
  specialEnhanced: '强化特殊技',
  chain: '连携技',
  ultimate: '终结技',
  followUp: '追加攻击',
  destruction: '毁伤',
})

/** @typedef {keyof typeof SKILL_TYPE_LABELS} SkillTypeId */
/** @typedef {{ kind: 'skillType', skillType: SkillTypeId } | { kind: 'skill', skillId: string, skillSource?: 'preset' | 'custom' }} BuffSkillTarget */

/** @type {{ id: SkillTypeId, label: string }[]} */
export const SKILL_TYPE_OPTIONS = Object.entries(SKILL_TYPE_LABELS).map(([id, label]) => ({
  id: /** @type {SkillTypeId} */ (id),
  label,
}))

/** @param {unknown} value @returns {value is SkillTypeId} */
function isSkillTypeId(value) {
  return typeof value === 'string' && Object.hasOwn(SKILL_TYPE_LABELS, value)
}

/** @type {Partial<Record<SkillTypeId, SkillTypeId[]>>} */
const SKILL_TYPE_IMPLIES = {
  dash: ['dodge'],
  dodgeCounter: ['dodge'],
  specialBasic: ['special'],
  specialEnhanced: ['special'],
}

/** @param {SkillTypeId} type @returns {readonly SkillTypeId[]} */
export function impliedSkillTypes(type) {
  return Object.hasOwn(SKILL_TYPE_IMPLIES, type) ? SKILL_TYPE_IMPLIES[type] ?? [] : []
}

/** @param {SkillTypeId[] | null | undefined} types @param {SkillTypeId} wanted */
export function skillTypesSatisfy(types, wanted) {
  return Array.isArray(types) && types.some((type) => type === wanted || impliedSkillTypes(type).includes(wanted))
}

/** @param {unknown} value @returns {BuffSkillTarget | null} */
export function normalizeNewBuffSkillTarget(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const target = /** @type {Record<string, unknown>} */ (value)
  if (target.kind === 'skillType' && isSkillTypeId(target.skillType)) {
    return { kind: 'skillType', skillType: target.skillType }
  }
  if (target.kind === 'skill' && typeof target.skillId === 'string') {
    const skillId = target.skillId.trim()
    if (skillId) {
      const source = target.skillSource
      return source === 'custom' || source === 'preset'
        ? { kind: 'skill', skillId, skillSource: source }
        : { kind: 'skill', skillId }
    }
  }
  return null
}

/** @param {unknown} value @returns {BuffSkillTarget[]} */
export function normalizeSkillTargets(value) {
  if (!Array.isArray(value)) return []
  return value.map(normalizeNewBuffSkillTarget).filter((target) => target != null)
}

/**
 * 有效的条目顶层目标优先于模板目标。无有效目标时，已保存但无效的限制进入待补。
 * @param {unknown} topTargets
 * @param {unknown} topPending
 * @param {unknown} templateTargets
 * @param {unknown} templatePending
 */
export function resolveAffixSkillTargetState(topTargets, topPending, templateTargets, templatePending) {
  const explicitTargets = normalizeSkillTargets(topTargets)
  const fallbackTargets = normalizeSkillTargets(templateTargets)
  const skillTargets = explicitTargets.length ? explicitTargets : fallbackTargets
  const topIsArray = Array.isArray(topTargets)
  const templateIsArray = Array.isArray(templateTargets)
  const hasWrittenTargets = (topIsArray && topTargets.length > 0) ||
    (templateIsArray && templateTargets.length > 0)
  const skillTargetsPendingReview = topPending === true ||
    (!explicitTargets.length && templatePending === true) ||
    (!skillTargets.length && hasWrittenTargets)
  return {
    skillTargets,
    skillTargetsPendingReview,
    hasStoredTargetState: topIsArray || templateIsArray || skillTargetsPendingReview,
  }
}

const RETIRED_SKILL_FIELDS = [
  'skillSubcategories', 'followUpSkillRules', 'buffAnchorId', 'buff_anchor_id',
  'skillCategory', 'skillSubcategoryId', 'subcategoryId',
]

/** @param {object} record */
export function findRetiredSkillField(record) {
  return RETIRED_SKILL_FIELDS.find((field) => Object.hasOwn(record, field))
}

/**
 * 只有这两处会被导入侧**读取**，退役字段留在这里必须是错误：
 * - 效果对象（`stat` + `kind`）：招式条件决定结算范围；
 * - 词条条目（`target` + `effectJson`/`perRoll`）：条件决定词条落在哪些招式。
 *
 * 其余位置（例如旧扁平格式的 `extraGains`）里的退役字段不参与任何计算 ——
 * `normalizeExtraGain` 第一关就按「缺 `effects` 数组」丢弃整张卡片 —— 留着只会
 * 让整包导入被一票否决。导出侧因此改为**剥掉**而不是原样带出。
 */
export function carriesSkillConditions(value) {
  // 现行 BuffEffect 一定带 kind（fixed/stacked/convert）；旧扁平额外
  // 增益只有 stat + value、没有 kind，那种记录读取时按「缺 effects」整张丢弃。
  if (typeof value.kind === 'string' && typeof value.stat === 'string') return true
  return typeof value.target === 'string' &&
    (value.effectJson != null || value.perRoll !== undefined)
}

/** 仅在显式导入时识别旧格式，避免旧限定被当作不限招式。 */
export function containsRetiredSkillData(value) {
  const pending = [value]
  const seen = new WeakSet()
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    if (Array.isArray(node)) {
      for (const item of node) pending.push(item)
    } else {
      const record = node
      if (carriesSkillConditions(record) && findRetiredSkillField(record) != null) return true
      for (const item of Object.values(record)) pending.push(item)
    }
  }
  return false
}
