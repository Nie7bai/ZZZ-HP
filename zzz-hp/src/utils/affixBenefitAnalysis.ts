import type { AffixCounts } from '@/types/calculatorPanel'
import {
  AFFIX_GAIN_SOURCE_ID_PREFIX,
  affixValuePerCountFromEntries,
  entryRollsToEvalInput,
  extraGainFromLibraryEntry,
  isGainTarget,
  panelFieldOfTarget,
  statKeyOfTarget,
  type AffixDeltaMap,
  type AffixLibraryEntry,
  type AffixLibraryEntryTarget,
} from '@/utils/affixLibrary'
import { AFFIX_VALUE_PER_COUNT } from '@/utils/affixPanelCalc'
import {
  DRIVE_DISC_SLOT_4_OPTIONS,
  DRIVE_DISC_SLOT_5_OPTIONS,
  DRIVE_DISC_SLOT_6_OPTIONS,
} from '@/utils/affixDriveDiscConfig'
import type { AffixDriveDiscMainStats } from '@/types/calculatorPanel'
import {
  evaluateAffixCounts,
  type AffixValuePerCount,
  type OptimalEvalContext,
} from '@/utils/optimalAffixAlloc'
import type { ExtraBuffGain } from '@/utils/extraBuffCalc'

/**
 * 全词条收益分析（词条功能改造 · 阶段 1）
 *
 * 与现有 `computeDiffAnalysis`（optimalAffixAlloc.ts）的区别：
 * - 候选池来自词条库（含自定义条目），不再按直伤/异常分两套；
 * - 目标统一为「流程全部事件加总」的总伤，不再按伤害类型取分量；
 * - 输出相对权重列，便于横向比较词条价值。
 *
 * 复用 `evaluateAffixCounts` 的缓存与上下文，不重复实现公式。
 */

export interface AffixBenefitRow {
  entryId: string
  label: string
  /** 条目落点（用于按字段单位格式化「每档」显示） */
  target: AffixLibraryEntryTarget
  /** 每档增量 */
  perRoll: number
  /** 再 +1 档的总伤增量 */
  damageDelta: number
  /** 再 +1 档的收益率（%） */
  percentDelta: number
  /** 相对权重 = 本行收益率 / 最大收益率，0~1（**整表**口径：分母是全表最大收益率） */
  weight: number
  /** 当前已投入档数（按当前词条数与主属性回填） */
  currentRolls: number
  /** 当前已投入的最后一档（第 N 档，非整数档取实际零头）单独带来的总伤增量（相对移除这一档） */
  currentDamageDelta: number
  /** 当前这一档的单独收益率（%，分母为移除这一档后的总伤） */
  currentPercentDelta: number
  /** 当前这一档的整表相对权重 */
  currentWeight: number
  /** 当前已投入的全部档数合计带来的总伤增量（相对移除这些词条） */
  currentTotalDamageDelta: number
  /** 当前已投入全部档数的合计收益率（%，分母为移除该词条后的总伤） */
  currentTotalPercentDelta: number
  /** 当前已投入全部档数的整表相对权重 */
  currentTotalWeight: number
  /** 是否因上限不可再加。**预留字段：当前一律 `false`**（收益表暂不判上限） */
  capped: boolean
  /** 上限提示。**预留字段：当前不产出** */
  note?: string
}

export interface AffixBenefitSeries {
  entryId: string
  /** 图表组件的系列 key */
  key: string
  label: string
  color: string
  /** 逐档累计收益率（%），索引 = 档数，[0] = 0 */
  cumulativePercent: number[]
  /** 逐档边际收益率（%） */
  marginalPercent: number[]
  /** 每个点实际持有的档数（同 cumulativePercent 索引）；未提供时按整数索引显示 */
  pointRolls?: number[]
  /** 该档是否已因上限不可再加（曲线图用）。**预留字段：当前全 `false`** */
  cappedAt: boolean[]
}

export interface AffixBenefitCurrentTotal {
  /** 当前已投入的副词条合计档数（不含 4/5/6 主属性） */
  rolls: number
  /** 参与合计的主属性项数（4/5/6 号位各至多 1 项） */
  mainStatCount: number
  /** 当前全部词条合计带来的总伤增量（相对移除全部当前词条与主属性） */
  damageDelta: number
  /** 当前全部词条合计的收益率（%，分母为移除全部当前词条与主属性后的总伤） */
  percentDelta: number
}

export interface AffixBenefitTable {
  /** 基线总伤（当前分配） */
  baselineDamage: number
  rows: AffixBenefitRow[]
  /** 本次分析实际评估的条目数 */
  evaluatedCount: number
  /** 逐档收益曲线（用于折线图），按最大收益率取前 N 条 */
  series: AffixBenefitSeries[]
  /** 当前词条总收益 */
  currentTotal: AffixBenefitCurrentTotal
}

/**
 * 相对权重：分母是**传入这组行**里的最大收益率（0~1）。
 *
 * 两处调用，区别只在分母范围：
 * - `computeAffixBenefitTable` 传全部行 → `row.weight`（整表口径的数据契约）；
 * - 收益表显示时传**当前显示的行**（筛选之后）→ 筛掉最高那条以后，显示出来的行里最强的仍然是 1.000。
 *   否则整列柱子会一起变短，看不出这批里谁强谁弱。
 *
 * 分母 ≤ 0（全为 0 或全为负）时一律 0：负收益率之间比大小没有意义，
 * 不这样做还会出现「越负越满格」。
 */
export function affixRelativeWeights(rows: { percentDelta: number }[]): number[] {
  const maxPercent = rows.reduce((max, row) => Math.max(max, row.percentDelta), 0)
  return rows.map((row) => (maxPercent > 0 ? row.percentDelta / maxPercent : 0))
}

export interface AffixBenefitInput {
  ctx: OptimalEvalContext
  /** 当前副词条分配 */
  baseCounts: AffixCounts
  /** 当前自定义条目的面板增量 */
  basePanelDeltas?: AffixDeltaMap
  /** 当前分配里已有的 `gain:` extraGains（不进扁平增量表） */
  baseExtraGains?: ExtraBuffGain[]
  /** 参与分析的词条库条目 */
  entries: AffixLibraryEntry[]
  /** 每档增量（>1 时按 N 档一起评估，用于「看 +4 档收益」） */
  rollsPerStep?: number
  /** 当前词条数（来自词条导入），用于「当前词条收益」 */
  currentCounts?: AffixCounts
  /** 当前 4/5/6 号位主属性，用于识别当前已选的主属性条目 */
  currentMainStats?: Partial<AffixDriveDiscMainStats>
  /** 曲线最多画多少档 */
  maxCurveRolls?: number
  /** 曲线最多画多少条（按 +1 档收益率降序） */
  maxCurveSeries?: number
  /**
   * 是否同时算逐档收益曲线（默认 true）。
   *
   * 为什么可以关掉：曲线只服务「收益曲线」折线图，而该图在分配模式下要等求解
   * 完成后才渲染（`v-if="affixAllocResult"`）。而曲线占整个收益表评估量的
   * **85%**（实测 42 招式流程：71 次评估里 60 次是曲线），首屏却完全用不到。
   * 传 false 时 `series` 返回空数组，需要时再调 `computeAffixBenefitSeries()` 补算。
   */
  includeSeries?: boolean
}

/** 目标口径：流程全部事件加总（有 hits 走事件，无 hits 回落到面板口径总伤） */
function metricOf(evaluated: { grandTotal: number }): number {
  return evaluated.grandTotal
}

/** 曲线配色，与扫掠柱图/曲线图保持一致的观感 */
const CURVE_COLORS = [
  '#bfff09', '#7dd3a0', '#6eb6ff', '#e6c07b', '#c678dd',
  '#f07178', '#56b6c2', '#abb2bf',
]

/**
 * 计算全词条收益表。
 *
 * 每个条目单独 +N 档重算一次，与 zzz-dev 的收益表同口径；
 * 不做联合枚举（那是求解器的职责），因此互斥组条目之间互不影响。
 *
 * 同时产出逐档收益曲线（每档真实调引擎），供折线图使用。
 */
export function computeAffixBenefitTable(input: AffixBenefitInput): AffixBenefitTable {
  const { ctx, baseCounts, entries } = input
  const step = Math.max(1, Math.round(input.rollsPerStep ?? 1))
  const basePanelDeltas = input.basePanelDeltas
  const baseExtraGains = input.baseExtraGains
  // 每档值以词条库条目为准（合并后副词条也读 entry.perRoll）
  const valuePerCount = affixValuePerCountFromEntries(entries)

  const baseEval = evaluateAffixCounts(
    ctx,
    baseCounts,
    basePanelDeltas,
    valuePerCount,
    baseExtraGains,
  )
  const baselineDamage = metricOf(baseEval)

  const rows: AffixBenefitRow[] = []
  // 临时条目（`group` 为空）不进收益表（2026-09-16 口径：空组属于临时条目，不算正式条目）
  for (const entry of entries) {
    if (!entry.group) continue
    const nextCounts = bumpEntryCounts(baseCounts, entry, step)
    const nextDeltas = bumpEntryDeltas(basePanelDeltas, entry, step)
    const nextGains = bumpEntryExtraGains(baseExtraGains, entry, step)
    const evaluated = evaluateAffixCounts(
      ctx,
      nextCounts,
      nextDeltas,
      valuePerCount,
      nextGains,
    )
    const damageDelta = metricOf(evaluated) - baselineDamage
    const percentDelta = baselineDamage > 0 ? (damageDelta / baselineDamage) * 100 : 0
    const currentRolls = currentRollsOfEntry(entry, input.currentCounts, input.currentMainStats)
    const currentRemoval = currentRolls > 0
      ? currentEntryRemoval(entry, lastCurrentRollStep(currentRolls), ctx, baseCounts, basePanelDeltas, valuePerCount, baseExtraGains, baselineDamage)
      : { damageDelta: 0, damageAfterRemoval: baselineDamage }
    const currentTotalRemoval = currentRolls > 0
      ? currentEntryRemoval(entry, currentRolls, ctx, baseCounts, basePanelDeltas, valuePerCount, baseExtraGains, baselineDamage)
      : { damageDelta: 0, damageAfterRemoval: baselineDamage }
    const currentDamageDelta = currentRemoval.damageDelta
    const currentTotalDamageDelta = currentTotalRemoval.damageDelta
    const currentPercentDelta = currentRemoval.damageAfterRemoval > 0
      ? (currentDamageDelta / currentRemoval.damageAfterRemoval) * 100
      : 0
    const currentTotalPercentDelta = currentTotalRemoval.damageAfterRemoval > 0
      ? (currentTotalDamageDelta / currentTotalRemoval.damageAfterRemoval) * 100
      : 0
    rows.push({
      entryId: entry.id,
      label: entry.label,
      target: entry.target,
      perRoll: entry.perRoll,
      damageDelta,
      percentDelta,
      weight: 0,
      currentRolls,
      currentDamageDelta,
      currentPercentDelta,
      currentWeight: 0,
      currentTotalDamageDelta,
      currentTotalPercentDelta,
      currentTotalWeight: 0,
      capped: false,
    })
  }

  // 整表口径的权重（显示层筛过之后会按「显示出来的行」再归一，见 affixRelativeWeights）
  const weights = affixRelativeWeights(rows)
  const currentWeights = affixRelativeWeights(
    rows.map((row) => ({ percentDelta: row.currentPercentDelta })),
  )
  const currentTotalWeights = affixRelativeWeights(
    rows.map((row) => ({ percentDelta: row.currentTotalPercentDelta })),
  )
  rows.forEach((row, index) => {
    row.weight = weights[index] ?? 0
    row.currentWeight = currentWeights[index] ?? 0
    row.currentTotalWeight = currentTotalWeights[index] ?? 0
  })
  rows.sort((a, b) => b.percentDelta - a.percentDelta)

  const series = input.includeSeries === false
    ? []
    : computeAffixBenefitSeries({
        ctx,
        baseCounts,
        basePanelDeltas,
        baseExtraGains,
        entries,
        baselineDamage,
        rankedRows: rows,
        maxCurveRolls: Math.max(2, Math.round(input.maxCurveRolls ?? 10)),
        maxCurveSeries: Math.max(1, Math.round(input.maxCurveSeries ?? 6)),
      })

  return {
    baselineDamage,
    rows,
    evaluatedCount: entries.length,
    series,
    currentTotal: currentTotalAffixBenefit(
      input,
      ctx,
      baseCounts,
      basePanelDeltas,
      valuePerCount,
      baseExtraGains,
      baselineDamage,
    ),
  }
}

/**
 * 当前词条收益曲线：每条已投入词条从 0 档加到当前档数的累计 / 边际收益。
 *
 * 与新增词条曲线不同：面板已包含当前词条，第 0 档 = 移除该词条当前全部档数，
 * 逐档加回到当前档数。每条曲线相对它自己的 0 档计算，长度只到该词条当前档数
 * （不补齐到最长条目）；最后一个点标 `cappedAt`，提示文案按「最后一词」显示。
 */
export function computeCurrentAffixBenefitSeriesForTable(
  input: AffixBenefitInput,
  table: Pick<AffixBenefitTable, 'rows'>,
): AffixBenefitSeries[] {
  const { ctx, baseCounts, basePanelDeltas, baseExtraGains, entries } = input
  const valuePerCount = affixValuePerCountFromEntries(entries)
  const entryById = new Map(entries.map((entry) => [entry.id, entry]))
  const maxCurveSeries = Math.max(1, Math.round(input.maxCurveSeries ?? 6))
  const candidates = table.rows
    .filter((row) => row.currentRolls > 0 && row.currentTotalDamageDelta > 0)
    .sort((a, b) => b.currentTotalPercentDelta - a.currentTotalPercentDelta)
    .slice(0, maxCurveSeries)
  const raw: AffixBenefitSeries[] = []
  for (const row of candidates) {
    const entry = entryById.get(row.entryId)
    if (!entry || isGainTarget(entry.target)) continue
    const field = panelFieldOfTarget(entry.target) ?? statKeyOfTarget(entry.target)
    if (!field) continue
    const total = row.currentRolls
    const steps = Math.max(1, Math.ceil(total))
    const damageWithHeld = (held: number): number => {
      const removal = total - held
      const deltas: AffixDeltaMap = { ...(basePanelDeltas ?? {}) }
      if (removal > 0) deltas[field] = (deltas[field] ?? 0) - removal * entry.perRoll
      return metricOf(evaluateAffixCounts(ctx, baseCounts, deltas, valuePerCount, baseExtraGains))
    }
    const zeroDamage = damageWithHeld(0)
    const cumulativePercent: number[] = [0]
    const marginalPercent: number[] = [0]
    const pointRolls: number[] = [0]
    let prevDamage = zeroDamage
    for (let n = 1; n <= steps; n += 1) {
      const held = n >= total ? total : n
      const damage = damageWithHeld(held)
      cumulativePercent.push(zeroDamage > 0 ? ((damage - zeroDamage) / zeroDamage) * 100 : 0)
      marginalPercent.push(prevDamage > 0 ? ((damage - prevDamage) / prevDamage) * 100 : 0)
      pointRolls.push(held)
      prevDamage = damage
    }
    raw.push({
      entryId: entry.id,
      key: entry.id,
      label: entry.label,
      color: '',
      cumulativePercent,
      marginalPercent,
      pointRolls,
      cappedAt: cumulativePercent.map(() => false),
    })
  }
  return raw.map((series, index) => {
    const lastIndex = series.cumulativePercent.length - 1
    return {
      ...series,
      color: CURVE_COLORS[index % CURVE_COLORS.length]!,
      cappedAt: series.cappedAt.map((_, i) => i > 0 && i === lastIndex),
    }
  })
}

/**
 * 补算逐档收益曲线（`computeAffixBenefitTable({ includeSeries: false })` 之后调用）。
 *
 * 单独拆出来是为了让首屏只付「基线 + 逐条目 +1 档」的成本（约占 15%），
 * 把占 85% 的曲线留到用户真的要看折线图时再算。
 */
export function computeAffixBenefitSeriesForTable(
  input: AffixBenefitInput,
  table: Pick<AffixBenefitTable, 'baselineDamage' | 'rows'>,
): AffixBenefitSeries[] {
  return computeAffixBenefitSeries({
    ctx: input.ctx,
    baseCounts: input.baseCounts,
    basePanelDeltas: input.basePanelDeltas,
    baseExtraGains: input.baseExtraGains,
    entries: input.entries,
    baselineDamage: table.baselineDamage,
    rankedRows: table.rows,
    maxCurveRolls: Math.max(2, Math.round(input.maxCurveRolls ?? 10)),
    maxCurveSeries: Math.max(1, Math.round(input.maxCurveSeries ?? 6)),
  })
}

/**
 * 逐档收益曲线：对收益最高的若干条目，逐档累加并真实重算。
 * 第 0 档为基线（0%），第 n 档为「该条目累计 n 档」相对基线的收益率。
 *
 * **只画正收益条目**：`rankedRows` 里 `percentDelta <= 0` 的条目一律不进曲线。
 * 调用方按分组切好 `rankedRows` 就得到「组内对比」，本函数只负责「取正收益里的前 N 条」。
 */
function computeAffixBenefitSeries(input: {
  ctx: OptimalEvalContext
  baseCounts: AffixCounts
  basePanelDeltas?: AffixDeltaMap
  baseExtraGains?: ExtraBuffGain[]
  entries: AffixLibraryEntry[]
  baselineDamage: number
  rankedRows: AffixBenefitRow[]
  maxCurveRolls: number
  maxCurveSeries: number
}): AffixBenefitSeries[] {
  const { ctx, baseCounts, basePanelDeltas, baseExtraGains, baselineDamage, rankedRows } = input
  if (baselineDamage <= 0) return []
  const entryById = new Map(input.entries.map((entry) => [entry.id, entry]))
  const valuePerCount = affixValuePerCountFromEntries(input.entries)

  /** 算一条完整曲线（第 0 档 = 基线，第 n 档 = 这条累计 n 档） */
  const buildSeries = (row: AffixBenefitRow, entry: AffixLibraryEntry, index: number): AffixBenefitSeries => {
    const cumulativePercent: number[] = [0]
    const marginalPercent: number[] = [0]
    let prevDamage = baselineDamage
    for (let n = 1; n <= input.maxCurveRolls; n += 1) {
      const counts = bumpEntryCounts(baseCounts, entry, n)
      const deltas = bumpEntryDeltas(basePanelDeltas, entry, n)
      const gains = bumpEntryExtraGains(baseExtraGains, entry, n)
      const evaluated = evaluateAffixCounts(ctx, counts, deltas, valuePerCount, gains)
      const damage = metricOf(evaluated)
      cumulativePercent.push(((damage - baselineDamage) / baselineDamage) * 100)
      marginalPercent.push(prevDamage > 0 ? ((damage - prevDamage) / prevDamage) * 100 : 0)
      prevDamage = damage
    }
    return {
      entryId: entry.id,
      key: entry.id,
      label: entry.label,
      color: CURVE_COLORS[index % CURVE_COLORS.length]!,
      cumulativePercent,
      marginalPercent,
      cappedAt: cumulativePercent.map(() => false),
    }
  }

  // 画谁（2026-09-18 用户口径：**整条曲线都 ≤ 0 才排除**）：
  // - 正收益的照旧取前 N 条；
  // - `+1 档 ≤ 0` 的**不再一律排除**：只要在 `maxCurveRolls` 档内出现过正收益（阈值型收益 ——
  //   典型是"前段 0、越过某个阈值后暴涨"），就把它救回来，最多再 N 条；
  // - 整条都 ≤ 0 的（纯平线 / 下降线）仍然不画（画出来没信息量，还白占名额）。
  // 代价：本组条目都要算一遍曲线（组不大，可接受）；这也正是"50 档"的意义所在。
  const built: { row: AffixBenefitRow; series: AffixBenefitSeries }[] = []
  rankedRows.forEach((row, index) => {
    const entry = entryById.get(row.entryId)
    if (!entry) return
    built.push({ row, series: buildSeries(row, entry, index) })
  })
  const positive = built.filter((item) => item.row.percentDelta > 0).slice(0, input.maxCurveSeries)
  const rescued = built
    .filter((item) => !(item.row.percentDelta > 0) && item.series.cumulativePercent.some((v) => v > 0))
    .slice(0, input.maxCurveSeries)
  return [...positive, ...rescued].map((item, index) => ({
    ...item.series,
    color: CURVE_COLORS[index % CURVE_COLORS.length]!,
  }))
}

function currentRollsOfEntry(
  entry: AffixLibraryEntry,
  currentCounts: AffixCounts | undefined,
  currentMainStats: Partial<AffixDriveDiscMainStats> | undefined,
): number {
  const mainMatch = /^main:slot([456]):(.+)$/.exec(entry.id)
  if (mainMatch) {
    const key = mainMatch[1] === '4'
      ? 'slot4MainStat' : mainMatch[1] === '5' ? 'slot5MainStat' : 'slot6MainStat'
    return currentMainStats?.[key] === mainMatch[2] ? 1 : 0
  }
  if (entry.group === '2件套' || !currentCounts) return 0
  const field = panelFieldOfTarget(entry.target) ?? statKeyOfTarget(entry.target)
  if (!field || !Object.hasOwn(currentCounts, field)) return 0
  const statKey = field as keyof AffixCounts
  const count = Number(currentCounts[statKey] ?? 0)
  if (!Number.isFinite(count) || count <= 0) return 0
  const base = AFFIX_VALUE_PER_COUNT[statKey]
  if (!Number.isFinite(base) || base <= 0 || !Number.isFinite(entry.perRoll) || entry.perRoll <= 0) return count
  return count * (base / entry.perRoll)
}

interface CurrentEntryRemoval {
  /** 移除这些档数带来的总伤增量（当前总伤 − 移除后总伤） */
  damageDelta: number
  /** 移除这些档数后的总伤，作为当前词条收益率的统一分母 */
  damageAfterRemoval: number
}

/**
 * 当前已投入词条「最后一档」应移除的档数。
 *
 * 整数档取 1；非整数档取小数零头（如 2.5 档取 0.5），与当前词条曲线最后一段
 * （floor(total) → total）保持同一档位区间；不足一档时取全部当前档数。
 */
function lastCurrentRollStep(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0
  const fraction = total - Math.floor(total)
  return fraction > 1e-9 ? fraction : Math.min(1, total)
}

/**
 * 当前已投入词条移除 `removedRolls` 档后的总伤差与移除后总伤。
 *
 * 收益率分母统一用移除后总伤，与新增词条收益「增量 ÷ 基准（不含该档）」同口径。
 * - 传最后一档档数（整数 1 / 非整数零头）→ 「当前这一档」的单独收益；
 * - 传当前全部档数 → 「该词条当前总收益」。
 */
function currentEntryRemoval(
  entry: AffixLibraryEntry,
  removedRolls: number,
  ctx: OptimalEvalContext,
  baseCounts: AffixCounts,
  basePanelDeltas: AffixDeltaMap | undefined,
  valuePerCount: AffixValuePerCount,
  baseExtraGains: ExtraBuffGain[] | undefined,
  baselineDamage: number,
): CurrentEntryRemoval {
  if (isGainTarget(entry.target)) {
    return { damageDelta: 0, damageAfterRemoval: baselineDamage }
  }
  const field = panelFieldOfTarget(entry.target) ?? statKeyOfTarget(entry.target)
  if (!field) return { damageDelta: 0, damageAfterRemoval: baselineDamage }
  const withoutDeltas: AffixDeltaMap = { ...(basePanelDeltas ?? {}) }
  withoutDeltas[field] = (withoutDeltas[field] ?? 0) - removedRolls * entry.perRoll
  const damageAfterRemoval = metricOf(
    evaluateAffixCounts(ctx, baseCounts, withoutDeltas, valuePerCount, baseExtraGains),
  )
  return {
    damageDelta: baselineDamage - damageAfterRemoval,
    damageAfterRemoval,
  }
}

function addCurrentMainStatRemoval(
  removal: Record<string, number>,
  currentMainStats: Partial<AffixDriveDiscMainStats> | undefined,
  slotKey: keyof AffixDriveDiscMainStats,
  options: readonly { id: string; value: number }[],
): number {
  const id = currentMainStats?.[slotKey]
  const option = id ? options.find((item) => item.id === id) : undefined
  if (!option) return 0
  const field = option.id === 'externalAtkPercent'
    ? 'atkPercent'
    : option.id === 'externalHpPercent'
      ? 'hpPercent'
      : option.id === 'externalDefPercent'
        ? 'defPercent'
        : option.id
  removal[field] = (removal[field] ?? 0) - option.value
  return 1
}

function currentTotalAffixBenefit(
  input: AffixBenefitInput,
  ctx: OptimalEvalContext,
  baseCounts: AffixCounts,
  basePanelDeltas: AffixDeltaMap | undefined,
  valuePerCount: AffixValuePerCount,
  baseExtraGains: ExtraBuffGain[] | undefined,
  baselineDamage: number,
): AffixBenefitCurrentTotal {
  const removal: Record<string, number> = { ...(basePanelDeltas ?? {}) }
  let rolls = 0
  const counts = input.currentCounts
  if (counts) {
    for (const key of Object.keys(AFFIX_VALUE_PER_COUNT) as (keyof AffixCounts)[]) {
      const count = Number(counts[key] ?? 0)
      if (!Number.isFinite(count) || count <= 0) continue
      removal[key] = (removal[key] ?? 0) - count * AFFIX_VALUE_PER_COUNT[key]
      rolls += count
    }
  }
  const mainStatCount =
    addCurrentMainStatRemoval(removal, input.currentMainStats, 'slot4MainStat', DRIVE_DISC_SLOT_4_OPTIONS) +
    addCurrentMainStatRemoval(removal, input.currentMainStats, 'slot5MainStat', DRIVE_DISC_SLOT_5_OPTIONS) +
    addCurrentMainStatRemoval(removal, input.currentMainStats, 'slot6MainStat', DRIVE_DISC_SLOT_6_OPTIONS)
  if (rolls <= 0 && mainStatCount <= 0) {
    return { rolls: 0, mainStatCount: 0, damageDelta: 0, percentDelta: 0 }
  }
  const evaluated = evaluateAffixCounts(
    ctx,
    baseCounts,
    removal as AffixDeltaMap,
    valuePerCount,
    baseExtraGains,
  )
  const damageAfterRemoval = metricOf(evaluated)
  const damageDelta = baselineDamage - damageAfterRemoval
  return {
    rolls,
    mainStatCount,
    damageDelta,
    percentDelta: damageAfterRemoval > 0 ? (damageDelta / damageAfterRemoval) * 100 : 0,
  }
}

function bumpEntryCounts(
  counts: AffixCounts,
  _entry: AffixLibraryEntry,
  _step: number,
): AffixCounts {
  return counts
}

function bumpEntryDeltas(
  deltas: AffixDeltaMap | undefined,
  entry: AffixLibraryEntry,
  step: number,
): AffixDeltaMap | undefined {
  if (isGainTarget(entry.target)) return deltas
  const field = panelFieldOfTarget(entry.target) ?? statKeyOfTarget(entry.target)
  if (!field) return deltas
  const next: AffixDeltaMap = { ...deltas }
  next[field] = (next[field] ?? 0) + step * entry.perRoll
  return next
}

function bumpEntryExtraGains(
  gains: ExtraBuffGain[] | undefined,
  entry: AffixLibraryEntry,
  step: number,
): ExtraBuffGain[] | undefined {
  const id = `${AFFIX_GAIN_SOURCE_ID_PREFIX}${entry.id}`
  const others = (gains ?? []).filter((gain) => gain.id !== id)
  const added = extraGainFromLibraryEntry(entry, step)
  if (!added) return others.length ? others : gains
  return [...others, added]
}

/** 把「条目档数表」换算成求解器可直接使用的 (counts, panelDeltas, extraGains, valuePerCount) */
export function rollsToEvalInput(
  entries: AffixLibraryEntry[],
  rollsByEntryId: Record<string, number>,
  baseCounts: AffixCounts,
  basePanelDeltas?: AffixDeltaMap,
  baseExtraGains?: ExtraBuffGain[],
): {
  counts: AffixCounts
  panelDeltas: AffixDeltaMap | undefined
  extraGains: ExtraBuffGain[] | undefined
  valuePerCount: AffixValuePerCount
} {
  const input = entryRollsToEvalInput(entries, rollsByEntryId)
  const counts = { ...baseCounts }
  for (const key of Object.keys(input.counts) as (keyof AffixCounts)[]) {
    counts[key] = (counts[key] ?? 0) + (input.counts[key] ?? 0)
  }
  const extraGains = mergeExtraGains(baseExtraGains, input.extraGains)
  const deltaKeys = Object.keys(input.deltas) as (keyof typeof input.deltas)[]
  if (!deltaKeys.length) {
    return {
      counts,
      panelDeltas: basePanelDeltas,
      extraGains,
      valuePerCount: input.valuePerCount,
    }
  }
  const panelDeltas: AffixDeltaMap = { ...basePanelDeltas }
  for (const key of deltaKeys) {
    panelDeltas[key] = (panelDeltas[key] ?? 0) + (input.deltas[key] ?? 0)
  }
  return { counts, panelDeltas, extraGains, valuePerCount: input.valuePerCount }
}

function mergeExtraGains(
  base: ExtraBuffGain[] | undefined,
  added: ExtraBuffGain[],
): ExtraBuffGain[] | undefined {
  if (!added.length) return base?.length ? base : undefined
  if (!base?.length) return added
  const byId = new Map(base.map((gain) => [gain.id, gain]))
  for (const gain of added) byId.set(gain.id, gain)
  return [...byId.values()]
}
