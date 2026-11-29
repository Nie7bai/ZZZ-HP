import type { SkillTypeId } from '@/types/calculator'
import { impliedSkillTypes, SKILL_TYPE_OPTIONS } from '@shared/skillTargets.js'

export { SKILL_TYPE_OPTIONS }

/**
 * 计算页标签展示：有子类型时隐藏对应父类型。
 * 例：勾了「强化特殊技」会蕴含「特殊技」，标签只显示「强化特殊技」。
 */
export function skillTypeLabelsForDisplay(types: SkillTypeId[] | null | undefined): string[] {
  const set = new Set(types ?? [])
  const hideParents = new Set<SkillTypeId>()
  for (const type of set) {
    for (const parent of impliedSkillTypes(type)) hideParents.add(parent)
  }
  return SKILL_TYPE_OPTIONS.filter((item) => set.has(item.id) && !hideParents.has(item.id)).map(
    (item) => item.label,
  )
}

export function skillTypesIncludeFollowUp(types: SkillTypeId[] | null | undefined): boolean {
  return (types ?? []).includes('followUp')
}
