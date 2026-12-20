import type { PanelStats } from '@/types/calculatorPanel'
import { formatCalcDecimal } from '@/utils/calcNumberFormat'

// 全队对照、单人面板和顶部悬停预览共用字段顺序与显示精度。
export const EXTERNAL_PREVIEW_FIELDS: { key: keyof PanelStats; label: string }[] = [
  { key: 'hp', label: '生命值' },
  { key: 'atk', label: '攻击力' },
  { key: 'def', label: '防御力' },
  { key: 'critRate', label: '暴击率%' },
  { key: 'critDmg', label: '爆伤%' },
  { key: 'penRate', label: '穿透率%' },
  { key: 'pen', label: '穿透值' },
  { key: 'dmgBonus', label: '增伤%' },
  { key: 'reduceDefense', label: '无视防御/减防%' },
  { key: 'mastery', label: '精通' },
  { key: 'anomalyControl', label: '异常掌控' },
  { key: 'energyRegen', label: 'SP 能量回复效率%' },
  { key: 'impact', label: '冲击力' },
]

export const FINAL_PREVIEW_FIELDS: { key: keyof PanelStats; label: string }[] = [
  ...EXTERNAL_PREVIEW_FIELDS,
  { key: 'sharpenCritDmgBonus', label: '锐爆伤害%' },
  { key: 'attributeAnomalyCritRate', label: '属性异常暴击%' },
  { key: 'attributeAnomalyCritDmg', label: '属性异常爆伤%' },
  { key: 'attributeAnomalyDmgBonus', label: '属性异常增伤%' },
  { key: 'disorderDmgBonus', label: '紊乱增伤%' },
  { key: 'turbulenceDmgBonus', label: '乱流增伤%' },
]

export function formatStat(key: keyof PanelStats, value: number | null) {
  if (value == null) return '未知'
  if (
    key === 'hp' ||
    key === 'atk' ||
    key === 'def' ||
    key === 'pen' ||
    key === 'mastery' ||
    key === 'anomalyControl' ||
    key === 'anomalyDuration'
  ) {
    return Math.round(value).toLocaleString('en-US')
  }
  return formatCalcDecimal(value)
}
