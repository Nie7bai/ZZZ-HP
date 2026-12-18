import { parameterSignature } from '../shared/skillParameters.js'
const reviewKey = ({ id, segmentKey }) => JSON.stringify([String(id), segmentKey ?? ''])

export function isNanokaSkill(skill) {
  return skill?.creationSource === 'nanoka'
}

export function canUpdateNanokaSkill(skill) {
  return isNanokaSkill(skill) && !skill.nanokaProtected
}

export function nanokaSkillProtectionReason(skill) {
  if (skill?.nanokaProtected) return '已开启采集保护，保留原值'
  if (skill?.creationSource === 'clone') return '克隆于招式，Nanoka 不更新'
  if (skill?.creationSource === 'manual') return '自建招式，Nanoka 不更新'
  return '创建来源待选择，Nanoka 不更新'
}

const multiplierFields = [
  'baseMult', 'damagePercentage', 'damagePercentageGrowth', 'multSource',
  'multiplierMode', 'multiplierTalentLevelKey',
]

export function snapshotSkillMultipliers(skill) {
  const snapshot = Object.fromEntries(multiplierFields.map(field => [field, skill?.[field] ?? null]))
  if (skill?.skillParameters) snapshot.parameterSignature = parameterSignature(skill.skillParameters)
  return snapshot
}

export function assertReviewedSkillMultipliers(expected, current, name) {
  if ((expected?.parameterSignature ?? null) !== (current?.parameterSignature ?? parameterSignature(current?.skillParameters))) {
    throw new Error('招式采集参数已变化，请重新采集预览')
  }
  for (const field of multiplierFields) {
    if ((expected?.[field] ?? null) !== (current?.[field] ?? null)) {
      throw new Error(`招式「${name}」的库值已变化，请重新采集预览`)
    }
  }
}

/** 将重新计算的招式计划限制为用户在预览中明确勾选的项。 */
export function selectReviewedNanokaSkills(plan, selection) {
  if (selection == null) return plan // 兼容已有调用方。
  if (!Array.isArray(selection)) throw new Error('招式勾选项必须是数组')
  const creates = new Map(plan.create.map((item) => [String(item.id), item]))
  const overwrites = new Map(plan.overwrite.map((item) => [reviewKey(item), item]))
  const alreadySame = new Set(plan.skipSame.map(reviewKey))
  const selectedCreate = []
  const selectedOverwrite = []
  const seen = new Set()
  for (const item of selection) {
    const id = String(item?.id ?? '')
    if (!id || !['create', 'overwrite'].includes(item?.action) || seen.has(id)) {
      throw new Error('招式勾选项无效或重复，请重新预览')
    }
    seen.add(id)
    const key = reviewKey(item)
    if (alreadySame.has(key)) continue
    const current = item.action === 'create' ? creates.get(id) : overwrites.get(key)
    if (!current) throw new Error(`招式 ${id} 的状态已变化，请重新采集预览`)
    if (item.action === 'create') {
      selectedCreate.push(current)
      continue
    }
    if (!item.expect || typeof item.expect !== 'object') throw new Error('覆盖招式缺少预览旧值，请重新预览')
    assertReviewedSkillMultipliers(item.expect, current.expect, current.name)
    selectedOverwrite.push(current)
  }
  return { ...plan, create: selectedCreate, overwrite: selectedOverwrite }
}
