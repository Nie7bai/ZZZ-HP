import type { Skill, SkillConvertFromKey, SkillMultiplierTalentLevelKey } from '@/types/calculator'
import {
  computeSkillGrowthBaseMultPercent,
  resolveSkillMultiplierSettings,
  resolveSkillTalentLevelKey,
  SKILL_TALENT_LEVEL_KEYS,
} from '@shared/skillDefinition.js'

/** 面板导入配置的五大类技能等级（连携/终结共用一档） */
export type SkillTalentLevelKey = SkillMultiplierTalentLevelKey

export { resolveSkillTalentLevelKey, SKILL_TALENT_LEVEL_KEYS }
export const computeNanokaBaseMultPercent = computeSkillGrowthBaseMultPercent

export type SkillTalentLevels = Record<SkillTalentLevelKey, number>

/** 转模来源「技能等级键」→ 五大类等级键（buffEffect.resolveConvertValue 用） */
export const SKILL_CONVERT_FROM_TO_TALENT_KEY: Record<
  SkillConvertFromKey,
  SkillTalentLevelKey
> = {
  skillLevelBasic: 'basic',
  skillLevelDodge: 'dodge',
  skillLevelAssist: 'assist',
  skillLevelSpecial: 'special',
  skillLevelChainUltimate: 'chainUltimate',
}

export function isSkillConvertFromKey(value: string): value is SkillConvertFromKey {
  return value in SKILL_CONVERT_FROM_TO_TALENT_KEY
}

export const SKILL_TALENT_LEVEL_LABELS: Record<SkillTalentLevelKey, string> = {
  basic: '普通攻击',
  dodge: '闪避',
  assist: '支援攻击',
  special: '特殊技',
  chainUltimate: '连携/终结',
}

export const DEFAULT_SKILL_TALENT_LEVEL = 12

/** 影画档位对应的技能等级上下限 */
export function skillTalentLevelBoundsForRank(rank: number | null | undefined): {
  min: number
  max: number
} {
  const r = Math.max(0, Math.min(6, Math.round(Number(rank) || 0)))
  if (r >= 5) return { min: 5, max: 16 }
  if (r >= 3) return { min: 3, max: 14 }
  return { min: 1, max: 12 }
}

/** 未配置时默认取该影画档位上限 */
export function defaultSkillTalentLevelForRank(rank: number | null | undefined): number {
  return skillTalentLevelBoundsForRank(rank).max
}

export function clampSkillTalentLevel(
  level: number,
  rank: number | null | undefined,
): number {
  const { min, max } = skillTalentLevelBoundsForRank(rank)
  const n = Number(level)
  if (!Number.isFinite(n)) return max
  return Math.max(min, Math.min(max, Math.round(n)))
}

export function createDefaultSkillTalentLevels(
  rank: number | null | undefined = 0,
): SkillTalentLevels {
  const level = defaultSkillTalentLevelForRank(rank)
  return {
    basic: level,
    dodge: level,
    assist: level,
    special: level,
    chainUltimate: level,
  }
}

export function isDefaultSkillTalentLevels(levels: SkillTalentLevels, rank: number) {
  const defaultLevel = defaultSkillTalentLevelForRank(rank)
  return SKILL_TALENT_LEVEL_KEYS.every(key => levels[key] === defaultLevel)
}

export function fillSkillTalentLevels(
  raw?: Partial<SkillTalentLevels> | null,
  rank: number | null | undefined = 0,
): SkillTalentLevels {
  const base = createDefaultSkillTalentLevels(rank)
  if (!raw) return base
  for (const key of SKILL_TALENT_LEVEL_KEYS) {
    const value = Number(raw[key])
    if (Number.isFinite(value)) base[key] = clampSkillTalentLevel(value, rank)
  }
  return base
}

type SkillMultiplierDefinition = Pick<
  Skill,
  | 'baseMult'
  | 'damageType'
  | 'skillTypes'
  | 'multSource'
  | 'damagePercentage'
  | 'damagePercentageGrowth'
  | 'radianceTalentKey'
  | 'multiplierMode'
  | 'multiplierTalentLevelKey'
>

/** 已结算事件的成长标注。使用事件自己的等级与实际定义值。 */
export function buildSkillBaseMultNote(
  skill: SkillMultiplierDefinition,
  talentLevel: number | null | undefined,
  effectiveBaseMult?: number,
): string | null {
  const { multiplierMode, multiplierTalentLevelKey } = resolveSkillMultiplierSettings(skill)
  if (multiplierMode !== 'growth' || !multiplierTalentLevelKey || talentLevel == null
    || !Number.isFinite(talentLevel)) return null
  const percentage = Number(skill.damagePercentage)
  if (!Number.isFinite(percentage)) return null
  const growth = Number(skill.damagePercentageGrowth) || 0
  const total = effectiveBaseMult ?? computeSkillGrowthBaseMultPercent(percentage, growth, talentLevel)
  const label = SKILL_TALENT_LEVEL_LABELS[multiplierTalentLevelKey]
  const fallback = total === 0 ? '（定义值，实际倍率按事件的回落规则）' : ''
  return `招式倍率：${label} Lv.${talentLevel} · ${percentage / 100}% + ${growth / 100} 个百分点 × (${talentLevel} − 1) = ${total}%${fallback}`
}

/** 结算与展示读取同一个倍率设置，技能等级沿用角色槽位档位。 */
export function resolveEffectiveBaseMult(
  skill: SkillMultiplierDefinition,
  levels?: Partial<SkillTalentLevels> | null,
  rank: number | null | undefined = 0,
): { baseMult: number; talentLevel: number | null; talentKey: SkillTalentLevelKey | null } {
  const { multiplierMode, multiplierTalentLevelKey: talentKey } = resolveSkillMultiplierSettings(skill)
  // 事件模式的倍率由本次事件决定：这里只返回 0 与空等级（Spec §3.1 第 1 项）。
  if (multiplierMode === 'event') {
    return { baseMult: 0, talentLevel: null, talentKey: null }
  }
  if (multiplierMode === 'growth' && talentKey && Number.isFinite(Number(skill.damagePercentage))) {
    const talentLevel = fillSkillTalentLevels(levels, rank)[talentKey]
    return {
      baseMult: computeSkillGrowthBaseMultPercent(skill.damagePercentage, skill.damagePercentageGrowth, talentLevel),
      talentLevel,
      talentKey,
    }
  }

  return {
    baseMult: Number(skill.baseMult) || 0,
    talentLevel: null,
    talentKey: null,
  }
}
