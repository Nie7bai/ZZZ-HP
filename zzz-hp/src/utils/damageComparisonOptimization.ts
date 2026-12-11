import { createEmptyAffixCounts, type AffixDriveDiscMainStats } from '@/types/calculatorPanel'
import type { ExtraBuffApplySlot } from '@/types/extraBuff'
import {
  solveOptimalAffixAllocationAsync, type AffixOptimizerAsyncOptions,
  type AffixOptimizerInput, type AffixOptimizerProgress, type AffixOptimizerResult,
} from '@/utils/affixOptimizer'
import { computeExternalPanelFromTeamSlot } from '@/utils/affixPanelCalc'
import type { AffixLibraryEntry } from '@/utils/affixLibrary'
import {
  buildGameAffixBranch, createGameAffixGroups, gamePaidMainId, isGamePaidMainId,
} from '@/utils/gameAffixRules'
import {
  calculatePreparedDamageComparisonAsync, prepareFixedDamageComparison,
  type FixedDamageComparisonInputs, type FixedDamageComparisonResult, type FixedDamageComparisonRow,
} from '@/utils/fixedDamageComparison'
import { buildOptimalEvalContext, evaluateAffixCounts, yieldToMain } from '@/utils/optimalAffixAlloc'
import { resolveSlotExternalPanel } from '@/utils/panelSourceResolution'
import { resolveBuffSelectionForSlot } from '@/utils/panelBuffCalc'
import { buildGenericPanelSkillContext } from '@/utils/resolvedHit'
import { createBuffCalculationRuntime } from '@/utils/skillFlowCalculation'

type SettingsBase = Pick<AffixOptimizerInput, 'searchPreset' | 'initialCandidateThreshold' | 'initialCandidateFloor'
  | 'routeRetentionRatio' | 'minRetainedRoutes' | 'maxRetainedRoutes' | 'maxWorkUnits'> & {
  startFrom: 'reallocate' | 'append'
  budget: number
  entries: AffixLibraryEntry[]
}
export type DamageComparisonOptimizationSettings = SettingsBase & (
  | { rules: 'ordinary'; groupCaps?: Record<string, number>; freeRollGroups?: string[] }
  | { rules: 'game'; enabledIds: string[]; extraCost: number }
)

export type OptimizedDamageComparisonResult = FixedDamageComparisonResult & {
  allocation: AffixOptimizerResult
  rules: DamageComparisonOptimizationSettings['rules']
  startFrom: DamageComparisonOptimizationSettings['startFrom']
  fixedMainExtraCost: number
  totalBudget: number
}

function isEquippedOption(entry: AffixLibraryEntry) {
  return entry.id.startsWith('set:') || /^main:slot[456]:/.test(entry.id)
    || entry.group === '2件套' || /^[456]\s*号位$/.test(entry.group)
}

/** 当前试接阶段盘套和主属性保持固定，不能把它们当成可追加的词条。 */
export function buildFixedComparisonSearchRules(
  settings: DamageComparisonOptimizationSettings, mains: AffixDriveDiscMainStats,
) {
  const { budget } = settings
  if (!Number.isInteger(budget) || budget < 1 || budget > 60) throw new Error('词条数必须为 1～60')
  if (settings.rules === 'ordinary') {
    return {
      entries: settings.entries.filter(entry => !isEquippedOption(entry)),
      availableRolls: budget, fixedMainExtraCost: 0,
      groupCaps: settings.groupCaps, freeRollGroups: settings.freeRollGroups,
    }
  }

  const equippedMains = [[4, mains.slot4MainStat], [5, mains.slot5MainStat], [6, mains.slot6MainStat]] as const
  const paidIds = new Set(equippedMains.flatMap(([slot, key]) => {
    const id = gamePaidMainId(slot, key)
    return isGamePaidMainId(id) ? [id] : []
  }))
  const enabled = new Set([...settings.enabledIds, ...paidIds])
  const branch = buildGameAffixBranch({
    entries: settings.entries, enabledIds: enabled, extraCost: settings.extraCost,
    combo: {
      slot5: paidIds.has(gamePaidMainId(5, mains.slot5MainStat)) ? 'paid' : 'free',
      slot6: paidIds.has(gamePaidMainId(6, mains.slot6MainStat)) ? 'paid' : 'free',
    },
  })
  const fixedEntries = branch.entries.filter(entry => paidIds.has(entry.id))
  if (fixedEntries.length !== paidIds.size) throw new Error('游戏规则缺少已装备的付费主属性定义')
  const fixedMainExtraCost = fixedEntries.reduce((sum, entry) => sum + (entry.rollCost - 1), 0)
  const availableRolls = budget - fixedMainExtraCost
  if (availableRolls < 0) throw new Error(`预算不足：已装备主属性需 ${fixedMainExtraCost} 条`)
  const groupCaps = Object.fromEntries(createGameAffixGroups(budget).map(group => [group.name, group.cap]))
  const freeRollGroups = createGameAffixGroups(budget).filter(group => group.excludedFromTotalRolls).map(group => group.name)
  const capTaxes = new Map<string, number>()
  for (const tax of branch.entryCapTaxes) {
    if (!paidIds.has(tax.whenEntryId)) continue
    capTaxes.set(tax.targetEntryId, (capTaxes.get(tax.targetEntryId) ?? 0) + tax.amount)
  }
  const entries = branch.entries.filter(entry => !isEquippedOption(entry)).flatMap(entry => {
    const tax = capTaxes.get(entry.id)
    if (!tax) return [entry]
    const cap = (entry.cap || budget) - tax
    // 词条库 cap=0 表示不限；被规则扣到零的条目须真正排除。
    return cap > 0 ? [{ ...entry, cap }] : []
  })
  return { entries, availableRolls, fixedMainExtraCost, groupCaps, freeRollGroups }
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
  const missingMainSlots = [
    ...(!mains?.slot4MainStat ? [4] : []),
    ...(!mains?.slot5MainStat ? [5] : []),
    ...(!mains?.slot6MainStat ? [6] : []),
  ]
  if (!mains || missingMainSlots.length) {
    throw new Error(`缺少驱动盘 ${missingMainSlots.join('、')} 号位的主属性，请在角色配置补齐后重试`)
  }
  const search = buildFixedComparisonSearchRules(settings, mains)
  const isMb = agent.profession === '命破'
  const isFengYu = agent.profession === '锋御'
  const testedPanel = settings.startFrom === 'reallocate'
    ? computeExternalPanelFromTeamSlot({
      slot, agents: originalContext.agents, wengines: originalContext.wengines, driveDiscs: originalContext.driveDiscs,
      overrideAffix: { affixCounts: createEmptyAffixCounts(), affixDriveDiscMainStats: mains },
    })
    : originalContext.activeSlotPanels?.[slot.agentId]
  if (!testedPanel) throw new Error('追加词条需要已生效的角色配置面板')
  const teammateIndex = originalContext.mainSlotIndex === testSlotIndex ? -1 : originalContext.mainSlotIndex
  const teammateId = originalContext.teamSlots[teammateIndex]?.agentId
  const teammatePanel = teammateId ? prepared.mainExternal : null
  const fixedTeamGains = teammateId ? prepared.sourceExtraGains.map(gain => gain.id.startsWith('affix-gain:')
    ? { ...gain, applySlot: teammateIndex as ExtraBuffApplySlot, effects: gain.effects.map(effect => ({ ...effect, applyTarget: 'self' as const })) }
    : gain) : []
  const context = {
    ...originalContext, isMb, isFengYu, mainSlotIndex: testSlotIndex, driveDiscMainStats: mains,
    baseDamageSource: isMb ? 'pierce' as const : isFengYu ? 'def' as const : inputs.configuredBaseDamageSource ?? 'atk' as const,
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
  const occupiedEntryIds = new Set(search.entries.map(entry => entry.id))
  const originalEntryIds = new Map<string, string>()
  const solverEntries = search.entries.map(entry => {
    if (!entry.target.startsWith('gain:') || !occupiedGainIds.has(`affix-gain:${entry.id}`)) return entry
    let alias = `comparison:${testSlotIndex}:${entry.id}`
    while (occupiedEntryIds.has(alias) || occupiedGainIds.has(`affix-gain:${alias}`)) alias += ':new'
    occupiedEntryIds.add(alias)
    occupiedGainIds.add(`affix-gain:${alias}`)
    originalEntryIds.set(alias, entry.id)
    return { ...entry, id: alias }
  })
  const { searchPreset, initialCandidateThreshold, initialCandidateFloor, routeRetentionRatio,
    minRetainedRoutes, maxRetainedRoutes, maxWorkUnits } = settings
  let allocation: AffixOptimizerResult
  try {
    allocation = await solveOptimalAffixAllocationAsync({
      ctx, maxTotalRolls: search.availableRolls, entries: solverEntries,
      groupCaps: search.groupCaps, freeRollGroups: search.freeRollGroups,
      searchPreset, initialCandidateThreshold, initialCandidateFloor, routeRetentionRatio,
      minRetainedRoutes, maxRetainedRoutes, maxWorkUnits,
    }, options)
  } catch (error) {
    if (options.signal.aborted) return null
    throw error
  }
  if (options.signal.aborted) return null
  const checked = evaluateAffixCounts(ctx, allocation.counts, allocation.panelDeltas, allocation.valuePerCount, allocation.extraGains)
  const result = await calculatePreparedDamageComparisonAsync({
    ...prepared, context,
    runtime: createBuffCalculationRuntime({
      ...formalInput, mainExternal: checked.external, sourceExtraGains: allocation.extraGains ?? [],
    }),
    panelNotice: allocation.truncated ? '预算内最佳，搜索未完成' : '',
    sourceLabel: settings.startFrom === 'append' ? '角色配置面板 + 词条分配' : '重建配装面板 + 词条分配',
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
  return { ...result, allocation: displayAllocation, rules: settings.rules, startFrom: settings.startFrom,
    fixedMainExtraCost: search.fixedMainExtraCost, totalBudget: settings.budget }
}

export function countFixedComparisonSolves(validatedRows: readonly FixedDamageComparisonRow[]) {
  // Each validated row uses one existing solver; fixed game mains do not create extra paid/free branches.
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
