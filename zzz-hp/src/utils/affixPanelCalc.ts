import type { BuffStatModifiers, DriveDiscBuffDoc } from '@/types/calculator'
import type { AffixCounts, AffixDriveDiscMainStats, PanelStats } from '@/types/calculatorPanel'
import { roundCalc, sameCalcValue } from './calcNumberFormat'
import { pairDamageBonus } from './discElementBonus'
import {
  normalizeAffixDriveDiscMainStats,
  createEmptyAffixCounts, hasCompleteAffixCounts, normalizeBlankAffixCounts,
} from '@/types/calculatorPanel'
import type { AgentBasePanel, WengineAdvancedStats } from '@/types/calculator'
import {
  AFFIX_DRIVE_DISC_SLOT_1_HP,
  AFFIX_DRIVE_DISC_SLOT_2_ATK,
  AFFIX_DRIVE_DISC_SLOT_3_DEF,
  collectAffixDriveDiscMainStatContribution,
  getInvalidAffixDriveDiscMainSlots,
  type AffixDriveDiscMainStatContribution,
} from '@/utils/affixDriveDiscConfig'
import {
  createEmptyAgentBasePanel,
  createEmptyBuffStatModifiers,
  createEmptyWengineAdvancedStats,
  mergeBuffStatModifiers,
  normalizeTwoPieceMods,
} from '@/utils/calculatorUi'

/** 每条副词条折算数值（可按版本调整） */
export { AFFIX_VALUE_PER_COUNT } from './driveDiscBuild'
import { AFFIX_VALUE_PER_COUNT, allPairIds, sumDiscs, discInputs, type DiscBuild } from './driveDiscBuild'

export interface AffixDriveDiscSelection {
  discBuild?: DiscBuild
  twoPieceDriveDiscId: string
  fourPieceDriveDiscId: string
}

export function firstPanelDifference(computed: PanelStats, saved: PanelStats) {
  return (Object.keys(computed) as (keyof PanelStats)[]).find(key => !sameCalcValue(computed[key], saved[key]))
}

export interface AffixPanelCalcInput {
  mainAgentElement?: string
  agentBase: AgentBasePanel
  wengineBaseAtk: number
  /** 音擎基础防御力。锋御音擎的基础属性为防御力，计入局内防御力基数 */
  wengineBaseDef?: number
  wengineAdvanced: WengineAdvancedStats
  affixCounts: AffixCounts
  driveDiscSelection: AffixDriveDiscSelection
  driveDiscMainStats: AffixDriveDiscMainStats
  driveDiscs: DriveDiscBuffDoc[]
}

function affixStatTotal(count: number, perCount: number) {
  const safeCount = Number.isFinite(count) ? count : 0
  return safeCount * perCount
}

export { roundCalc as roundPanelValue }

export function readTwoPieceExternalPercents(mods: BuffStatModifiers) {
  return {
    externalHpPercent: mods.externalHpPercent + mods.inCombatHpPercent,
    externalAtkPercent: mods.externalAtkPercent + mods.inCombatAtkPercent,
    externalDefPercent: mods.externalDefPercent + mods.inCombatDefPercent,
  }
}

export function collectAffixTwoPieceMods(
  driveDiscs: DriveDiscBuffDoc[],
  selection: AffixDriveDiscSelection,
  element?: string,
  legacyTotals = false,
): BuffStatModifiers {
  let total = createEmptyBuffStatModifiers()

  for (const id of allPairIds(selection.fourPieceDriveDiscId, selection.twoPieceDriveDiscId, selection.discBuild)) {
    const disc = driveDiscs.find(item => item.id === id)
    if (!disc) continue
    const mods = normalizeTwoPieceMods(disc.twoPieceMods)
    if (!legacyTotals) mods.dmgBonus = pairDamageBonus(disc, element)
    total = mergeBuffStatModifiers(total, mods)
  }
  return total
}

function sumExternalPercents(
  affixHpPercent: number,
  affixAtkPercent: number,
  affixDefPercent: number,
  wengineAdvanced: WengineAdvancedStats,
  twoPieceMods: BuffStatModifiers,
  mainStats: AffixDriveDiscMainStatContribution,
) {
  const twoPieceExternal = readTwoPieceExternalPercents(twoPieceMods)
  return {
    hpPercent:
      affixHpPercent +
      wengineAdvanced.externalHpPercent +
      twoPieceExternal.externalHpPercent +
      mainStats.externalHpPercent,
    atkPercent:
      affixAtkPercent +
      wengineAdvanced.externalAtkPercent +
      twoPieceExternal.externalAtkPercent +
      mainStats.externalAtkPercent,
    defPercent:
      affixDefPercent +
      wengineAdvanced.externalDefPercent +
      twoPieceExternal.externalDefPercent +
      mainStats.externalDefPercent,
  }
}

export type TeamSlotAffixPanelInput = {
  discBuild?: DiscBuild
  agentId?: string | null
  wengineId?: string | null
  twoPieceDriveDiscId?: string | null
  fourPieceDriveDiscId?: string | null
  affixCounts?: AffixCounts | null
  affixDriveDiscMainStats?: AffixDriveDiscMainStats | null
}

type TeamSlotPanelInput = {
  slot: TeamSlotAffixPanelInput
  agents: Array<{ id: string; basePanel: AgentBasePanel; element?: string }>
  wengines: Array<{
    id: string
    baseAtk: number
    baseDef?: number
    advancedStats?: WengineAdvancedStats
  }>
  driveDiscs: DriveDiscBuffDoc[]
  overrideAffix?: {
    affixCounts?: AffixCounts
    affixDriveDiscMainStats: AffixDriveDiscMainStats
  }
}

/** 按编队槽位自己的角色 / 音擎 / 2+4 / 词条算出局外。全队转模必须按来源槽位取这份面板。 */
export function computeExternalPanelFromTeamSlot(input: TeamSlotPanelInput): PanelStats {
  return computeExternalPanelFromAffixes(teamSlotAffixInput(input))
}

function teamSlotAffixInput(input: TeamSlotPanelInput): AffixPanelCalcInput {
  const { slot } = input
  const agent = slot.agentId ? input.agents.find((item) => item.id === slot.agentId) : undefined
  const wengineId = slot.wengineId
  const wengine =
    wengineId && wengineId !== 'none'
      ? input.wengines.find((item) => item.id === wengineId)
      : undefined
  return {
    mainAgentElement: agent?.element,
    agentBase: agent?.basePanel ?? createEmptyAgentBasePanel(),
    wengineBaseAtk: wengine?.baseAtk ?? 0,
    wengineBaseDef: wengine?.baseDef ?? 0,
    wengineAdvanced: wengine?.advancedStats ?? createEmptyWengineAdvancedStats(),
    affixCounts: {
      ...createEmptyAffixCounts(),
      ...(input.overrideAffix?.affixCounts ?? (slot.discBuild?.individual ? undefined : slot.affixCounts) ?? undefined),
    },
    driveDiscSelection: {
      discBuild: slot.discBuild,
      twoPieceDriveDiscId: slot.twoPieceDriveDiscId ?? 'none',
      fourPieceDriveDiscId: slot.fourPieceDriveDiscId ?? 'none',
    },
    driveDiscMainStats: normalizeAffixDriveDiscMainStats(
      input.overrideAffix?.affixDriveDiscMainStats ??
        (slot.discBuild?.individual ? discInputs(slot.discBuild.pieces) : slot.affixDriveDiscMainStats),
    ),
    driveDiscs: input.driveDiscs,
  }
}

/** 局外里不随词条数变化的部分。改词条时只再套 `applyAffixCountsToFixedParts`。 */
export type AffixExternalFixedParts = {
  hpFlat: number
  atkFlat: number
  defFlat: number
  agentHp: number
  atkBase: number
  agentDef: number
  fixedHpPercent: number
  fixedAtkPercent: number
  fixedDefPercent: number
  critRate: number
  critDmg: number
  dmgBonus: number
  reduceDefense: number
  penRate: number
  pen: number
  resPen: number
  mastery: number
  anomalyControl: number | null
  energyRegen: number | null
  impact: number | null
  attributeAnomalyCritRate: number
  attributeAnomalyCritDmg: number
  /** 子类专用暴击（可选：agentBase 不提供时按 0，由预设/驱动盘等来源单独补） */
  turbulenceCritRate?: number
  turbulenceCritDmg?: number
  radianceCritRate?: number
  radianceCritDmg?: number
  disorderCritRate?: number
  disorderCritDmg?: number
  attributeAnomalyDmgBonus: number
  directDmgMult: number
  attributeAnomalyMult: number
  disorderBaseMult: number
  anomalyDuration: number
  disorderCompMult: number
  turbulenceBaseMult: number
  turbulenceCompMult: number
  disorderDmgBonus: number
  turbulenceDmgBonus: number
  radianceMult: number
  radianceDmgBonus: number
  radianceResPen: number
  specialMult: number
}

export function buildAffixExternalFixedParts(
  input: Omit<AffixPanelCalcInput, 'affixCounts'>,
  legacyTotals = false,
): AffixExternalFixedParts {
  const agentBase = input.agentBase ?? createEmptyAgentBasePanel()
  const wengineAdvanced = input.wengineAdvanced ?? createEmptyWengineAdvancedStats()
  const twoPieceMods = collectAffixTwoPieceMods(input.driveDiscs, input.driveDiscSelection, input.mainAgentElement, legacyTotals)
  const build = input.driveDiscSelection.discBuild
  const individual = build?.individual ? sumDiscs(build.pieces, input.driveDiscMainStats) : null
  const sub = individual?.subs ?? createEmptyAffixCounts()
  const mainStats = individual?.stats ?? collectAffixDriveDiscMainStatContribution(input.driveDiscMainStats)
  const externalPercents = sumExternalPercents(sub.hpPercent, sub.atkPercent, sub.defPercent, wengineAdvanced, twoPieceMods, mainStats)
  return {
    hpFlat: individual ? sub.hpFlat : AFFIX_DRIVE_DISC_SLOT_1_HP,
    atkFlat: individual ? sub.atkFlat : AFFIX_DRIVE_DISC_SLOT_2_ATK,
    defFlat: individual ? sub.defFlat : AFFIX_DRIVE_DISC_SLOT_3_DEF,
    agentHp: agentBase.hp,
    atkBase: agentBase.atk + input.wengineBaseAtk,
    agentDef: agentBase.def + (input.wengineBaseDef ?? 0),
    fixedHpPercent: externalPercents.hpPercent,
    fixedAtkPercent: externalPercents.atkPercent,
    fixedDefPercent: externalPercents.defPercent,
    critRate: sub.critRate + agentBase.critRate + wengineAdvanced.critRate + twoPieceMods.critRate + mainStats.critRate,
    critDmg: sub.critDmg + agentBase.critDmg + wengineAdvanced.critDmg + twoPieceMods.critDmg + mainStats.critDmg,
    dmgBonus: agentBase.dmgBonus + twoPieceMods.dmgBonus + mainStats.dmgBonus,
    reduceDefense: twoPieceMods.reduceDefense,
    penRate: agentBase.penRate + wengineAdvanced.penRate + twoPieceMods.penRate + mainStats.penRate,
    pen: sub.pen + agentBase.pen,
    resPen: twoPieceMods.resPen,
    mastery: sub.mastery + agentBase.mastery + wengineAdvanced.mastery + twoPieceMods.mastery + mainStats.mastery,
    anomalyControl: agentBase.anomalyControl == null ? null :
      agentBase.anomalyControl *
        (1 +
          (wengineAdvanced.anomalyControlPercent +
            twoPieceMods.anomalyControlPercent +
            mainStats.anomalyControl) /
            100) +
      twoPieceMods.anomalyControl,
    energyRegen: agentBase.energyRegen == null ? null :
      agentBase.energyRegen *
        (1 +
          (wengineAdvanced.energyRegen + twoPieceMods.energyRegen + mainStats.energyRegen) / 100) +
      twoPieceMods.energyRegenFlat,
    impact: agentBase.impact == null || wengineAdvanced.impactPercent == null ? null :
      agentBase.impact * (1 + (mainStats.impact + twoPieceMods.impactPercent + wengineAdvanced.impactPercent) / 100),
    attributeAnomalyCritRate: agentBase.attributeAnomalyCritRate,
    // 子类专用暴击：agentBase 里没有 → 0（由预设/驱动盘等来源单独补）
    turbulenceCritRate: 0,
    turbulenceCritDmg: 0,
    radianceCritRate: 0,
    radianceCritDmg: 0,
    disorderCritRate: 0,
    disorderCritDmg: 0,
    attributeAnomalyCritDmg: agentBase.attributeAnomalyCritDmg,
    attributeAnomalyDmgBonus: agentBase.attributeAnomalyDmgBonus,
    directDmgMult: agentBase.directDmgMult,
    attributeAnomalyMult: agentBase.attributeAnomalyMult,
    disorderBaseMult: agentBase.disorderBaseMult,
    anomalyDuration: agentBase.anomalyDuration,
    disorderCompMult: agentBase.disorderCompMult,
    turbulenceBaseMult: agentBase.turbulenceBaseMult,
    turbulenceCompMult: agentBase.turbulenceCompMult,
    disorderDmgBonus: agentBase.disorderDmgBonus,
    turbulenceDmgBonus: agentBase.turbulenceDmgBonus,
    radianceMult: agentBase.radianceMult,
    radianceDmgBonus: agentBase.radianceDmgBonus,
    radianceResPen: agentBase.radianceResPen,
    specialMult: agentBase.specialMult,
  }
}

/**
 * 词条计数 → 局外面板。
 *
 * `valuePerCount` 可覆盖「每档值」：词条库里的条目各自带 `perRoll`，用户在界面改了
 * 每档数值就必须按新值算（历史缺陷：副词条这条路写死读 `AFFIX_VALUE_PER_COUNT`，
 * 界面改了每档、伤害却不变）。默认参数保证柱图等既有调用点行为完全不变。
 */
export function applyAffixCountsToFixedParts(
  parts: AffixExternalFixedParts,
  counts: AffixCounts,
  valuePerCount: Record<keyof AffixCounts, number> = AFFIX_VALUE_PER_COUNT,
): PanelStats {
  return projectAffixPanel(parts, counts, valuePerCount, roundCalc)
}

function projectAffixPanel(
  parts: AffixExternalFixedParts,
  counts: AffixCounts,
  valuePerCount: Record<keyof AffixCounts, number>,
  roundPanelValue: (value: number) => number,
): PanelStats {
  const hpPercent = parts.fixedHpPercent + affixStatTotal(counts.hpPercent, valuePerCount.hpPercent)
  const atkPercent =
    parts.fixedAtkPercent + affixStatTotal(counts.atkPercent, valuePerCount.atkPercent)
  const defPercent =
    parts.fixedDefPercent + affixStatTotal(counts.defPercent, valuePerCount.defPercent)
  return {
    hp: roundPanelValue(
      parts.agentHp * (1 + hpPercent / 100) +
        affixStatTotal(counts.hpFlat, valuePerCount.hpFlat) +
        parts.hpFlat,
    ),
    atk: roundPanelValue(
      parts.atkBase * (1 + atkPercent / 100) +
        affixStatTotal(counts.atkFlat, valuePerCount.atkFlat) +
        parts.atkFlat,
    ),
    def: roundPanelValue(
      parts.agentDef * (1 + defPercent / 100) +
        affixStatTotal(counts.defFlat, valuePerCount.defFlat) +
        parts.defFlat,
    ),
    critRate: roundPanelValue(
      parts.critRate + affixStatTotal(counts.critRate, valuePerCount.critRate),
    ),
    critDmg: roundPanelValue(
      parts.critDmg + affixStatTotal(counts.critDmg, valuePerCount.critDmg),
    ),
    sharpenCritDmgBonus: 0,
    dmgBonus: roundPanelValue(parts.dmgBonus),
    ignoreDefense: 0,
    reduceDefense: roundPanelValue(parts.reduceDefense),
    penRate: roundPanelValue(parts.penRate),
    pen: roundPanelValue(parts.pen + affixStatTotal(counts.pen, valuePerCount.pen)),
    resPen: roundPanelValue(parts.resPen),
    mastery: roundPanelValue(
      parts.mastery + affixStatTotal(counts.mastery, valuePerCount.mastery),
    ),
    // 异常掌控是**唯一保留整数**的属性（游戏口径：初始 × 百分比后**舍弃小数**，不是四舍五入）。
    // 其它属性使用计算器统一精度。这里必须 floor，否则小数会流进转模，
    // 算出 68.332 这种不可能的暴击率（2026-10-18 用户指出）。
    anomalyControl: parts.anomalyControl == null ? null : Math.floor(parts.anomalyControl),
    energyRegen: parts.energyRegen == null ? null : roundPanelValue(parts.energyRegen),
    impact: parts.impact == null ? null : roundPanelValue(parts.impact),
    attributeAnomalyCritRate: roundPanelValue(parts.attributeAnomalyCritRate),
    turbulenceCritRate: roundPanelValue(parts.turbulenceCritRate ?? 0),
    turbulenceCritDmg: roundPanelValue(parts.turbulenceCritDmg ?? 0),
    radianceCritRate: roundPanelValue(parts.radianceCritRate ?? 0),
    radianceCritDmg: roundPanelValue(parts.radianceCritDmg ?? 0),
    disorderCritRate: roundPanelValue(parts.disorderCritRate ?? 0),
    disorderCritDmg: roundPanelValue(parts.disorderCritDmg ?? 0),
    attributeAnomalyCritDmg: roundPanelValue(parts.attributeAnomalyCritDmg),
    attributeAnomalyDmgBonus: roundPanelValue(parts.attributeAnomalyDmgBonus),
    anomalyReleaseCritRate: 0,
    anomalyReleaseCritDmg: 0,
    anomalyReleaseMult: 0,
    anomalyReleaseDmgBonus: 0,
    directDmgMult: roundPanelValue(parts.directDmgMult),
    settlementDmgMult: 0,
    attributeAnomalyMult: roundPanelValue(parts.attributeAnomalyMult),
    disorderBaseMult: roundPanelValue(parts.disorderBaseMult),
    anomalyDuration: roundPanelValue(parts.anomalyDuration),
    disorderCompMult: roundPanelValue(parts.disorderCompMult),
    turbulenceBaseMult: roundPanelValue(parts.turbulenceBaseMult),
    turbulenceCompMult: roundPanelValue(parts.turbulenceCompMult),
    disorderDmgBonus: roundPanelValue(parts.disorderDmgBonus),
    turbulenceDmgBonus: roundPanelValue(parts.turbulenceDmgBonus),
    radianceMult: roundPanelValue(parts.radianceMult),
    radianceDmgBonus: roundPanelValue(parts.radianceDmgBonus),
    radianceResPen: roundPanelValue(parts.radianceResPen),
    specialMult: roundPanelValue(parts.specialMult),
    mutationCoeff: 0,
    directDmgMultFactor: 100,
    attributeAnomalyMultFactor: 100,
    anomalyReleaseMultFactor: 100,
    disorderBaseMultFactor: 100,
    turbulenceBaseMultFactor: 100,
    radianceMultFactor: 100,
    specialMultFactor: 100,
    mutationCoeffFactor: 100,
  }
}

export function computeExternalPanelFromAffixes(input: AffixPanelCalcInput): PanelStats {
  const { affixCounts, ...fixedInput } = input
  return applyAffixCountsToFixedParts(buildAffixExternalFixedParts(fixedInput), affixCounts)
}

// 旧方案把各套装增伤全部写进局外面板。必须用原始输入重放旧精度和现行精度，逐字段核对。
function legacyAffixPanelMatch(input: AffixPanelCalcInput, saved: PanelStats) {
  const legacy = buildAffixExternalFixedParts(input, true)
  // 旧版保存的是盘的主属性贡献，不是当前角色的总冲击力。
  const build = input.driveDiscSelection.discBuild
  const oldImpact = build?.individual ? sumDiscs(build.pieces, input.driveDiscMainStats).stats.impact
    : collectAffixDriveDiscMainStatContribution(input.driveDiscMainStats).impact
  for (const round of [roundCalc, (value: number) => roundCalc(value, 2)]) {
    const projected = projectAffixPanel(legacy, input.affixCounts, AFFIX_VALUE_PER_COUNT, round)
    if (!firstPanelDifference(projected, saved)) return 'complete'
    // 只有能按这一版配装还原的历史字段才参与核对。保留旧值，仅修正套装增伤。
    if (sameCalcValue(round(oldImpact), saved.impact)) projected.impact = saved.impact
    if (legacy.anomalyControl != null && sameCalcValue(round(legacy.anomalyControl), saved.anomalyControl)) {
      projected.anomalyControl = saved.anomalyControl
    }
    if (!firstPanelDifference(projected, saved)) return 'set-bonus-only'
  }
  return null
}

export function matchesLegacyAffixPanel(input: AffixPanelCalcInput, saved: PanelStats): boolean {
  return legacyAffixPanelMatch(input, saved) === 'complete'
}

/** 增伤只取决于角色、套装和主属性。无法整盘还原时只校正可确认的旧套装增伤。 */
function restoreLegacySetBonus(config: AffixPanelCalcInput, saved: PanelStats): PanelStats {
  const current = roundCalc(buildAffixExternalFixedParts(config).dmgBonus)
  if (sameCalcValue(saved.dmgBonus, current)) return saved
  const old = buildAffixExternalFixedParts(config, true).dmgBonus
  if (sameCalcValue(old, current)) return saved
  return sameCalcValue(saved.dmgBonus, roundCalc(old)) || sameCalcValue(saved.dmgBonus, roundCalc(old, 2))
    ? { ...saved, dmgBonus: current } : saved
}

/** 未装备与引用了不存在的装备必须分开处理。 */
export function hasAvailableWengine(id: string | null | undefined, wengines: readonly { id: string }[]) {
  return !id || id === 'none' || wengines.some(item => item.id === id)
}

export function hasAvailableAffixEquipment(slot: TeamSlotAffixPanelInput, wengines: readonly { id: string }[],
  driveDiscs: readonly { id: string }[]): boolean {
  return hasAvailableWengine(slot.wengineId, wengines) &&
    allPairIds(slot.fourPieceDriveDiscId ?? 'none', slot.twoPieceDriveDiscId ?? 'none', slot.discBuild)
      .every(id => driveDiscs.some(item => item.id === id))
}

/** 在读取副本时恢复精度。不从面板反推词条。 */
export function restoreAffixPanelPrecision(input: TeamSlotPanelInput, saved: PanelStats): PanelStats {
  const { slot, agents, wengines, driveDiscs, overrideAffix } = input
  if (!overrideAffix || getInvalidAffixDriveDiscMainSlots(overrideAffix.affixDriveDiscMainStats).length) return saved
  if (!agents.some(a => a.id === slot.agentId) || !hasAvailableAffixEquipment(slot, wengines, driveDiscs)) return saved
  const config = teamSlotAffixInput(input)
  const counts = overrideAffix.affixCounts && normalizeBlankAffixCounts(overrideAffix.affixCounts)
  if (!hasCompleteAffixCounts(counts)) return restoreLegacySetBonus(config, saved)
  config.affixCounts = counts
  const current = computeExternalPanelFromAffixes(config)
  if (!firstPanelDifference(current, saved)) return saved
  const match = legacyAffixPanelMatch(config, saved)
  if (match === 'complete') return current
  if (match === 'set-bonus-only' && !sameCalcValue(current.dmgBonus, saved.dmgBonus)) {
    return { ...saved, dmgBonus: current.dmgBonus }
  }
  return saved
}

/** 百分比词条折算所用的基础值：角色基础 + 音擎基础，不含任何词条。 */
export type AffixPercentBases = {
  hp: number
  atk: number
  def: number
}

/**
 * 在**已有局外面板**上叠加词条增量。
 *
 * 与 `applyAffixCountsToFixedParts` 的区别：那个函数把整份面板算出来（含角色 / 音擎 /
 * 驱动盘 / 主属性），这个函数假定面板已经由「角色配置」给好 —— 即
 * `slotPanels[agentId]` 中经 `resolveActivePanel` 解析出的那份激活面板 —— 只把词条那部分加在上面。
 *
 * 面板里已有的副词条**不参与扣减**：词条是「在面板上再加 N 条」，用户自行判断上限。
 * 驱动盘主属性、套装效果、音擎高级属性都已在面板里，此处不重复叠加。
 *
 * 百分比词条按基础值折算（与游戏口径、与 `applyAffixCountsToFixedParts` 一致）：
 * 大攻击 +3%/条 的增量是 `(角色基础攻 + 音擎基础攻) × 3%`，而不是面板攻击 × 3%。
 *
 * `valuePerCount` 可覆盖「每档值」：用户在词条库改了每档，界面显示 4% 就必须按 4% 算，
 * 不能又回落到写死的常量表。省略时用常量表（改造前行为）。
 */
export function applyAffixCountsOntoExternalPanel(
  base: PanelStats,
  counts: AffixCounts,
  bases: AffixPercentBases,
  valuePerCount: Record<keyof AffixCounts, number> = AFFIX_VALUE_PER_COUNT,
): PanelStats {
  const hpPercent = affixStatTotal(counts.hpPercent, valuePerCount.hpPercent)
  const atkPercent = affixStatTotal(counts.atkPercent, valuePerCount.atkPercent)
  const defPercent = affixStatTotal(counts.defPercent, valuePerCount.defPercent)
  return {
    ...base,
    hp: roundCalc(
      base.hp +
        (bases.hp * hpPercent) / 100 +
        affixStatTotal(counts.hpFlat, valuePerCount.hpFlat),
    ),
    atk: roundCalc(
      base.atk +
        (bases.atk * atkPercent) / 100 +
        affixStatTotal(counts.atkFlat, valuePerCount.atkFlat),
    ),
    def: roundCalc(
      base.def +
        (bases.def * defPercent) / 100 +
        affixStatTotal(counts.defFlat, valuePerCount.defFlat),
    ),
    critRate: roundCalc(
      base.critRate + affixStatTotal(counts.critRate, valuePerCount.critRate),
    ),
    critDmg: roundCalc(
      base.critDmg + affixStatTotal(counts.critDmg, valuePerCount.critDmg),
    ),
    pen: roundCalc(base.pen + affixStatTotal(counts.pen, valuePerCount.pen)),
    mastery: roundCalc(
      base.mastery + affixStatTotal(counts.mastery, valuePerCount.mastery),
    ),
  }
}

export const AFFIX_COUNT_FIELDS: {
  key: keyof AffixCounts
  label: string
  unitLabel: string
  perCount: number
}[] = [
  { key: 'hpFlat', label: '生命值', unitLabel: '条', perCount: AFFIX_VALUE_PER_COUNT.hpFlat },
  {
    key: 'hpPercent',
    label: '局外大生命',
    unitLabel: '条',
    perCount: AFFIX_VALUE_PER_COUNT.hpPercent,
  },
  { key: 'atkFlat', label: '攻击力', unitLabel: '条', perCount: AFFIX_VALUE_PER_COUNT.atkFlat },
  {
    key: 'atkPercent',
    label: '局外大攻击',
    unitLabel: '条',
    perCount: AFFIX_VALUE_PER_COUNT.atkPercent,
  },
  { key: 'defFlat', label: '防御力', unitLabel: '条', perCount: AFFIX_VALUE_PER_COUNT.defFlat },
  {
    key: 'defPercent',
    label: '局外大防御',
    unitLabel: '条',
    perCount: AFFIX_VALUE_PER_COUNT.defPercent,
  },
  { key: 'pen', label: '穿透值', unitLabel: '条', perCount: AFFIX_VALUE_PER_COUNT.pen },
  { key: 'critRate', label: '暴击', unitLabel: '条', perCount: AFFIX_VALUE_PER_COUNT.critRate },
  { key: 'critDmg', label: '爆伤', unitLabel: '条', perCount: AFFIX_VALUE_PER_COUNT.critDmg },
  { key: 'mastery', label: '精通', unitLabel: '条', perCount: AFFIX_VALUE_PER_COUNT.mastery },
]
