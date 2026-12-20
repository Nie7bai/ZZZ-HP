import type { BuffEffect, DriveDiscBuffDoc } from '@/types/calculator'
import type { PanelStats } from '@/types/calculatorPanel'
import { effectMatchesElement } from './buffEffect'
import { roundCalc } from './calcNumberFormat'
import { allPairIds, discMainValue, fifthElement, maxElementBonus, type DiscBuild } from './driveDiscBuild'

interface DiscSelection {
  fourPieceDriveDiscId: string
  twoPieceDriveDiscId: string
  discBuild?: DiscBuild
  usesImportedPanel?: boolean
}

export function isElementalPairBonus(effect: BuffEffect) {
  return effect.stat === 'dmgBonus' && effect.kind === 'fixed' && Array.isArray(effect.elementFilter)
}

// 结构化效果块与扁平效果是同一份数据的两种表示。老盘只有汇总值时按通用增伤处理。
export function pairDamageBonus(disc: DriveDiscBuffDoc, element: string | undefined) {
  const effects = disc.twoPieceEffectBlocks?.length
    ? disc.twoPieceEffectBlocks.flatMap(block => block.effects)
    : disc.twoPieceEffects
  if (!effects?.some(isElementalPairBonus)) return disc.twoPieceMods?.dmgBonus ?? 0
  let bonus = 0
  for (const effect of effects) {
    if (effect.stat !== 'dmgBonus') continue
    if (isElementalPairBonus(effect) && (!element || !effectMatchesElement(effect, element))) continue
    bonus += Number(effect.value ?? effect.valuePerStack) || 0
  }
  return bonus
}

export function fifthDamageBonus(build?: DiscBuild) {
  const piece = build?.individual ? build.pieces.find(p => p.slot === 5 && p.main === 'dmgBonus') : undefined
  return piece ? discMainValue(piece) : maxElementBonus
}

/** 词条面板按持有者展示。逐击只置换套装里与元素有关的部分，保留其余面板和词条增量。 */
export function projectDiscElement(
  panel: PanelStats,
  slot: DiscSelection | undefined,
  discs: readonly DriveDiscBuffDoc[],
  owner: string | undefined,
  event: string | undefined,
): PanelStats {
  if (!slot || slot.usesImportedPanel) return panel
  const { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two, discBuild: build } = slot
  let delta = 0
  if (event && event !== owner) {
    for (const id of allPairIds(four, two, build)) {
      const disc = discs.find(item => item.id === id)
      if (disc) delta += pairDamageBonus(disc, event) - pairDamageBonus(disc, owner)
    }
  }
  // 词条面板已含完整主属性。旧汇总档的缺省元素在进入求值上下文时按该角色补齐。
  const element = fifthElement(build)
  if (element && element !== (event || owner)) delta -= fifthDamageBonus(build)
  return delta ? { ...panel, dmgBonus: roundCalc(panel.dmgBonus + delta) } : panel
}
