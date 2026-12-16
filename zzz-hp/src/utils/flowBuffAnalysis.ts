import { projectEventEffectRecords, yieldToMain } from './optimalAffixAlloc'
import type { BuffCalculationRuntime } from './skillFlowCalculation'
import type { SkillFlowDamageLine } from './skillFlowDamageAnalysis'
import type { EventEffectSummary } from './panelBuffCalc'

export interface BuffAnalysisScope {
  lines: readonly SkillFlowDamageLine[]
  single: boolean
}

export interface BuffCoverageRow extends Pick<EventEffectSummary, 'effectId' | 'providerName' | 'stat'> {
  count: number
  damage: number
  coverage: number | null
}

async function visitScope(scope: BuffAnalysisScope, signal: AbortSignal,
  visit: (line: SkillFlowDamageLine) => void) {
  let start = performance.now()
  for (const line of scope.lines) {
    signal.throwIfAborted()
    visit(line)
    if (performance.now() - start > 12) {
      await yieldToMain()
      start = performance.now()
    }
  }
  signal.throwIfAborted()
}

export async function analyzeBuffCoverage(scope: BuffAnalysisScope, runtime: BuffCalculationRuntime, signal: AbortSignal) {
  const byEffect = new Map<string, BuffCoverageRow>()
  let total = 0
  let count = 0
  await visitScope(scope, signal, line => {
    const detail = runtime.getHitDetail(line.hit)?.evaluation
    if (!detail?.effectRecords || detail.total !== line.total) {
      throw new Error(`「${line.hit.skill.name}」的伤害与详情尚未同步，请在计算完成后重试。`)
    }
    const damage = scope.single ? detail.perHit : line.total
    const times = scope.single ? 1 : line.hit.count
    total += damage
    count += times
    for (const effect of Object.values(projectEventEffectRecords(detail.effectRecords))) {
      if (!effect.recipients.some(r => r.status === 'applied' && r.amount !== 0)) continue
      const { effectId, stat, providerName } = effect
      const row = byEffect.get(effectId) ?? { effectId, providerName, stat, count: 0, damage: 0, coverage: null }
      row.count += times
      row.damage += damage
      byEffect.set(effectId, row)
    }
  })
  const rows = [...byEffect.values()].sort((a, b) => b.damage - a.damage || b.count - a.count)
  for (const row of rows) row.coverage = total > 0 ? row.damage / total : null
  return { rows, total, count }
}

export async function simulateEffectRemoval(scope: BuffAnalysisScope, runtime: BuffCalculationRuntime,
  effectId: string, signal: AbortSignal) {
  let without = 0
  await visitScope(scope, signal, ({ hit }) => {
    const prior = hit.buffOverride
    const disabledEffectIds = [...new Set([...(prior?.disabledEffectIds ?? []), effectId])]
    const result = runtime.getHitNumbers({ ...hit, buffOverride: { ...prior, disabledEffectIds } })
    const damage = scope.single ? result?.perHit : result?.total
    if (damage == null || !Number.isFinite(damage)) {
      throw new Error(`移除后「${hit.skill.name}」无法结算，未计算贡献。`)
    }
    without += damage
  })
  return without
}
