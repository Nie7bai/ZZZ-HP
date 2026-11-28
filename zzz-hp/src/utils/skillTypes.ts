import type { SkillTypeId } from '@/types/calculator'
import { DESTRUCTION_SKILL_TYPE_OPTION } from '@/types/calculator'

export const SKILL_TYPE_OPTIONS: { id: SkillTypeId; label: string }[] = [
  { id: 'basic', label: '普通攻击' },
  { id: 'dodge', label: '闪避' },
  { id: 'dash', label: '冲刺攻击' },
  { id: 'dodgeCounter', label: '闪避反击' },
  { id: 'assist', label: '支援技' },
  { id: 'special', label: '特殊技' },
  { id: 'specialBasic', label: '普通特殊技' },
  { id: 'specialEnhanced', label: '强化特殊技' },
  { id: 'chain', label: '连携技' },
  { id: 'ultimate', label: '终结技' },
  { id: 'followUp', label: '追加攻击' },
  DESTRUCTION_SKILL_TYPE_OPTION,
]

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
