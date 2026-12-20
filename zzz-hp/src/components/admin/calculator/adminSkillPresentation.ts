import type { Skill, SkillDamageType, SkillTypeId } from '@/types/calculator'
import { computeSkillGrowthBaseMultPercent, resolveSkillMultiplierSettings } from '@shared/skillDefinition.js'
import { compositionLabel, skillCompositionKey } from '@/utils/skillFlowDamageAnalysis'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'
import { SKILL_MULTIPLIER_MODE_LABELS } from '@/utils/skillMultiplierDisplay'

export function finalMultiplier(type: SkillDamageType) {
  return type === 'disorder' || type === 'turbulence'
}

export function levelPreview(base: number, growth: number) {
  return Array.from({ length: 16 }, (_, index) => ({
    level: index + 1,
    percent: computeSkillGrowthBaseMultPercent(base, growth, index + 1),
  }))
}

export function catalogMultiplier(skill: Skill | null, level: number) {
  if (!skill) return '不可用'
  const { multiplierMode } = resolveSkillMultiplierSettings(skill)
  if (multiplierMode === 'event') return SKILL_MULTIPLIER_MODE_LABELS.event
  if (multiplierMode === 'fixed') return skill.baseMult + '%'
  if (skill.damagePercentage == null) return '待填写'
  return computeSkillGrowthBaseMultPercent(skill.damagePercentage, skill.damagePercentageGrowth ?? 0, level) + '%'
}

export function catalogSections(skills: Skill[], resolve: (id: string) => Skill | null) {
  const buckets = new Map<string, Skill[]>()
  for (const item of skills) {
    const skill = item.cloneRelationMode === 'follow' ? resolve(item.id) ?? item : item
    const key = skillCompositionKey(skill.damageType, skill.skillTypes)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(item)
    else buckets.set(key, [item])
  }
  const order: string[] = SKILL_TYPE_OPTIONS.map(({ id }: { id: SkillTypeId }) => id)
  const rank = (key: string) => order.includes(key) ? order.indexOf(key) : order.length
  return [...buckets].sort(([a], [b]) => rank(a) - rank(b))
    .map(([id, items]) => ({ id, label: compositionLabel(id), items }))
}
