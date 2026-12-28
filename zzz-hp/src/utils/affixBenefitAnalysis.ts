import type { AffixCounts } from '@/types/calculatorPanel'
import {
  AFFIX_PRESET_DEFAULT_GROUP,
  affixValuePerCountFromEntries,
  entryRollsToEvalInput,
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
  type BenefitCurveSeries,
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
  /** 当前已投入的最后一档（第 N 档）单独带来的总伤增量（相对移除这一档） */
  currentDamageDelta: number
  /** 当前这一档的单独收益率（%） */
  currentPercentDelta: number
  /** 当前这一档的整表相对权重 */
  currentWeight: number
  /** 当前已投入的全部档数合计带来的总伤增量（相对移除这些词条） */
  currentTotalDamageDelta: number
  /** 当前已投入全部档数的合计收益率（%） */
  currentTotalPercentDelta: number
  /** 当前已投入全部档数的整表相对权重 */
  currentTotalWeight: number
  /** 是否因上限不可再加。**预留字段：当前一律 `false`**（收益表暂不判上限） */
  capped: boolean
  /** 上限提示。**预留字段：当前不产出** */
  note?: string
}

export interface AffixBenefitSeries extends BenefitCurveSeries {
  entryId: string
}

export interface AffixBenefitCurrentTotal {
  /** 当前已投入的副词条合计档数（不含 4/5/6 主属性） */
  rolls: number
  /** 参与合计的主属性项数（4/5/6 号位各至多 1 项） */
  mainStatCount: number
  /** 当前全部词条合计带来的总伤增量（相对移除全部当前词条与主属性） */
  damageDelta: number
  /** 当前全部词条合计的收益率（%） */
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

/** 表格的当前贡献以当前总伤为分母，新增、累计和边际提升以各自的起点为分母。 */
function compareDamage(before: number, after: number, relativeTo: 'before' | 'after') {
  const damageDelta = after - before
  const base = relativeTo === 'before' ? before : after
  return { damageDelta, percentDelta: base > 0 ? (damageDelta / base) * 100 : 0 }
}

function benefitEvaluator(input: AffixBenefitInput) {
  const { ctx, baseCounts, basePanelDeltas, baseExtraGains } = input
  const valuePerCount = affixValuePerCountFromEntries(input.entries)
  const damage = (deltas = basePanelDeltas) =>
    evaluateAffixCounts(ctx, baseCounts, deltas, valuePerCount, baseExtraGains).grandTotal

  function changedDamage(entry: AffixLibraryEntry, rolls: number): number {
    if (rolls > 0) {
      const added = rollsToEvalInput([entry], { [entry.id]: rolls }, baseCounts, basePanelDeltas, baseExtraGains)
      return evaluateAffixCounts(ctx, added.counts, added.panelDeltas, added.valuePerCount, added.extraGains).grandTotal
    }
    // 现有投入已包含在角色面板中。只扣实际面板字段，不向新增接口传负档数。
    const field = panelFieldOfTarget(entry.target) ?? statKeyOfTarget(entry.target)
    if (!field || !rolls) return damage()
    return damage({ ...basePanelDeltas, [field]: (basePanelDeltas?.[field] ?? 0) + rolls * entry.perRoll })
  }
  return { damage, changedDamage }
}

function benefitCurve(
  entry: AffixLibraryEntry,
  endRoll: number,
  startDamage: number,
  damageAt: (roll: number) => number,
  current: boolean,
): AffixBenefitSeries {
  const cumulativePercent = [0]
  const marginalPercent = [0]
  const cappedAt = [false]
  let previous = startDamage
  for (let step = 1; step <= Math.ceil(endRoll); step++) {
    const roll = Math.min(step, endRoll)
    const damage = damageAt(roll)
    cumulativePercent.push(compareDamage(startDamage, damage, 'before').percentDelta)
    marginalPercent.push(compareDamage(previous, damage, 'before').percentDelta)
    cappedAt.push(current && roll === endRoll)
    previous = damage
  }
  return {
    entryId: entry.id, key: entry.id, label: entry.label, color: '',
    cumulativePercent, marginalPercent, cappedAt,
    ...(current ? { endRoll } : {}),
  }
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
  const { entries } = input
  const step = Math.max(1, Math.round(input.rollsPerStep ?? 1))
  const { damage, changedDamage } = benefitEvaluator(input)
  const baselineDamage = damage()

  const rows: AffixBenefitRow[] = []
  // 临时条目（`group` 为空）不进收益表（2026-09-16 口径：空组属于临时条目，不算正式条目）
  for (const entry of entries) {
    if (!entry.group) continue
    const added = compareDamage(baselineDamage, changedDamage(entry, step), 'before')
    const currentRolls = currentRollsOfEntry(entry, input.currentCounts, input.currentMainStats)
    const contribution = (removed: number) => compareDamage(
      removed > 0 ? changedDamage(entry, -removed) : baselineDamage, baselineDamage, 'after',
    )
    const single = contribution(Math.min(1, currentRolls))
    const total = currentRolls <= 1 ? single : contribution(currentRolls)
    rows.push({
      entryId: entry.id,
      label: entry.label,
      target: entry.target,
      perRoll: entry.perRoll,
      ...added,
      weight: 0,
      currentRolls,
      currentDamageDelta: single.damageDelta,
      currentPercentDelta: single.percentDelta,
      currentWeight: 0,
      currentTotalDamageDelta: total.damageDelta,
      currentTotalPercentDelta: total.percentDelta,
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
    : computeAffixBenefitSeriesForTable(input, { baselineDamage, rows })
  return {
    baselineDamage,
    rows,
    evaluatedCount: entries.length,
    series,
    currentTotal: currentTotalAffixBenefit(input, baselineDamage, damage),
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
  const { changedDamage } = benefitEvaluator(input)
  const entryById = new Map(input.entries.map(entry => [entry.id, entry]))
  const maxCurveSeries = Math.max(1, Math.round(input.maxCurveSeries ?? 6))
  const candidates = table.rows
    .filter((row) => row.currentRolls > 0 && row.currentTotalDamageDelta > 0)
    .sort((a, b) => b.currentTotalPercentDelta - a.currentTotalPercentDelta)
    .slice(0, maxCurveSeries)
  const curves: AffixBenefitSeries[] = []
  for (const row of candidates) {
    const entry = entryById.get(row.entryId)
    if (!entry || isGainTarget(entry.target)) continue
    const total = row.currentRolls
    const damageAt = (held: number) => changedDamage(entry, held - total)
    const series = benefitCurve(entry, total, damageAt(0), damageAt, true)
    series.color = CURVE_COLORS[curves.length % CURVE_COLORS.length]!
    curves.push(series)
  }
  return curves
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
  const { baselineDamage, rows: rankedRows } = table
  if (baselineDamage <= 0) return []
  const maxCurveRolls = Math.max(2, Math.round(input.maxCurveRolls ?? 10))
  const maxCurveSeries = Math.max(1, Math.round(input.maxCurveSeries ?? 6))
  const entryById = new Map(input.entries.map(entry => [entry.id, entry]))
  const { changedDamage } = benefitEvaluator(input)

  // 画谁（2026-09-18 用户口径：**整条曲线都 ≤ 0 才排除**）：
  // - 正收益的照旧取前 N 条；
  // - `+1 档 ≤ 0` 的**不再一律排除**：只要在 `maxCurveRolls` 档内出现过正收益（阈值型收益 ——
  //   典型是"前段 0、越过某个阈值后暴涨"），就把它救回来，最多再 N 条；
  // - 整条都 ≤ 0 的（纯平线 / 下降线）仍然不画（画出来没信息量，还白占名额）。
  // 代价：本组条目都要算一遍曲线（组不大，可接受）；这也正是"50 档"的意义所在。
  const built: { row: AffixBenefitRow; series: AffixBenefitSeries }[] = []
  for (const row of rankedRows) {
    const entry = entryById.get(row.entryId)
    if (!entry) continue
    const series = benefitCurve(entry, maxCurveRolls, baselineDamage, n => changedDamage(entry, n), false)
    built.push({ row, series })
  }
  const positive = built.filter((item) => item.row.percentDelta > 0).slice(0, maxCurveSeries)
  const rescued = built
    .filter((item) => !(item.row.percentDelta > 0) && item.series.cumulativePercent.some((v) => v > 0))
    .slice(0, maxCurveSeries)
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
  // 只有副词条能按同一面板字段折算。假设的主属性和套装没有实际装备记录。
  if (entry.group !== AFFIX_PRESET_DEFAULT_GROUP || !currentCounts) return 0
  const field = panelFieldOfTarget(entry.target) ?? statKeyOfTarget(entry.target)
  if (!field || !Object.hasOwn(currentCounts, field)) return 0
  const statKey = field as keyof AffixCounts
  const count = Number(currentCounts[statKey] ?? 0)
  if (!Number.isFinite(count) || count <= 0) return 0
  const base = AFFIX_VALUE_PER_COUNT[statKey]
  if (!Number.isFinite(base) || base <= 0 || !Number.isFinite(entry.perRoll) || entry.perRoll <= 0) return 0
  const rolls = count * base / entry.perRoll
  // 浮点除法的尾差不能把整数档拆出一个额外的曲线末点。
  const nearest = Math.round(rolls)
  return Math.abs(rolls - nearest) <= Number.EPSILON * rolls * 2 ? nearest : rolls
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
  baselineDamage: number,
  damage: (deltas: AffixDeltaMap) => number,
): AffixBenefitCurrentTotal {
  const removal: Record<string, number> = { ...(input.basePanelDeltas ?? {}) }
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
  return { rolls, mainStatCount, ...compareDamage(damage(removal), baselineDamage, 'after') }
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
