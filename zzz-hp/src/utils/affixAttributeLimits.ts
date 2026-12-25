import { flowObjectiveValue, type AffixFlow, type FlowScore } from './affixFlowObjective'
import { sameCalcValue } from './calcNumberFormat'
import type { PanelStats } from '@/types/calculatorPanel'
import type { AffixLibraryEntry } from './affixLibrary'
import type { OptimalEvalContext, AffixCountsEvalResult } from './optimalAffixAlloc'

export interface AffixAttributeLimit {
  key: keyof PanelStats
  eventId?: string
  mode: 'min' | 'max' | 'maintain'
  threshold: number | ''
}

export function attributeLimitEvents(flow: Pick<AffixFlow, 'id' | 'hits'>, agentId: string) {
  return flow.hits.flatMap((hit, index) => hit.count > 0 && hit.ownerAgentId === agentId
    ? [{ flowId: flow.id, id: hit.id, label: `第 ${index + 1} 次 · ${hit.skill.name}` }]
    : [])
}

export function attributeLimitEventIssue(
  limits: readonly AffixAttributeLimit[],
  events: ReturnType<typeof attributeLimitEvents>,
  constraintFlowId: string | undefined,
) {
  return limits.some(rule => rule.eventId &&
    !events.some(event => event.flowId === constraintFlowId && event.id === rule.eventId))
    ? '属性约束的事件已失效，请重选或移除该限制。' : ''
}

export function withConstraintEvents(ctx: OptimalEvalContext, limits: readonly AffixAttributeLimit[]) {
  const ids = [...new Set(limits.flatMap(l => l.eventId ? [l.eventId] : []))]
  return ids.length ? { ...ctx, constraintEventIds: ids } : ctx
}

export type Reading = { external:PanelStats; eventLines: Pick<AffixCountsEvalResult['eventLines'][number], 'eventId'|'constraintPanel'>[] }
function read(value: Reading, rule: AffixAttributeLimit) {
  const panel = rule.eventId ? value.eventLines.find(e => e.eventId === rule.eventId)?.constraintPanel : value.external
  const n = panel?.[rule.key]
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}

export function deficit(mode: AffixAttributeLimit['mode'], target?: number, value?: number) {
  if (target == null || value == null) return 1e9
  const missing = mode === 'max' ? value - target : target - value
  if (missing <= 0 || sameCalcValue(target, value)) return 0
  return missing / Math.max(1, Math.abs(target))
}

export function compareAttributes(limits: readonly AffixAttributeLimit[], original: Reading, candidate: Reading) {
  const rows = limits.map(rule => {
    const before = read(original, rule)
    const after = read(candidate, rule)
    const target = rule.mode === 'maintain' ? before :
      typeof rule.threshold === 'number' && Number.isFinite(rule.threshold) ? rule.threshold : undefined
    const gap = deficit(rule.mode, target, after)
    return { ...rule, before, after, target, gap, unknown: target == null || after == null }
  })
  const distance = rows.reduce((n, row) => n + row.gap, 0)
  return { rows, distance, passed: distance === 0 }
}
export type AttributeComparison = ReturnType<typeof compareAttributes>

export function unsatisfiedLoadoutReason(result: {
  comparison?: AttributeComparison; exhaustive?: boolean; truncated?: boolean
}) {
  if (result.comparison?.rows.some(row => row.unknown)) return '约束数据不足，无法判断是否达标'
  if (result.exhaustive) return '已穷举，当前范围内没有满足全部限制的配装'
  return '本次未找到满足全部限制的配装' + (result.truncated ? '，搜索未完成' : '')
}

type Rolls = Record<string, number>

/** 换套后只拿单档变化试排一份分配。每步缩小总缺口，是否达标仍由实算决定。 */
export function rebalanceForLimits(
  source: Rolls, comparison: AttributeComparison, changes: ReadonlyMap<string, readonly number[]>,
  subs: AffixLibraryEntry[], fixed: Rolls, allowed: (rolls: Rolls, entry: AffixLibraryEntry) => number,
  budget: number,
) {
  if (comparison.passed || comparison.rows.some(row => row.unknown)) return
  let rolls = source
  let distance = comparison.distance
  let values = comparison.rows.map(row => row.after!)
  // 空来源可用剩余预算，空去向允许为满足上限而退回一档。
  const donors = [undefined, ...subs]
  const receivers = [...subs, undefined]
  for (let step = 0; step < budget && distance > 0; step++) {
    let best: { rolls: Rolls; values: number[] } | undefined
    for (const from of donors) {
      if (from && (rolls[from.id] ?? 0) <= (fixed[from.id] ?? 0)) continue
      const base = from ? { ...rolls, [from.id]: rolls[from.id]! - 1 } : rolls
      const loss = from && changes.get(from.id)
      for (const to of receivers) {
        if (from === to) continue
        const gain = to && changes.get(to.id)
        const next = values.map((value, i) => value + (gain?.[i] ?? 0) - (loss?.[i] ?? 0))
        const gap = comparison.rows.reduce((sum, rule, i) => sum + deficit(rule.mode, rule.target, next[i]), 0)
        if (gap >= distance || (to && allowed(base, to) < 1)) continue
        distance = gap
        best = { rolls: to ? { ...base, [to.id]: (base[to.id] ?? 0) + 1 } : base, values: next }
      }
    }
    if (!best) return
    rolls = best.rolls
    values = best.values
  }
  if (distance === 0) return rolls
}

export function compareRank(a: {comparison?: AttributeComparison; totalDamage: number; flowScore?: FlowScore},
  b: {comparison?: AttributeComparison; totalDamage: number; flowScore?: FlowScore}) {
  return (a.comparison?.distance ?? 0) - (b.comparison?.distance ?? 0) ||
    flowObjectiveValue(b.flowScore, b.totalDamage) - flowObjectiveValue(a.flowScore, a.totalDamage)
}

export function attributeWarnings(original: Reading, candidate: Reading) {
  const keys = ['impact', 'anomalyControl', 'energyRegen'] as const
  return compareAttributes(keys.map(key => ({ key, mode: 'maintain', threshold: '' })), original, candidate)
    .rows.filter(row => row.gap > 0)
}
