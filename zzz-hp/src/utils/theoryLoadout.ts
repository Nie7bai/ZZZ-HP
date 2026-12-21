import type { AgentPanelSources } from '@/types/damageCalcHistory'
import { resolveActivePanelSourceKind } from './agentPanelSources'
import { computeExternalPanelFromAffixes, firstPanelDifference, matchesLegacyAffixPanel } from './affixPanelCalc'
import { formatCalcDecimal } from './calcNumberFormat'
import { AGENT_ELEMENTS, type AgentElement } from '@/constants/agentElements'
import { resolveEventElement } from './resolvedHit'
import { allPairIds, hypotheticalDiscBuild, withoutDiscSubs } from './driveDiscBuild'
import type { AffixDriveDiscMainStats } from '@/types/calculatorPanel'
import { flowObjectiveValue, type RateFlows } from './affixFlowObjective'
import { recoverAffixBudget } from './affixRecovery'
import { createEmptyAffixCounts } from '@/types/calculatorPanel'
import { attributeWarnings, compareAttributes, compareRank, rebalanceForLimits, withConstraintEvents, type AffixAttributeLimit } from './affixAttributeLimits'
import { DRIVE_DISC_SLOT_4_OPTIONS, DRIVE_DISC_SLOT_5_OPTIONS, DRIVE_DISC_SLOT_6_OPTIONS, getInvalidAffixDriveDiscMainSlots } from './affixDriveDiscConfig'
import { evaluateAffixCounts, isolateAffixCandidate, yieldToMain, type OptimalEvalContext } from './optimalAffixAlloc'
import { MAIN_GROUPS, SET_GROUPS, entryCap } from './analysisLibrary'
import { createDefaultAffixLibrary } from './affixLibrary'
import { defenseMainVariants, defenseSetPairs, isFixedPenetration, penetrationVariants, remainingDefenses } from './affixDefenseSearch'
import { rollsToEvalInput } from './affixBenefitAnalysis'
import { expandFifthCandidates, FIFTH_BONUS_ID, fifthBonusId, createGameAffixLibraryEntries, gameAffixGroupCaps, GAME_PAID_SUBSTAT_TAX, clampGameExtraCost } from './gameAffixRules'
import { buildAllocationRows, canonicalRollsKey, createAffixRollLimits, DEFAULT_WORK_BUDGET, normalizeRolls,
  solveOptimalAffixAllocationAsync, workPricePerEval,
  type AffixOptimizerAsyncOptions, resolveAffixSearchParams, type AffixSearchOptions } from './affixOptimizer'
import type { AffixLibraryEntry } from './affixLibrary'
import type { AffixRollLimit } from './affixRollLimits'

export const theoryModeNames = { append: '追加词条', reallocate: '重新分配', rebuild: '重建配装' }
export type TheoryMode = keyof typeof theoryModeNames

type Pair = OptimalEvalContext['driveDiscSelection']
type Rolls = Record<string, number>
export interface TheoryOptions extends AffixSearchOptions {
  ctx: OptimalEvalContext
  rateFlows?: RateFlows
  attributeLimits?: readonly AffixAttributeLimit[]
  rollLimits?: readonly AffixRollLimit[]
  entries: AffixLibraryEntry[]
  maxWorkUnits?: number
  extraCost: number
  maxTotalRolls: number
  fourIds?: string[]
  twoIds?: string[]
  fourId?: string
  twoId?: string
  custom?: AffixLibraryEntry[]
}

// 套装影响局外面板，也影响事件的增益目录。两处必须使用同一对套装。
export function theoryContext(ctx: OptimalEvalContext, pair: Pair): OptimalEvalContext {
  const panel = ctx.panelContext
  const teamSlots = panel.teamSlots.map((slot, i) => i === panel.mainSlotIndex
    ? { ...slot, usesImportedPanel: false, discBuild: undefined, ...pair } : slot)
  return {
    ...ctx, mainBaseExternalPanel: null, driveDiscSelection: pair,
    driveDiscMainStats: { slot4MainStat: '', slot5MainStat: '', slot6MainStat: '' },
    panelContext: { ...panel, teamSlots },
  }
}

export function withTheoryMains(ctx: OptimalEvalContext, rolls: Record<string, number>): OptimalEvalContext {
  const element = AGENT_ELEMENTS.find(e => rolls[fifthBonusId(e)])
  const slot5MainStat = element ? 'dmgBonus' : DRIVE_DISC_SLOT_5_OPTIONS.find(o => rolls['main:slot5:' + o.id])?.id ?? ''
  const discBuild = hypotheticalDiscBuild(undefined, element ?? slot5MainStat, ctx.mainAgentElement)
  const panel = ctx.panelContext
  const teamSlots = panel.teamSlots.map((slot, index) =>
    index === panel.mainSlotIndex ? { ...slot, usesImportedPanel: false, discBuild } : slot)
  return isolateAffixCandidate({
    ...ctx, panelContext: { ...panel, teamSlots },
    driveDiscSelection: { ...ctx.driveDiscSelection, discBuild },
    driveDiscMainStats: {
      slot4MainStat: DRIVE_DISC_SLOT_4_OPTIONS.find(o => rolls['main:slot4:' + o.id])?.id ?? '',
      slot5MainStat,
      slot6MainStat: DRIVE_DISC_SLOT_6_OPTIONS.find(o => rolls['main:slot6:' + o.id])?.id ?? '',
    },
  })
}

// 每一对套装独立创建。只更换副词条时沿用同一个主属性上下文和事件缓存。
function mainStatsForPair() {
  const contexts = new Map<string, OptimalEvalContext>()
  return (base: OptimalEvalContext, rolls: Rolls) => {
    const key = Object.keys(rolls).filter(id => id.startsWith('main:slot') && rolls[id]).sort().join('|')
    const cached = contexts.get(key)
    if (cached) return cached
    const candidate = withTheoryMains(base, rolls)
    contexts.set(key, candidate)
    return candidate
  }
}

export function loadoutProblem(
  ctx: OptimalEvalContext, source?: AgentPanelSources,
  label: (key: keyof NonNullable<OptimalEvalContext['mainBaseExternalPanel']>) => string = String,
  initial = false,
) {
  const invalid = getInvalidAffixDriveDiscMainSlots(initial ? ctx.driveDiscMainStats : source?.affixDriveDiscMainStats)
  if (invalid.length) return '驱动盘 ' + invalid.join('、') + ' 号位主属性无效，请重新选择或留空。'
  if (!initial && resolveActivePanelSourceKind(source) !== 'affixDerived') {
    return '缺少当前生效的词条导入面板，请在角色配置中启用词条导入。'
  }
  const { teamSlots, mainSlotIndex, wengines, driveDiscs } = ctx.panelContext
  const slot = teamSlots[mainSlotIndex]!
  if (!ctx.agentBase || (slot.wengineId !== 'none' && !wengines.some(w => w.id === slot.wengineId))
    || allPairIds(slot.fourPieceDriveDiscId, slot.twoPieceDriveDiscId, slot.discBuild)
      .some(id => id !== 'none' && !driveDiscs.some(d => d.id === id))) return '角色、音擎或驱动盘套装数据缺失，请确认配装。'
  if (initial) return ''
  const counts = source?.affixCounts
  if (!counts || (Object.keys(createEmptyAffixCounts()) as (keyof typeof counts)[])
    .some(key => !Number.isFinite(counts[key]) || counts[key] < 0)) return '原配装的副词条不完整，请重新确认词条导入。'
  const base = ctx.mainBaseExternalPanel
  if (!base) return '缺少已保存面板，请重新确认词条导入。'
  const input = { ...ctx, affixCounts: counts }
  const original = computeExternalPanelFromAffixes(input)
  const diff = firstPanelDifference(original, base)
  // 独立对比也可能直接读入尚未在计算器页面打开过的旧方案。
  if (diff && matchesLegacyAffixPanel(input, base)) return ''
  const show = (value: number | null) => value == null ? '未知' : formatCalcDecimal(value)
  return diff ? '当前配装与已保存面板不一致，' + label(diff) + '按配装为 ' + show(original[diff]) + '，已保存为 ' + show(base[diff]) + '。请核对装备并重新确认词条导入。' : ''
}

export function checkTheoryBudget(budget: number) {
  if (!Number.isInteger(budget) || budget < 1 || budget > 60) throw new Error('词条数必须为 1～60')
}

export function fixedSubstatRules(entries: AffixLibraryEntry[], budget: number, mains?: AffixDriveDiscMainStats, extraCost = 1) {
  checkTheoryBudget(budget)
  const subs = entries.filter(e => e.group === '副词条')
  const equipped = mains ? new Set(['main:slot4:' + mains.slot4MainStat, 'main:slot5:' + mains.slot5MainStat, 'main:slot6:' + mains.slot6MainStat]) : null
  const targets = equipped ? createGameAffixLibraryEntries().filter(e => equipped.has(e.id)).map(e => e.target) : []
  const pool = substatTargets(subs)
  const fixedMainExtraCost = targets.filter(target => pool.has(target)).length * clampGameExtraCost(extraCost)
  const availableRolls = budget - fixedMainExtraCost
  if (availableRolls < 0) throw new Error('预算不足，主属性冲突占用 ' + fixedMainExtraCost + ' 档')
  const candidates = subs.flatMap(e => {
    const tax = targets.filter(target => target === e.target).length * GAME_PAID_SUBSTAT_TAX
    if (!tax) return [e]
    const cap = (e.cap || budget) - tax
    return cap > 0 ? [{ ...e, cap }] : []
  })
  return { entries: candidates, availableRolls, fixedMainExtraCost }
}

function substatTargets(subs: AffixLibraryEntry[]) {
  return new Set([...createDefaultAffixLibrary(), ...subs].map(e => e.target))
}

export function checkedSubstatRules(...args: Parameters<typeof fixedSubstatRules>) {
  const rules = fixedSubstatRules(...args)
  if (rules.availableRolls > 0 && !rules.entries.length) throw new Error('没有可用的副词条')
  return rules
}

export async function solveReallocation(input: TheoryOptions, options: AffixOptimizerAsyncOptions = {}) {
  const original = withConstraintEvents(input.ctx, input.attributeLimits ?? [])
  const baseline = evaluateAffixCounts(original, createEmptyAffixCounts())
  const { entries, availableRolls, fixedMainExtraCost } = checkedSubstatRules(input.entries, input.maxTotalRolls, original.driveDiscMainStats, input.extraCost)
  const panel = original.panelContext
  const discBuild = withoutDiscSubs(original.driveDiscSelection.discBuild)
  const ctx = isolateAffixCandidate({ ...original, mainBaseExternalPanel: null,
    driveDiscSelection: { ...original.driveDiscSelection, discBuild },
    panelContext: { ...panel, teamSlots: panel.teamSlots.map((s,i) => i === panel.mainSlotIndex ? { ...s, usesImportedPanel: false, discBuild } : s) },
  })
  const allocation = await solveOptimalAffixAllocationAsync({ ...input, ctx, entries,
    maxTotalRolls: availableRolls, attributeBaseline: baseline }, options)
  const name = (id: string) => ctx.driveDiscs.find(d => d.id === id)?.name ?? id
  return { allocation, ctx, fixedMainExtraCost, searchStats: undefined,
    four: name(ctx.driveDiscSelection.fourPieceDriveDiscId), two: name(ctx.driveDiscSelection.twoPieceDriveDiscId),
    panels: { before: baseline.external, after: allocation.panels!.after },
    baseline: allocation.flowScore?.rows[0]?.baseline ?? baseline.grandTotal,
    flowScore: allocation.flowScore, total: allocation.totalDamage, comparison: allocation.comparison, warnings: allocation.warnings,
    rows: buildAllocationRows(entries, allocation.rollsByEntryId), used: allocation.usedRolls + fixedMainExtraCost,
    rolls: allocation.rollsByEntryId, truncated: allocation.truncated }
}

// 多流程已合并到 hits。换套可改变跨角色转模，保留队友事件，不能只看主角色的招式表。
// 未解析的事件可能按持有者元素结算，事件上限也可能需要一块不生效的盘。
function activeFifthElements(ctx: OptimalEvalContext) {
  if (!ctx.hits?.length || ctx.constraintEventIds?.length) return
  const elements = new Set<AgentElement>()
  for (const hit of ctx.hits) {
    const element = resolveEventElement(hit, ctx.panelContext.agents)
    if (!element) return
    elements.add(element)
  }
  return elements
}

// 初筛和穿透补算都只比较同一配装下实测的增量，保留并列项。
function belowFifthThreshold(gain: number, peak: number, threshold: number) {
  return peak > 0 && gain < peak * threshold
}

// 同成本的元素盘互相比，不与攻击、穿透等主属性共用门槛。无正收益或采样不全时不淘汰。
function screenFifthBonuses(ids: string[], gains: ReadonlyMap<string, number>, threshold: number) {
  if (ids.some(id => !Number.isFinite(gains.get(id)))) return
  const peak = Math.max(...ids.map(id => gains.get(id)!))
  const strongest = ids.find(id => gains.get(id) === peak)
  if (!strongest) return
  const deferred = new Set(ids.filter(id => belowFifthThreshold(gains.get(id)!, peak, threshold)))
  if (deferred.size) return { strongest, deferred }
}

export async function solveTheoryLoadout(input: TheoryOptions, options: AffixOptimizerAsyncOptions = {}) {
  const { attributeLimits = [], maxTotalRolls, extraCost, custom = [] } = input
  const ctx = withConstraintEvents(input.ctx, attributeLimits)
  const attributeBaseline = evaluateAffixCounts(ctx, createEmptyAffixCounts())
  const ids = ctx.driveDiscs.map(d => d.id).filter(id => id !== 'none')
  const setEntries = custom.filter(e => e.group === SET_GROUPS.four || e.group === SET_GROUPS.two)
    .map(e => ({ ...e, cap: 1, rollCost: 1 }))
  const setNames = new Map(setEntries.map(e => [e.id, e.label]))
  const choices = (group: string, allowed?: string[], lock?: string) =>
    [...ids, ...setEntries.filter(e => e.group === group).map(e => e.id)]
      .filter(id => (!allowed || allowed.includes(id)) && (!lock || id === lock))
  const allowedFours = choices(SET_GROUPS.four, input.fourIds, input.fourId)
  const allowedTwos = choices(SET_GROUPS.two, input.twoIds, input.twoId)
  let fours = allowedFours
  let twos = allowedTwos
  const initialFour = fours.find(id => id === ctx.driveDiscSelection.fourPieceDriveDiscId && twos.some(t => t !== id))
    ?? fours.find(id => twos.some(t => t !== id))
  const initialTwo = twos.find(id => id !== initialFour && id === ctx.driveDiscSelection.twoPieceDriveDiscId)
    ?? twos.find(id => id !== initialFour)
  if (!initialFour || !initialTwo) throw new Error('四件套和两件套需要两个不同的可用套装。')

  // 保持原搜索的候选次序，同分或工作量耗尽时也沿用原先的优先顺序。
  const active = input.entries.some(e => e.id === FIFTH_BONUS_ID) ? activeFifthElements(ctx) : undefined
  const standard = expandFifthCandidates(input.entries.filter(e => e.group !== '2件套'), ctx.mainAgentElement, active)
  const fifthIds = standard.filter(e => e.id.startsWith(FIFTH_BONUS_ID + ':')).map(e => e.id)
  const standardTargets = substatTargets([])
  const order = (e: AffixLibraryEntry) => standardTargets.has(e.target) ? 0
    : e.group === '6号位' ? 1 : e.group === '5号位' ? 2 : 0
  const available = [...standard.sort((a, b) => order(a) - order(b)),
    ...custom.filter(e => MAIN_GROUPS.includes(e.group) || e.group === '副词条')
      .map(e => ({ ...e, cap: entryCap(e.group), rollCost: 1 }))]
  const subs = available.filter(e => e.group === '副词条')
  const subTargets = new Set([...standardTargets, ...subs.map(e => e.target)])
  const requiredGroups = MAIN_GROUPS
  for (const group of requiredGroups) {
    if (!available.some(entry => entry.group === group)) throw new Error('请在词条库中启用至少一个' + group + '主属性。')
  }
  const entries = available.map(e => requiredGroups.includes(e.group)
    ? { ...e, cap: 1, rollCost: 1 + (subTargets.has(e.target) ? clampGameExtraCost(extraCost) : 0) }
    : e)
  const taxes = entries.filter(e => requiredGroups.includes(e.group)).flatMap(main =>
    subs.filter(sub => sub.target === main.target).map(sub => ({
      whenEntryId: main.id, targetEntryId: sub.id, amount: GAME_PAID_SUBSTAT_TAX,
    })))
  const groupCaps = gameAffixGroupCaps(maxTotalRolls)
  const freeRollGroups = [...requiredGroups, SET_GROUPS.two, SET_GROUPS.four]
  const rules = { maxTotalRolls, groupCaps, freeRollGroups, requiredGroups, entryCapTaxes: taxes, rollLimits: input.rollLimits }
  const { cost, allowed, fixedRolls, meetsRollLimits } = createAffixRollLimits({ ctx, entries, ...rules })
  const pairOf = (fourPieceDriveDiscId: string, twoPieceDriveDiscId: string) =>
    ({ fourPieceDriveDiscId, twoPieceDriveDiscId })
  // 假设套装只贡献自身条目，不能再套用被换下的真实套装。
  const selected = (pair: Pair) => setEntries.filter(e =>
    e.id === pair.fourPieceDriveDiscId || e.id === pair.twoPieceDriveDiscId)
  const contextFor = (pair: Pair) => theoryContext(ctx, pairOf(
    setNames.has(pair.fourPieceDriveDiscId) ? 'none' : pair.fourPieceDriveDiscId,
    setNames.has(pair.twoPieceDriveDiscId) ? 'none' : pair.twoPieceDriveDiscId,
  ))
  const fixed = (pair: Pair) => Object.fromEntries(selected(pair).map(e => [e.id, 1]))
  const check = () => {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  }
  const params = resolveAffixSearchParams(input)
  const searchStats = { setRounds: 0, crossPairs: 0, refits: 0, maxFitRounds: 0, polishPasses: 0, defenseChecks: 0,
    fifthCandidates: fifthIds.length, fifthDeferrals: 0, recoveryChecks: 0 }
  const screenFifths = active && !attributeLimits.length && fifthIds.length > 1 && params.initialCandidateThreshold > 0
  const screens = new Map<string, ReturnType<typeof screenFifthBonuses>>()
  let attributeSamples: ReadonlyMap<string, readonly number[]> | undefined
  let truncated = false
  const optimize = async (pair: Pair, short = false) => {
    check()
    const result = await solveOptimalAffixAllocationAsync({
      rateFlows: input.rateFlows, attributeLimits, attributeBaseline, ctx: contextFor(pair),
      entries: [...entries, ...selected(pair)], fixedRollsByEntryId: fixed(pair),
      ...rules, maxWorkUnits: input.maxWorkUnits,
      withMainStats: mainStatsForPair(),
      onAttributeSamples: samples => { attributeSamples ??= samples },
      // 复用本轮的单档实测，包含各流程权重和预留副词条。换套后重新比较。
      deferMainStats: screenFifths ? gains => {
        const screen = screenFifthBonuses(fifthIds, gains, params.initialCandidateThreshold)
        screens.set(JSON.stringify(pair), screen)
        searchStats.fifthDeferrals += screen?.deferred.size ?? 0
        return screen?.deferred
      } : undefined,
      ...params,
      ...(short ? { fitRounds: 1, polishPasses: 0 } : {}),
    }, options)
    truncated ||= result.truncated
    if (short) searchStats.refits++
    searchStats.maxFitRounds = Math.max(searchStats.maxFitRounds, result.fitRounds)
    searchStats.polishPasses += result.polishPasses
    return { pair, result, optimized: true }
  }
  let winner = await optimize(pairOf(initialFour, initialTwo))
  const deltaEntries = entries.filter(e => !e.id.startsWith('main:slot'))
  const valuesFor = (pair: Pair, source: Rolls) => {
    const rolls = normalizeRolls(source)
    for (const entry of setEntries) delete rolls[entry.id]
    Object.assign(rolls, fixed(pair))
    const values = rollsToEvalInput([...deltaEntries, ...selected(pair)], rolls, createEmptyAffixCounts())
    return { rolls, values }
  }
  const score = (pair: Pair, source: Rolls, resolveMains = withTheoryMains) => {
    const { rolls, values } = valuesFor(pair, source)
    const actual = evaluateAffixCounts(
      resolveMains(contextFor(pair), rolls),
      values.counts, values.panelDeltas, values.valuePerCount, values.extraGains,
    )
    const flowScore = input.rateFlows?.(actual)
    return { rollsByEntryId: rolls, external: actual.external, flowScore, totalDamage: flowScore?.rows[0]?.damage ?? actual.grandTotal, warnings: attributeWarnings(attributeBaseline, actual),
      defenses: remainingDefenses(actual.eventLines),
      comparison: attributeLimits.length ? compareAttributes(attributeLimits, attributeBaseline, actual) : undefined }
  }
  type Rated = Parameters<typeof compareRank>[0] & { rollsByEntryId: Rolls }
  const compareLoadouts = (a: Rated, b: Rated) =>
    compareRank(a, b) || cost(a.rollsByEntryId) - cost(b.rollsByEntryId)
  let rankedFours: string[] = []
  let rankedTwos: string[] = []
  for (let pass = 0; pass < params.setRounds; pass++) {
    searchStats.setRounds++
    const origin = winner
    const four = origin.pair.fourPieceDriveDiscId
    const two = origin.pair.twoPieceDriveDiscId
    const seen = new Map<string, { pair: Pair } & ReturnType<typeof score>>()
    async function rank(pairs: Pair[]) {
      const list = []
      for (const pair of pairs) {
        check()
        if (pair.fourPieceDriveDiscId === pair.twoPieceDriveDiscId) continue
        const key = JSON.stringify(pair)
        let rated = seen.get(key)
        if (!rated) {
          const resolveMains = attributeSamples ? mainStatsForPair() : withTheoryMains
          rated = { pair, ...score(pair, origin.result.rollsByEntryId, resolveMains) }
          if (attributeSamples && rated.comparison && !rated.comparison.passed) {
            const rolls = rebalanceForLimits(rated.rollsByEntryId, rated.comparison, attributeSamples,
              subs, fixedRolls, allowed, maxTotalRolls)
            if (rolls) {
              const adjusted = score(pair, rolls, resolveMains)
              if (compareLoadouts(adjusted, rated) < 0) rated = { pair, ...adjusted }
            }
          }
          seen.set(key, rated)
          if (seen.size % 4 === 0) await yieldToMain()
        }
        list.push(rated)
      }
      return list.sort(compareRank)
    }
    const fourRanks = await rank(fours.map(id => pairOf(id, two)))
    const twoRanks = await rank(twos.map(id => pairOf(four, id)))
    rankedFours = fourRanks.map(r => r.pair.fourPieceDriveDiscId)
    rankedTwos = twoRanks.map(r => r.pair.twoPieceDriveDiscId)
    const fourTop = rankedFours.slice(0, params.setTop)
    const twoTop = rankedTwos.slice(0, params.setTop)
    if (fours.includes(two)) fourTop.push(two)
    if (twos.includes(four)) twoTop.push(four)
    const cross = [...new Set(fourTop)].flatMap(f => [...new Set(twoTop)].filter(t => f !== t).map(t => pairOf(f, t)))
    searchStats.crossPairs += cross.length
    await rank(cross)
    const challengers = [...seen.values()].filter(({pair}) =>
      pair.fourPieceDriveDiscId !== four || pair.twoPieceDriveDiscId !== two)
      .sort(compareRank)
    for (const { pair, ...rating } of challengers.slice(0, params.setRefits)) {
      if (compareLoadouts(rating, winner.result) < 0) winner = { pair, result: { ...origin.result, ...rating }, optimized: false }
      const refit = await optimize(pair, true)
      if (compareLoadouts(refit.result, winner.result) < 0) winner = refit
    }
    if (winner === origin) break
    const refined = await optimize(winner.pair)
    if (compareLoadouts(refined.result, winner.result) < 0) winner = refined
    fours = [...new Set([...rankedFours.slice(0, 6), ...fourTop])]
    twos = [...new Set([...rankedTwos.slice(0, 6), ...twoTop])]
  }
  check()
  const pairs = defenseSetPairs(winner.pair, ctx.driveDiscs, setEntries,
    allowedFours, allowedTwos, rankedFours.slice(0, params.setTop), rankedTwos)
  const mainEntries = entries.filter(e => requiredGroups.includes(e.group))
  const flatPen = subs.filter(isFixedPenetration)
  const source = winner.result.rollsByEntryId
  let best = { pair: winner.pair, ...score(winner.pair, source) }
  const initialBest = best
  let bestChecks = new Map<string, ReturnType<typeof score>>()
  // 补算使用独立上限，避免自定义条目较多时无限展开，也不挤占原搜索的预算。
  const checkLimit = Math.floor((input.maxWorkUnits ?? DEFAULT_WORK_BUDGET) / workPricePerEval(ctx))
  const variants = [...defenseMainVariants(source, mainEntries, subs, allowed, fixedRolls)]
  comparePairs: for (const pair of pairs) {
    const resolveMains = mainStatsForPair()
    const checked = new Map<string, ReturnType<typeof score>>()
    // 只沿用同一套装对的实测记录，新套装完整补算。
    const screen = flatPen.length && screens.size ? screens.get(JSON.stringify(pair)) : undefined
    let bestElemental: { id: string; row: Rolls; rating: ReturnType<typeof score> } | undefined
    if (pair === winner.pair) checked.set(canonicalRollsKey(source), best)
    async function probe(rolls: Rolls, sample = false) {
      check()
      const key = canonicalRollsKey(rolls)
      let rated = checked.get(key)
      if (!rated) {
        rated = score(pair, rolls, resolveMains)
        checked.set(key, rated)
        if (++searchStats.defenseChecks % 4 === 0) await yieldToMain()
      }
      if (!sample && meetsRollLimits(rolls)) {
        if (compareLoadouts(rated, best) < 0) {
          best = { pair, ...rated }
          bestChecks = checked
        }
        if (screen && (!bestElemental || compareRank(rated, bestElemental.rating) < 0)) {
          const id = fifthIds.find(id => rolls[id])
          if (id) bestElemental = { id, row: rolls, rating: rated }
        }
      }
      return rated
    }
    for (const row of variants) {
      if (searchStats.defenseChecks >= checkLimit) { truncated = true; break comparePairs }
      const rated = await probe(row)
      if (screen && row !== source && compareRank(rated, best) > 0) {
        const weak = fifthIds.find(id => row[id] && screen.deferred.has(id))
        if (weak) {
          const empty = { ...row, [weak]: 0 }
          if (searchStats.defenseChecks >= checkLimit) { truncated = true; break comparePairs }
          const neutral = await probe(empty, true)
          if (searchStats.defenseChecks >= checkLimit) { truncated = true; break comparePairs }
          const rival = await probe({ ...empty, [screen.strongest]: 1 })
          const base = flowObjectiveValue(neutral.flowScore, neutral.totalDamage)
          const gain = flowObjectiveValue(rated.flowScore, rated.totalDamage) - base
          const other = flowObjectiveValue(rival.flowScore, rival.totalDamage) - base
          if (belowFifthThreshold(gain, other, params.initialCandidateThreshold)) continue
        }
      }
      for (const pen of flatPen) {
        if (searchStats.defenseChecks >= checkLimit) { truncated = true; break comparePairs }
        const neutral = await probe({ ...row, [pen.id]: fixedRolls[pen.id] ?? 0 }, true)
        const search = penetrationVariants(row, pen, subs, fixedRolls, allowed, neutral.defenses, rated.comparison)
        let step = search.next()
        while (!step.done) {
          if (searchStats.defenseChecks >= checkLimit) { truncated = true; break comparePairs }
          step = search.next((await probe(step.value)).comparison)
        }
      }
    }
    // 穿透重新分配后，按本套装最好的元素配装实测换盘。原分配下已试过的组合无需再算。
    if (screen && bestElemental && (pair !== winner.pair || bestElemental.row !== source)) {
      const { row, id } = bestElemental
      for (const alternative of screen.deferred) {
        if (alternative === id) continue
        const next = { ...row, [id]: 0, [alternative]: 1 }
        if (searchStats.defenseChecks >= checkLimit && !checked.has(canonicalRollsKey(next))) {
          truncated = true
          break comparePairs
        }
        await probe(next)
      }
    }
  }
  check()
  const name = (id: string) => setNames.get(id) ?? ctx.driveDiscs.find(d => d.id === id)!.name
  // 只重查换套沿用原分配或穿透补算改选的胜者。普通分配已在求解器内核实。
  const resolveFinal = mainStatsForPair()
  const objective = (r: Rated) => ({ total: flowObjectiveValue(r.flowScore, r.totalDamage), comparison: r.comparison })
  let exchangesLeft = attributeLimits.length ? params.polishPasses : 0
  while (!truncated && (!winner.optimized || best !== initialBest)) {
    const start = best
    const search = recoverAffixBudget({ ...objective(start), rolls: start.rollsByEntryId },
      subs, fixedRolls, allowed, subs, exchangesLeft > 0)
    if (exchangesLeft > 0) exchangesLeft--
    let step = search.next()
    while (!step.done) {
      check()
      const key = canonicalRollsKey(step.value)
      let rated = bestChecks.get(key)
      if (!rated) {
        if (searchStats.defenseChecks + searchStats.recoveryChecks >= checkLimit) { truncated = true; break }
        rated = score(start.pair, step.value, resolveFinal)
        bestChecks.set(key, rated)
        if (++searchStats.recoveryChecks % 4 === 0) await yieldToMain()
      }
      if (compareLoadouts(rated, best) < 0) best = { pair: start.pair, ...rated }
      step = search.next(objective(rated))
    }
    if (best === start) break
  }
  check()
  const { pair, ...rating } = best
  return { truncated, ctx: withTheoryMains(contextFor(pair), rating.rollsByEntryId),
    values: valuesFor(pair, rating.rollsByEntryId).values, searchStats, pair, four: name(pair.fourPieceDriveDiscId), two: name(pair.twoPieceDriveDiscId),
    panels: { before: attributeBaseline.external, after: rating.external },
    baseline: rating.flowScore?.rows[0]?.baseline ?? attributeBaseline.grandTotal,
    flowScore: rating.flowScore, total: rating.totalDamage, comparison: rating.comparison, warnings: rating.warnings, rows: buildAllocationRows(entries, rating.rollsByEntryId),
    used: cost(rating.rollsByEntryId), rolls: rating.rollsByEntryId }
}
