import type { Skill } from '@/types/calculator'
import { compositionLabel, skillCompositionKey, type SkillCompositionKey } from '@/utils/skillFlowDamageAnalysis'

export interface SkillTypeIconInfo {
  key: SkillCompositionKey | 'group'
  label: string
  src?: string
}

// 按饼图类型 ID 命名，如 skill-icons/specialEnhanced.webp。仅引用实际存在的文件。
const files = import.meta.glob<string>('../assets/skill-icons/*.{webp,png,svg}', {
  eager: true, import: 'default', query: '?url',
})

export function skillTypeIcon(
  skill: Pick<Skill, 'damageType' | 'skillTypes'> | 'group' | null | undefined,
): SkillTypeIconInfo | undefined {
  if (!skill) return
  // 技能组可能含多种类型，只给组本身留独立入口，成员按各自的招式分类。
  const key = skill === 'group' ? 'group' : skillCompositionKey(skill.damageType, skill.skillTypes)
  const path = `../assets/skill-icons/${key}`
  return {
    key,
    label: key === 'group' ? '技能组' : compositionLabel(key),
    src: files[`${path}.webp`] ?? files[`${path}.png`] ?? files[`${path}.svg`],
  }
}
