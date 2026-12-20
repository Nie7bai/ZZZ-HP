import type { InjectionKey, Ref } from 'vue'
import type { AffixCounts } from '@/types/calculatorPanel'
import type { AgentRole } from '@/utils/calculatorUi'
import { resolveAssetUrl } from '@/utils/gameData'

export type DiscSetItem = { id: string; name: string; avatar_image?: string | null }
// 记录对比等旧快照只有名称，渲染时查当前目录，不把图片写进方案。
export const discCatalogKey: InjectionKey<Readonly<Ref<readonly DiscSetItem[]>>> = Symbol('discCatalog')

// 只用于标色，不据此判断有效条数、分配预算或计算伤害。
const commonStats: Record<AgentRole, readonly (keyof AffixCounts)[]> = {
  强攻: ['atkPercent', 'critRate', 'critDmg'],
  击破: ['atkPercent', 'critRate', 'critDmg'],
  异常: ['atkPercent', 'mastery'],
  支援: ['atkPercent', 'atkFlat'],
  防护: ['hpPercent', 'defPercent'],
  命破: ['hpPercent', 'critRate', 'critDmg'],
  锋御: ['defPercent', 'critRate', 'critDmg'],
}

export function commonDiscStat(role: string | undefined, key: keyof AffixCounts) {
  return !!role && Object.hasOwn(commonStats, role) && commonStats[role as AgentRole].includes(key)
}

// 保留原生 select 的键盘操作和表单值。支持 base-select 的浏览器也在选项前绘图。
export function discChoiceStyle(set?: DiscSetItem) {
  const url = resolveAssetUrl(set?.avatar_image)
  if (!url || set?.id === 'none') return
  return {
    backgroundImage: `url(${JSON.stringify(url)}), var(--disc-choice-bg, none)`, backgroundRepeat: 'no-repeat',
    backgroundPosition: '9px center, center', backgroundSize: '20px 20px, 100% 100%', paddingInlineStart: '35px',
  }
}
