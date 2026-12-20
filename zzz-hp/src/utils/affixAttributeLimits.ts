import { flowObjectiveValue, type FlowScore } from './affixFlowObjective'
import { sameCalcValue } from './calcNumberFormat'
import type { PanelStats } from '@/types/calculatorPanel'
import type { OptimalEvalContext, AffixCountsEvalResult } from './optimalAffixAlloc'

export interface AffixAttributeLimit {
  key: keyof PanelStats
  eventId?: string
  mode: 'min' | 'max' | 'maintain'
  threshold: number | ''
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
