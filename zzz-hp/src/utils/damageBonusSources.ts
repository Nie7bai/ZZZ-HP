import type { AgentElement } from '@/constants/agentElements'
import { roundCalc } from './calcNumberFormat'
import { allPairIds, fifthElement } from './driveDiscBuild'
import { fifthDamageBonus, pairDamageBonus } from './discElementBonus'
import type { EventDamageInputUsage, EventEffectRecord, EventViewSnapshot, PanelCalcContext } from './panelBuffCalc'

export interface DamageBonusSource {
  stage: 'external' | 'combat'
  kind: 'panel' | 'imported' | 'slot5' | 'twoPiece' | 'fourPiece' | 'agent' | 'wengine' | 'extra' | 'prepared' | 'other'
  /** 正式增伤区采用的面板槽位，可能与效果提供者不同。 */
  slotIndex: number
  sourceKey: string
  label: string
  /** 增伤百分点，弱伤取负。 */
  amount: number
  stat: 'dmgBonus' | 'skillDmgBonus' | 'dmgPenalty'
  element?: AgentElement
  discId?: string
  fromFourPiece?: boolean
  effectId?: string
  providerSlot?: number | null
}

/** 仅完整详情调用。使用增伤区真实消费的视图，避免把转模来源、触发者或队友的面板重复相加。 */
export function damageBonusSources(
  ctx: PanelCalcContext,
  views: Readonly<Record<string, EventViewSnapshot>>,
  usages: EventDamageInputUsage[],
  records: EventEffectRecord[],
  element: AgentElement | undefined,
  prepared: number | undefined | null,
  ownerSlot: number,
): DamageBonusSource[] {
  const applied = (u: EventDamageInputUsage) => u.resultKey === 'dmgMultiplier' && u.usedView !== 'convertSourcePanel'
  const input = usages.find(u => applied(u) && u.field === 'dmgBonus')
  if (!input) return []
  const { slotIndex, viewKey } = input
  const view = views[viewKey]!
  const slot = ctx.teamSlots[slotIndex]
  const result: DamageBonusSource[] = []
  const external = { stage: 'external', slotIndex, stat: 'dmgBonus' } as const
  if (slot && !slot.usesImportedPanel) {
    const { discBuild, fourPieceDriveDiscId: four, twoPieceDriveDiscId: two } = slot
    const selected = fifthElement(discBuild)
    if (selected && selected === element) {
      result.push({ ...external, kind: 'slot5', sourceKey: 'slot5', element: selected,
        label: '5 号盘 · ' + selected + '属性', amount: fifthDamageBonus(discBuild) })
    }
    for (const id of allPairIds(four, two, discBuild)) {
      const disc = ctx.driveDiscs.find(d => d.id === id)
      if (!disc) continue
      const common = pairDamageBonus(disc, undefined)
      const limited = roundCalc(pairDamageBonus(disc, element) - common)
      const pair = { ...external, kind: 'twoPiece', sourceKey: 'twoPiece:' + id, discId: id,
        fromFourPiece: id === four, label: disc.name + '（2件）' } as const
      if (common) result.push({ ...pair, amount: common })
      if (limited) result.push({ ...pair, amount: limited, element,
        sourceKey: common ? pair.sourceKey + ':' + element : pair.sourceKey })
    }
  }
  // 面板基础值或其他局外增量保留为余额。手填面板无法反推盘和套装，原值只记一次。
  const rest = roundCalc(view.externalPanel.dmgBonus - result.reduce((sum, row) => sum + row.amount, 0))
  if (rest) result.unshift({ ...external, kind: slot?.usesImportedPanel ? 'imported' : 'panel',
    sourceKey: 'external', label: '局外面板', amount: rest })
  for (const record of records) {
    const { sourceKey, stat, amount, effectId } = record
    if (!amount || (stat !== 'dmgBonus' && stat !== 'skillDmgBonus' && stat !== 'dmgPenalty')) continue
    if (!record.usedInputs.some(u => applied(u) && u.field === (stat === 'dmgPenalty' ? 'dmgPenalty' : 'dmgBonus'))) continue
    const kind = sourceKey.startsWith('drive-disc-') ? (sourceKey.endsWith('-4set') ? 'fourPiece' : 'twoPiece')
      : sourceKey.startsWith('agent-') ? 'agent' : sourceKey.startsWith('wengine-') ? 'wengine'
        : sourceKey.startsWith('extra-') ? 'extra' : 'other'
    const source = views[record.viewKey]?.sources.find(s => s.effects?.some(effect => effect.id === effectId))
    const filter = source?.effects?.find(effect => effect.id === effectId)?.elementFilter
    const providerSlot = record.providerSlot ?? record.sourceSlot
    const provider = providerSlot != null ? ctx.teamSlots[providerSlot] : undefined
    const fromFourPiece = kind === 'twoPiece' ? sourceKey.endsWith('-4set-2pc') : undefined
    const discId = kind === 'fourPiece' || fromFourPiece ? provider?.fourPieceDriveDiscId
      : kind === 'twoPiece' ? sourceKey.match(/-2set-(.+)$/)?.[1] ?? provider?.twoPieceDriveDiscId : undefined
    result.push({ stage: 'combat', slotIndex, kind, stat, amount: stat === 'dmgPenalty' ? -amount : amount,
      label: source?.label ?? record.providerName, sourceKey, effectId, providerSlot, discId, fromFourPiece,
      element: Array.isArray(filter) ? element : undefined })
  }
  if (prepared && slotIndex === ownerSlot) {
    result.push({ stage: 'combat', kind: 'prepared', slotIndex, stat: 'dmgBonus', sourceKey: 'prepared',
      label: '准备阶段', amount: prepared })
  }
  return result
}
