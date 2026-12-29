<script setup lang="ts">
import { bindPanelBuffSelections } from '@/utils/panelBuffCalc'
import GearLayout from './GearLayout.vue'
import GearFlowWeights from './GearFlowWeights.vue'
import GearLimits from './GearLimits.vue'
import SolverLimitBadge from '@/components/calculator/SolverLimitBadge.vue'
import { rollLimitScope, solverLimitSharing } from '@/components/calculator/solverHelp'
import GearDisclosure from './GearDisclosure.vue'
import GearOutcome from './GearOutcome.vue'
import GearAllocationTable from './GearAllocationTable.vue'
import { visibleAttributeWarnings } from '@/components/calculator/attributeNotices'
import ArcadeLayer from './ArcadeLayer.vue'
import ArcadeIcon from './ArcadeIcon.vue'
import DiscSetText from './DiscSetText.vue'
import { discChoiceStyle } from '@/components/calculator/discDisplay'
import type { CalculatorWorkspace } from './calculatorWorkspace'
import '@/assets/calculatorGear.css'
import { resourceRecoveryRows } from '@/utils/calculatorUi'
import AttributeLimitEditor from './AttributeLimitEditor.vue'
import { resolveAnalysisLibrary } from '@/utils/analysisLibrary'
import AffixLibraryModal from './AffixLibraryModal.vue'
import InventorySolver from './InventorySolver.vue'
import TheoryResultActions from './TheoryResultActions.vue'
import type { PrepareTheory, TheorySelection } from '@/utils/theoryEquipment'
import type {InventoryBridge} from '@/utils/inventoryOptimizer'
import {
  additionalPairs, hypotheticalDiscBuild, canonicalMainStats, isDiscElement, trialMainStats,
  FIFTH_TRIAL_OPTIONS as DRIVE_DISC_SLOT_5_OPTIONS,
  type FifthChoice, type TrialMainStats,
} from '@/utils/driveDiscBuild'
import { attributeLimitEventIssue, attributeLimitEvents, attributeWarnings, compareAttributes, unsatisfiedLoadoutReason, withConstraintEvents,
  type AffixAttributeLimit, type AttributeComparison } from '@/utils/affixAttributeLimits'
import { checkRollLimits, type AffixRollLimit, type RollLimitEditorState } from '@/utils/affixRollLimits'
import { prepareFlowObjective, type AffixFlow } from '@/utils/affixFlowObjective'
import LoadoutOverview from './LoadoutOverview.vue'
import LoadoutChanges from './LoadoutChanges.vue'
import { shallowRef } from 'vue'
import { theoryModeNames, type TheoryMode, loadoutProblem, checkTheoryBudget, checkedSubstatRules, solveReallocation, solveTheoryLoadout } from '@/utils/theoryLoadout'
import { ADDITIONAL_DAMAGE_LABEL } from '@shared/skillDefinition.js'
import { createBuffCalculationRuntime, evaluateFlowHitMaps, type BuffCalculationRuntime } from '@/utils/skillFlowCalculation'
import {
  computed,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  provide,
  reactive,
  ref,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { affixLibrarySessionKey, createAffixLibrarySession } from '@/composables/useAffixLibrarySession'
import {
  PANEL_QUERY_KEYS,
  readSingleQueryValue,
  buildQueryWithValues,
} from '@/utils/panelUrlState'
import { type ExtraBuffGain } from '@/types/extraBuff'
import BenefitCurvePanel from '@/components/calculator/BenefitCurvePanel.vue'
import OptimalDamageBarChart from '@/components/calculator/OptimalDamageBarChart.vue'
import IkModalShell from '@/components/common/IkModalShell.vue'
import AffixBenefitTable from '@/components/calculator/AffixBenefitTable.vue'
import InfoTip from '@/components/common/InfoTip.vue'
import AffixAllocationResult from '@/components/calculator/AffixAllocationResult.vue'
import AffixSearchAdvancedModal from '@/components/calculator/AffixSearchAdvancedModal.vue'
import type { TeamSlot } from '@/components/calculator/DamageCalcPage.vue'
import type { AgentPanelSources } from '@/types/damageCalcHistory'
import { resolveActivePanelSourceKind } from '@/utils/agentPanelSources'
import { restoreImportedConvertForDisplay, restoreAffixDerivedConvertForDisplay } from '@/utils/panelImportConvertBaked'
import type {
  AgentBuffDoc,
  AnomalyDamageSubKind,
  BangbooBuffDoc,
  DriveDiscBuffDoc,
  WengineBuffDoc,
} from '@/types/calculator'
import {
  createEmptyAffixDriveDiscMainStats,
  normalizeAffixDriveDiscMainStats,
  createEmptyAffixCounts,
  fillPanelStatsDefaults,
  isPlaceholderExternalPanel,
  type AffixCounts,
  type DriveDiscSlot4StatId,
  type DriveDiscSlot6StatId,
  type PanelStats,
} from '@/types/calculatorPanel'
import {
  DRIVE_DISC_SLOT_4_OPTIONS,
  DRIVE_DISC_SLOT_6_OPTIONS,
} from '@/utils/affixDriveDiscConfig'
import { computeExternalPanelFromAffixes } from '@/utils/affixPanelCalc'
import {
  createEmptyBuffStatModifiers,
  createEmptyRefinementMods,
} from '@/utils/calculatorUi'
import type { DamageCalcResult } from '@/utils/damageCalc'
import { type DamageEnemyInput } from '@/utils/enemyResistance'
import { ANOMALY_CONSTRAINTS, BENEFIT_CURVE_MAX_ADDED, DIRECT_CONSTRAINTS, buildOptimalEvalContext, canReuseDirectSweepStructure, computeBenefitCurves, computeDiffAnalysis, computeEventAffixImpact, evaluateAffixCounts, evaluateAffixCountsForSweep, clearAffixEvalCache, buildDirectAffixCounts, buildAnomalyAffixCounts, flatStatLabel, outPercentLabel, outPercentFromAffixCounts, sweepAnomalyDamageAsync, sweepDirectDamageAsync, validateAnomalyAlloc, validateDirectAlloc, type AnomalyAllocState, type AnomalySweepPoint, type DirectAllocState, type DirectSweepPoint, type OptimalDamageKind, type OptimalEventAffixImpact, type OptimalEventDamageLine, yieldToMain } from '@/utils/optimalAffixAlloc'

import EquipPickerModal from '@/components/calculator/EquipPickerModal.vue'


import {
  DAMAGE_EVENT_CRIT_MODE_OPTIONS,
  DAMAGE_EVENT_KIND_OPTIONS,
  eventNeedsAnomalyProducer,
} from '@/utils/damageEvent'
import { buildGenericPanelSkillContext } from '@/utils/resolvedHit'
import type { SkillTalentLevels } from '@/utils/skillTalentLevels'
import { buildSkillFlowPageSignature, formatAffixCountsSummary, type SkillFlowDisplayOption, type SkillFlowPanelOption, type SkillFlowPanelOptions } from '@/utils/skillFlowPanelSource'
import { buildHitEvalFingerprint } from '@/utils/hitEvalCache'


import {
  computeAffixBenefitSeriesForTable,
  computeAffixBenefitTable,
  computeCurrentAffixBenefitSeriesForTable,
  type AffixBenefitRow,
  type AffixBenefitSeries,
  type AffixBenefitTable as AffixBenefitTableData,
} from '@/utils/affixBenefitAnalysis'
import {
  activeAffixLibrarySet,
  affixValuePerCountFromEntries,






  activateAffixLibrarySet,







  type AffixLibraryEntry,

} from '@/utils/affixLibrary'
import {
  buildAllocationRows,
  formatAffixRollsSummary,
  solveOptimalAffixAllocationAsync,
  AFFIX_SEARCH_PRESET_LABELS,
  resolveAffixSearchParams,
  type AffixOptimizerProgress,
  type AffixOptimizerResult,
  type AffixSearchParams,
} from '@/utils/affixOptimizer'
import {
  SEARCH_PRESET_ORDER,
  isAffixSearchPresetId,
  effectiveAffixSearchParams,
  loadAffixSearchSettings,
  saveAffixSearchSettings,
  type AffixSearchSettings,
} from '@/utils/affixSearchSettings'
import { formatCalcDecimal, roundCalc } from '@/utils/calcNumberFormat'
import { formatStat as formatPanelShowcaseStat, summarizeDiscAffixes, withBaseSharpenForDisplay } from '@/utils/teamPanelPreview'
import {
  clampGameExtraCost,
  loadGameAffixRulesSettings,
  saveGameAffixRulesSettings,
} from '@/utils/gameAffixRules'

const MB_PROFESSION = '命破'
const FENGYU_PROFESSION = '锋御'

const props = defineProps<{
  workspace?: CalculatorWorkspace
  flowCalculationRuntime?: BuffCalculationRuntime
  teamSlots: TeamSlot[]
  agents: AgentBuffDoc[]
  wengines: WengineBuffDoc[]
  bangboos: BangbooBuffDoc[]
  driveDiscs: DriveDiscBuffDoc[]
  selectedBangbooId: string
  bangbooRefine: number
  /** 计算页正在编辑的编队槽位；局外面板 / 最优分配跟这个人走 */
  editedSlotIndex?: number
  active?: boolean
  flowGeneration?: number
  inventoryBridge?: InventoryBridge
  prepareTheory?: PrepareTheory
  optimizerFlows?: { id: string; name: string; current: boolean; resolve: () => Pick<AffixFlow, 'hits' | 'problem'> }[]
  damageKind?: import('@/utils/optimalAffixAlloc').OptimalDamageKind
  anomalySubKind?: AnomalyDamageSubKind
  /** 页级异常强度提供者（第一击 power）；与逐 hit 字段并存时优先 hit */
  triggerAnomalyAgentId?: string | null
  /** 已解析的激活面板（每人一份）：本模块只拿面板本身，不问它是哪一份来源 */
  activeSlotPanels?: Record<string, PanelStats>
  /** 原始来源记录：只为读「词条导入」那一路的 4/5/6 主属性（柱体上限规则） */
  slotPanels?: Record<string, AgentPanelSources>
  buffSelection?: import('@/utils/panelBuffCalc').BuffSelectionState | null
  slotBuffSelections?: import('@/utils/panelBuffCalc').MultiSlotBuffSelection | null
  staggerPhase?: import('@/types/calculator').StaggerPhase
  hits?: import('@/utils/resolvedHit').ResolvedHit[]
  environmentBuffs?: import('@/utils/environmentBuffCalc').EnvironmentBuffEntry[]
  /**
   * 招式流程「用哪份面板」的覆盖值（三选项的 ②③）。
   *
   * 本模块的招式流程映射优先用它；为 null 时按「角色配置的激活面板 → 柱体推导」取值
   * （由页级运行期统一提供）。
   */
  skillFlowMainExternalOverride?: PanelStats | null
  /**
   * 招式流程选 ②③ 时，该次分配的 `gain:` extraGains。
   * ① 或回落配置面板时为空。页级额外 Buff 仍走 v-model extraGains。
   */
  skillFlowSourceExtraGains?: ExtraBuffGain[] | null
  /** 技能等级转模来源：按角色 id 的五大类技能等级 */
  skillTalentLevelsByAgent?: Record<string, Partial<SkillTalentLevels> | null>
}>()

const extraGains = defineModel<ExtraBuffGain[]>('extraGains', { default: () => [] })

const emit = defineEmits<{
  'open-import': [index: number]
  'update:hitDamages': [value: Record<string, number>]
  'update:hitCalcResults': [value: Record<string, DamageCalcResult>]
  /** 上报「最优分配 / 当前柱」两个来源的当前编辑角色局外面板与摘要，供招式流程三选项使用 */
  'update:panelSourceOptions': [
    value: SkillFlowPanelOptions,
  ]
  /** 面板展示专用通道：上报「最优分配 / 当前柱」的局外 + 局内，供招式流程区「查看面板」展示 */
  'update:displayPanelSources': [
    value: Partial<Record<'allocation' | 'sweep', SkillFlowDisplayOption | null>>,
  ]
}>()

const emptyBangboo: BangbooBuffDoc = {
  id: 'none',
  name: '未选择',
  avatar_image: null,
  effects: [],
  refinementEffects: createEmptyRefinementMods().map(() => []),
  fixedMods: createEmptyBuffStatModifiers(),
  refinementMods: createEmptyRefinementMods(),
}

type DetailTab = 'diff' | 'process' | 'curve'
type AnomalyMetric = 'attributeAnomaly' | 'disorder' | 'turbulence' | 'anomalyRelease' | 'radiance' | 'additionalDamage'
type CurveMode = 'cumulative' | 'marginal'

/** 本模块需手动选择直伤/异常；未选时只展示模式入口。默认跟随招式流程的首个伤害类型 */
const sweepDamageKind = ref<OptimalDamageKind | null>(null)

/**
 * 扫掠柱图的**面板来源**（2026-10-05 用户口径，只作用于扫掠柱图，不影响其它链路）：
 * - `imported`（默认）：现行链路 —— 基准 = 导入的激活局外面板，词条叠加其上；
 * - `initial`：**初始面板** —— 主 C 基准用全 0 空面板（没有导入贡献），
 *   柱图数值 = 角色基础属性 + 音擎 + 当前 456 主属性 + 扫掠词条本身；
 *   队友沿用各自激活的面板。
 */
const sweepPanelSource = ref<'imported' | 'initial'>('imported')


watch(
  () => props.damageKind,
  (kind) => {
    if (kind === 'direct' || kind === 'anomaly') sweepDamageKind.value = kind
  },
  { immediate: true },
)
const anomalySubKind = computed(() => props.anomalySubKind ?? 'attributeAnomaly')
/** KeepAlive 停用后仍会收到 props 变更；用 activated 门闩短路昂贵计算 */
const keptAliveActive = ref(true)
onActivated(() => {
  keptAliveActive.value = true
})
onDeactivated(() => {
  keptAliveActive.value = false
})
const isSectionActive = computed(() => props.active !== false && keptAliveActive.value)
const enemyInput = defineModel<DamageEnemyInput>('enemyInput', { required: true })

function setDamageKind(kind: OptimalDamageKind) {
  if (sweepDamageKind.value === kind) return
  sweepDamageKind.value = kind
}

const directAlloc = reactive<DirectAllocState>({
  flatStat: 0,
  hpFlat: 0,
  atkPercent: 0,
  pen: 0,
  mastery: 0,
  critRate: 0,
  totalRolls: 0,
})

const anomalyAlloc = reactive<AnomalyAllocState>({
  flatStat: 0,
  pen: 0,
  totalRolls: 0,
})

const selectedIndex = ref<number | null>(null)
/** 记录选中柱体对应的扫掠分配，调整小词条后尽量保持同一分配 */
const selectedSweepKey = ref<{ outPercent: number; secondary: number } | null>(null)
const detailTab = ref<DetailTab>('diff')
const anomalyChartMetric = ref<AnomalyMetric>('attributeAnomaly')
const curveMode = ref<CurveMode>('cumulative')
/** 扫掠模式收益曲线的收起态（2026-10-01 用户要求）：曲线区可折叠，标题行保留文字入口 */
const curveFolded = ref(false)
/** 异常模式三张图共享的悬停索引，实现联动 */
const anomalyHoverIndex = ref<number | null>(null)

const mainSlotIndex = computed(() => {
  const index = props.editedSlotIndex
  if (index != null && index >= 0 && index < props.teamSlots.length) return index
  return 0
})

const mainSlot = computed(() => props.teamSlots[mainSlotIndex.value]!)

/**
 * 词条分配（新功能，主）与手动扫掠柱图（旧功能，次要）二选一。
 * 两者各有独立的输入与子页签（收益曲线 / 计算过程）。
 *
 * 定义在 `driveDiscMainStats` 之前：`activeDriveDiscMainStats` / `evalCtx` 依赖它，
 * 而它们在 setup 中靠后声明（computed 惰性求值，定义顺序必须先于引用）。
 */
/**
 * 模式与 URL `?mode=sweep` 双向同步（2026-10-05 用户要求：刷新/分享不丢状态）。
 * 约定沿用 mode-panel-url-state.md：缺省不写进 URL（allocation 时不带 mode），
 * 写入用 replace（不堆历史），并监听 query 反向同步（前进后退/手改地址）。
 * query 键复用 `PANEL_QUERY_KEYS.mode`：与危局等面板同一键名，但路由不同不会冲突。
 */
const route = useRoute()
const router = useRouter()

const SWEEP_MODE_VALUE = 'sweep'
const sectionMode = ref<'allocation' | 'sweep'>(readSectionModeFromQuery())

const analysisTabs = [
  { id: 'benefits', name: '词条收益', hint: '比较增加同样档数时，每个词条对当前流程的提升。' },
  { id: 'trial', name: '配装试算', hint: '手动换主属性和两件套，保留原副词条。整张盘置换请到角色导入的「逐盘录入」。' },
  { id: 'solve', name: '最优求解', hint: '从理论词条或已有库存中寻找符合限制的配装。' },
  { id: 'sweep', name: '词条配比分析', hint: '扫掠柱图 · 比较两个维度的不同配比，点选柱子查看计算详情。' },
] as const
type AnalysisTab = typeof analysisTabs[number]['id']
// 经典版顺序不变，1E 将手动试算独立放在最右。
const gearTabs = [...analysisTabs].sort((a, b) => Number(a.id === 'trial') - Number(b.id === 'trial'))
const allocationTab = ref<Exclude<AnalysisTab, 'sweep'>>('benefits')
const analysisTab = computed(() => sectionMode.value === 'sweep' ? 'sweep' : allocationTab.value)
function showAnalysisTab(tab: AnalysisTab) {
  if (tab !== 'sweep') allocationTab.value = tab
  sectionMode.value = tab === 'sweep' ? 'sweep' : 'allocation'
}

function readSectionModeFromQuery(): 'allocation' | 'sweep' {
  return readSingleQueryValue(route.query, PANEL_QUERY_KEYS.mode) === SWEEP_MODE_VALUE
    ? 'sweep'
    : 'allocation'
}

function syncSectionModeToQuery(mode: 'allocation' | 'sweep') {
  const current = readSingleQueryValue(route.query, PANEL_QUERY_KEYS.mode)
  const next = mode === 'sweep' ? SWEEP_MODE_VALUE : null
  if ((next ?? undefined) === current) return
  void router.replace({
    path: route.path,
    query: buildQueryWithValues(route.query, { [PANEL_QUERY_KEYS.mode]: next }),
    hash: route.hash,
  })
}

watch(sectionMode, (mode) => {
  syncSectionModeToQuery(mode)
  if (mode === 'allocation' && benefitRefreshPending) scheduleAffixBenefitRecompute()
  // 主属性组合试算已按模式拆分：切换模式不清空各自的草稿 / 排行 / 筛选
})

// URL 变化（前进后退 / 手改地址）→ 同步回面板状态
watch(
  () => route.query[PANEL_QUERY_KEYS.mode],
  () => {
    const next = readSectionModeFromQuery()
    if (next !== sectionMode.value) sectionMode.value = next
  },
)

/**
 * 4/5/6 号驱动盘主属性 —— 单一来源：「词条导入」那份来源记录（它只服务这一路）。
 *
 * 面板本身由外部配置给出（见 `optimalAffixAlloc.ts` 的 `mainBaseExternalPanel`），
 * 这里的主属性只服务两件事：
 * ① 柱体模式的词条上限规则（`36 − 6×同类主属性数`，用户要求「柱体模式照旧」）；
 * ② 主属性组合试算的相对差（`evaluateMainStatComboDamage`）。
 */
const mainAgent = computed(() => props.agents.find((item) => item.id === mainSlot.value.agentId))
const driveDiscMainStats = computed(() => trialMainStats(
  normalizeAffixDriveDiscMainStats(props.slotPanels?.[mainSlot.value.agentId]?.affixDriveDiscMainStats),
  mainSlot.value.discBuild, mainAgent.value?.element,
))

/**
 * 扫掠柱图独立的 4/5/6 主属性（用户口径 2026-09-15）：
 * 切换到扫掠柱图时默认与导入面板的 456 一致，但可在扫掠柱图内单独调整，
 * 只影响扫掠柱图的计算，不动导入面板、不动词条分析页。
 */
const sweepMainStats = ref<TrialMainStats>(createEmptyAffixDriveDiscMainStats())
/** 用户是否手动调整过扫掠 456：调过后不再跟随导入变化，避免覆盖用户选择 */
const sweepMainStatsTouched = ref(false)

watch(
  (): [DriveDiscSlot4StatId | '', FifthChoice | '', DriveDiscSlot6StatId | ''] => [
    driveDiscMainStats.value.slot4MainStat,
    driveDiscMainStats.value.slot5MainStat,
    driveDiscMainStats.value.slot6MainStat,
  ],
  (
    [slot4MainStat, slot5MainStat, slot6MainStat]: [
      DriveDiscSlot4StatId | '',
      FifthChoice | '',
      DriveDiscSlot6StatId | '',
    ],
  ) => {
    if (sweepMainStatsTouched.value) return
    sweepMainStats.value = {
      slot4MainStat,
      slot5MainStat,
      slot6MainStat,
    }
  },
  { immediate: true },
)

/** 当前模式实际使用的 4/5/6：扫掠柱图用独立那份，词条分析页用导入面板那份 */
/**
 * 当前模式实际使用的 4/5/6（2026-10-06 用户口径）：
 * - 词条分析页：导入面板那份；
 * - 扫掠 + **初始面板**：扫掠专用那份（**可改**）；
 * - 扫掠 + **导入面板**：**固定按导入的 456**（不可改）——导入面板是起点，
 *   不在这条链路上改主属性，避免"改了 456 但面板数字不动"的歧义。
 */
const activeDriveDiscMainStats = computed<TrialMainStats>(() => {
  return sectionMode.value === 'sweep' ? sweepBaselineMainStats.value : driveDiscMainStats.value
})
const sweepBaselineMainStats = computed(() => {
  return sweepPanelSource.value === 'initial' ? sweepMainStats.value : driveDiscMainStats.value
})

/** 扫掠 456 是否可编辑：只有「初始面板」口径允许改 */
const sweepMainStatsEditable = computed(() => sweepPanelSource.value === 'initial')

/** 把扫掠 456 重置为导入面板的 456，并恢复「跟随导入」 */
function resetSweepMainStats() {
  sweepMainStats.value = {
    slot4MainStat: driveDiscMainStats.value.slot4MainStat,
    slot5MainStat: driveDiscMainStats.value.slot5MainStat,
    slot6MainStat: driveDiscMainStats.value.slot6MainStat,
  }
  sweepMainStatsTouched.value = false
}

/** 单独调整扫掠柱图的 4/5/6（只在「初始面板」口径下可改；不动导入面板） */
function setSweepMainStat(
  slot: 'slot4MainStat' | 'slot5MainStat' | 'slot6MainStat',
  event: Event,
) {
  if (!sweepMainStatsEditable.value) return
  const value = (event.target as HTMLSelectElement).value
  const next = { ...sweepMainStats.value }
  if (slot === 'slot4MainStat') next.slot4MainStat = value as DriveDiscSlot4StatId
  else if (slot === 'slot5MainStat') next.slot5MainStat = value as FifthChoice
  else next.slot6MainStat = value as DriveDiscSlot6StatId
  sweepMainStats.value = next
  sweepMainStatsTouched.value = true
}

/** 当前编辑角色「词条导入」那一路的词条数（没有存面板时用来现推局外） */
const mainAffixCounts = computed<AffixCounts>(() => {
  const slot = mainSlot.value
  const individualCounts = slot.discBuild?.individual
    ? summarizeDiscAffixes(slot.discBuild.pieces).counts
    : undefined
  return {
    ...createEmptyAffixCounts(),
    ...props.slotPanels?.[slot.agentId]?.affixCounts,
    ...individualCounts,
  }
})



const selectedBangboo = computed(
  () =>
    props.bangboos.find((item) => item.id === props.selectedBangbooId) ??
    props.bangboos.find((item) => item.id === 'none') ??
    emptyBangboo,
)


/**
 * 参与者的局外面板 —— 单一来源：直接读页级「角色配置」（`props.activeSlotPanels`）。
 *
 * 这里原先是模块自建的副本 `optimalParticipantPanels`（缺面板时用角色基础面板兜底），
 * 副本会与页级配置漂移，是「面板改完进最优仍用旧值」这类问题的来源，已删除。
 *
 * 也不再剔除当前编辑角色的面板：旧架构下当前编辑角色局外由候选词条推导，所以要把页级那份摘掉以免顶掉
 * 推导结果；新架构下**页级那份就是基准**，摘掉等于让基准失效（会静默回退到推导路径）。
 * 当前编辑槽位本身取的是「基准 + 候选词条」的评估结果（`ctx.mainExternalPanel`），
 * 面板聚合里 live 槽位优先读它，因此不会用到未叠加候选的基准值。
 */
const effectiveAnomalySlotPanels = computed(() => {
  const merged: Record<string, PanelStats> = {}
  for (const [agentId, panel] of Object.entries(props.activeSlotPanels ?? {})) {
    if (!panel || isPlaceholderExternalPanel(panel)) continue
    merged[agentId] = fillPanelStatsDefaults({ ...panel })
  }
  return merged
})

/** 每人一份局外（该角色激活那份），供全队转模按来源槽位取值 */


const isMb = computed(() => mainAgent.value?.profession === MB_PROFESSION)
const isFengYu = computed(() => mainAgent.value?.profession === FENGYU_PROFESSION)

/**
 * 扫掠柱图的「面板来源 = 初始面板」时实际喂给引擎的面板表（2026-10-06 用户口径：**只管主 C**）。
 *
 * 只把**主 C**从录入面板里摘掉 → 主 C 回退配置推导（角色基础 + 音擎 + 驱动盘 456 + 候选词条）；
 * 队友仍用各自录入面板（不再像首版那样把全队清空 —— 那会让队友也变成推导值）。
 */
const sweepEffectiveSlotPanels = computed<Record<string, PanelStats>>(() => {
  const base = effectiveAnomalySlotPanels.value
  if (sweepPanelSource.value !== 'initial') return base
  const mainAgentId = mainSlot.value?.agentId
  if (!mainAgentId || !(mainAgentId in base)) return base
  const rest = { ...base }
  delete rest[mainAgentId]
  return rest
})

/**
 * 词条功能改造：词条库 + 全词条收益 + 最优分配。
 *
 * 声明位置在 `evalCtx` 之前：评估上下文要带词条库的「每档值」，而 computed 首次求值时
 * 若还没走到声明处会触发 TDZ，所以库状态统一放在这里。
 */
const affixLibrarySession = createAffixLibrarySession()
provide(affixLibrarySessionKey, affixLibrarySession)
const activeLibrary = computed(() => activeAffixLibrarySet(affixLibrarySession.snapshot.value.store))
const affixLibraryState = computed(() => activeLibrary.value.state)
const library = computed(() => resolveAnalysisLibrary(activeLibrary.value, props.driveDiscs))
const affixLibraryEntries = computed(() => library.value.benefits)
async function selectLibrary(event: Event) {
  const select = event.target as HTMLSelectElement
  const id = select.value
  if (!await affixLibrarySession.save(base => ({ store: activateAffixLibrarySet(base, id) }))) {
    select.value = activeLibrary.value.id
  }
}
const affixLibraryValuePerCount = computed(() =>
  affixValuePerCountFromEntries(affixLibraryEntries.value),
)

function buildAnalysisInput(sweep: boolean) {
  const mains = sweep ? sweepBaselineMainStats.value : driveDiscMainStats.value
  return {
    isMb: isMb.value,    isFengYu: isFengYu.value,
    teamSlots: sweep && sweepPanelSource.value === 'initial'
      ? props.teamSlots.map((slot, index) => {
          if (index !== mainSlotIndex.value) return slot
          const extraPairs = additionalPairs(slot.discBuild)
          const discBuild = hypotheticalDiscBuild({ individual: false, pieces: [], extraPairs },
            mains.slot5MainStat, mainAgent.value?.element)
          return { ...slot, usesImportedPanel: false, discBuild }
        })
      : props.teamSlots,
    agents: props.agents,
    wengines: props.wengines,
    bangboo: selectedBangboo.value,
    bangbooRefine: props.bangbooRefine,
    driveDiscs: props.driveDiscs,
    mainSlotIndex: mainSlotIndex.value,
    // 扫掠柱图用独立可调的 456，词条分析页用导入面板的 456（两者在 allocation 模式相等）
    driveDiscMainStats: canonicalMainStats(mains),
    mainAffixCounts: mainAffixCounts.value,
    enemyInput: { ...enemyInput.value },
    extraGains: extraGains.value.map((item) => ({ ...item })),
    skillContext: buildGenericPanelSkillContext({
      element: mainAgent.value?.element,
      staggerPhase: props.staggerPhase ?? 'stagger',
      damageKind: (sweep ? sweepDamageKind.value : props.damageKind) ?? 'direct',
      // 锋御的直伤固定是锐化：通用面板只放行锐爆伤害加成按锐化匹配，其他类型限定效果仍不进面板
      ...(isFengYu.value
        ? { directSubKind: 'sharpen' as const, genericAllowedStats: ['sharpenCritDmgBonus'] }
        : {}),
    }),
    buffSelection: props.buffSelection ?? null,
    slotBuffSelections: props.slotBuffSelections ?? null,
    // 扫掠柱图「初始面板」口径（2026-10-05；2026-10-06 改为**只管主 C**）：
    // 只摘掉主 C 的录入面板 → 主 C 基准回退配置推导（computeExternalForEval 的
    // mainBaseExternalPanel=null 分支），**队友仍用各自录入面板**（用户口径）。
    // 仅影响扫掠柱图：allocation 模式与其它链路仍走导入面板（effectiveAnomalySlotPanels 原样）。
    activeSlotPanels: sweep ? sweepEffectiveSlotPanels.value : effectiveAnomalySlotPanels.value,
    triggerAnomalyAgentId: props.triggerAnomalyAgentId,
    hits: props.hits,
    environmentBuffs: props.environmentBuffs,
    // 技能等级转模来源（角色增益按等级转模用）
    skillTalentLevelsByAgent: props.skillTalentLevelsByAgent,
    // 词条库「每档值」随上下文走：柱图 / 详情 / 收益表 / 基准总伤共用一份，避免分叉
    valuePerCount: affixLibraryValuePerCount.value,
  }
}

// 已完成的追加结果仍供招式流程使用，柱图的临时面板和主属性不能参与它的复算。
const allocationInput = computed(() => buildAnalysisInput(false))
const allocationContext = computed(() => buildOptimalEvalContext(allocationInput.value))
const sweepInput = computed(() => buildAnalysisInput(true))
const sweepContext = computed(() => buildOptimalEvalContext(sweepInput.value))

// 仅共用的主属性试算控件按当前页签选择上下文。
const evalCtx = computed(() => sectionMode.value === 'sweep' ? sweepContext.value : allocationContext.value)

const flatLabel = computed(() => flatStatLabel(isMb.value, isFengYu.value))
const outLabel = computed(() => outPercentLabel(isMb.value, isFengYu.value))

const directError = computed(() =>
  validateDirectAlloc(directAlloc, isMb.value, canonicalMainStats(sweepBaselineMainStats.value), isFengYu.value),
)
const anomalyError = computed(() =>
  validateAnomalyAlloc(anomalyAlloc, isMb.value, canonicalMainStats(sweepBaselineMainStats.value), isFengYu.value),
)


function calculationFingerprint(contextInput: ReturnType<typeof buildAnalysisInput>, kind?: OptimalDamageKind | null) {
  return createBuffCalculationRuntime({
    contextInput, externalPanelPolicy: 'analysis', mainExternal: null, sourceExtraGains: [],
    staggerPhase: props.staggerPhase, globalDamageKind: kind ?? 'direct',
  }).signature + JSON.stringify({ flowGeneration: props.flowGeneration, hits: (props.hits ?? []).map(buildHitEvalFingerprint) })
}
const allocationConfigFingerprint = computed(() => calculationFingerprint(allocationInput.value, props.damageKind))
const sweepConfigFingerprint = computed(() => calculationFingerprint(sweepInput.value, sweepDamageKind.value))

const DIFF_DEBOUNCE_MS = 450
const DIFF_EVENT_DEBOUNCE_MS = 900
const SKILL_FLOW_EMIT_DEBOUNCE_MS = 200
/** 词条输入时面板预览防抖，避免每个按键都同步全量算伤 */
const PANEL_PREVIEW_DEBOUNCE_MS = 180

const directPoints = ref<DirectSweepPoint[]>([])
const anomalyPoints = ref<AnomalySweepPoint[]>([])
const sweepComputing = ref(false)
/** 配置或词条分配变更后需手动点「开始计算」 */
const sweepNeedsCommit = ref(true)
/** 已点过「开始计算」，且之后配置/分配未再改 */
const sweepCommitted = ref(false)

const hasEventMode = computed(() => (props.hits?.length ?? 0) > 0)

let diffTimer: ReturnType<typeof setTimeout> | null = null
let skillFlowEmitTimer: ReturnType<typeof setTimeout> | null = null
let panelPreviewTimer: ReturnType<typeof setTimeout> | null = null
let sweepAbort: AbortController | null = null
let sweepGeneration = 0
/** 隐藏期间外部配置有变，回到本模块时再提示重算，不清空已有柱图 */
const pendingConfigDirty = ref(false)

function markSweepConfigDirty() {
  // 配置变了（含切换异常强度提供者/触发者）时必须中止旧扫掠，否则会长时间卡在旧结果上
  sweepGeneration += 1
  sweepAbort?.abort()
  sweepAbort = null
  sweepComputing.value = false
  if (!isSectionActive.value) {
    pendingConfigDirty.value = true
    return
  }
  pendingConfigDirty.value = false
  sweepNeedsCommit.value = true
  sweepCommitted.value = false
  // 保留旧柱图与差异表；需重算时看上方提示
  benefitData.value = null
}

function startCalculation() {
  if (!sweepDamageKind.value) return
  if (sweepDamageKind.value === 'direct' && directError.value) return
  if (sweepDamageKind.value === 'anomaly' && anomalyError.value) return
  pendingConfigDirty.value = false
  sweepNeedsCommit.value = false
  sweepCommitted.value = true
  clearAffixEvalCache()
  clearBarSelection()
  void runSweepRecompute()
}

async function runSweepRecompute() {
  const resultSignature = panelSourceSignature.value
  if (!sweepCommitted.value || !sweepDamageKind.value) {
    sweepComputing.value = false
    return
  }
  const generation = ++sweepGeneration
  sweepAbort?.abort()
  const controller = new AbortController()
  sweepAbort = controller
  sweepComputing.value = true
  const chunkSize = hasEventMode.value ? 3 : 6
  const kind = sweepDamageKind.value
  try {
    if (kind === 'direct') {
      if (directError.value) {
        directPoints.value = []
      } else if (
        directPoints.value.length > 0 &&
        canReuseCurrentDirectSweep(directPoints.value, directAlloc)
      ) {
        // 仅固定词条（精通/穿透/小攻等）变化：复用扫掠结构，只重算各点伤害
        directPoints.value = await refreshDirectSweepFixedStats(
          sweepContext.value,
          directAlloc,
          directPoints.value,
          { signal: controller.signal, chunkSize },
        )
      } else {
        directPoints.value = await sweepDirectDamageAsync(
          sweepContext.value,
          { ...directAlloc },
          { signal: controller.signal, chunkSize },
        )
      }
      if (generation !== sweepGeneration) return
      anomalyPoints.value = []
    } else {
      if (anomalyError.value) {
        anomalyPoints.value = []
      } else {
        anomalyPoints.value = await sweepAnomalyDamageAsync(
          sweepContext.value,
          { ...anomalyAlloc },
          { signal: controller.signal, chunkSize },
        )
      }
      if (generation !== sweepGeneration) return
      directPoints.value = []
    }
    sweepResultSignature.value = resultSignature
    // 扫掠完成后默认选中首柱，保证下方「词条差异计算」有基准分配
    if (selectedIndex.value == null) {
      const points = kind === 'direct' ? directPoints.value : anomalyPoints.value
      if (points.length) {
        selectedIndex.value = 0
        selectedSweepKey.value = sweepKeyFromIndex(0)
      }
    }
    scheduleDiffRecompute()
  } catch (err) {
    if ((err as DOMException)?.name === 'AbortError') return
    throw err
  } finally {
    if (generation === sweepGeneration) {
      sweepComputing.value = false
    }
  }
}

function canReuseCurrentDirectSweep(points: DirectSweepPoint[], state: DirectAllocState) {
  // 结构 + 主词条上限一起判定，见 canReuseDirectSweepStructure 的说明
  return canReuseDirectSweepStructure(
    points,
    state,
    isMb.value,
    isFengYu.value,
    canonicalMainStats(sweepBaselineMainStats.value),
  )
}

async function refreshDirectSweepFixedStats(
  ctx: ReturnType<typeof buildOptimalEvalContext>,
  state: DirectAllocState,
  points: DirectSweepPoint[],
  options: { signal: AbortSignal; chunkSize: number },
) {
  const next: DirectSweepPoint[] = []
  let sinceYield = 0
  for (const point of points) {
    if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError')
    const affixCounts = buildDirectAffixCounts(
      ctx.isMb,
      { ...state },
      point.outPercent,
      point.critDmg,
      ctx.isFengYu,
    )
    const swept = evaluateAffixCountsForSweep(ctx, affixCounts)
    next.push({
      ...point,
      affixCounts,
      evalSnapshot: null,
      directExpected: swept.grandTotal,
      eventLines: swept.eventLines,
      grandTotal: swept.grandTotal,
    })
    sinceYield += 1
    if (sinceYield >= options.chunkSize) {
      sinceYield = 0
      // 复用统一让出实现（MessageChannel）。此处原先自己用 rAF，每次让出要等满一帧
      // 16.66ms；事件模式下 chunkSize=3 会把扫掠拖成「让出次数 × 16.66ms」，与计算量无关
      await yieldToMain()
    }
  }
  return next
}

watch(isSectionActive, (active) => {
  if (!active) {
    sweepAbort?.abort()
    if (skillFlowEmitTimer) {
      clearTimeout(skillFlowEmitTimer)
      skillFlowEmitTimer = null
    }
    if (panelPreviewTimer) {
      clearTimeout(panelPreviewTimer)
      panelPreviewTimer = null
    }
    return
  }
  if (pendingConfigDirty.value) {
    pendingConfigDirty.value = false
    markSweepConfigDirty()
  }
})

watch(sweepConfigFingerprint, markSweepConfigDirty)

/** 用指纹代替 deep watch，避免响应式遍历放大开销 */
const allocSweepFingerprint = computed(() =>
  JSON.stringify({
    kind: sweepDamageKind.value,
    direct: { ...directAlloc },
    anomaly: { ...anomalyAlloc },
    directError: directError.value,
    anomalyError: anomalyError.value,
  }),
)

watch(allocSweepFingerprint, markSweepConfigDirty)

/**
 * 换人（编辑中角色变了）→ **直接清掉求解结果**（用户 2026-09-18 口径：「应该直接清」）。
 *
 * 结果依赖上下文（角色 / 面板 / 队伍），换人之后那份分配已经不成立 —— 原来既不标过期也不清，
 * 界面上一份作废的最优分配大大方方摆着，照着用就会得出错结论。
 * 只清求解结果；收益表与曲线会由 `scheduleAffixBenefitRecompute` 按新上下文自己重算。
 */
watch(
  () => props.editedSlotIndex,
  () => {
    discardedAllocation.value = false
    completedAllocation.value = null
    allocationFailure.value = null
  },
)

onBeforeUnmount(() => {
  if (diffTimer) clearTimeout(diffTimer)
  if (skillFlowEmitTimer) clearTimeout(skillFlowEmitTimer)
  if (panelPreviewTimer) clearTimeout(panelPreviewTimer)
  if (directInputPreviewTimer) clearTimeout(directInputPreviewTimer)
  if (persistFlowUiTimer) clearTimeout(persistFlowUiTimer)
  if (eventAffixImpactTimer) clearTimeout(eventAffixImpactTimer)
  sweepAbort?.abort()
  abortAffixAllocation()
})

const showEventAffixImpact = ref(false)
/** 事件词条敏感度结果折叠态（2026-10-05 用户要求）：算完可收起，标题行保留 */
const eventAffixImpactFolded = ref(false)
const eventAffixImpactLoading = ref(false)
const combinedMainStatRankingsLoading = ref(false)

const sweepPoints = computed(() =>
  sweepDamageKind.value === 'direct' ? directPoints.value : anomalyPoints.value,
)

const selectedDirect = computed(() => {
  if (selectedIndex.value == null) return null
  return directPoints.value[selectedIndex.value] ?? null
})

const selectedAnomaly = computed(() => {
  if (selectedIndex.value == null) return null
  return anomalyPoints.value[selectedIndex.value] ?? null
})

const selectedCounts = computed(() => {
  if (sweepDamageKind.value === 'direct') return selectedDirect.value?.affixCounts ?? null
  return selectedAnomaly.value?.affixCounts ?? null
})

const chartEventReferencePoint = computed(() => {
  if (selectedIndex.value != null && sweepPoints.value[selectedIndex.value]) {
    return sweepPoints.value[selectedIndex.value]
  }
  return sweepPoints.value[0] ?? null
})

function resolveChartEventProducerLabel(hit: import('@/utils/resolvedHit').ResolvedHit) {
  if (!eventNeedsAnomalyProducer(hit.skill.damageType)) return null
  const raw = hit.anomalyPowerAgentId
  if (!raw) return null
  return props.agents.find((item) => item.id === raw)?.name ?? raw
}

function resolveChartEventCritLabel(critMode: import('@/types/calculator').DamageEventCritMode) {
  return DAMAGE_EVENT_CRIT_MODE_OPTIONS.find((item) => item.id === critMode)?.label ?? critMode
}

const chartEventOptions = computed(() => {
  const reference = chartEventReferencePoint.value
  const referenceLines = reference?.eventLines ?? sweepPoints.value[0]?.eventLines ?? []
  return referenceLines.map((line) => {
    const hit = props.hits?.find((item) => item.id === line.eventId)
    const kindLabel =
      DAMAGE_EVENT_KIND_OPTIONS.find((item) => item.id === line.kind)?.label ?? line.kind
    const refLine = referenceLines.find((item) => item.eventId === line.eventId)
    const total = refLine?.total ?? line.total
    const perHit = refLine?.perHit ?? line.perHit
    const metaParts: string[] = props.workspace ? [] : [kindLabel]
    if (hit) {
      const producer = resolveChartEventProducerLabel(hit)
      if (producer) metaParts.push(producer)
      const critLabel = resolveChartEventCritLabel(hit.critMode)
      if (!props.workspace || critLabel !== '期望') metaParts.push(critLabel)
      if (hit.count > 1) metaParts.push(`×${hit.count}`)
      metaParts.push(`期望 ${formatNumber(total)}`)
      if (hit.count > 1) metaParts.push(`单次 ${formatNumber(perHit)}`)
    } else {
      metaParts.push(`期望 ${formatNumber(total)}`)
    }
    return {
      id: line.eventId,
      label: line.displayName,
      kindLabel,
      metaText: metaParts.join(' · '),
      total,
      perHit,
    }
  })
})

const chartEventSelectionSummary = computed(() => {
  if (!selectedChartEventIds.value.length) return ''
  const total = chartEventOptions.value.length
  if (selectedChartEventIds.value.length === total) {
    return `已统计全部 ${total} 个事件`
  }
  // 不逐条列出事件名：事件多时摘要会被拉成超长文本（用户口径 2026-09-15）
  return `已选 ${selectedChartEventIds.value.length} / ${total} 个事件`
})

/**
 * 统计事件小窗：事件过多时内联 chip 列表会把页面拉得很长，
 * 超过 `EVENT_INLINE_LIMIT` 收进弹窗管理，页面只留入口按钮与摘要。
 */
const EVENT_INLINE_LIMIT = 8
const chartEventPickerOpen = ref(false)
const chartEventOverflow = computed(() => chartEventOptions.value.length > EVENT_INLINE_LIMIT)

/** 柱状图参与统计的事件；默认全选 = 总伤害 */
const selectedChartEventIds = ref<string[]>([])

/** 仅在可选事件 id 集合变化时同步选择，切换柱体只更新期望数值时不重置 */
watch(
  () => chartEventOptions.value.map((item) => item.id),
  (optionIds, prevIds) => {
    if (!optionIds.length) return
    if (!prevIds?.length) {
      selectedChartEventIds.value = [...optionIds]
      return
    }
    const idsUnchanged =
      optionIds.length === prevIds.length && optionIds.every((id, index) => id === prevIds[index])
    if (idsUnchanged) return
    const optionSet = new Set(optionIds)
    const preserved = selectedChartEventIds.value.filter((id) => optionSet.has(id))
    selectedChartEventIds.value = preserved.length ? preserved : [...optionIds]
  },
  { immediate: true },
)

function isChartEventSelected(eventId: string) {
  return selectedChartEventIds.value.includes(eventId)
}

function toggleChartEvent(eventId: string) {
  const next = new Set(selectedChartEventIds.value)
  if (next.has(eventId)) {
    if (next.size <= 1) return
    next.delete(eventId)
  } else {
    next.add(eventId)
  }
  selectedChartEventIds.value = [...next]
}

function selectAllChartEvents() {
  selectedChartEventIds.value = chartEventOptions.value.map((item) => item.id)
}

function sumSelectedEventsForPoint(point: DirectSweepPoint | AnomalySweepPoint) {
  const ids = new Set(selectedChartEventIds.value)
  return (point.eventLines ?? [])
    .filter((line) => ids.has(line.eventId))
    .reduce((sum, line) => sum + line.total, 0)
}

const eventTotalBarSeries = computed(() => {
  if (!hasEventMode.value || !sweepPoints.value.length || !selectedChartEventIds.value.length) {
    return null
  }
  const allSelected = selectedChartEventIds.value.length === chartEventOptions.value.length
  return [
    {
      key: 'event-total',
      label: allSelected ? '总伤害期望' : `已选 ${selectedChartEventIds.value.length} 个事件`,
      color: '#7dd3a0',
      values: sweepPoints.value.map((point) => sumSelectedEventsForPoint(point)),
    },
  ]
})

const eventAffixImpact = ref<OptimalEventAffixImpact[]>([])
const eventAffixImpactStale = ref(false)
let eventAffixImpactTimer: ReturnType<typeof setTimeout> | null = null

function recomputeEventAffixImpact() {
  if (!hasEventMode.value || !analysisCounts.value || !sweepDamageKind.value) {
    eventAffixImpact.value = []
    return
  }
  eventAffixImpact.value = computeEventAffixImpact(
    sweepContext.value,
    analysisCounts.value,
    sweepDamageKind.value,
  )
  eventAffixImpactStale.value = false
}

function loadEventAffixImpact() {
  if (eventAffixImpactLoading.value || sweepComputing.value) return
  eventAffixImpactLoading.value = true
  window.setTimeout(() => {
    recomputeEventAffixImpact()
    showEventAffixImpact.value = true
    eventAffixImpactLoading.value = false
  }, 0)
}

function scheduleEventAffixImpactRefresh() {
  if (!showEventAffixImpact.value || !hasEventMode.value) return
  eventAffixImpactStale.value = true
  if (eventAffixImpactTimer) clearTimeout(eventAffixImpactTimer)
  eventAffixImpactTimer = setTimeout(() => {
    if (!showEventAffixImpact.value || sweepComputing.value) return
    eventAffixImpactLoading.value = true
    window.setTimeout(() => {
      recomputeEventAffixImpact()
      eventAffixImpactLoading.value = false
    }, 0)
  }, hasEventMode.value ? DIFF_EVENT_DEBOUNCE_MS : DIFF_DEBOUNCE_MS)
}

/** 仅事件结构/伤害模式变化时才清空；分配微调改为后台刷新，避免表格被刷掉 */
const eventAffixImpactStructureKey = computed(() =>
  JSON.stringify({
    kind: sweepDamageKind.value,
    hasEvent: hasEventMode.value,
    hits: (props.hits ?? []).map(
      (hit) =>
        `${hit.id}:${hit.skill.id}:${hit.count}:${hit.critMode}` +
        `:${hit.anomalyPowerAgentId ?? ''}:${hit.triggerAgentId ?? ''}:${hit.anomalySubKind ?? ''}`,
    ),
    mainAgent: mainAgent.value?.id ?? '',
  }),
)

watch(eventAffixImpactStructureKey, () => {
  showEventAffixImpact.value = false
  eventAffixImpact.value = []
  eventAffixImpactStale.value = false
})

const barLabels = computed(() =>
  sweepDamageKind.value === 'direct'
    ? directPoints.value.map((p) => `${p.outPercent}/${p.critDmg}`)
    : anomalyPoints.value.map((p) => `${p.outPercent}/${p.mastery}`),
)

const directBarSeries = computed(() => [
  {
    key: 'direct',
    label: '直伤期望',
    color: '#7dd3a0',
    values: directPoints.value.map((p) => p.directExpected),
  },
])

const anomalyChartList = computed(() => {
  const all = [
    {
      key: 'attributeAnomaly' as AnomalyMetric,
      title: '属性异常期望伤害',
      series: [
        {
          key: 'attributeAnomaly',
          label: '属性异常期望',
          color: '#abb2bf',
          values: anomalyPoints.value.map((p) => p.attributeAnomalyExpected),
        },
      ],
    },
    {
      key: 'disorder' as AnomalyMetric,
      title: '紊乱期望伤害',
      series: [
        {
          key: 'disorder',
          label: '紊乱期望',
          color: '#c678dd',
          values: anomalyPoints.value.map((p) => p.disorderExpected),
        },
      ],
    },
    {
      key: 'turbulence' as AnomalyMetric,
      title: '乱流期望伤害',
      series: [
        {
          key: 'turbulence',
          label: '乱流期望',
          color: '#6eb6ff',
          values: anomalyPoints.value.map((p) => p.turbulenceExpected),
        },
      ],
    },
    {
      key: 'anomalyRelease' as AnomalyMetric,
      title: '异放期望伤害',
      series: [
        {
          key: 'anomalyRelease',
          label: '异放期望',
          color: '#e5c07b',
          values: anomalyPoints.value.map((p) => p.anomalyReleaseExpected),
        },
      ],
    },
    {
      key: 'radiance' as AnomalyMetric,
      title: '耀变期望伤害',
      series: [
        {
          key: 'radiance',
          label: '耀变期望',
          color: '#ffd580',
          values: anomalyPoints.value.map((p) => p.radianceExpected),
        },
      ],
    },
    {
      key: 'additionalDamage' as AnomalyMetric,
      title: `${ADDITIONAL_DAMAGE_LABEL}期望伤害`,
      series: [
        {
          key: 'additionalDamage',
          label: `${ADDITIONAL_DAMAGE_LABEL}期望`,
          color: '#c08457',
          values: anomalyPoints.value.map((p) => p.additionalDamageExpected),
        },
      ],
    },
  ]
  const sub = anomalySubKind.value
  return all.filter((item) => item.key === sub)
})

watch(
  anomalySubKind,
  (sub) => {
    anomalyChartMetric.value = sub
  },
  { immediate: true },
)

/** 面板展示用：未开算时按当前词条分配预览；已有扫掠点时优先用扫掠结果 */
const allocPreviewCounts = computed(() => {
  if (selectedCounts.value) return null
  if (sweepDamageKind.value === 'direct') {
    if (directPoints.value[0]?.affixCounts) return null
    if (directError.value || !mainAgent.value?.id) return null
    const crit = Math.round(directAlloc.critRate)
    const total = Math.round(directAlloc.totalRolls)
    const fixedAtk = isMb.value ? Math.round(directAlloc.atkPercent) : 0
    const remain = isMb.value ? total - crit - fixedAtk : total - crit
    if (remain < 0) return null
    return buildDirectAffixCounts(
      isMb.value,
      { ...directAlloc, critRate: crit, totalRolls: total },
      0,
      remain,
      isFengYu.value,
    )
  }
  if (anomalyPoints.value[0]?.affixCounts) return null
  if (anomalyError.value || !sweepDamageKind.value || !mainAgent.value?.id) return null
  const total = Math.round(anomalyAlloc.totalRolls)
  return buildAnomalyAffixCounts(
    isMb.value,
    { ...anomalyAlloc, totalRolls: total },
    0,
    total,
    isFengYu.value,
  )
})

/** 防抖后的预览词条，避免输入时每个按键都同步 evaluate */
const debouncedAllocPreviewCounts = ref<AffixCounts | null>(null)

watch(
  allocPreviewCounts,
  (counts) => {
    if (panelPreviewTimer) clearTimeout(panelPreviewTimer)
    if (!counts) {
      debouncedAllocPreviewCounts.value = null
      return
    }
    panelPreviewTimer = setTimeout(() => {
      debouncedAllocPreviewCounts.value = counts
    }, PANEL_PREVIEW_DEBOUNCE_MS)
  },
  { immediate: true },
)

const displayCounts = computed(() => {
  if (selectedCounts.value) return selectedCounts.value
  if (sweepDamageKind.value === 'direct' && directPoints.value[0]?.affixCounts) {
    return directPoints.value[0].affixCounts
  }
  if (sweepDamageKind.value === 'anomaly' && anomalyPoints.value[0]?.affixCounts) {
    return anomalyPoints.value[0].affixCounts
  }
  return debouncedAllocPreviewCounts.value
})

const selectedEval = computed(() => {
  if (!selectedCounts.value) return null
  const point =
    sweepDamageKind.value === 'direct' ? selectedDirect.value : selectedAnomaly.value
  if (point?.evalSnapshot) return point.evalSnapshot
  // 过程 Tab 需要完整事件明细；其余场景只算当前编辑角色面板，避免点柱就卡一下
  if (detailTab.value === 'process') {
    return evaluateAffixCounts(sweepContext.value, selectedCounts.value)
  }
  return evaluateAffixCounts({ ...sweepContext.value, hits: undefined }, selectedCounts.value)
})

/** 面板展示：优先复用选中/扫掠结果；否则只算主 C 面板（不算全部事件） */
const displayEval = computed(() => {
  if (selectedEval.value) return selectedEval.value
  const point = sweepPoints.value[0]
  if (point?.evalSnapshot) return point.evalSnapshot
  if (!displayCounts.value) return null
  const panelOnlyCtx = { ...sweepContext.value, hits: undefined }
  return evaluateAffixCounts(panelOnlyCtx, displayCounts.value)
})

/**
 * 展示用局外面板：与角色配置卡片一致，显示游戏里那份。
 * 面板导入已含的爆伤转模按当前候选面板重算加回，而不是折算前的计算基准。
 */
function displayPanelOf(panel: PanelStats, mode: 'allocation' | 'sweep'): PanelStats {
  // 「初始面板」口径下主 C 基准是配置推导出来的，不读导入面板，也就没有可还原的折算
  if (mode === 'sweep' && sweepPanelSource.value === 'initial') return panel
  const agentId = mainAgent.value?.id
  const sources = agentId ? props.slotPanels?.[agentId] : undefined
  const kind = resolveActivePanelSourceKind(sources) ?? 'imported'
  if (kind === 'affixDerived' && agentId) {
    // 词条导入那份是折算前基准：按当前候选面板实时补上转模折算（只改展示）
    return restoreAffixDerivedConvertForDisplay(
      panel,
      evalCtx.value.panelContext,
      evalCtx.value.panelContext.mainSlotIndex,
      { skillTalentLevels: props.skillTalentLevelsByAgent?.[agentId] ?? null },
    )
  }
  return restoreImportedConvertForDisplay(panel, sources, kind)
}

/** 柱图「查看面板」的局外面板（展示还原后） */
const showcaseExternalPanel = computed(() => {
  const external = displayEval.value?.external
  if (!external) return null
  return withBaseSharpenForDisplay(
    displayPanelOf(external, 'sweep'),
    mainAgent.value?.profession,
    mainAgent.value?.basePanel.sharpenCritDmgBonus,
  )
})

const barPanelShowcaseExternalFields = computed(() => {
  if (!isFengYu.value) return PANEL_SHOWCASE_EXTERNAL_FIELDS
  return [...PANEL_SHOWCASE_EXTERNAL_FIELDS, PANEL_SHOWCASE_FINAL_EXTRA_FIELDS[0]!]
})

/**
 * 直伤模式「当前输入」的词条数（不受扫掠结果影响）。
 *
 * 为什么单独一份：`displayCounts` / `displayEval` 会优先复用**扫掠柱或选中柱的快照**，
 * 于是改了「暴击」输入框以后，面板与满爆提示都不跟着动（2026-10-06 用户实测反馈）。
 * 满爆提示要的是「现在这套输入下的主 C 面板」，所以直接按当前输入构造词条数并评估。
 */
const directInputCounts = computed<AffixCounts | null>(() => {
  if (sweepDamageKind.value !== 'direct') return null
  // 锋御不显示满爆提示（2026-10-06 用户口径）：直接不给词条数，省掉每次输入的评估开销
  if (isFengYu.value) return null
  if (directError.value || !mainAgent.value?.id) return null
  const crit = Math.round(directAlloc.critRate)
  const total = Math.round(directAlloc.totalRolls)
  const fixedAtk = isMb.value ? Math.round(directAlloc.atkPercent) : 0
  const remain = isMb.value ? total - crit - fixedAtk : total - crit
  if (remain < 0) return null
  return buildDirectAffixCounts(
    isMb.value,
    { ...directAlloc, critRate: crit, totalRolls: total },
    0,
    remain,
    isFengYu.value,
  )
})

/** 防抖后的「当前输入」词条数（与面板预览同一档延迟，避免每个按键都全量评估） */
const debouncedDirectInputCounts = ref<AffixCounts | null>(null)
let directInputPreviewTimer: ReturnType<typeof setTimeout> | null = null
watch(
  directInputCounts,
  (counts) => {
    if (directInputPreviewTimer) clearTimeout(directInputPreviewTimer)
    if (!counts) {
      debouncedDirectInputCounts.value = null
      return
    }
    directInputPreviewTimer = setTimeout(() => {
      debouncedDirectInputCounts.value = counts
    }, PANEL_PREVIEW_DEBOUNCE_MS)
  },
  { immediate: true },
)

/**
 * 满爆提示用的主 C 局内面板暴击率（按当前输入评估；输入未就绪时退回展示面板）。
 *
 * 注意两点性能约束（2026-10-06 页面卡顿排查）：
 * - **不给 ctx 做 spread 副本、也不摘掉 hits**：副本每次都是新对象，
 *   会让上下文签名缓存（WeakMap，按对象记忆）全部失效，并且每次调用都重算签名
 *   —— 实测 16ms/次 vs 同 ctx 的 12.5ms/次；更要命的是「带 hits / 去 hits」两种签名
 *   交替出现会**每次都清空 affixEvalCache 与 affixSweepCache**，把正在跑的扫掠拖垮。
 * - 结果走 `debouncedDirectInputCounts`（180ms 防抖），输入时不逐键评估。
 */
const fullCritPanelCrit = computed<number | null>(() => {
  const counts = debouncedDirectInputCounts.value ?? directInputCounts.value
  if (!counts) {
    const fallback = displayEval.value?.finalPanel ?? displayEval.value?.external
    return fallback ? fallback.critRate : null
  }
  return evaluateAffixCounts(sweepContext.value, counts).finalPanel.critRate
})

/**
 * 柱状图下方的「查看面板」（2026-10-05 用户要求）：与招式流程区「查看面板」同款
 * —— 展示当前柱（选中柱/首柱）的局外 + 局内面板。数据取 displayEval，与柱子数值同源。
 */
const barPanelShowcaseOpen = ref(false)

/** 展示字段表（纯展示常量，与 SkillFlowSection 的「查看面板」同口径复制维护） */
const PANEL_SHOWCASE_EXTERNAL_FIELDS: { key: keyof PanelStats; label: string }[] = [
  { key: 'hp', label: '生命值' },
  { key: 'atk', label: '攻击力' },
  { key: 'def', label: '防御力' },
  { key: 'critRate', label: '暴击率%' },
  { key: 'critDmg', label: '爆伤%' },
  { key: 'penRate', label: '穿透率%' },
  { key: 'pen', label: '穿透值' },
  { key: 'dmgBonus', label: '增伤%' },
  { key: 'reduceDefense', label: '无视防御/减防%' },
  { key: 'mastery', label: '精通' },
  { key: 'anomalyControl', label: '异常掌控' },
  { key: 'energyRegen', label: 'SP 能量回复效率%' },
  { key: 'impact', label: '冲击力' },
]

const PANEL_SHOWCASE_FINAL_EXTRA_FIELDS: { key: keyof PanelStats; label: string }[] = [
  { key: 'sharpenCritDmgBonus', label: '锐爆伤害%' },
  { key: 'attributeAnomalyCritRate', label: '属性异常暴击%' },
  { key: 'attributeAnomalyCritDmg', label: '属性异常爆伤%' },
  { key: 'attributeAnomalyDmgBonus', label: '属性异常增伤%' },
  { key: 'disorderDmgBonus', label: '紊乱增伤%' },
  { key: 'turbulenceDmgBonus', label: '乱流增伤%' },
]

const barPanelShowcaseFinalFields = computed(() => {
  if (isFengYu.value) return [...PANEL_SHOWCASE_EXTERNAL_FIELDS, ...PANEL_SHOWCASE_FINAL_EXTRA_FIELDS]
  return [
    ...PANEL_SHOWCASE_EXTERNAL_FIELDS,
    ...PANEL_SHOWCASE_FINAL_EXTRA_FIELDS.filter((field) => field.key !== 'sharpenCritDmgBonus'),
  ]
})

/**
 * 直伤模式「距满爆」（2026-10-05 用户口径）：
 * - 满爆基准：面板暴击率 = 100%，**锋御 200%**；
 * - 「还差多少词条」按**词条库暴击每档值**折算（无覆盖时默认 2.4%/条），向上取整；
 * - 已达满爆显示「已满爆」。
 */
/**
 * 满爆基准：**只有非锋御职业显示该提示**（用户口径 2026-10-06「锋御不要这个提示」），
 * 因此基准恒为 100%（锋御的 200% 不再有消费者）。
 */
const fullCritTarget = computed(() => 100)

/**
 * 直伤模式「距满爆」的换算（**按输入框的暴击条数**，不是面板）：
 * 满爆还差的暴击率 ÷ 词条库暴击每档值，向上取整。
 * `panelCrit` 供提示展示当前口径（输入暴击条数 + 面板基础暴击）——需要面板时才给，
 * 没有面板（初始面板 0 词条）只给条数口径。
 */
const fullCritRemaining = computed<{
  status: 'need' | 'ok' | 'overflow'
  /** 满爆所需总条数（含已投入的那部分）= 已投 − 溢出 + 还需 */
  capRolls: number
  /** 当前已投入的暴击条数（直伤分配表单里的「暴击」输入） */
  allocatedRolls: number
  /** 还需条数（未满爆时） */
  rolls: number
  /** 溢出条数（超过满爆时） */
  overflowRolls: number
  panelCrit: number
  target: number
}>(() => {
  // 每档值：词条库暴击每档（默认 2.4%）
  const perRoll = affixLibraryValuePerCount.value.critRate || 2.4
  // 满爆基准：锋御 200%，其余职业 100%（自动匹配）
  const target = fullCritTarget.value
  // 当前暴击率取**当前输入下的主 C 局内面板**（fullCritPanelCrit；不再读会被扫掠快照短路的 displayEval）
  const panelCrit = roundCalc(fullCritPanelCrit.value ?? 0)
  const allocatedRolls = Math.max(0, Math.round(directAlloc.critRate))
  const diff = target - panelCrit
  if (diff > 0.05) {
    const rolls = Math.ceil(diff / perRoll)
    return {
      status: 'need',
      capRolls: allocatedRolls + rolls,
      allocatedRolls,
      rolls,
      overflowRolls: 0,
      panelCrit,
      target,
    }
  }
  if (diff < -0.05) {
    const overflowRolls = Math.ceil(-diff / perRoll)
    return {
      status: 'overflow',
      capRolls: Math.max(0, allocatedRolls - overflowRolls),
      allocatedRolls,
      rolls: 0,
      overflowRolls,
      panelCrit,
      target,
    }
  }
  return {
    status: 'ok',
    capRolls: allocatedRolls,
    allocatedRolls,
    rolls: 0,
    overflowRolls: 0,
    panelCrit,
    target,
  }
})

const analysisCounts = computed(() => selectedCounts.value ?? displayCounts.value)

const analysisEval = computed(() => {
  if (!analysisCounts.value) return null
  if (selectedCounts.value && selectedEval.value) return selectedEval.value
  return displayEval.value
})

watch(
  () =>
    JSON.stringify({
      counts: analysisCounts.value,
      mains: { ...sweepBaselineMainStats.value },
    }),
  () => {
    scheduleEventAffixImpactRefresh()
  },
)

/**
 * 与页级同一份字段表算出的上下文签名（`buildSkillFlowPageSignature`）。
 *
 * 用途：上报来源时**带上「这份面板是在什么配置下算出来的」**，页级据此判过期。
 * 字段表只有一份（在 util 里），两个调用点各自的取值都来自页级下发的同一批 props，
 * 因此两边算出来必定一致。
 */
const panelSourceSignature = computed(() =>
  buildSkillFlowPageSignature({
    teamSlots: props.teamSlots,
    slotPanels: props.slotPanels,
    activeSlotPanels: props.activeSlotPanels ?? {},
    mainSlotIndex: mainSlotIndex.value,
    selectedBangbooId: props.selectedBangbooId,
    bangbooRefine: props.bangbooRefine,
    slotBuffSelections: props.slotBuffSelections,
    environmentBuffIds: (props.environmentBuffs ?? []).map((item) => item.id),
    extraGains: extraGains.value,
    enemyInput: enemyInput.value,
    staggerPhase: props.staggerPhase,
    damageKind: props.damageKind,
    anomalySubKind: props.anomalySubKind,
    triggerAnomalyAgentId: props.triggerAnomalyAgentId,
    skillTalentLevelsByAgent: props.skillTalentLevelsByAgent,
    agentElements: props.agents.map(agent => [agent.id, agent.element]),
    hits: props.hits,
    flowGeneration: props.flowGeneration,
  }),
)

/**
 * 上报「最优分配 / 当前柱」两个来源的主 C 局外面板，供招式流程三选项使用。
 *
 * 定义位置在 `affixAllocEval` 之后（TDZ）：`affixAllocEval` 在本文件靠后定义，
 * 提前引用会在 setup 阶段直接抛「Cannot access before initialization」（实测踩过）。
 *
 * 报的是**算好的面板**而不是词条数：两个消费者必须拿到同一份数值（各自再叠一次会引入分叉）。
 * 只在真正算过时上报；未算过的来源报 null（选项据此禁用）。
 */
function emitPanelSourceOptions() {
  const result = affixAllocResult.value
  emit('update:panelSourceOptions', {
    expired: {
      allocation: affixAllocResultStale.value || discardedAllocation.value,
      sweep: sweepNeedsCommit.value && !!sweepResultSignature.value,
    },
    allocation: !affixAllocResultStale.value && affixAllocEval.value?.external
      ? buildPanelSourceOption(
          'allocation',
          affixAllocEval.value.external,
          allocationRollsSummary(result),
          result?.extraGains,
        )
      : null,
    sweep: !sweepNeedsCommit.value && sweepResultSignature.value && selectedEval.value?.external
      ? buildPanelSourceOption(
          'sweep',
          selectedEval.value.external,
          sweepCountsSummary(selectedCounts.value),
        )
      : null,
  })
}

/**
 * 面板展示专用上报（独立通道，不污染流程计算用的 `panelSourceOptions`）。
 *
 * 展示功能需要 ②③ 的局外 + 局内；局内（finalPanel）不在流程计算上报里，
 * 这里把词条分析侧**已算好的** external / finalPanel 一并上报（同一份数值，
 * 与词条分析侧「局内（含增益）」结果一致，展示侧不再重复计算）。
 */
const allocationResultSignature = computed(() => completedAllocation.value?.panelSignature ?? '')
const sweepResultSignature = ref('')
type DisplayPanelEvalLike = { external: PanelStats; finalPanel: PanelStats } | null | undefined

function allocationRollsSummary(result: AffixOptimizerResult | null): string {
  if (!result) return '零词条'
  const library = affixAllocResultLibrary.value.length
    ? affixAllocResultLibrary.value
    : affixLibraryEntries.value
  return formatAffixRollsSummary(library, result.rollsByEntryId)
}

function sweepCountsSummary(counts: AffixCounts | null | undefined): string {
  if (!counts) return '零词条'
  return formatAffixCountsSummary(
    { ...(counts as unknown as Record<string, number>) },
    AFFIX_SOURCE_LABELS,
  )
}

function buildDisplayPanelSourceOption(
  mode: 'allocation' | 'sweep',
  evalResult: DisplayPanelEvalLike,
  summary: string,
): SkillFlowDisplayOption | null {
  if (!evalResult?.external || !evalResult.finalPanel) return null
  if (mode === 'allocation' ? affixAllocResultStale.value : sweepNeedsCommit.value || !sweepResultSignature.value) return null
  return {
    mode,
    // 展示通道（招式流程「查看面板」②③）用游戏面板；计算通道走 buildPanelSourceOption，仍是折算前基准
    mainExternal: displayPanelOf(evalResult.external, mode),
    finalPanel: evalResult.finalPanel,
    label: mode === 'allocation' ? `最优分配（${summary}）` : `当前柱（${summary}）`,
    signature: mode === 'allocation' ? allocationResultSignature.value : sweepResultSignature.value,
  }
}

function emitDisplayPanelSources() {
  const result = affixAllocResult.value
  emit('update:displayPanelSources', {
    allocation: buildDisplayPanelSourceOption(
      'allocation',
      affixAllocEval.value,
      allocationRollsSummary(result),
    ),
    sweep: buildDisplayPanelSourceOption(
      'sweep',
      selectedEval.value,
      sweepCountsSummary(selectedCounts.value),
    ),
  })
}

function buildPanelSourceOption(
  mode: 'allocation' | 'sweep',
  mainExternal: PanelStats,
  summary: string,
  extraGainsForOption?: ExtraBuffGain[],
): SkillFlowPanelOption {
  return {
    mode,
    mainExternal,
    label: mode === 'allocation' ? `最优分配（${summary}）` : `当前柱（${summary}）`,
    signature: mode === 'allocation' ? allocationResultSignature.value : sweepResultSignature.value,
    extraGains: extraGainsForOption,
  }
}

/** 选项 tooltip 里的词条名（与 `affixKeyLabel` 同口径，命破/锋御的局外大% 由词条键区分） */
const AFFIX_SOURCE_LABELS: Record<string, string> = {
  atkFlat: '攻击力',
  hpFlat: '生命值',
  defFlat: '防御力',
  atkPercent: '局外大攻击',
  hpPercent: '局外大生命',
  defPercent: '局外大防御',
  pen: '穿透值',
  critRate: '暴击',
  critDmg: '爆伤',
  mastery: '精通',
  dmgBonus: '增伤',
  penRate: '穿透率',
  reduceDefense: '减防',
  resPen: '抗性穿透',
}

const skillFlowHitMapState = ref<ReturnType<typeof evaluateFlowHitMaps>>({ map: {}, results: {} })
let pendingSkillFlowEmit = false

/**
 * 流程命中的上下文指纹：`hitEvalCache` 的令牌来源，也是 `skillFlowHitFingerprint` 的一半。
 *
 * **字段表已抽到 `buildSkillFlowHitContextSignature`**（单点维护，测试直接盯它）：
 * 这里只负责从**响应式来源**逐字段取值 —— 读 props / ref 才会建立依赖；
 * 若改成从 `evalCtx` 取（深解包后的原始对象），配置变了签名也不变，会命中过期结果。
 */
const skillFlowContextFingerprint = computed(() => props.flowCalculationRuntime?.signature ?? '')

const skillFlowHitFingerprint = computed(() => {
  if (!isSectionActive.value) return 'inactive'
  return JSON.stringify({
    context: skillFlowContextFingerprint.value,
    flowGeneration: props.flowGeneration,
    hits: (props.hits ?? []).map(buildHitEvalFingerprint),
  })
})

function recomputeSkillFlowHitMaps() {
  skillFlowHitMapState.value = isSectionActive.value
    ? evaluateFlowHitMaps(props.flowCalculationRuntime, props.hits)
    : { map: {}, results: {} }
}

function emitSkillFlowHitMaps() {
  if (!isSectionActive.value) return
  if (sweepComputing.value) {
    pendingSkillFlowEmit = true
    return
  }
  pendingSkillFlowEmit = false
  recomputeSkillFlowHitMaps()
  const { map, results } = skillFlowHitMapState.value
  emit('update:hitDamages', map)
  emit('update:hitCalcResults', results)
}

watch(
  skillFlowHitFingerprint,
  () => {
    if (!isSectionActive.value) {
      skillFlowHitMapState.value = { map: {}, results: {} }
      return
    }
    if (skillFlowEmitTimer) clearTimeout(skillFlowEmitTimer)
    skillFlowEmitTimer = setTimeout(() => {
      emitSkillFlowHitMaps()
    }, SKILL_FLOW_EMIT_DEBOUNCE_MS)
  },
  { immediate: true },
)

watch([sweepComputing, isSectionActive], ([computing, active]) => {
  if (computing || !active) return
  if (!pendingSkillFlowEmit && !skillFlowEmitTimer) return
  if (skillFlowEmitTimer) clearTimeout(skillFlowEmitTimer)
  skillFlowEmitTimer = setTimeout(() => {
    emitSkillFlowHitMaps()
  }, SKILL_FLOW_EMIT_DEBOUNCE_MS)
})

function metricOf(result: DamageCalcResult, grandTotal?: number) {
  if (typeof grandTotal === 'number' && Number.isFinite(grandTotal)) return grandTotal
  if (sweepDamageKind.value === 'direct') return result.directDamageExpected
  if (anomalyChartMetric.value === 'disorder') return result.disorderExpected
  if (anomalyChartMetric.value === 'turbulence') return result.turbulenceExpected
  if (anomalyChartMetric.value === 'anomalyRelease') return result.anomalyReleaseExpected
  if (anomalyChartMetric.value === 'radiance') return result.radianceExpected
  if (anomalyChartMetric.value === 'additionalDamage') return result.additionalDamageExpected ?? 0
  return result.attributeAnomalyExpected
}

type AffixEvalSnapshot = {
  result: DamageCalcResult
  grandTotal: number
  eventLines: OptimalEventDamageLine[]
}

/**
 * 事件模式下按「统计事件」筛选求和；非事件模式走原 metric。
 *
 * 词条分析页的组合试算不依赖扫掠柱图勾选（那边事件列表来自柱体，
 * 未跑扫掠时 `selectedChartEventIds` 常为空 → 以前会算出 0→0）。
 * 与「全词条收益」同口径：一律流程全部事件总伤。
 */
function resolveAffixMetricDamage(evaled: AffixEvalSnapshot) {
  if (!hasEventMode.value || !evaled.eventLines?.length) {
    return metricOf(evaled.result, evaled.grandTotal)
  }
  if (sectionMode.value === 'allocation') {
    return evaled.grandTotal
  }
  const ids = new Set(selectedChartEventIds.value)
  if (!ids.size) return evaled.grandTotal
  return evaled.eventLines
    .filter((line) => ids.has(line.eventId))
    .reduce((sum, line) => sum + line.total, 0)
}

const mainStatEventScopeHint = computed(() => {
  if (!hasEventMode.value) return ''
  if (sectionMode.value === 'allocation') {
    return '按全部统计事件计算'
  }
  if (!selectedChartEventIds.value.length) {
    return '未勾选柱图事件，已按全部事件回退'
  }
  if (selectedChartEventIds.value.length === chartEventOptions.value.length) {
    return '按全部统计事件计算'
  }
  return `按已选 ${selectedChartEventIds.value.length} 个统计事件计算`
})

const filteredEventAffixImpact = computed(() => {
  if (!hasEventMode.value || !selectedChartEventIds.value.length) {
    return eventAffixImpact.value
  }
  const ids = new Set(selectedChartEventIds.value)
  return eventAffixImpact.value.filter((row) => ids.has(row.eventId))
})

/**
 * 主属性组合试算状态：词条分析页（`allocation`）与扫掠柱图（`sweep`）各一份，互不共用。
 *
 * 此前两侧共用一份草稿 / 排行 / 筛选，切模式会把一侧的选择带跑到另一侧；
 * 用户口径 2026-09-15「两个是独立的，不要共用数据」。
 * 模板仍引用旧变量名（`combinedMainStatDraft` 等），由下方代理 computed 转发到当前模式实例，
 * 因此模板两套 UI 各自操作的是「当前模式」那份状态。
 */
type MainComboRankingRow = {
  slot4: string
  slot5: string
  slot6: string
  summaryLabel: string
  damageDelta: number
  percentDelta: number
}

interface MainComboState {
  /** 试算草稿（4/5/6 主属性） */
  draft: TrialMainStats
  /** 试算草稿的 2 件套 */
  twoPieceId: string
  /** 排行候选（4/5/6 各槽位允许的主属性） */
  rankingSlot4Ids: DriveDiscSlot4StatId[]
  rankingSlot5Ids: FifthChoice[]
  rankingSlot6Ids: DriveDiscSlot6StatId[]
  /** 排行试算使用的 2 件套（单选） */
  rankingTwoPieceId: string
  rankingNote: string
  rankings: MainComboRankingRow[]
  showRankings: boolean
  rankingsExpanded: boolean
  /** 2 件套选择弹窗开合 */
  twoPiecePickerOpen: boolean
  rankingTwoPiecePickerOpen: boolean
}

function createMainComboState(): MainComboState {
  return {
    draft: createEmptyAffixDriveDiscMainStats(),
    twoPieceId: 'none',
    rankingSlot4Ids: DRIVE_DISC_SLOT_4_OPTIONS.map((item) => item.id),
    rankingSlot5Ids: DRIVE_DISC_SLOT_5_OPTIONS.map((item) => item.id),
    rankingSlot6Ids: DRIVE_DISC_SLOT_6_OPTIONS.map((item) => item.id),
    rankingTwoPieceId: 'none',
    rankingNote: '',
    rankings: [],
    showRankings: false,
    rankingsExpanded: false,
    twoPiecePickerOpen: false,
    rankingTwoPiecePickerOpen: false,
  }
}

const allocationMainCombo = reactive<MainComboState>(createMainComboState())
const sweepMainCombo = reactive<MainComboState>(createMainComboState())

/** 当前模式对应的组合试算状态实例 */
const mainCombo = computed<MainComboState>(() =>
  sectionMode.value === 'allocation' ? allocationMainCombo : sweepMainCombo,
)

/** 以下代理 computed：让模板 / 旧函数继续用既有名字读写「当前模式」那份状态 */

const combinedMainStatDraft = computed<TrialMainStats>(() => mainCombo.value.draft)

const combinedMainStatDraftTwoPieceId = computed<string>({
  get: () => mainCombo.value.twoPieceId,
  set: (value) => {
    mainCombo.value.twoPieceId = value
  },
})

const combinedMainStatRankings = computed<MainComboRankingRow[]>({
  get: () => mainCombo.value.rankings,
  set: (value) => {
    mainCombo.value.rankings = value
  },
})

const showCombinedMainStatRankings = computed<boolean>({
  get: () => mainCombo.value.showRankings,
  set: (value) => {
    mainCombo.value.showRankings = value
  },
})

const rankingSlot4Ids = computed<DriveDiscSlot4StatId[]>({
  get: () => mainCombo.value.rankingSlot4Ids,
  set: (value) => {
    mainCombo.value.rankingSlot4Ids = value
  },
})

const rankingSlot5Ids = computed<FifthChoice[]>({
  get: () => mainCombo.value.rankingSlot5Ids,
  set: (value) => {
    mainCombo.value.rankingSlot5Ids = value
  },
})

const rankingSlot6Ids = computed<DriveDiscSlot6StatId[]>({
  get: () => mainCombo.value.rankingSlot6Ids,
  set: (value) => {
    mainCombo.value.rankingSlot6Ids = value
  },
})

const combinedRankingsExpanded = computed<boolean>({
  get: () => mainCombo.value.rankingsExpanded,
  set: (value) => {
    mainCombo.value.rankingsExpanded = value
  },
})

/** 限定组合排行时使用的 2 件套（单选，替换当前 2 件套数值参与计算） */
const rankingTwoPieceId = computed<string>({
  get: () => mainCombo.value.rankingTwoPieceId,
  set: (value) => {
    mainCombo.value.rankingTwoPieceId = value
  },
})

const combinedTwoPiecePickerOpen = computed<boolean>({
  get: () => mainCombo.value.twoPiecePickerOpen,
  set: (value) => {
    mainCombo.value.twoPiecePickerOpen = value
  },
})

const rankingTwoPiecePickerOpen = computed<boolean>({
  get: () => mainCombo.value.rankingTwoPiecePickerOpen,
  set: (value) => {
    mainCombo.value.rankingTwoPiecePickerOpen = value
  },
})

const mainCandidates = computed(() => {
  const ids = new Set(library.value.defaults.map(e => e.id))
  return {
    slot4MainStat: DRIVE_DISC_SLOT_4_OPTIONS.filter(o => ids.has('main:slot4:' + o.id)),
    slot5MainStat: DRIVE_DISC_SLOT_5_OPTIONS.filter(o => ids.has('main:slot5:' + (isDiscElement(o.id) ? 'dmgBonus' : o.id))),
    slot6MainStat: DRIVE_DISC_SLOT_6_OPTIONS.filter(o => ids.has('main:slot6:' + o.id)),
  }
})
const trialTwoPieces = computed(() => props.driveDiscs.filter(d =>
  d.id === 'none' || d.id === currentTwoPieceId.value || library.value.sets.two.some(item => item.id === d.id)))
const rankingSlot4Options = computed(() => {
  const allowed = new Set(rankingSlot4Ids.value)
  return mainCandidates.value.slot4MainStat.filter((item) => allowed.has(item.id))
})

const rankingSlot5Options = computed(() => {
  const allowed = new Set(rankingSlot5Ids.value)
  return mainCandidates.value.slot5MainStat.filter((item) => allowed.has(item.id))
})

const rankingSlot6Options = computed(() => {
  const allowed = new Set(rankingSlot6Ids.value)
  return mainCandidates.value.slot6MainStat.filter((item) => allowed.has(item.id))
})

const rankingComboCount = computed(() => {
  const n4 = rankingSlot4Options.value.length
  const n5 = rankingSlot5Options.value.length
  const n6 = rankingSlot6Options.value.length
  if (!n4 || !n5 || !n6) return 0
  let count = n4 * n5 * n6
  const currentInRange =
    rankingSlot4Options.value.some((item) => item.id === activeDriveDiscMainStats.value.slot4MainStat) &&
    rankingSlot5Options.value.some((item) => item.id === activeDriveDiscMainStats.value.slot5MainStat) &&
    rankingSlot6Options.value.some((item) => item.id === activeDriveDiscMainStats.value.slot6MainStat)
  if (currentInRange && rankingTwoPieceId.value === currentTwoPieceId.value) count -= 1
  return count
})

const currentTwoPieceId = computed(() => mainSlot.value.twoPieceDriveDiscId)

watch(
  currentTwoPieceId,
  (id) => {
    // 两个模式的排行 2 件套都跟随「当前 2 件套」初始化/重置；各自修改互不影响
    allocationMainCombo.rankingTwoPieceId = id
    sweepMainCombo.rankingTwoPieceId = id
  },
  { immediate: true },
)

function resolveTwoPieceLabel(id: string) {
  if (id === 'none') return '不佩戴'
  return props.driveDiscs.find((item) => item.id === id)?.name ?? id
}

function resolveTwoPieceAvatar(id: string) {
  if (id === 'none') return null
  return props.driveDiscs.find((item) => item.id === id)?.avatar_image ?? null
}

function selectCombinedTwoPiece(id: string) {
  mainCombo.value.twoPieceId = id
}

function selectRankingTwoPiece(id: string) {
  mainCombo.value.rankingTwoPieceId = id
}

function isRankingSlotOptionSelected(slot: 4 | 5 | 6, id: string) {
  if (slot === 4) return mainCombo.value.rankingSlot4Ids.includes(id as DriveDiscSlot4StatId)
  if (slot === 5) return mainCombo.value.rankingSlot5Ids.includes(id as FifthChoice)
  return mainCombo.value.rankingSlot6Ids.includes(id as DriveDiscSlot6StatId)
}

function toggleRankingSlotOption(slot: 4 | 5 | 6, id: string) {
  if (slot === 4) {
    const next = new Set(mainCombo.value.rankingSlot4Ids)
    const statId = id as DriveDiscSlot4StatId
    if (next.has(statId)) {
      if (next.size <= 1) return
      next.delete(statId)
    } else {
      next.add(statId)
    }
    mainCombo.value.rankingSlot4Ids = [...next]
    return
  }
  if (slot === 5) {
    const next = new Set(mainCombo.value.rankingSlot5Ids)
    const statId = id as FifthChoice
    if (next.has(statId)) {
      if (next.size <= 1) return
      next.delete(statId)
    } else {
      next.add(statId)
    }
    mainCombo.value.rankingSlot5Ids = [...next]
    return
  }
  const next = new Set(mainCombo.value.rankingSlot6Ids)
  const statId = id as DriveDiscSlot6StatId
  if (next.has(statId)) {
    if (next.size <= 1) return
    next.delete(statId)
  } else {
    next.add(statId)
  }
  mainCombo.value.rankingSlot6Ids = [...next]
}

function selectAllRankingSlotOptions(slot: 4 | 5 | 6) {
  if (slot === 4) mainCombo.value.rankingSlot4Ids = DRIVE_DISC_SLOT_4_OPTIONS.map((item) => item.id)
  else if (slot === 5) mainCombo.value.rankingSlot5Ids = DRIVE_DISC_SLOT_5_OPTIONS.map((item) => item.id)
  else mainCombo.value.rankingSlot6Ids = DRIVE_DISC_SLOT_6_OPTIONS.map((item) => item.id)
}

const MAIN_STAT_SLOTS = [
  { key: 'slot4MainStat', title: '4号位', options: DRIVE_DISC_SLOT_4_OPTIONS },
  { key: 'slot5MainStat', title: '5号位', options: DRIVE_DISC_SLOT_5_OPTIONS },
  { key: 'slot6MainStat', title: '6号位', options: DRIVE_DISC_SLOT_6_OPTIONS },
] as const

const diffPending = ref(false)
const diffAnalysis = ref<ReturnType<typeof computeDiffAnalysis> | null>(null)
const mainStatDiff = ref<ReturnType<typeof mainStatDiffBuilder> | null>(null)
const showMainStatDiff = ref(false)
const mainStatDiffLoading = ref(false)
const benefitData = ref<ReturnType<typeof computeBenefitCurves> | null>(null)

/** 词条分配模式：输入与提交状态 */
const affixAllocTotalRolls = ref(30)
const affixAllocDetailTab = ref<'curve' | 'process'>('curve')
interface AllocationRequest {
  inputKey: string
}
const completedAllocation = ref<(AllocationRequest & {
  panelSignature: string
  result: AffixOptimizerResult
  entries: AffixLibraryEntry[]
  elapsedMs: number
}) | null>(null)
const pendingAllocation = ref<AllocationRequest | null>(null)
const allocationFailure = ref<(AllocationRequest & { message: string }) | null>(null)
const affixAllocLoading = computed(() => pendingAllocation.value !== null)
const discardedAllocation = ref(false)
const affixAllocResult = computed(() => completedAllocation.value?.result ?? null)
const affixAllocResultStale = computed(() => {
  const saved = completedAllocation.value
  return !!saved && saved.inputKey !== allocationInputKey()
})

/* ---------- 词条配比分析状态的持久化 + URL 同步（2026-10-05 用户要求） ----------
 * 刷新后这批 UI 状态原本会重置回默认值；现在：
 * - **localStorage**（zzz-hp-flow-analysis-ui）：总词条数 / 收益评估档位 / 扫掠 456 / 扫掠伤害模式 /
 *   扫掠面板来源 / 直伤与异常的手填分配 —— 纯输入类，落盘后下次进来原样恢复；
 * - **URL `?mode=sweep`**：模式切换（词条分析 ↔ 扫掠柱图）写 URL，可分享直达、刷新不丢。
 * 求解结果（affixAllocResult）不持久化：依赖太多上下文，恢复旧数字反而误导。
 */
const FLOW_ANALYSIS_UI_KEY = 'zzz-hp-flow-analysis-ui'

interface FlowAnalysisUiState {
  totalRolls?: number
  benefitStep?: number
  benefitMode?: 'new' | 'current'
  benefitCurrentMetric?: 'single' | 'total'
  benefitView?: 'table' | 'curve'
  sweepMainStats?: { slot4MainStat: string; slot5MainStat: string; slot6MainStat: string }
  sweepMainStatsTouched?: boolean
  sweepDamageKind?: 'direct' | 'anomaly'
  sweepPanelSource?: 'imported' | 'initial'
  directAlloc?: Partial<DirectAllocState>
  anomalyAlloc?: Partial<AnomalyAllocState>
}

function loadFlowAnalysisUi(): FlowAnalysisUiState | null {
  try {
    const raw = localStorage.getItem(FLOW_ANALYSIS_UI_KEY)
    return raw ? (JSON.parse(raw) as FlowAnalysisUiState) : null
  } catch {
    return null
  }
}

function saveFlowAnalysisUi(state: FlowAnalysisUiState) {
  try {
    localStorage.setItem(FLOW_ANALYSIS_UI_KEY, JSON.stringify(state))
  } catch {
    /* 存不下就只当次会话生效 */
  }
}

/**
 * 最优分配结果的收起态（2026-10-01 用户要求）：求解完成后可把结果详情折叠，
 * 只留「最优总伤 / 提升」摘要行。重新求解时自动展开。
 */
const affixAllocCollapsed = ref(false)

/**
 * 求解计时（纯界面，不落盘、不参与计算）。
 *
 * 口径：从「点下按钮」到「求解返回」的墙钟时间，**包含**取样、预测、复算和换档，
 * 不包含之后的渲染。中止时不留时间（没有结果就没有耗时可言）。
 */
const affixAllocStartedAt = ref<number | null>(null)
const affixAllocElapsedMs = computed(() => completedAllocation.value?.elapsedMs ?? null)
const affixAllocTickMs = ref<number | null>(null)
let affixAllocTickTimer: ReturnType<typeof setInterval> | null = null

function startAllocTimer() {
  stopAllocTimer() // 清掉上一条（含没清干净的 interval）
  affixAllocStartedAt.value = performance.now()
  affixAllocTickMs.value = 0
  affixAllocTickTimer = setInterval(() => {
    if (affixAllocStartedAt.value != null) {
      affixAllocTickMs.value = performance.now() - affixAllocStartedAt.value
    }
  }, 200)
}

function stopAllocTimer() {
  if (affixAllocTickTimer != null) {
    clearInterval(affixAllocTickTimer)
    affixAllocTickTimer = null
  }
  affixAllocStartedAt.value = null
  affixAllocTickMs.value = null
}
/**
 * 词条搜索设置（本机独立存盘）：预设 + 搜索参数 + 高级区展开状态。
 *
 * 预设与手动参数的行为见 docs/guides/词条分析使用说明.md。
 */
const affixSearchSettings = ref<AffixSearchSettings>(loadAffixSearchSettings())
/** 当前生效的三项参数：预设直取预设表，自定义取用户值 */
const affixSearchParams = computed<AffixSearchParams>(() =>
  effectiveAffixSearchParams(affixSearchSettings.value),
)

function persistAffixSearchSettings() {
  saveAffixSearchSettings(affixSearchSettings.value)
}

function setAffixSearchPreset(preset: AffixSearchSettings['preset']) {
  // 切到自定义时，从「当前生效值」起步，避免丢掉另外两项
  const custom = preset === 'custom'
    ? { ...effectiveAffixSearchParams(affixSearchSettings.value) }
    : affixSearchSettings.value.custom
  affixSearchSettings.value = { ...affixSearchSettings.value, preset, custom }
  persistAffixSearchSettings()
}

function onAffixSearchPresetChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  if (isAffixSearchPresetId(value)) setAffixSearchPreset(value)
}

/** 改任一项都视为「自定义」，并从当前生效值起步 */
function setAffixSearchCustom(patch: Partial<AffixSearchParams>) {
  const base = affixSearchSettings.value.preset === 'custom'
    ? affixSearchSettings.value.custom
    : effectiveAffixSearchParams(affixSearchSettings.value)
  affixSearchSettings.value = {
    ...affixSearchSettings.value,
    preset: 'custom',
    custom: resolveAffixSearchParams({ ...base, ...patch }),
  }
  persistAffixSearchSettings()
}

/** 高级设置弹窗开合（不落盘：弹窗状态没必要持久化） */
const affixSearchAdvancedOpen = ref(false)

/** 求解进度（仅求解中刷新） */
const affixAllocProgress = ref<AffixOptimizerProgress | null>(null)
/** 进度刷新间隔（毫秒）：求解每个时间片都回调，逐次刷新会拖慢求解本身 */
const AFFIX_ALLOC_PROGRESS_THROTTLE_MS = 100
let lastProgressAt = 0
let affixAllocAbort: AbortController | null = null
/** 最近一次追加求解用的条目，结果表按这个显示 */
const affixAllocResultLibrary = computed(() => completedAllocation.value?.entries ?? [])


const gameAffixSettings = ref(loadGameAffixRulesSettings())

const affixBenefitTable = ref<AffixBenefitTableData | null>(null)
/** 逐档收益曲线：按需补算（首屏不算），失效时置 null */
const affixBenefitSeries = ref<AffixBenefitSeries[] | null>(null)
/** 上面这份曲线属于哪一组（曲线只做组内对比，换组要重算） */
const affixBenefitSeriesGroup = ref('')
const affixBenefitSeriesKind = ref<'new' | 'current'>('new')
/** 上面这份曲线是按几档算的（档数变了要重算） */
const affixBenefitSeriesRolls = ref(0)
/** 曲线补算中（首屏不算曲线，切到「收益曲线」时才补） */
const affixBenefitSeriesLoading = ref(false)
const affixBenefitLoading = ref(false)
const affixBenefitStep = ref(1)
const affixBenefitMode = ref<'new' | 'current'>('new')
const affixBenefitCurrentMetric = ref<'single' | 'total'>('single')
const affixBenefitView = ref<'table' | 'curve'>('table')

/* ---------- 恢复持久化的 UI 状态（在所有相关 ref 声明之后执行一次） ---------- */
const savedFlowUi = loadFlowAnalysisUi()
if (savedFlowUi) {
  if (savedFlowUi.totalRolls != null && Number.isFinite(savedFlowUi.totalRolls)) {
    affixAllocTotalRolls.value = Math.max(1, Math.min(60, Math.round(savedFlowUi.totalRolls)))
  }
  if (
    savedFlowUi.benefitStep != null &&
    [1, 4, 6, 10].includes(savedFlowUi.benefitStep)
  ) {
    affixBenefitStep.value = savedFlowUi.benefitStep
  }
  if (savedFlowUi.benefitMode === 'new' || savedFlowUi.benefitMode === 'current') {
    affixBenefitMode.value = savedFlowUi.benefitMode
  }
  if (savedFlowUi.benefitCurrentMetric === 'single' || savedFlowUi.benefitCurrentMetric === 'total') {
    affixBenefitCurrentMetric.value = savedFlowUi.benefitCurrentMetric
  }
  if (savedFlowUi.benefitView === 'table' || savedFlowUi.benefitView === 'curve') {
    affixBenefitView.value = savedFlowUi.benefitView
  }
  if (savedFlowUi.sweepMainStats) {
    const m = savedFlowUi.sweepMainStats
    sweepMainStats.value = {
      slot4MainStat: (m.slot4MainStat || '') as DriveDiscSlot4StatId,
      slot5MainStat: m.slot5MainStat === 'dmgBonus' && isDiscElement(mainAgent.value?.element)
        ? mainAgent.value.element : (m.slot5MainStat || '') as FifthChoice,
      slot6MainStat: (m.slot6MainStat || '') as DriveDiscSlot6StatId,
    }
    sweepMainStatsTouched.value = Boolean(savedFlowUi.sweepMainStatsTouched)
  }
  if (savedFlowUi.sweepDamageKind === 'direct' || savedFlowUi.sweepDamageKind === 'anomaly') {
    sweepDamageKind.value = savedFlowUi.sweepDamageKind
  }
  if (
    savedFlowUi.sweepPanelSource === 'imported' ||
    savedFlowUi.sweepPanelSource === 'initial'
  ) {
    sweepPanelSource.value = savedFlowUi.sweepPanelSource
  }
  if (savedFlowUi.directAlloc) {
    Object.assign(directAlloc, savedFlowUi.directAlloc)
  }
  if (savedFlowUi.anomalyAlloc) {
    Object.assign(anomalyAlloc, savedFlowUi.anomalyAlloc)
  }
}

/** 当前词条收益只在使用「词条导入」时允许；面板导入暂不支持，界面禁用并给出提示。 */
const affixCurrentBenefitSourceKind = computed(() => resolveActivePanelSourceKind(
  mainSlot.value.agentId ? props.slotPanels?.[mainSlot.value.agentId] : undefined,
))
const affixCurrentBenefitAllowed = computed(() => affixCurrentBenefitSourceKind.value === 'affixDerived')
const affixCurrentBenefitBlockedHint = computed(() => {
  if (affixCurrentBenefitAllowed.value) return ''
  return affixCurrentBenefitSourceKind.value === 'imported'
    ? '当前使用「面板导入」，暂不支持「当前词条收益」；请切换到「词条导入」或使用「新增词条收益」。'
    : '当前没有可用的「词条导入」记录，暂不支持「当前词条收益」；请先完成词条导入或使用「新增词条收益」。'
})
watch(affixCurrentBenefitAllowed, (allowed) => {
  if (!allowed && affixBenefitMode.value === 'current') affixBenefitMode.value = 'new'
}, { immediate: true })

/** 汇集当前可持久化的 UI 状态并落盘（每次变更后调用） */
function persistFlowAnalysisUi() {
  saveFlowAnalysisUi({
    totalRolls: affixAllocTotalRolls.value,
    benefitStep: affixBenefitStep.value,
    benefitMode: affixBenefitMode.value,
    benefitCurrentMetric: affixBenefitCurrentMetric.value,
    benefitView: affixBenefitView.value,
    sweepMainStats: { ...sweepMainStats.value },
    sweepMainStatsTouched: sweepMainStatsTouched.value,
    sweepDamageKind: sweepDamageKind.value ?? undefined,
    sweepPanelSource: sweepPanelSource.value,
    directAlloc: { ...directAlloc },
    anomalyAlloc: { ...anomalyAlloc },
  })
}

/** localStorage 写入节流：连续改输入（每条一个字）只在停顿后落一次盘 */
let persistFlowUiTimer: ReturnType<typeof setTimeout> | null = null

function schedulePersistFlowAnalysisUi() {
  if (persistFlowUiTimer) clearTimeout(persistFlowUiTimer)
  persistFlowUiTimer = setTimeout(persistFlowAnalysisUi, 400)
}

watch(
  [
    affixAllocTotalRolls,
    affixBenefitStep,
    affixBenefitMode,
    affixBenefitCurrentMetric,
    affixBenefitView,
    sweepMainStats,
    sweepMainStatsTouched,
    sweepDamageKind,
    sweepPanelSource,
    directAlloc,
    anomalyAlloc,
  ],
  schedulePersistFlowAnalysisUi,
  { deep: true },
)

/** 词条分配模式的基线：从零词条开始（回答「N 个词条怎么分」） */
const affixAllocBaseCounts = computed(() => createEmptyAffixCounts())

/** 词条分配模式的评估结果（用于计算过程页签） */
const affixAllocEval = computed(() => {
  const result = affixAllocResult.value
  if (!result) return null
  return evaluateAffixCounts(allocationContext.value, result.counts, result.panelDeltas, result.valuePerCount, result.extraGains)
})

/**
 * 主属性组合试算 / 排行的副词条基线：
 * - 词条分析页沿用原配装，不叠加求解词条。
 * - 扫掠柱图：沿用 analysisCounts（点柱 / 预览）
 */
const comboBaselineCounts = computed(() => {
  if (sectionMode.value === 'allocation') {
    return affixAllocBaseCounts.value
  }
  return analysisCounts.value
})

// 只允许显式的初始面板，或能从原配装完整复现的词条面板。
const comboUnavailableReason = computed(() => {
  const ctx = evalCtx.value
  const slot = mainSlot.value
  const initial = sectionMode.value === 'sweep' && sweepPanelSource.value === 'initial'
  const source = props.slotPanels?.[slot.agentId]
  return loadoutProblem(ctx, source, attributeLabel, initial)
})

const extraFlowIds = ref<string[]>([])
const flowWeights = reactive(new Map<string, number>())
const currentFlow = computed(() => props.optimizerFlows?.find(flow => flow.current))
const constraintFlow = computed(() => ({ id: currentFlow.value?.id ?? 'current', hits: props.hits ?? [] }))
const flowSelection = computed(() => {
  if (!extraFlowIds.value.length) return []
  const selected = (props.optimizerFlows ?? []).filter(f => f.current || extraFlowIds.value.includes(f.id))
  return selected.sort((a, b) => Number(b.current) - Number(a.current) || a.id.localeCompare(b.id))
    .map(f => ({ id: f.id, name: f.name, weight: flowWeights.get(f.id) ?? 1, ...f.resolve() }))
})
const selectedFlowProblem = computed(() => {
  if (!extraFlowIds.value.length) return currentFlow.value?.resolve().problem ?? ''
  if (flowSelection.value.length !== extraFlowIds.value.length + 1) return '所选流程已变化，请重新选择。'
  return flowSelection.value.find(flow => flow.problem)?.problem ?? ''
})
function solverContext() {
  if (theoryFlowIssue.value) throw new Error(theoryFlowIssue.value)
  return prepareFlowObjective(allocationContext.value, flowSelection.value)
}
function setWeight(id: string, event: Event) {
  flowWeights.set(id, (event.target as HTMLInputElement).valueAsNumber)
}
watch(() => props.flowGeneration, () => {
  extraFlowIds.value = []
  flowWeights.clear()
})
watch(() => props.optimizerFlows?.map(f => f.id), ids => {
  if (extraFlowIds.value.some(id => !ids?.includes(id))) extraFlowIds.value = []
})
const limitsByAgent = reactive(new Map<string,AffixAttributeLimit[]>())
// “本次新增 3 档”和“最终共 3 档”不可互相套用。重新分配与重建共用总数。
const rollLimitsByAgent = reactive(new Map<string, { append: AffixRollLimit[]; total: AffixRollLimit[] }>())
function rollRules(agentId: string, mode: TheoryMode) {
  return rollLimitsByAgent.get(agentId)?.[mode === 'append' ? 'append' : 'total'] ?? []
}
function setRollLimits(agentId: string, mode: TheoryMode, rules: AffixRollLimit[]) {
  const byScope = rollLimitsByAgent.get(agentId)
  if (byScope) byScope[mode === 'append' ? 'append' : 'total'] = rules
}
const attributeLimits = computed<AffixAttributeLimit[]>({
  get: () => limitsByAgent.get(mainSlot.value.agentId) ?? [],
  set: rules => limitsByAgent.set(mainSlot.value.agentId, rules),
})
watch(() => [props.flowGeneration, ...props.teamSlots.map(s => s.agentId)], (current, previous) => {
  if (previous && current[0] !== previous[0]) {
    limitsByAgent.clear()
    rollLimitsByAgent.clear()
  }
  for (const slot of props.teamSlots) {
    if (!limitsByAgent.has(slot.agentId)) limitsByAgent.set(slot.agentId, [])
    if (!rollLimitsByAgent.has(slot.agentId)) rollLimitsByAgent.set(slot.agentId, { append: [], total: [] })
  }
}, { immediate: true })
const limitFields = PANEL_SHOWCASE_EXTERNAL_FIELDS.flatMap(field => field.key === 'reduceDefense'
  ? [{ key: 'ignoreDefense' as const, label: '无视防御%' }, { key: field.key, label: '减防%' }] : [field])
const limitEvents = computed(() => attributeLimitEvents(constraintFlow.value, mainSlot.value.agentId))
const theoryFlowIssue = computed(() => selectedFlowProblem.value || attributeLimitEventIssue(
  attributeLimits.value, limitEvents.value, flowSelection.value[0]?.id ?? constraintFlow.value.id,
))
const attributeLabel = (key: keyof PanelStats) => limitFields.find(f => f.key === key)?.label ?? key
function describeAttributes(result: { comparison?: AttributeComparison; warnings?: AttributeComparison['rows'] }) {
  const rows = result.comparison?.rows ?? []
  const warnings = visibleAttributeWarnings(result.warnings, rows)
  return [...rows, ...warnings].map(r => {
    const scope = r.eventId ? limitEvents.value.find(e => e.id === r.eventId)?.label ?? '事件已失效' : '局外'
    const label = scope + ' ' + attributeLabel(r.key)
    const values = `${r.before ?? '未知'} → ${r.after ?? '未知'}`
    const decreased = r.before != null && r.after != null && r.after < r.before
    const state = warnings.includes(r) ? (r.unknown ? '无法比较' : '下降') :
      r.unknown ? '无法验证' : r.gap ? '未达标' : decreased ? '下降但达标' : '达标'
    return `${label} ${values}（${state}）`
  }).join(' · ')
}
function verifiedResult<T extends { comparison?: AttributeComparison; exhaustive?: boolean; truncated?: boolean }>(result: T) {
  if (result.comparison?.passed === false) throw new Error(unsatisfiedLoadoutReason(result) + '。' + describeAttributes(result))
  return result
}
const theoryFour = ref('')
const theoryTwo = ref('')
const solverTarget = ref<'theory' | 'inventory'>('theory')
const inventoryVisited = ref(false)
// 窄屏切换求解目标时仅保留一个模态层，隐藏的库存组件继续持有仓库和上次结果。
const solverDrawer = ref(false)
const inventoryVisible = computed(() =>
  hasEventMode.value && analysisTab.value === 'solve' && solverTarget.value === 'inventory',
)
watch([analysisTab, hasEventMode, () => props.workspace?.section], () => { solverDrawer.value = false })
const inventoryRunning = ref(false)
const solveMode = ref<TheoryMode>('append')
const rebuild = computed(() => solveMode.value === 'rebuild')
const replacing = computed(() => solveMode.value !== 'append')
const solveLibraryOpen = ref(false)
const allocationEntries = computed(() => library.value.append)
function rollEditorFor(agentId: string, mode: TheoryMode, budget: number | ''): RollLimitEditorState {
  const rules = rollRules(agentId, mode)
  const editor: RollLimitEditorState = {
    entries: allocationEntries.value, rules, mode, issue: '',
    available: budget !== '' && Number.isInteger(budget) && budget >= 1 && budget <= 60 ? budget : '',
  }
  if (mode === 'reallocate' && editor.available !== '') {
    try {
      const mains = props.slotPanels?.[agentId]?.affixDriveDiscMainStats
      const plan = checkedSubstatRules(allocationEntries.value, editor.available, mains, gameAffixSettings.value.extraCost)
      editor.available = plan.availableRolls
      editor.entries = plan.entries
    } catch (error) {
      // 固定主属性本身已经超出预算时，新建第一行也要拦截。
      editor.available = 0
      editor.budgetIssue = error instanceof Error ? error.message : String(error)
    }
  }
  editor.issue = checkRollLimits(editor, rules).issue
  return editor
}
const rollEditor = computed(() => rollEditorFor(mainSlot.value.agentId, solveMode.value, affixAllocTotalRolls.value))
// 只有追加词条在条件变化后仍展示上一次的结果。
const solverReportStale = computed(() => !replacing.value && affixAllocResultStale.value)
const availableSets = computed(() => library.value.sets)
function theorySetStyle(id: string) {
  if (props.workspace) return discChoiceStyle(props.driveDiscs.find(d => d.id === id))
}
const ruleName = computed(() => theoryModeNames[solveMode.value] + ' · ' + activeLibrary.value.name)
const solverFlowLabel = computed(() => {
  const current = currentFlow.value?.name || '当前流程'
  return extraFlowIds.value.length ? current + ' 等 ' + (extraFlowIds.value.length + 1) + ' 条流程' : current
})
watch(availableSets, sets => {
  if (!sets.four.some(d => d.id === theoryFour.value)) theoryFour.value = ''
  if (!sets.two.some(d => d.id === theoryTwo.value)) theoryTwo.value = ''
})
const sourceLabel = computed(() => {
  if (sectionMode.value === 'sweep' && sweepPanelSource.value === 'initial') return '初始面板'
  const source = resolveActivePanelSourceKind(props.slotPanels?.[mainSlot.value.agentId])
  return source === 'imported'
    ? '面板导入'
    : source === 'affixDerived'
      ? mainSlot.value.discBuild?.individual
        ? '逐盘录入'
        : '汇总词条'
      : '未导入面板'
})
const theoryResult = shallowRef<Awaited<ReturnType<typeof solveTheoryLoadout | typeof solveReallocation>> | null>(null)
const theoryError = ref('')
const theoryRunning = ref(false)
let theoryController: AbortController | undefined
const solverBusy = computed(() => theoryRunning.value || affixAllocLoading.value || inventoryRunning.value)
const solverIssue = computed(() => {
  if (theoryFlowIssue.value) return theoryFlowIssue.value
  if (replacing.value && comboUnavailableReason.value) return comboUnavailableReason.value
  if (props.workspace && rollEditor.value.issue) return rollEditor.value.issue
  try {
    if (rebuild.value) checkTheoryBudget(affixAllocTotalRolls.value)
    else checkedSubstatRules(allocationEntries.value, affixAllocTotalRolls.value,
      replacing.value ? allocationContext.value.driveDiscMainStats : undefined, gameAffixSettings.value.extraCost)
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
})
const affixAllocError = computed(() => {
  const failure = allocationFailure.value
  return failure && failure.inputKey === allocationInputKey()
    ? failure.message : null
})
const showAllocationResult = computed(() =>
  affixAllocLoading.value || !!affixAllocError.value || !!completedAllocation.value,
)
watch(solverTarget, (target) => {
  if (target === 'inventory') inventoryVisited.value = true
})
function startLoadoutSolve() {
  if (solverBusy.value || solverIssue.value || !hasEventMode.value) return
  if (replacing.value) return runTheory()
  return runAffixAllocation()
}
function stopTheory() {
  theoryController?.abort()
}
const theorySelection = computed<TheorySelection | null>(() => {
  if (solverTarget.value !== 'theory' || solverBusy.value || solverIssue.value) return null
  const mode = solveMode.value
  const target = { mode, index: mainSlotIndex.value, agentId: mainSlot.value.agentId }
  if (mode === 'append') {
    const saved = completedAllocation.value
    if (!saved?.result.panels || affixAllocResultStale.value || affixAllocError.value) return null
    return {
      ...target, ctx: allocationContext.value, after: saved.result.panels.after,
      rows: buildAllocationRows(saved.entries, saved.result.rollsByEntryId),
    }
  }
  const result = theoryResult.value
  if (!result || theoryError.value) return null
  return { ...target, ctx: result.ctx, rows: result.rows, after: result.panels.after }
})

function clearAppliedTheory() {
  completedAllocation.value = null
  discardedAllocation.value = false
  allocationFailure.value = null
  resetTheory()
}

function resetTheory() {
  stopTheory()
  theoryResult.value = null
  theoryError.value = ''
}
watch([selectedFlowProblem, allocationConfigFingerprint, panelSourceSignature, affixAllocTotalRolls, gameAffixSettings, theoryFour, theoryTwo,
  library, affixSearchParams, () => rollLimitsByAgent.get(mainSlot.value.agentId)?.total],
  resetTheory, { deep: true })
watch(solveMode, resetTheory, { flush: 'sync' })
onBeforeUnmount(resetTheory)
async function runTheory() {
  if (theoryRunning.value || affixAllocLoading.value || comboUnavailableReason.value || !hasEventMode.value) return
  theoryError.value = ''
  const controller = new AbortController()
  theoryController = controller
  theoryRunning.value = true
  try {
    const solve = rebuild.value ? solveTheoryLoadout : solveReallocation
    const result = await solve({
      ...theoryPreset(mainSlot.value.agentId, solveMode.value), ...solverContext(),
      extraCost: gameAffixSettings.value.extraCost,
      maxTotalRolls: Math.max(1, Math.min(60, Math.round(affixAllocTotalRolls.value))),
    }, { signal: controller.signal })
    if (!controller.signal.aborted) theoryResult.value = verifiedResult(result)
  } catch (err) {
    if (!controller.signal.aborted) theoryError.value = err instanceof Error ? err.message : '理论配装求解失败'
  } finally {
    theoryRunning.value = false
    theoryController = undefined
  }
}

const comboBaselineReady = computed(() => {
  if (comboUnavailableReason.value) return false
  if (sectionMode.value === 'allocation') {
    return hasEventMode.value
  }
  return !sweepNeedsCommit.value && Boolean(analysisCounts.value && analysisEval.value)
})

// 两个来源的面板就绪 / 失效时上报给页级（招式流程三选项据此启用与判过期；
// 面板展示专用通道同一时机一并上报）
watch(
  [
    () => affixAllocEval.value ?? null,
    () => selectedEval.value ?? null,
    allocationResultSignature,
    sweepResultSignature,
    affixAllocResultStale,
    discardedAllocation,
    sweepNeedsCommit,
    panelSourceSignature,
  ],
  () => {
    emitPanelSourceOptions()
    emitDisplayPanelSources()
  },
  { immediate: true },
)


/** 词条分配模式：收益表自动跟随上下文计算，最优分配点按钮才求解 */
function runAffixBenefitOnly() {
  if (affixBenefitLoading.value) return
  if (!affixLibraryEntries.value.length) {
    affixBenefitTable.value = null
    affixBenefitSeries.value = null
    affixBenefitSeriesGroup.value = ''
    return
  }
  affixBenefitLoading.value = true
  setTimeout(() => {
    try {
      // 只算「基线 + 逐条目 +1 档」：曲线占评估量约 85%，而折线图要等求解完成
      // 才渲染（见模板 v-if="affixAllocResult"），首屏用不到 → 需要时再补算
      affixBenefitTable.value = computeAffixBenefitTable({
        ctx: allocationContext.value,
        baseCounts: affixAllocBaseCounts.value,
        entries: affixLibraryEntries.value,
        rollsPerStep: affixBenefitStep.value,
        currentCounts: mainAffixCounts.value,
        currentMainStats: canonicalMainStats(driveDiscMainStats.value),
        maxCurveRolls: affixAllocCurveMaxRolls.value,
        includeSeries: false,
      })
      affixBenefitSeries.value = null
      affixBenefitSeriesGroup.value = ''
    } finally {
      affixBenefitLoading.value = false
    }
  }, 0)
}

/**
 * 补算逐档收益曲线（用户真的要看折线图时）。
 *
 * **只做组内对比**（2026-09-17 用户口径）：曲线只画当前分组内的条目 ——
 * 4 号位 / 5 号位 / 6 号位 / 2 件套 / 副词条 抢的不是同一份资源，混在一张图上没有可比性。
 * 换组才重算（缓存按组比对）；组内按 +1 档收益率取前 N 条由 `computeAffixBenefitSeriesForTable` 负责。
 */
function ensureAffixBenefitSeries() {
  if (affixBenefitSeriesLoading.value) return
  const table = affixBenefitTable.value
  if (!table || !table.rows.length) return
  const groups = affixAllocCurveGroups.value
  if (!groups.length) return
  // 首次（或所选组已消失）落定到「当前最强条目所在组」；落定之后跟着用户选，不自动漂移
  if (!groups.includes(affixAllocCurveGroup.value)) {
    const topGroup = affixGroupByEntryId.value.get(table.rows[0]!.entryId) ?? ''
    affixAllocCurveGroup.value = groups.includes(topGroup) ? topGroup : groups[0]!
  }
  const group = affixAllocCurveGroup.value
  const kind = affixBenefitMode.value
  const targetRolls = kind === 'current' ? affixCurrentCurveMaxRolls.value : affixAllocCurveMaxRolls.value
  if (
    affixBenefitSeries.value &&
    affixBenefitSeriesGroup.value === group &&
    affixBenefitSeriesKind.value === kind &&
    affixBenefitSeriesRolls.value === targetRolls
  ) {
    return
  }
  const input = {
    ctx: allocationContext.value,
    baseCounts: affixAllocBaseCounts.value,
    entries: affixLibraryEntries.value,
    rollsPerStep: affixBenefitStep.value,
    maxCurveRolls: targetRolls,
  }
  affixBenefitSeriesLoading.value = true
  // 换组先把上一组的线清掉：留着的话新组的标题下画的是旧组的曲线
  affixBenefitSeries.value = null
  globalThis.setTimeout(() => {
    const currentTarget = affixBenefitMode.value === 'current'
      ? affixCurrentCurveMaxRolls.value
      : affixAllocCurveMaxRolls.value
    const stale = affixBenefitMode.value !== kind || affixAllocCurveGroup.value !== group || currentTarget !== targetRolls
    try {
      if (stale) return
      const rows = affixCurveRowsOfGroup(group)
      affixBenefitSeries.value = kind === 'current'
        ? computeCurrentAffixBenefitSeriesForTable(input, { rows })
        : computeAffixBenefitSeriesForTable(input, { baselineDamage: table.baselineDamage, rows })
      affixBenefitSeriesKind.value = kind
      affixBenefitSeriesGroup.value = group
      affixBenefitSeriesRolls.value = targetRolls
    } finally {
      affixBenefitSeriesLoading.value = false
      if (stale) ensureAffixBenefitSeries()
    }
  }, 0)
}

let benefitRefreshPending = true
let affixBenefitTimer: ReturnType<typeof setTimeout> | null = null

/** 上下文变化（招式、面板、主属性等）后自动重算收益表 */
function scheduleAffixBenefitRecompute() {
  benefitRefreshPending = true
  if (sectionMode.value !== 'allocation') return
  if (affixBenefitTimer) clearTimeout(affixBenefitTimer)
  affixBenefitTimer = setTimeout(() => {
    if (sectionMode.value !== 'allocation') return
    benefitRefreshPending = false
    runAffixBenefitOnly()
  }, DIFF_EVENT_DEBOUNCE_MS)
}

// 求解和结果有效性使用同一份规则输入。收益档位、当前页签和柱图草稿均不参与。
function allocationParameters() {
  const preset = theoryPreset(mainSlot.value.agentId, 'append')
  return { ...preset, maxTotalRolls: Math.max(1, Math.min(60, Math.round(preset.budget))) }
}

function allocationInputKey() {
  return JSON.stringify({
    flowProblem: selectedFlowProblem.value,
    configuration: allocationConfigFingerprint.value,
    panel: panelSourceSignature.value,
    flows: flowSelection.value,
    // 套装搜索只影响重建，不应让已算好的追加结果过期。
    parameters: { ...allocationParameters(), searchPreset: undefined },
  })
}

watch(() => {
  const pending = pendingAllocation.value
  return pending && pending.inputKey !== allocationInputKey()
}, changed => {
  if (changed) abortAffixAllocation()
})

async function runAffixAllocation() {
  if (affixAllocLoading.value) return
  const parameters = allocationParameters()
  affixAllocTotalRolls.value = parameters.maxTotalRolls
  const request = { inputKey: allocationInputKey() }
  const panelSignature = panelSourceSignature.value
  const controller = new AbortController()
  affixAllocAbort = controller
  pendingAllocation.value = request
  allocationFailure.value = null
  affixAllocCollapsed.value = false
  startAllocTimer()
  lastProgressAt = 0
  const options = {
    signal: controller.signal,
    onProgress(progress: AffixOptimizerProgress) {
      const now = performance.now()
      if (controller.signal.aborted || now - lastProgressAt < AFFIX_ALLOC_PROGRESS_THROTTLE_MS) return
      lastProgressAt = now
      affixAllocProgress.value = progress
    },
  }
  try {
    const context = solverContext()
    const result = await solveOptimalAffixAllocationAsync({ ...context, ...parameters }, options)
    if (controller.signal.aborted || request.inputKey !== allocationInputKey()) return
    discardedAllocation.value = false
    completedAllocation.value = {
      ...request, panelSignature, result: verifiedResult(result),
      entries: parameters.entries,
      elapsedMs: performance.now() - affixAllocStartedAt.value!,
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      allocationFailure.value = { ...request, message: error instanceof Error ? error.message : '计算失败' }
    }
  } finally {
    if (affixAllocAbort === controller) finishAllocation()
  }
}

function finishAllocation() {
  stopAllocTimer()
  affixAllocAbort = null
  pendingAllocation.value = null
  affixAllocProgress.value = null
}

function abortAffixAllocation() {
  affixAllocAbort?.abort()
  finishAllocation()
}

function persistGameAffixSettings() {
  saveGameAffixRulesSettings(gameAffixSettings.value)
}

function setGameExtraCost(value: number) {
  gameAffixSettings.value = {
    ...gameAffixSettings.value,
    extraCost: clampGameExtraCost(value),
  }
  persistGameAffixSettings()
}

function setAffixBenefitStep(step: number) {
  const next = Math.max(1, Math.min(20, Math.round(step)))
  if (next === affixBenefitStep.value) return
  affixBenefitStep.value = next
  runAffixBenefitOnly()
}

/** 词条分配模式的收益曲线数据：复用收益表的逐档曲线（只画当前分组内的条目） */
const affixAllocCurveMode = ref<'cumulative' | 'marginal'>('cumulative')
/** 曲线档数（2026-09-18：可选 10 / 20 / 50，默认 20；只影响画多长，不影响求解） */
const affixAllocCurveMaxRolls = ref(20)
/** 曲线当前分组（用户选择；空串或所选组已消失时，由 `ensureAffixBenefitSeries` 落定） */
const affixAllocCurveGroup = ref('')
/** 曲线数据按需补算：未算过时为 null，模板据此显示「正在准备曲线」而不是空图 */
const affixAllocCurveData = computed(() => affixBenefitSeries.value)

/** 当前词条曲线的最大档数（取当前已投入档数的最大值） */
const affixCurrentCurveMaxRolls = computed(() => {
  let max = 1
  for (const row of affixBenefitTable.value?.rows ?? []) {
    if (row.currentRolls > 0) max = Math.max(max, Math.ceil(row.currentRolls))
  }
  return max
})

/** 曲线档数模型：当前词条曲线固定画到当前最大档数，新增词条曲线沿用 10/20/50 选择 */
const affixCurveMaxRollsModel = computed({
  get: () => affixBenefitMode.value === 'current'
    ? affixCurrentCurveMaxRolls.value
    : affixAllocCurveMaxRolls.value,
  set: (value: number) => {
    if (affixBenefitMode.value !== 'current') affixAllocCurveMaxRolls.value = value
  },
})

/** 条目 id → 组名（收益表的行只有 id，组名得回词条库查） */
const affixGroupByEntryId = computed(() => {
  const map = new Map<string, string>()
  for (const entry of affixLibraryEntries.value) map.set(entry.id, entry.group)
  return map
})

/**
 * 曲线可选的分组：当前收益表里**真有行**的组，按词条库组表顺序（与收益表筛选条同口径）；
 * 组表里没有的组名（组被删掉、条目还在）也列出来，否则那些条目在曲线上没法单独看。
 */
const affixAllocCurveGroups = computed(() => {
  const present = new Set<string>()
  for (const row of affixBenefitTable.value?.rows ?? []) {
    const name = affixGroupByEntryId.value.get(row.entryId) ?? ''
    if (name) present.add(name)
  }
  const ordered = library.value.groups
    .map((group) => group.name)
    .filter((name) => present.has(name))
  for (const name of present) {
    if (!ordered.includes(name)) ordered.push(name)
  }
  return ordered
})

/** 某分组在当前收益表里的行（曲线只画这些行 —— 组内对比） */
function affixCurveRowsOfGroup(group: string): AffixBenefitRow[] {
  return (affixBenefitTable.value?.rows ?? []).filter(
    (row) => (affixGroupByEntryId.value.get(row.entryId) ?? '') === group,
  )
}

// 折线图只在「收益曲线」子页签且已有求解结果时渲染；在那之前不必付曲线的计算成本
// 分组变化也要过这里：换组 = 换一份行子集，交给 `ensureAffixBenefitSeries` 判断要不要重算
watch(
  [affixAllocDetailTab, affixAllocResult, affixBenefitTable, affixAllocCurveGroup, affixAllocCurveMaxRolls],
  () => {
    if (affixAllocDetailTab.value !== 'curve') return
    if (!affixAllocResult.value) return
    ensureAffixBenefitSeries()
  },
  { immediate: true },
)

// 词条收益页签切到「收益曲线」时也按需补算（与求解结果里的曲线共用同一份数据与分组）
watch(
  [
    analysisTab,
    affixBenefitView,
    affixBenefitMode,
    affixBenefitTable,
    affixAllocCurveGroup,
    affixAllocCurveMaxRolls,
    affixCurrentCurveMaxRolls,
  ],
  () => {
    if (analysisTab.value !== 'benefits' || affixBenefitView.value !== 'curve') return
    ensureAffixBenefitSeries()
  },
  { immediate: true },
)

function mainStatDiffBuilder() {
  if (!comboBaselineReady.value) return null
  const counts = comboBaselineCounts.value
  if (!counts) return null
  // 与组合试算同一口径：现场按当前主属性重算，避免扫掠快照/无 hits 面板口径错位
  // （扫掠柱图模式「当前」= 独立可调的扫掠 456）
  const currentMains = activeDriveDiscMainStats.value
  const { damage: baseDmg } = evaluateMainStatComboDamage(
    {
      slot4MainStat: currentMains.slot4MainStat,
      slot5MainStat: currentMains.slot5MainStat,
      slot6MainStat: currentMains.slot6MainStat,
    },
    counts,
    currentTwoPieceId.value,
  )

  return MAIN_STAT_SLOTS.map(({ key, title, options }) => {
    const currentId = currentMains[key]
    const current = options.find((o) => o.id === currentId)
    const rows = options
      .filter((o) => o.id !== currentId && mainCandidates.value[key].some(candidate => candidate.id === o.id))
      .map((o) => {
        const nextStats: TrialMainStats = {
          slot4MainStat: currentMains.slot4MainStat,
          slot5MainStat: currentMains.slot5MainStat,
          slot6MainStat: currentMains.slot6MainStat,
          [key]: o.id,
        }
        const { damage: dmg, note } = evaluateMainStatComboDamage(nextStats, counts, currentTwoPieceId.value)
        const delta = dmg - baseDmg
        return {
          id: o.id,
          label: note ? o.label + " · " + note : o.label,
          damageDelta: delta,
          percentDelta: baseDmg > 0 ? (delta / baseDmg) * 100 : 0,
        }
      })
    return { key, title, currentLabel: current?.label ?? '—', rows }
  })
}

function buildCombinedMainStatRankings() {
  mainCombo.value.rankingNote = ''
  let failed = 0
  let unknown = 0
  if (!comboBaselineReady.value || !comboBaselineCounts.value) return []
  const counts = comboBaselineCounts.value
  const currentMains = activeDriveDiscMainStats.value
  const currentStats: TrialMainStats = {
    slot4MainStat: currentMains.slot4MainStat,
    slot5MainStat: currentMains.slot5MainStat,
    slot6MainStat: currentMains.slot6MainStat,
  }
  const { damage: baseDamage } = evaluateMainStatComboDamage(
    currentStats,
    counts,
    currentTwoPieceId.value,
  )
  const rows: {
    slot4: string
    slot5: string
    slot6: string
    summaryLabel: string
    damageDelta: number
    percentDelta: number
  }[] = []

  for (const slot4 of rankingSlot4Options.value) {
    for (const slot5 of rankingSlot5Options.value) {
      for (const slot6 of rankingSlot6Options.value) {
        if (
          slot4.id === currentStats.slot4MainStat &&
          slot5.id === currentStats.slot5MainStat &&
          slot6.id === currentStats.slot6MainStat &&
          rankingTwoPieceId.value === currentTwoPieceId.value
        ) {
          continue
        }
        const comboStats: TrialMainStats = {
          slot4MainStat: slot4.id,
          slot5MainStat: slot5.id,
          slot6MainStat: slot6.id,
        }
        const { damage, comparison, note } = evaluateMainStatComboDamage(
          comboStats,
          counts,
          rankingTwoPieceId.value,
        )
        if (!comparison.passed) {
          if (comparison.rows.some(r => r.unknown)) unknown++
          else failed++
          continue
        }
        const damageDelta = damage - baseDamage
        rows.push({
          slot4: slot4.id,
          slot5: slot5.id,
          slot6: slot6.id,
          summaryLabel: [`${slot4.label} / ${slot5.label} / ${slot6.label}`, note].filter(Boolean).join(" · "),
          damageDelta,
          percentDelta: baseDamage > 0 ? (damageDelta / baseDamage) * 100 : 0,
        })
      }
    }
  }

  if (failed || unknown) mainCombo.value.rankingNote = `已排除 ${failed} 个未达标组合、${unknown} 个无法验证的组合。`
  return rows.sort((a, b) => b.damageDelta - a.damageDelta)
}

function recomputeDiffAnalysis() {
  if (detailTab.value !== 'diff' || !analysisCounts.value || !sweepDamageKind.value) {
    diffAnalysis.value = null
    mainStatDiff.value = null
    showMainStatDiff.value = false
    return
  }
  diffAnalysis.value = computeDiffAnalysis(
    sweepContext.value,
    analysisCounts.value,
    sweepDamageKind.value,
    anomalyChartMetric.value,
    hasEventMode.value ? selectedChartEventIds.value : null,
  )
}

function loadMainStatDiff() {
  if (!comboBaselineReady.value) return
  mainStatDiffLoading.value = true
  window.setTimeout(() => {
    try {
      if (mainCombo.value !== sweepMainCombo || !comboBaselineReady.value) return
      mainStatDiff.value = mainStatDiffBuilder()
      showMainStatDiff.value = mainStatDiff.value !== null
    } finally {
      mainStatDiffLoading.value = false
    }
  }, 0)
}

function scheduleDiffRecompute() {
  if (diffTimer) clearTimeout(diffTimer)
  const delay = hasEventMode.value ? DIFF_EVENT_DEBOUNCE_MS : DIFF_DEBOUNCE_MS
  diffPending.value = true
  diffTimer = setTimeout(() => {
    try {
      recomputeDiffAnalysis()
    } finally {
      diffPending.value = false
    }
  }, delay)
}

function recomputeBenefitData() {
  if (detailTab.value !== 'curve' || !analysisCounts.value || !sweepDamageKind.value) {
    benefitData.value = null
    return
  }
  benefitData.value = computeBenefitCurves(
    sweepContext.value,
    analysisCounts.value,
    sweepDamageKind.value,
    anomalyChartMetric.value,
    BENEFIT_CURVE_MAX_ADDED,
    hasEventMode.value ? selectedChartEventIds.value : null,
  )
}

function loadCombinedMainStatRankings() {
  if (
    combinedMainStatRankingsLoading.value ||
    rankingComboCount.value <= 0 ||
    !comboBaselineReady.value
  ) {
    return
  }
  const state = mainCombo.value
  combinedMainStatRankingsLoading.value = true
  window.setTimeout(() => {
    try {
      if (mainCombo.value !== state || !comboBaselineReady.value) return
      state.rankings = buildCombinedMainStatRankings()
      state.showRankings = state.rankings.length > 0 || Boolean(state.rankingNote)
      state.rankingsExpanded = true
    } finally {
      combinedMainStatRankingsLoading.value = false
    }
  }, 0)
}

function collapseCombinedMainStatRankings() {
  mainCombo.value.rankingsExpanded = false
}

function expandCombinedMainStatRankings() {
  if (mainCombo.value.rankings.length) {
    mainCombo.value.rankingsExpanded = true
  }
}

const diffWatchFingerprint = computed(() =>
  JSON.stringify({
    counts: analysisCounts.value,
    kind: sweepDamageKind.value,
    metric: anomalyChartMetric.value,
    events: hasEventMode.value ? selectedChartEventIds.value : null,
    mains: { ...sweepBaselineMainStats.value },
    source: sweepPanelSource.value,
    configuration: sweepConfigFingerprint.value,
  }),
)

// 两个入口保留各自草稿，来源改变时两边都不能继续使用旧排行。
watch([panelSourceSignature, mainCandidates, () => resolveActivePanelSourceKind(props.slotPanels?.[mainSlot.value.agentId])], () => {
  for (const state of [allocationMainCombo, sweepMainCombo]) {
    state.showRankings = false
    state.rankings = []
    if (!trialTwoPieces.value.some(d => d.id === state.rankingTwoPieceId)) state.rankingTwoPieceId = currentTwoPieceId.value
    if (!trialTwoPieces.value.some(d => d.id === state.twoPieceId)) state.twoPieceId = currentTwoPieceId.value
    const current = state === allocationMainCombo ? driveDiscMainStats.value : sweepBaselineMainStats.value
    function keepAvailable<K extends keyof TrialMainStats>(key: K) {
      if (!mainCandidates.value[key].some(o => o.id === state.draft[key])) state.draft[key] = current[key]
    }
    for (const { key } of MAIN_STAT_SLOTS) keepAvailable(key)
  }
  mainStatDiff.value = null
  showMainStatDiff.value = false
})

watch(diffWatchFingerprint, () => {
  if (detailTab.value === 'diff') scheduleDiffRecompute()
  else if (detailTab.value === 'curve') recomputeBenefitData()
  showMainStatDiff.value = false
  mainStatDiff.value = null
  sweepMainCombo.showRankings = false
  sweepMainCombo.rankings = []
})

watch(detailTab, (tab) => {
  if (tab === 'diff') scheduleDiffRecompute()
  if (tab === 'curve') recomputeBenefitData()
  if (tab === 'process') ensureSelectedEvalSnapshot()
})

// 收益表独立刷新，不改动已完成求解的有效性。
watch([allocationConfigFingerprint, affixLibraryState], scheduleAffixBenefitRecompute)

// （sectionMode 的 URL 同步与收益表重算已合并到上方 readSectionModeFromQuery 附近的 watch）
// 首屏 / 切回本页时先算一次收益表
watch(
  [() => hasEventMode.value, () => isSectionActive.value],
  ([hasEvents, active]) => {
    if (!hasEvents || !active) return
    scheduleAffixBenefitRecompute()
  },
  { immediate: true },
)

function resolveMainStatLabel(
  options: readonly { id: string; label: string }[],
  id: string,
) {
  if (!id) return '未选择'
  return options.find((item) => item.id === id)?.label ?? id
}

/** 把指定模式的草稿同步为「当前主属性 / 当前 2 件套」 */
function syncMainComboDraftFromCurrent(
  state: MainComboState,
  mains: TrialMainStats,
  twoPieceId: string,
) {
  state.draft.slot4MainStat = mains.slot4MainStat
  state.draft.slot5MainStat = mains.slot5MainStat
  state.draft.slot6MainStat = mains.slot6MainStat
  state.twoPieceId = twoPieceId
}

/** 词条分析页草稿跟随「导入面板 4/5/6 + 当前 2 件套」 */
watch(
  () => [
    driveDiscMainStats.value.slot4MainStat,
    driveDiscMainStats.value.slot5MainStat,
    driveDiscMainStats.value.slot6MainStat,
    currentTwoPieceId.value,
  ],
  () => {
    syncMainComboDraftFromCurrent(
      allocationMainCombo,
      driveDiscMainStats.value,
      currentTwoPieceId.value,
    )
  },
  { immediate: true },
)

watch(
  [sweepBaselineMainStats, currentTwoPieceId],
  ([mains, twoPieceId]) => syncMainComboDraftFromCurrent(sweepMainCombo, mains, twoPieceId),
  { immediate: true, deep: true },
)

function resetCombinedMainStatDraft() {
  syncMainComboDraftFromCurrent(mainCombo.value, activeDriveDiscMainStats.value, currentTwoPieceId.value)
}

function applyCombinedMainStatRanking(row: {
  slot4: string
  slot5: string
  slot6: string
}) {
  const state = mainCombo.value
  state.draft.slot4MainStat = row.slot4 as typeof state.draft.slot4MainStat
  state.draft.slot5MainStat = row.slot5 as typeof state.draft.slot5MainStat
  state.draft.slot6MainStat = row.slot6 as typeof state.draft.slot6MainStat
  // 排行按「限定组合」里的 2 件套试算，套用时一并同步到组合试算草稿
  state.twoPieceId = state.rankingTwoPieceId
}



watch([attributeLimits, flowSelection, () => rollLimitsByAgent.get(mainSlot.value.agentId)?.append], () => {
  abortAffixAllocation()
  if (completedAllocation.value) discardedAllocation.value = true
  completedAllocation.value = null
  allocationFailure.value = null
}, { deep: true })
watch([attributeLimits, flowSelection], () => {
  resetTheory()
  mainStatDiff.value = null
  showMainStatDiff.value = false
  for (const state of [allocationMainCombo, sweepMainCombo]) {
    state.rankings = []
    state.showRankings = false
  }
}, { deep: true })
const comboContext = computed(() => withConstraintEvents(evalCtx.value, attributeLimits.value))
const comboReference = computed(() => comboBaselineCounts.value
  ? evaluateAffixCounts(comboContext.value, comboBaselineCounts.value) : null)
function evaluateMainStatComboDamage(
  mainStats: TrialMainStats,
  counts: AffixCounts,
  twoPieceId?: string,
) {
  const ctx = comboContext.value
  const baseline = comboReference.value ?? evaluateAffixCounts(ctx, counts)
  function assess(actual: typeof baseline) {
    const comparison = compareAttributes(attributeLimits.value, baseline, actual)
    const note = describeAttributes({ comparison, warnings: attributeWarnings(baseline, actual) })
    return { damage: resolveAffixMetricDamage(actual), comparison, note }
  }
  const current = trialMainStats(ctx.driveDiscMainStats, ctx.driveDiscSelection.discBuild, ctx.mainAgentElement)
  const nextTwoPieceId = twoPieceId ?? ctx.driveDiscSelection.twoPieceDriveDiscId
  if (nextTwoPieceId === ctx.driveDiscSelection.twoPieceDriveDiscId
    && current.slot4MainStat === mainStats.slot4MainStat
    && current.slot5MainStat === mainStats.slot5MainStat
    && current.slot6MainStat === mainStats.slot6MainStat) {
    return assess(baseline)
  }

  const discBuild = hypotheticalDiscBuild(ctx.driveDiscSelection.discBuild, mainStats.slot5MainStat, ctx.mainAgentElement)
  const teamSlots = ctx.panelContext.teamSlots.map((slot,index) => index === ctx.panelContext.mainSlotIndex
    ? { ...slot, usesImportedPanel: false, discBuild, twoPieceDriveDiscId: nextTwoPieceId } : slot)
  const candidate = {
    ...ctx,
    panelContext: bindPanelBuffSelections({ ...ctx.panelContext, teamSlots }),
    driveDiscMainStats: canonicalMainStats(mainStats),
    driveDiscSelection: { ...ctx.driveDiscSelection, discBuild, twoPieceDriveDiscId: nextTwoPieceId },
  }
  // 初始面板由求值器推导。词条面板先按原副词条重建，选中柱的增量只在求值时加一次。
  if (ctx.mainBaseExternalPanel) {
    candidate.mainBaseExternalPanel = computeExternalPanelFromAffixes({
      ...candidate, affixCounts: mainAffixCounts.value,
    })
  }
  return assess(evaluateAffixCounts(candidate, counts))
}

const combinedMainStatPreview = computed(() => {
  if (!comboBaselineReady.value || !comboBaselineCounts.value) return null
  const counts = comboBaselineCounts.value
  const state = mainCombo.value
  const currentStats: TrialMainStats = {
    slot4MainStat: activeDriveDiscMainStats.value.slot4MainStat,
    slot5MainStat: activeDriveDiscMainStats.value.slot5MainStat,
    slot6MainStat: activeDriveDiscMainStats.value.slot6MainStat,
  }
  const draftStats: TrialMainStats = {
    slot4MainStat: state.draft.slot4MainStat,
    slot5MainStat: state.draft.slot5MainStat,
    slot6MainStat: state.draft.slot6MainStat,
  }
  const unchanged =
    draftStats.slot4MainStat === currentStats.slot4MainStat &&
    draftStats.slot5MainStat === currentStats.slot5MainStat &&
    draftStats.slot6MainStat === currentStats.slot6MainStat &&
    state.twoPieceId === currentTwoPieceId.value
  // 基准必须与试算同一套 evaluate（含 hits）；不能用 analysisEval：
  // 异步扫掠后 evalSnapshot 常为空，会落到「无 hits」面板口径，事件模式下差值会错一个数量级
  const { damage: baseDamage } = evaluateMainStatComboDamage(
    currentStats,
    counts,
    currentTwoPieceId.value,
  )
  const { damage: proposedDamage, note } = evaluateMainStatComboDamage(draftStats, counts, state.twoPieceId)
  const damageDelta = proposedDamage - baseDamage
  return {
    baseDamage,
    proposedDamage,
    note,
    damageDelta,
    percentDelta: baseDamage > 0 ? (damageDelta / baseDamage) * 100 : 0,
    unchanged,
    currentLabels: {
      slot4: resolveMainStatLabel(DRIVE_DISC_SLOT_4_OPTIONS, currentStats.slot4MainStat),
      slot5: resolveMainStatLabel(DRIVE_DISC_SLOT_5_OPTIONS, currentStats.slot5MainStat),
      slot6: resolveMainStatLabel(DRIVE_DISC_SLOT_6_OPTIONS, currentStats.slot6MainStat),
      twoPiece: resolveTwoPieceLabel(currentTwoPieceId.value),
    },
  }
})

const remainDirect = computed(() => {
  const crit = Math.round(directAlloc.critRate)
  const total = Math.round(directAlloc.totalRolls)
  if (isMb.value) {
    const fixedAtk = Math.round(directAlloc.atkPercent)
    return Math.max(0, total - crit - fixedAtk)
  }
  return Math.max(0, total - crit)
})

function formatNumber(v: number) {
  return Math.round(v).toLocaleString('en-US')
}

function formatDelta(v: number, digits = 3) {
  const sign = v > 0 ? '+' : ''
  return sign + (props.workspace ? formatCalcDecimal(v, digits) : v.toFixed(digits))
}

function formatPercent(v: number) {
  const sign = v > 0 ? '+' : ''
  return `${sign}${v.toFixed(3)}%`
}

function sweepKeyFromIndex(index: number) {
  if (sweepDamageKind.value === 'direct') {
    const point = directPoints.value[index]
    return point ? { outPercent: point.outPercent, secondary: point.critDmg } : null
  }
  const point = anomalyPoints.value[index]
  return point ? { outPercent: point.outPercent, secondary: point.mastery } : null
}

function findIndexForSweepKey(key: { outPercent: number; secondary: number } | null) {
  if (!key) return null
  if (sweepDamageKind.value === 'direct') {
    const idx = directPoints.value.findIndex(
      (point) => point.outPercent === key.outPercent && point.critDmg === key.secondary,
    )
    return idx >= 0 ? idx : null
  }
  const idx = anomalyPoints.value.findIndex(
    (point) => point.outPercent === key.outPercent && point.mastery === key.secondary,
  )
  return idx >= 0 ? idx : null
}

function syncSelectedBarAfterSweep() {
  if (selectedSweepKey.value) {
    const idx = findIndexForSweepKey(selectedSweepKey.value)
    if (idx != null) {
      selectedIndex.value = idx
      return
    }
  }
  const points = sweepDamageKind.value === 'direct' ? directPoints.value : anomalyPoints.value
  if (selectedIndex.value == null) return
  if (!points.length) {
    selectedIndex.value = null
    selectedSweepKey.value = null
    return
  }
  if (selectedIndex.value >= points.length) {
    selectedIndex.value = points.length - 1
    selectedSweepKey.value = sweepKeyFromIndex(selectedIndex.value)
  }
}

function clearBarSelection() {
  selectedIndex.value = null
  selectedSweepKey.value = null
}

function selectBar(index: number) {
  selectedIndex.value = index
  selectedSweepKey.value = sweepKeyFromIndex(index)
  detailTab.value = 'diff'
}

function ensureSelectedEvalSnapshot() {
  const idx = selectedIndex.value
  if (idx == null) return
  const points = sweepDamageKind.value === 'direct' ? directPoints.value : anomalyPoints.value
  const point = points[idx]
  if (!point || point.evalSnapshot) return
  point.evalSnapshot = evaluateAffixCounts(sweepContext.value, point.affixCounts)
}


watch(sweepDamageKind, (kind) => {
  clearBarSelection()
  // 不再自动填默认暴击条数：切换伤害模式只清空柱体选中，不动用户已填的分配
  if (kind === 'anomaly') anomalyAlloc.totalRolls = 0
})

watch([directPoints, anomalyPoints, sweepDamageKind], syncSelectedBarAfterSweep)

watch(
  () => directAlloc.critRate,
  (crit) => {
    const minTotal = isMb.value ? crit + Math.round(directAlloc.atkPercent) : crit
    if (directAlloc.totalRolls < minTotal) directAlloc.totalRolls = minTotal
  },
)

watch(
  () => directAlloc.atkPercent,
  (atkPercent) => {
    if (!isMb.value) return
    const minTotal = Math.round(directAlloc.critRate) + Math.round(atkPercent)
    if (directAlloc.totalRolls < minTotal) directAlloc.totalRolls = minTotal
  },
)

function theoryPreset(agentId: string, mode: TheoryMode) {
  const { setRounds, setTop, setRefits, ...search } = affixSearchParams.value
  const limits = limitsByAgent.get(agentId) ?? []
  const common = {
    ...search, searchPreset: affixSearchSettings.value.preset,
    attributeLimits: limits, budget: affixAllocTotalRolls.value,
    rollLimits: props.workspace ? rollRules(agentId, mode) : undefined,
    constraintFlowId: limits.some(r => r.eventId) ? constraintFlow.value.id : undefined,
  }
  if (mode !== 'rebuild') return { ...common, entries: allocationEntries.value,
    extraCost: mode === 'reallocate' ? gameAffixSettings.value.extraCost : undefined }
  const sets = availableSets.value
  return {
    ...common, setRounds, setTop, setRefits, entries: library.value.defaults, custom: library.value.custom,
    fourId: theoryFour.value, twoId: theoryTwo.value, extraCost: gameAffixSettings.value.extraCost,
    fourIds: sets.four.map(d => d.id), twoIds: sets.two.map(d => d.id),
    locks: [sets.four.find(d => d.id === theoryFour.value)?.name ?? '自动', sets.two.find(d => d.id === theoryTwo.value)?.name ?? '自动'].join(' / '),
  }
}

function captureComparisonAffixPreset(agentId: string, mode: Parameters<typeof theoryPreset>[1]) {
  return { ...theoryPreset(agentId, mode), libraryName: activeLibrary.value.name,
    attributeLabels: Object.fromEntries(limitFields.map(field => [field.key, field.label])) }
}

const comparisonSearchEditor = computed(() => ({
  limitFields,
  rollEditorFor,
  setRollLimits,
  setAttributeLimits(agentId: string, rules: AffixAttributeLimit[]) {
    if (limitsByAgent.has(agentId)) limitsByAgent.set(agentId, rules)
  },
  params: affixSearchParams.value,
  preset: affixSearchSettings.value.preset,
  presets: SEARCH_PRESET_ORDER,
  changePreset: onAffixSearchPresetChange,
  update: setAffixSearchCustom,
  libraryId: activeLibrary.value.id,
  libraries: affixLibrarySession.snapshot.value.store.sets,
  selectLibrary,
  error: affixLibrarySession.error.value,
  busy: solverBusy.value || affixLibrarySession.busy.value,
  setGameExtraCost,
}))

defineExpose({
  comparisonSearchEditor,
  captureComparisonAffixPreset,
  resolveFlowCalculationDetail(hitId: string) {
    if (!isSectionActive.value) return null
    const hit = props.hits?.find(item => item.id === hitId)
    return hit ? props.flowCalculationRuntime?.getHitDetail(hit) ?? null : null
  },
  buffBreakdown: computed(() => displayEval.value?.breakdown ?? null),
  displayEval,
  /**
   * 原 `slotPanelPreviews`（把本区结算面板灌进槽位卡片）已删除。
   *
   * 槽位卡片是「角色配置」的录入区，不该被临时分析结果覆盖（用户口径 2026-09-11）；
   * 结果面板改由招式流程区「查看面板」展示（局外 + 局内，基于三选项，见 skillFlowPanelSource.ts）。
   */
})
</script>

<template>
  <section class="opt-section" :class="{ 'arc-gear': workspace }">
    <header v-if="!workspace" class="opt-header">
      <h2 class="calc-peer-title">配装分析</h2>
      <div class="analysis-owner" v-if="mainAgent"><strong>{{ mainAgent.name }}</strong><span>{{ sourceLabel }}</span></div>
    </header>
    <div :class="workspace ? 'arc-toolbar ag-toolbar' : 'ag-contents'">
      <nav class="analysis-tabs" aria-label="配装分析功能">
        <button v-for="tab in workspace ? gearTabs : analysisTabs" :key="tab.id" type="button"
          :aria-pressed="analysisTab === tab.id" :disabled="solverBusy && tab.id !== analysisTab"
          @click="showAnalysisTab(tab.id)">{{ workspace && tab.id === 'sweep' ? '词条配比' : tab.name }}</button>
      </nav>
      <div v-if="workspace" class="ag-context-tools">
        <button v-if="analysisTab !== 'solve' || solverTarget === 'theory'" type="button"
          :disabled="solverBusy || affixLibrarySession.busy.value" @click="solveLibraryOpen = true"
          :title="affixLibrarySession.error.value || activeLibrary.name">
          <ArcadeIcon name="book" :size="16" />词条库<span v-if="analysisTab !== 'benefits'"> · {{ activeLibrary.name }}</span>
        </button>
        <select aria-label="当前流程" :value="workspace.flowId" :disabled="solverBusy || workspace.switching"
          @change="workspace.selectFlow(($event.target as HTMLSelectElement).value)">
          <option v-for="flow in workspace.flows" :key="flow.id" :value="flow.id">{{ flow.name }}</option>
        </select>
      </div>
    </div>
    <p v-if="workspace && (workspace.notice || affixLibrarySession.error.value)" class="ag-toast" role="status">
      {{ workspace.notice || affixLibrarySession.error.value }}
    </p>
    <p v-if="!workspace" class="hint tab-intro">{{ analysisTabs.find(tab => tab.id === analysisTab)?.hint }}</p>
    <template v-if="analysisTab !== 'solve' || solverTarget === 'theory'">
      <div v-if="!workspace" class="library-bar">
        <label for="analysis-library">词条库</label>
        <select id="analysis-library" :value="activeLibrary.id" :disabled="solverBusy || affixLibrarySession.busy.value" @change="selectLibrary">
          <option v-for="set in affixLibrarySession.snapshot.value.store.sets" :key="set.id" :value="set.id">{{ set.name }}</option>
        </select>
        <button type="button" class="ghost-btn" :disabled="solverBusy" @click="solveLibraryOpen = true">管理词条库</button>
        <span v-if="affixLibrarySession.error.value" role="alert">{{ affixLibrarySession.error.value }}</span>
      </div>
      <AffixLibraryModal :arcade="!!workspace" :open="solveLibraryOpen" :defaults="library.choices"
        @close="solveLibraryOpen = false" />
    </template>
    <details v-if="!workspace && (analysisTab === 'trial' || analysisTab === 'sweep' || (analysisTab === 'solve' && solverTarget === 'theory'))" class="attribute-limits">
      <summary>属性约束 · {{ attributeLimits.length ? attributeLimits.length + ' 项' : '不限' }}</summary>
      <p>筛选组合排行和理论求解结果。事件按当前角色当次出手的面板判断。单槽和手动试算仍可查看未达标的结果。</p>
      <AttributeLimitEditor v-model="attributeLimits" :limit-events="limitEvents" :limit-fields="limitFields" />
    </details>
    <!-- ============ 词条分配模式 ============ -->
    <template v-if="sectionMode === 'allocation'">
      <template v-if="!hasEventMode">
        <div v-if="workspace" class="ag-empty ag-panel">
          <ArcadeIcon name="flow" :size="32" />
          <strong>还没有可分析的招式</strong>
          <button type="button" class="ag-primary" @click="workspace.navigate('flow')">去编排流程</button>
        </div>
        <p v-else class="hint empty-hint">请先在「招式流程」配置至少一条招式，再进行配装分析。</p>
      </template>
      <template v-else>
        <template v-if="analysisTab === 'benefits'">
          <div :class="workspace ? 'ag-panel ag-benefits' : 'ag-contents'">
            <div v-if="workspace" class="ag-head">
              <h3><i><ArcadeIcon name="stat" :size="19" /></i>词条收益</h3>
              <InfoTip label="词条收益说明" :items="[
                analysisTabs[0].hint,
                '当前词条收益按词条导入的当前档数，可切换「当前词条单独收益」（每条最后一档的单独收益）与「当前词条总收益」（该词条当前全部档数的合计）；表格上方另列全部当前词条的合计总收益。收益率以移除该词条（或该档）后的总伤为分母，与新增词条收益同口径。非整数档数时最后一档按实际零头档计算（如 2.5 档取 2→2.5）；曲线横轴只显示整数刻度，实际档数在悬浮标签中显示。当前词条收益仅在使用「词条导入」时可用；面板导入时该入口暂时禁用并给出提示。',
                '收益曲线按分组查看：新增词条收益显示在当前面板上继续追加档数的逐档曲线；当前词条收益显示每类词条从 0 档加到当前档的曲线（相对该类词条 0 档）。',
                '同效果条目合并显示，不影响计算。筛选后，权重以当前可见的最高正收益为 1.000。',
                '拖动表头分隔线调整列宽，双击恢复单列宽度。',
              ]" />
              <span class="ag-context">{{ mainAgent?.name }} · {{ sourceLabel }}</span>
            </div>
            <div :class="workspace ? 'benefit-controls' : 'ag-contents'">
              <h3 v-if="!workspace" class="block-title">全词条收益</h3>
              <div class="benefit-step-row">
                <div class="benefit-mode-switch" role="group" aria-label="收益口径">
                  <button
                    type="button"
                    :aria-pressed="affixBenefitMode === 'new'"
                    @click="affixBenefitMode = 'new'"
                  >
                    新增词条收益
                  </button>
                  <button
                    type="button"
                    :aria-pressed="affixBenefitMode === 'current'"
                    :disabled="!affixCurrentBenefitAllowed"
                    :title="affixCurrentBenefitAllowed ? undefined : affixCurrentBenefitBlockedHint"
                    @click="affixBenefitMode = 'current'"
                  >
                    当前词条收益
                  </button>
                </div>
                <span class="benefit-step-divider" aria-hidden="true" />
                <div class="benefit-mode-switch" role="group" aria-label="词条收益视图">
                  <button
                    type="button"
                    :aria-pressed="affixBenefitView === 'table'"
                    @click="affixBenefitView = 'table'"
                  >
                    收益表
                  </button>
                  <button
                    type="button"
                    :aria-pressed="affixBenefitView === 'curve'"
                    @click="affixBenefitView = 'curve'"
                  >
                    收益曲线
                  </button>
                </div>
                <template v-if="affixBenefitMode === 'new' && affixBenefitView === 'table'">
                  <span class="benefit-step-divider" aria-hidden="true" />
                  <span v-if="!workspace" class="ctl-label">收益评估档位</span>
                  <button
                    v-for="step in [1, 4, 6, 10]"
                    :key="`step-${step}`"
                    type="button"
                    class="chip"
                    :class="{ active: affixBenefitStep === step }" :aria-pressed="affixBenefitStep === step"
                    @click="setAffixBenefitStep(step)"
                    >
                    +{{ step }} 档
                  </button>
                </template>
                <template v-if="affixBenefitMode === 'current' && affixBenefitView === 'table'">
                  <span class="benefit-step-divider" aria-hidden="true" />
                  <div class="benefit-mode-switch" role="group" aria-label="当前词条收益口径">
                    <button
                      type="button"
                      :aria-pressed="affixBenefitCurrentMetric === 'single'"
                      @click="affixBenefitCurrentMetric = 'single'"
                    >
                      当前词条单独收益
                    </button>
                    <button
                      type="button"
                      :aria-pressed="affixBenefitCurrentMetric === 'total'"
                      @click="affixBenefitCurrentMetric = 'total'"
                    >
                      当前词条总收益
                    </button>
                  </div>
                </template>
                <span v-if="!workspace" class="ctl-spacer" />
                <button v-if="!workspace" type="button" class="ghost-btn" @click="runAffixBenefitOnly">重新计算收益</button>
              </div>
              <p v-if="!affixCurrentBenefitAllowed" class="hint benefit-current-blocked-hint" role="status">
                {{ affixCurrentBenefitBlockedHint }}
              </p>
            </div>
            <AffixBenefitTable
              v-if="affixBenefitView === 'table'"
              :key="workspace ? '1e' : 'classic'"
              :arcade="!!workspace"
              :flow-name="workspace?.flows.find(flow => flow.id === workspace?.flowId)?.name"
              :table="affixBenefitTable"
              :library="affixLibraryEntries"
              :groups="library.groups"
              :rolls-per-step="affixBenefitStep"
              :mode="affixBenefitMode"
              :current-metric="affixBenefitCurrentMetric"
              :loading="affixBenefitLoading"
              @recalculate="runAffixBenefitOnly"
            >
              <template #library>
                <button type="button" class="ag-text-action ag-library-link"
                  :disabled="solverBusy || affixLibrarySession.busy.value" :title="activeLibrary.name"
                  @click="solveLibraryOpen = true">
                  <span>{{ activeLibrary.name }}</span><ArcadeIcon name="book" :size="15" />
                </button>
              </template>
            </AffixBenefitTable>
            <div v-else class="benefit-curve-view">
              <template v-if="affixAllocCurveData">
                <BenefitCurvePanel
                  v-model:mode="affixAllocCurveMode"
                  v-model:group="affixAllocCurveGroup"
                  v-model:max-added="affixCurveMaxRollsModel"
                  :show-max-added-options="affixBenefitMode !== 'current'"
                  :tip-label="affixBenefitMode === 'current' ? '累计' : '新增'"
                  :capped-label="affixBenefitMode === 'current' ? '最后一词' : '已达上限'"
                  :series="affixAllocCurveData"
                  :groups="affixAllocCurveGroups"
                  title="收益曲线"
                  :hint="affixBenefitMode === 'current'
                    ? '每类词条从 0 档加到当前档的收益曲线（相对该类词条 0 档）'
                    : '在当前面板上继续追加该词条的逐档收益'"
                />
                <p v-if="!affixAllocCurveData.length" class="hint">
                  {{ affixBenefitMode === 'current'
                    ? '当前词条里没有可绘制的正收益条目（需要词条导入面板）。'
                    : '本组没有正收益条目（0 收益与负收益不画）；换一组看看。' }}
                </p>
              </template>
              <p v-else-if="affixBenefitLoading || affixBenefitSeriesLoading" class="hint">
                收益曲线计算中…（首屏只算「+1 档」表，曲线按需补算）
              </p>
              <p v-else class="hint">暂无收益曲线数据。</p>
            </div>
          </div>
        </template>
        <template v-if="analysisTab === 'trial'">
          <GearLayout :arcade="!!workspace" settings="主属性试算" title="配装试算"
            :context="mainAgent?.name + ' · 原配装 · 当前流程全部事件'"
            :hint="workspace ? '手动换主属性和两件套，保留原副词条。整张盘置换请到「编辑角色」的「逐盘录入」。' : analysisTabs[1].hint"
            summary="4 / 5 / 6 号位 · 两件套">
            <template #settings="{ close }">
              <div v-if="!workspace || !combinedMainStatPreview" class="benefit-step-row">
                <h3 v-if="!workspace" class="block-title">主属性组合试算</h3>
                <span class="ctl-spacer" />
                <button type="button" class="ghost-btn" @click="close(); emit('open-import', mainSlotIndex)">{{ workspace ? '编辑角色' : '打开角色导入' }}</button>
              </div>
              <template v-if="combinedMainStatPreview">
                <div class="combined-main-stat-card">
                  <header class="combined-main-stat-card__header">
                    <h5 v-if="!workspace">组合试算</h5>
                    <button type="button" class="reset-combination-btn" @click="resetCombinedMainStatDraft">
                      重置为当前
                    </button>
                    <button v-if="workspace" type="button" class="ghost-btn" @click="close(); emit('open-import', mainSlotIndex)">编辑角色 ↗</button>
                  </header>

                  <div class="main-stat-stack main-stat-stack--current">
                    <p class="main-stat-stack-title">当前主属性</p>
                    <ul class="main-stat-stack-list">
                      <li>
                        <span class="main-stat-slot-badge">4</span>
                        <span class="main-stat-slot-value">{{ combinedMainStatPreview.currentLabels.slot4 }}</span>
                      </li>
                      <li>
                        <span class="main-stat-slot-badge">5</span>
                        <span class="main-stat-slot-value">{{ combinedMainStatPreview.currentLabels.slot5 }}</span>
                      </li>
                      <li>
                        <span class="main-stat-slot-badge">6</span>
                        <span class="main-stat-slot-value">{{ combinedMainStatPreview.currentLabels.slot6 }}</span>
                      </li>
                      <li>
                        <span class="main-stat-slot-badge">2</span>
                        <span class="main-stat-slot-value">
                          <DiscSetText v-if="workspace" :sets="driveDiscs" :text="combinedMainStatPreview.currentLabels.twoPiece" />
                          <template v-else>{{ combinedMainStatPreview.currentLabels.twoPiece }}</template>
                        </span>
                      </li>
                    </ul>
                  </div>

                  <i class="combined-main-stat-arrow" aria-hidden="true">→</i>

                  <div class="main-stat-selects">
                    <label>
                      <span class="combined-main-stat-label">4号替换为</span>
                      <select v-model="combinedMainStatDraft.slot4MainStat">
                        <option value="">未选择（空）</option>
                        <option v-for="opt in DRIVE_DISC_SLOT_4_OPTIONS" :disabled="!mainCandidates.slot4MainStat.some(o => o.id === opt.id) && opt.id !== activeDriveDiscMainStats.slot4MainStat" :key="`alloc-draft-4-${opt.id}`" :value="opt.id">
                          {{ opt.label }}
                        </option>
                      </select>
                    </label>
                    <label>
                      <span class="combined-main-stat-label">5号替换为</span>
                      <select v-model="combinedMainStatDraft.slot5MainStat">
                        <option value="">未选择（空）</option>
                        <option v-for="opt in DRIVE_DISC_SLOT_5_OPTIONS" :disabled="!mainCandidates.slot5MainStat.some(o => o.id === opt.id) && opt.id !== activeDriveDiscMainStats.slot5MainStat" :key="`alloc-draft-5-${opt.id}`" :value="opt.id">
                          {{ opt.label }}
                        </option>
                      </select>
                    </label>
                    <label>
                      <span class="combined-main-stat-label">6号替换为</span>
                      <select v-model="combinedMainStatDraft.slot6MainStat">
                        <option value="">未选择（空）</option>
                        <option v-for="opt in DRIVE_DISC_SLOT_6_OPTIONS" :disabled="!mainCandidates.slot6MainStat.some(o => o.id === opt.id) && opt.id !== activeDriveDiscMainStats.slot6MainStat" :key="`alloc-draft-6-${opt.id}`" :value="opt.id">
                          {{ opt.label }}
                        </option>
                      </select>
                    </label>
                    <label class="main-stat-two-piece-field">
                      <span class="combined-main-stat-label">2件套替换为</span>
                      <EquipPickerModal :arcade="!!workspace" :use-dialog-host="!!workspace"
                        v-model:open="combinedTwoPiecePickerOpen"
                        title="选择 2 件套"
                        description="可不佩戴；与 4 件套同套时不重复计入"
                        search-placeholder="搜索驱动盘…"
                        :items="(trialTwoPieces as unknown as Array<Record<string, unknown>>)"
                        allow-none
                        none-label="不佩戴"
                        :selected-id="combinedMainStatDraftTwoPieceId"
                        :selected-label="resolveTwoPieceLabel(combinedMainStatDraftTwoPieceId)"
                        :selected-avatar="resolveTwoPieceAvatar(combinedMainStatDraftTwoPieceId)"
                        @select="selectCombinedTwoPiece"
                      />
                    </label>
                  </div>

                  <div v-if="!workspace" class="combined-result">
                    <span>总伤害变化</span>
                    <p v-if="mainStatEventScopeHint" class="hint combined-result-scope">{{ mainStatEventScopeHint }}</p>
                    <strong :class="combinedMainStatPreview.damageDelta >= 0 ? 'pos' : 'neg'">
                      <template v-if="combinedMainStatPreview.unchanged">与当前相同</template>
                      <template v-else>
                        {{ formatDelta(combinedMainStatPreview.damageDelta) }}
                        （{{ formatPercent(combinedMainStatPreview.percentDelta) }}）
                      </template>
                    </strong>
                    <p class="hint combined-result-detail">
                      当前 {{ formatNumber(combinedMainStatPreview.baseDamage) }}
                      → 试算 {{ formatNumber(combinedMainStatPreview.proposedDamage) }}
                      {{ combinedMainStatPreview.note }}
                    </p>
                  </div>
                </div>
                <GearDisclosure :arcade="!!workspace" flat wide title="限定排行范围" :summary="rankingComboCount + ' 种组合'">
                  <section class="ranking-slot-filter">
                    <header class="ranking-slot-filter-header">
                      <h5>限定组合计算范围</h5>
                      <span class="hint">将计算 {{ rankingComboCount }} 种组合（不含当前配置）</span>
                    </header>
                    <div class="ranking-slot-filter-group">
                      <div class="ranking-slot-filter-row ranking-slot-filter-row--select">
                        <span class="ranking-slot-filter-label">2件套</span>
                        <div class="ranking-two-piece-picker">
                          <EquipPickerModal :arcade="!!workspace" :use-dialog-host="!!workspace"
                            v-model:open="rankingTwoPiecePickerOpen"
                            title="选择 2 件套"
                            description="单选，替换当前 2 件套数值参与排行计算"
                            search-placeholder="搜索驱动盘…"
                            :items="(trialTwoPieces as unknown as Array<Record<string, unknown>>)"
                            allow-none
                            none-label="不佩戴"
                            :selected-id="rankingTwoPieceId"
                            :selected-label="resolveTwoPieceLabel(rankingTwoPieceId)"
                            :selected-avatar="resolveTwoPieceAvatar(rankingTwoPieceId)"
                            @select="selectRankingTwoPiece"
                          />
                        </div>
                        <span class="hint">单选，替换当前 2 件套数值参与排行计算</span>
                      </div>
                      <div class="ranking-slot-filter-row">
                        <span class="ranking-slot-filter-label">4号</span>
                        <button type="button" class="chip chip--compact" @click="selectAllRankingSlotOptions(4)">全选</button>
                        <button
                          v-for="opt in mainCandidates.slot4MainStat"
                          :key="`alloc-rank-4-${opt.id}`"
                          type="button"
                          class="chip chip--compact"
                          :class="{ active: isRankingSlotOptionSelected(4, opt.id) }" :aria-pressed="isRankingSlotOptionSelected(4, opt.id)"
                          @click="toggleRankingSlotOption(4, opt.id)"
                        >
                          {{ opt.label }}
                        </button>
                      </div>
                      <div class="ranking-slot-filter-row">
                        <span class="ranking-slot-filter-label">5号</span>
                        <button type="button" class="chip chip--compact" @click="selectAllRankingSlotOptions(5)">全选</button>
                        <button
                          v-for="opt in mainCandidates.slot5MainStat"
                          :key="`alloc-rank-5-${opt.id}`"
                          type="button"
                          class="chip chip--compact"
                          :class="{ active: isRankingSlotOptionSelected(5, opt.id) }" :aria-pressed="isRankingSlotOptionSelected(5, opt.id)"
                          @click="toggleRankingSlotOption(5, opt.id)"
                        >
                          {{ opt.label }}
                        </button>
                      </div>
                      <div class="ranking-slot-filter-row">
                        <span class="ranking-slot-filter-label">6号</span>
                        <button type="button" class="chip chip--compact" @click="selectAllRankingSlotOptions(6)">全选</button>
                        <button
                          v-for="opt in mainCandidates.slot6MainStat"
                          :key="`alloc-rank-6-${opt.id}`"
                          type="button"
                          class="chip chip--compact"
                          :class="{ active: isRankingSlotOptionSelected(6, opt.id) }" :aria-pressed="isRankingSlotOptionSelected(6, opt.id)"
                          @click="toggleRankingSlotOption(6, opt.id)"
                        >
                          {{ opt.label }}
                        </button>
                      </div>
                    </div>
                  </section>

                </GearDisclosure>
                <GearLimits v-if="workspace" v-model="attributeLimits" :agent-name="mainAgent?.name" :fields="limitFields" :disabled="solverBusy" />
              </template>
              <p v-else :class="workspace ? 'ag-empty' : 'hint'">{{ comboUnavailableReason || '配置招式流程后即可试算主属性组合。' }}</p>
            </template>
            <template #actions v-if="workspace && combinedMainStatPreview">
              <small>仅试算，保留原配装</small>
              <button
                type="button"
                class="ag-primary"
                :disabled="combinedMainStatRankingsLoading || !comboBaselineCounts || rankingComboCount <= 0"
                @click="loadCombinedMainStatRankings"
              >
                {{
                  combinedMainStatRankingsLoading
                    ? '排行计算中…'
                    : showCombinedMainStatRankings
                      ? '重新计算组合排行'
                      : '计算组合排行'
                }}
              </button>
            </template>
            <template #default>
              <template v-if="combinedMainStatPreview">
                <template v-if="workspace">
                  <LoadoutOverview :baseline="combinedMainStatPreview.baseDamage" :damage="combinedMainStatPreview.proposedDamage" />
                  <div class="ag-trial-info">
                    <strong>{{ combinedMainStatPreview.unchanged ? '与当前配装相同' : '总伤害变化 ' + formatDelta(combinedMainStatPreview.damageDelta) }}</strong>
                    <span>{{ combinedMainStatPreview.note || mainStatEventScopeHint }}</span>
                  </div>
                </template>
                <div class="lazy-action-row combined-rankings-action">
                  <h4 v-if="workspace" class="ag-label">组合排行</h4>
                  <button v-if="!workspace"
                    type="button"
                    class="chip"
                    :disabled="combinedMainStatRankingsLoading || !comboBaselineCounts || rankingComboCount <= 0"
                    @click="loadCombinedMainStatRankings"
                  >
                    {{
                      combinedMainStatRankingsLoading
                        ? '排行计算中…'
                        : showCombinedMainStatRankings
                          ? '重新计算组合排行'
                          : '计算组合排行'
                    }}
                  </button>
                  <p v-if="showCombinedMainStatRankings && mainCombo.rankingNote">{{ mainCombo.rankingNote }}</p>
                  <button
                    v-if="showCombinedMainStatRankings && combinedRankingsExpanded && combinedMainStatRankings.length"
                    type="button"
                    class="chip"
                    @click="collapseCombinedMainStatRankings"
                    >
                      收起排行
                  </button>
                  <button
                    v-else-if="showCombinedMainStatRankings && combinedMainStatRankings.length"
                    type="button"
                    class="chip"
                    @click="expandCombinedMainStatRankings"
                    >
                    展开排行（{{ combinedMainStatRankings.length }} 条）
                  </button>
                  <span v-if="!showCombinedMainStatRankings" class="hint">
                    可先限定 4/5/6 候选与 2 件套再计算，减少运算量。
                  </span>
                </div>

                <div
                  v-if="showCombinedMainStatRankings && combinedRankingsExpanded && combinedMainStatRankings.length"
                  class="table-wrap combined-main-stat-table"
                >
                  <table>
                    <thead>
                      <tr>
                        <th>4 / 5 / 6 主属性组合</th>
                        <th>伤害差值</th>
                        <th>百分比差值</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr
                        v-for="row in combinedMainStatRankings"
                        :class="{ 'ag-picked': workspace && row.slot4 === combinedMainStatDraft.slot4MainStat &&
                      row.slot5 === combinedMainStatDraft.slot5MainStat && row.slot6 === combinedMainStatDraft.slot6MainStat &&
                      rankingTwoPieceId === combinedMainStatDraftTwoPieceId }"
                        :key="`alloc-${row.slot4}-${row.slot5}-${row.slot6}`"
                      >
                        <td>{{ row.summaryLabel }}</td>
                        <td :class="row.damageDelta >= 0 ? 'pos' : 'neg'">{{ formatDelta(row.damageDelta) }}</td>
                        <td :class="row.percentDelta >= 0 ? 'pos' : 'neg'">{{ formatPercent(row.percentDelta) }}</td>
                        <td>
                          <button type="button" class="chip chip--compact" @click="applyCombinedMainStatRanking(row)">
                            填入试算
                          </button>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </template>
              <p v-else class="hint">{{ comboUnavailableReason || '配置招式流程后即可试算主属性组合。' }}</p>
            </template>
          </GearLayout>
        </template>
        <template v-if="analysisTab === 'solve'">
          <div v-if="!workspace" class="solver-head">
            <div class="solver-switch" aria-label="求解目标">
              <button
                type="button"
                :aria-pressed="solverTarget === 'theory'"
                :disabled="solverBusy"
                @click="solverTarget = 'theory'"
                >
                  理论求解
              </button>
              <button
                type="button"
                v-if="inventoryBridge"
                :aria-pressed="solverTarget === 'inventory'"
                :disabled="solverBusy"
                @click="solverTarget = 'inventory'"
                >
                  库存求解
              </button>
            </div>
            <span class="hint">{{
              solverTarget === 'inventory' ? '整队分配真实盘 · 确认后应用' : '当前角色 · 求解后可应用或另存'
            }}</span>
          </div>
          <template v-if="solverTarget === 'theory'">
            <GearLayout v-model:drawer="solverDrawer" :arcade="!!workspace" settings="求解条件" title="理论求解结果" :busy="solverBusy"
              :context="mainAgent?.name + ' · ' + theoryModeNames[solveMode]" :target="inventoryBridge ? 'theory' : undefined"
              :summary="theoryModeNames[solveMode] + ' · ' + affixAllocTotalRolls + ' 条'" @switch="solverTarget = $event">
              <template #status>
                <SolverLimitBadge placement="report" :limits="attributeLimits" :editor="rollEditor"
                  :stale="solverReportStale" />
              </template>
              <template #tools>
                <TheoryResultActions v-if="prepareTheory" :selection="theorySelection" :prepare="prepareTheory"
                  :agent-name="mainAgent?.name ?? ''" :arcade="!!workspace" @applied="clearAppliedTheory" />
              </template>
              <template #help>
                <GearDisclosure :arcade="!!workspace" help title="求解方式说明" class="mode-help" :data-mode="solveMode">
                  <template #label><span aria-hidden="true">?</span>三种求解方式有什么区别？</template>
                  <table aria-label="理论求解方式对比">
                    <thead>
                      <tr>
                        <th scope="col">对比项</th>
                        <th v-for="(name, mode) in theoryModeNames" :key="mode" scope="col">{{ name }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr><th scope="row">套装</th><td>保留</td><td>保留</td><td>重选或锁定</td></tr>
                      <tr><th scope="row">4–6 号位<span>主属性</span></th><td>保留</td><td>保留</td><td>重选</td></tr>
                      <tr><th scope="row">副词条</th><td>保留并追加</td><td>全部重分</td><td>全部重分</td></tr>
                      <tr><th scope="row">输入的词条数</th><td>新增预算</td><td>总预算</td><td>总预算</td></tr>
                      <tr>
                        <th scope="row"><span>主副冲突</span>占用</th>
                        <td>不扣预算</td>
                        <td>原主属性 <span>每处扣 {{ gameAffixSettings.extraCost }} 条</span></td>
                        <td>重选后 <span>每处扣 {{ gameAffixSettings.extraCost }} 条</span></td>
                      </tr>
                      <tr v-if="workspace">
                        <th scope="row"><span>面板属性</span>约束</th>
                        <td>追加后<span>局外面板</span></td><td>重分后<span>局外面板</span></td><td>重建后<span>局外面板</span></td>
                      </tr>
                      <tr v-if="workspace">
                        <th scope="row"><span>词条数量</span>约束</th>
                        <td v-for="(_, mode) in theoryModeNames" :key="mode">{{ rollLimitScope[mode] }}</td>
                      </tr>
                      <tr><th scope="row">音擎</th><td>保留</td><td>保留</td><td>保留</td></tr>
                      <tr><th scope="row">仅导入面板</th><td>可用</td><td>不可用</td><td>不可用</td></tr>
                    </tbody>
                  </table>
                  <p>
                    <strong>预算示例</strong>
                    <span>已有 25 条副词条，输入 30。追加会保留原有的 25 条，最多再加 30 条。<br>
                      重新分配或重建时，若有 2 处冲突，每处占 1 条，最多可分配 30 − 2 × 1 = 28 条。</span>
                  </p>
                  <p v-if="workspace"><strong>求解约束</strong>{{ solverLimitSharing }}</p>
                  <p v-if="prepareTheory">
                    <strong>使用结果</strong>
                    <span>「应用」只改正在编辑的角色。「另存」把结果连同全队配置保存为新方案，保留当前配置。两种操作都不会创建或修改库存盘。</span>
                  </p>
                </GearDisclosure>
              </template>
              <template #settings>
                <section class="solver-settings">
                  <div class="choice-grid">
                    <button type="button" :aria-pressed="!replacing" :disabled="solverBusy" @click="solveMode = 'append'">
                      <strong>追加词条</strong>
                      <span>保留当前配装，仅追加已启用的副词条。</span>
                    </button>
                    <button type="button" :aria-pressed="solveMode === 'reallocate'" :disabled="solverBusy" @click="solveMode = 'reallocate'">
                      <strong>重新分配</strong>
                      <span>固定套装与主属性，重新选择全部副词条。</span>
                    </button>
                    <button type="button" :aria-pressed="rebuild" :disabled="solverBusy" @click="solveMode = 'rebuild'">
                      <strong>重建配装</strong>
                      <span>重选四件套、两件套和 4 / 5 / 6 号位主属性，再分配词条。</span>
                    </button>
                  </div>
                  <p v-if="workspace" class="ag-method">
                    {{ rebuild ? '可重选套装、4–6 号主属性和副词条。' : replacing ? '保留套装和主属性，重新分配副词条。' : '保留已有词条，只分配新增的副词条。' }}
                  </p>
                  <label v-if="replacing" class="field conflict-cost">
                    <span>{{ workspace ? '主副冲突占用 / 每处' : '主副属性冲突时，每个主属性占用的副词条数' }}</span>
                    <input type="number" min="0" max="20" :disabled="solverBusy" :value="gameAffixSettings.extraCost"
                      @change="setGameExtraCost(($event.target as HTMLInputElement).valueAsNumber)" />
                  </label>
                  <div v-if="rebuild" class="theory-controls sets-row">
                    <label v-for="kind in ['four', 'two'] as const" :key="kind" class="field">
                      <span>{{ kind === 'four' ? '四件套' : '两件套' }}</span>
                      <select
                        :value="kind === 'four' ? theoryFour : theoryTwo"
                        :style="theorySetStyle(kind === 'four' ? theoryFour : theoryTwo)"
                        :disabled="solverBusy"
                        @change="kind === 'four' ? theoryFour = ($event.target as HTMLSelectElement).value : theoryTwo = ($event.target as HTMLSelectElement).value"
                      >
                        <option value="">自动选择</option>
                        <option
                          v-for="d in availableSets[kind]"
                          :key="d.id"
                          :value="d.id"
                          :style="theorySetStyle(d.id)"
                          :disabled="d.id === (kind === 'four' ? theoryTwo : theoryFour)"
                        >
                          {{ d.name
                          }}{{
                            d.id === (kind === 'four' ? mainSlot.fourPieceDriveDiscId : mainSlot.twoPieceDriveDiscId)
                              ? '（当前）'
                              : ''
                          }}
                        </option>
                      </select>
                    </label>
                  </div>

                  <div class="alloc-input-row alloc-fields">
                    <label class="field">
                      <span>{{ workspace && !replacing ? '新增词条数' : '总词条数' }}</span>
                      <input
                        :disabled="solverBusy"
                        v-model.lazy.number="affixAllocTotalRolls"
                        type="number"
                        min="1"
                        max="60"
                        step="1"
                      />
                    </label>
                    <label class="field">
                      <span>搜索预设</span>
                      <select
                        :disabled="solverBusy"
                        :value="affixSearchSettings.preset"
                        @change="onAffixSearchPresetChange"
                      >
                        <option v-for="presetId in SEARCH_PRESET_ORDER" :key="presetId" :value="presetId">
                          {{ AFFIX_SEARCH_PRESET_LABELS[presetId] }}
                        </option>
                      </select>
                    </label>
                    <button
                      :disabled="solverBusy"
                      type="button"
                      class="ghost-btn"
                      @click="affixSearchAdvancedOpen = true"
                      >
                        高级设置
                    </button>
                  </div>
                </section>
                <GearFlowWeights v-model="extraFlowIds" :flows="optimizerFlows" :weights="flowWeights"
                  :busy="solverBusy" :arcade="!!workspace" @weight="setWeight" />
                <GearLimits v-if="workspace" v-model="attributeLimits" :agent-name="mainAgent?.name"
                  :fields="limitFields" :disabled="solverBusy" :roll-editor="rollEditor" :stale="solverReportStale"
                  @update:roll-limits="setRollLimits(mainSlot.agentId, solveMode, $event)" />
              </template>
              <template #actions>
                <div class="solve-actions">
                  <div>
                    <b v-if="!workspace">{{ ruleName }}</b>
                    <InfoTip v-else label="求解范围说明" text="冲击力、异常掌控和能量回复变化不会自动调整失衡、异常触发和出手次数。" />
                    <small v-if="workspace">确认后应用</small>
                    <p v-if="!workspace" class="hint">冲击力、异常掌控和能量回复变化不会自动调整失衡、异常触发和出手次数。</p>
                  </div>
                  <button
                    v-if="solverBusy"
                    type="button"
                    class="ghost-btn"
                    @click="theoryRunning ? stopTheory() : abortAffixAllocation()"
                    >
                      停止求解
                  </button>
                  <button
                    v-else
                    type="button"
                    class="solve-primary"
                    :disabled="!!solverIssue"
                    @click="startLoadoutSolve"
                    >
                      开始求解
                  </button>
                </div>
              </template>
              <template #default>
                <div v-if="workspace && solverIssue" :class="showAllocationResult && !replacing ? 'ag-warning' : 'ag-empty'" role="status">
                  <ArcadeIcon name="gear" :size="29" />
                  <strong>{{ solverIssue }}</strong>
                  <button v-if="!solverBusy && replacing && comboUnavailableReason" type="button" class="ag-primary" @click="emit('open-import', mainSlotIndex)">编辑角色</button>
                </div>
                <p v-else-if="solverIssue" class="hint" role="status">{{ solverIssue }}</p>
                <div v-if="workspace && !solverIssue && (replacing ? !theoryRunning && !theoryError && !theoryResult : !showAllocationResult)"
                  class="ag-empty ag-ready">
                  <strong><ArcadeIcon name="gear" :size="20" />{{ mainAgent?.name }} · {{ theoryModeNames[solveMode] }}</strong>
                  <span>{{ solverFlowLabel }}　/　{{ replacing ? '预算' : '新增' }} {{ affixAllocTotalRolls }} 条</span>
                  <p>确认求解条件后，点「开始求解」查看{{ replacing ? '推荐配装' : '分配明细' }}。</p>
                </div>
                <template v-if="replacing">
                  <p v-if="theoryRunning" role="status">正在求解{{ theoryModeNames[solveMode] }}…</p>
                  <p v-if="theoryError" class="err">{{ theoryError }}</p>
                  <section v-if="theoryResult" class="loadout-result">
                    <h3 v-if="!workspace">
                      求解结果 <span>{{ ruleName }} · {{ theoryResult.used }} 档</span>
                    </h3>
                    <GearOutcome :arcade="!!workspace" changes
                      :baseline="theoryResult.baseline" :damage="theoryResult.total" :score="theoryResult.flowScore">
                      <template #notice>
                        <p v-if="theoryResult.truncated" class="hint">预算内最佳，搜索未完成</p>
                        <p v-else class="hint">{{ theoryResult.exhaustive ? '已穷举，当前范围内最优' : '本次搜索找到的最佳配装' }}</p>
                        <p v-if="!workspace" class="hint">{{ describeAttributes(theoryResult) }}</p>
                      </template>
                      <template #search v-if="theoryResult.searchStats">
                        <p v-if="theoryResult.searchStats.enumerated" class="hint">
                          检查 {{ theoryResult.searchStats.enumerated }} 种分配 ·
                          局外属性不达标 {{ theoryResult.searchStats.screened }} 种
                        </p>
                        <p v-else class="hint">
                          套装优化 {{ theoryResult.searchStats.setRounds }} 轮 ·
                          交叉比较 {{ theoryResult.searchStats.crossPairs }} 组次 ·
                          试分配 {{ theoryResult.searchStats.refits }} 次 ·
                          <template v-if="theoryResult.searchStats.jointRefits">其中联合补算 {{ theoryResult.searchStats.jointRefits }} 次 · </template>
                          累计精修 {{ theoryResult.searchStats.polishPasses }} 轮
                          <template v-if="theoryResult.searchStats.beamChecks"> · 逐档搜索补算 {{ theoryResult.searchStats.beamChecks }} 次</template>
                        </p>
                      </template>
                      <template #changes>
                        <LoadoutChanges v-bind="theoryResult.panels" :fields="limitFields" :embedded="!!workspace" :events="limitEvents"
                          :comparison="theoryResult.comparison" :warnings="theoryResult.warnings" />
                      </template>
                      <template #equipment>
                        <div :class="workspace ? 'ag-sets' : 'ag-contents'">
                          <p>
                            四件套 ·
                            <template v-if="!workspace || resolveTwoPieceLabel(mainSlot.fourPieceDriveDiscId) !== resolveTwoPieceLabel(theoryResult.four)">
                              <DiscSetText v-if="workspace" :sets="driveDiscs" :text="resolveTwoPieceLabel(mainSlot.fourPieceDriveDiscId)" />
                              <template v-else>{{ resolveTwoPieceLabel(mainSlot.fourPieceDriveDiscId) }}</template> →
                            </template>
                            <b><DiscSetText v-if="workspace" :sets="driveDiscs" :text="resolveTwoPieceLabel(theoryResult.four)" />
                              <template v-else>{{ theoryResult.four }}</template></b>
                          </p>
                          <p>
                            两件套 ·
                            <template v-if="!workspace || resolveTwoPieceLabel(mainSlot.twoPieceDriveDiscId) !== resolveTwoPieceLabel(theoryResult.two)">
                              <DiscSetText v-if="workspace" :sets="driveDiscs" :text="resolveTwoPieceLabel(mainSlot.twoPieceDriveDiscId)" />
                              <template v-else>{{ resolveTwoPieceLabel(mainSlot.twoPieceDriveDiscId) }}</template> →
                            </template>
                            <b><DiscSetText v-if="workspace" :sets="driveDiscs" :text="resolveTwoPieceLabel(theoryResult.two)" />
                              <template v-else>{{ theoryResult.two }}</template></b>
                          </p>
                        </div>
                      </template>
                      <GearAllocationTable v-if="workspace" :rows="theoryResult.rows" :used="theoryResult.used"
                        :total-budget="affixAllocTotalRolls" :cost-per-conflict="gameAffixSettings.extraCost" />
                      <div v-else class="loadout-rows">
                        <div v-for="row in theoryResult.rows" :key="row.entry.id">
                          <small>{{ row.entry.group }}</small
                          ><span>{{ row.entry.label }}</span
                          ><b>× {{ row.rolls }}</b>
                        </div>
                      </div>
                    </GearOutcome>
                  </section>
                </template>
                <template v-else-if="showAllocationResult">
                  <div class="result-head" v-if="!workspace && affixAllocResult && !affixAllocLoading && !affixAllocError">
                    <h3>
                      求解结果 <span>{{ ruleName }}</span>
                    </h3>
                    <button type="button" class="ghost-btn" @click="affixAllocCollapsed = !affixAllocCollapsed">
                      {{ affixAllocCollapsed ? '展开结果' : '收起结果' }}
                    </button>
                  </div>
                  <AffixAllocationResult :arcade="!!workspace"
                    v-show="workspace || affixAllocLoading || !affixAllocCollapsed"
                    :result="affixAllocResult"
                    :library="affixAllocResultLibrary.length ? affixAllocResultLibrary : affixLibraryEntries"
                    :loading="affixAllocLoading"
                    :error="affixAllocError"
                    :progress="affixAllocProgress"
                    :stale="affixAllocResultStale"
                    :elapsed-ms="affixAllocElapsedMs"
                    :live-ms="affixAllocLoading ? affixAllocTickMs : null"
                  >
                    <template v-if="!workspace && affixAllocResult && !affixAllocResultStale">
                      <p class="hint">{{ describeAttributes(affixAllocResult) }}</p>
                    </template>
                    <template #changes v-if="affixAllocResult?.panels && !affixAllocResultStale">
                      <LoadoutChanges v-bind="affixAllocResult.panels" :fields="limitFields" :embedded="!!workspace" :events="limitEvents"
                        :comparison="affixAllocResult.comparison" :warnings="affixAllocResult.warnings" />
                    </template>
                    <template #curve>
                      <template v-if="affixAllocDetailTab === 'curve'">
                        <!-- 空数组也渲染：分组 chip 在面板里，选到「没有正收益条目」的组时得留个换回去的入口 -->
                        <BenefitCurvePanel
                          v-if="affixAllocCurveData"
                          v-model:mode="affixAllocCurveMode"
                          v-model:group="affixAllocCurveGroup"
                          v-model:max-added="affixAllocCurveMaxRolls"
                          :series="affixAllocCurveData"
                          :groups="affixAllocCurveGroups"
                          title="收益曲线"
                        />
                        <p v-if="affixAllocCurveData && !affixAllocCurveData.length" class="hint">
                          本组没有正收益条目（0 收益与负收益不画）；换一组看看。
                        </p>
                        <p v-else-if="affixBenefitSeriesLoading" class="hint">
                          收益曲线计算中…（首屏只算「+1 档」表，曲线按需补算）
                        </p>
                        <p v-else-if="!affixAllocCurveData" class="hint">暂无收益曲线数据。</p>
                      </template>
                    </template>
                  </AffixAllocationResult>
                </template>
              </template>
            </GearLayout>
            <ArcadeLayer :inline="!workspace" :open="affixSearchAdvancedOpen" title="搜索高级设置"
              icon="gear" kind="sheet" class="ag-advanced" @close="affixSearchAdvancedOpen = false">
              <AffixSearchAdvancedModal :inline="!!workspace"
                :open="affixSearchAdvancedOpen"
                :params="affixSearchParams"
                :mode="solveMode"
                :preset="affixSearchSettings.preset"
                @close="affixSearchAdvancedOpen = false"
                @update="setAffixSearchCustom"
              />
              <template #footer>
                <span>修改自动保存为自定义预设</span>
                <button class="ag-primary" type="button" @click="affixSearchAdvancedOpen = false">完成</button>
              </template>
            </ArcadeLayer>
          </template>
        </template>

      </template>
    </template>
    <!-- ============ 扫掠柱图模式（原逻辑） ============ -->
    <template v-else>
      <GearLayout :arcade="!!workspace" settings="配比条件" title="期望伤害"
        :context="mainAgent?.name + ' · ' + (sweepPanelSource === 'initial' ? '初始面板' : '导入面板')"
        :hint="analysisTabs[3].hint" :busy="sweepComputing"
        :summary="sweepDamageKind ? (sweepDamageKind === 'direct' ? '直伤' : '异常') + ' · ' + outLabel : '选择伤害模式'">
        <template #settings>
          <div class="kind-mode-row" role="tablist" aria-label="最优词条伤害模式">
            <span class="kind-mode-label">伤害模式</span>
            <button
              type="button"
              role="tab"
              class="chip"
              :class="{ active: sweepDamageKind === 'direct' }"
              :aria-selected="sweepDamageKind === 'direct'"
              @click="setDamageKind('direct')"
              >
                直伤
            </button>
            <button
              type="button"
              role="tab"
              class="chip"
              :class="{ active: sweepDamageKind === 'anomaly' }"
              :aria-selected="sweepDamageKind === 'anomaly'"
              @click="setDamageKind('anomaly')"
              >
                异常
            </button>
            <span class="kind-mode-label">面板来源</span>
            <button
              type="button"
              role="tab"
              class="chip"
              :class="{ active: sweepPanelSource === 'initial' }"
              :aria-selected="sweepPanelSource === 'initial'"
              title="初始面板下，当前角色按配装和扫掠词条试算，队友沿用各自激活的面板。"
              @click="sweepPanelSource = 'initial'"
              >
                初始面板
            </button>
            <button
              type="button"
              role="tab"
              class="chip"
              :class="{ active: sweepPanelSource === 'imported' }"
              :aria-selected="sweepPanelSource === 'imported'"
              title="从角色配置中激活的局外面板开始，再叠加扫掠词条。"
              @click="sweepPanelSource = 'imported'"
              >
                导入面板
            </button>
            <p v-if="!sweepDamageKind" class="hint kind-mode-hint">请先选择直伤或异常，再配置词条并开始计算。</p>
          </div>

          <template v-if="sweepDamageKind">
            <GearDisclosure :arcade="!!workspace" flat title="主属性" :summary="sweepMainStatsEditable ? '4 / 5 / 6 号位' : '沿用导入'">
              <div class="sweep-main-stats">
                <div class="sweep-main-stats-head">
                  <span class="filter-label">{{ workspace ? '试算主属性' : '4/5/6 号主属性（扫掠专用）' }}
                    <InfoTip v-if="workspace" label="面板口径说明" title="试算主属性"
                      :items="sweepMainStatsEditable
                        ? ['4、5、6 号位用于推导配比、差异、曲线和组合试算。', '不影响导入面板和词条分析。修改后请重新开始计算。']
                        : ['当前沿用导入面板的 4、5、6 号位。', '切换到初始面板后可以调整主属性。']" />
                  </span>
                  <button
                    type="button"
                    class="ghost-btn"
                    :disabled="!sweepMainStatsEditable"
                    :title="sweepMainStatsEditable ? '重置为导入面板的 4/5/6' : '导入面板口径下固定按导入的 4/5/6，不可修改'"
                    @click="resetSweepMainStats"
                    >
                      重置为导入
                  </button>
                </div>
                <div class="main-stat-selects">
                  <label>
                    <span class="combined-main-stat-label">4号</span>
                    <select
                      :value="sweepMainStats.slot4MainStat"
                      :disabled="!sweepMainStatsEditable"
                      @change="setSweepMainStat('slot4MainStat', $event)"
                    >
                      <option value="">未选择（空）</option>
                      <option v-for="opt in DRIVE_DISC_SLOT_4_OPTIONS" :key="`sweep-4-${opt.id}`" :value="opt.id">
                        {{ opt.label }}
                      </option>
                    </select>
                  </label>
                  <label>
                    <span class="combined-main-stat-label">5号</span>
                    <select
                      :value="sweepMainStats.slot5MainStat"
                      :disabled="!sweepMainStatsEditable"
                      @change="setSweepMainStat('slot5MainStat', $event)"
                    >
                      <option value="">未选择（空）</option>
                      <option v-for="opt in DRIVE_DISC_SLOT_5_OPTIONS" :key="`sweep-5-${opt.id}`" :value="opt.id">
                        {{ opt.label }}
                      </option>
                    </select>
                  </label>
                  <label>
                    <span class="combined-main-stat-label">6号</span>
                    <select
                      :value="sweepMainStats.slot6MainStat"
                      :disabled="!sweepMainStatsEditable"
                      @change="setSweepMainStat('slot6MainStat', $event)"
                    >
                      <option value="">未选择（空）</option>
                      <option v-for="opt in DRIVE_DISC_SLOT_6_OPTIONS" :key="`sweep-6-${opt.id}`" :value="opt.id">
                        {{ opt.label }}
                      </option>
                    </select>
                  </label>
                </div>
                <p v-if="workspace" class="hint">{{ sweepMainStatsEditable ? '修改后请重新开始计算。' : '沿用导入，切换至初始面板后可修改。' }}</p>
                <InfoTip
                  v-else-if="sweepMainStatsEditable"
                  label="面板口径说明"
                  text="初始面板口径：这里的 4/5/6 决定面板推导（词条上限 / 柱图 / 差异 / 曲线 / 组合试算），不改动导入面板与词条分析页。改完需重新点「开始计算」。"
                />
                <InfoTip
                  v-else
                  label="面板口径说明"
                  text="导入面板口径：4/5/6 固定按导入的来，不在此处修改（要改请切「初始面板」）。"
                />
              </div>
            </GearDisclosure>
            <div class="alloc-layout">
              <div class="alloc-left">
                <template v-if="sweepDamageKind === 'direct'">
                  <div :class="workspace ? 'ag-contents' : 'grid two ag-classic-fields'">
                    <GearDisclosure :arcade="!!workspace" flat title="固定词条" :summary="'暴击 ' + directAlloc.critRate + ' 条'">
                      <h3 class="block-title">直伤词条分配</h3>
                      <p class="constraint-hint">
                        <template v-if="isMb">
                          总词条数 = 暴击 + 爆伤 + 局外大生命 + 局外大攻击（不含精通）；约束：总 ≤
                          {{ DIRECT_CONSTRAINTS.maxTotalRolls }}，且 精通 + 攻击力 + 生命值 + 穿透 + 总 ≤
                          {{ DIRECT_CONSTRAINTS.maxAtkPenTotal }}
                        </template>
                        <template v-else>
                          总词条数 = 暴击 + 爆伤 + {{ outLabel }}（不含精通）；约束：总 ≤
                          {{ DIRECT_CONSTRAINTS.maxTotalRolls }}，且 精通 + {{ flatLabel }} + 穿透 + 总 ≤
                          {{ DIRECT_CONSTRAINTS.maxAtkPenTotal }}
                        </template>
                      </p>
                      <div :class="workspace ? 'grid two' : 'ag-contents'">
                        <label class="field">
                          <span>{{ isMb ? '攻击力' : flatLabel }}</span>
                          <input v-model.lazy.number="directAlloc.flatStat" type="number" min="0" step="1" />
                        </label>
                        <label v-if="isMb" class="field">
                          <span>生命值</span>
                          <input v-model.lazy.number="directAlloc.hpFlat" type="number" min="0" step="1" />
                        </label>
                        <label class="field">
                          <span>穿透值</span>
                          <input v-model.lazy.number="directAlloc.pen" type="number" min="0" step="1" />
                        </label>
                        <label class="field">
                          <span>精通</span>
                          <input v-model.lazy.number="directAlloc.mastery" type="number" min="0" step="1" />
                          <small class="hint">固定填写，不计入总词条分配</small>
                        </label>
                        <label v-if="isMb" class="field">
                          <span>局外大攻击</span>
                          <input v-model.lazy.number="directAlloc.atkPercent" type="number" min="0" step="1" />
                          <small class="hint">固定填写，计入总词条数</small>
                        </label>
                        <label class="field">
                          <span>暴击</span>
                          <input v-model.lazy.number="directAlloc.critRate" type="number" min="0" step="1" />
                          <small v-if="!isFengYu" class="hint">
                            {{
                              fullCritRemaining.status === 'need'
                                ? `${fullCritRemaining.capRolls} 条满爆，当前还需 ${fullCritRemaining.rolls} 条满爆（当前 ${fullCritRemaining.panelCrit}% / ${fullCritRemaining.target}%）`
                                : fullCritRemaining.status === 'overflow'
                                  ? `${fullCritRemaining.capRolls} 条满爆，当前溢出 ${fullCritRemaining.overflowRolls} 条暴击（当前 ${fullCritRemaining.panelCrit}% / ${fullCritRemaining.target}%）`
                                  : `${fullCritRemaining.capRolls} 条满爆（当前 ${fullCritRemaining.panelCrit}% / ${fullCritRemaining.target}%）`
                            }}
                          </small>
                        </label>
                      </div>
                    </GearDisclosure>
                    <div :class="workspace ? 'ag-total' : 'ag-contents'">
                      <label class="field">
                        <span>总词条数</span>
                        <input v-model.lazy.number="directAlloc.totalRolls" type="number" min="0" step="1" />
                        <small class="hint">
                          可分配余量 {{ remainDirect }}（{{
                            isMb ? '局外大生命+爆伤' : `${outLabel}+爆伤`
                          }}）
                        </small>
                      </label>
                    </div>
                  </div>
                  <p v-if="directError" class="err">{{ directError }}</p>
                </template>

                <template v-else>
                  <div :class="workspace ? 'ag-contents' : 'grid two ag-classic-fields'">
                    <GearDisclosure :arcade="!!workspace" flat title="固定词条" :summary="'穿透值 ' + anomalyAlloc.pen + ' 条'">
                      <h3 class="block-title">异常词条分配</h3>
                      <p class="constraint-hint">
                        总词条数 = 精通 + {{ outLabel }}；约束：总 ≤ {{ ANOMALY_CONSTRAINTS.maxTotalRolls }}，且
                        {{ flatLabel }} + 穿透 + 总 ≤ {{ ANOMALY_CONSTRAINTS.maxAtkPenTotal }}
                      </p>
                      <div :class="workspace ? 'grid two' : 'ag-contents'">
                        <label class="field">
                          <span>{{ flatLabel }}</span>
                          <input v-model.lazy.number="anomalyAlloc.flatStat" type="number" min="0" step="1" />
                        </label>
                        <label class="field">
                          <span>穿透值</span>
                          <input v-model.lazy.number="anomalyAlloc.pen" type="number" min="0" step="1" />
                        </label>
                      </div>
                    </GearDisclosure>
                    <div :class="workspace ? 'ag-total' : 'ag-contents'">
                      <label class="field">
                        <span>总词条数</span>
                        <input v-model.lazy.number="anomalyAlloc.totalRolls" type="number" min="0" step="1" />
                      </label>
                    </div>
                  </div>
                  <p v-if="anomalyError" class="err">{{ anomalyError }}</p>
                </template>
              </div>

            </div>
            <GearLimits v-if="workspace" v-model="attributeLimits" :agent-name="mainAgent?.name" :fields="limitFields" :disabled="solverBusy" />
          </template>
        </template>
        <template #actions v-if="sweepDamageKind">
          <div class="calc-commit-row">
            <button
              type="button"
              class="calc-run-btn"
              :class="{ 'is-computing': sweepComputing }"
              :disabled="sweepComputing || (sweepDamageKind === 'direct' ? Boolean(directError) : Boolean(anomalyError))"
              @click="startCalculation"
            >
              {{ sweepComputing ? '计算中…' : '开始计算' }}
            </button>
            <p v-if="sweepNeedsCommit" class="hint calc-commit-hint">
              {{ workspace ? (sweepCommitted ? '条件已变，请重新计算' : '条件就绪后开始计算') : '配好后点「开始计算」。改暴击、总词条、固定条、主属性、敌人或增益后，也需再点一次。' }}
            </p>
            <p v-else-if="sweepCommitted && !sweepComputing" class="hint calc-commit-hint calc-commit-hint--synced">
              {{ workspace ? '已按当前配置计算' : '已按当前配置计算。再改暴击、总词条或其他配置后，请再点「开始计算」。' }}
            </p>
          </div>
        </template>
        <template #default>
          <div v-if="workspace && !sweepDamageKind" class="ag-empty">
            <ArcadeIcon name="stat" :size="32" /><strong>先选择直伤或异常</strong>
            <span>设置词条数并开始计算，点选柱子查看这组配比的明细。</span>
          </div>
          <template v-if="sweepDamageKind">
            <h3 v-if="!workspace" class="block-title">
              {{ hasEventMode ? '伤害事件期望柱状图' : '期望伤害柱状图' }}
            </h3>
            <p v-if="sweepComputing && hasEventMode" class="hint sweep-status">柱状图重算中…</p>
            <p v-if="!workspace" class="hint">
              <template v-if="hasEventMode">
                默认显示全部事件总伤害（单柱）。可在下方勾选参与统计的事件，查看其合计伤害随词条分配的变化。X 轴为「{{
                  outLabel
                }}条数 / {{ sweepDamageKind === 'direct' ? '爆伤' : '精通' }}条数」。点击柱体查看详情。
              </template>
              <template v-else>
                X 轴标签为「{{ outLabel }}条数 / {{ sweepDamageKind === 'direct' ? '爆伤' : '精通' }}条数」。点击柱体查看详情。
              </template>
            </p>
            <div :class="workspace ? 'ag-chart-tools' : 'ag-contents'">
              <div v-if="hasEventMode && chartEventOptions.length" class="chart-event-filter">
                <div class="chart-event-filter-head">
                  <span class="filter-label">统计事件</span>
                  <span v-if="chartEventSelectionSummary" class="chart-event-filter-summary">
                    {{ chartEventSelectionSummary }}
                  </span>
                  <template v-if="workspace || chartEventOverflow">
                    <button type="button" class="ghost-btn" @click="chartEventPickerOpen = true">
                      管理事件（{{ selectedChartEventIds.length }}/{{ chartEventOptions.length }}）
                    </button>
                  </template>
                  <button
                    v-else-if="selectedChartEventIds.length !== chartEventOptions.length"
                    type="button"
                    class="ghost-btn"
                    @click="selectAllChartEvents"
                    >
                      全选
                  </button>
                </div>
                <div v-if="!workspace && !chartEventOverflow" class="chart-event-filter-list">
                  <button
                    v-for="opt in chartEventOptions"
                    :key="opt.id"
                    type="button"
                    class="chart-event-chip"
                    :class="{ active: isChartEventSelected(opt.id) }" :aria-pressed="isChartEventSelected(opt.id)"
                    :title="opt.metaText"
                    @click="toggleChartEvent(opt.id)"
                  >
                    <span class="chart-event-chip-top">
                      <span class="chart-event-kind">{{ opt.kindLabel }}</span>
                      <span class="chart-event-name">{{ opt.label }}</span>
                    </span>
                    <span class="chart-event-meta">{{ opt.metaText }}</span>
                  </button>
                </div>
                <p v-if="!workspace" class="chart-event-filter-hint">
                  标注含类型、产生角色（如有）、暴击模式、次数与
                  {{ selectedIndex != null ? '当前选中柱体' : '首个扫掠点' }}的期望伤害。
                  <template v-if="chartEventOverflow">事件较多，点「管理事件」在弹窗中勾选。</template>
                </p>

                <component :is="workspace ? ArcadeLayer : IkModalShell"
                  v-if="workspace || chartEventOverflow"
                  v-bind="workspace ? { title: '统计事件管理', icon: 'list', kind: 'wide' } : { size: 'wide' }"
                  :open="chartEventPickerOpen" @close="chartEventPickerOpen = false">
                  <template #header>
                    <div class="ik-modal-header-row">
                      <h3 class="ik-modal-header-title">统计事件管理</h3>
                      <span class="chart-event-picker-count">
                        已选 {{ selectedChartEventIds.length }} / {{ chartEventOptions.length }}
                      </span>
                    </div>
                  </template>
                  <div class="chart-event-picker">
                    <div class="chart-event-picker-toolbar">
                      <span class="hint">勾选参与统计的事件，全选时显示总伤害。</span>
                      <button
                        v-if="workspace || selectedChartEventIds.length !== chartEventOptions.length"
                        :disabled="selectedChartEventIds.length === chartEventOptions.length"
                        type="button"
                        class="ghost-btn"
                        @click="selectAllChartEvents"
                        >
                          全选
                      </button>
                    </div>
                    <div class="chart-event-picker-list">
                      <button
                        v-for="opt in chartEventOptions"
                        :key="opt.id"
                        type="button"
                        class="chart-event-chip"
                        :class="{ active: isChartEventSelected(opt.id) }" :aria-pressed="isChartEventSelected(opt.id)"
                        :title="opt.metaText"
                        @click="toggleChartEvent(opt.id)"
                      >
                        <span class="chart-event-chip-top">
                          <span class="chart-event-kind">{{ opt.kindLabel }}</span>
                          <span class="chart-event-name">{{ opt.label }}</span>
                        </span>
                        <span class="chart-event-meta">{{ opt.metaText }}</span>
                      </button>
                    </div>
                  </div>
                  <template #footer v-if="workspace">
                    <span>已选 {{ selectedChartEventIds.length }} / {{ chartEventOptions.length }}</span>
                    <button type="button" class="ag-primary" @click="chartEventPickerOpen = false">完成</button>
                  </template>
                </component>
              </div>
            </div>
            <p v-if="!barLabels.length" class="empty">
              <template v-if="sweepDamageKind === 'direct' && directError">{{ directError }}</template>
              <template v-else-if="sweepDamageKind === 'anomaly' && anomalyError">{{ anomalyError }}</template>
              <template v-else-if="!sweepCommitted || sweepNeedsCommit">
                请点击「开始计算」生成柱状图。
              </template>
              <template v-else>当前约束下没有可用分配，请调整总词条数或 4/5/6 号主属性后再试。</template>
            </p>
            <OptimalDamageBarChart :stretch="!!workspace"
              v-else-if="hasEventMode && eventTotalBarSeries?.length"
              :labels="barLabels"
              :series="eventTotalBarSeries"
              :selected-index="selectedIndex"
              @select="selectBar"
            />
            <OptimalDamageBarChart :stretch="!!workspace"
              v-else-if="sweepDamageKind === 'direct'"
              :labels="barLabels"
              :series="directBarSeries"
              :selected-index="selectedIndex"
              @select="selectBar"
            />
            <div v-else class="anomaly-charts">
              <div v-for="chart in anomalyChartList" :key="chart.key" class="anomaly-chart-item">
                <h4 class="sub-title">{{ chart.title }}</h4>
                <OptimalDamageBarChart :stretch="!!workspace"
                  :labels="barLabels"
                  :series="chart.series"
                  :height="180"
                  :selected-index="selectedIndex"
                  :hover-index="anomalyHoverIndex"
                  @select="selectBar"
                  @hover="anomalyHoverIndex = $event"
                />
              </div>
            </div>

            <!-- 查看面板（2026-10-05 用户要求）：柱状图下方，与招式流程区「查看面板」同款；
                 展示当前柱（选中柱/首柱）的局外 + 局内面板，数据与柱子数值同源（displayEval） -->
            <div :class="workspace ? 'ag-inspect' : 'ag-contents'">
              <div v-if="sweepCommitted && sweepDamageKind" class="bar-panel-showcase">
                <button
                  type="button"
                  class="chip"
                  :aria-expanded="barPanelShowcaseOpen"
                  @click="barPanelShowcaseOpen = !barPanelShowcaseOpen"
                >
                  {{ barPanelShowcaseOpen ? '收起面板' : '查看面板' }}
                </button>
                <ArcadeLayer :inline="!workspace" :open="barPanelShowcaseOpen" icon="grid" title="当前配比面板"
                  kind="wide" @close="barPanelShowcaseOpen = false">
                  <div v-if="barPanelShowcaseOpen" class="bar-panel-showcase-body">
                    <template v-if="displayEval && showcaseExternalPanel">
                      <p class="bar-panel-showcase-sub">局外面板</p>
                      <dl class="bar-panel-showcase-grid">
                        <div
                          v-for="field in barPanelShowcaseExternalFields"
                          :key="`bext-${field.key}`"
                          class="bar-panel-showcase-item"
                        >
                          <dt>{{ field.label }}</dt>
                          <dd>{{ formatPanelShowcaseStat(field.key, showcaseExternalPanel[field.key]) }}</dd>
                        </div>
                        <div v-for="row in resourceRecoveryRows(mainAgent?.basePanel)" :key="row.key" class="bar-panel-showcase-item">
                          <dt>{{ row.label }}</dt>
                          <dd>{{ row.value }}</dd>
                        </div>
                      </dl>
                      <template v-if="displayEval.finalPanel">
                        <p class="bar-panel-showcase-sub bar-panel-showcase-sub--final">局内面板（含增益）</p>
                        <dl class="bar-panel-showcase-grid">
                          <div
                            v-for="field in barPanelShowcaseFinalFields"
                            :key="`bfin-${field.key}`"
                            class="bar-panel-showcase-item"
                          >
                            <dt>{{ field.label }}</dt>
                            <dd>{{ formatPanelShowcaseStat(field.key, displayEval.finalPanel[field.key]) }}</dd>
                          </div>
                          <div v-for="row in resourceRecoveryRows(mainAgent?.basePanel)" :key="row.key" class="bar-panel-showcase-item">
                            <dt>{{ row.label }}</dt>
                            <dd>{{ row.value }}</dd>
                          </div>
                        </dl>
                      </template>
                      <p v-else class="hint">暂无局内结果</p>
                    </template>
                    <p v-else class="hint">暂无可展示的面板数据（先点「开始计算」生成柱状图）。</p>
                  </div>
                </ArcadeLayer>
              </div>
              <GearDisclosure v-if="hasEventMode" :arcade="!!workspace" flat wide title="事件词条敏感度">
                <div v-if="hasEventMode" class="event-affix-impact">
                  <div class="lazy-action-row">
                    <h4 class="sub-title">事件词条敏感度</h4>
                    <button
                      type="button"
                      class="chip"
                      :disabled="eventAffixImpactLoading || sweepComputing || !analysisCounts"
                      @click="loadEventAffixImpact"
                    >
                      {{ eventAffixImpactLoading ? '计算中…' : showEventAffixImpact ? '重新计算' : '计算敏感度' }}
                    </button>
                    <!-- 计算完成后可收起（2026-10-05 用户要求）：折叠表格与说明，保留标题行与操作 -->
                    <button
                      v-if="showEventAffixImpact"
                      type="button"
                      class="chip"
                      @click="eventAffixImpactFolded = !eventAffixImpactFolded"
                    >
                      {{ eventAffixImpactFolded ? '展开结果' : '收起结果' }}
                    </button>
                  </div>
                  <div v-show="showEventAffixImpact && !eventAffixImpactFolded">
                    <p v-if="!showEventAffixImpact" class="hint">
                      事件较多时自动计算较慢，需要时再点击「计算敏感度」。
                    </p>
                    <template v-else-if="filteredEventAffixImpact.length">
                      <p v-if="eventAffixImpactStale || eventAffixImpactLoading" class="hint">
                        分配已变更，表格保留中，正在按新分配刷新…
                      </p>
                      <p v-else class="hint">
                        对比当前分配下各候选副词条 +1 后，各事件伤害的最大变化。不受当前角色词条影响的事件（如非当前角色产生的紊乱/乱流）会单独标注。
                      </p>
                      <div class="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th :class="{ 'ag-impact-event': workspace }">伤害事件</th>
                              <th>当前期望</th>
                              <th>词条最大变化</th>
                              <th>{{ workspace ? '词条影响' : '是否受当前角色词条影响' }}</th>
                              <th v-if="!workspace">说明</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr
                              v-for="row in filteredEventAffixImpact"
                              :key="row.eventId"
                              :class="{ 'event-insensitive': !row.affixSensitive }"
                            >
                              <td>{{ row.displayName }}</td>
                              <td>{{ formatNumber(row.total) }}</td>
                              <td :class="row.maxAffixDelta > 0 ? 'pos' : ''">
                                {{ row.maxAffixDelta > 0 ? formatDelta(row.maxAffixDelta) : '0' }}
                              </td>
                              <td>{{ row.affixSensitive ? '受影响' : '不受影响' }}
                                <InfoTip v-if="workspace && !row.affixSensitive" label="不受影响的原因" :text="row.reason" />
                              </td>
                              <td v-if="!workspace" class="impact-reason">{{ row.reason }}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </template>
                    <p v-else class="hint">当前分配下暂无敏感度结果。</p>
                  </div>
                </div>
              </GearDisclosure>
            </div>
            <div v-if="analysisCounts && analysisEval" class="detail">
              <header class="detail-header">
                <h3>
                  {{ selectedIndex != null ? '选中分配' : '当前分配' }}：
                  <template v-if="sweepDamageKind === 'direct'">
                    <template v-if="selectedDirect">
                      {{ outLabel }} {{ selectedDirect.outPercent }} · 爆伤 {{ selectedDirect.critDmg }} · 暴击
                      {{ directAlloc.critRate }} · 精通 {{ directAlloc.mastery }}
                      <template v-if="isMb"> · 局外大攻击 {{ directAlloc.atkPercent }}</template>
                    </template>
                    <template v-else-if="analysisCounts">
                      暴击 {{ analysisCounts.critRate }} · 爆伤 {{ analysisCounts.critDmg }} ·
                      {{ outLabel }}
                      {{ outPercentFromAffixCounts(analysisCounts, isMb, isFengYu) }} · 精通
                      {{ analysisCounts.mastery }}
                      <template v-if="isMb"> · 局外大攻击 {{ analysisCounts.atkPercent }}</template>
                      <span class="hint-inline">（未点柱时按预览/首柱）</span>
                    </template>
                  </template>
                  <template v-else-if="selectedAnomaly">
                    {{ outLabel }} {{ selectedAnomaly.outPercent }} · 精通 {{ selectedAnomaly.mastery }}
                  </template>
                  <template v-else-if="analysisCounts">
                    {{ outLabel }}
                    {{ outPercentFromAffixCounts(analysisCounts, isMb, isFengYu) }} · 精通
                    {{ analysisCounts.mastery }}
                    <span class="hint-inline">（未点柱时按预览/首柱）</span>
                  </template>
                </h3>
                <div class="detail-tabs">
                  <button
                    type="button"
                    class="chip"
                    :class="{ active: detailTab === 'diff' }"
                    @click="detailTab = 'diff'"
                    >
                      词条差异计算
                  </button>
                  <button
                    type="button"
                    class="chip"
                    :class="{ active: detailTab === 'curve' }"
                    @click="detailTab = 'curve'"
                    >
                      收益曲线
                  </button>
                </div>
                <p v-if="hasEventMode && mainStatEventScopeHint" class="hint detail-scope-hint">
                  {{ mainStatEventScopeHint }}
                </p>
              </header>

              <p v-if="sweepDamageKind === 'anomaly' && !hasEventMode" class="metric-tabs">
                当前异常子类：{{
                  anomalySubKind === 'disorder'
                    ? '紊乱伤害'
                    : anomalySubKind === 'turbulence'
                      ? '乱流伤害'
                      : anomalySubKind === 'anomalyRelease'
                        ? '异放伤害'
                        : anomalySubKind === 'radiance'
                          ? '耀变伤害'
                          : anomalySubKind === 'additionalDamage'
                            ? ADDITIONAL_DAMAGE_LABEL
                            : '异常伤害'
                }}
              </p>

              <template v-if="detailTab === 'diff' && diffAnalysis">
                <h4 class="sub-title">副词条差异计算（相对当前分配 +1 条）</h4>
                <div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>候选词条</th>
                        <th>当前值</th>
                        <th>加一条</th>
                        <th>伤害差</th>
                        <th>百分比差</th>
                        <th
                          title="相对权重 = 本行百分比差 ÷ 本表最大百分比差，0~1（全表最大那条 = 1.000）"
                          >
                            相对权重
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in diffAnalysis.addOne" :key="row.key" :class="{ 'row-capped': row.capped }">
                        <td>{{ row.label }}</td>
                        <td>{{ row.currentValue }}</td>
                        <td>+{{ row.addOne }}</td>
                        <td :class="row.capped ? '' : row.damageDelta >= 0 ? 'pos' : 'neg'">
                          {{ row.capped ? '—' : formatDelta(row.damageDelta) }}
                        </td>
                        <td :class="row.capped ? 'capped-note' : row.percentDelta >= 0 ? 'pos' : 'neg'">
                          {{ row.capped ? row.note || '已达上限' : formatPercent(row.percentDelta) }}
                        </td>
                        <td class="diff-weight-cell">
                          <span
                            class="diff-weight-bar"
                            :style="{ width: `${Math.max(0, Math.min(1, row.weight ?? 0)) * 100}%` }"
                          />
                          <span class="diff-weight-text">
                            {{ row.capped ? '—' : (row.weight ?? 0) > 0 ? (row.weight ?? 0).toFixed(3) : '—' }}
                          </span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <h4 class="sub-title">已有副词条替换参考（-1 换最优候选 +1）</h4>
                <div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>当前词条</th>
                        <th>减一条</th>
                        <th>最优替换</th>
                        <th>加一条</th>
                        <th>伤害差</th>
                        <th>百分比差</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in diffAnalysis.replace" :key="row.key" :class="{ 'row-capped': row.capped }">
                        <td>{{ row.label }}</td>
                        <td>-{{ row.removeOne }}</td>
                        <td>{{ row.bestReplaceLabel }}</td>
                        <td>+{{ row.addOne }}</td>
                        <td :class="row.capped ? '' : row.damageDelta >= 0 ? 'pos' : 'neg'">
                          {{ row.capped ? '—' : formatDelta(row.damageDelta) }}
                        </td>
                        <td :class="row.capped ? 'capped-note' : row.percentDelta >= 0 ? 'pos' : 'neg'">
                          {{ row.capped ? row.note || '已达上限' : formatPercent(row.percentDelta) }}
                        </td>
                      </tr>
                      <tr v-if="!diffAnalysis.replace.length">
                        <td colspan="6" class="empty-cell">当前无可替换的已有候选词条</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div :class="workspace ? 'ag-inspect' : 'ag-contents'">
                  <GearDisclosure :arcade="!!workspace" flat wide title="按当前配比试算主属性组合"
                    :disabled="!comboBaselineReady || sweepComputing">
                    <p v-if="comboUnavailableReason" class="hint">{{ comboUnavailableReason }}</p>
                    <template v-else-if="combinedMainStatPreview">
                      <header class="main-stat-section-heading">
                        <h4 class="sub-title">
                          主词条组合替换（4/5/6 与 2 件套）
                          <InfoTip
                            label="主词条组合替换说明"
                            text="在保持当前副词条分配不变的前提下，同时替换 4/5/6 号盘主属性与 2 件套并对比总伤害变化。"
                          />
                        </h4>
                      </header>

                      <div class="combined-main-stat-card">
                        <header class="combined-main-stat-card__header">
                          <h5 v-if="!workspace">组合试算</h5>
                          <button type="button" class="reset-combination-btn" @click="resetCombinedMainStatDraft">
                            重置为当前
                          </button>
                          <button v-if="workspace" type="button" class="ghost-btn" @click="emit('open-import', mainSlotIndex)">编辑角色 ↗</button>
                        </header>

                        <div class="main-stat-stack main-stat-stack--current">
                          <p class="main-stat-stack-title">当前主属性</p>
                          <ul class="main-stat-stack-list">
                            <li>
                              <span class="main-stat-slot-badge">4</span>
                              <span class="main-stat-slot-value">{{ combinedMainStatPreview.currentLabels.slot4 }}</span>
                            </li>
                            <li>
                              <span class="main-stat-slot-badge">5</span>
                              <span class="main-stat-slot-value">{{ combinedMainStatPreview.currentLabels.slot5 }}</span>
                            </li>
                            <li>
                              <span class="main-stat-slot-badge">6</span>
                              <span class="main-stat-slot-value">{{ combinedMainStatPreview.currentLabels.slot6 }}</span>
                            </li>
                            <li>
                              <span class="main-stat-slot-badge">2</span>
                              <span class="main-stat-slot-value">
                                <DiscSetText v-if="workspace" :sets="driveDiscs" :text="combinedMainStatPreview.currentLabels.twoPiece" />
                                <template v-else>{{ combinedMainStatPreview.currentLabels.twoPiece }}</template>
                              </span>
                            </li>
                          </ul>
                        </div>

                        <i class="combined-main-stat-arrow" aria-hidden="true">→</i>

                        <div class="main-stat-selects">
                          <label>
                            <span class="combined-main-stat-label">4号替换为</span>
                            <select v-model="combinedMainStatDraft.slot4MainStat">
                              <option value="">未选择（空）</option>
                              <option v-for="opt in DRIVE_DISC_SLOT_4_OPTIONS" :disabled="!mainCandidates.slot4MainStat.some(o => o.id === opt.id) && opt.id !== activeDriveDiscMainStats.slot4MainStat" :key="opt.id" :value="opt.id">
                                {{ opt.label }}
                              </option>
                            </select>
                          </label>
                          <label>
                            <span class="combined-main-stat-label">5号替换为</span>
                            <select v-model="combinedMainStatDraft.slot5MainStat">
                              <option value="">未选择（空）</option>
                              <option v-for="opt in DRIVE_DISC_SLOT_5_OPTIONS" :disabled="!mainCandidates.slot5MainStat.some(o => o.id === opt.id) && opt.id !== activeDriveDiscMainStats.slot5MainStat" :key="opt.id" :value="opt.id">
                                {{ opt.label }}
                              </option>
                            </select>
                          </label>
                          <label>
                            <span class="combined-main-stat-label">6号替换为</span>
                            <select v-model="combinedMainStatDraft.slot6MainStat">
                              <option value="">未选择（空）</option>
                              <option v-for="opt in DRIVE_DISC_SLOT_6_OPTIONS" :disabled="!mainCandidates.slot6MainStat.some(o => o.id === opt.id) && opt.id !== activeDriveDiscMainStats.slot6MainStat" :key="opt.id" :value="opt.id">
                                {{ opt.label }}
                              </option>
                            </select>
                          </label>
                          <label class="main-stat-two-piece-field">
                            <span class="combined-main-stat-label">2件套替换为</span>
                            <EquipPickerModal :arcade="!!workspace" :use-dialog-host="!!workspace"
                              v-model:open="combinedTwoPiecePickerOpen"
                              title="选择 2 件套"
                              description="可不佩戴；与 4 件套同套时不重复计入"
                              search-placeholder="搜索驱动盘…"
                              :items="(trialTwoPieces as unknown as Array<Record<string, unknown>>)"
                              allow-none
                              none-label="不佩戴"
                              :selected-id="combinedMainStatDraftTwoPieceId"
                              :selected-label="resolveTwoPieceLabel(combinedMainStatDraftTwoPieceId)"
                              :selected-avatar="resolveTwoPieceAvatar(combinedMainStatDraftTwoPieceId)"
                              @select="selectCombinedTwoPiece"
                            />
                          </label>
                        </div>

                        <div class="combined-result">
                          <span>总伤害变化</span>
                          <p v-if="mainStatEventScopeHint" class="hint combined-result-scope">{{ mainStatEventScopeHint }}</p>
                          <strong :class="combinedMainStatPreview.damageDelta >= 0 ? 'pos' : 'neg'">
                            <template v-if="combinedMainStatPreview.unchanged">与当前相同</template>
                            <template v-else>
                              {{ formatDelta(combinedMainStatPreview.damageDelta) }}
                              （{{ formatPercent(combinedMainStatPreview.percentDelta) }}）
                            </template>
                          </strong>
                          <p class="hint combined-result-detail">
                            当前 {{ formatNumber(combinedMainStatPreview.baseDamage) }}
                            → 试算 {{ formatNumber(combinedMainStatPreview.proposedDamage) }}
                            {{ combinedMainStatPreview.note }}
                          </p>
                        </div>
                      </div>

                      <section class="ranking-slot-filter">
                        <header class="ranking-slot-filter-header">
                          <h5>限定组合计算范围</h5>
                          <span class="hint">将计算 {{ rankingComboCount }} 种组合（不含当前配置）</span>
                        </header>
                        <div class="ranking-slot-filter-group">
                          <div class="ranking-slot-filter-row ranking-slot-filter-row--select">
                            <span class="ranking-slot-filter-label">2件套</span>
                            <div class="ranking-two-piece-picker">
                              <EquipPickerModal :arcade="!!workspace" :use-dialog-host="!!workspace"
                                v-model:open="rankingTwoPiecePickerOpen"
                                title="选择 2 件套"
                                description="单选，替换当前 2 件套数值参与排行计算"
                                search-placeholder="搜索驱动盘…"
                                :items="(trialTwoPieces as unknown as Array<Record<string, unknown>>)"
                                allow-none
                                none-label="不佩戴"
                                :selected-id="rankingTwoPieceId"
                                :selected-label="resolveTwoPieceLabel(rankingTwoPieceId)"
                                :selected-avatar="resolveTwoPieceAvatar(rankingTwoPieceId)"
                                @select="selectRankingTwoPiece"
                              />
                            </div>
                            <span class="hint">单选，替换当前 2 件套数值参与排行计算</span>
                          </div>
                          <div class="ranking-slot-filter-row">
                            <span class="ranking-slot-filter-label">4号</span>
                            <button type="button" class="chip chip--compact" @click="selectAllRankingSlotOptions(4)">全选</button>
                            <button
                              v-for="opt in mainCandidates.slot4MainStat"
                              :key="`rank-4-${opt.id}`"
                              type="button"
                              class="chip chip--compact"
                              :class="{ active: isRankingSlotOptionSelected(4, opt.id) }" :aria-pressed="isRankingSlotOptionSelected(4, opt.id)"
                              @click="toggleRankingSlotOption(4, opt.id)"
                            >
                              {{ opt.label }}
                            </button>
                          </div>
                          <div class="ranking-slot-filter-row">
                            <span class="ranking-slot-filter-label">5号</span>
                            <button type="button" class="chip chip--compact" @click="selectAllRankingSlotOptions(5)">全选</button>
                            <button
                              v-for="opt in mainCandidates.slot5MainStat"
                              :key="`rank-5-${opt.id}`"
                              type="button"
                              class="chip chip--compact"
                              :class="{ active: isRankingSlotOptionSelected(5, opt.id) }" :aria-pressed="isRankingSlotOptionSelected(5, opt.id)"
                              @click="toggleRankingSlotOption(5, opt.id)"
                            >
                              {{ opt.label }}
                            </button>
                          </div>
                          <div class="ranking-slot-filter-row">
                            <span class="ranking-slot-filter-label">6号</span>
                            <button type="button" class="chip chip--compact" @click="selectAllRankingSlotOptions(6)">全选</button>
                            <button
                              v-for="opt in mainCandidates.slot6MainStat"
                              :key="`rank-6-${opt.id}`"
                              type="button"
                              class="chip chip--compact"
                              :class="{ active: isRankingSlotOptionSelected(6, opt.id) }" :aria-pressed="isRankingSlotOptionSelected(6, opt.id)"
                              @click="toggleRankingSlotOption(6, opt.id)"
                            >
                              {{ opt.label }}
                            </button>
                          </div>
                        </div>
                      </section>

                      <div class="lazy-action-row combined-rankings-action">
                        <button
                          type="button"
                          class="chip"
                          :disabled="combinedMainStatRankingsLoading || !analysisCounts || rankingComboCount <= 0"
                          @click="loadCombinedMainStatRankings"
                        >
                          {{
                            combinedMainStatRankingsLoading
                              ? '排行计算中…'
                              : showCombinedMainStatRankings
                                ? '重新计算组合排行'
                                : '计算组合排行'
                          }}
                        </button>
                        <p v-if="showCombinedMainStatRankings && mainCombo.rankingNote">{{ mainCombo.rankingNote }}</p>
                        <button
                          v-if="showCombinedMainStatRankings && combinedRankingsExpanded && combinedMainStatRankings.length"
                          type="button"
                          class="chip"
                          @click="collapseCombinedMainStatRankings"
                          >
                            收起排行
                        </button>
                        <button
                          v-else-if="showCombinedMainStatRankings && combinedMainStatRankings.length"
                          type="button"
                          class="chip"
                          @click="expandCombinedMainStatRankings"
                          >
                          展开排行（{{ combinedMainStatRankings.length }} 条）
                        </button>
                        <span v-if="!showCombinedMainStatRankings" class="hint">
                          可先限定 4/5/6 候选与 2 件套再计算，减少运算量。
                        </span>
                      </div>

                      <div
                        v-if="showCombinedMainStatRankings && combinedRankingsExpanded && combinedMainStatRankings.length"
                        class="table-wrap combined-main-stat-table"
                      >
                        <table>
                          <thead>
                            <tr>
                              <th>4 / 5 / 6 主属性组合</th>
                              <th>伤害差值</th>
                              <th>百分比差值</th>
                              <th>操作</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr
                              v-for="row in combinedMainStatRankings"
                              :key="`${row.slot4}-${row.slot5}-${row.slot6}`"
                            >
                              <td>{{ row.summaryLabel }}</td>
                              <td :class="row.damageDelta >= 0 ? 'pos' : 'neg'">{{ formatDelta(row.damageDelta) }}</td>
                              <td :class="row.percentDelta >= 0 ? 'pos' : 'neg'">{{ formatPercent(row.percentDelta) }}</td>
                              <td>
                                <button type="button" class="chip chip--compact" @click="applyCombinedMainStatRanking(row)">
                                  填入试算
                                </button>
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </template>
                    <p v-else-if="workspace" class="hint" role="status">请先开始计算，生成当前配比。</p>
                  </GearDisclosure>
                  <GearDisclosure :arcade="!!workspace" flat wide title="主属性单槽替换" :disabled="!comboBaselineReady || sweepComputing">
                    <div class="main-stat-diff-toolbar">
                      <button
                        v-if="!showMainStatDiff"
                        type="button"
                        class="chip"
                        :disabled="mainStatDiffLoading || !comboBaselineReady"
                        @click="loadMainStatDiff"
                      >
                        {{ mainStatDiffLoading ? '分析中…' : '分析主属性单槽替换' }}
                      </button>
                    </div>

                    <template v-if="comboBaselineReady && showMainStatDiff && mainStatDiff">
                      <h4 class="sub-title">主词条差异计算（单槽位替换）</h4>
                      <div class="main-stat-diff">
                        <div v-for="slotDiff in mainStatDiff" :key="slotDiff.key" class="main-stat-card">
                          <p class="main-stat-title">{{ slotDiff.title }}</p>
                          <p class="main-stat-current">当前：<strong>{{ slotDiff.currentLabel }}</strong></p>
                          <div class="table-wrap">
                            <table>
                              <thead>
                                <tr>
                                  <th>替换为</th>
                                  <th>伤害差值</th>
                                  <th>百分比差值</th>
                                </tr>
                              </thead>
                              <tbody>
                                <tr v-for="row in slotDiff.rows" :key="row.id">
                                  <td>{{ row.label }}</td>
                                  <td :class="row.damageDelta >= 0 ? 'pos' : 'neg'">{{ formatDelta(row.damageDelta) }}</td>
                                  <td :class="row.percentDelta >= 0 ? 'pos' : 'neg'">{{ formatPercent(row.percentDelta) }}</td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    </template>
                    <p v-else-if="workspace && !comboBaselineReady" class="hint" role="status">{{ comboUnavailableReason || '请先开始计算，生成当前配比。' }}</p>
                  </GearDisclosure>
                  <small v-if="workspace" class="ag-combo-hint" role="status">
                    {{ sweepComputing ? '正在生成配比…' : comboBaselineReady ? '按当前配比试算' : comboUnavailableReason || '请先开始计算，生成配比' }}
                  </small>
                </div>
              </template>

              <p v-else-if="detailTab === 'diff'" class="hint" role="status">
                {{ diffPending || sweepComputing ? '词条差异计算中…' : '暂无词条差异，请检查配比条件后再开始计算。' }}
              </p>

              <template v-if="detailTab === 'curve' && benefitData">
                <div class="curve-title-row">
                  <button
                    type="button"
                    class="sub-title sub-title--link"
                    @click="curveFolded = !curveFolded"
                  >
                    {{ curveFolded ? '收益曲线（已收起，点开）' : '收益曲线（点收起）' }}
                  </button>
                  <h4 class="sub-title">下一条累计提升</h4>
                </div>

                <div v-show="!curveFolded">
                  <BenefitCurvePanel
                    v-model:mode="curveMode"
                    :series="benefitData.series"
                    :max-added="BENEFIT_CURVE_MAX_ADDED"
                    :hint="`最大新增 ${BENEFIT_CURVE_MAX_ADDED} 词条`"
                  />
                </div>

                <ul class="next-bars">
                  <li
                    v-for="row in [...benefitData.nextStep].sort((a, b) => Number(a.capped) - Number(b.capped) || b.percentDelta - a.percentDelta)"
                    :key="row.key"
                    :class="{ 'next-bars-item--capped': row.capped }"
                  >
                    <span class="next-label">{{ row.label }}</span>
                    <div class="next-track">
                      <div
                        class="next-fill"
                        :style="{
                          width: row.capped
                            ? '0%'
                            : `${Math.max(2, Math.min(100, Math.abs(row.percentDelta) * 8))}%`,
                          background: row.percentDelta >= 0 ? '#7dd3a0' : '#f07178',
                        }"
                      />
                    </div>
                    <strong :class="row.capped ? 'capped-note' : row.percentDelta >= 0 ? 'pos' : 'neg'">
                      {{ row.capped ? row.note || '已达上限' : formatPercent(row.percentDelta) }}
                    </strong>
                  </li>
                </ul>
              </template>
            </div>
          </template>
        </template>
      </GearLayout>
    </template>
    <InventorySolver
      v-if="inventoryBridge && inventoryVisited"
      v-show="inventoryVisible"
      v-model:drawer="solverDrawer"
      :visible="inventoryVisible"
      :arcade="!!workspace"
      @theory="solverTarget = 'theory'"
      @running="inventoryRunning = $event"
      :bridge="inventoryBridge"
      :team="teamSlots"
      :agents="agents"
      :sets="driveDiscs"
      :panels="slotPanels"
      :limits="limitsByAgent"
      :fields="limitFields"
      :flows="flowSelection"
      :flow-problem="selectedFlowProblem"
      :constraint-flow="constraintFlow"
      :generation="flowGeneration"
    >
      <GearFlowWeights v-model="extraFlowIds" :flows="optimizerFlows" :weights="flowWeights"
        :busy="solverBusy" :arcade="!!workspace" @weight="setWeight" />
    </InventorySolver>
  </section>
</template>

<style scoped>
.ag-classic-fields > :is(h3, .constraint-hint) { grid-column: 1 / -1 }
.theory-controls { display: flex; flex-wrap: wrap; gap: .6rem 1rem; align-items: end; margin-block: .65rem; }
.theory-controls span { padding: .35rem .55rem; background: #8881; border-radius: .4rem; }

.event-affix-impact {
  margin-top: 0.25rem;
}

/* 柱状图下方「查看面板」（2026-10-05）：样式**完全对齐**招式流程区的 sf-panel-showcase ——
   两列网格（label 左灰 / 数值右白），间距逐项一致；白天主题同口径覆盖 */
.bar-panel-showcase {
  margin-top: 0.4rem;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.bar-panel-showcase > .chip {
  align-self: flex-start;
}

.bar-panel-showcase-body {
  padding: 0.65rem 0.8rem;
  border: 1px solid #2d323a;
  border-radius: 10px;
  background: #0f1217;
}

.bar-panel-showcase-sub {
  margin: 0 0 0.4rem;
  font-size: 0.76rem;
  font-weight: 700;
  color: #c9a55c;
}

.bar-panel-showcase-sub--final {
  margin-top: 0.55rem;
  padding-top: 0.45rem;
  border-top: 1px solid #343a44;
  color: #8fbc7a;
}

.bar-panel-showcase-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.28rem 0.85rem;
}

.bar-panel-showcase-item {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.2rem;
  min-width: 0;
}

.bar-panel-showcase-item dt {
  margin: 0;
  flex: 1 1 auto;
  font-size: 0.72rem;
  color: #8b93a3;
  line-height: 1.35;
}

.bar-panel-showcase-item dd {
  margin: 0;
  flex: 0 0 auto;
  font-size: 0.74rem;
  font-weight: 600;
  color: #e8edf5;
  font-variant-numeric: tabular-nums;
}

.bar-panel-showcase-item--note dt {
  color: #d8a25c;
}

.bar-panel-showcase-item--note dd {
  color: #ffd479;
}

/* 白天主题（跟随卡片与流程区展示的浅色口径） */
:global(html[data-theme='light'] .bar-panel-showcase-body) {
  border-color: #e4e7ec;
  background: #ffffff;
  color: #1c212a;
}

:global(html[data-theme='light'] .bar-panel-showcase-item dt) {
  color: #667085;
}

:global(html[data-theme='light'] .bar-panel-showcase-item dd) {
  color: #1c212a;
}

:global(html[data-theme='light'] .bar-panel-showcase-item--note dt) {
  color: #9a6a00;
}

:global(html[data-theme='light'] .bar-panel-showcase-item--note dd) {
  color: #8a5a00;
}

/* 白天主题（跟随卡片与流程区展示的浅色口径） */
:global(html[data-theme='light'] .bar-panel-showcase-body) {
  border-color: #e4e7ec;
  background: #ffffff;
  color: #1c212a;
}

:global(html[data-theme='light'] .bar-panel-showcase-section-title) {
  color: #8a6d2e;
}

:global(html[data-theme='light'] .bar-panel-showcase-section-title--final) {
  color: #526b36;
}

:global(html[data-theme='light'] .bar-panel-showcase-row) {
  border-bottom-color: color-mix(in srgb, #1c212a 12%, transparent);
}

.event-insensitive td {
  color: #9aa3b5;
}

.impact-reason {
  max-width: 18rem;
  font-size: 0.82rem;
  line-height: 1.45;
}

.event-breakdown-table {
  margin-bottom: 0.75rem;
}

.result-section-title {
  margin: 0;
  font-size: 0.92rem;
  color: #e8eaed;
}

.event-summary-block {
  margin-bottom: 0.85rem;
  padding: 0.65rem 0.75rem;
  border: 1px solid #2d323a;
  border-radius: 10px;
  background: #0f1217;
}

.event-summary-list {
  margin: 0.45rem 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.event-summary-item {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.35rem 0.75rem;
  padding: 0.45rem 0.55rem;
  border: 1px solid #2a3038;
  border-radius: 8px;
  background: #141820;
  cursor: pointer;
}

.event-summary-item:hover {
  border-color: #3d4654;
}

.event-summary-item--active {
  border-color: rgba(125, 211, 160, 0.55);
  background: rgba(125, 211, 160, 0.08);
}

.event-summary-item--disabled {
  cursor: default;
  opacity: 0.72;
}

.event-summary-item--disabled:hover {
  border-color: #2a3140;
}

.event-summary-skip {
  color: #c07a7a;
  font-size: 0.8rem;
}

.event-summary-name {
  color: #e8ecf4;
  font-size: 0.86rem;
}

.event-summary-count {
  margin-left: 0.25rem;
  color: #9aa3b0;
  font-size: 0.8rem;
}

.event-summary-damage {
  color: #9aa3b0;
  font-size: 0.8rem;
}

.event-summary-total {
  margin: 0.55rem 0 0;
}

.chart-event-filter {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.chart-event-filter-head {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem 0.65rem;
  align-items: center;
}

.chart-event-filter-summary {
  flex: 1 1 12rem;
  font-size: 0.78rem;
  color: #9aa3b0;
  line-height: 1.45;
}

.chart-event-filter-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.chart-event-filter-hint {
  margin: 0;
  font-size: 0.75rem;
  color: #7a8494;
  line-height: 1.45;
}

/* 统计事件小窗（事件过多时收进 IkModalShell）：弹窗固定在深色底，无需单独适配浅色主题 */
.chart-event-picker-count {
  font-size: 0.78rem;
  color: #9aa3b0;
}

.chart-event-picker {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.75rem 0.9rem;
}

.chart-event-picker-toolbar {
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  align-items: center;
  justify-content: space-between;
}

.chart-event-picker-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-content: flex-start;
  padding: 0.1rem;
}

/*
 * 白天主题：统计事件小窗整体切浅色，与白天页面风格一致。
 * 用 `.ik-dialog:has(.chart-event-picker)` 限定只覆盖本弹窗（内容带组件 scoped 标记），
 * 不影响其他 ik 弹窗（项目里 calculatorLight.css 已有 :has 先例）。
 * 注意：Vue scoped 编译器对「连续两个 :global()」解析会丢选择器，这里整个选择器放一个 :global()。
 */
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .ik-dialog__outer) {
  background: #d9dce1;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .ik-dialog__inner) {
  background: #f2f3f5;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .ik-dialog__header) {
  background: #ffffff;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .ik-dialog__main) {
  background: #f2f3f5;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .ik-modal-header-title) {
  color: #1c212a;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-picker-count) {
  color: #667085;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-picker-toolbar .hint) {
  color: #667085;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-picker-toolbar .ghost-btn) {
  border-color: #d5dae3;
  background: #ffffff;
  color: #1c212a;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-chip) {
  border-color: #d5dae3 !important;
  background: #ffffff !important;
  color: #1c212a !important;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-chip.active) {
  border-color: #c9a55c !important;
  background: #fff8eb !important;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-chip .chart-event-kind) {
  background: #eef1f5 !important;
  color: #475467 !important;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-chip.active .chart-event-kind) {
  background: rgba(201, 165, 92, 0.18) !important;
  color: #1c212a !important;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-chip .chart-event-name) {
  color: #1c212a !important;
}
:global(html[data-theme='light'] .ik-dialog:has(.chart-event-picker) .chart-event-chip .chart-event-meta) {
  color: #667085 !important;
}

.chart-event-chip {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.2rem;
  min-width: 10rem;
  max-width: 100%;
  padding: 0.45rem 0.6rem;
  border: 1px solid #3a4048;
  border-radius: 10px;
  background: #141820;
  color: #e8ecf4;
  cursor: pointer;
  text-align: left;
}

.chart-event-chip:hover {
  border-color: #4d5666;
  background: #181e28;
}

.chart-event-chip.active {
  border-color: rgba(125, 211, 160, 0.55);
  background: rgba(125, 211, 160, 0.08);
}

.chart-event-chip-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}

.chart-event-kind {
  flex-shrink: 0;
  padding: 0.08rem 0.4rem;
  border-radius: 999px;
  background: #252b36;
  color: #c9d2de;
  font-size: 0.72rem;
  font-weight: 600;
}

.chart-event-chip.active .chart-event-kind {
  background: rgba(125, 211, 160, 0.18);
  color: #dff3e8;
}

.chart-event-name {
  font-size: 0.82rem;
  font-weight: 600;
  color: #eef2f7;
}

.chart-event-meta {
  font-size: 0.74rem;
  line-height: 1.4;
  color: #9aa3b0;
}

.filter-label {
  font-size: 0.8rem;
  color: #9aa3b0;
}

.opt-section {
  --calc-run-border: rgba(191, 255, 9, 0.45);
  --calc-run-bg: rgba(191, 255, 9, 0.12);
  --calc-run-text: #bfff09;
  --calc-run-bg-hover: rgba(191, 255, 9, 0.18);
  --calc-run-border-hover: rgba(191, 255, 9, 0.55);
  border: 1px solid #2a2d33;
  border-radius: 14px;
  background: linear-gradient(180deg, #171a1f 0%, #12151a 100%);
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.opt-header h2 {
  margin: 0;
  font-size: 1.05rem;
  color: #f0f2f6;
}

.opt-header p,
.constraint-hint,
.hint {
  margin: 0.25rem 0 0;
  font-size: 0.8rem;
  color: #9aa3b0;
}

.opt-section {
  --analysis-line: var(--calc-border, #363c46);
  --analysis-surface: var(--calc-surface-2, #1c2027);
  --analysis-gain: #8ce8b4;
  --analysis-loss: #ff908a;
  color: var(--calc-text,#e4e8ed);
  container-type: inline-size;
  min-width: 0;
}
:global(.calculator-page.theme-light .opt-section) {
  --analysis-gain: #17704b;
  --analysis-loss: #bc4031;
}
.opt-header,
.analysis-owner,
.solver-head,
.library-bar,
.solve-actions,
.result-head,
.solver-settings .alloc-fields {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.7rem;
}
.opt-header,
.solver-head,
.solve-actions,
.result-head {
  justify-content: space-between;
}
.analysis-owner {
  font-size: 0.84rem;
}
.analysis-owner span,
.result-head span,
.loadout-result h3 span {
  font-weight: 400;
  font-size: 0.8rem;
  opacity: 0.78;
  border-left: 1px solid var(--analysis-line);
  padding-left: 0.7rem;
}
.analysis-tabs,
.solver-switch,
.choice-grid {
  display: grid;
  gap: 0.32rem;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.analysis-tabs,
.solver-switch {
  background: var(--analysis-surface);
  border: 1px solid var(--analysis-line);
  border-radius: 12px;
  padding: 0.28rem;
}
.analysis-tabs {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.analysis-tabs button,
.solver-switch button,
.choice-grid button,
.solve-primary {
  background: transparent;
  color: inherit;
  border: 1px solid transparent;
  border-radius: 8px;
  padding: 0.68rem 0.7rem;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  line-height: 1.35;
  transition: background-color 0.14s;
}
.analysis-tabs button:hover,
.solver-switch button:hover,
.choice-grid button:hover {
  background: #8881;
}
.analysis-tabs button[aria-pressed='true'],
.solver-switch button[aria-pressed='true'],
.choice-grid button[aria-pressed='true'],
.solve-primary {
  color: var(--calc-run-text);
  background: var(--calc-run-bg);
  border-color: var(--calc-run-border);
}
.analysis-tabs button:disabled,
.solver-switch button:disabled,
.solve-primary:disabled,
.choice-grid button:disabled {
  cursor: default;
  opacity: 0.65;
}
.opt-section .tab-intro {
  margin: 0;
  line-height: 1.6;
}
.solver-switch button {
  font-size: 0.88rem;
  padding: 0.48rem 1.25rem;
}
.solver-settings,
.attribute-limits,
.theory-loadout {
  border: 1px solid var(--analysis-line);
  padding: 1rem;
  border-radius: 12px;
  margin: 0;
}
.attribute-limits,
.theory-loadout {
  font-size: 0.88rem;
  line-height: 1.55;
  background: var(--analysis-surface);
}
.attribute-limits summary,
.theory-loadout summary {
  font-weight: 600;
  cursor: pointer;
}
.attribute-limits p,
.theory-loadout p {
  margin: 0.7rem 0;
}
.solver-settings {
  display: grid;
  gap: 0.8rem;
  grid-template-columns: minmax(0, 1fr);
}
.mode-help {
  font-size: 0.85rem;
}
.mode-help summary {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  width: fit-content;
  cursor: pointer;
}
.mode-help summary::-webkit-details-marker { display: none; }
.mode-help summary span {
  display: grid;
  place-items: center;
  width: 1.4rem;
  height: 1.4rem;
  border: 1px solid currentColor;
  border-radius: 50%;
  font-weight: 600;
}
.mode-help summary:hover, .mode-help[open] summary { color: var(--calc-run-text); }
.mode-help table {
  margin-top: 0.65rem;
  table-layout: fixed;
}
.mode-help :is(th, td) {
  white-space: normal;
  padding: 0.5rem clamp(0.15rem, 1vw, 0.7rem);
  border-bottom: 1px solid var(--analysis-line);
  text-align: center;
  color: inherit;
  background: transparent;
}
.mode-help th:first-child { text-align: left; width: 28%; }
.mode-help thead th { background: var(--analysis-surface); }
.mode-help[data-mode="append"] tr > :nth-child(2),
.mode-help[data-mode="reallocate"] tr > :nth-child(3),
.mode-help[data-mode="rebuild"] tr > :nth-child(4) {
  /* 保持选中列在浅色主题的全局表头样式下可见。 */
  background: var(--calc-run-bg) !important;
  color: var(--calc-run-text) !important;
}
.mode-help p { margin: 0.65rem 0 0; line-height: 1.6; }
.choice-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.7rem;
}
.choice-grid button {
  text-align: left;
  display: grid;
  gap: 0.3rem;
  padding: 1rem;
  border-color: var(--analysis-line);
  background: var(--analysis-surface);
}
.choice-grid button span {
  font-weight: 400;
  opacity: 0.85;
  font-size: 0.82rem;
  line-height: 1.55;
}
.library-bar, .conflict-cost {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .65rem;
  margin: .7rem 0;
}
.library-bar select { width: min(18rem, 100%); }
.conflict-cost input { width: 5rem; }
.solver-settings .alloc-fields {
  border-top: 1px solid var(--analysis-line);
  padding-top: 0.85rem;
  align-items: flex-end;
}
.alloc-fields .field,
.sets-row .field {
  flex: 1 1 10rem;
  min-width: 0;
}
.solver-settings .field input,
.solver-settings .field select {
  width: 100%;
  box-sizing: border-box;
  min-height: 2.45rem;
}
.sets-row {
  margin: 0;
}
.sets-row .field span {
  background: none;
  padding: 0;
}
.solve-actions {
  padding: 0.25rem 0 0.8rem;
  border-bottom: 1px solid var(--analysis-line);
}
.solve-actions > div {
  flex: 1 1 18rem;
}
.solve-primary {
  min-width: 10rem;
}
.solve-primary:hover:not(:disabled) {
  background: var(--calc-run-bg-hover);
}
.result-head h3,
.loadout-result h3 {
  margin: 0;
  font-size: 1rem;
}
.result-head span,
.loadout-result h3 span {
  margin-left: 0.5rem;
}
.loadout-result p {
  font-size: 0.85rem;
  margin: 0.4rem 0;
}
.loadout-rows {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: 0.5rem;
  margin: 0.65rem 0;
}
.loadout-rows > div {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.87rem;
  padding: 0.8rem;
  border-radius: 10px;
  background: var(--analysis-surface);
}
.loadout-rows small {
  grid-column: 1/-1;
  opacity: 0.75;
}
@container (max-width: 580px) {
  .analysis-tabs {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .choice-grid {
    grid-template-columns: 1fr;
  }
  .analysis-tabs button,
  .solver-switch button {
    padding: 0.55rem 0.35rem;
    font-size: 0.86rem;
  }
  .solver-switch,
  .solve-primary,
  .alloc-fields .ghost-btn {
    width: 100%;
  }
  .solver-settings,
  .attribute-limits,
  .theory-loadout {
    padding: 0.7rem;
  }
}
.alloc-input-row input {
  width: 7rem;
  padding: 0.3rem 0.4rem;
  border: 1px solid #2a2f37;
  border-radius: 6px;
  background: #171a1f;
  color: #e8eaed;
  font-size: 0.85rem;
}

.alloc-subtabs {
  margin-top: 0.9rem;
}

.empty-hint {
  padding: 0.75rem 0;
}

.block-title,
.sub-title {
  margin: 0.35rem 0 0;
  font-size: 0.92rem;
  color: #e8eaed;
}

/* 收益曲线文字入口 + 「下一条累计提升」同行（2026-10-01 用户布局调整） */
.curve-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.4rem 1.25rem;
}

/* 曲线入口做成可点的文字（不再是 tab 按钮 / 框），跟随标题字号 */
.sub-title--link {
  appearance: none;
  background: none;
  border: none;
  padding: 0;
  margin: 0.35rem 0 0;
  font: inherit;
  font-size: 0.92rem;
  color: #c9a55c;
  cursor: pointer;
}

.sub-title--link:hover {
  text-decoration: underline;
}

.grid {
  display: grid;
  gap: 0.65rem;
}

.grid.two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.grid.three {
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
}

.grid.three {
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
}

.field-span-all {
  grid-column: 1 / -1;
}

.alloc-layout {
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.75rem;
  align-items: start;
}

.alloc-left {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  min-width: 0;
}

.panel-layout {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  align-items: stretch;
}

.panel-block {
  border: 1px solid #2d323a;
  border-radius: 12px;
  padding: 0.75rem;
  background: #10141a;
  min-width: 0;
}

.panel-block--final {
  border-color: #3a4a31;
  background: linear-gradient(180deg, #121712 0%, #0f1410 100%);
}

.panel-block-header h3 {
  margin: 0;
  font-size: 0.92rem;
  color: #e8ebf0;
}

.panel-block-header p {
  margin: 0.25rem 0 0.65rem;
  font-size: 0.76rem;
  color: #8f96a3;
}

.anomaly-support-panels {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.anomaly-slot-details {
  border: 1px solid #2d323a;
  border-radius: 8px;
  padding: 0.35rem 0.5rem 0.55rem;
  background: rgba(0, 0, 0, 0.18);
}

.anomaly-slot-details summary {
  cursor: pointer;
  font-size: 0.82rem;
  font-weight: 600;
  color: #d5dae4;
  padding: 0.25rem 0;
}

.anomaly-slot-details .grid {
  margin-top: 0.45rem;
}

.panel-block .field > input:read-only {
  opacity: 0.92;
  background: #0c1016;
}

.extra-mods-block {
  padding: 0.6rem 0.65rem;
}

.extra-mods-block .panel-block-header p {
  margin: 0.2rem 0 0.45rem;
  font-size: 0.72rem;
  line-height: 1.35;
}

.extra-mods-block :deep(.buff-stat-grid-wrap) {
  gap: 0;
}

.extra-mods-block :deep(.buff-stat-hint:empty) {
  display: none;
}

.extra-mods-block :deep(.buff-stat-grid) {
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.32rem 0.4rem;
}

.extra-mods-block :deep(.field) {
  gap: 0.12rem;
}

.extra-mods-block :deep(.field-label) {
  font-size: 0.68rem;
  line-height: 1.2;
  opacity: 0.85;
}

.extra-mods-block :deep(.field-input) {
  padding: 0.28rem 0.4rem;
  font-size: 0.8rem;
  border-radius: 6px;
}

.buff-breakdown {
  border: 1px solid #2d323a;
  border-radius: 10px;
  padding: 0.55rem 0.75rem;
  background: #0f1217;
  color: #b7c0cd;
  font-size: 0.8rem;
}

.buff-breakdown summary {
  cursor: pointer;
  color: #d5dae4;
}

.mods-summary {
  margin: 0.55rem 0 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.35rem 0.75rem;
}

.mods-summary li {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: 0.8rem;
}

@media (max-width: 980px) {
  .alloc-layout,
  .panel-layout {
    grid-template-columns: 1fr;
  }

  .extra-mods-block :deep(.buff-stat-grid) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.span-2 {
  grid-column: span 2;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
  font-size: 0.8rem;
  color: #9aa3b0;
}

.field > input,
.field > select {
  border: 1px solid #333841;
  border-radius: 8px;
  background: #0f1217;
  color: #e8eaed;
  padding: 0.45rem 0.55rem;
  font: inherit;
}

.kind-mode-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem 0.55rem;
}

.kind-mode-hint {
  flex: 1 1 12rem;
  margin: 0 !important;
}

.capped-note {
  color: #e6c07b !important;
  font-weight: 600;
  white-space: normal;
  max-width: 14rem;
  line-height: 1.35;
}

.row-capped td {
  color: #9aa3b5;
}

.next-bars-item--capped .next-label {
  color: #9aa3b5;
}

.kind-mode-label {
  font-size: 0.82rem;
  color: #9aa3b0;
  margin-right: 0.15rem;
}

.calc-commit-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem 0.85rem;
  margin-top: 0.35rem;
  padding-top: 0.65rem;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.calc-run-btn {
  border: 1px solid var(--calc-run-border);
  border-radius: 999px;
  background: var(--calc-run-bg);
  color: var(--calc-run-text);
  font: inherit;
  font-size: 0.8rem;
  font-weight: 700;
  padding: 0.35rem 0.85rem;
  cursor: pointer;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    opacity 0.15s ease;
}

.calc-run-btn:hover:not(:disabled) {
  background: var(--calc-run-bg-hover);
  border-color: var(--calc-run-border-hover);
}

.calc-run-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.calc-run-btn.is-computing {
  cursor: wait;
}

.calc-commit-hint {
  margin: 0;
  flex: 1 1 14rem;
  font-size: 0.78rem;
}

.calc-commit-hint--synced {
  opacity: 0.85;
}

.main-stat-diff-toolbar {
  margin: 0.75rem 0 0;
}
.detail-tabs,
.metric-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  align-items: center;
}

/* 动作按钮（重新计算收益 / 计算敏感度 …）：保持既有观感，不并入 chip */
.ghost-btn {
  border: 1px solid #333841;
  border-radius: 999px;
  background: #1a1e25;
  color: #d5dae3;
  font: inherit;
  font-size: 0.8rem;
  font-weight: 700;
  padding: 0.35rem 0.85rem;
  cursor: pointer;
}

.err {
  margin: 0;
  color: #f07178;
  font-size: 0.82rem;
}

.anomaly-charts {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.anomaly-chart-item {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.empty,
.empty-cell {
  color: #8b93a1;
  font-size: 0.85rem;
  text-align: center;
}

.detail {
  margin-top: 0.35rem;
  padding-top: 0.85rem;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.detail-header {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem;
  align-items: center;
  justify-content: space-between;
}

.detail-header h3 {
  margin: 0;
  font-size: 0.95rem;
  color: #f0f2f6;
}

.hint-inline {
  margin-left: 0.35rem;
  font-size: 0.78rem;
  font-weight: 400;
  color: #8b929e;
}

.result-summary {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 0.45rem 0.85rem;
  font-size: 0.82rem;
  color: #c5cad3;
}

.result-summary strong {
  color: #bfff09;
}

.table-wrap {
  overflow: auto;
  border: 1px solid #2a2d33;
  border-radius: 10px;
}

/* 副词条差异表的相对权重柱（2026-10-05 用户要求）：与收益表 weight-bar 同款 ——
   行内底色柱表示 0~1 的权重比例，数字叠在柱上 */
.diff-weight-cell {
  position: relative;
  min-width: 96px;
}

.diff-weight-bar {
  position: absolute;
  left: 0;
  top: 50%;
  height: 60%;
  transform: translateY(-50%);
  background: rgba(201, 165, 92, 0.28);
  border-radius: 2px;
  pointer-events: none;
}

.diff-weight-text {
  position: relative;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8rem;
}

th,
td {
  padding: 0.55rem 0.65rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  text-align: left;
  white-space: nowrap;
}

th {
  color: #9aa3b0;
  background: rgba(0, 0, 0, 0.25);
}

.pos {
  color: #7dd3a0;
}

.neg {
  color: #f07178;
}

.main-stat-section-heading {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin-top: 1rem;
}

.main-stat-section-heading .hint {
  margin: 0;
}

.combined-main-stat-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1.15fr) minmax(9rem, 0.85fr);
  gap: 0.75rem 0.85rem;
  align-items: center;
  margin-top: 0.55rem;
  padding: 0.85rem 0.9rem;
  border: 1px solid #3a4a2a;
  border-radius: 12px;
  background:
    linear-gradient(135deg, rgba(136, 171, 78, 0.08), transparent 42%),
    #10141a;
}

.combined-main-stat-card__header {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid #2d323a;
}

.combined-main-stat-card__header h5 {
  margin: 0;
  font-size: 0.9rem;
  color: #f0f2f6;
}

.reset-combination-btn {
  border: 1px solid #3d4633;
  border-radius: 8px;
  background: rgba(136, 171, 78, 0.12);
  color: #d6e8b5;
  padding: 0.35rem 0.65rem;
  font-size: 0.78rem;
  cursor: pointer;
}

.main-stat-stack,
.combined-result {
  border: 1px solid #2d323a;
  border-radius: 10px;
  padding: 0.65rem 0.7rem;
  background: rgba(0, 0, 0, 0.18);
}

.main-stat-stack--current {
  border-color: #3d4a32;
  border-left-width: 3px;
  border-left-color: #88ab4e;
  padding: 0.7rem 0.75rem 0.75rem;
  background:
    linear-gradient(105deg, rgba(136, 171, 78, 0.14) 0%, rgba(136, 171, 78, 0.03) 42%, rgba(0, 0, 0, 0.12) 100%);
}

.main-stat-stack-title {
  margin: 0 0 0.45rem;
  font-size: 0.74rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: #b8d88a;
  text-transform: none;
}

.main-stat-stack-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.38rem;
}

.main-stat-stack-list li {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}

.main-stat-slot-badge {
  flex-shrink: 0;
  width: 1.4rem;
  height: 1.4rem;
  border-radius: 6px;
  border: 1px solid rgba(136, 171, 78, 0.35);
  background: rgba(136, 171, 78, 0.16);
  color: #c8e0a0;
  font-size: 0.72rem;
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.main-stat-slot-value {
  font-size: 0.82rem;
  line-height: 1.35;
  color: #eef2e8;
  font-weight: 500;
}

.main-stat-subheading {
  margin: 0 0 0.25rem;
  font-size: 0.76rem;
  color: #9aa3b0;
}

.main-stat-stack p {
  margin: 0.18rem 0;
  font-size: 0.82rem;
  color: #e8edf5;
}

.combined-main-stat-arrow {
  font-style: normal;
  color: #88ab4e;
  font-size: 1.25rem;
  text-align: center;
}

.main-stat-selects {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.main-stat-selects label {
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
}

.main-stat-two-piece-field {
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
}

/* 扫掠柱图独立 4/5/6 主属性选择（默认跟随导入面板，可单独调整） */
.sweep-main-stats {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.sweep-main-stats-head {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem 0.65rem;
  align-items: center;
  justify-content: space-between;
}

.sweep-main-stats .main-stat-selects {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  gap: 0.5rem;
}

.main-stat-two-piece-field :deep(.picker-summary) {
  font-size: 0.8rem;
}

.main-stat-two-piece-field :deep(.picker-open-hint) {
  font-size: 0.68rem;
}

.combined-main-stat-label {
  font-size: 0.76rem;
  color: #9aa3b0;
}

.main-stat-selects select {
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #0f1217;
  color: #e8edf5;
  padding: 0.38rem 0.5rem;
  font-size: 0.8rem;
}

/* 禁用态（导入面板口径下 456 固定按导入的来，不可改） */
.main-stat-selects select:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.ghost-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.combined-result {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.combined-result > span {
  font-size: 0.76rem;
  color: #9aa3b0;
}

.combined-result strong {
  font-size: 0.95rem;
}

.combined-result-detail {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.45;
}

.combined-result-scope {
  margin: 0.1rem 0 0.25rem;
  font-size: 0.72rem;
  line-height: 1.4;
}

.ranking-slot-filter {
  margin-top: 0.75rem;
  padding: 0.7rem 0.75rem;
  border: 1px solid #2d323a;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.12);
}

.ranking-slot-filter-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.35rem 0.75rem;
  margin-bottom: 0.55rem;
}

.ranking-slot-filter-header h5 {
  margin: 0;
  font-size: 0.84rem;
  color: #e8edf5;
}

.ranking-slot-filter-group {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.ranking-slot-filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}

.ranking-slot-filter-row--select {
  padding-bottom: 0.35rem;
  margin-bottom: 0.15rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.ranking-two-piece-picker {
  flex: 1 1 12rem;
  min-width: 10rem;
  max-width: 100%;
}

.ranking-two-piece-picker :deep(.picker-summary) {
  font-size: 0.78rem;
}

.ranking-two-piece-picker :deep(.picker-open-hint) {
  font-size: 0.66rem;
}

.ranking-slot-filter-label {
  flex-shrink: 0;
  width: 2rem;
  font-size: 0.76rem;
  font-weight: 600;
  color: #b8d88a;
}

.combined-main-stat-table {
  margin-top: 0.75rem;
}

.chip--compact {
  padding: 0.28rem 0.55rem;
  font-size: 0.76rem;
}

.lazy-action-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem 0.75rem;
  margin-bottom: 0.45rem;
}

.lazy-action-row .sub-title {
  margin: 0;
}

.combined-rankings-action {
  margin-top: 0.65rem;
}

.sweep-status {
  margin: 0 0 0.35rem;
}

.main-stat-diff {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}

.main-stat-card {
  border: 1px solid #2d323a;
  border-radius: 12px;
  padding: 0.7rem 0.75rem;
  background: #10141a;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  min-width: 0;
}

.main-stat-title {
  margin: 0;
  font-size: 0.88rem;
  font-weight: 700;
  color: #f0f2f6;
}

.main-stat-current {
  margin: 0;
  font-size: 0.8rem;
  color: #9aa3b0;
}

.main-stat-current strong {
  color: #bfff09;
}

@media (max-width: 980px) {
  .combined-main-stat-card {
    grid-template-columns: 1fr;
  }

  .combined-main-stat-arrow {
    transform: rotate(90deg);
  }

  .main-stat-diff {
    grid-template-columns: 1fr;
  }
}

.next-bars {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.next-bars li {
  display: grid;
  grid-template-columns: 6.5rem 1fr auto;
  gap: 0.55rem;
  align-items: center;
  font-size: 0.8rem;
}

.next-label {
  color: #c5cad3;
}

.next-track {
  height: 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}

.next-fill {
  height: 100%;
  border-radius: 999px;
}

.benefit-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  padding: 0.55rem 1.1rem;
  border-bottom: 1px solid var(--arc-rule, #d5dae3);
}

.benefit-step-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.4rem;
}

.benefit-controls .benefit-step-row {
  margin-bottom: 0;
}

.benefit-curve-view {
  margin-top: 0.35rem;
  padding: 0.7rem 0.85rem 0.9rem;
}

.benefit-mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid #4b5563;
  border-radius: 999px;
  background: #1a1e24;
  flex: none;
}

.benefit-mode-switch button {
  border: 0;
  border-radius: 999px;
  padding: 0.34rem 0.85rem;
  background: transparent;
  color: #c6ced9;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 750;
  white-space: nowrap;
  cursor: pointer;
}

.benefit-mode-switch button[aria-pressed="true"] {
  background: #e5ad00;
  color: #17181a;
}

.benefit-mode-switch button:hover:not([aria-pressed="true"]) {
  color: #fff;
}

.benefit-step-divider {
  width: 1px;
  height: 1.15rem;
  background: var(--arc-rule, #4b5563);
  opacity: 0.65;
  flex: none;
}

:global([data-theme='light']) .benefit-controls {
  border-bottom-color: #d5dae3;
}

:global([data-theme='light']) .benefit-mode-switch {
  background: #eef0f3;
  border-color: #c5ccd6;
}

:global([data-theme='light']) .benefit-mode-switch button {
  color: #49515c;
}

:global([data-theme='light']) .benefit-mode-switch button[aria-pressed="true"] {
  color: #17181a;
}

.ctl-spacer {
  flex: 1;
}

.alloc-block {
  margin-top: 1rem;
  padding-top: 0.85rem;
  border-top: 1px dashed #2a2f37;
}

.alloc-header {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  margin-bottom: 0.5rem;
}

.alloc-header h4 {
  margin: 0;
  font-size: 0.95rem;
  color: #e8eaed;
}

.alloc-controls {
  display: flex;
  align-items: flex-end;
  gap: 0.65rem;
  flex-wrap: wrap;
  margin-bottom: 0.5rem;
}

.alloc-controls .field {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.75rem;
  color: #9aa3b0;
}

.alloc-controls input {
  width: 7rem;
  padding: 0.28rem 0.4rem;
  border: 1px solid #2a2f37;
  border-radius: 6px;
  background: #171a1f;
  color: #e8eaed;
  font-size: 0.82rem;
}
</style>
