import { expandFifthCandidates, FIFTH_BONUS_ID } from './gameAffixRules'
import { flowObjectiveValue, type FlowScore, type RateFlows } from './affixFlowObjective'
import { isFixedPenetration, isProportionalDefense, penetrationVariants, remainingDefenses } from './affixDefenseSearch'
import { exhaustiveEvaluationLimit, smallRollSpace } from './affixExhaustiveSearch'
import { resolveRollBounds, type AffixRollLimit } from './affixRollLimits'
import { compareAffixScore, recoverAffixBudget } from './affixRecovery'
import { searchSubstatRoutes } from './affixBeamSearch'
import { compareAttributes, deficit, withConstraintEvents, attributeWarnings,
  type AffixAttributeLimit, type AttributeComparison } from './affixAttributeLimits'
import { evaluateAffixCounts, type AffixCountsEvalResult } from './optimalAffixAlloc'
import type { AffixCounts } from '@/types/calculatorPanel'
import { rollsToEvalInput } from '@/utils/affixBenefitAnalysis'
import {
  affixValuePerCountFromEntries,
  AFFIX_CRIT_FIELDS,
  criticalAffixField,
  isDefenseZoneAffixTarget,
  type AffixDeltaMap,
  type AffixLibraryEntry,
} from '@/utils/affixLibrary'
import type { ExtraBuffGain } from '@/utils/extraBuffCalc'
import {
  evaluateAffixCountsWithCacheInfo,
  yieldToMain,
  type AffixValuePerCount,
  type OptimalEvalContext,
} from '@/utils/optimalAffixAlloc'
export type AffixSearchPresetId = 'fast' | 'balanced' | 'fine' | 'custom'
export const searchDepthBounds = {
  beamWidth: [0, 8],
  fitRounds: [1, 8],
  polishPasses: [0, 32],
  setRounds: [1, 6],
  setTop: [1, 12],
  setRefits: [1, 12],
} as const

export interface AffixSearchParams extends Record<keyof typeof searchDepthBounds, number> {
  initialCandidateThreshold: number
  routeRetentionRatio: number
  minRetainedRoutes: number
  maxRetainedRoutes: number
  initialCandidateFloor: number
}

export function clampAffixCandidateFloor(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return clampInt(value, 0, 64)
}

export const AFFIX_SEARCH_PRESETS: Record<Exclude<AffixSearchPresetId, 'custom'>, AffixSearchParams> = {
  fast: { initialCandidateThreshold: 0.8, initialCandidateFloor: 5, routeRetentionRatio: 0.95, minRetainedRoutes: 1, maxRetainedRoutes: 2,
    fitRounds: 2, polishPasses: 4, setRounds: 1, setTop: 2, setRefits: 1, beamWidth: 0 },
  balanced: { initialCandidateThreshold: 0.5, initialCandidateFloor: 5, routeRetentionRatio: 0.9, minRetainedRoutes: 2, maxRetainedRoutes: 5,
    fitRounds: 3, polishPasses: 12, setRounds: 2, setTop: 3, setRefits: 2, beamWidth: 1 },
  fine: { initialCandidateThreshold: 0.2, initialCandidateFloor: 5, routeRetentionRatio: 0.5, minRetainedRoutes: 4, maxRetainedRoutes: 8,
    fitRounds: 5, polishPasses: 20, setRounds: 3, setTop: 5, setRefits: 4, beamWidth: 2 },
}

export const AFFIX_SEARCH_PRESET_LABELS: Record<AffixSearchPresetId, string> = {
  fast: '快速',
  balanced: '均衡',
  fine: '精细',
  custom: '自定义',
}

export const DEFAULT_AFFIX_SEARCH_PRESET: AffixSearchPresetId = 'balanced'

export function clampAffixUnitRatio(value: number | undefined, fallback = 0): number {
  if (value == null || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.min(1, value))
}

export function clampAffixMinRetainedRoutes(value: number | undefined, fallback = 3): number {
  if (value == null || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(64, Math.round(value)))
}

export function clampAffixMaxRetainedRoutes(value: number | undefined, fallback = 5): number {
  if (value == null || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(64, Math.round(value)))
}

export type AffixSearchOptions = Partial<AffixSearchParams> & { searchPreset?: AffixSearchPresetId }

// 页面和逐项试算可能只传展开后的参数。用户手动缩小搜索范围时仍按原参数执行。
export function usesFineSearch(params: AffixSearchParams, includeSets: boolean) {
  return (Object.keys(AFFIX_SEARCH_PRESETS.fine) as (keyof AffixSearchParams)[])
    .every(key => key === 'beamWidth' || (!includeSets && key.startsWith('set')) || params[key] === AFFIX_SEARCH_PRESETS.fine[key])
}

export function resolveAffixSearchParams(input: AffixSearchOptions): AffixSearchParams {
  const preset = input.searchPreset ?? DEFAULT_AFFIX_SEARCH_PRESET
  const base = AFFIX_SEARCH_PRESETS[preset === 'custom' ? 'balanced' : preset]
  function depth(key: keyof typeof searchDepthBounds) {
    const value = input[key]
    return value != null && Number.isFinite(value) ? clampInt(value, searchDepthBounds[key][0], searchDepthBounds[key][1]) : base[key]
  }
  return {
    beamWidth: depth('beamWidth'),
    fitRounds: depth('fitRounds'),
    polishPasses: depth('polishPasses'),
    setRounds: depth('setRounds'),
    setTop: depth('setTop'),
    setRefits: depth('setRefits'),
    initialCandidateThreshold: clampAffixUnitRatio(
      input.initialCandidateThreshold,
      base.initialCandidateThreshold,
    ),
    initialCandidateFloor: clampAffixCandidateFloor(
      input.initialCandidateFloor,
      base.initialCandidateFloor,
    ),
    routeRetentionRatio: clampAffixUnitRatio(input.routeRetentionRatio, base.routeRetentionRatio),
    // 上限永远是上限：给了「最小 > 最大」这种矛盾输入时压低的是下限（保底让位于截顶），
    // 这样界面上的「最大保留 N 条」在任何参数组合下都字面成立。
    maxRetainedRoutes: clampAffixMaxRetainedRoutes(
      input.maxRetainedRoutes,
      base.maxRetainedRoutes,
    ),
    minRetainedRoutes: Math.min(
      clampAffixMinRetainedRoutes(input.minRetainedRoutes, base.minRetainedRoutes),
      clampAffixMaxRetainedRoutes(input.maxRetainedRoutes, base.maxRetainedRoutes),
    ),
  }
}

export type AffixCandidateWidthMode = 'auto' | 'manual'

export interface AffixOptimizerBudget {

  maxTotalRolls: number
  rollCapOf: (entry: AffixLibraryEntry) => number
}

export interface AffixOptimizerInput extends AffixSearchOptions {
  rateFlows?: RateFlows
  attributeLimits?: readonly AffixAttributeLimit[]
  rollLimits?: readonly AffixRollLimit[]
  attributeBaseline?: AffixCountsEvalResult
  ctx: OptimalEvalContext
  entries: AffixLibraryEntry[]

  fixedRollsByEntryId?: Record<string, number>
  // 套装试分配只跑一轮，但仍使用所选预设的候选保护规则。
  quickRefit?: boolean

  maxTotalRolls?: number
  // 理论配装将主属性送入基础面板，在属性取整前生效。
  withMainStats?: (ctx: OptimalEvalContext, rolls: Rolls) => OptimalEvalContext
  // 复用首轮单档采样，供换套时试排满足属性约束的副词条。
  onAttributeSamples?: (changes: ReadonlyMap<string, readonly number[]>) => void
  // 同槽、同成本主属性可暂缓参与拟合，完整配装仍会逐项复核。
  deferMainStats?: (gains: ReadonlyMap<string, number>) => ReadonlySet<string> | undefined
  requiredGroups?: string[]
  maxWorkUnits?: number
  maxEngineCalls?: number
  maxRollsPerEntry?: number
  groupCaps?: Record<string, number>

  freeRollGroups?: string[]

  entryCapTaxes?: AffixEntryCapTax[]

  candidateWidthMode?: AffixCandidateWidthMode
  manualCandidateWidth?: number
  minimumBenefitRatio?: number
}

export interface AffixEntryCapTax {
  whenEntryId: string
  targetEntryId: string
  amount: number
}

export interface AffixOptimizerResult {
  exhaustive?: boolean
  panels?: { before: SolveState['external']; after: SolveState['external'] }
  flowScore?: FlowScore
  comparison?: AttributeComparison
  warnings?: ReturnType<typeof attributeWarnings>

  rollsByEntryId: Record<string, number>
  counts: AffixCounts
  panelDeltas: AffixDeltaMap | undefined
  extraGains: ExtraBuffGain[] | undefined
  valuePerCount: AffixValuePerCount
  totalDamage: number
  baselineDamage: number
  improvementPercent: number
  usedRolls: number
  maxTotalRolls: number
  engineCalls: number
  cacheHits: number
  workUsed: number
  workBudget: number | null
  truncated: boolean
  phasesCompleted: string[]

  searchParams: AffixSearchParams
  fitRounds: number
  polishPasses: number
  survivedRoutes: number
  expandedRoutes: number
  initialDropped: number
  initialFloorSaved: number
  layerRatioDropped: number
  routeFloorSaved: number
  routeCapDropped: number
}

export interface AffixOptimizerProgress {
  joint?: boolean
  phase: 'baseline' | 'measure' | 'predict' | 'verify' | 'polish' | 'done'
  engineCalls: number
  cacheHits: number
  workUsed: number
  workBudget: number | null
  bestTotal: number
  baselineDamage: number
  survivedRoutes?: number
  initialDropped?: number
  initialFloorSaved?: number
}

export const AFFIX_PHASE_LABELS: Record<AffixOptimizerProgress['phase'], string> = {
  baseline: '准备基线',
  measure: '测量各词条单档收益',
  predict: '预测候选', verify: '复算候选', polish: '逐档精修',
  done: '已完成',
}

export type AffixOptimizerAsyncOptions = {

  chunkSize?: number
  sliceBudgetMs?: number
  signal?: AbortSignal
  onProgress?: (progress: AffixOptimizerProgress) => void
}

const DEFAULT_MAX_TOTAL_ROLLS = 46

export const DEFAULT_WORK_BUDGET = 200000

export function workPricePerEval(ctx: OptimalEvalContext): number {
  return 1 + (ctx.hits?.length ?? 0)
}

function resolveSearchWorkBudget(input: AffixOptimizerInput): number | null {
  const pricePerEval = workPricePerEval(input.ctx)
  return input.maxWorkUnits ?? (input.maxEngineCalls != null
    ? input.maxEngineCalls * pricePerEval
    : DEFAULT_WORK_BUDGET)
}

function clampInt(value: number, min: number, max: number): number {
  const n = Math.floor(Number.isFinite(value) ? value : min)
  return Math.max(min, Math.min(max, n))
}

export function normalizeRolls(rolls: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const key of Object.keys(rolls)) {
    const value = rolls[key] ?? 0
    if (value > 0) out[key] = value
  }
  return out
}

export function canonicalRollsKey(rolls: Record<string, number>): string {
  const keys = Object.keys(rolls).filter((key) => (rolls[key] ?? 0) > 0).sort()
  let out = ''
  for (const key of keys) out += `${key}:${rolls[key]};`
  return out
}

function entryRolls(
  entries: AffixLibraryEntry[],
  rollsByEntryId: Record<string, number>,
  baseCounts: AffixCounts,
  basePanelDeltas?: AffixDeltaMap,
): {
  counts: AffixCounts
  panelDeltas: AffixDeltaMap | undefined
  extraGains: ExtraBuffGain[] | undefined
  valuePerCount: AffixValuePerCount
} {
  return rollsToEvalInput(entries, rollsByEntryId, baseCounts, basePanelDeltas)
}

function emptyAffixCounts(): AffixCounts {
  return {
    hpFlat: 0, hpPercent: 0, atkFlat: 0, atkPercent: 0, defFlat: 0,
    defPercent: 0, pen: 0, critRate: 0, critDmg: 0, mastery: 0,
  } as AffixCounts
}

function budgetRollCostOf(entry: AffixLibraryEntry, freeRollGroups: ReadonlySet<string>): number {
  const cost = Math.max(1, entry.rollCost)
  return freeRollGroups.has(entry.group) ? Math.max(0, cost - 1) : cost
}

function budgetUsedRollsOf(
  entries: AffixLibraryEntry[],
  rollsByEntryId: Record<string, number>,
  freeRollGroups: ReadonlySet<string>,
): number {
  let used = 0
  for (const entry of entries) {
    const count = rollsByEntryId[entry.id] ?? 0
    if (count <= 0) continue
    used += count * budgetRollCostOf(entry, freeRollGroups)
  }
  return used
}

function groupRollsUsed(
  entries: AffixLibraryEntry[],
  rolls: Record<string, number>,
  group: string,
): number {
  let sum = 0
  for (const entry of entries) {
    if (entry.group !== group) continue
    sum += rolls[entry.id] ?? 0
  }
  return sum
}

function groupCapFor(groupCaps: Record<string, number>, group: string): number {
  const cap = groupCaps[group]
  if (cap === undefined || !Number.isFinite(cap) || cap <= 0) {
    return Number.POSITIVE_INFINITY
  }
  return cap
}

function capTaxOnTarget(
  taxes: readonly AffixEntryCapTax[],
  rolls: Record<string, number>,
  targetEntryId: string,
): number {
  let extra = 0
  for (const tax of taxes) {
    if (tax.targetEntryId !== targetEntryId) continue
    if ((rolls[tax.whenEntryId] ?? 0) > 0) extra += tax.amount
  }
  return extra
}

function entryCapLimit(
  entry: AffixLibraryEntry,
  maxRollsPerEntry: number,
  tax: number,
): number {
  const raw = entry.cap > 0 ? entry.cap : maxRollsPerEntry
  return Math.max(0, raw - tax)
}

function remainingAllowedRolls(
  entry: AffixLibraryEntry,
  current: number,
  budget: AffixOptimizerBudget,

  budgetUsedRolls: number,
  rolls: Record<string, number>,
  entries: AffixLibraryEntry[],
  maxRollsPerEntry: number,
  groupCaps: Record<string, number>,
  capTaxes: readonly AffixEntryCapTax[],

  budgetCost: number,
): number {
  const capLimit = entryCapLimit(
    entry,
    maxRollsPerEntry,
    capTaxOnTarget(capTaxes, rolls, entry.id),
  )
  const rollCap = budget.rollCapOf(entry)
  const byCap = Math.max(
    0,
    Math.min(capLimit, Number.isFinite(rollCap) ? rollCap : capLimit) - current,
  )
  if (byCap <= 0) return 0
  if (current <= 0) {
    for (const tax of capTaxes) {
      if (tax.whenEntryId !== entry.id) continue
      const target = entries.find((item) => item.id === tax.targetEntryId)
      if (!target) continue
      const targetRolls = rolls[target.id] ?? 0
      const nextTax = capTaxOnTarget(capTaxes, rolls, target.id) + tax.amount
      if (targetRolls > entryCapLimit(target, maxRollsPerEntry, nextTax)) return 0
    }
  }
  let byGroup = Number.POSITIVE_INFINITY
  if (entry.group) {
    const capOfGroup = groupCapFor(groupCaps, entry.group)
    if (Number.isFinite(capOfGroup)) {
      const groupRoom = capOfGroup - groupRollsUsed(entries, rolls, entry.group)
      if (groupRoom <= 0) return 0
      byGroup = groupRoom
    }
  }
  const rollRoom =
    budgetCost <= 0
      ? Number.POSITIVE_INFINITY
      : Math.floor((budget.maxTotalRolls - budgetUsedRolls) / budgetCost)
  return Math.max(0, Math.min(byCap, byGroup, rollRoom))
}
export function resolveAffixOptimizerBudget(
  ctx: OptimalEvalContext,
  maxTotalRolls?: number,
): AffixOptimizerBudget {
  return {
    maxTotalRolls: maxTotalRolls ?? DEFAULT_MAX_TOTAL_ROLLS,

    rollCapOf: () => Number.POSITIVE_INFINITY,
  }
}

/** 常规搜索和换套后的补算必须按相同的总档数、分组限额和主副冲突规则放入词条。 */
export function createAffixRollLimits(input: AffixOptimizerInput) {
  const { entries, groupCaps = {}, entryCapTaxes = [] } = input
  const budget = resolveAffixOptimizerBudget(input.ctx, input.maxTotalRolls)
  const maxRollsPerEntry = input.maxRollsPerEntry ?? budget.maxTotalRolls
  const freeRollGroups = new Set(input.freeRollGroups ?? [])
  const cost = (r: Rolls) => budgetUsedRollsOf(entries, r, freeRollGroups)
  const { bounds } = resolveRollBounds(entries, input.rollLimits ?? [], budget.maxTotalRolls)
  const allowed = (rolls: Rolls, entry: AffixLibraryEntry, spent = cost(rolls)) => {
    const current = rolls[entry.id] ?? 0
    const room = remainingAllowedRolls(entry, current, budget, spent, rolls, entries,
      maxRollsPerEntry, groupCaps, entryCapTaxes, budgetRollCostOf(entry, freeRollGroups))
    // 主副冲突只扣游戏上限，用户给出的上限不能再扣一次。
    const range = bounds.get(entry.id)
    return range ? Math.max(0, Math.min(room, range.max - current)) : room
  }
  const fixedRolls = normalizeRolls(input.fixedRollsByEntryId ?? {})
  for (const [id, range] of bounds) {
    const entry = entries.find(e => e.id === id)!
    const held = fixedRolls[id] ?? 0
    if (held > range.max) throw new Error(`「${entry.label}」已有固定档数超过数量上限。`)
    if (held >= range.min) continue
    if (range.min - held > allowed(fixedRolls, entry)) {
      throw new Error(`无法为「${entry.label}」预留 ${range.min} 档，请检查词条预算和主属性冲突。`)
    }
    fixedRolls[id] = range.min
  }
  const meetsRollLimits = (rolls: Rolls) => {
    for (const [id, range] of bounds) {
      const count = rolls[id] ?? 0
      if (count < range.min || count > range.max) return false
    }
    return true
  }
  return { cost, allowed, freeRollGroups, fixedRolls, meetsRollLimits, bounds }
}

type SolveState = {
  flowScore?: FlowScore
  comparison?: AttributeComparison
  external: AffixCountsEvalResult['external']
  total: number
  counts: AffixCounts
  panelDeltas: AffixDeltaMap | undefined
  extraGains: ExtraBuffGain[] | undefined
}

type Candidate = SolveState & {
  rolls: Record<string, number>
  defenses?: number[]

  budgetUsed: number
}

interface SearchOutcome {
  exhaustive?: boolean
  rollsByEntryId: Record<string, number>
  original: SolveState['external']
  state: SolveState
  baselineDamage: number
  engineCalls: number
  cacheHits: number
  workUsed: number
  workBudget: number | null
  truncated: boolean
  phasesCompleted: string[]
  searchParams: AffixSearchParams
  fitRounds: number
  polishPasses: number
  survivedRoutes: number
  expandedRoutes: number
  initialDropped: number
  initialFloorSaved: number
  layerRatioDropped: number
  routeFloorSaved: number
  routeCapDropped: number
}
type Rolls = Record<string, number>

function correlated(a: AffixLibraryEntry, b: AffixLibraryEntry) {
  if (isDefenseZoneAffixTarget(a.target) && isDefenseZoneAffixTarget(b.target)) return true
  if (a.target === b.target) return true
  const fields = [a.target.split(':')[1], b.target.split(':')[1]]
  return [AFFIX_CRIT_FIELDS, ['atkPercent','atkFlat'], ['hpPercent','hpFlat'], ['defPercent','defFlat']]
    .some(([x, y]) => fields.includes(x) && fields.includes(y))
}

// 拟合时可以单独扰动某一维，不受总预算约束。样本仅用于估计，不能直接进入推荐。
function* fitAffixModel(
  pool: AffixLibraryEntry[], center: Rolls, fixed: Rolls,
  exact: (row: Rolls, sample: boolean) => Generator<AffixOptimizerProgress, number, void>,
  stopped: () => boolean, protectCrit: boolean,
) {
  const base = yield* exact(center, true)
  const jointStarts: [AffixLibraryEntry, AffixLibraryEntry][] = []
  const axes = new Map<string, { step: number; delta: number; linear: number; square: number; cross: Map<string, number> }>()
  for (const entry of pool) {
    if (stopped()) break
    const id = entry.id
    const n = center[id] ?? 0
    const left = n - (fixed[id] ?? 0)
    const right = entry.cap > 0 ? entry.cap - n : 4
    const step = right > 0 ? Math.min(2, right) : -Math.min(2, left)
    if (!step) continue
    const other = left > 0 && right > 0 ? -Math.min(left, 2)
      : step > 0 ? Math.min(right, 4) : -Math.min(left, 4)
    const second = other === step ? Math.trunc(step / 2) : other
    const delta = (yield* exact({ ...center, [id]: n + step }, true)) - base
    let square = 0
    if (second) {
      const d = (yield* exact({ ...center, [id]: n + second }, true)) - base
      square = (delta / step - d / second) / (step - second)
    }
    axes.set(id, { step, delta, linear: delta / step - square * step, square, cross: new Map() })
  }
  for (const [i, a] of pool.entries()) {
    const x = axes.get(a.id)
    if (stopped()) break
    if (!x) continue
    for (const b of pool.slice(i + 1)) {
      if (a.group === b.group && /^(4号位|5号位|6号位|2件套)$/.test(a.group)) continue
      const y = axes.get(b.id)
      if (!y || stopped()) continue
      const bothFlat = !x.delta && !y.delta
      if (bothFlat) {
        if (!protectCrit) continue
        const first = criticalAffixField(a.target)
        const second = criticalAffixField(b.target)
        if (!first || !second || first === second) continue
      } else if (!correlated(a, b)) continue
      const both = yield* exact({ ...center,
        [a.id]: (center[a.id] ?? 0) + x.step, [b.id]: (center[b.id] ?? 0) + y.step,
      }, true)
      const v = (both - base - x.delta - y.delta) / (x.step * y.step)
      // 两项单加都无收益时，逐档分配无法起步。只给联合实测有收益的副词条增加共同起点。
      if (bothFlat && v > 0 && a.group === '副词条' && b.group === '副词条') jointStarts.push([a, b])
      x.cross.set(b.id, v)
      y.cross.set(a.id, v)
    }
  }
  const diff = (r: Rolls, id: string) => (r[id] ?? 0) - (center[id] ?? 0)
  function gain(r: Rolls, id: string) {
    const axis = axes.get(id)
    if (!axis) return 0
    let value = axis.linear + axis.square * (2 * diff(r,id) + 1)
    for (const [key, c] of axis.cross) value += c * diff(r,key)
    return value
  }
  function score(r: Rolls) {
    let total = base
    for (const [id, axis] of axes) {
      const d = diff(r,id)
      total += d * (axis.linear + d * axis.square)
      for (const [key, c] of axis.cross) if (id < key) total += d * c * diff(r,key)
    }
    return total
  }
  return { gain, score, jointStarts }
}
function* solveSearch(
  input: AffixOptimizerInput,
): Generator<AffixOptimizerProgress, SearchOutcome, void> {
  const { entries, attributeLimits: limits = [] } = input
  const ctx = withConstraintEvents(input.ctx, limits)

  const groupCaps = input.groupCaps ?? {}
  const capTaxes = input.entryCapTaxes ?? []
  const params = resolveAffixSearchParams(input)
  const fine = usesFineSearch(params, false)
  if (input.quickRefit) {
    params.fitRounds = 1
    params.polishPasses = 0
  }
  const pricePerEval = workPricePerEval(ctx)
  const workBudget: number | null = resolveSearchWorkBudget(input)
  const { cost, allowed, freeRollGroups, fixedRolls, meetsRollLimits, bounds } = createAffixRollLimits(input)
  const required = input.requiredGroups ?? []
  // 重建配装在套装比较结束后统一补算，避免在每次短拟合里重复展开。
  const subs = required.length ? [] : entries.filter(e => e.group === '副词条')
  const flatPen = subs.filter(isFixedPenetration)
  const trackDefenseByEvent = params.beamWidth > 1 && subs.some(isProportionalDefense)

  const emptyCounts = emptyAffixCounts()
  const reference = input.attributeBaseline ?? (limits.length ? evaluateAffixCounts(ctx, emptyCounts) : undefined)

  let engineCalls = 0
  let cacheHits = 0
  let workUsed = 0
  let truncated = false
  const phasesCompleted: string[] = []

  // 进度快照用的可变状态
  let phase: AffixOptimizerProgress['phase'] = 'baseline'
  let bestTotalSoFar = 0
  let baselineDamage = 0
  let liveSurvived = 0
  let liveInitialDropped = 0
  let liveInitialFloorSaved = 0

  const snapshot = (): AffixOptimizerProgress => ({
    phase,
    engineCalls,
    cacheHits,
    workUsed,
    workBudget,
    joint: Boolean(input.rateFlows),
    bestTotal: bestTotalSoFar,
    baselineDamage,
    ...(liveSurvived > 0 ? { survivedRoutes: liveSurvived } : {}),
    ...(liveInitialDropped > 0 ? { initialDropped: liveInitialDropped } : {}),
    ...(liveInitialFloorSaved > 0 ? { initialFloorSaved: liveInitialFloorSaved } : {}),
  })

  const remainingWork = (): number =>
    workBudget == null ? Number.POSITIVE_INFINITY : workBudget - workUsed

  const deltaEntries = input.withMainStats ? entries.filter(e => !e.id.startsWith('main:slot')) : entries
  const evalRolls = (rolls: Record<string, number>): Candidate => {
    const { counts, panelDeltas, extraGains, valuePerCount } = entryRolls(
      deltaEntries,
      rolls,
      emptyCounts,
    )
    const { value, cacheHit } = evaluateAffixCountsWithCacheInfo(
      input.withMainStats?.(ctx, rolls) ?? ctx,
      counts,
      panelDeltas,
      valuePerCount,
      extraGains,
    )
    if (cacheHit) {
      cacheHits += 1
    } else {
      engineCalls += 1
      workUsed += pricePerEval
    }
    const flowScore = input.rateFlows?.(value)
    const total = flowObjectiveValue(flowScore, value.grandTotal)
    return {
      flowScore,
      external: value.external,
      comparison: limits.length && reference ? compareAttributes(limits, reference, value) : undefined,
      rolls: normalizeRolls(rolls),
      budgetUsed: cost(rolls),
      defenses: trackDefenseByEvent || flatPen.some(e => (rolls[e.id] ?? 0) === (fixedRolls[e.id] ?? 0))
        ? remainingDefenses(value.eventLines, trackDefenseByEvent) : undefined,
      total,
      counts,
      panelDeltas,
      extraGains,
    }
  }

  const complete = (r: Rolls) => meetsRollLimits(r) && required.every(group => groupRollsUsed(entries, r, group) === 1)
  const memo = new Map<string, Candidate>()
  const countRolls = (r: Rolls) => Object.values(r).reduce((sum, n) => sum + n, 0)
  const rank = (a: Candidate, b: Candidate) => compareAffixScore(a, b) || a.budgetUsed - b.budgetUsed ||
    countRolls(a.rolls) - countRolls(b.rolls)
  let best: Candidate | undefined
  function* exact(rolls: Rolls, sample = false): Generator<AffixOptimizerProgress, number, void> {
    const key = canonicalRollsKey(rolls)
    let candidate = memo.get(key)
    if (!candidate) {
      if (memo.size && remainingWork() < pricePerEval) {
        truncated = true
        return 0
      }
      candidate = evalRolls(rolls)
      memo.set(key, candidate)
      yield snapshot()
    }
    if (!sample && complete(rolls) && (!best || rank(candidate, best) < 0)) {
      best = candidate
      if (candidate.comparison?.passed !== false) bestTotalSoFar = candidate.total
    }
    return Math.log1p(Math.max(0, candidate.total))
  }
  // 预留档数是搜索起点，报告仍与预留前的配装比较。
  const originalRolls = bounds.size ? normalizeRolls(input.fixedRollsByEntryId ?? {}) : fixedRolls
  if (originalRolls !== fixedRolls) yield* exact(originalRolls, true)
  yield* exact(fixedRolls)
  const originalState = memo.get(canonicalRollsKey(originalRolls))!
  const baselineState = memo.get(canonicalRollsKey(fixedRolls))
  if (!baselineState) throw new Error('搜索预算不足，未能验证词条数量限制。')
  baselineDamage = originalState.total
  phasesCompleted.push('基准')
  // 追加与重新分配只在固定装备上枚举副词条。重建由外层统一判断所有套装的规模。
  if (fine && !required.length && entries.every(e => e.group === '副词条')) {
    const rows = smallRollSpace(entries, required, { fixedRolls, allowed },
      exhaustiveEvaluationLimit(remainingWork(), pricePerEval))
    if (rows) {
      phase = 'verify'
      for (const row of rows) {
        yield* exact(row)
        if (truncated) break
      }
      if (best && !truncated) {
        phasesCompleted.push('穷举')
        return {
          rollsByEntryId: best.rolls, original: (reference ?? originalState).external,
          state: best, baselineDamage, engineCalls, cacheHits, workUsed, workBudget,
          truncated, phasesCompleted, exhaustive: ![...memo.values()].some(c => c.comparison?.rows.some(r => r.unknown)),
          searchParams: params, fitRounds: 0, polishPasses: 0,
          survivedRoutes: 0, expandedRoutes: rows.length, initialDropped: 0, initialFloorSaved: 0,
          layerRatioDropped: 0, routeFloorSaved: 0, routeCapDropped: 0,
        }
      }
    }
  }
  phase = 'measure'
  const initialGain = new Map<string, number>()
  const changes = new Map<string, number[]>()
  const initialRows = baselineState.comparison?.rows ?? []
  // 单档探测只用于预测。入选仍须按实际配装重新计算。
  function predictDistance(rolls: Rolls, add?: string) {
    return initialRows.reduce((sum, row, i) => {
      if (row.after == null) return sum + row.gap
      let after = row.after + (add ? changes.get(add)?.[i] ?? 0 : 0)
      for (const id in rolls) after += (rolls[id]! - (fixedRolls[id] ?? 0)) * (changes.get(id)?.[i] ?? 0)
      return sum + deficit(row.mode, row.target, after)
    }, 0)
  }
  const eligible = entries.filter(e => e.group && allowed(fixedRolls, e, baselineState.budgetUsed) > 0)
  for (const e of eligible) {
    const next = { ...fixedRolls, [e.id]: (fixedRolls[e.id] ?? 0) + 1 }
    yield* exact(next)
    if (truncated) break
    const sample = memo.get(canonicalRollsKey(next))!
    initialGain.set(e.id, sample.total - baselineState.total)
    if (sample.comparison) changes.set(e.id, sample.comparison.rows.map((row, i) => {
      const start = initialRows[i]?.after
      return start == null || row.after == null ? 0 : row.after - start
    }))
  }
  if (limits.length && !truncated) input.onAttributeSamples?.(changes)
  const deferred = truncated ? undefined : input.deferMainStats?.(initialGain)
  const layouts = new Map<string, AffixLibraryEntry[]>()
  const pool: AffixLibraryEntry[] = []
  const protectCrit = fine && AFFIX_CRIT_FIELDS.every(field => eligible.some(e => criticalAffixField(e.target) === field))
  let floorSaved = 0
  for (const e of eligible) {
    if (deferred?.has(e.id)) continue
    const gain = initialGain.get(e.id) ?? 0
    const peers = eligible.filter(x => x.group === e.group).map(x => initialGain.get(x.id) ?? 0)
    const special = changes.get(e.id)?.some(delta => delta !== 0) || isDefenseZoneAffixTarget(e.target) || required.includes(e.group)
      || (protectCrit && criticalAffixField(e.target))
      || /^(4号位|5号位|6号位|2件套)$/.test(e.group)
    if (!special && gain < Math.max(0, ...peers) * params.initialCandidateThreshold) {
      if (gain <= 0 || peers.filter(x => x > gain).length >= params.initialCandidateFloor) continue
      floorSaved++
    }
    pool.push(e)
    if (groupCapFor(groupCaps, e.group) === 1 && /^(4号位|5号位|6号位|2件套)$/.test(e.group)) {
      const choices = layouts.get(e.group) ?? []
      choices.push(e)
      layouts.set(e.group, choices)
    }
  }
  const variables = pool.filter(e => !layouts.has(e.group))
  const initialDropped = eligible.length - pool.length
  liveInitialDropped = initialDropped
  liveInitialFloorSaved = floorSaved
  phasesCompleted.push('采样')
  let rounds = 0, expandedRoutes = 0, survivedRoutes = 0
  let layerRatioDropped = 0, routeFloorSaved = 0, routeCapDropped = 0
  // 某个主属性会压低同类副词条上限。后续号位受阻时回退，避免首选挡住可行组合。
  function completeMains(row: Rolls, index: number): Rolls | undefined {
    const group = required[index]
    if (!group) return row
    if (groupRollsUsed(entries, row, group)) return completeMains(row, index + 1)
    const options = (layouts.get(group) ?? []).filter(e => allowed(row, e) > 0)
      .sort((a, b) => a.rollCost - b.rollCost || (initialGain.get(b.id) ?? 0) - (initialGain.get(a.id) ?? 0))
    for (const option of options) {
      const result = completeMains({ ...row, [option.id]: 1 }, index + 1)
      if (result) return result
    }
    if (!bounds.size) throw new Error('没有可用的' + group + '主属性，请检查勾选项和档数预算')
  }
  const start = completeMains({ ...fixedRolls }, 0)
  if (!start) throw new Error('词条数量与可用主属性或冲突占用不兼容，请调整数量、预算或词条库。')
  yield* exact(start)
  const combos = [...layouts.entries()]
  const verified = new Set<Candidate>()
  const roundLeaders = new Set<Candidate>()
  const maxRounds = params.fitRounds
  for (let round = 0; round < maxRounds && !truncated; round++) {
    rounds++
    const before = best
    const center = round && best ? best.rolls : start
    const anchor = { ...center }
    // 同槽备选从共同空位测量，不允许在拟合样本中同时装备同槽两个主属性。
    for (const [, choices] of layouts) for (const e of choices) if (!fixedRolls[e.id]) delete anchor[e.id]
    const model = yield* fitAffixModel(pool, anchor, fixedRolls, exact, () => truncated, protectCrit)
    if (truncated) break
    phase = 'predict'
    const predictions = new Map<string, { rolls: Rolls; distance: number; score: number }>()
    function propose(rolls: Rolls) {
      const key = canonicalRollsKey(rolls)
      if (!predictions.has(key)) predictions.set(key, { rolls: { ...rolls }, distance: limits.length ? predictDistance(rolls) : 0, score: model.score(rolls) })
    }
    function allocate(seed: Rolls, first?: AffixLibraryEntry) {
      const row = { ...seed }
      let spent = cost(row)
      if (first && allowed(row, first, spent) > 0) {
        row[first.id] = (row[first.id] ?? 0) + 1
        spent += budgetRollCostOf(first, freeRollGroups)
      }
      for (;;) {
        let winner: AffixLibraryEntry | undefined
        let distance = limits.length ? predictDistance(row) : 0
        let high = 0
        for (const entry of variables) {
          const gain = model.gain(row, entry.id) / Math.max(1, budgetRollCostOf(entry, freeRollGroups))
          const gap = limits.length ? predictDistance(row, entry.id) : 0
          if ((gap < distance || (gap === distance && gain > high)) && allowed(row, entry, spent) > 0) {
            distance = gap
            high = gain
            winner = entry
          }
        }
        if (!winner) break
        row[winner.id] = (row[winner.id] ?? 0) + 1
        spent += budgetRollCostOf(winner, freeRollGroups)
      }
      propose(row)
    }
    function* generate(i: number, row: Rolls): Generator<AffixOptimizerProgress, void, void> {
      const choice = combos[i]
      if (!choice) {
        allocate(row)
        if (++expandedRoutes % 16 === 0) yield snapshot()
        return
      }
      const [name, options] = choice
      if (!required.includes(name)) yield* generate(i + 1, row)
      for (const e of options) {
        if (allowed(row, e, cost(row)) > 0) yield* generate(i + 1, { ...row, [e.id]: 1 })
      }
    }
    yield* generate(0, fixedRolls)
    // 高曲率属性的起步收益可能偏低，额外从其可用上限出发。
    const seed = { ...fixedRolls }
    for (const [, options] of combos) for (const e of options) if (center[e.id]) seed[e.id] = 1
    for (const [a, b] of model.jointStarts) {
      const first = Math.ceil(allowed(seed, a) / 2)
      const row = { ...seed, [a.id]: (seed[a.id] ?? 0) + first }
      const second = allowed(row, b)
      if (first && second) allocate({ ...row, [b.id]: (row[b.id] ?? 0) + second })
    }
    for (const e of variables) {
      const n = allowed(seed, e, cost(seed))
      if (n > 0) {
        allocate(seed, e)
        if (model.gain(seed, e.id) > 0) allocate({ ...seed, [e.id]: (seed[e.id] ?? 0) + n })
      }
    }
    const ranked = [...predictions.values()].sort((a,b) => a.distance - b.distance || b.score - a.score)
    const base = model.score(fixedRolls)
    const cutoff = base + ((ranked[0]?.score ?? base) - base) * params.routeRetentionRatio
    const above = ranked.filter(r => r.score >= cutoff).length
    const count = Math.min(ranked.length, params.maxRetainedRoutes, Math.max(above, params.minRetainedRoutes))
    layerRatioDropped += ranked.length - above
    routeFloorSaved += Math.max(0, count - above)
    routeCapDropped += Math.max(0, above - count)
    liveSurvived = count
    survivedRoutes += count
    phase = 'verify'
    let leader: Candidate | undefined
    for (const candidate of ranked.slice(0, count)) {
      yield* exact(candidate.rolls)
      if (truncated) break
      const rated = memo.get(canonicalRollsKey(candidate.rolls))!
      if (!complete(rated.rolls)) continue
      verified.add(rated)
      if (!leader || rank(rated, leader) < 0) leader = rated
    }
    if (leader) roundLeaders.add(leader)
    if (best === before) break
    phase = 'measure'
  }
  if (!truncated) phasesCompleted.push('预测与复算')
  phase = 'polish'
  // 候选沿用原有初筛。必选号位不能退回，固定值和最低档数由 fixedRolls 保护。
  const adjustable = pool.filter(e => !required.includes(e.group))
  // 补算可能带入初筛池外的条目，可以回收，但不能借回收重新放宽初筛。
  const removable = entries.filter(e => !required.includes(e.group))
  const checked = new Set<Candidate>()
  function* recover(source: Candidate, checkExchanges = false) {
    if (checked.has(source) || truncated) return
    checked.add(source)
    const search = recoverAffixBudget(source, adjustable, fixedRolls, allowed, removable, checkExchanges)
    let step = search.next()
    let recovered = source
    while (!step.done) {
      yield* exact(step.value)
      if (truncated) return
      const rated = memo.get(canonicalRollsKey(step.value))!
      if (rank(rated, recovered) < 0) recovered = rated
      step = search.next(rated)
    }
    // 重新分配可能反转主属性排名。先在每条发生变化的路线上复核同成本替代项，
    // 不能只拿最终第一名的副词条去比较，否则另一条路线上的优胜组合会丢失。
    if (recovered === source) return
    for (const options of layouts.values()) {
      const current = options.find(e => recovered.rolls[e.id] && !fixedRolls[e.id])
      if (!current) continue
      const base = { ...recovered.rolls, [current.id]: 0 }
      for (const next of options) {
        if (next === current || next.rollCost !== current.rollCost || !allowed(base, next)) continue
        yield* exact({ ...base, [next.id]: 1 })
        if (truncated) return
      }
    }
  }
  // 在真实复算入围的分配中保留多条路线，优先覆盖不同的主属性组合。
  // 只在出现可回收预算时展开再分配，不把每条路线都跑一轮完整精修。
  if (best && !truncated) {
    const ranked = [...verified].sort(rank)
    const leaders = new Set<Candidate>()
    const mainIds = [...layouts.values()].flat().map(e => e.id)
    const mainKeys = new Set<string>()
    for (const row of [best, ...ranked]) {
      if (leaders.size >= params.minRetainedRoutes) break
      const key = JSON.stringify(mainIds.filter(id => row.rolls[id]))
      if (mainKeys.has(key)) continue
      mainKeys.add(key)
      leaders.add(row)
    }
    for (const row of ranked) {
      if (leaders.size >= params.minRetainedRoutes) break
      leaders.add(row)
    }
    // 相邻两轮的拟合可能分别选出两种相反的投入方式。按轮保留实算优胜者，
    // 避免同一分配换几个主属性就占满名额。总数仍受路线设置限制。
    for (const row of [...roundLeaders].sort(rank)) {
      if (leaders.size >= params.maxRetainedRoutes) break
      leaders.add(row)
    }
    for (const route of leaders) yield* recover(route)
  }
  // 哪些副词条与主属性冲突沿用配装规则，只在通过筛选的条目间调配。
  const linkedSubs = (main: AffixLibraryEntry) => variables.filter(sub =>
    capTaxes.some(tax => tax.whenEntryId === main.id && tax.targetEntryId === sub.id))

  function* rebalanceMainSwap(source: Candidate, from: AffixLibraryEntry, to: AffixLibraryEntry) {
    const restore = linkedSubs(from)
    if (!restore.length) return
    // 新主属性替代一部分同属性副词条，腾出的预算补回旧主属性。先腾空再检查新上限。
    for (const drop of linkedSubs(to)) {
      const count = source.rolls[drop.id] ?? 0
      for (let left = count - 1; left >= (fixedRolls[drop.id] ?? 0); left--) {
        const row = { ...source.rolls, [from.id]: 0, [drop.id]: left }
        if (allowed(row, to, cost(row)) < 1) continue
        row[to.id] = 1
        const spent = cost(row)
        for (const add of restore) {
          const unitCost = budgetRollCostOf(add, freeRollGroups)
          if (add === drop || !unitCost) continue
          const amount = (source.budgetUsed - spent) / unitCost
          if (!Number.isInteger(amount) || amount < 1 || amount > allowed(row, add, spent)) continue
          yield* exact({ ...row, [add.id]: (row[add.id] ?? 0) + amount })
          if (truncated) return
        }
      }
    }
  }

  let polishPasses = 0
  for (; polishPasses < params.polishPasses && best && !truncated;) {
    polishPasses++
    const previous: Candidate = best
    const removals = pool.filter(e => (previous.rolls[e.id] ?? 0) > (fixedRolls[e.id] ?? 0))
    for (const from of [undefined, ...removals]) {
      const row = { ...previous.rolls }
      if (from) row[from.id] = row[from.id]! - 1
      const spent = cost(row)
      if (from && complete(row)) yield* exact(row)
      for (const e of pool) {
        if (truncated) break
        if (e === from || allowed(row, e, spent) <= 0) continue
        const next = { ...row, [e.id]: (row[e.id] ?? 0) + 1 }
        if (complete(next)) yield* exact(next)
      }
      if (truncated) break
    }
    // 在逐档交换停滞或最后一轮时，同一预算下分别比较其他主属性的完整分配。
    // 固定本次出发点，避免先试的号位改变后续候选。
    if (!truncated && (previous === best || polishPasses === params.polishPasses)) {
      const source: Candidate = best
      for (const group of required) {
        const options = layouts.get(group) ?? []
        const current = options.find(e => source.rolls[e.id] && !fixedRolls[e.id])
        if (!current) continue
        for (const next of options) {
          if (next !== current && !truncated) yield* rebalanceMainSwap(source, current, next)
        }
      }
    }
    if (previous === best) break
  }
  if (!truncated && polishPasses) phasesCompleted.push('逐档精修')
  if (!best) throw new Error('预算不足，未得到完整配装')
  // 主副词条联动可能改变首轮排名。短拟合即使不做精修，也要在同一份配装上实测换盘。
  if (deferred?.size && !truncated) {
    const finalist = best.rolls
    for (const next of eligible) {
      if (truncated) break
      if (!deferred.has(next.id)) continue
      const current = pool.find(e => e.group === next.group && finalist[e.id] && !fixedRolls[e.id])
      if (!current) continue
      const row = { ...finalist, [current.id]: 0 }
      if (allowed(row, next) > 0) yield* exact({ ...row, [next.id]: 1 })
    }
  }
  const source = best.rolls
  const sourceComparison = best.comparison
  for (const pen of flatPen) {
    if (truncated) break
    const neutral = { ...source, [pen.id]: fixedRolls[pen.id] ?? 0 }
    yield* exact(neutral, true)
    const defenses = memo.get(canonicalRollsKey(neutral))?.defenses ?? []
    const search = penetrationVariants(source, pen, subs, fixedRolls, allowed, defenses, sourceComparison)
    let step = search.next()
    while (!step.done) {
      yield* exact(step.value)
      if (truncated) break
      step = search.next(sourceComparison && memo.get(canonicalRollsKey(step.value))?.comparison)
    }
  }
  // 精修、换盘和穿透补算后的胜者也可能产生新的无效档数。
  let exchangesLeft = sourceComparison && source !== best.rolls ? params.polishPasses : 0
  while (!truncated && !checked.has(best)) {
    yield* recover(best, exchangesLeft > 0)
    if (exchangesLeft > 0) exchangesLeft--
  }
  // 保留预测与补算的胜者。重建只在外层对选出的配装运行一次，换套试分配不重复展开。
  if (!truncated && !required.length && params.beamWidth) {
    const previous = best
    const search = searchSubstatRoutes(best.rolls, pool, fixedRolls, allowed, params.beamWidth)
    let step = search.next()
    const started = !step.done
    while (!step.done) {
      yield* exact(step.value)
      if (truncated) break
      step = search.next(memo.get(canonicalRollsKey(step.value))!)
    }
    if (!truncated && previous !== best) yield* recover(best, params.polishPasses > 0)
    if (started && !truncated) phasesCompleted.push('逐档搜索')
  }
  const bestState = best
  phase = 'done'
  return {
    rollsByEntryId: normalizeRolls(bestState.rolls),
    original: (reference ?? (Object.keys(originalRolls).length ? evaluateAffixCounts(ctx, emptyCounts) : originalState)).external,
    state: bestState,
    baselineDamage,
    engineCalls,
    cacheHits,
    workUsed,
    workBudget,
    truncated,
    phasesCompleted,
    searchParams: params,
    fitRounds: rounds,
    polishPasses,
    survivedRoutes: survivedRoutes,
    expandedRoutes,
    initialDropped,
    initialFloorSaved: floorSaved,
    layerRatioDropped,
    routeFloorSaved,
    routeCapDropped,
  }
}

function toResult(input: AffixOptimizerInput, outcome: SearchOutcome): AffixOptimizerResult {
  const { baselineDamage, state } = outcome
  const improvementPercent = baselineDamage > 0
    ? ((state.total - baselineDamage) / baselineDamage) * 100
    : 0
  // 报给用户看的 `usedRolls` 是**预算口径**（「不占数」组的基础档不算）——与求解时的约束同一套算法
  const freeRollGroups = new Set(input.freeRollGroups ?? [])

  return {
    panels: { before: input.attributeBaseline?.external ?? outcome.original, after: state.external },
    exhaustive: outcome.exhaustive,
    rollsByEntryId: outcome.rollsByEntryId,
    counts: state.counts,
    panelDeltas: state.panelDeltas,
    extraGains: state.extraGains,
    valuePerCount: affixValuePerCountFromEntries(input.entries),
    comparison: state.comparison,
    warnings: attributeWarnings(input.attributeBaseline ?? { external: outcome.original, eventLines: [] },
      { external: state.external, eventLines: [] }),
    flowScore: state.flowScore,
    totalDamage: state.flowScore?.rows[0]?.damage ?? state.total,
    baselineDamage: state.flowScore?.rows[0]?.baseline ?? baselineDamage,
    improvementPercent: state.flowScore?.rows[0]?.improvement ?? improvementPercent,
    usedRolls: budgetUsedRollsOf(input.entries, outcome.rollsByEntryId, freeRollGroups),
    maxTotalRolls: resolveAffixOptimizerBudget(input.ctx, input.maxTotalRolls).maxTotalRolls,
    engineCalls: outcome.engineCalls,
    cacheHits: outcome.cacheHits,
    workUsed: outcome.workUsed,
    workBudget: outcome.workBudget,
    truncated: outcome.truncated,
    phasesCompleted: outcome.phasesCompleted,
    searchParams: outcome.searchParams,
    fitRounds: outcome.fitRounds,
    polishPasses: outcome.polishPasses,
    survivedRoutes: outcome.survivedRoutes,
    expandedRoutes: outcome.expandedRoutes,
    initialDropped: outcome.initialDropped,
    initialFloorSaved: outcome.initialFloorSaved,
    layerRatioDropped: outcome.layerRatioDropped,
    routeFloorSaved: outcome.routeFloorSaved,
    routeCapDropped: outcome.routeCapDropped,
  }
}

export function solveOptimalAffixAllocation(
  input: AffixOptimizerInput,
): AffixOptimizerResult {
  const generator = solveSearch(input)
  let step = generator.next()
  while (!step.done) step = generator.next()
  return toResult(input, step.value)
}

export async function solveOptimalAffixAllocationAsync(
  input: AffixOptimizerInput,
  options?: AffixOptimizerAsyncOptions,
): Promise<AffixOptimizerResult> {
  const chunkSize = Math.max(1, options?.chunkSize ?? 24)
  const sliceBudgetMs = Math.max(1, options?.sliceBudgetMs ?? 8)
  const signal = options?.signal
  const generator = solveSearch(input)

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
  let sinceYield = 0
  let sliceStart = now()

  for (;;) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    let step: IteratorResult<AffixOptimizerProgress, SearchOutcome>
    try {
      step = generator.next()
    } catch (error) {
      // 生成器内部抛错时也要让出一次，避免同步抛出吞掉中止语义
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      throw error
    }
    if (step.done) return toResult(input, step.value)
    sinceYield += 1
    if (sinceYield >= chunkSize || now() - sliceStart >= sliceBudgetMs) {
      sinceYield = 0
      sliceStart = now()
      options?.onProgress?.(step.value)
      await yieldToMain()
    }
  }
}

export const AFFIX_ALLOC_GROUP_ORDER = ['4号位', '5号位', '6号位', '2件套', '副词条'] as const

function compareAllocGroup(a: string, b: string): number {
  const rank = (group: string): number => {
    const index = (AFFIX_ALLOC_GROUP_ORDER as readonly string[]).indexOf(group)
    return index >= 0 ? index : AFFIX_ALLOC_GROUP_ORDER.length
  }
  const diff = rank(a) - rank(b)
  return diff !== 0 ? diff : a.localeCompare(b, 'zh')
}

export function buildAllocationRows(
  entries: AffixLibraryEntry[],
  rollsByEntryId: Record<string, number>,
): { entry: AffixLibraryEntry; rolls: number; totalValue: number }[] {
  const rows: { entry: AffixLibraryEntry; rolls: number; totalValue: number }[] = []
  // 对比页可能拿的是未展开的词条库。按结果的元素 ID 恢复五号位那一行。
  const resolved = Object.keys(rollsByEntryId).some(id => id.startsWith(FIFTH_BONUS_ID + ':'))
    ? expandFifthCandidates(entries) : entries
  for (const entry of resolved) {
    const rolls = rollsByEntryId[entry.id] ?? 0
    if (rolls <= 0) continue
    rows.push({ entry, rolls, totalValue: rolls * entry.perRoll })
  }
  rows.sort((a, b) =>
    compareAllocGroup(a.entry.group, b.entry.group) ||
    b.rolls - a.rolls ||
    a.entry.label.localeCompare(b.entry.label, 'zh'),
  )
  return rows
}

export function formatAffixRollsSummary(
  entries: AffixLibraryEntry[],
  rollsByEntryId: Record<string, number>,
): string {
  const parts = buildAllocationRows(entries, rollsByEntryId)
    .slice(0, 3)
    .map((row) => `${row.entry.label} ${row.rolls}`)
  return parts.length ? parts.join(' + ') : '零词条'
}
