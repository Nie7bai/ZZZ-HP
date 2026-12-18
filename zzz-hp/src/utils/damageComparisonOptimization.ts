import { createEmptyAffixDriveDiscMainStats } from '@/types/calculatorPanel'
import { resolveActivePanelSourceKind } from './agentPanelSources'
import { loadoutProblem, solveTheoryLoadout, solveReallocation, fixedSubstatRules, type TheoryMode, type TheoryOptions } from './theoryLoadout'
import type { ExtraBuffApplySlot } from '@/types/extraBuff'
import {
  solveOptimalAffixAllocationAsync, resolveAffixSearchParams, type AffixOptimizerAsyncOptions,
  type AffixOptimizerProgress, type AffixOptimizerResult,
} from '@/utils/affixOptimizer'
import { getUnusableAffixDriveDiscMainSlots } from '@/utils/affixDriveDiscConfig'

import {
  calculatePreparedDamageComparisonAsync, prepareFixedDamageComparison,
  type FixedDamageComparisonInputs, type FixedDamageComparisonResult, type FixedDamageComparisonRow,
} from '@/utils/fixedDamageComparison'
import { buildOptimalEvalContext, evaluateAffixCounts, yieldToMain } from '@/utils/optimalAffixAlloc'
import { resolveSlotExternalPanel } from '@/utils/panelSourceResolution'
import { resolveBuffSelectionForSlot } from '@/utils/panelBuffCalc'
import { buildGenericPanelSkillContext } from '@/utils/resolvedHit'
import { createBuffCalculationRuntime } from '@/utils/skillFlowCalculation'

export type DamageComparisonOptimizationSettings = Omit<TheoryOptions, 'ctx' | 'rateFlows' | 'maxTotalRolls' | 'extraCost'> & {
  startFrom: TheoryMode
  budget: number
  extraCost?: number
  libraryName: string
  attributeLabels?: Record<string, string>
  constraintFlowId?: string
  locks?: string
}

type Allocation = Pick<AffixOptimizerResult, 'rollsByEntryId' | 'usedRolls' | 'totalDamage' | 'truncated' | 'extraGains' | 'counts' | 'panelDeltas' | 'valuePerCount' | 'comparison' | 'warnings'>

export type OptimizedDamageComparisonResult = FixedDamageComparisonResult & {
  allocation: Allocation
  startFrom: DamageComparisonOptimizationSettings['startFrom']
  fixedMainExtraCost: number
  totalBudget: number
  sets?: string
}

function sameDamage(left: number, right: number) {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= 1e-9 * Math.max(1, Math.abs(left), Math.abs(right))
}

export async function optimizeDamageComparisonRow(
  inputs: FixedDamageComparisonInputs, testSlotIndex: number, row: FixedDamageComparisonRow,
  settings: DamageComparisonOptimizationSettings, options: AffixOptimizerAsyncOptions & { signal: AbortSignal },
): Promise<OptimizedDamageComparisonResult | null> {
  if (options.signal.aborted) return null
  const prepared = prepareFixedDamageComparison(inputs, testSlotIndex, row, settings.startFrom)
  const originalContext = prepared.context
  const slot = originalContext.teamSlots[testSlotIndex]!
  const agent = originalContext.agents.find(item => item.id === slot.agentId)!
  const mains = inputs.panelSources[slot.agentId]?.affixDriveDiscMainStats
  const unusableMainSlots = getUnusableAffixDriveDiscMainSlots(mains)
  if (settings.startFrom !== 'append' && (!mains || unusableMainSlots.length)) {
    throw new Error(`驱动盘 ${unusableMainSlots.join('、')} 号位的主属性缺失或无效，请在角色配置确认后重试`)
  }
  if (settings.startFrom !== 'append' && resolveActivePanelSourceKind(inputs.panelSources[slot.agentId]) !== 'affixDerived') {
    throw new Error('需要完整配装，请先启用词条导入')
  }
  if (settings.attributeLimits?.some(limit => limit.eventId && (settings.constraintFlowId !== row.flowId
    || !prepared.hits.some(hit => hit.id === limit.eventId && hit.count > 0 && hit.ownerAgentId === slot.agentId)))) {
    throw new Error('约束来源不可用')
  }
  if (!Number.isInteger(settings.budget) || settings.budget < 1 || settings.budget > 60) throw new Error('词条数必须为 1～60')
  const isMb = agent.profession === '命破'
  const isFengYu = agent.profession === '锋御'
  const testedPanel = originalContext.activeSlotPanels?.[slot.agentId]
  if (!testedPanel) throw new Error('追加词条需要已生效的角色配置面板')
  const teammateIndex = originalContext.mainSlotIndex === testSlotIndex ? -1 : originalContext.mainSlotIndex
  const teammateId = originalContext.teamSlots[teammateIndex]?.agentId
  const teammatePanel = teammateId ? prepared.mainExternal : null
  const fixedTeamGains = teammateId ? prepared.sourceExtraGains.map(gain => gain.id.startsWith('affix-gain:')
    ? { ...gain, applySlot: teammateIndex as ExtraBuffApplySlot, effects: gain.effects.map(effect => ({ ...effect, applyTarget: 'self' as const })) }
    : gain) : []
  const context = {
    ...originalContext, isMb, isFengYu, mainSlotIndex: testSlotIndex, driveDiscMainStats: mains ?? createEmptyAffixDriveDiscMainStats(),
    hits: prepared.hits, extraGains: [...(originalContext.extraGains ?? []), ...fixedTeamGains],
    buffSelection: originalContext.slotBuffSelections
      ? resolveBuffSelectionForSlot(originalContext.slotBuffSelections, testSlotIndex)
      : originalContext.mainSlotIndex === testSlotIndex ? originalContext.buffSelection : null,
    activeSlotPanels: {
      ...originalContext.activeSlotPanels,
      ...(teammateId && teammatePanel ? { [teammateId]: teammatePanel } : {}),
      [slot.agentId]: testedPanel,
    },
  }
  const slotExternalPanels = Object.fromEntries(context.teamSlots.flatMap((member, slotIndex) =>
    member.agentId ? [[slotIndex, resolveSlotExternalPanel({ ...context, slotIndex })]] : []))
  const ctx = buildOptimalEvalContext({
    ...context, slotExternalPanels,
    skillContext: buildGenericPanelSkillContext({ damageKind: inputs.globalDamageKind, staggerPhase: inputs.staggerPhase ?? 'stagger' }),
  })
  if (settings.startFrom !== 'append') {
    const problem = loadoutProblem(ctx, inputs.panelSources[slot.agentId]?.affixCounts)
    if (problem) throw new Error(problem)
  }
  const formalInput = {
    contextInput: context, externalPanelPolicy: 'configured' as const,
    staggerPhase: inputs.staggerPhase, globalDamageKind: inputs.globalDamageKind,
  }
  const baselineRuntime = createBuffCalculationRuntime({ ...formalInput, mainExternal: testedPanel, sourceExtraGains: [] })
  for (const hit of prepared.hits) {
    if (hit.count > 0 && !baselineRuntime.getHitNumbers(hit)) {
      throw new Error(`事件「${hit.skill.name}」缺少可结算的角色或面板`)
    }
  }
  // A retained teammate or a manually entered card can already own this library-generated gain ID.
  // Namespace only collisions, so ordinary row overrides on existing distinct IDs keep their meaning.
  const occupiedGainIds = new Set(context.extraGains.map(gain => gain.id))
  const occupiedEntryIds = new Set([...settings.entries, ...settings.custom ?? []].map(entry => entry.id))
  const originalEntryIds = new Map<string, string>()
  function uniqueEntry(entry: TheoryOptions['entries'][number]) {
    if (!entry.target.startsWith('gain:') || !occupiedGainIds.has(`affix-gain:${entry.id}`)) return entry
    let alias = `comparison:${testSlotIndex}:${entry.id}`
    while (occupiedEntryIds.has(alias) || occupiedGainIds.has(`affix-gain:${alias}`)) alias += ':new'
    occupiedEntryIds.add(alias)
    occupiedGainIds.add(`affix-gain:${alias}`)
    originalEntryIds.set(alias, entry.id)
    return { ...entry, id: alias }
  }
  let allocation: Allocation
  let winning = ctx
  let fixedMainExtraCost = 0
  let sets: string | undefined
  const common = { ...settings, ctx, entries: settings.entries.map(uniqueEntry),
    maxTotalRolls: settings.budget, extraCost: settings.extraCost ?? 1 }
  try {
    if (settings.startFrom === 'rebuild') {
      const custom = settings.custom?.map(uniqueEntry)
      const aliases = new Map([...originalEntryIds].map(([id, original]) => [original, id]))
      const alias = (id: string) => aliases.get(id) ?? id
      const result = await solveTheoryLoadout({ ...common, custom,
        fourIds: settings.fourIds?.map(alias), twoIds: settings.twoIds?.map(alias),
        fourId: alias(settings.fourId ?? ''), twoId: alias(settings.twoId ?? ''),
      }, options)
      winning = result.ctx
      sets = result.four + ' / ' + result.two
      allocation = { ...result.values, rollsByEntryId: result.rolls, totalDamage: result.total,
        comparison: result.comparison, warnings: result.warnings, usedRolls: result.used, truncated: result.truncated }
    } else if (settings.startFrom === 'reallocate') {
      const result = await solveReallocation(common, options)
      winning = result.ctx
      allocation = result.allocation
      fixedMainExtraCost = result.fixedMainExtraCost
    } else {
      const { entries } = fixedSubstatRules(common.entries, settings.budget)
      if (!entries.length) throw new Error('没有可用的副词条')
      allocation = await solveOptimalAffixAllocationAsync({
        ctx, maxTotalRolls: settings.budget, entries, attributeLimits: settings.attributeLimits,
        ...resolveAffixSearchParams(settings), maxWorkUnits: settings.maxWorkUnits,
      }, options)
    }
  } catch (error) {
    if (options.signal.aborted) return null
    throw error
  }
  if (options.signal.aborted) return null
  if (allocation.comparison?.passed === false) {
    const reason = allocation.comparison.rows.some(r => r.unknown) ? '约束数据不足' : '未找到满足全部限制的配装'
    throw new Error(reason + (allocation.truncated ? '，搜索未完成' : ''))
  }
  const checked = evaluateAffixCounts(winning, allocation.counts, allocation.panelDeltas, allocation.valuePerCount, allocation.extraGains)
  const finalContext = { ...context, teamSlots: winning.panelContext.teamSlots,
    driveDiscMainStats: winning.driveDiscMainStats, activeSlotPanels: { ...context.activeSlotPanels, [slot.agentId]: checked.external } }
  const result = await calculatePreparedDamageComparisonAsync({
    ...prepared, context: finalContext, mainExternal: checked.external, sourceExtraGains: allocation.extraGains ?? [],
    runtime: createBuffCalculationRuntime({
      ...formalInput, contextInput: finalContext, mainExternal: checked.external, sourceExtraGains: allocation.extraGains ?? [],
    }),
    panelNotice: allocation.truncated ? '预算内最佳，搜索未完成' : '',
    sourceLabel: settings.startFrom === 'append' ? '角色配置面板 + 追加词条' : settings.startFrom === 'reallocate' ? '重新分配' : '重建配装',
  }, options.signal)
  if (!result) return null
  const expected = new Map(checked.eventLines.map(line => [line.eventId, line]))
  const formalLines = result.analysis.lines.filter(line => line.hit.count > 0)
  const failed = formalLines.find(line => {
    const event = expected.get(line.hit.id)
    return !event || !sameDamage(event.total, line.total) || !sameDamage(event.perHit, result.perHits[line.hit.id]!)
  })
  if (failed || !sameDamage(allocation.totalDamage, result.analysis.total)
    || !sameDamage(checked.grandTotal, result.analysis.total)) {
    throw new Error(failed ? `事件「${failed.hit.skill.name}」求解和正式结算不一致` : '求解与正式结算总伤不一致')
  }
  const displayAllocation = originalEntryIds.size ? {
    ...allocation,
    rollsByEntryId: Object.fromEntries(Object.entries(allocation.rollsByEntryId).map(([id, rolls]) => [originalEntryIds.get(id) ?? id, rolls])),
  } : allocation
  return { ...result, allocation: displayAllocation, sets, startFrom: settings.startFrom,
    fixedMainExtraCost, totalBudget: settings.budget }
}

export function countFixedComparisonSolves(validatedRows: readonly FixedDamageComparisonRow[]) {
  return validatedRows.length
}

export async function runFixedComparisonOptimizationTrial(
  inputs: FixedDamageComparisonInputs, testSlot: number, rows: readonly FixedDamageComparisonRow[],
  settings: DamageComparisonOptimizationSettings, options: {
    signal: AbortSignal
    onProgress?: (row: FixedDamageComparisonRow, progress: AffixOptimizerProgress) => void
    onResult?: (row: FixedDamageComparisonRow, result: OptimizedDamageComparisonResult | Error) => void
  },
) {
  let started = 0
  let completed = 0
  for (const row of rows) {
    await yieldToMain()
    if (options.signal.aborted) break
    started++
    let result: OptimizedDamageComparisonResult | Error | null
    try {
      result = await optimizeDamageComparisonRow(inputs, testSlot, row, settings, {
        signal: options.signal,
        onProgress: progress => { if (!options.signal.aborted) options.onProgress?.(row, progress) },
      })
    } catch (error) {
      result = error instanceof Error ? error : new Error('词条分析失败')
    }
    if (!result || options.signal.aborted) break
    completed++
    options.onResult?.(row, result)
  }
  return { started, completed, stopped: options.signal.aborted }
}
