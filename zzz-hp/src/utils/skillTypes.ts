import type { SkillTypeId } from '@/types/calculator'
import { SKILL_TYPE_OPTIONS } from '@shared/skillTargets.js'

export { SKILL_TYPE_OPTIONS }

/** 子类型自动满足父类型，避免管理员手动勾两遍 */
const SKILL_TYPE_IMPLIES: Partial<Record<SkillTypeId, SkillTypeId[]>> = {
  dash: ['dodge'],
  dodgeCounter: ['dodge'],
  specialBasic: ['special'],
  specialEnhanced: ['special'],
}

/**
 * 计算页标签展示：有子类型时隐藏对应父类型。
 * 例：勾了「强化特殊技」会蕴含「特殊技」，标签只显示「强化特殊技」。
 */
export function skillTypeLabelsForDisplay(types: SkillTypeId[] | null | undefined): string[] {
  const set = new Set(types ?? [])
  const hideParents = new Set<SkillTypeId>()
  for (const type of set) {
    for (const parent of SKILL_TYPE_IMPLIES[type] ?? []) hideParents.add(parent)
  }
  return SKILL_TYPE_OPTIONS.filter((item) => set.has(item.id) && !hideParents.has(item.id)).map(
    (item) => item.label,
  )
}

/** 展开蕴含关系后的类型集合 */
export function expandSkillTypes(types: SkillTypeId[] | null | undefined): SkillTypeId[] {
  const result = new Set<SkillTypeId>()
  for (const type of types ?? []) {
    result.add(type)
    for (const implied of SKILL_TYPE_IMPLIES[type] ?? []) result.add(implied)
  }
  return [...result]
}

export function skillTypesIncludeFollowUp(types: SkillTypeId[] | null | undefined): boolean {
  return (types ?? []).includes('followUp')
}
