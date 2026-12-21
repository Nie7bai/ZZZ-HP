import { AGENT_ELEMENTS, type AgentElement } from '@/constants/agentElements'
import {
  createEmptyAffixCounts,
  type AffixCounts,
  type DriveDiscSlot5StatId,
  type AffixDriveDiscMainStats,
} from '@/types/calculatorPanel'
import {
  DRIVE_DISC_SLOT_5_OPTIONS,
  createEmptyAffixDriveDiscMainStatContribution,
} from './affixDriveDiscConfig'

import * as rules from '@shared/driveDiscRules.js'
export const { rankLevels, discRollValues } = rules
export const AFFIX_VALUE_PER_COUNT = rules.AFFIX_VALUE_PER_COUNT satisfies Record<keyof AffixCounts, number>

export const maxElementBonus = DRIVE_DISC_SLOT_5_OPTIONS.find((o) => o.id === 'dmgBonus')!.value
type Rank = keyof typeof rankLevels
export interface DriveDiscPiece {
  inventory?: true
  id: string
  slot: number
  setId: string
  rank: Rank
  level: number
  main: string
  element?: AgentElement
  mainValue?: number
  subs: { key: keyof AffixCounts; upgrades: number }[]
}

export interface DiscBuild {
  individual: boolean
  pieces: DriveDiscPiece[]
  extraPairs: string[]
  element?: AgentElement
}

export function discOptions(slot: number, rank: Rank) {
  return rules.discOptions(slot, rank)
}

export function discMainValue(piece: DriveDiscPiece) {
  return piece.level === rankLevels[piece.rank]
    ? (discOptions(piece.slot, piece.rank).find((o) => o.id === piece.main)?.value ?? 0)
    : Number(piece.mainValue) || 0
}

export function discSelection(pieces: DriveDiscPiece[]) {
  return rules.discSelection(pieces)
}

export function additionalPairs(build?: DiscBuild) {
  return build?.individual ? discSelection(build.pieces).extraPairs : (build?.extraPairs ?? [])
}

export function allPairIds(four: string, two: string, build?: DiscBuild) {
  return [...new Set([four, two, ...additionalPairs(build)].filter((id) => id && id !== 'none'))]
}

export function discInputs(pieces: DriveDiscPiece[]): AffixDriveDiscMainStats {
  const main = (slot: number) => pieces.find((p) => p.slot === slot)?.main ?? ''
  return {
    slot4MainStat: main(4),
    slot5MainStat: main(5),
    slot6MainStat: main(6),
  } as AffixDriveDiscMainStats
}

export function discBuildError(build: DiscBuild): string {
  return rules.discBuildError(build)
}

export function validSlotDiscs(slot: {
  discBuild?: DiscBuild
  fourPieceDriveDiscId?: string
  twoPieceDriveDiscId?: string
}) {
  return rules.validSlotDiscs(slot)
}

export function sumDiscs(pieces: DriveDiscPiece[], mains: AffixDriveDiscMainStats) {
  const stats = createEmptyAffixDriveDiscMainStatContribution()
  const subs = createEmptyAffixCounts()
  for (const p of pieces) {
    if (p.slot <= 3) subs[p.main as keyof AffixCounts] += discMainValue(p)
    for (const s of p.subs) subs[s.key] += (1 + s.upgrades) * discRollValues[p.rank][s.key]
  }
  for (const slot of [4, 5, 6] as const) {
    const id = mains[('slot' + slot + 'MainStat') as keyof AffixDriveDiscMainStats]
    if (!id) continue
    const p = pieces.find((p) => p.slot === slot)
    stats[id] +=
      p?.main === id ? discMainValue(p) : (discOptions(slot, 'S').find((o) => o.id === id)?.value ?? 0)
  }
  return { stats, subs }
}

/** 构建候选时用元素区分五号盘。落盘仍存 dmgBonus 和原来的 element 字段。 */
export type FifthChoice = DriveDiscSlot5StatId | AgentElement
export type TrialMainStats = Omit<AffixDriveDiscMainStats, 'slot5MainStat'> & { slot5MainStat: FifthChoice | '' }
export const FIFTH_TRIAL_OPTIONS = DRIVE_DISC_SLOT_5_OPTIONS.flatMap<{ id: FifthChoice; value: number; label: string }>(
  option => option.id === 'dmgBonus'
    ? AGENT_ELEMENTS.map(id => ({ ...option, id, label: id + option.label }))
    : [option],
)

export function isDiscElement(id?: string): id is AgentElement {
  return AGENT_ELEMENTS.some(element => element === id)
}

export function fifthElement(build?: DiscBuild) {
  return build?.individual ? build.pieces.find(p => p.slot === 5 && p.main === 'dmgBonus')?.element ?? build.element
    : build?.element
}

/** 只补有增伤主属性的旧记录。无主属性、仅有面板数值和已指定的异属性都不能据角色重写。 */
export function restoreFifthElement(build: DiscBuild | undefined, fifth?: string, owner?: string): DiscBuild | undefined {
  if (fifth !== 'dmgBonus' || !isDiscElement(owner) || fifthElement(build)) return build
  if (build?.individual) {
    if (!build.pieces.some(p => p.slot === 5 && p.main === 'dmgBonus')) return build
    return { ...build, pieces: build.pieces.map(p => p.slot === 5 ? { ...p, element: owner } : p) }
  }
  return { individual: false, pieces: [], extraPairs: [], ...build, element: owner }
}

export function trialMainStats(mains: AffixDriveDiscMainStats, build?: DiscBuild, owner?: string): TrialMainStats {
  if (mains.slot5MainStat !== 'dmgBonus') return mains
  return { ...mains, slot5MainStat: fifthElement(build) ?? (isDiscElement(owner) ? owner : 'dmgBonus') }
}

export function canonicalMainStats(mains: TrialMainStats): AffixDriveDiscMainStats {
  const fifth = mains.slot5MainStat
  return { ...mains, slot5MainStat: isDiscElement(fifth) ? 'dmgBonus' : fifth }
}

export function hypotheticalDiscBuild(build: DiscBuild | undefined, fifth: string, owner?: string): DiscBuild | undefined {
  if (fifth === 'dmgBonus') return restoreFifthElement(build, fifth, owner)
  const element = isDiscElement(fifth) ? fifth : undefined
  if (!build) return element ? { individual: false, pieces: [], extraPairs: [], element } : undefined
  if (!build.individual) return { ...build, element }
  // 逐盘试算保留实际盘的等级和数值。原盘不是增伤或该位为空时，sumDiscs 使用满级假设值。
  const hasBonus = build.pieces.some(p => p.slot === 5 && p.main === 'dmgBonus')
  return {
    ...build,
    element: hasBonus ? undefined : element,
    pieces: build.pieces.map(p => p.slot === 5 && hasBonus ? { ...p, element } : p),
  }
}

export function withoutDiscSubs(build?: DiscBuild) {
  return build?.individual ? { ...build, pieces: build.pieces.map((p) => ({ ...p, subs: [] })) } : build
}
