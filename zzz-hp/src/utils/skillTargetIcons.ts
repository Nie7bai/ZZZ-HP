import type { BuffSkillTarget, Skill } from '@/types/calculator'
import { skillTypeIcon, type SkillTypeIconInfo } from '@/utils/skillTypeIcons'

type SkillIconSource = Pick<Skill, 'damageType' | 'skillTypes' | 'element'>

let skillLookup: ((skillId: string) => SkillIconSource | undefined) | null = null

/** 招式库加载后注入：把「指定招式」目标换算成对应图标。 */
export function registerSkillTargetIconLookup(
  lookup: ((skillId: string) => SkillIconSource | undefined) | null,
): void {
  skillLookup = lookup
}

export function skillTargetIcon(target: BuffSkillTarget): SkillTypeIconInfo | undefined {
  if (target.kind === 'skillType') {
    return skillTypeIcon({ damageType: 'normal', skillTypes: [target.skillType], element: undefined })
  }
  const skill = skillLookup?.(target.skillId)
  return skill ? skillTypeIcon({ ...skill, skillTypes: skill.skillTypes ?? [] }) : undefined
}
