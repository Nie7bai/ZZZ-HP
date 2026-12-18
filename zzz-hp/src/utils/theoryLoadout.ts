import type { RateFlows } from './affixFlowObjective'
import { createEmptyAffixCounts } from '@/types/calculatorPanel'
import { attributeWarnings, compareAttributes, compareRank, withConstraintEvents, type AffixAttributeLimit } from './affixAttributeLimits'
import { DRIVE_DISC_SLOT_4_OPTIONS, DRIVE_DISC_SLOT_5_OPTIONS, DRIVE_DISC_SLOT_6_OPTIONS } from './affixDriveDiscConfig'
import { evaluateAffixCounts, isolateAffixCandidate, yieldToMain, type OptimalEvalContext } from './optimalAffixAlloc'
import { buildGameAffixBranch, GAME_POCKET_COMBOS, gameAffixGroupCaps } from './gameAffixRules'
import { buildAllocationRows, solveOptimalAffixAllocationAsync, type AffixOptimizerResult,
  type AffixOptimizerAsyncOptions, type AffixSearchParams } from './affixOptimizer'
import type { AffixLibraryEntry } from './affixLibrary'

type Pair = OptimalEvalContext['driveDiscSelection']
interface TheoryOptions extends Partial<AffixSearchParams> {
  ctx: OptimalEvalContext
  rateFlows?: RateFlows
  attributeLimits?: readonly AffixAttributeLimit[]
  entries: AffixLibraryEntry[]
  enabledIds: string[]
  extraCost: number
  maxTotalRolls: number
  fourIds?: string[]
  twoIds?: string[]
  fourId?: string
  twoId?: string
  custom?: AffixLibraryEntry[]
  groupCaps?: Record<string, number>
  freeRollGroups?: string[]
}

// 套装影响局外面板，也影响事件的增益目录。两处必须使用同一对套装。
export function theoryContext(ctx: OptimalEvalContext, pair: Pair): OptimalEvalContext {
  const panel = ctx.panelContext
  const teamSlots = panel.teamSlots.map((slot, i) => i === panel.mainSlotIndex ? { ...slot, discBuild: undefined, ...pair } : slot)
  return {
    ...ctx, mainBaseExternalPanel: null, driveDiscSelection: pair,
    driveDiscMainStats: { slot4MainStat: '', slot5MainStat: '', slot6MainStat: '' },
    panelContext: { ...panel, teamSlots },
  }
}

export function withTheoryMains(ctx: OptimalEvalContext, rolls: Record<string, number>): OptimalEvalContext {
  return isolateAffixCandidate({ ...ctx, driveDiscMainStats: {
    slot4MainStat: DRIVE_DISC_SLOT_4_OPTIONS.find(o => rolls['main:slot4:' + o.id])?.id ?? '',
    slot5MainStat: DRIVE_DISC_SLOT_5_OPTIONS.find(o => rolls['main:slot5:' + o.id])?.id ?? '',
    slot6MainStat: DRIVE_DISC_SLOT_6_OPTIONS.find(o => rolls['main:slot6:' + o.id])?.id ?? '',
  } })
}

export async function solveTheoryLoadout(input: TheoryOptions, options: AffixOptimizerAsyncOptions = {}) {
  const { attributeLimits = [], maxTotalRolls, enabledIds, extraCost, custom = [] } = input
  const ctx = withConstraintEvents(input.ctx, attributeLimits)
  const attributeBaseline = evaluateAffixCounts(ctx, createEmptyAffixCounts())
  const ids = ctx.driveDiscs.map(d => d.id).filter(id => id !== 'none')
  const choices = (allowed?: string[], lock?: string) =>
    ids.filter(id => (!allowed || allowed.includes(id)) && (!lock || id === lock))
  let fours = choices(input.fourIds, input.fourId)
  let twos = choices(input.twoIds, input.twoId)
  const initialFour = fours.find(id => id === ctx.driveDiscSelection.fourPieceDriveDiscId && twos.some(t => t !== id))
    ?? fours.find(id => twos.some(t => t !== id))
  const initialTwo = twos.find(id => id !== initialFour && id === ctx.driveDiscSelection.twoPieceDriveDiscId)
    ?? twos.find(id => id !== initialFour)
  if (!initialFour || !initialTwo) throw new Error('四件套和两件套需要两个不同的可用套装。')

  // 合并互斥主属性分支，每个位置必须且只能选一个，费用和扣减沿用游戏规则。
  const branches = GAME_POCKET_COMBOS.map(combo => buildGameAffixBranch({
    entries: input.entries.filter(e => e.group !== '2件套'), enabledIds, extraCost, combo,
  }))
  const mains = [...new Map(branches.flatMap(b => b.entries).map(e => [e.id, e])).values()]
  const taxes = [...new Map(branches.flatMap(b => b.entryCapTaxes).map(t => [t.whenEntryId, t])).values()]
  const entries = [...mains, ...custom]
  const requiredGroups = ['4号位', '5号位', '6号位']
  for (const group of requiredGroups) {
    if (!mains.some(entry => entry.group === group)) throw new Error('请在词条库中启用至少一个' + group + '主属性。')
  }
  const groupCaps = { ...input.groupCaps, ...gameAffixGroupCaps(maxTotalRolls) }
  const freeRollGroups = [...requiredGroups, ...(input.freeRollGroups ?? [])]
  const pairOf = (fourPieceDriveDiscId: string, twoPieceDriveDiscId: string) =>
    ({ fourPieceDriveDiscId, twoPieceDriveDiscId })
  const check = () => {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  }
  const optimize = async (pair: Pair, short = false) => {
    check()
    const contexts = new Map<string, OptimalEvalContext>()
    const result = await solveOptimalAffixAllocationAsync({
      rateFlows: input.rateFlows, attributeLimits, attributeBaseline, ctx: theoryContext(ctx, pair), entries, maxTotalRolls, groupCaps, freeRollGroups, requiredGroups,
      withMainStats: (base, rolls) => {
        const key = Object.keys(rolls).filter(id => id.startsWith('main:slot') && rolls[id]).sort().join('|')
        const cached = contexts.get(key)
        if (cached) return cached
        const candidate = withTheoryMains(base, rolls)
        contexts.set(key, candidate)
        return candidate
      },
      entryCapTaxes: taxes, fitRounds: short ? 1 : 3, polishPasses: short ? 0 : 12,
      initialCandidateThreshold: input.initialCandidateThreshold, initialCandidateFloor: input.initialCandidateFloor,
      routeRetentionRatio: input.routeRetentionRatio, minRetainedRoutes: input.minRetainedRoutes,
      maxRetainedRoutes: input.maxRetainedRoutes,
    }, options)
    return { pair, result }
  }
  let winner = await optimize(pairOf(initialFour, initialTwo))
  const score = (pair: Pair, result: AffixOptimizerResult) => {
    const actual = evaluateAffixCounts(
      withTheoryMains(theoryContext(ctx, pair), result.rollsByEntryId),
      result.counts, result.panelDeltas, result.valuePerCount, result.extraGains,
    )
    const flowScore = input.rateFlows?.(actual)
    return { external: actual.external, flowScore, totalDamage: flowScore?.rows[0]?.damage ?? actual.grandTotal, warnings: attributeWarnings(attributeBaseline, actual),
      comparison: attributeLimits.length ? compareAttributes(attributeLimits, attributeBaseline, actual) : undefined }
  }
  for (let pass = 0; pass < 2; pass++) {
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
          rated = { pair, ...score(pair, origin.result) }
          seen.set(key, rated)
          if (seen.size % 4 === 0) await yieldToMain()
        }
        list.push(rated)
      }
      return list.sort(compareRank)
    }
    const fourRanks = await rank(fours.map(id => pairOf(id, two)))
    const twoRanks = await rank(twos.map(id => pairOf(four, id)))
    const fourTop = fourRanks.slice(0, 3).map(r => r.pair.fourPieceDriveDiscId)
    const twoTop = twoRanks.slice(0, 3).map(r => r.pair.twoPieceDriveDiscId)
    if (fours.includes(two)) fourTop.push(two)
    if (twos.includes(four)) twoTop.push(four)
    await rank(fourTop.flatMap(f => twoTop.map(t => pairOf(f, t))))
    const challengers = [...seen.values()].filter(({pair}) =>
      pair.fourPieceDriveDiscId !== four || pair.twoPieceDriveDiscId !== two)
      .sort(compareRank)
    for (const { pair, ...rating } of challengers.slice(0, 2)) {
      if (compareRank(rating, winner.result) < 0) winner = { pair, result: { ...origin.result, ...rating } }
      const refit = await optimize(pair, true)
      if (compareRank(refit.result, winner.result) < 0) winner = refit
    }
    if (winner === origin) break
    const refined = await optimize(winner.pair)
    if (compareRank(refined.result, winner.result) < 0) winner = refined
    fours = [...new Set([...fourRanks.slice(0, 6).map(r => r.pair.fourPieceDriveDiscId), ...fourTop])]
    twos = [...new Set([...twoRanks.slice(0, 6).map(r => r.pair.twoPieceDriveDiscId), ...twoTop])]
  }
  check()
  const name = (id: string) => ctx.driveDiscs.find(d => d.id === id)!.name
  const { pair, result } = winner
  const rating = score(pair, result)
  return { pair, four: name(pair.fourPieceDriveDiscId), two: name(pair.twoPieceDriveDiscId),
    panels: { before: attributeBaseline.external, after: rating.external },
    baseline: rating.flowScore?.rows[0]?.baseline ?? attributeBaseline.grandTotal,
    flowScore: rating.flowScore, total: rating.totalDamage, comparison: rating.comparison, warnings: rating.warnings, rows: buildAllocationRows(entries, result.rollsByEntryId),
    used: result.usedRolls, rolls: result.rollsByEntryId }
}
