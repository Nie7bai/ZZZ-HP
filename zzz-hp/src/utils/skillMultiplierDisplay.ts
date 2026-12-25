import type { SkillDamageType, SkillMultiplierMode } from '@/types/calculator'

export const SKILL_MULTIPLIER_MODE_LABELS = {
  fixed: '固定倍率',
  growth: '按技能等级成长',
  event: '按事件计算',
} as const satisfies Record<SkillMultiplierMode, string>

/** 招式未结算时说明事件的倍率取值。已结算视图使用事件结果。 */
export function skillEventMultiplierSource(damageType: SkillDamageType): string {
  switch (damageType) {
    case 'normal':
    case 'pierce':
    case 'sharpen':
      return '本次事件的直伤面板倍率'
    case 'attributeAnomaly':
      return '本次触发者的属性异常倍率'
    case 'anomalyRelease':
      return '本次触发者的异放面板倍率与生效的倍率转模'
    case 'disorder':
      return '异常强度提供者的基础倍率与时间补偿'
    case 'turbulence':
      return '异常强度提供者的乱流基础倍率与时间补偿'
    case 'radiance':
      return '本次触发者的耀变倍率'
    case 'additionalDamage':
      return '本次异常类触发者的异常精通与本招固定倍率'
  }
}
