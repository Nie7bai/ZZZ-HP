<script setup lang="ts">
import { reserveFlowId } from '@/utils/flowIds'
import { reviewGainTargets } from '@shared/skillFlowArchive.js'
import { inspectLocalScheme, teamSlotStructureIssue } from '@shared/schemeValidation.js'
import { normalizeExtraGains, serializeExtraGains } from '@/utils/extraBuffCalc'
import type { InventoryBridge } from '@/utils/inventoryOptimizer'
import { applyDiscTeam, compareEquippedDiscs, type DiscTrial } from '@/utils/discTrial'
import { buildTheoryEquipment, type PrepareTheory, type TheorySelection } from '@/utils/theoryEquipment'
import { theoryModeNames } from '@/utils/theoryLoadout'
import { additionalPairs, restoreFifthElement } from '@/utils/driveDiscBuild'
import { discCatalogKey } from '@/components/calculator/discDisplay'
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  provide,
  reactive,
  ref,
  toRefs,
  watch, shallowRef } from 'vue'
import { storeToRefs } from 'pinia'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import ArcadeConditions from './ArcadeConditions.vue'
import ArcadeReference from './ArcadeReference.vue'
import { crisisChoices, crisisTargets, defenseTargets, type BattleContext, type BattleSelection } from '@/utils/battleTargets'
import { calculatorSections, type CalculatorSection, type CalculatorWorkspace } from '@/components/calculator/calculatorWorkspace'
import InfoTip from '@/components/common/InfoTip.vue'
import BangbooPickerSection from '@/components/calculator/BangbooPickerSection.vue'
import BuffEffectPickerModal from '@/components/calculator/BuffEffectPickerModal.vue'
import EnvironmentBuffFilterBar from '@/components/calculator/EnvironmentBuffFilterBar.vue'
import DamageCalcHistorySection from '@/components/calculator/DamageCalcHistorySection.vue'
import SkillFlowSection from '@/components/calculator/SkillFlowSection.vue'
import SkillFlowVariantControls from '@/components/calculator/SkillFlowVariantControls.vue'
import {
  activeFlowVariant, duplicateFlowSlots, flowVariantRecoveryFile, isEditableFlow,
  normalizeFlowVariantArchive, normalizeSingleFlow, slotsWithSharedPreparation,
  uniqueFlowName, type IsolatedSkillFlowVariant, type SharedPreparation,
} from '@/utils/skillFlowVariants'
import type { FlowBlankRow, SkillFlowVariantArchive } from '@/types/damageCalcHistory'
import {
  buildSkillFlowPageSignature,
  resolveSkillFlowPanelSource,
  type SkillFlowDisplayOption,
  type SkillFlowPanelOptions,
  type SkillFlowPanelSourceMode,
} from '@/utils/skillFlowPanelSource'
import OptimalAffixAllocSection from '@/components/calculator/OptimalAffixAllocSection.vue'
import PanelCalcSection from '@/components/calculator/PanelCalcSection.vue'
import ExtraBuffGainModal from '@/components/calculator/ExtraBuffGainModal.vue'
import type { ExtraBuffGain } from '@/types/extraBuff'
import EnemyEnvironmentSection from '@/components/calculator/EnemyEnvironmentSection.vue'
import { formatCalcDecimal } from '@/utils/calcNumberFormat'
import BuffModSourcesDisplay from '@/components/calculator/BuffModSourcesDisplay.vue'
import ArcadeTeam from '@/components/calculator/ArcadeTeam.vue'
import TeamBuilderSection from '@/components/calculator/TeamBuilderSection.vue'
import TeamSlotSwitcher from '@/components/calculator/TeamSlotSwitcher.vue'
import UnifiedPresetPicker, {
  type PresetTab,
  type ResolvePanelPreview,
  type UnifiedPresetConfirmPayload,
} from '@/components/calculator/UnifiedPresetPicker.vue'
import type { DamageCalcSectionId } from '@/constants/damageCalcNav'
import type {
  AgentPanelSourceKind,
  AgentPanelSources,
  DamageCalcHistoryEntry,
  DamageCalcSchemePanelSnapshot,
  DamageCalcWorkingDraft,
  FlowBuffOverride,
  FlowSlot, SchemeSlot,
} from '@/types/damageCalcHistory'
import type { PanelCalcMode, PanelStats } from '@/types/calculatorPanel'
import {
  createDefaultExternalPanel,
  normalizeAffixDriveDiscMainStats,
  fillPanelStatsDefaults,
  resetSchemeExcludedPanelFields,
} from '@/types/calculatorPanel'
import type {
  AnomalyDamageSubKind,
  BangbooBuffDoc,
  BuffEffect,
  DamageCalcKind,
  StaggerPhase,
} from '@/types/calculator'
import {
  createDefaultSkillTalentLevels,
  isDefaultSkillTalentLevels,
  fillSkillTalentLevels,
  type SkillTalentLevels,
} from '@/utils/skillTalentLevels'
import type { DefenseSeason } from '@/types/defense'
import type { PhaseData } from '@/types/history'
import { fetchCrisisAssaultPhases } from '@/api/crisisAssault'
import { fetchDefenseSeasons } from '@/api/defense'
import {
  deductionPeriodDisplay,
  fetchDeductionPhases,
  type DeductionPeriod,
} from '@/api/deduction'
import { lookupBossInfo } from '@/api/bossInfo'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import {
  previewSchemeImport, importDamageCalcHistoryIntoStorage,
  type DamageCalcHistoryIndexedDbImportResult,
  useSharedSchemeIntoStorage,
  schemePath,
} from '@/utils/damageCalcHistory'
import {
  catalogExpectedFromSnapshot,
  catalogNameConflictType,
  createCatalogSchemeV4,
  overwriteCatalogSchemeV4,
  readCatalogScheme,
  readCatalogSnapshot,
  selectCatalogSchemeV4,
  type CatalogSnapshot,
} from '@/utils/damageCalcCatalog'
import { calculatorLease, showWorkspaceNotice } from '@/utils/calculatorWorkspaceLock'
import { draftFromScheme, resolveWorkspaceEnvironment, type DamageCalcHistoryImportResult } from '@/types/damageCalcHistory'
import type { SharedSchemeDoc } from '@/api/sharedSchemes'
import type {
  SchemeSaveOutcome,
} from '@/types/schemeLibraryBridge'
import {
  CalculatorV4WriteRejectedError,
  getDefaultCalculatorStorage,
  StorageVersionConflictError,
  type DraftWriteMode,
  type CatalogDraftUnlink,
  type ExpectedStorageVersions,
  type RestoreSnapshot,
} from '@/utils/calculatorStorage'
import { businessContent, resolveDraftWriteMode } from '@/utils/draftWriteMode'
import type { SkillFlowDamageRecordSlotMeta } from '@/utils/skillFlowDamageRecords'
import {
  buildFlowBuffEffectText,
  effectRecipientNote,
  buildFlowBuffEffectTexts,
  type FlowBuffEffectTextOptions,
  resolveRowBeneficiarySlots,
} from '@/utils/flowBuffTable'
import { pruneRecipients } from '@/utils/singleBuffRecipient'
import { isBuffEnabledForSlot } from '@/utils/buffSlotBinding'
import { isEnvironmentBuffSourceKey } from '@/utils/buffEffect'
import { buildDefaultBuffSelection, collectAllBuffEffects, compactEnvironmentSelections, excludeExtraGainEntries, createEmptyMultiSlotBuffSelection, getBuffEffectEnabled, mergeDefaultBuffSelectionIntoMulti, resolveLoadoutSelection, resolveEnvironmentBlockItemEnabled, setBuffEffectEnabled, slotHasPanelConvertEffect, syncEnvironmentEffectEnabled, syncTeamProfessionAutoEnabled, toTeammateView, type MultiSlotBuffSelection, type ConvertResolveInputs, type ResolvedEffectParameters, type BuffSelectionState } from '@/utils/panelBuffCalc'
import { computeExternalPanelFromTeamSlot, restoreAffixPanelPrecision } from '@/utils/affixPanelCalc'
import { withBaseSharpenForDisplay } from '@/utils/teamPanelPreview'
import { MULTI_SLOT_BUFF_SELECTION_KEY } from '@/utils/presetBuffScope'
import {
  applySchemeEnvironmentBuffChecks,
  captureSchemeEnvironmentBuffChecks,
  type SchemeEnvironmentBuffApplyResult,
} from '@/utils/schemeEnvironmentBuff'
import {
  schemeSlotPanels,
  panelSourceKindsWithData,
  resolveActivePanel,
  resolveActivePanelSourceKind,
  setActivePanelSource,
  writeAffixInputsIntoSource,
  writePanelSource,
} from '@/utils/agentPanelSources'
import { backfillImportedConvertBaked } from '@/utils/panelImportConvertBaked'
import {
  listCrisisEnvironmentBuffs,
  listDefenseEnvironmentBuffs,
  listDeductionEnvironmentBuffs,
  listDeductionEnvNodeFilterOptions,
  listDefenseEnvFrontierFilterOptions,
  parseBossFieldBossName,
  type EnvironmentBuffEntry,
} from '@/utils/environmentBuffCalc'
import type { EnvironmentBuffFilterMode } from '@/components/calculator/EnvironmentBuffFilterBar.vue'
import { planNavScroll } from '@/utils/navScrollPlan'
import { mapBossInfoToDamageEnemyInput } from '@/utils/enemyInputFromBoss'
import {
  createDefaultDamageEnemyInput,
  normalizeDamageEnemyInput,
  type DamageEnemyInput,
} from '@/utils/enemyResistance'
import { BUFF_STAT_FIELDS, buffStatFieldLabel, createEmptyBuffStatModifiers, createEmptyRefinementMods } from '@/utils/calculatorUi'
import {
  ensureSchemeSlots,
  resolveFlow, checkResolvedFlow, flowReferenceProblem,
  resolveSkillPreviews,
  buildGenericPanelSkillContext,
} from '@/utils/resolvedHit'
import { resolveHitActorSlots } from '@/utils/hitActorSlots'
import { createBuffCalculationRuntime, evaluateFlowHitMaps, type BuffCalculationRuntimeInput, type SkillFlowCalculationDetail } from '@/utils/skillFlowCalculation'
import FixedDamageComparison from '@/components/calculator/FixedDamageComparison.vue'
import { captureComparisonSkills, type FixedDamageComparisonInputs } from '@/utils/fixedDamageComparison'
import { snapshotCalculationInput } from '@/utils/reactiveUnwrap'
import { buffMasterDataVersion } from '@/utils/panelBuffCalc'

export interface TeamSlot {
  /** 只供运行时识别手填面板，存档从激活来源恢复。 */
  usesImportedPanel?: boolean
  agentId: string
  rank: number
  wengineId: string
  wengineRefine: number
  discBuild?: import('@/utils/driveDiscBuild').DiscBuild
  twoPieceDriveDiscId: string
  fourPieceDriveDiscId: string
}

const calculatorBuffStore = useCalculatorBuffStore()
const {
  agents,
  wengines,
  bangboos,
  driveDiscs,
} = storeToRefs(calculatorBuffStore)
provide(discCatalogKey, driveDiscs)

const teamSlots = reactive<TeamSlot[]>(cloneTeamSlots([]))

const activeSlot = ref(0)
const selectedBangbooId = ref('none')
const bangbooRefine = ref(1)
/** 计算方式：恒为「最优词条分配」（2026-09-13 起常驻，无进入/退出；统一结果区常驻页面底部） */
const panelCalcMode = ref<PanelCalcMode>('optimal')
const enemyInput = ref<DamageEnemyInput>(createDefaultDamageEnemyInput())
/** 列表投影与目录快照：方案库子组件只读这一份 IDB 结果，不再用旧键读出的条目冒充 */
const catalogSnapshot = ref<CatalogSnapshot | null>(null)
const schemeList = computed(() => catalogSnapshot.value?.schemeList ?? [])
const activeHistoryId = ref('')
const hasUnsavedChanges = ref(false)
const replacingWorkspace = ref(false)
const recoveryNotice = ref('')
let emptyContent = ''
let formalContent = ''
let sourceRemoved = false

function markFormalContent(draft: DamageCalcWorkingDraft | null) {
  formalContent = draft ? businessContent(draft) : emptyContent
  sourceRemoved = false
  recoveryNotice.value = ''
  hasUnsavedChanges.value = false
}

function updateEditStatus(draft: DamageCalcWorkingDraft | null) {
  if (!draft) hasUnsavedChanges.value = true
  else if (draft.panelState) hasUnsavedChanges.value = businessContent(draft) !== formalContent
}

function unlinkWorkspace() {
  activeHistoryId.value = ''
  setEditorBasis('', null)
  formalContent = emptyContent
  sourceRemoved = true
  hasUnsavedChanges.value = true
}
let editorBasis: { id: string; revision: number } | null = null
function setEditorBasis(id: string, revision: unknown) {
  editorBasis = id && typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0
    ? { id, revision } : null
}
const historyMessage = ref('')
const currentSchemeName = computed(
  () => schemeList.value.find((entry) => entry.id === activeHistoryId.value)?.name ?? '',
)
/** 导入 / 共用方案的页面级结果：报告交子组件按既有文案展示 */
interface SchemePackOutcome {
  ok: boolean
  message?: string
  report?: DamageCalcHistoryImportResult
  reusedExisting?: boolean
  sharedPresetName?: string
  kind?: 'import' | 'shared'
}

interface CommittedSchemePack {
  outcome: SchemePackOutcome & { report: DamageCalcHistoryIndexedDbImportResult }
  restoreTarget: boolean
}

type SchemePackImportMode = 'replace' | 'merge'

interface SchemePackAction {
  kind: 'import' | 'shared'
  json?: string
  mode?: SchemePackImportMode
  preset?: SharedSchemeDoc
}

const packReadError = ref('')
const committedSchemePack = shallowRef<CommittedSchemePack | null>(null)
const committedSchemePackBusy = ref(false)

const staggerPhase = ref<StaggerPhase>('stagger')
/**
 * 每个角色的**两份局外面板**（面板导入 / 词条导入）+ 当前激活那份。
 *
 * 唯一的面板存放处：词条数、4/5/6 主属性也跟在各自的来源记录里。
 * 计算链路不直接读它 —— 读 `activeSlotPanels`（已解析的激活那份）。
 */
const slotPanels = reactive<Record<string, AgentPanelSources>>({})
/** 已解析的激活面板（每人一份）：下游只拿这一份，不接收也不查询来源 */
const activeSlotPanels = computed<Record<string, PanelStats>>(() => {
  const map: Record<string, PanelStats> = {}
  for (const [agentId, sources] of Object.entries(slotPanels)) {
    const panel = resolveActivePanel(sources)
    if (panel) map[agentId] = panel
  }
  return map
})
const skillTalentLevelsByAgent = reactive<Record<string, SkillTalentLevels>>({})
const extraGains = ref<ExtraBuffGain[]>([])
function emptyFlowSlots() {
  return Array.from({ length: 3 }, () => ({ flow: [] }))
}
const flowArchive = ref<SkillFlowVariantArchive>(normalizeSingleFlow(emptyFlowSlots()))
const flowPreparation = ref<SharedPreparation>([[], [], []])
const currentFlow = computed(() => activeFlowVariant(flowArchive.value))
function setFlowBlankRows(rows: FlowBlankRow[]) {
  const variant = currentFlow.value
  if (!variant) return
  if (rows.length) variant.blankRows = rows
  else delete variant.blankRows
}
const allFlowSlots = computed(() => flowArchive.value.variants.filter(isEditableFlow)
  .flatMap(row => slotsWithSharedPreparation(row.slots, flowPreparation.value)))
const schemeSlots = computed({
  get: () => slotsWithSharedPreparation(currentFlow.value?.slots ?? [], flowPreparation.value),
  set: (slots: SchemeSlot[]) => {
    const variant = currentFlow.value
    if (!variant) return
    const next = ensureSchemeSlots(slots)
    flowPreparation.value = next.map(slot => slot.prepared)
    variant.slots = next.map(({ flow }) => ({ flow }))
  },
})
const flowGeneration = ref(0)
const calculationGeneration = ref(0)
watch(() => calculatorBuffStore.skillDirectory, () => {
  if (restoringWorkingState) return
  calculationGeneration.value++
  hitDamages.value = emptyFlowResults.map
  hitCalcResults.value = emptyFlowResults.results
}, { flush: 'sync' })
// 两张表按批次替换。深层 ref 会把行号 __v_raw 对应的值当成整张表。
const emptyFlowResults = evaluateFlowHitMaps(undefined)
const hitDamages = shallowRef(emptyFlowResults.map)
const hitCalcResults = shallowRef(emptyFlowResults.results)
const flowSwitching = ref(false)
const flowSwitchNotice = ref('')
let waitingForFlowResult = false
let flowSwitchTimeout: ReturnType<typeof setTimeout> | undefined
let flowSwitchGeneration = 0

function finishFlowSwitch() {
  waitingForFlowResult = false
  flowSwitching.value = false
  clearTimeout(flowSwitchTimeout)
}

function resetFlowResults() {
  flowGeneration.value++
  calculationGeneration.value++
  hitDamages.value = emptyFlowResults.map
  hitCalcResults.value = emptyFlowResults.results
}

function updateFlowResults(results: typeof emptyFlowResults.results) {
  hitCalcResults.value = results
  if (waitingForFlowResult) finishFlowSwitch()
}

function allowFlowLoadingPaint(): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, 120)
    requestAnimationFrame(() => setTimeout(() => {
      clearTimeout(timer)
      resolve()
    }, 0))
  })
}

async function switchFlow(nextId: string, change?: () => void) {
  if (flowSwitching.value || !canEditWorkspace()) return
  if (!change && (nextId === flowArchive.value.activeId ||
    !flowArchive.value.variants.some(row => isEditableFlow(row) && row.id === nextId))) return
  flowSwitchNotice.value = ''
  flowSwitching.value = true
  const generation = ++flowSwitchGeneration
  await allowFlowLoadingPaint()
  if (generation !== flowSwitchGeneration) return
  change?.()
  flowArchive.value.activeId = nextId
  resetFlowResults()
  waitingForFlowResult = true
  // 结算挂起/抛错时不能锁死用户；已选中的流程仍能打开编辑。
  flowSwitchTimeout = setTimeout(() => {
    flowSwitchNotice.value = '流程已切换，暂未取得伤害结果。仍可检查和编辑这套流程。'
    finishFlowSwitch()
  }, 2500)
}

function canEditFlowArchive(): boolean {
  return !flowSwitching.value && canEditWorkspace()
}

function createFlow(sourceId?: string) {
  if (!canEditFlowArchive()) return
  const source = flowArchive.value.variants.find(row => row.id === sourceId && isEditableFlow(row))
  if (sourceId && (!source || !isEditableFlow(source))) return
  const id = reserveFlowId('flow', new Set(flowArchive.value.variants.map(row => row.id)))
  const name = uniqueFlowName(flowArchive.value.variants, source ? source.name + ' 副本' : '新流程')
  const slots = source && isEditableFlow(source) ? duplicateFlowSlots(source.slots) : Array.from({ length: 3 }, () => ({ flow: [] }))
  const blankRows = source && isEditableFlow(source) ? source.blankRows?.map(row => ({ ...row })) : undefined
  const add = () => {
    flowArchive.value.variants.push({ id, name, kind: 'editable', slots, ...(blankRows?.length ? { blankRows } : {}) })
  }
  if (source && source.id !== flowArchive.value.activeId) add()
  else void switchFlow(id, add)
}

function renameFlow(id: string, name: string) {
  const target = flowArchive.value.variants.find(row => row.id === id && isEditableFlow(row))
  const nextName = name.trim()
  if (!canEditFlowArchive() || !target || !nextName ||
    flowArchive.value.variants.some(row => row.id !== id && row.name === nextName)) return
  target.name = nextName
}

function removeFlow(id: string) {
  if (!canEditFlowArchive() || !flowArchive.value.variants.some(row => row.id === id && isEditableFlow(row))) return
  const next = flowArchive.value.variants.find(row => isEditableFlow(row) && row.id !== id)
  if (!next) return
  const remove = () => {
    flowArchive.value.variants = flowArchive.value.variants.filter(row => row.id !== id)
  }
  if (id === flowArchive.value.activeId) void switchFlow(next.id, remove)
  else remove()
}

const flowRecoverySource = computed(() => {
  const id = activeHistoryId.value
  if (!id) return '本机工作草稿（未关联方案）'
  const entry = schemeList.value.find(row => row.id === id)
  return entry ? `当前方案「${schemePath(entry.folder, entry.name)}」（编号 ${id}）的工作草稿`
    : `本机工作草稿（当前方案编号 ${id}，名称与位置未知）`
})
function exportFlowRecovery(variant: IsolatedSkillFlowVariant) {
  if (!flowArchive.value.variants.includes(variant)) return
  const url = URL.createObjectURL(new Blob([flowVariantRecoveryFile(variant, flowRecoverySource.value)], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `zzz-hp-流程追溯-${Date.now()}.json`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

onBeforeUnmount(() => {
  flowSwitchGeneration++
  finishFlowSwitch()
})
/**
 * 招式流程「用哪份面板」（三选项）与词条分析上报的候选来源。
 *
 * 数据只活在内存（词条分析产物明确不落盘）：刷新后 ②③ 自动回到禁用并回落 ①。
 * 判定见 `utils/skillFlowPanelSource.ts`。
 */
const skillFlowPanelSource = ref<SkillFlowPanelSourceMode>('config')
const skillFlowPanelOptions = ref<SkillFlowPanelOptions>({ allocation: null, sweep: null })

function resolveCalculatorFlow(slots: FlowSlot[]) {
  return resolveFlow({
    slots,
    teamSlots,
    findSkill: calculatorBuffStore.skillDirectory.lookup,
    skillTalentLevelsByAgent,
  })
}
const resolvedFlow = computed(() => resolveCalculatorFlow(currentFlow.value?.slots ?? []))

// 只重置当前角色已有的等级。未配置时按影画取默认值，不给存量方案新增等级记录。
for (const slot of teamSlots) {
  watch(() => slot.rank, (rank) => {
    const { agentId } = slot
    if (restoringWorkingState || !agentId || !skillTalentLevelsByAgent[agentId]) return
    skillTalentLevelsByAgent[agentId] = createDefaultSkillTalentLevels(rank)
  }, { flush: 'sync' })
}
const hits = computed(() => resolvedFlow.value.hits)
const buffConfigurationHits = computed(() => resolvedFlow.value.buffConfigurationHits)

const previewHits = computed(() =>
  resolveSkillPreviews({
    slots: schemeSlots.value,
    teamSlots,
    findSkill: calculatorBuffStore.skillDirectory.lookup,
    skillTalentLevelsByAgent,
  }),
)
const firstHit = computed(() => hits.value[0] ?? null)

const anomalySubKind = computed<AnomalyDamageSubKind>(
  () => firstHit.value?.anomalySubKind ?? 'attributeAnomaly',
)
/** 页级回落：第一击的异常强度提供者（非触发者）；逐 hit 请用 hit 字段 */
const triggerAnomalyAgentId = computed(() => firstHit.value?.anomalyPowerAgentId ?? null)
const damageKind = computed<DamageCalcKind>(() => firstHit.value?.damageKind ?? 'direct')

const buffPickerOpen = ref(false)
const extraBuffModalOpen = ref(false)
const teamPresetPickerOpen = ref(false)
const presetTab = ref<PresetTab>('agent')
const presetSet = ref<'four' | 'two'>('four')
const buffPickerViewSlotIndex = ref(0)
const multiSlotBuffSelection = reactive<MultiSlotBuffSelection>(createEmptyMultiSlotBuffSelection())
// 导入弹窗的「高级设置」直接用这一份勾选（勾选即时生效，与局内 Buff 选择器同源）
provide(MULTI_SLOT_BUFF_SELECTION_KEY, multiSlotBuffSelection)

const environment = reactive(resolveWorkspaceEnvironment())
const { envBuffMode, envBuffVersion, envBuffPhaseId, envBuffFrontierId, envBuffNodeId } = toRefs(environment)
/** 方案加载时环境恢复的提示（期数不可用 / 勾选按效果身份匹配） */
const envSchemeNotice = ref('')
const crisisPhases = ref<PhaseData[]>([])
const currentDefenseSeasons = ref<DefenseSeason[]>([])
const previousDefenseSeasons = ref<DefenseSeason[]>([])
const defenseSeasons = computed(() => [...currentDefenseSeasons.value, ...previousDefenseSeasons.value])
const deductionPeriods = ref<DeductionPeriod[]>([])
type EnvironmentMode = Exclude<EnvironmentBuffFilterMode, 'none'>
const environmentErrors = reactive<Partial<Record<EnvironmentMode, string>>>({})
const envBuffLoadError = computed(() => Object.values(environmentErrors).filter(Boolean).join('；'))
let syncingBossFieldBuff = false
let syncingEnemyFromEnv = false
// 工作区替换时作废上一份编辑发起的异步回写。与是否仍选中同一个方案无关。
const workspaceGeneration = ref(0)
let pendingBoss: { sourceKey: string } | null = null
let applyingTarget = false
// 读不到正文时仍可编辑；配置应用到一半时只允许重新读取。
type WorkspaceState = 'opening' | 'ready' | 'read-error' | 'unread' | 'incomplete'
const workspaceState = ref<WorkspaceState>('opening')
const selectionNeedsRead = computed(() => workspaceState.value === 'incomplete')
const saveCopyOnly = computed(() => workspaceState.value === 'unread')
const draftReadFailed = computed(() => workspaceState.value !== 'ready' && workspaceState.value !== 'opening')
/** 恢复草稿或方案期间跳过队伍和场地的编辑联动。 */
let restoringWorkingState = false
const comparisonSession = ref(0)
const comparisonRestoring = ref(false)
let draftSaveTimer: ReturnType<typeof setTimeout> | null = null
/** 单事务恢复时记录的草稿版本；后续保存以它为预期版本 */
let savedDraftRevision: number | null = null
/** 最近一次成功落盘的草稿内容，用于区分 full / slots-only / body-only */
let lastPersistedDraft: DamageCalcWorkingDraft | null = null
/** 保存代数：新状态入队时递增，取消尚未开始的旧快照保存，避免旧快照在新状态之后提交 */
let draftSaveGeneration = 0
/** 串行保存队列：按入队顺序提交，等事务完成后才更新成功状态 */
let draftSaveChain: Promise<void> = Promise.resolve()
let workspaceBusy = false
let disposing = false
let workspaceIdle = Promise.resolve()
let stopObservingIsolation: (() => void) | undefined
/** 方案切换序号：快速连点时只有最后一次读取 + 应用生效 */
let schemeLoadGeneration = 0
let schemeLoadV4Chain = Promise.resolve()
const isolatedDraftNotice = ref('')
const draftSaveWarning = ref('')
// 暂存不可用不限制编辑。只有正在替换或必须先读回已提交结果时禁止编辑。
function canEditWorkspace() {
  return !disposing && !replacingWorkspace.value && !restoringWorkingState &&
    !selectionNeedsRead.value && !committedSchemePack.value?.restoreTarget && workspaceState.value !== 'opening'
}

function canPersistDraft() {
  return workspaceState.value === 'ready' && !workspaceBusy && !restoringWorkingState && !committedSchemePack.value?.restoreTarget
}

function confirmedWorkspaceRevision() {
  if (savedDraftRevision === null) throw new Error('工作区版本尚未核实，请先另存副本并重试读取。')
  return savedDraftRevision
}
const prevEnabledBossFieldKeys = ref<string[]>([])
const prevEnabledDefenseKeys = ref<string[]>([])
/** 临界节点 Buff（deduction-buff-*）单选：记录上一轮已勾选 sourceKey */
const prevEnabledDeductionNodeKeys = ref<string[]>([])

function compareVersionDesc(a: string, b: string) {
  const parse = (value: string) =>
    value.split('.').map((part) => Number(part.replace(/\D/g, '')) || 0)
  const left = parse(a)
  const right = parse(b)
  const len = Math.max(left.length, right.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (right[i] ?? 0) - (left[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function sortPhaseOptionsDesc<T extends { version?: string; phase?: string; isHidden?: boolean }>(
  options: T[],
) {
  return options.slice().sort((a, b) => {
    const versionDiff = compareVersionDesc(a.version || '', b.version || '')
    if (versionDiff !== 0) return versionDiff
    return Number(b.phase || 0) - Number(a.phase || 0)
  })
}

function pickLatestPublicOptionId<T extends { id: string; isHidden?: boolean }>(options: T[]) {
  const publicOpt = options.find((opt) => !opt.isHidden)
  return publicOpt?.id ?? options[0]?.id ?? ''
}

function findFifthFrontierId(frontiers: { id: string; title: string }[]) {
  const byTitle = frontiers.find((frontier) => /第五防线/.test(frontier.title))
  if (byTitle) return byTitle.id
  const byId = frontiers.find((frontier) => frontier.id.endsWith('05'))
  return byId?.id ?? frontiers[0]?.id ?? ''
}

const crisisPhaseOptions = computed(() =>
  sortPhaseOptionsDesc(
    crisisPhases.value.map((phase) => {
      const phaseNum = phase.phase.replace(/\D/g, '') || phase.phase
      return {
        id: phase.id,
        label: `${phase.version} 第${phaseNum}期`,
        version: phase.version,
        phase: phaseNum,
        isHidden: Boolean(phase.isHidden),
      }
    }),
  ),
)

const defensePhaseOptions = computed(() =>
  sortPhaseOptionsDesc(
    defenseSeasons.value.map((season) => {
      const phaseNum = season.phase.replace(/\D/g, '') || season.phase
      return {
        id: season.seasonId,
        label: `${season.version} 第${phaseNum}期`,
        version: season.version,
        phase: phaseNum,
        isHidden: Boolean(season.isHidden),
      }
    }),
  ),
)

const deductionPhaseOptions = computed(() =>
  sortPhaseOptionsDesc(
    deductionPeriods.value.map((period) => {
      const pid = period.periodId
      const versionKey =
        pid.length >= 3 ? pid.slice(0, pid.length - 2) : pid
      const phaseNum =
        pid.length >= 2 ? pid.slice(-2) : period.phase.replace(/\D/g, '') || period.phase
      return {
        id: pid,
        label: deductionPeriodDisplay(period),
        version: versionKey,
        phase: phaseNum,
        isHidden: false,
      }
    }),
  ),
)

const deductionNodeOptions = computed(() =>
  listDeductionEnvNodeFilterOptions(selectedDeductionPeriod.value),
)

const envPhaseOptions = computed(() => {
  if (envBuffMode.value === 'crisis') return crisisPhaseOptions.value
  if (envBuffMode.value === 'defense') return defensePhaseOptions.value
  if (envBuffMode.value === 'deduction') return deductionPhaseOptions.value
  return []
})

function pickLatestEnvPhaseId(mode: EnvironmentBuffFilterMode) {
  if (mode === 'crisis') return pickLatestPublicOptionId(crisisPhaseOptions.value)
  if (mode === 'defense') return pickLatestPublicOptionId(defensePhaseOptions.value)
  if (mode === 'deduction') return pickLatestPublicOptionId(deductionPhaseOptions.value)
  return ''
}

function applyDefaultDefenseFrontier() {
  const season = selectedDefenseSeason.value
  if (!season) {
    envBuffFrontierId.value = ''
    return
  }
  const preferred = findFifthFrontierId(season.frontiers)
  const options = listDefenseEnvFrontierFilterOptions(season)
  if (preferred && options.some((opt) => opt.id === preferred)) {
    envBuffFrontierId.value = preferred
    return
  }
  envBuffFrontierId.value = options[0]?.id ?? ''
}

function applyDefaultDeductionNode() {
  const options = deductionNodeOptions.value
  if (!options.length) {
    envBuffNodeId.value = ''
    return
  }
  envBuffNodeId.value = options[0]?.id ?? ''
}

const crisisPhaseFor = (id: string) => crisisPhases.value.find(phase => phase.id === id) ?? null
const defenseSeasonFor = (id: string) => defenseSeasons.value.find(season => season.seasonId === id) ?? null
const deductionPeriodFor = (id: string) => deductionPeriods.value.find(period => period.periodId === id) ?? null

const selectedCrisisPhase = computed(() => crisisPhaseFor(envBuffPhaseId.value))
const selectedDefenseSeason = computed(() => defenseSeasonFor(envBuffPhaseId.value))
const selectedDeductionPeriod = computed(() => deductionPeriodFor(envBuffPhaseId.value))

const defenseFrontierOptions = computed(() =>
  listDefenseEnvFrontierFilterOptions(selectedDefenseSeason.value),
)

function environmentBuffsFor(filter: ReturnType<typeof resolveWorkspaceEnvironment>): EnvironmentBuffEntry[] {
  const { envBuffMode: mode, envBuffPhaseId: id, envBuffNodeId: nodeId, envBuffFrontierId: frontierId } = filter
  if (mode === 'none' || !id) return []
  if (mode === 'crisis') {
    const phase = crisisPhaseFor(id)
    return phase ? listCrisisEnvironmentBuffs(phase) : []
  }
  if (mode === 'deduction') {
    const period = deductionPeriodFor(id)
    return period ? listDeductionEnvironmentBuffs(period, { nodeId: nodeId || undefined }) : []
  }
  const season = defenseSeasonFor(id)
  return season && frontierId ? listDefenseEnvironmentBuffs(season, { frontierId }) : []
}

const activeEnvironmentBuffs = computed(() => environmentBuffsFor(environment))

const envBuffForceGroups = computed(() => {
  if (envBuffMode.value === 'crisis') return ['危局 Buff', 'Boss 场地 Buff']
  if (envBuffMode.value === 'defense') return ['防线 Buff']
  if (envBuffMode.value === 'deduction') return ['临界 Buff', 'Boss 场地 Buff']
  return []
})

/**
 * 页级上下文签名：判断词条分析上报的那份面板是否还能代表「当前配置」。
 *
 * 逐字段从**响应式来源**读（读取即收集依赖，配置一变签名就变）——
 * 不能从深解包后的计算上下文取，那样读不建立依赖，会命中过期结果（实测踩过）。
 */
const skillFlowPageSignature = computed(() =>
  buildSkillFlowPageSignature({
    teamSlots,
    slotPanels,
    activeSlotPanels: activeSlotPanels.value,
    mainSlotIndex: activeSlot.value,
    selectedBangbooId: selectedBangbooId.value,
    bangbooRefine: bangbooRefine.value,
    slotBuffSelections: multiSlotBuffSelection,
    environmentBuffIds: activeEnvironmentBuffs.value.map((item) => item.id),
    extraGains: extraGains.value,
    enemyInput: enemyInput.value,
    staggerPhase: staggerPhase.value,
    damageKind: damageKind.value,
    anomalySubKind: anomalySubKind.value,
    triggerAnomalyAgentId: triggerAnomalyAgentId.value,
    skillTalentLevelsByAgent,
    agentElements: agents.value.map(agent => [agent.id, agent.element]),
    hits: hits.value,
    flowGeneration: calculationGeneration.value,
  }),
)

/** 当前选择解析出的当前编辑角色局外面板覆盖值（null = 用角色配置面板） */
/**
 * 面板展示专用通道（与流程计算用的 `skillFlowPanelOptions` 分开）：
 * 词条分析侧上报的 ②③ 局外 + 局内面板，招式流程区「查看面板」展示用。
 */
const displayPanelSources = ref<
  Partial<Record<'allocation' | 'sweep', SkillFlowDisplayOption | null>>
>({})

/** 招式流程区「查看面板」（config 选项）展示用的顶部同源预览：当前编辑槽位的局外 + 局内 + 生效来源 */
const configPanelPreviewForSkillFlow = computed(() => {
  const previews = stickySlotPanelPreviews.value
  const preview = previews[activeSlot.value]
  if (!preview || !preview.external) return null
  return {
    external: preview.external,
    final: preview.final ?? null,
    sourceKind: slotPanelSourceKinds.value[activeSlot.value] ?? null,
  }
})

const skillFlowPanelResolved = computed(() =>
  resolveSkillFlowPanelSource({
    mode: skillFlowPanelSource.value,
    options: skillFlowPanelOptions.value,
    currentSignature: skillFlowPageSignature.value,
  }),
)

const skillFlowMainExternalOverride = computed(() => skillFlowPanelResolved.value.mainExternal)
const skillFlowSourceExtraGains = computed(
  () => skillFlowPanelResolved.value.extraGains ?? null,
)

const skillFlowPanelAvailability = computed(() => {
  const signature = skillFlowPageSignature.value
  const availability = (mode: 'allocation' | 'sweep') => {
    const options = skillFlowPanelOptions.value
    const { active, reason } = resolveSkillFlowPanelSource({ mode, options, currentSignature: signature })
    return { enabled: active, reason, detail: options[mode]?.label ?? null }
  }
  return {
    config: { enabled: true, reason: null },
    allocation: availability('allocation'),
    sweep: availability('sweep'),
    /** 选中项失效的提示（已在用 ① 的面板） */
    notice: skillFlowPanelResolved.value.active ? null : skillFlowPanelResolved.value.reason,
  }
})

const envBuffFilterHint = computed(() => {
  if (envBuffLoadError.value) return envBuffLoadError.value
  if (envSchemeNotice.value) return envSchemeNotice.value
  if (envBuffMode.value === 'none') {
    return '默认不显示危局 / Boss 场地 / 防线 / 临界 Buff。选择模式后出现对应分组。'
  }
  if (!envBuffPhaseId.value) {
    return envBuffMode.value === 'deduction'
      ? '请选择期数（默认最新一期）。'
      : '请选择版本与期数（默认已公开最新一期）。'
  }
  if (envBuffMode.value === 'crisis') {
    const list = activeEnvironmentBuffs.value
    const crisisCount = list.filter((item) => item.kind === 'crisis').length
    const bossCount = list.filter((item) => item.kind === 'boss-field').length
    return `危局 Buff ${crisisCount} 条 · Boss 场地 Buff ${bossCount} 条（默认不勾选；勾选 Boss 场地会联动敌方）。`
  }
  if (envBuffMode.value === 'deduction') {
    const list = activeEnvironmentBuffs.value
    const nodeCount = list.filter((item) => item.kind === 'deduction-node').length
    const fieldCount = list.filter((item) => item.kind === 'deduction-field').length
    const nodeHint = envBuffNodeId.value
      ? deductionNodeOptions.value.find((opt) => opt.id === envBuffNodeId.value)?.label ?? ''
      : '全部战斗节点'
    return `节点：${nodeHint} · 临界 Buff ${nodeCount} 条 · Boss 场地 Buff ${fieldCount} 条（仅含已录入结构化效果；默认不勾选；临界 / Boss 场地均为单选）。`
  }
  if (!envBuffFrontierId.value) return '请选择防线后显示该防线全部房间 Buff。'
  if (selectedDefenseSeason.value && !defenseFrontierOptions.value.some(option => option.id === envBuffFrontierId.value)) {
    return '方案记录的防线已不可用，请重新选择防线。'
  }
  const count = activeEnvironmentBuffs.value.length
  return count
    ? `已加载该防线 ${count} 条 Buff（全部房间）。勾选时展示对应房间 Boss，并同步到敌方与环境。`
    : '该防线暂无已录入结构化效果的 Buff。'
})

const environmentRequests = new Map<EnvironmentMode, Promise<void>>()

// 方案恢复和场地选择共用请求。每种玩法独立完成，只有依赖该目录的恢复才需要等待。
function loadEnvironmentCatalog(mode: EnvironmentMode): Promise<void> {
  const running = environmentRequests.get(mode)
  if (running) return running
  const request = fetchEnvironmentCatalog(mode).finally(() => environmentRequests.delete(mode))
  environmentRequests.set(mode, request)
  return request
}

async function fetchEnvironmentCatalog(mode: EnvironmentMode) {
  const errors: string[] = []
  async function read<T>(label: string, fetchRows: (signal: AbortSignal) => Promise<T[]>) {
    try {
      return await fetchRows(AbortSignal.timeout(15_000))
    } catch (error) {
      errors.push(label + '：' + describeStorageFailure(error))
      return null
    }
  }

  if (mode === 'crisis') {
    const phases = await read('危局', fetchCrisisAssaultPhases)
    if (phases) crisisPhases.value = phases
  } else if (mode === 'deduction') {
    const periods = await read('临界', fetchDeductionPhases)
    if (periods) deductionPeriods.value = periods
  } else {
    const [current, previous] = await Promise.all([
      read('防卫(新)', signal => fetchDefenseSeasons('new', signal)),
      read('防卫(旧)', signal => fetchDefenseSeasons('old', signal)),
    ])
    // 两个目录独立刷新。请求失败保留该侧已选场地，成功返回空数组仍替换。
    if (current) currentDefenseSeasons.value = current
    if (previous) previousDefenseSeasons.value = previous
  }
  environmentErrors[mode] = errors.join('；')
}

async function loadEnvironmentBuffCatalogs() {
  const generation = workspaceGeneration.value
  await Promise.all([loadEnvironmentCatalog('crisis'), loadEnvironmentCatalog('defense'), loadEnvironmentCatalog('deduction')])
  if (generation !== workspaceGeneration.value || restoringWorkingState || disposing) return
  if (envBuffMode.value !== 'none' && !envBuffPhaseId.value) {
    envBuffPhaseId.value = pickLatestEnvPhaseId(envBuffMode.value)
    if (envBuffMode.value === 'defense') applyDefaultDefenseFrontier()
    if (envBuffMode.value === 'deduction') applyDefaultDeductionNode()
  }
}

function hasEnvironmentPhase(mode: EnvironmentMode, id: string) {
  if (mode === 'crisis') return !!crisisPhaseFor(id)
  if (mode === 'deduction') return !!deductionPeriodFor(id)
  return !!defenseSeasonFor(id)
}

async function ensureWorkspaceEnvironment(input: WorkspaceInput) {
  const { envBuffMode: mode, envBuffPhaseId: id } = resolveWorkspaceEnvironment(input)
  if (mode === 'none' || !id) return
  const checks = input.envBuffChecks
  const selection = input.multiSlotBuffSelection
  const hasChecks = checks && (checks.team.length || Object.values(checks.bySlot).some(list => list.length))
  // 工作草稿可能只有实际勾选，没有方案的勾选快照。
  if (!hasChecks && ![selection?.team, ...Object.values(selection?.bySlot ?? {})].some(store =>
    store && Object.entries(store.enabledIds).some(([key, on]) => on && isEnvironmentBuffSourceKey(key)),
  )) return
  const running = environmentRequests.get(mode)
  if (running) await running
  else if (environmentErrors[mode] !== '' && !hasEnvironmentPhase(mode, id)) await loadEnvironmentCatalog(mode)
  if (environmentErrors[mode] && !hasEnvironmentPhase(mode, id)) {
    throw new Error('环境目录暂时不可用，请重试。' + environmentErrors[mode])
  }
}

watch(envBuffMode, (mode) => {
  if (restoringWorkingState || applyingTarget) return
  envSchemeNotice.value = ''
  clearEnvironmentBuffSelections()
  envBuffFrontierId.value = ''
  envBuffNodeId.value = ''
  if (mode === 'none') {
    envBuffVersion.value = ''
    envBuffPhaseId.value = ''
    return
  }
  envBuffPhaseId.value = pickLatestEnvPhaseId(mode)
  if (mode === 'defense') applyDefaultDefenseFrontier()
  if (mode === 'deduction') applyDefaultDeductionNode()
})

watch(envBuffPhaseId, () => {
  if (restoringWorkingState || applyingTarget) return
  envSchemeNotice.value = ''
  clearEnvironmentBuffSelections()
  if (envBuffMode.value === 'defense') applyDefaultDefenseFrontier()
  if (envBuffMode.value === 'deduction') applyDefaultDeductionNode()
})

watch(envBuffNodeId, () => {
  if (restoringWorkingState || applyingTarget) return
  envSchemeNotice.value = ''
  // 临界换节点：上一节点勾选的局内环境 Buff 清空
  clearEnvironmentBuffSelections()
})

watch(envBuffFrontierId, () => {
  if (restoringWorkingState || applyingTarget) return
  envSchemeNotice.value = ''
  clearEnvironmentBuffSelections()
})

// 目录返回时只更新可选项。只在用户选择模式或期数时设置默认防线。
watch(buffPickerOpen, (open) => {
  if (!open) return
  if (crisisPhases.value.length || defenseSeasons.value.length || deductionPeriods.value.length) {
    if (envBuffMode.value !== 'none' && !envBuffPhaseId.value) {
      envBuffPhaseId.value = pickLatestEnvPhaseId(envBuffMode.value)
      if (envBuffMode.value === 'defense') applyDefaultDefenseFrontier()
      if (envBuffMode.value === 'deduction') applyDefaultDeductionNode()
    }
    return
  }
  void loadEnvironmentBuffCatalogs()
})

function onPageHide(event: PageTransitionEvent) {
  void persistWorkingDraftNow()
  if (event.persisted && pageRootRef.value) pageRootRef.value.inert = true
}

onMounted(() => {
  void loadEnvironmentBuffCatalogs()
  // Teleport defer 可能比本组件 onMounted 更晚挂上招式流程；晚一拍再恢复，避免子组件把空 slots 写回。
  void nextTick(() => {
    restoreWorkingState()
  })
  stopObservingIsolation = getDefaultCalculatorStorage().observeSchemeIsolation(onCatalogItemsDeleted)
  window.addEventListener('pagehide', onPageHide)
  document.addEventListener('visibilitychange', onDraftVisibilityChange)
})

let explainedLease = false
function notifyWorkspaceLeave() {
  const draft = captureDraftForPersistence()
  updateEditStatus(draft)
  const pending = !matchesPersistedContent(draft)
  const message = draftSaveWarning.value ? '暂存失败，未保存的修改可能丢失。'
    : hasUnsavedChanges.value ? pending ? '最新编辑仍待暂存。' : '未保存的编辑已暂存。' : ''
  if (!explainedLease || message) showWorkspaceNotice(message + '计算器仍在后台占用，关闭本标签页后可在其他页打开。')
  explainedLease = true
  void persistWorkingDraftNow()
}

// 卸载**前**抓快照：Vue 在父组件 beforeUnmount 之后才拆子树（模板 ref 那时才被清空），
// 所以这一次落盘拿得到完整、最新的面板状态；等到 onUnmounted 再抓，子组件已拆、只能沿用旧快照。
onBeforeUnmount(() => {
  workspaceGeneration.value++
  stopObservingIsolation?.()
  clearDraftSaveTimer()
  const finalWrite = persistWorkingDraftNow()
  disposing = true
  if (calculatorLease.owned.value) {
    void Promise.allSettled([finalWrite, draftSaveChain, workspaceIdle]).then(() => calculatorLease.release())
  }
})

onUnmounted(() => {
  window.removeEventListener('pagehide', onPageHide)
  document.removeEventListener('visibilitychange', onDraftVisibilityChange)
  if (draftSaveTimer) clearTimeout(draftSaveTimer)
  topAreaObserver?.disconnect()
  topAreaObserver = null
})

function disableCollectedEffects(
  effects: ReturnType<typeof collectAllBuffEffects>,
  predicate: (item: (typeof effects)[number]) => boolean,
) {
  for (const item of effects) {
    if (!predicate(item)) continue
    setBuffEffectEnabled(
      multiSlotBuffSelection,
      buffPickerViewSlotIndex.value,
      item.effect.id,
      item.effect.applyTarget,
      false,
      { manual: false },
    )
  }
}

// 经典版手选环境后，这份配置不再跟随 1E 的目标联动。保留原怪物及其参数。
function unlinkBattleTarget() {
  if (enemyInput.value.battleTarget) enemyInput.value.battleTarget = undefined
}

/** 切换模式 / 期数 / 节点 / 防线时清空已勾环境 Buff（含全队 store 残留） */
function clearEnvironmentBuffSelections() {
  if (!applyingTarget) unlinkBattleTarget()
  const clearStore = (store: BuffSelectionState | undefined) => {
    if (!store) return
    for (const id of Object.keys(store.enabledIds)) {
      if (!isEnvironmentBuffSourceKey(id)) continue
      delete store.enabledIds[id]
    }
    for (const id of Object.keys(store.stacksByEffectId)) {
      if (!isEnvironmentBuffSourceKey(id)) continue
      delete store.stacksByEffectId[id]
    }
    if (store.manualTouchedIds) {
      for (const id of Object.keys(store.manualTouchedIds)) {
        if (!isEnvironmentBuffSourceKey(id)) continue
        delete store.manualTouchedIds[id]
      }
    }
  }
  clearStore(multiSlotBuffSelection.team)
  for (const store of Object.values(multiSlotBuffSelection.bySlot)) {
    clearStore(store)
  }
  compactEnvironmentSelections(multiSlotBuffSelection)
  prevEnabledBossFieldKeys.value = []
  prevEnabledDefenseKeys.value = []
  prevEnabledDeductionNodeKeys.value = []
}

async function applyEnemyBossByName(
  sourceKey: string,
  bossName: string,
  meta?: EnvironmentBuffEntry,
) {
  const name = bossName.trim()
  if (pendingBoss?.sourceKey === sourceKey) return
  pendingBoss = null
  if (!name || name === enemyInput.value.bossName) return
  const generation = workspaceGeneration.value
  const previousName = enemyInput.value.bossName
  const request = { sourceKey }
  pendingBoss = request
  const isCurrent = () => generation === workspaceGeneration.value && pendingBoss === request
  try {
    const info = await lookupBossInfo(name)
    if (!info || !isCurrent() || previousName !== enemyInput.value.bossName) return
    const next = mapBossInfoToDamageEnemyInput(info, enemyInput.value)
    if (meta?.version && meta?.phase) {
      next.bossRecordLabel = `${meta.version} 第${meta.phase}期 · ${name}`
    }
    syncingEnemyFromEnv = true
    try {
      Object.assign(enemyInput.value, normalizeDamageEnemyInput(next))
      await nextTick()
    } finally {
      syncingEnemyFromEnv = false
    }
  } catch (error) {
    if (isCurrent()) envSchemeNotice.value = '怪物资料读取失败：' + describeStorageFailure(error)
  } finally {
    if (isCurrent()) pendingBoss = null
  }
}

const emptyBangboo: BangbooBuffDoc = {
  id: 'none',
  name: '未选择',
  avatar_image: null,
  effects: [],
  refinementEffects: createEmptyRefinementMods().map(() => []),
  fixedMods: createEmptyBuffStatModifiers(),
  refinementMods: createEmptyRefinementMods(),
}

const panelCalcSectionRef = ref<InstanceType<typeof PanelCalcSection> | null>(null)
const optimalAffixSectionRef = ref<InstanceType<typeof OptimalAffixAllocSection> | null>(null)

/** 详情由当前计算模块提供，沿用流程数字的上下文与面板来源。 */
function resolveFlowCalculationDetail(hitId: string): SkillFlowCalculationDetail | null {
  const hit = hits.value.find(item => item.id === hitId)
  return hit ? flowCalculationRuntime.value.getHitDetail(hit) : null
}

/** 伤害记录用：每槽位的影画 / 音擎 / 驱动盘摘要（与顶栏槽位卡同口径，分项存储） */
const recordSlotMeta = computed<SkillFlowDamageRecordSlotMeta[]>(() =>
  teamSlots.map((slot) => {
    if (!slot.agentId) return {}
    const wengine = wengines.value.find((item) => item.id === slot.wengineId)
    const four = driveDiscs.value.find((item) => item.id === slot.fourPieceDriveDiscId)
    const two = driveDiscs.value.find((item) => item.id === slot.twoPieceDriveDiscId)
    return {
      rank: slot.rank,
      wengine: wengine?.name,
      wengineRefine: wengine ? slot.wengineRefine : undefined,
      disc4: four?.name,
      disc2: [two?.name, ...additionalPairs(slot.discBuild).map(id => driveDiscs.value.find(d => d.id === id)?.name)].filter(Boolean).join(' / ') || undefined,
    }
  }),
)

const buffSelectionSignature = computed(() => JSON.stringify(multiSlotBuffSelection))
const combatBuffBreakdown = computed(() => {
  void extraGains.value
  void buffSelectionSignature.value
  void teamSlots.map((s) => s.agentId)
  void selectedBangbooId.value
  void bangbooRefine.value
  void hits.value.length
  void staggerPhase.value
  if (panelCalcMode.value === 'optimal') {
    return optimalAffixSectionRef.value?.buffBreakdown ?? null
  }
  return panelCalcSectionRef.value?.panelBreakdown ?? null
})

const showZeroBuffTotals = ref(false)
const visibleBuffTotalFields = computed(() => {
  const mods = combatBuffBreakdown.value?.totalMods
  if (!mods) return []
  return BUFF_STAT_FIELDS.filter((field) => showZeroBuffTotals.value || mods[field.key] !== 0)
})

const activeSlotData = computed(() => teamSlots[activeSlot.value]!)
const activeAgent = computed(() =>
  agents.value.find((item) => item.id === activeSlotData.value.agentId),
)

const mainSlotIndex = computed(() => {
  const index = activeSlot.value
  return index >= 0 && index < teamSlots.length ? index : 0
})

const selectedBangboo = computed(
  () =>
    bangboos.value.find((item) => item.id === selectedBangbooId.value) ??
    bangboos.value.find((item) => item.id === 'none') ??
    emptyBangboo,
)

/** 全局配置与实际流程由页级明确选择用途；候选面板与随附增益成对捕获。 */
const calculationContextInput = computed(() => ({
  isMb: activeAgent.value?.profession === '命破', isFengYu: activeAgent.value?.profession === '锋御',
  teamSlots, agents: agents.value, wengines: wengines.value, driveDiscs: driveDiscs.value,
  bangboo: selectedBangboo.value, bangbooRefine: bangbooRefine.value, mainSlotIndex: mainSlotIndex.value,
  driveDiscMainStats: normalizeAffixDriveDiscMainStats(slotPanels[activeSlotData.value.agentId]?.affixDriveDiscMainStats),
  enemyInput: enemyInput.value,
  extraGains: extraGains.value, slotBuffSelections: multiSlotBuffSelection,
  activeSlotPanels: activeSlotPanels.value, skillTalentLevelsByAgent,
  hits: hits.value, triggerAnomalyAgentId: triggerAnomalyAgentId.value,
  environmentBuffs: activeEnvironmentBuffs.value,
}))
function createConfigurationRuntime(contextInput: BuffCalculationRuntimeInput['contextInput']) {
  return createBuffCalculationRuntime({
    contextInput, externalPanelPolicy: 'configured', mainExternal: null, sourceExtraGains: [],
    staggerPhase: staggerPhase.value, globalDamageKind: damageKind.value,
  })
}
const configurationCalculationRuntime = computed(() => createConfigurationRuntime(calculationContextInput.value))
const flowCalculationRuntime = computed(() => createBuffCalculationRuntime({
  contextInput: calculationContextInput.value, externalPanelPolicy: 'configured',
  mainExternal: skillFlowPanelResolved.value.mainExternal,
  sourceExtraGains: skillFlowPanelResolved.value.extraGains ?? [],
  staggerPhase: staggerPhase.value, globalDamageKind: damageKind.value,
}))

const comparisonRoles = computed(() => teamSlots.flatMap((slot, index) => {
  const agent = agents.value.find(item => item.id === slot.agentId)
  return agent ? [{ slot: index, id: agent.id, name: agent.name, rank: slot.rank, profession: agent.profession,
    wengineId: slot.wengineId, refine: slot.wengineRefine }] : []
}))
const comparisonWeapons = computed(() => [
  { id: 'none', name: '无音擎', profession: '' },
  ...wengines.value.filter(item => item.id && item.id !== 'none').map(({ id, name, profession, rarity, avatar_image }) =>
    ({ id, name, profession, rarity, avatar_image })),
])
const comparisonFlows = computed(() => flowArchive.value.variants.filter(isEditableFlow))
const referenceProblem = computed(() => {
  if (!calculatorBuffStore.skillTargetCatalogReady) return '招式目录尚未核实，请重新加载'
  if (!currentFlow.value) return '没有可用流程，请从流程列表导出原文并自行重建。'
  return flowReferenceProblem({ slots: schemeSlots.value, teamSlots }, resolvedFlow.value)
})
function currentFlowProblem() {
  return referenceProblem.value
}
const previewResults = computed(() => evaluateFlowHitMaps(flowCalculationRuntime.value,
  previewHits.value.filter(hit => resolveHitActorSlots(hit, teamSlots).owner === activeSlot.value)))
const optimizerFlows = computed(() => comparisonFlows.value.map(flow => ({
  id: flow.id, name: flow.name, current: flow.id === flowArchive.value.activeId,
  resolve() {
    const active = flow.id === flowArchive.value.activeId
    const slots = flow.slots
    const result = active ? resolvedFlow.value : resolveCalculatorFlow(slots)
    const problem = !calculatorBuffStore.skillTargetCatalogReady ? '招式目录尚未核实' : checkResolvedFlow({ slots, teamSlots }, result)
    return { hits: problem ? [] : result.hits, problem }
  },
})))
function comparisonInput(flowIds: readonly string[], contextSlot: number): FixedDamageComparisonInputs {
  const pageContext: Partial<typeof calculationContextInput.value> = { ...calculationContextInput.value }
  delete pageContext.hits
  const agentId = teamSlots[contextSlot]?.agentId ?? ''
  const profession = agents.value.find(item => item.id === agentId)?.profession
  const context = {
    ...pageContext as Omit<typeof calculationContextInput.value, 'hits'>, mainSlotIndex: contextSlot, isMb: profession === '命破', isFengYu: profession === '锋御',
    driveDiscMainStats: normalizeAffixDriveDiscMainStats(slotPanels[agentId]?.affixDriveDiscMainStats),
  }
  const flows: FixedDamageComparisonInputs['flows'] = comparisonFlows.value.filter(flow => flowIds.includes(flow.id)).map(flow => {
    const flowSlots = flow.slots.map(slot => ({
      flow: slot.flow.map(row => {
        const event = { ...row }
        delete event.editorGroupId
        return event
      }),
    }))
    const sameFlow = flow.id === flowArchive.value.activeId && contextSlot === activeSlot.value
    const source = sameFlow ? skillFlowPanelResolved.value : null
    return {
      id: flow.id, name: flow.name, slots: flowSlots,
      panelOverride: source?.active ? { mainExternal: source.mainExternal, sourceExtraGains: source.extraGains ?? [] } : undefined,
      panelNotice: skillFlowPanelSource.value !== 'config' && !source?.active
        ? '该流程未使用当前词条结果，使用角色配置面板' : undefined,
    }
  })
  return { context, panelSources: slotPanels, flows, staggerPhase: staggerPhase.value,
    globalDamageKind: damageKind.value, ...captureComparisonSkills(flows, { findSkill: calculatorBuffStore.skillDirectory.lookup }) }
}
function captureComparisonInputs(flowIds: readonly string[], contextSlot: number) {
  return snapshotCalculationInput(comparisonInput(flowIds, contextSlot))
}
function fingerprintComparisonInputs(flowIds: readonly string[], contextSlot: number) {
  const input = comparisonInput(flowIds, contextSlot)
  const { context } = input
  const serializableContext = { ...context, agents: undefined, wengines: undefined, driveDiscs: undefined, bangboo: context.bangboo.id }
  return JSON.stringify({
    ...input, context: serializableContext,
    flows: input.flows.map(flow => ({ id: flow.id, slots: flow.slots })).sort((a, b) => a.id.localeCompare(b.id)),
    catalog: buffMasterDataVersion(input.context),
    panelMode: skillFlowPanelSource.value,
    panelOption: skillFlowPanelSource.value === 'config' ? null : skillFlowPanelOptions.value[skillFlowPanelSource.value],
  }, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
}

/** 异放/乱流/紊乱有产生角色时，增益属性过滤跟随该角色属性；否则跟当前编辑槽位 */
const damageElement = computed(() => {
  const needsTrigger =
    damageKind.value === 'anomaly' &&
    (anomalySubKind.value === 'disorder' ||
      anomalySubKind.value === 'turbulence' ||
      anomalySubKind.value === 'anomalyRelease')
  if (needsTrigger && triggerAnomalyAgentId.value) {
    const trigger = agents.value.find((item) => item.id === triggerAnomalyAgentId.value)
    if (trigger?.element) return trigger.element
  }
  return activeAgent.value?.element
})

const buffPickerSlotOptions = computed(() => {
  const options: { index: number; label: string }[] = []
  teamSlots.forEach((slot, index) => {
    if (!slot.agentId) return
    const agent = agents.value.find((item) => item.id === slot.agentId)
    if (!agent) return
    options.push({
      index,
      label: `${agent.name} · ${agent.element}`,
    })
  })
  return options
})

function buildBuffCollectContext(mainSlotIdx: number, team: TeamSlot[] = teamSlots) {
  const agent = agents.value.find((item) => item.id === team[mainSlotIdx]?.agentId)
  return {
    teamSlots: team,
    agents: agents.value,
    wengines: wengines.value,
    bangboo: selectedBangboo.value,
    bangbooRefine: bangbooRefine.value,
    mainSlotIndex: mainSlotIdx,
    driveDiscs: driveDiscs.value,
    // 额外 Buff：勾选器用不到（它单独收集），但流程增益表 / 行级例外弹窗要用
    extraGains: extraGains.value,
    environmentBuffs: activeEnvironmentBuffs.value,
    skillContext: buildGenericPanelSkillContext({
      element: agent?.element ?? damageElement.value,
      staggerPhase: staggerPhase.value,
    }),
  }
}

const buffPickerCollectContext = computed(() =>
  buildBuffCollectContext(buffPickerViewSlotIndex.value),
)

const collectedEffectsForPicker = computed(() =>
  excludeExtraGainEntries(collectAllBuffEffects(buffPickerCollectContext.value)),
)

/** 每个槽位当主槽时收到的效果（流程增益表并集用；3 个槽位，代价可控） */
const buffEffectsByMainSlot = computed(() =>
  teamSlots.map((_, index) => collectAllBuffEffects(buildBuffCollectContext(index))),
)


/** 编辑中槽位的流程涉及哪些角色：持有者 + 强度提供者 + 触发者 */
const flowInvolvedSlotIndexes = computed(() => {
  const byRow = resolveRowBeneficiarySlots({
    hits: buffConfigurationHits.value.filter(hit => resolveHitActorSlots(hit, teamSlots).owner === activeSlot.value),
    teamSlots,
  })
  return new Set([activeSlot.value, ...Array.from(byRow.values()).flat()])
})

/**
 * 流程增益表 / 行级例外弹窗的输入 = 「所有人的 team 增益 + 参与角色的 self 增益」并集 + 额外 Buff。
 *
 * 定稿口径（dev-docs/calculator/buffs/skill-buff-per-row.md 第十一轮）：**受益者维度** —— 不参与的角色，
 * 其个人增益列**不出现**。所以对每个参与角色各收集一次、按 `effect.id` 去重合并。
 * 额外 Buff 单独收集、不进勾选器，但它也要能在表里按行关。
 */
const collectedEffectsForFlowTable = computed(() => {
  const involved = flowInvolvedSlotIndexes.value
  const merged = new Map<string, ReturnType<typeof collectAllBuffEffects>[number]>()
  /**
   * ⚠️ 合并顺序**当前编辑槽位优先**：每个条目带的 `group` 标签是"它那次收集时的主视角"写的
   * （`buffEffectsByMainSlot[i]` 各自以 i 为主槽收集）。若按槽位号顺序合并，先到的别人视角会赢 ——
   * 表现就是「南宫那一行的『自身』里冒出雅自己的增益」「南宫自己的团队增益被写成『队友』」。
   */
  const order = [
    activeSlot.value,
    ...teamSlots.map((_, index) => index).filter((index) => index !== activeSlot.value),
  ]
  for (const slotIndex of order) {
    const items = buffEffectsByMainSlot.value[slotIndex] ?? []
    for (const item of items) {
      if (item.effect.applyTarget === 'self' && !involved.has(slotIndex)) continue
      if (merged.has(item.effect.id)) continue
      merged.set(item.effect.id, item)
    }
  }
  // 非本槽位提供的条目：把标签从"它的主视角"改写成队友口径（`自身 → 队友`）
  const included = props.arcade
    ? new Set(linkedTarget.value?.sources ?? enabledEnvironment.value.map(entry => entry.sourceKey))
    : null
  return [...merged.values()].filter(item =>
    !included || !isEnvironmentBuffSourceKey(item.sourceKey) || included.has(item.sourceKey)
  ).map((item) =>
    item.providerSlot != null && item.providerSlot !== activeSlot.value
      ? toTeammateView(item)
      : item,
  )
})

/**
 * 表里每条增益的显示文本（与局内 Buff 勾选器**同一套取值**：转模要算出值，否则显示成 0）。
 * 输入取自勾选器正在用的那几个（属性默认值 / 槽位面板取值 / 技能等级表）。
 * **视角固定为当前编辑槽位**（流程属于它），不跟随选择器里切换的查看槽位。
 */
const flowBuffTextOptions = computed<FlowBuffEffectTextOptions>(() => ({
  selection: multiSlotBuffSelection, slotIndex: activeSlot.value,
  ...configurationCalculationRuntime.value.getConfigurationInputs(activeSlot.value, 'global'),
}))

const flowBuffEffectTexts = computed(() =>
  buildFlowBuffEffectTexts(collectedEffectsForFlowTable.value, flowBuffTextOptions.value),
)

/** 单元格文本按当前出招的例外取事件值。 */
function flowBuffEffectTextFor(
  effectId: string,
  rowOverride: FlowBuffOverride | null,
  rowKey?: string | null,
): string | null {
  const item = collectedEffectsForFlowTable.value.find((entry) => entry.effect.id === effectId)
  if (!item) return null
  const options = { ...flowBuffTextOptions.value, ...buffConvertResolveInputsForSlot(activeSlot.value, rowOverride, rowKey) }
  return buildFlowBuffEffectText(item, options, rowOverride)
}

/**
 * 单元格的来源/受益说明（Spec §2.3 第 4 项）：与数值同参数、同身份，
 * 显式用这次预览的查看槽位生成，不从事件持有者或页面活动态猜。
 */
/** 全局选择器的待选配置参数（共享参数解析，按显式查看槽位） */
const buffPickerConfigurationParameters = computed<Record<string, ResolvedEffectParameters>>(() =>
  configurationCalculationRuntime.value.getConfigurationInputs(buffPickerViewSlotIndex.value, 'global').configurationParameters,
)

function flowBuffRecipientNoteFor(
  effectId: string,
  rowOverride: FlowBuffOverride | null,
  rowKey?: string | null,
): string | null {
  const item = collectedEffectsForFlowTable.value.find((entry) => entry.effect.id === effectId)
  if (!item) return null
  const inputs = buffConvertResolveInputsForSlot(activeSlot.value, rowOverride, rowKey)
  const summary = inputs.effectSummaries?.[effectId]
  if (!summary) return null
  return effectRecipientNote(summary, activeSlot.value)
}

/**
 * 本行增益例外弹窗的转模解析输入（属性默认值 / 面板取值 / 全槽位取值表）。
 *
 * 用当前事件与行级例外构建来源面板；弹窗内修改例外时同样重新求值。
 */
function buffConvertResolveInputsForSlot(slotIndex: number, rowOverride?: FlowBuffOverride | null, rowKey?: string | null): ConvertResolveInputs {
  if (rowKey) {
    const hit = buffConfigurationHits.value.find(item => item.id === rowKey) ?? null
    return flowCalculationRuntime.value.getHitBuffPreview(slotIndex, hit, rowOverride)
  }
  return configurationCalculationRuntime.value.getConfigurationInputs(slotIndex, 'global')
}

const mainSlotBuffSelection = computed(() =>
  resolveLoadoutSelection({ slotBuffSelections: multiSlotBuffSelection, teamSlots, agents: agents.value }, mainSlotIndex.value, buffEffectsByMainSlot.value[mainSlotIndex.value] ?? []),
)

const buffEnabledCount = computed(() => {
  const resolved = mainSlotBuffSelection.value
  if (!resolved) return 0
  const slot = mainSlotIndex.value
  const selected = new Set<string>()
  for (const item of buffEffectsByMainSlot.value[slot] ?? []) {
    if (!item.effect.extraGain && isBuffEnabledForSlot(item, slot, teamSlots, resolved)) selected.add(item.effect.id)
  }
  return selected.size
})

/** 顶栏「转模」标签：该槽位影画/音擎/驱动盘含局外或局内转模 */
const convertSlotIndexes = computed(() => {
  void teamSlots.map(
    (slot) =>
      `${slot.agentId}:${slot.rank}:${slot.wengineId}:${slot.wengineRefine}:${JSON.stringify(slot.discBuild)}:${slot.twoPieceDriveDiscId}:${slot.fourPieceDriveDiscId}`,
  )
  const indexes = new Set<number>()
  for (let i = 0; i < teamSlots.length; i++) {
    if (!teamSlots[i]?.agentId) continue
    // 以该槽为主槽收集，才能看到其「自身」转模
    const ctx = buildBuffCollectContext(i)
    if (slotHasPanelConvertEffect(ctx, i)) indexes.add(i)
  }
  return indexes
})

function discCalculationSource(): ReturnType<InventoryBridge['source']> {
  const problem = currentFlowProblem()
  if (problem) throw Error(problem)
  return {
    input: {
      contextInput: calculationContextInput.value, externalPanelPolicy: 'configured',
      mainExternal: null, sourceExtraGains: [], staggerPhase: staggerPhase.value, globalDamageKind: damageKind.value,
    },
    sync(team, selections) {
      // 试穿仅填充本次试算的副本，不能写回编辑中的选择。
      for (const { index } of buffPickerSlotOptions.value) {
        const effects = collectAllBuffEffects(buildBuffCollectContext(index, team))
        mergeDefaultBuffSelectionIntoMulti(selections, index, effects, buildDefaultBuffSelection(effects))
        syncTeamProfessionAutoEnabled(selections, index, effects, team, agents.value)
      }
    },
  }
}
const trialDiscs: DiscTrial = (build) => {
  const {input,sync}=discCalculationSource()
  return compareEquippedDiscs(input,activeSlot.value,build,sync)
}
const inventoryBridge = computed<InventoryBridge>(() => ({
  token: configurationCalculationRuntime.value.signature,
  source: discCalculationSource,
  apply(assignments) {
    const {input,sync}=discCalculationSource()
    applyDiscTeam(input.contextInput, slotPanels, assignments, sync)
    nextTick(()=>panelCalcSectionRef.value?.syncLivePanelFromCommitted?.())
  },
}))

watch(
  () => teamSlots.map((slot) => slot.agentId).join(','),
  () => {
    if (restoringWorkingState) return
    pruneRecipients(multiSlotBuffSelection.team, teamSlots)
    const options = buffPickerSlotOptions.value
    if (!options.length) return
    if (!options.some((opt) => opt.index === buffPickerViewSlotIndex.value)) {
      buffPickerViewSlotIndex.value = activeSlot.value
    }
  },
  { immediate: true },
)

/** 常规增益由 resolveLoadoutSelection 按队伍求值。这里只联动已经选择的场地。 */
watch(
  () =>
    [
      ...teamSlots.map((slot) => slot.agentId),
      ...agents.value.map((agent) => `${agent.id}:${agent.profession}`),
    ].join('|'),
  () => {
    if (restoringWorkingState) return
    syncTeamEnvironment(teamSlots, multiSlotBuffSelection)
  },
)

watch(
  [activeEnvironmentBuffs, () => multiSlotBuffSelection, buffPickerViewSlotIndex],
  ([catalog], [previousCatalog]) => {
    // 只响应新的勾选，目录加载和方案恢复仅记录已选项。无关增益变更不能中断当前查询。
    const reading = restoringWorkingState || applyingTarget || catalog !== previousCatalog
    if (syncingBossFieldBuff || (props.arcade && linkedTarget.value)) return
    if (reading || !catalog.length) pendingBoss = null
    if (!catalog.length) return
    const effects = collectAllBuffEffects(buildBuffCollectContext(buffPickerViewSlotIndex.value))
    const enabledBossFieldKeys = new Set<string>()
    for (const item of effects) {
      const bossName = parseBossFieldBossName(item.sourceKey)
      if (!bossName) continue
      const enabled = getBuffEffectEnabled(
        multiSlotBuffSelection,
        buffPickerViewSlotIndex.value,
        item.effect.id,
        item.effect.applyTarget,
        false,
      )
      if (enabled) enabledBossFieldKeys.add(item.sourceKey)
    }

    if (!reading && enabledBossFieldKeys.size > 1) {
      syncingBossFieldBuff = true
      try {
        const current = [...enabledBossFieldKeys]
        const newly = current.filter((key) => !prevEnabledBossFieldKeys.value.includes(key))
        const keepKey = newly[0] ?? current[current.length - 1]!
        disableCollectedEffects(effects, (item) => {
          const fieldBoss = parseBossFieldBossName(item.sourceKey)
          return Boolean(fieldBoss) && item.sourceKey !== keepKey
        })
        enabledBossFieldKeys.clear()
        enabledBossFieldKeys.add(keepKey)
      } finally {
        syncingBossFieldBuff = false
      }
    }
    const newlyEnabledBoss = [...enabledBossFieldKeys].find(key => !prevEnabledBossFieldKeys.value.includes(key))
    prevEnabledBossFieldKeys.value = [...enabledBossFieldKeys]

    // 临界节点 Buff：只能勾选一个（后点覆盖先前）
    const enabledDeductionNodeKeys = new Set<string>()
    for (const item of effects) {
      if (!item.sourceKey.startsWith('deduction-buff-')) continue
      const enabled = getBuffEffectEnabled(
        multiSlotBuffSelection,
        buffPickerViewSlotIndex.value,
        item.effect.id,
        item.effect.applyTarget,
        false,
      )
      if (enabled) enabledDeductionNodeKeys.add(item.sourceKey)
    }
    if (!reading && enabledDeductionNodeKeys.size > 1) {
      const current = [...enabledDeductionNodeKeys]
      const newly = current.filter((key) => !prevEnabledDeductionNodeKeys.value.includes(key))
      const keepKey = newly[0] ?? current[current.length - 1]!
      disableCollectedEffects(
        effects,
        (item) => item.sourceKey.startsWith('deduction-buff-') && item.sourceKey !== keepKey,
      )
      enabledDeductionNodeKeys.clear()
      enabledDeductionNodeKeys.add(keepKey)
    }
    prevEnabledDeductionNodeKeys.value = [...enabledDeductionNodeKeys]

    const enabledDefenseKeys = catalog
      .filter((entry) => {
        if (entry.kind !== 'defense-room') return false
        return effects.some((item) => {
          if (item.sourceKey !== entry.sourceKey) return false
          return getBuffEffectEnabled(
            multiSlotBuffSelection,
            buffPickerViewSlotIndex.value,
            item.effect.id,
            item.effect.applyTarget,
            false,
          )
        })
      })
      .map((entry) => entry.sourceKey)
    const previousSingleRoom = prevEnabledDefenseKeys.value.length === 1 ? prevEnabledDefenseKeys.value[0] : null
    const newlyDefense = enabledDefenseKeys.filter(
      (key) => !prevEnabledDefenseKeys.value.includes(key),
    )
    prevEnabledDefenseKeys.value = enabledDefenseKeys
    if (reading) return
    if (pendingBoss && !enabledBossFieldKeys.has(pendingBoss.sourceKey) && !enabledDefenseKeys.includes(pendingBoss.sourceKey)) {
      pendingBoss = null
    }
    const sourceKey = newlyEnabledBoss ?? newlyDefense[0] ??
      (enabledDefenseKeys.length === 1 && enabledDefenseKeys[0] !== previousSingleRoom ? enabledDefenseKeys[0] : null)
    if (!sourceKey || linkedTarget.value?.sources.has(sourceKey)) return
    const entry = catalog.find(item => item.sourceKey === sourceKey)
    const name = entry?.roomBosses?.[0]?.name ?? entry?.bossName ?? parseBossFieldBossName(sourceKey)
    if (name) void applyEnemyBossByName(sourceKey, name, entry)
  },
  { deep: true },
)

watch(
  () => enemyInput.value.bossName,
  (bossName) => {
    if (applyingTarget || syncingEnemyFromEnv || syncingBossFieldBuff || restoringWorkingState) return
    const effects = collectAllBuffEffects(buildBuffCollectContext(buffPickerViewSlotIndex.value))
    // 按 Boss 名匹配，兼容危局 boss-field-* 与临界 deduction-field-*
    disableCollectedEffects(effects, (item) => {
      const fieldBoss = parseBossFieldBossName(item.sourceKey)
      if (!fieldBoss) return false
      return !bossName || fieldBoss !== bossName
    })
  },
)

function selectSlot(index: number) {
  activeSlot.value = index
}

function openTeamPresetPicker(index: number, tab: PresetTab = 'agent', set: 'four' | 'two' = 'four') {
  activeSlot.value = index
  presetTab.value = tab
  presetSet.value = set
  teamPresetPickerOpen.value = true
}

function assignAgent(agentId: string) {
  activeSlotData.value.agentId = agentId
}

function requestSlotRemoval(index: number) {
  if (!props.arcade) return clearSlot(index)
  const agent = agents.value.find(item => item.id === teamSlots[index]?.agentId)
  if (!agent) return
  historySectionRef.value?.confirmAlways({
    title: '移除角色',
    message: `确认移除「${agent.name}」？\n该角色的装备和面板将一并清除。`,
    highlight: agent.name,
    danger: true,
    confirmText: '确认移除',
  }, () => {
    if (teamSlots[index]?.agentId === agent.id) clearSlot(index)
  })
}

function clearSlot(index: number) {
  const slot = teamSlots[index]!
  const oldId = slot.agentId
  slot.agentId = ''
  slot.rank = 0
  slot.wengineId = 'none'
  slot.wengineRefine = 1
  delete slot.discBuild
  slot.twoPieceDriveDiscId = 'none'
  slot.fourPieceDriveDiscId = 'none'
  if (oldId && !teamSlots.some((item) => item.agentId === oldId)) {
    // 两份面板都随角色一起清掉（角色不在队里了，留着没意义）
    delete slotPanels[oldId]
  }
}

function selectWengine(wengineId: string) {
  if (wengineId !== 'none' && activeSlotData.value.wengineId === wengineId) {
    activeSlotData.value.wengineId = 'none'
    return
  }
  activeSlotData.value.wengineId = wengineId
  if (wengineId !== 'none') {
    const wengine = wengines.value.find((item) => item.id === wengineId)
    if (wengine && wengine.rarity !== 'S') {
      activeSlotData.value.wengineRefine = 5
    }
  }
}

function selectBangboo(bangbooId: string) {
  if (bangbooId !== 'none' && selectedBangbooId.value === bangbooId) {
    selectedBangbooId.value = 'none'
    return
  }
  selectedBangbooId.value = bangbooId
}

const stickySlotPanelPreviews = computed(() => {
  // 显式依赖：增益/邦布/环境变化时必须重读子组件预览（template ref 不会自动串联子 computed）
  void buffSelectionSignature.value
  void extraGains.value
  void selectedBangbooId.value
  void bangbooRefine.value
  void staggerPhase.value
  void activeEnvironmentBuffs.value
  void panelCalcMode.value
  void slotPanels
  void teamSlots.map((s) => [
    s.agentId,
    s.wengineId,
    s.discBuild,
    s.twoPieceDriveDiscId,
    s.fourPieceDriveDiscId,
  ])

  /**
   * 两个状态一律用 `PanelCalcSection` 的预览（「面板导入 / 词条导入」两态已冻结，见下方模板）：
   * 它是「**激活那份面板** + 当前增益」算出的局外 / 局内，
   * 随 Buff 实时重算；`PanelCalcSection` 在最优模式下仍以 `v-show` 挂载，预览随时可读。
   *
   * 局外取**用户填的原值**（面板导入 = 游戏面板数字；计算基准另扣一份已含转模折算，
   * 见 `utils/panelImportConvertBaked.ts`），局内是计算后的最终面板。
   *
   * 最优模式也走这里（原先跳过），于是卡片的内容与「角色配置」严格一致 ——
   * 卡片是**录入区**的呈现，展示的就是配置里那份面板，与最优分析的候选结果无关；
   * 分析结果改由招式流程区「查看面板」展示（局外 + 局内，见 skillFlowPanelSource.ts）。
   */
  const fromPanel = panelCalcSectionRef.value?.slotPanelPreviews
  if (fromPanel) return fromPanel

  // 兜底：轻量局外（页级配置值，即「角色配置」里激活的那一份）
  return teamSlots.map((slot) => {
    if (!slot.agentId) return null
    const saved = activeSlotPanels.value[slot.agentId]
    const agent = agents.value.find((item) => item.id === slot.agentId)
    const external =
      saved ??
      computeExternalPanelFromTeamSlot({
        slot,
        agents: agents.value,
        wengines: wengines.value,
        driveDiscs: driveDiscs.value,
      })
    return {
      external: withBaseSharpenForDisplay(external, agent?.profession, agent?.basePanel.sharpenCritDmgBonus),
      final: null as PanelStats | null,
    }
  })
})

/**
 * 每个槽位**当前生效**的面板来源（面板导入 / 词条导入）—— 顶部槽位卡片的胶囊标签用。
 *
 * 取「实际在用」而不是「用户选的」（见 `resolveActivePanelSourceKind`）：选中那份没数据时
 * 面板会回落到另一份，照用户的选择标注就会标错。两份都没有数据的槽位给 `null`，卡片不标来源。
 */
const slotPanelSourceKinds = computed(() =>
  teamSlots.map((slot) =>
    slot.agentId ? (resolveActivePanelSourceKind(slotPanels[slot.agentId]) ?? null) : null,
  ),
)

watch([slotPanelSourceKinds, () => teamSlots.map(slot => slot.discBuild)], ([kinds]) => {
  teamSlots.forEach((slot, i) => {
    if (kinds[i] === 'imported') slot.usesImportedPanel = true
    else delete slot.usesImportedPanel
  })
}, { immediate: true, flush: 'sync' })

/** 导入弹窗局内预览：随草稿局外 + 当前增益实时重算（对齐改前内嵌面板行为） */
const importFinalPanelToken = computed(() =>
  JSON.stringify({
    buffs: buffSelectionSignature.value,
    extra: extraGains.value,
    bangboo: selectedBangbooId.value,
    refine: bangbooRefine.value,
    stagger: staggerPhase.value,
    env: activeEnvironmentBuffs.value.map((e) => e.sourceKey),
    mode: panelCalcMode.value,
    slot: activeSlot.value,
  }),
)

const resolveImportPreview: ResolvePanelPreview = ({
  slotIndex, teamSlots, externalPanel, skillTalentLevels, driveDiscMainStats,
}) => {
  const context = calculationContextInput.value
  const agentId = teamSlots[slotIndex]!.agentId
  const profession = context.agents.find(agent => agent.id === agentId)?.profession
  let slotBuffSelections = context.slotBuffSelections
  if (teamSlots[slotIndex]?.agentId !== context.teamSlots[slotIndex]?.agentId) {
    slotBuffSelections = cloneDraftAsPlainJson(slotBuffSelections)
    pruneRecipients(slotBuffSelections.team, teamSlots)
    syncTeamEnvironment(teamSlots, slotBuffSelections)
  }
  const runtime = createConfigurationRuntime({
    ...context, teamSlots, slotBuffSelections, mainSlotIndex: slotIndex, driveDiscMainStats,
    isMb: profession === '命破', isFengYu: profession === '锋御',
    activeSlotPanels: { ...context.activeSlotPanels, [agentId]: fillPanelStatsDefaults(externalPanel) },
    skillTalentLevelsByAgent: { ...context.skillTalentLevelsByAgent, [agentId]: skillTalentLevels },
  })
  return {
    finalPanel: runtime.getGlobalPanelStages(slotIndex).finalBreakdown.finalPanel,
    get configurationParameters() {
      return runtime.getConfigurationInputs(slotIndex, 'global').configurationParameters
    },
  }
}

/**
 * 「确定导入」——**唯一**的面板写盘入口（`dev-docs/calculator/affixes/affix-calc-manual.md` §1.4）。
 *
 * 写哪一份由弹窗里点确定时所在的子页决定：面板页写「面板导入」那份，词条页写「词条导入」那份。另一份原样保留。
 *
 * 4/5/6 主属性（容器级字段 `affixDriveDiscMainStats`）**两条路都写** —— 它是「面板上的事实」，
 * 截图识别也会给出（`panelScreenshot.ts` 的 `driveDiscMainStats`）；词条数 `affixCounts` 只跟词条导入那一路。
 */
function applyUnifiedImport(payload: UnifiedPresetConfirmPayload) {
  const slot = teamSlots[activeSlot.value]
  if (!slot) return
  slot.agentId = payload.agentId
  slot.rank = payload.rank
  slot.wengineId = payload.wengineId
  slot.wengineRefine = payload.wengineRefine
  slot.discBuild = payload.discBuild
  slot.twoPieceDriveDiscId = payload.twoPieceDriveDiscId
  slot.fourPieceDriveDiscId = payload.fourPieceDriveDiscId
  const agentId = payload.agentId
  const existing = slotPanels[agentId]
  const importedAt = Date.now()
  if (payload.panelSource === 'affixDerived') {
    const written = writePanelSource(existing, 'affixDerived', payload.externalPanel, {
      importedAt,
      source: 'affix',
    })
    slotPanels[agentId] = writeAffixInputsIntoSource(written, {
      affixCounts: { ...payload.affixCounts },
      affixDriveDiscMainStats: { ...payload.affixDriveDiscMainStats },
    })
  } else {
    const written = writePanelSource(existing, 'imported', payload.externalPanel, {
      importedAt,
      source: payload.panelSourceDetail ?? 'manual',
      // 游戏面板里已含的转模折算：取面板计算时扣掉，再由转模效果加回（见 panelImportConvertBaked）
      importedConvertBaked: payload.importedConvertBaked,
    })
    // 4/5/6 主属性是**面板上的事实**（截图识别也会给出），面板导入这一路同样要落盘 ——
    // 此前只写了词条导入那份，导致「面板导入（含截图识别到的主属性）」点确定后主属性被丢掉。
    // 词条数（affixCounts）仍只属于词条导入那一路：面板页没有它的输入。
    slotPanels[agentId] = writeAffixInputsIntoSource(written, {
      affixDriveDiscMainStats: { ...payload.affixDriveDiscMainStats },
    })
  }
  const levels = fillSkillTalentLevels(payload.skillTalentLevels, payload.rank)
  // 未单独设置过的角色继续按影画取默认值，避免仅确认弹窗就写出一份新配置。
  if (skillTalentLevelsByAgent[agentId] || !isDefaultSkillTalentLevels(levels, payload.rank)) {
    skillTalentLevelsByAgent[agentId] = levels
  }
  nextTick(() => {
    panelCalcSectionRef.value?.syncLivePanelFromCommitted?.()
  })
}

/**
 * 手动切换某角色当前生效的那份面板：只改 `active`，两份面板本身原样不动。
 * 切换后全页面按新面板重算（口径见 `dev-docs/calculator/affixes/affix-calc-manual.md` §1.5）。
 */
function setSlotPanelActiveSource(agentId: string, kind: AgentPanelSourceKind) {
  if (!agentId) return
  const existing = slotPanels[agentId]
  if (!existing) return
  if (!panelSourceKindsWithData(existing).includes(kind)) return
  slotPanels[agentId] = setActivePanelSource(existing, kind)
}

/** 子组件上报的来源记录补丁（只含变化的 agentId），按 key 合并 */
function applySlotPanelPatch(patch: Record<string, AgentPanelSources>) {
  for (const [agentId, sources] of Object.entries(patch)) {
    if (sources) slotPanels[agentId] = sources
  }
}

/** 加载是整队替换。存档允许少于三槽，缺席的位置和初次打开使用同一份空槽定义。 */
function cloneTeamSlots(slots: DamageCalcHistoryEntry['teamSlots']): TeamSlot[] {
  return Array.from({ length: 3 }, (_, index) => {
    const slot = slots[index]
    return {
      rank: slot?.rank ?? 0,
      wengineId: slot?.wengineId ?? 'none',
      wengineRefine: slot?.wengineRefine ?? 1,
      discBuild: slot?.discBuild ? cloneDraftAsPlainJson(slot.discBuild) : undefined,
      twoPieceDriveDiscId: slot?.twoPieceDriveDiscId || 'none',
      fourPieceDriveDiscId: slot?.fourPieceDriveDiscId || 'none',
      // 最后换人，保证换人侦听读取到同一配置的装备。
      agentId: slot?.agentId ?? '',
    }
  })
}

function applyTeamSlots(slots: TeamSlot[]) {
  teamSlots.forEach((target, index) => Object.assign(target, slots[index]))
}

/** 两份面板一起深拷贝，并剥掉不进方案的内部字段（异化系数等） */
function captureSchemeSlotPanels(panels = slotPanels): Record<string, AgentPanelSources> {
  const cloned = JSON.parse(JSON.stringify(panels)) as Record<string, AgentPanelSources>
  for (const sources of Object.values(cloned)) {
    for (const key of ['importedPanel', 'affixDerivedPanel'] as const) {
      const panel = sources[key]
      if (panel) sources[key] = resetSchemeExcludedPanelFields(panel)
    }
  }
  return cloned
}

function prepareSlotPanels(panels: Record<string, AgentPanelSources>, team: TeamSlot[]) {
  const cloned = JSON.parse(JSON.stringify(panels)) as Record<string, AgentPanelSources>
  for (const sources of Object.values(cloned)) {
    for (const key of ['importedPanel', 'affixDerivedPanel'] as const) {
      const panel = sources[key]
      if (panel) sources[key] = resetSchemeExcludedPanelFields(fillPanelStatsDefaults(panel))
    }
    if (sources.affixDriveDiscMainStats || (sources.affixDerivedPanel && sources.affixCounts)) {
      sources.affixDriveDiscMainStats = normalizeAffixDriveDiscMainStats(sources.affixDriveDiscMainStats)
    }
  }
  for (const slot of team) {
    const sources = cloned[slot.agentId]
    if (sources?.affixDerivedPanel) {
      const owner = agents.value.find(agent => agent.id === slot.agentId)
      slot.discBuild = restoreFifthElement(slot.discBuild, sources.affixDriveDiscMainStats?.slot5MainStat, owner?.element)
    }
    if (!sources?.affixDerivedPanel) continue
    sources.affixDerivedPanel = restoreAffixPanelPrecision({
      slot, agents: agents.value, wengines: wengines.value, driveDiscs: driveDiscs.value,
      overrideAffix: { affixCounts: sources.affixCounts, affixDriveDiscMainStats: normalizeAffixDriveDiscMainStats(sources.affixDriveDiscMainStats) },
    }, sources.affixDerivedPanel)
  }
  return cloned
}

function describeEnvironmentRestore(
  result: SchemeEnvironmentBuffApplyResult,
  phaseMissing: boolean,
): string {
  const parts: string[] = []
  if (phaseMissing) parts.push('方案记录的环境期数已不可用，请重新选择期数')
  // 完全命中就不打扰：只在重建 / 缺失时说明
  if (result.missing) parts.push(`${result.missing} 条效果在当前期数找不到，已跳过`)
  return parts.join('；')
}

function applyWorkingSelection(selection: { id: string; revision?: number | null }) {
  // 空编号不标识一份固定配置，不能沿用上一次无来源编辑的试算状态。
  if (!selection.id || activeHistoryId.value !== selection.id) comparisonSession.value++
  activeHistoryId.value = selection.id
  setEditorBasis(selection.id, selection.revision)
}

/** 正式依据与实际装载共用一次面板整理，同次重放沿用已生成的效果编号。 */
function prepareWorkspacePanel(snapshot: DamageCalcSchemePanelSnapshot, generatedEffects?: Set<BuffEffect>) {
  const { gains, discardedCount } = normalizeExtraGains(snapshot.extraGains, generatedEffects)
  const enemyInput = normalizeDamageEnemyInput(snapshot.enemyInput)
  if (!Number.isFinite(enemyInput.level) || enemyInput.level < 1) enemyInput.level = 60
  return {
    discardedCount,
    panelState: {
      externalPanel: snapshot.externalPanel,
      extraGains: gains,
      enemyInput,
    },
  }
}

function applyWorkspaceInputs(panel: ReturnType<typeof prepareWorkspacePanel>['panelState']) {
  extraGains.value = serializeExtraGains(panel.extraGains)
  enemyInput.value = panel.enemyInput
}

type WorkspaceInput = Omit<DamageCalcWorkingDraft, 'savedAt' | 'loadedSchemeId' | 'loadedSchemeRevision'>

/** 页面恢复和正式方案对比共用同一表示，单流程与等价的多流程不会产生虚假修改。 */
async function prepareWorkspaceState<T extends WorkspaceInput>(input: T, generatedEffects?: Set<BuffEffect>) {
  if (input.flowVariants === undefined && !Array.isArray(input.slots)) throw new Error('草稿缺少流程，请检查原件')
  if (!input.panelState) throw new Error('缺少面板，请检查原件')
  if (!calculatorBuffStore.skillTargetCatalogReady) throw new Error('招式目录尚未核实，请重新加载')
  const teamIssue = teamSlotStructureIssue(input)
  if (teamIssue) throw new Error(teamIssue)
  await ensureWorkspaceEnvironment(input)
  if (disposing) throw new Error('已离开计算页，取消加载')
  const { slots, ...entry } = input
  delete entry.anomalySlotPanels
  const team = cloneTeamSlots(entry.teamSlots)
  const levels = Object.fromEntries(Object.entries(input.panelState?.skillTalentLevelsByAgent ?? {}).map(
    ([agentId, values]) => [agentId, fillSkillTalentLevels(values, team.find(slot => slot.agentId === agentId)?.rank ?? 0)],
  ))
  // 旧面板补足转模和默认属性，五号位的属性同步写入本次构造的队伍副本。
  const panels = prepareSlotPanels(backfillImportedConvertBaked({
    slotPanels: schemeSlotPanels(input),
    teamSlots: team,
    agents: agents.value,
    wengines: wengines.value,
    driveDiscs: driveDiscs.value,
    skillTalentLevelsByAgent: input.panelState?.skillTalentLevelsByAgent,
  }), team)
  const selection = cloneDraftAsPlainJson(input.multiSlotBuffSelection ?? createEmptyMultiSlotBuffSelection())
  pruneRecipients(selection.team, team)
  compactEnvironmentSelections(selection)
  const inspected = inspectLocalScheme({
    customSkills: entry.customSkills,
    panelState: input.panelState,
    teamSlots: team,
    flowVariants: entry.flowVariants !== undefined
      ? normalizeFlowVariantArchive(cloneDraftAsPlainJson(entry.flowVariants))
      : normalizeSingleFlow(slots),
    preparation: Array.from({ length: 3 }, (_, i) => cloneDraftAsPlainJson(input.preparation?.[i] ?? [])),
  }, calculatorBuffStore.presetSkills)
  const { panelState, discardedCount } = prepareWorkspacePanel(inspected.entry.panelState, generatedEffects)
  const filter = resolveWorkspaceEnvironment(input)
  const restoredChecks = input.envBuffChecks
    ? applySchemeEnvironmentBuffChecks(selection, input.envBuffChecks, environmentBuffsFor(filter))
    : null
  const prepared = {
    ...entry,
    customSkills: inspected.entry.customSkills,
    activeSlot: entry.activeSlot ?? 0,
    teamSlots: team,
    panelCalcMode: panelCalcMode.value,
    panelState: { ...panelState, skillTalentLevelsByAgent: levels },
    flowVariants: inspected.editableArchive as SkillFlowVariantArchive,
    slotPanels: panels,
    preparation: inspected.entry.preparation as SharedPreparation,
    staggerPhase: input.staggerPhase ?? 'stagger',
    multiSlotBuffSelection: selection,
    ...filter,
  }
  return { entry: prepared, discardedCount, restoredChecks, notice: [inspected.reason, ...inspected.notices].filter(Boolean).join('；') }
}
type PreparedWorkspace = Awaited<ReturnType<typeof prepareWorkspaceState>>

/** 仅生成比较副本。原件未给编号的效果不应因再次加载产生的新编号而被误判为修改。 */
async function prepareFormalBaseline(scheme: DamageCalcHistoryEntry, draftGains: ExtraBuffGain[]) {
  const generatedEffects = new Set<BuffEffect>()
  const { entry } = await prepareWorkspaceState(draftFromScheme(scheme), generatedEffects)
  if (!generatedEffects.size) return entry
  const savedById = new Map(draftGains.map(card => [card.id, card]))
  for (const gain of entry.panelState.extraGains) {
    const saved = savedById.get(gain.id)
    if (saved?.effects.length !== gain.effects.length) continue
    // 仅对同卡、同一位置缺省的编号消除随机差异。配置值和已显式指定的编号仍逐项比较。
    gain.effects.forEach((effect, index) => {
      const savedId = saved.effects[index]?.id
      if (generatedEffects.has(effect) && savedId) effect.id = savedId
    })
  }
  return entry
}

async function applyWorkingState(
  { entry, notice, discardedCount, restoredChecks }: PreparedWorkspace,
  selection?: { id: string; revision?: number | null },
): Promise<void> {
  workspaceGeneration.value++
  pendingBoss = null
  restoringWorkingState = true
  comparisonRestoring.value = true
  try {
    calculatorBuffStore.replaceWorkingSkills(entry.customSkills)
    envSchemeNotice.value = ''
    panelCalcSectionRef.value?.beginRestore()
    activeSlot.value = entry.activeSlot
    applyTeamSlots(entry.teamSlots)
    selectedBangbooId.value = entry.selectedBangbooId
    bangbooRefine.value = entry.bangbooRefine
    // 计算方式恒为「最优词条分配」（2026-09-13 起常驻）：方案加载不再改动它。

    for (const key of Object.keys(slotPanels)) delete slotPanels[key]
    Object.assign(slotPanels, entry.slotPanels)
    flowSwitchGeneration++
    finishFlowSwitch()
    flowSwitchNotice.value = ''
    resetFlowResults()
    flowSwitchNotice.value = notice
    flowPreparation.value = entry.preparation
    flowArchive.value = entry.flowVariants
    staggerPhase.value = entry.staggerPhase
    Object.assign(environment, resolveWorkspaceEnvironment(entry))
    const { envBuffMode: mode, envBuffPhaseId: phaseId } = environment
    const envPhaseMissing = mode !== 'none' && !!phaseId &&
      environmentErrors[mode] === '' && !hasEnvironmentPhase(mode, phaseId)

    applyWorkspaceInputs(entry.panelState)
    const applyPanelSnapshot = (isRestoreReplay = false) => {
      const panelState = {
        ...entry.panelState,
        externalPanel: resetSchemeExcludedPanelFields({
          ...entry.panelState.externalPanel,
        }),
      }
      panelCalcSectionRef.value?.loadSnapshot(panelState, { isRestoreReplay, discardedCount })
      for (const key of Object.keys(skillTalentLevelsByAgent)) delete skillTalentLevelsByAgent[key]
      Object.assign(skillTalentLevelsByAgent, entry.panelState.skillTalentLevelsByAgent)
    }
    // 必须在换人 watch 同一轮里写回快照，不能拖到 nextTick：
    // 否则新角色的面板要等下一帧才进快照，槽位卡片与预览会先用旧角色的面板渲染一帧。
    applyPanelSnapshot()

    // 队伍和面板完成回填后，再应用这份方案自身的勾选。
    // 返回的 Promise 在恢复（含面板快照与 Buff 重放）真正结束后才 resolve：
    // 调用方必须等它再取比较用面板，避免与恢复内部的 nextTick 同一拍拿到尚未恢复的面板。
    await nextTick()
    multiSlotBuffSelection.team = entry.multiSlotBuffSelection.team
    multiSlotBuffSelection.bySlot = entry.multiSlotBuffSelection.bySlot
    if (restoredChecks) {
      const notice = describeEnvironmentRestore(restoredChecks, envPhaseMissing)
      if (notice) envSchemeNotice.value = notice
    } else if (envPhaseMissing) {
      envSchemeNotice.value = '方案记录的环境期数已不可用，请重新选择期数'
    }
    applyPanelSnapshot(true)
    await nextTick()
  } finally {
    restoringWorkingState = false
    comparisonRestoring.value = false
    panelCalcSectionRef.value?.endRestore()
  }
  if (selection) applyWorkingSelection(selection)
}

/** 额外增益和敌人是页级输入，不能从尚未同步新 props 的面板子组件反读。 */
function captureWorkspacePanel() {
  const externalPanel = panelCalcSectionRef.value?.getExternalPanelSnapshot()
  if (!externalPanel) return null
  return reviewGainTargets({
    externalPanel, extraGains: serializeExtraGains(extraGains.value), enemyInput: { ...enemyInput.value },
  }, calculatorBuffStore.skillDirectory, [], { editing: true })
}

function captureSchemePanelState(): DamageCalcSchemePanelSnapshot | null {
  const schemeSnapshot = captureWorkspacePanel()
  if (!schemeSnapshot) return null

  // 方案快照白名单：只保留用户侧配置。
  // 不跟方案走的内部字段：
  // - 异化系数乘区输入（mutationCoeff / mutationCoeffFactor）
  const externalPanel = resetSchemeExcludedPanelFields({ ...schemeSnapshot.externalPanel })
  return {
    ...schemeSnapshot,
    externalPanel,
    skillTalentLevelsByAgent: JSON.parse(JSON.stringify(skillTalentLevelsByAgent)) as Record<
      string,
      SkillTalentLevels
    >,
  }
}

/**
 * 采集结果必须是可结构化克隆的 plain JSON：面板快照（敌人各元素抗性、额外 Buff、外置面板）
 * 与槽位面板等字段可能嵌着 Vue 响应式代理，原样 put 进 IndexedDB 会抛 DataCloneError。
 * 因此沿用既有业务字段的 JSON 范围整体深拷贝一次；不用浅 toRaw（内层代理仍会被带进存储）。
 */
function cloneDraftAsPlainJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function captureWorkingDraft(): DamageCalcWorkingDraft | null {
  const panelState = captureWorkspacePanel()
  const raw: DamageCalcWorkingDraft = {
    customSkills: calculatorBuffStore.customSkills,
    savedAt: Date.now(),
    // 捕获草稿不读旧本机键：只用当前页面已登记的方案 ID
    loadedSchemeId: activeHistoryId.value,
    ...(editorBasis?.id === activeHistoryId.value ? { loadedSchemeRevision: editorBasis.revision } : {}),
    teamSlots: cloneTeamSlots(teamSlots),
    activeSlot: activeSlot.value,
    selectedBangbooId: selectedBangbooId.value,
    bangbooRefine: bangbooRefine.value,
    panelCalcMode: panelCalcMode.value,
    // 取不到快照时**不带这个键**（不是写 null）：只沿用同一份草稿的面板，
    // 避免卸载 / 页面隐藏瞬间把「敌方与环境 / 额外 Buff」抹成默认。
    ...(panelState
      ? {
          panelState: {
            ...panelState,
            skillTalentLevelsByAgent: { ...skillTalentLevelsByAgent } as Record<
              string,
              SkillTalentLevels
            >,
          },
        }
      : {}),
    slotPanels: captureSchemeSlotPanels(),
    flowVariants: flowArchive.value,
    preparation: flowPreparation.value,
    staggerPhase: staggerPhase.value,
    multiSlotBuffSelection,
    envBuffMode: envBuffMode.value,
    envBuffVersion: envBuffVersion.value,
    envBuffPhaseId: envBuffPhaseId.value,
    envBuffFrontierId: envBuffFrontierId.value,
    envBuffNodeId: envBuffNodeId.value,
  }
  // 统一在这里深拷贝成 plain JSON：返回值与页面响应式状态完全脱钩，可直接落盘。
  return cloneDraftAsPlainJson(raw)
}

/** 写入范围判定在 utils/draftWriteMode.ts：主体 diff 排除 savedAt，单行流程改动只走 slots-only */

/** 取消尚未开始的旧快照保存：快速切换方案 / 即将导入时调用，避免旧快照在新状态之后提交 */
function cancelPendingDraftSaves() {
  draftSaveGeneration += 1
}

function clearDraftSaveTimer() {
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer)
    draftSaveTimer = null
  }
}

/**
 * 下一阶段（命名方案 / 目录 / 导入）用的草稿写入闸门。
 * 暂停：挂起调度、清旧定时器、取消尚未开始的旧快照；暂停期间任何触发（含 pagehide / 卸载）都不写盘。
 */
function pauseDraftWrites() {
  cancelPendingDraftSaves()
  clearDraftSaveTimer()
}

/** 等待在途草稿事务结束：暂停后读新快照前调用，保证读到的是已提交结果 */
async function waitForDraftWrites(): Promise<void> {
  await draftSaveChain
}

/** 解除暂停：调用方应用完目标状态后恢复自动保存 */
function resumeDraftWrites() {
  if (disposing || !canPersistDraft()) return
  schedulePersistWorkingDraft()
}

/** 明确替换编辑状态时，等待本页已开始的写入，不强行保存旧编辑。 */
async function runWorkspaceChange<T extends SchemeSaveOutcome>(
  operation: () => Promise<T>, mode: 'save' | 'replace' | 'restore' = 'save',
): Promise<T | SchemeSaveOutcome> {
  if (disposing || workspaceBusy || committedSchemePack.value?.restoreTarget ||
      (mode !== 'restore' && !canEditWorkspace())) {
    return { ok: false, message: '正在恢复或切换工作区，请稍后重试' }
  }
  let done!: () => void
  workspaceIdle = new Promise(resolve => { done = resolve })
  workspaceBusy = true
  replacingWorkspace.value = mode !== 'save'
  pauseDraftWrites()
  try {
    await waitForDraftWrites()
    if (mode !== 'restore') await ensureWorkspaceCatalog()
    return await operation()
  } catch (error) {
    return { ok: false, message: describeStorageFailure(error) }
  } finally {
    replacingWorkspace.value = false
    workspaceBusy = false
    resumeDraftWrites()
    done()
  }
}

/** 自动保存只核对草稿版本，并在事务中验证来源 ID，目录刷新不改变编辑依据。 */
async function commitCapturedDraft(
  draft: DamageCalcWorkingDraft,
  writeMode: DraftWriteMode,
  expectedDraftRevision: number,
) {
  const result = await getDefaultCalculatorStorage().saveWorkingDraftV4({
    draft, expectedDraftRevision, writeMode, detached: sourceRemoved && !draft.loadedSchemeId,
  })
  if (result.draftSchemeUnlinked) {
    if (activeHistoryId.value === draft.loadedSchemeId) {
      unlinkWorkspace()
      historyMessage.value = '草稿已保存，原方案已不存在或不可用，已解除关联。'
    }
    draft.loadedSchemeId = ''
    delete draft.loadedSchemeRevision
  }
  savedDraftRevision = result.draftRevision
  lastPersistedDraft = cloneDraftAsPlainJson(draft)
  draftSaveWarning.value = ''
}

function acceptWorkspaceRevision(revision: number | null | undefined) {
  if (revision == null) throw new Error('选中项未返回工作区版本，请重新读取。')
  workspaceState.value = 'ready'
  cancelPendingDraftSaves()
  savedDraftRevision = revision
  draftSaveWarning.value = ''
  lastPersistedDraft = null
}

function acceptSavedScheme(
  result: { entry: DamageCalcHistoryEntry; schemeRevision: number; draftRevision?: number | null },
  saved: DamageCalcWorkingDraft | null,
) {
  acceptWorkspaceRevision(result.draftRevision)
  activeHistoryId.value = result.entry.id
  setEditorBasis(result.entry.id, result.schemeRevision)
  markFormalContent(saved)
}

function reportDraftWriteFailure(error: unknown) {
  draftSaveWarning.value = error instanceof StorageVersionConflictError
    ? '草稿版本已变化，未覆盖。请先备份当前编辑，再重新读取。'
    : `草稿保存失败：${describeStorageFailure(error)}。未保存的编辑可能丢失，请手动保存方案。`
}

function captureDraftForPersistence() {
  try {
    const draft = captureWorkingDraft()
    if (draft && !draft.panelState) {
      if (!lastPersistedDraft?.panelState || lastPersistedDraft.loadedSchemeId !== draft.loadedSchemeId) {
        throw new Error('当前面板尚未就绪')
      }
      draft.panelState = cloneDraftAsPlainJson(lastPersistedDraft.panelState)
    }
    return draft
  } catch (error) {
    reportDraftWriteFailure(error)
    return null
  }
}

function matchesPersistedContent(draft: DamageCalcWorkingDraft | null) {
  return !!draft && !!lastPersistedDraft && lastPersistedDraft.loadedSchemeId === draft.loadedSchemeId
    && businessContent(lastPersistedDraft) === businessContent(draft)
}

async function persistWorkingDraftNow(): Promise<void> {
  // 暂停恢复期间不能用旧页或空白覆盖已提交状态，包括离页或卸载触发。
  if (disposing || !canPersistDraft()) return
  const draft = captureDraftForPersistence()
  updateEditStatus(draft)
  if (!draft) return
  const generation = ++draftSaveGeneration
  draftSaveChain = draftSaveChain.then(async () => {
    if (generation !== draftSaveGeneration || !canPersistDraft()) return
    // 没有实际草稿时，未修改的正式内容无须另写。已有草稿则必须覆盖中间编辑。
    if (lastPersistedDraft ? matchesPersistedContent(draft) : !sourceRemoved && businessContent(draft) === formalContent) {
      draftSaveWarning.value = ''
      return
    }
    const writeMode = resolveDraftWriteMode(draft, lastPersistedDraft)
    if (!writeMode) return
    try {
      await commitCapturedDraft(draft, writeMode, confirmedWorkspaceRevision())
    } catch (error) {
      reportDraftWriteFailure(error)
    }
  })
  await draftSaveChain
}

async function retryPersistWorkingDraft(): Promise<void> {
  if (draftReadFailed.value) {
    if (!selectionNeedsRead.value) refreshEditStatus()
    if (hasUnsavedChanges.value && !selectionNeedsRead.value) {
      historySectionRef.value?.confirmAlways({
        title: '重新读取工作区',
        message: '重读会替换当前未保存的修改。要放弃这些修改并重新读取吗？',
        danger: true, confirmText: '放弃并重读',
      }, restoreWorkingState)
    } else await restoreWorkingState()
    return
  }
  await persistWorkingDraftNow()
}

function refreshEditStatus() {
  try { updateEditStatus(captureWorkingDraft()) } catch { hasUnsavedChanges.value = true }
}

function schedulePersistWorkingDraft() {
  if (!canEditWorkspace()) return
  refreshEditStatus()
  if (!canPersistDraft()) return
  clearDraftSaveTimer()
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = null
    void persistWorkingDraftNow()
  }, 400)
}

function onDraftVisibilityChange() {
  if (document.visibilityState === 'hidden') void persistWorkingDraftNow()
}

function describeStorageFailure(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  const text = String(error ?? '').trim()
  return text || '未知错误'
}

// 只在没有任何已确认版本的首次故障时读取元数据。已有依据不能靠重新查版本前进。
async function reportWorkspaceReadFailure(error: unknown) {
  if (selectionNeedsRead.value) {
    draftSaveWarning.value = '配置未完整恢复，请重试读取。' + describeStorageFailure(error)
    return
  }
  if (savedDraftRevision === null) {
    const header = await getDefaultCalculatorStorage().readWorkspaceHeader().catch(() => null)
    savedDraftRevision = header?.revision ?? null
    workspaceState.value = header && !header.hasDraft ? 'read-error' : 'unread'
  } else if (!saveCopyOnly.value) {
    workspaceState.value = 'read-error'
  }
  const hint = saveCopyOnly.value
    ? '可在方案库中仅另存副本，不替换未读草稿。'
    : '当前编辑仍保留，可手动保存。'
  draftSaveWarning.value = '工作区读取失败：' + describeStorageFailure(error) + '。已暂停自动保存。' + hint + '请重试读取。'
}

async function ensureWorkspaceCatalog() {
  if (!calculatorBuffStore.skillTargetCatalogReady) await calculatorBuffStore.refreshPresetSkills()
}

// 冷启动和重读也独占工作区，避免先读出的快照覆盖后提交的选择。
async function restoreWorkingState(): Promise<void> {
  if (workspaceBusy) return workspaceIdle
  await runWorkspaceChange(async () => {
    try {
      if (!emptyContent) {
        const initial = captureWorkingDraft()
        if (initial) formalContent = emptyContent = businessContent(initial)
      }
      if (draftReadFailed.value) await ensureWorkspaceCatalog()
      const snapshot = await getDefaultCalculatorStorage().readRestoreSnapshot()
      if (snapshot.isolatedDraftReason) isolatedDraftNotice.value = snapshot.isolatedDraftReason
      await restoreSnapshot(snapshot)
    } catch (error) {
      await reportWorkspaceReadFailure(error)
    }
    if (!selectionNeedsRead.value) void refreshCatalogSnapshot()
    return { ok: !draftReadFailed.value, message: draftSaveWarning.value }
  }, 'restore')
}

async function restoreSnapshot(snapshot: RestoreSnapshot) {
  const { draft, scheme, currentSchemeId, schemeRevision, draftRevision } = snapshot
  let prepared: PreparedWorkspace | undefined
  let baseline: DamageCalcWorkingDraft | null = null
  let sourceIssue = snapshot.sourceReadFailed ? '暂时无法读取草稿来源' : ''
  try {
    if (!calculatorBuffStore.skillTargetCatalogReady) throw new Error('招式目录尚未核实，请重试读取')
    if (draft) {
      prepared = await prepareWorkspaceState(draft)
      if (scheme && draft.loadedSchemeRevision === schemeRevision) {
        // 来源单独核对，正式方案无法应用时不能阻止已通过检查的草稿恢复。
        try {
          baseline = await prepareFormalBaseline(scheme, prepared.entry.panelState.extraGains)
        } catch (error) {
          sourceIssue = '无法核实草稿来源（' + describeStorageFailure(error) + '）'
        }
      }
    } else if (currentSchemeId) {
      if (!scheme) throw new Error('当前方案不可用，请检查方案库')
      prepared = await prepareWorkspaceState(draftFromScheme(scheme))
    } else if (workspaceState.value !== 'opening' || calculatorBuffStore.customSkills.length) {
      prepared = await prepareEmptySchemeState()
    }
  } catch (error) {
    // 已读出但不可应用的草稿版本只供明确替换，不能授权更新当前编辑。
    if (!selectionNeedsRead.value) {
      if (draft) {
        savedDraftRevision = draftRevision
        workspaceState.value = 'unread'
      } else {
        savedDraftRevision ??= draftRevision
        workspaceState.value = 'read-error'
      }
    }
    throw error
  }

  await applyWorkspaceSnapshot(draftRevision, async () => {
    if (!prepared || (!draft && !currentSchemeId)) {
      if (prepared) await applyEmptySchemeState(prepared)
      applyWorkingSelection({ id: '' })
      return
    }
    const id = draft ? (baseline ? draft.loadedSchemeId : '') : currentSchemeId || ''
    await applyWorkingState(prepared, { id, revision: schemeRevision })
    // 已解除身份的草稿仍能提供原版本用于防止覆盖。它不能据此自动选中或回绑来源。
    if (draft?.loadedSchemeId && !baseline) setEditorBasis(draft.loadedSchemeId, draft.loadedSchemeRevision)
  }, draft ? {
    baseline,
    detachedReason: sourceIssue || (snapshot.detached ? '草稿已解除关联'
      : draft.loadedSchemeId && !baseline ? '草稿来源已删除或版本不符' : ''),
  } : undefined)
}

/** 方案要记住的环境筛选 + 勾选快照（草稿另走自己的 envBuff* 字段，不抓 checks） */
function captureSchemeEnvironmentState() {
  return {
    envBuffMode: envBuffMode.value,
    envBuffVersion: envBuffVersion.value,
    envBuffPhaseId: envBuffPhaseId.value,
    envBuffFrontierId: envBuffFrontierId.value,
    envBuffNodeId: envBuffNodeId.value,
    envBuffChecks: captureSchemeEnvironmentBuffChecks(
      multiSlotBuffSelection,
      activeEnvironmentBuffs.value,
    ),
  }
}

/** 采集当前页面为一份方案正文；进入存储前整体深拷贝成独立 plain JSON（含面板 / 抗性 / 技能等级） */
function captureSchemeEntry(fields: {
  id: string
  name: string
  folder: string
  order: number
}, panels = slotPanels): DamageCalcHistoryEntry | null {
  const panelState = captureSchemePanelState()
  if (!panelState) return null
  const entry: DamageCalcHistoryEntry = {
    customSkills: calculatorBuffStore.customSkills,
    id: fields.id,
    name: fields.name,
    savedAt: Date.now(),
    teamSlots: cloneTeamSlots(teamSlots),
    activeSlot: activeSlot.value,
    selectedBangbooId: selectedBangbooId.value,
    bangbooRefine: bangbooRefine.value,
    panelCalcMode: panelCalcMode.value,
    panelState,
    slotPanels: captureSchemeSlotPanels(panels),
    flowVariants: flowArchive.value,
    preparation: flowPreparation.value,
    staggerPhase: staggerPhase.value,
    multiSlotBuffSelection: JSON.parse(JSON.stringify(multiSlotBuffSelection)),
    ...captureSchemeEnvironmentState(),
    folder: fields.folder,
    order: fields.order,
  }
  // Vue 深层响应式值（面板快照、敌人抗性、技能等级等）交给原生 IndexedDB 会 DataCloneError：
  // 在进入存储前按既有业务字段整体转成独立 JSON，不用浅 toRaw。
  return cloneDraftAsPlainJson(entry)
}

async function refreshCatalogSnapshot(strict = false): Promise<void> {
  try {
    catalogSnapshot.value = await readCatalogSnapshot()
  } catch (error) {
    historyMessage.value = `方案目录读取失败：${describeStorageFailure(error)}`
    if (strict) throw error
  }
}

function prepareTheory(result: TheorySelection): ReturnType<PrepareTheory> {
  const { index, agentId, mode } = result
  const originalId = activeHistoryId.value
  const originalDirectory = calculatorBuffStore.skillDirectory
  const original = schemeList.value.find(row => row.id === originalId)
  const folder = original?.folder ?? ''
  const baseName = original?.name || activeAgent.value?.name || '配装'
  const taken = (name: string) => catalogNameConflictType(catalogSnapshot.value, folder, name, 'scheme')
  const proposal = (n: number) => {
    const suffix = ' · ' + theoryModeNames[mode] + (n > 1 ? '(' + n + ')' : '')
    return baseName.slice(0, 40 - suffix.length).trimEnd() + suffix
  }
  let suggestedName = proposal(1)
  for (let n = 2; taken(suggestedName); n++) suggestedName = proposal(n)
  function checkTarget() {
    if (!canEditWorkspace())
      throw new Error('工作区正在切换，请稍后再试。')
    if (originalDirectory !== calculatorBuffStore.skillDirectory || originalId !== activeHistoryId.value || activeSlot.value !== index || teamSlots[index]?.agentId !== agentId)
      throw new Error('当前角色或方案已切换，请重新求解。')
  }
  checkTarget()
  const patch = buildTheoryEquipment(result, slotPanels[agentId])
  const convert = teamSlots[index]?.discBuild?.individual && patch.sources.active === 'affixDerived'
  return {
    folder, suggestedName,
    description: patch.description + (convert ? '逐盘配置将转为汇总词条。' : ''),
    apply() {
      checkTarget()
      Object.assign(teamSlots[index]!, patch.gear)
      slotPanels[agentId] = patch.sources
      skillFlowPanelSource.value = 'config'
      nextTick(() => panelCalcSectionRef.value?.syncLivePanelFromCommitted?.())
    },
    async saveAs(name) {
      checkTarget()
      const snapshot = catalogSnapshot.value
      if (!snapshot) throw new Error('方案目录尚未就绪，请刷新目录后重试。')
      if (taken(name)) throw new Error('同一目录中已有该方案，请换一个名称。')
      // 只修改快照。当前方案标识、草稿及覆盖依据继续指向编辑中的原配置。
      const entry = captureSchemeEntry({ id: '', name, folder, order: Date.now() },
        { ...slotPanels, [agentId]: patch.sources })
      if (!entry) throw new Error('角色面板尚未就绪，请稍后重试。')
      Object.assign(entry.teamSlots[index]!, patch.gear)
      entry.panelState.externalPanel = resetSchemeExcludedPanelFields(resolveActivePanel(patch.sources)!)
      try {
        await createCatalogSchemeV4({
          entry: cloneDraftAsPlainJson(entry), makeCurrent: false,
          expected: catalogExpectedFromSnapshot(snapshot),
          expectedFolderRevisions: [{ path: folder, revision: snapshot.folderRevisions[folder] ?? 0 }],
        })
      } catch (error) {
        if (error instanceof StorageVersionConflictError || error instanceof CalculatorV4WriteRejectedError) {
          await refreshCatalogSnapshot()
        }
        if (taken(name) || (error instanceof CalculatorV4WriteRejectedError && error.reason === 'location-conflict'))
          throw new Error('同一目录中已有该方案，请换一个名称。')
        if (error instanceof StorageVersionConflictError)
          throw new Error('方案目录已变化，请确认保存位置后重试。')
        if (error instanceof CalculatorV4WriteRejectedError && error.reason === 'target-folder-missing')
          throw new Error('原目录已移走或删除，请关闭弹窗并重新选择另存。')
        if (/QuotaExceededError/i.test(String(error)))
          throw new Error('浏览器存储空间不足，未保存。请备份方案并腾出空间后重试。')
        throw new Error('另存失败，' + describeStorageFailure(error))
      }
      const refreshed = await refreshCatalogSnapshot(true).then(() => true, () => false)
      return refreshed ? '已另存「' + name + '」，当前配置未改变' : '已另存，请在方案库刷新目录'
    },
  }
}

async function saveHistoryEntry(payload: {
  name: string
  folder: string
  expectedFolderRevision: number
  expected: ExpectedStorageVersions
}): Promise<SchemeSaveOutcome> {
  return runWorkspaceChange(async () => {
    // 捕获用户确认时的页面内容；等方案事务成功后才改当前项与提示。
    const folder = payload.folder?.trim() || ''
    const name = payload.name.trim()
    if (!name) return { ok: false, message: '请先输入方案命名' }
    // 同名保护：「保存为新方案」只新建；覆盖走方案卡片上的「覆盖此方案」。
    if (schemeList.value.some((item) => item.folder === folder && item.name === name)) {
      const message = `已存在同名方案「${name}」；覆盖请点击该方案上的「覆盖此方案」按钮`
      historyMessage.value = message
      return { ok: false, message }
    }
    const v4Entry = captureSchemeEntry({ id: '', name, folder, order: Date.now() })
    if (!v4Entry) {
      const message = '保存失败：当前页面面板尚未就绪，请稍后重试'
      historyMessage.value = message
      return { ok: false, message }
    }
    const copyOnly = saveCopyOnly.value
    const draft = copyOnly ? null : captureWorkingDraft()
    try {
      const result = await createCatalogSchemeV4({
        entry: v4Entry,
        expected: payload.expected,
        expectedFolderRevisions: [{ path: folder, revision: payload.expectedFolderRevision }],
        ...(copyOnly ? { makeCurrent: false } : { makeCurrent: true, expectedDraftRevision: confirmedWorkspaceRevision() }),
      })
      if (!copyOnly) acceptSavedScheme(result, draft)
      const refreshed = await refreshCatalogSnapshot(true).then(() => true, () => false)
      const saved = copyOnly ? `已另存副本「${name}」，原选中项和草稿未改变。` : `已保存「${name}」${folder ? `（${folder}）` : ''}`
      const message = refreshed ? saved : saved + '目录刷新失败，请点「刷新目录」'
      historyMessage.value = message
      return { ok: true, message }
    } catch (error) {
      if (error instanceof StorageVersionConflictError ||
        (error instanceof CalculatorV4WriteRejectedError && error.reason === 'target-folder-missing')) {
        await refreshCatalogSnapshot()
      }
      const message =
        error instanceof CalculatorV4WriteRejectedError && error.reason === 'location-conflict'
          ? `已存在同名方案「${name}」；覆盖请点击该方案上的「覆盖此方案」按钮`
          : `保存失败：${describeStorageFailure(error)}`
      historyMessage.value = message
      return { ok: false, message }
    }
  })
}

async function loadHistoryEntryV4(
  id: string,
  storage: ReturnType<typeof getDefaultCalculatorStorage>,
  generation: number,
  discardRevision?: number,
): Promise<SchemeSaveOutcome> {
  try {
    if (generation !== schemeLoadGeneration) return { ok: false, message: '已取消加载' }
    const record = await readCatalogScheme(id, storage)
    if (generation !== schemeLoadGeneration) return { ok: false, message: '已取消加载' }
    if (!record) {
      await refreshCatalogSnapshot()
      const isolated = catalogSnapshot.value?.quarantinedSchemes.some(
        (item) => item.source === 'storage' && item.sourceKey === id,
      )
      const message = isolated
        ? '此方案已隔离（损坏），可在方案库中导出追溯文件'
        : '加载失败：方案不存在或已被删除'
      historyMessage.value = message
      return { ok: false, message }
    }
    if (discardRevision !== undefined && discardRevision !== record.revision) {
      return { ok: false, message: '正式方案版本已变化，请先另存编辑，再重新加载。' }
    }
    const prepared = await prepareWorkspaceState(draftFromScheme(record.entry))
    if (generation !== schemeLoadGeneration) return { ok: false, message: '已取消加载' }
    const selection = await storage.selectSchemeV4({
      schemeId: id,
      expectedSchemeRevision: record.revision,
      expectedDraftRevision: confirmedWorkspaceRevision(),
    })
    await applyWorkspaceSnapshot(selection.draftRevision, () =>
      applyWorkingState(prepared, { id, revision: record.revision }))
    const message = `已加载「${record.entry.name}」`
    if (generation === schemeLoadGeneration) historyMessage.value = message
    void nextTick(() => {
      if (generation === schemeLoadGeneration && envSchemeNotice.value) {
        historyMessage.value = `已加载「${record.entry.name}」 · ${envSchemeNotice.value}`
      }
    })
    return { ok: true, message }
  } catch (error) {
    const message = `加载失败：${describeStorageFailure(error)}`
    historyMessage.value = message
    return { ok: false, message }
  } finally {
    if (generation === schemeLoadGeneration) {
      void refreshCatalogSnapshot()
    }
  }
}

/** 加载方案：读一份 IDB 正文，事务提交后应用；序号防快速切换 */
async function loadHistoryEntry(id: string, discardRevision?: number): Promise<SchemeSaveOutcome> {
  const generation = ++schemeLoadGeneration
  const storage = getDefaultCalculatorStorage()
  const next = schemeLoadV4Chain.then(() => runWorkspaceChange(() => loadHistoryEntryV4(id, storage, generation, discardRevision), 'replace'))
  // 上一笔应用或恢复面板并提交之前，下一笔不能抓取中间态。
  schemeLoadV4Chain = next.then(() => {}, () => {})
  return next
}

/** 用当前页面配置覆盖指定方案（保留其 id / 名称 / 目录） */
async function overwriteHistoryEntry(id: string, expectedSchemeRevision?: number, expected?: ExpectedStorageVersions): Promise<SchemeSaveOutcome> {
  return runWorkspaceChange(async () => {
    if (saveCopyOnly.value) return { ok: false, message: '有未读草稿，请仅另存副本或重试读取。' }
    const existing = schemeList.value.find((item) => item.id === id)
    if (!existing) {
      const message = '覆盖失败：方案不存在或已被删除'
      historyMessage.value = message
      return { ok: false, message }
    }
    // 卡片点击时冻结的 revision 优先；没有冻结值时退回当前展示快照，不能先读最新版本再覆盖。
    const revision = expectedSchemeRevision ?? catalogSnapshot.value?.schemeRevisions[id] ?? 0
    const candidate = captureSchemeEntry({
      id,
      name: existing.name,
      folder: existing.folder,
      order: existing.order,
    })
    if (!candidate) {
      const message = '覆盖失败：当前页面面板尚未就绪，请稍后重试'
      historyMessage.value = message
      return { ok: false, message }
    }
    const draft = captureWorkingDraft()
    const draftRevision = confirmedWorkspaceRevision()
    try {
      const result = await overwriteCatalogSchemeV4({
        schemeId: id,
        expected,
        entry: candidate,
        expectedSchemeRevision: revision,
        ...(editorBasis?.id === id ? { expectedEditingSourceRevision: editorBasis.revision } : {}),
        makeCurrent: true,
        expectedDraftRevision: draftRevision,
      })
      acceptSavedScheme(result, draft)
      const refreshed = await refreshCatalogSnapshot(true).then(() => true, () => false)
      const message = !refreshed ? '已保存，但目录刷新失败，请点「刷新目录」'
        : props.arcade ? `已更新「${existing.name}」` : `已用当前配置覆盖「${existing.name}」`
      historyMessage.value = message
      return { ok: true, message }
    } catch (error) {
      if (error instanceof CalculatorV4WriteRejectedError && error.reason === 'scheme-missing') {
        await refreshCatalogSnapshot()
        const message = `「${existing.name}」已不在方案库中，本次编辑仍保留在当前页面。`
        historyMessage.value = message
        return { ok: false, message }
      }
      const message = error instanceof StorageVersionConflictError
        ? '存档已变化，未覆盖。请先保留编辑副本，再重新加载目标方案。'
        : '保存失败：' + describeStorageFailure(error)
      historyMessage.value = message
      return { ok: false, message }
    }
  })
}

/** 导入和取用时只传官方预设，目标方案自带自建定义 */
function presetsForPack() {
  if (!calculatorBuffStore.skillTargetCatalogReady) throw new Error('招式目录尚未核实，请重新加载后再导入')
  return { presetSkills: calculatorBuffStore.presetSkills }
}

/** 页面所见版本：目录快照版本 + 最近一次成功落盘的草稿版本 */
function pageSeenPackExpected(replace = true): ExpectedStorageVersions {
  const expected: ExpectedStorageVersions = {}
  if (catalogSnapshot.value) expected.storeRevision = catalogSnapshot.value.storeRevision
  if (replace) expected.draftRevision = confirmedWorkspaceRevision()
  return expected
}

function defaultEnemyInput(): DamageEnemyInput {
  return createDefaultDamageEnemyInput()
}

/**
 * 方案边界内的空白面板：队伍/面板/额外 Buff/准备流程/敌方。
 * 不含方案库、自建招式、流程伤害记录、公式开关；环境筛选（危局/防卫/临界）不在这份面板快照里，
 * 而是与勾选快照一起挂在方案条目上（`envBuff*` / `envBuffChecks`）。
 */
function emptySchemePanelState(): DamageCalcSchemePanelSnapshot {
  return {
    externalPanel: resetSchemeExcludedPanelFields(createDefaultExternalPanel()),
    skillTalentLevelsByAgent: {},
    extraGains: [],
    enemyInput: defaultEnemyInput(),
  }
}

function prepareEmptySchemeState() {
  return prepareWorkspaceState({
    customSkills: [],
    teamSlots: [],
    activeSlot: 0,
    selectedBangbooId: 'none',
    bangbooRefine: 1,
    panelCalcMode: 'panel',
    slotPanels: {},
    slots: emptyFlowSlots(),
    staggerPhase: 'stagger',
    multiSlotBuffSelection: createEmptyMultiSlotBuffSelection(),
    panelState: emptySchemePanelState(),
  })
}

async function applyEmptySchemeState(prepared: PreparedWorkspace) {
  await applyWorkingState(prepared)
  for (const key of Object.keys(skillTalentLevelsByAgent)) delete skillTalentLevelsByAgent[key]
  extraGains.value = []
  enemyInput.value = defaultEnemyInput()
}

/** 页面、面板和增益全部就绪后才确认身份与比较依据。重放失败后不能把半份配置存回方案。 */
async function applyWorkspaceSnapshot(
  revision: number | null,
  apply: () => Promise<void>,
  restored?: { baseline: DamageCalcWorkingDraft | null; detachedReason: string },
) {
  try {
    await apply()
    await nextTick()
    const current = captureWorkingDraft()
    if (!current?.panelState) throw new Error('面板尚未就绪')
    acceptWorkspaceRevision(revision)
    if (restored) {
      lastPersistedDraft = current
      markFormalContent(restored.baseline)
      sourceRemoved = Boolean(restored.detachedReason)
      updateEditStatus(current)
      recoveryNotice.value = sourceRemoved ? restored.detachedReason + '，已保留独立编辑，请另存。'
        : hasUnsavedChanges.value ? '已恢复上次未保存的编辑' : ''
    } else {
      markFormalContent(current)
      if (!activeHistoryId.value) emptyContent = formalContent
    }
  } catch (error) {
    applyWorkingSelection({ id: '' })
    workspaceState.value = 'incomplete'
    lastPersistedDraft = null
    recoveryNotice.value = ''
    draftSaveWarning.value = '配置未完整恢复，已暂停编辑和保存，请重试读取。' + describeStorageFailure(error)
    throw error
  }
}

async function resetPageSchemeConfig(): Promise<SchemeSaveOutcome> {
  return runWorkspaceChange(async () => {
    const prepared = await prepareEmptySchemeState()
    const result = await selectCatalogSchemeV4({
      schemeId: null,
      expectedDraftRevision: confirmedWorkspaceRevision(),
    })
    await applyWorkspaceSnapshot(result.draftRevision, async () => {
      await applyEmptySchemeState(prepared)
      applyWorkingSelection({ id: '' })
    })
    void refreshCatalogSnapshot()
    return { ok: true, message: '已清空当前页面配置' }
  }, 'replace')
}

/** 已提交的替换/预设只重读原子快照；不会再次写入，也不会把较新的草稿改回预设。 */
async function restoreCommittedSchemePack(): Promise<SchemePackOutcome> {
  const committed = committedSchemePack.value
  if (!committed || committedSchemePackBusy.value) return { ok: false, message: '没有可恢复的导入，或正在读取' }
  committedSchemePackBusy.value = true
  const { outcome, restoreTarget } = committed
  const report = outcome.report
  try {
    await refreshCatalogSnapshot(true)
    if (restoreTarget) {
      await ensureWorkspaceCatalog()
      const live = await getDefaultCalculatorStorage().readRestoreSnapshot()
      if (report.committedDraftRevision !== live.draftRevision) {
        throw new Error('工作区已变化，请刷新页面重新核对，未覆盖当前存档')
      }
      if (live.draft || live.isolatedDraftReason || (live.currentSchemeId || '') !== (report.loadedId || '')) {
        throw new Error('当前存档与已提交的选择不同，请刷新后检查')
      }
      await restoreSnapshot(live)
    }
    committedSchemePack.value = null
    packReadError.value = ''
    if (restoreTarget) resumeDraftWrites()
    historyMessage.value = restoreTarget ? '' : '已合并导入 ' + report.added + ' 个方案'
    return outcome
  } catch (error) {
    const message = '存档已更新，页面恢复失败：' + describeStorageFailure(error) + (restoreTarget ? '。自动保存已暂停，' : '。') + '请重试读取，不需要再次导入。'
    packReadError.value = message
    historyMessage.value = message
    return { ok: false, message, kind: outcome.kind }
  } finally {
    committedSchemePackBusy.value = false
  }
}

/** 提交和页面恢复分开；已落盘的操作不能因后续读失败而再提交。 */
async function executeSchemePackAction(
  action: SchemePackAction,
  expectedOverride?: ExpectedStorageVersions,
): Promise<SchemePackOutcome> {
  if (committedSchemePack.value) {
    return { ok: false, message: '上次存档已更新，请先重试读取', kind: action.kind }
  }
  const replacesWorkspace = action.kind === 'shared' || action.mode !== 'merge'
  const commit = () => commitSchemePackAction(action, expectedOverride ?? pageSeenPackExpected(replacesWorkspace))
  return replacesWorkspace ? runWorkspaceChange(commit, 'replace') : commit()
}

async function commitSchemePackAction(
  action: SchemePackAction,
  expected: ExpectedStorageVersions,
): Promise<SchemePackOutcome> {
  try {
    if (action.kind === 'import') {
      const report = await importDamageCalcHistoryIntoStorage(action.json ?? '', {
        mode: action.mode,
        ...presetsForPack(),
        expected,
      })
      if (report.errors.length) {
        if (report.quarantinedCount) await refreshCatalogSnapshot()
        return { ok: false, report, kind: 'import', message: report.errors.join('；') }
      }
      committedSchemePack.value = { outcome: { ok: true, report, kind: 'import' }, restoreTarget: action.mode !== 'merge' }
    } else {
      const report = await useSharedSchemeIntoStorage(action.preset as SharedSchemeDoc, {
        ...presetsForPack(),
        expected,
      })
      const outcome = {
        ok: !report.errors.length,
        report,
        reusedExisting: report.reusedExisting,
        sharedPresetName: action.preset?.name,
        kind: 'shared' as const,
      }
      if (report.errors.length) {
        return { ...outcome, message: report.errors.join('；') }
      }
      committedSchemePack.value = { outcome, restoreTarget: true }
    }
  } catch (error) {
    if (error instanceof StorageVersionConflictError) {
      return { ok: false, message: '存档已变化，请刷新目录，重新选择并核对导入内容。', kind: action.kind }
    }
    const message = '导入失败：' + describeStorageFailure(error)
    historyMessage.value = message
    return { ok: false, message, kind: action.kind }
  }
  return restoreCommittedSchemePack()
}
/** 本机文件合并 / 覆盖：由父页面统一协调草稿、版本与目标方案恢复 */
async function previewImport(json:string, mode:SchemePackImportMode) {
  if (mode !== 'merge') await waitForDraftWrites()
  return previewSchemeImport(json, { ...presetsForPack(), mode, expected: pageSeenPackExpected(mode !== 'merge') })
}

function importSchemePack(request: {
  expected: ExpectedStorageVersions
  json: string
  mode: SchemePackImportMode
}): Promise<SchemePackOutcome> {
  return executeSchemePackAction({
    kind: 'import',
    json: request.json,
    mode: request.mode,
  }, request.expected)
}

/** 使用共用方案：数据层一次提交选中项与标记，页面只负责应用与刷新 */
function useSharedSchemePreset(preset: SharedSchemeDoc): Promise<SchemePackOutcome> {
  return executeSchemePackAction({ kind: 'shared', preset })
}

watch(
  [
    teamSlots,
    skillTalentLevelsByAgent,
    flowArchive,
    () => calculatorBuffStore.customSkills,
    flowPreparation,
    activeSlot,
    selectedBangbooId,
    bangbooRefine,
    panelCalcMode,
    staggerPhase,
    extraGains,
    enemyInput,
    slotPanels,
    multiSlotBuffSelection,
    // 环境筛选（危局 / 防卫 / 临界）也在草稿里，别只等 pagehide / 失活才落盘
    envBuffMode,
    envBuffVersion,
    envBuffPhaseId,
    envBuffFrontierId,
    envBuffNodeId,
  ],
  schedulePersistWorkingDraft,
  { deep: true },
)

const props = defineProps<{ arcade?: boolean; light?: boolean }>()
const emit = defineEmits<{ classic: [] }>()
const workspaceSection = ref<CalculatorSection>('stat')
// 首次查阅时再挂载。保留 DOM，让目录和结果表各自保留滚动位置。
const hasOpenedReference = ref(false)
const workspaceScroll = ref<HTMLElement | null>(null)
// 1E 中由怪物决定场地。只有用户主动应用时才替换环境，不在打开页面时改写旧方案。
const linkedTarget = computed(() => {
  const link = enemyInput.value.battleTarget
  if (!link || enemyInput.value.bossSource !== 'boss_record' || link.mode !== envBuffMode.value ||
    link.periodId !== envBuffPhaseId.value || link.frontierId !== envBuffFrontierId.value) return null
  const targets = link.mode === 'crisis' && selectedCrisisPhase.value
    ? crisisTargets(selectedCrisisPhase.value)
    : link.mode === 'defense' && selectedDefenseSeason.value
      ? defenseTargets(selectedDefenseSeason.value, link.frontierId) : []
  const target = targets.find(t => t.key === link.key && t.record.boss_name === enemyInput.value.bossName)
  if (!target) return null
  const choice = selectedCrisisPhase.value && link.mode === 'crisis'
    ? crisisChoices(selectedCrisisPhase.value).find(item => item && item.recordId === link.choiceId)
    : null
  return { target, choice, sources: new Set([target.field?.sourceKey, choice?.sourceKey].filter(Boolean)) }
})

const enabledEnvironment = computed(() => {
  const checks = captureSchemeEnvironmentBuffChecks(multiSlotBuffSelection, activeEnvironmentBuffs.value)
  const enabled = new Set([checks.team, ...Object.values(checks.bySlot)]
    .flat().filter(card => card.effects.some(item => item.enabled)).map(card => card.sourceKey))
  return activeEnvironmentBuffs.value.filter(entry => enabled.has(entry.sourceKey))
})

const battleContext = computed<BattleContext>(() => {
  const linked = linkedTarget.value
  const period = envPhaseOptions.value.find(p => p.id === envBuffPhaseId.value)
  const mode = envBuffMode.value
  const legacy = enabledEnvironment.value
  const field = linked?.target.field
  const choices = legacy.filter(e => e.kind === 'crisis')
  const choiceId = linked?.choice?.recordId ?? (choices.length === 1 ? Number(choices[0]?.id) : undefined)
  const description = linked
    ? [field?.name, linked.choice?.name].filter(Boolean).join(' + ')
    : legacy.map(e => e.name).join(' + ')
  const location = period ? [mode === 'crisis' ? '危局' : mode === 'defense' ? '防卫战' : '临界',
    period.label, linked?.target.label].filter(Boolean).join(' · ')
    : enemyInput.value.bossName
      ? (enemyInput.value.bossSource === 'manual' ? '参数已自定义' : '基础怪物')
      : '自定义怪物'
  let warning = envSchemeNotice.value
  if (!warning) {
    if (linked && (!field?.ready || (mode === 'crisis' && !linked.choice?.ready))) warning = '部分效果待录入'
    else if (enemyInput.value.battleTarget && !linked) warning = '当前期数或目标不可用，请重新选择'
    else if (!linked && mode !== 'none') warning = '沿用已有配置 · ' + location
  }
  return {
    crisis: crisisPhases.value, defense: defenseSeasons.value, enemy: enemyInput.value, mode,
    periodId: envBuffPhaseId.value, frontierId: envBuffFrontierId.value, description: description || '无场地增益',
    choiceId, location, warning, error: envBuffLoadError.value,
  }
})

/** 换人预览和确认共用。选择了关联目标时由目标指定场地，其余只联动已选的效果块。 */
function syncTeamEnvironment(team: TeamSlot[], selections: MultiSlotBuffSelection) {
  if (!activeEnvironmentBuffs.value.length) return
  const linked = props.arcade ? linkedTarget.value : null
  for (const index of team.keys()) {
    // 离队槽位也要撤销自动启用的自身效果，手动配置仍由同步入口保留。
    if (!linked && !team[index]?.agentId && !selections.bySlot[index]) continue
    const effects = collectAllBuffEffects(buildBuffCollectContext(index, team))
      .filter(item => isEnvironmentBuffSourceKey(item.sourceKey))
    if (!linked) {
      syncTeamProfessionAutoEnabled(selections, index, effects, team, agents.value)
      continue
    }
    for (const { sourceKey, effect } of effects) {
      const enabled = linked.sources.has(sourceKey) && resolveEnvironmentBlockItemEnabled(effect, team, agents.value)
      syncEnvironmentEffectEnabled(selections, index, effect, enabled, team)
    }
  }
}

async function applyBattleTarget(selection: BattleSelection) {
  if (applyingTarget || restoringWorkingState) return
  applyingTarget = true
  try {
    envSchemeNotice.value = ''
    envBuffMode.value = selection.mode
    envBuffPhaseId.value = selection.periodId
    envBuffFrontierId.value = selection.frontierId
    envBuffVersion.value = selection.version
    envBuffNodeId.value = ''
    enemyInput.value = normalizeDamageEnemyInput(selection.enemy)
    clearEnvironmentBuffSelections()
    syncTeamEnvironment(teamSlots, multiSlotBuffSelection)
    await nextTick()
  } finally {
    applyingTarget = false
  }
}

const conditionFlow = ref(false)
const conditionRow = ref<string>()
const flowBuffOverlay = ref(false)
function openFlowBuffs(rowKey?: string) {
  conditionRow.value = rowKey
  flowBuffOverlay.value = true
}
function closeFlowBuffs() {
  conditionRow.value = undefined
  flowBuffOverlay.value = false
}
function viewDefaultEffect(id: string) {
  if (flowBuffOverlay.value) navigateWorkspace('enemy')
  conditionRow.value = undefined
  if (!id || collectedEffectsForPicker.value.some(e => e.effect.id === id)) return
  const match = buffPickerSlotOptions.value.find(o => buffEffectsByMainSlot.value[o.index]?.some(e => e.effect.id === id))
  if (match) buffPickerViewSlotIndex.value = match.index
}

function scrollWorkspaceToTop() {
  if (workspaceScroll.value) workspaceScroll.value.scrollTop = 0
}

function navigateWorkspace(section: CalculatorSection) {
  if (flowBuffOverlay.value) closeFlowBuffs()
  workspaceSection.value = section
  if (section === 'book') hasOpenedReference.value = true
  if (section === 'flow') skillFlowSectionRef.value?.expand()
  void nextTick(scrollWorkspaceToTop)
}

const workspace = computed<CalculatorWorkspace | undefined>(() => props.arcade ? {
  section: workspaceSection.value,
  schemeId: activeHistoryId.value,
  flowId: currentFlow.value?.id ?? '',
  flows: comparisonFlows.value,
  switching: flowSwitching.value,
  notice: flowSwitchNotice.value,
  selectFlow: switchFlow,
  openLibrary: openSchemeLibrary,
  navigate: navigateWorkspace,
  scrollTop: scrollWorkspaceToTop,
} : undefined)

const pageRootRef = ref<HTMLElement | null>(null)
const skillFlowSectionRef = ref<InstanceType<typeof SkillFlowSection> | null>(null)
const historySectionRef = ref<InstanceType<typeof DamageCalcHistorySection> | null>(null)

/**
 * 顶部准备区的 DOM。只用来量高度 —— 收起/展开、窄屏换行、顶部提示条出现都会改它，
 * 所以交给 ResizeObserver 维护一份缓存值，滚动时只读缓存，不在滚动里读布局。
 */
const topAreaRef = ref<HTMLElement | null>(null)
const topAreaHeight = ref(0)
/** 导航落地时顶栏下方再留的间隙（px） */
const NAV_SCROLL_GAP = 10
/** 距离超过这么多屏就直接瞬移，短距离仍平滑 */
const NAV_INSTANT_SCREEN_RATIO = 1.6
/** 连点导航时只认最后一次 */
let navScrollToken = 0
let topAreaObserver: ResizeObserver | null = null

/**
 * 导航滚动到区块：
 * - 顶栏高度取 ResizeObserver 维护的缓存值（顶栏收起/展开、换行、提示条都不会算错）；
 * - 跳跃距离超过 1.6 屏（或系统开了"减少动态效果"）直接瞬移，短距离仍平滑；
 * - 瞬移落地给目标区块闪一下淡金描边，避免"跳完不知道落在哪"；
 * - 目标已经整块露在可视区里就不动（连点同一项不会跳）。
 */
async function scrollToSection(sectionId: DamageCalcSectionId) {
  if (props.arcade) {
    if (sectionId === 'damage-calc-history') {
      openSchemeLibrary()
      return
    }
    const sections: Record<Exclude<DamageCalcSectionId, 'damage-calc-history'>, CalculatorSection> = {
      'damage-team': 'team',
      'damage-bangboo': 'team',
      'damage-combat-buff': 'enemy',
      'damage-enemy': 'enemy',
      'skill-flow': 'flow',
      'flow-records': 'stat',
      'damage-panel': 'gear',
    }
    navigateWorkspace(sections[sectionId])
    await nextTick()
    if (sectionId === 'damage-bangboo' || sectionId === 'damage-enemy') {
      pageRootRef.value?.querySelector(`#${sectionId}`)?.scrollIntoView({ block: 'nearest' })
    }
    return
  }
  const token = ++navScrollToken
  await nextTick()
  // 「面板导入 / 词条导入」入口已永久删除（2026-09-12，见 damageCalcNav.ts）；
  // 「配装分析」区块即锚点本身（#damage-panel），无映射。
  // 流程区内还有「伤害记录」锚点（其下含「当前流程」）：要先展开流程区，
  // 展开后目标位置下移 —— 必须等这一帧之后再算位置
  if (sectionId === 'skill-flow' || sectionId === 'flow-records') {
    skillFlowSectionRef.value?.expand()
    await nextTick()
  }
  if (token !== navScrollToken) return

  const target = pageRootRef.value?.querySelector<HTMLElement>(`#${sectionId}`)
  const scroller = resolveScrollContainer()
  if (!target || !scroller) return

  // 缓存值还没建好（首帧）时现场量一次兜底，正常路径不会走到这里
  const offset =
    (topAreaHeight.value || topAreaRef.value?.getBoundingClientRect().height || 0) + NAV_SCROLL_GAP
  const scrollerRect = scroller.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

  const plan = planNavScroll({
    scrollTop: scroller.scrollTop,
    containerHeight: scroller.clientHeight,
    containerTop: scrollerRect.top,
    targetTop: targetRect.top,
    targetBottom: targetRect.bottom,
    targetHeight: targetRect.height,
    offset,
    instantScreenRatio: NAV_INSTANT_SCREEN_RATIO,
    reduceMotion,
  })
  if (plan.action === 'skip') return

  scroller.scrollTo({ top: plan.top, behavior: plan.behavior })
  if (plan.instant) flashSection(target)
}

/**
 * 顶部准备区（三个角色槽位 + 详情条 + 方案库/清空）整体收起。
 * 收起后这一段只剩右下角一颗「展开」按钮，把竖向空间让给下面的计算区；
 * 状态只记本机 localStorage，不进方案数据，也不影响任何计算口径。
 */
const TOP_AREA_COLLAPSED_KEY = 'zzz-hp-team-slot-editor-collapsed'

function readTopAreaCollapsed() {
  try {
    return localStorage.getItem(TOP_AREA_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

const topAreaCollapsed = ref(readTopAreaCollapsed())

function toggleTopArea() {
  topAreaCollapsed.value = !topAreaCollapsed.value
  try {
    localStorage.setItem(TOP_AREA_COLLAPSED_KEY, topAreaCollapsed.value ? '1' : '0')
  } catch {
    // localStorage 不可用时只影响下次进页面的默认状态
  }
}

function openSchemeLibrary() {
  historySectionRef.value?.openModal()
}

async function discardWorkspaceChanges(): Promise<SchemeSaveOutcome> {
  if (!activeHistoryId.value) return resetPageSchemeConfig()
  if (!editorBasis || editorBasis.id !== activeHistoryId.value) return { ok: false, message: '方案来源无法核实，请先另存。' }
  return loadHistoryEntry(activeHistoryId.value, editorBasis.revision)
}

function confirmDiscard() {
  const id = activeHistoryId.value
  historySectionRef.value?.confirmAlways({
    title: '放弃修改',
    message: saveCopyOnly.value ? '确认放弃当前修改和未读草稿？'
      : id ? `放弃未保存的修改，重新加载「${currentSchemeName.value || id}」？`
      : (sourceRemoved ? '原方案已删除或不可用，取消后可另存。' : '') + '放弃修改并回到空白配置？',
    danger: true,
    confirmText: '放弃修改',
  }, async () => {
    if (id !== activeHistoryId.value) return
    const result = await discardWorkspaceChanges()
    if (!result.ok) showWorkspaceNotice(result.message || '放弃失败，当前编辑仍保留。')
  })
}

function clearCurrentScheme() {
  historySectionRef.value?.clearLoadedScheme()
}

function onClearLoadedScheme(): Promise<SchemeSaveOutcome> {
  return resetPageSchemeConfig()
}

function onCatalogItemsDeleted(ids: readonly string[], unlink?: CatalogDraftUnlink) {
  // 删除事务也可能只解绑存储中的草稿。只推进确实承接本页已知版本的那一笔。
  if (unlink && ids.includes(unlink.schemeId) && savedDraftRevision === unlink.previousDraftRevision) {
    savedDraftRevision = unlink.draftRevision
  }
  const id = activeHistoryId.value
  if (!id || !ids.includes(id)) return
  unlinkWorkspace()
  if (lastPersistedDraft?.loadedSchemeId === id) {
    lastPersistedDraft = { ...lastPersistedDraft, loadedSchemeId: '' }
    delete lastPersistedDraft.loadedSchemeRevision
  }
  cancelPendingDraftSaves()
  clearDraftSaveTimer()
  schedulePersistWorkingDraft()
}

/**
 * 页面真正的滚动容器：外层 `.calculator-page` 是 `100vh + overflow:hidden`，
 * 滚动发生在里面那块 `.content`（`overflow-y:auto`）上，所以不能用 window 的滚动量。
 */
function resolveScrollContainer(): HTMLElement | null {
  const root = pageRootRef.value
  if (!root) return null
  let node: HTMLElement | null = root.parentElement
  while (node) {
    const overflowY = getComputedStyle(node).overflowY
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
      return node
    }
    node = node.parentElement
  }
  const doc = document.scrollingElement
  return doc instanceof HTMLElement ? doc : null
}

/** 瞬移落地提示：给目标区块一圈淡金描边（outline 不参与布局，不会引起重排） */
function flashSection(target: HTMLElement) {
  target.classList.remove('nav-landed')
  void target.offsetWidth
  target.classList.add('nav-landed')
  window.setTimeout(() => target.classList.remove('nav-landed'), 1000)
}

/** 顶栏高度变化时写入缓存，同时供 CSS 的 `scroll-margin-top` 使用 */
function syncTopAreaHeight(height: number) {
  const rounded = Math.max(0, Math.round(height))
  topAreaHeight.value = rounded
  pageRootRef.value?.style.setProperty('--top-area-h', `${rounded}px`)
}

function observeTopArea(el: HTMLElement | null) {
  topAreaObserver?.disconnect()
  topAreaObserver = null
  if (!el) {
    syncTopAreaHeight(0)
    return
  }
  syncTopAreaHeight(el.getBoundingClientRect().height)
  if (typeof ResizeObserver === 'undefined') return
  topAreaObserver = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1]
    const blockSize = entry?.borderBoxSize?.[0]?.blockSize
    syncTopAreaHeight(blockSize ?? el.getBoundingClientRect().height)
  })
  topAreaObserver.observe(el)
}

watch(topAreaRef, (el) => observeTopArea(el), { flush: 'post' })

defineExpose({ scrollToSection, notifyWorkspaceLeave })
</script>

<template>
  <div ref="pageRootRef" class="damage-page" :inert="replacingWorkspace">
    <div v-if="recoveryNotice" class="draft-save-warning" role="status">
      {{ recoveryNotice }}
      <button type="button" class="draft-save-retry" @click="recoveryNotice = ''">知道了</button>
    </div>
    <div v-if="isolatedDraftNotice" class="draft-save-warning" role="alert">
      <span>工作草稿已隔离（{{ isolatedDraftNotice }}）。可在方案库「已隔离（损坏）」中导出原件。</span>
      <button type="button" class="draft-save-retry" @click="isolatedDraftNotice = ''">知道了</button>
    </div>
    <div v-if="draftSaveWarning && !committedSchemePack?.restoreTarget" class="draft-save-warning" role="alert">
      <span>{{ draftSaveWarning }}</span>
      <button
        v-if="draftReadFailed"
        type="button"
        class="draft-save-retry"
        @click="retryPersistWorkingDraft"
      >
        重试读取
      </button>
      <button v-else type="button" class="draft-save-retry" @click="retryPersistWorkingDraft">
        重试保存
      </button>
    </div>
    <div v-if="packReadError" class="draft-save-warning" role="status">
      <span>{{ packReadError }}</span>
      <button class="draft-save-retry" type="button" :disabled="committedSchemePackBusy" @click="restoreCommittedSchemePack">重试读取</button>
    </div>
    <div style="display: contents" :inert="selectionNeedsRead || !!committedSchemePack?.restoreTarget">
    <div ref="topAreaRef" class="team-slot-sticky" :class="{ 'is-folded': topAreaCollapsed }">
      <RouterLink v-if="arcade" class="arcade-brand" to="/" title="返回首页">
        <strong>HP</strong><span>角色计算器</span>
      </RouterLink>
      <div v-if="arcade && topAreaCollapsed" class="arcade-fold-summary">
        {{ currentSchemeName || '未保存方案' }}　/　{{ activeAgent?.name || '未选择角色' }}
      </div>
      <TeamSlotSwitcher
        v-if="!topAreaCollapsed"
        :arcade="arcade"
        :team-slots="teamSlots"
        :agents="agents"
        :wengines="wengines"
        :drive-discs="driveDiscs"
        :active-index="activeSlot"
        :panel-previews="stickySlotPanelPreviews"
        :panel-source-kinds="slotPanelSourceKinds"
        :convert-slot-indexes="convertSlotIndexes"
        @select="selectSlot"
        @import="openTeamPresetPicker"
        @clear="requestSlotRemoval"
      >
        <template v-if="arcade" #after-actions>
          <button type="button" class="scheme-clear-btn" title="清空当前页面的全部配置，保留方案库存档"
            @click="clearCurrentScheme">清空全部配置</button>
        </template>
      </TeamSlotSwitcher>
      <div class="scheme-lib-actions">
        <template v-if="!topAreaCollapsed">
          <button type="button" :class="[arcade ? 'arc-btn' : 'scheme-lib-btn', 'scheme-quick-btn', { 'save-pending': hasUnsavedChanges }]"
            :title="hasUnsavedChanges ? '有未保存的修改' : historySectionRef?.quickSaveTitle"
            :disabled="!catalogSnapshot || historySectionRef?.saving"
            @click="historySectionRef?.saveActiveScheme()">
            {{ hasUnsavedChanges ? '● ' : '' }}{{ saveCopyOnly ? '仅另存副本' : activeHistoryId ? '更新方案' : '保存方案' }}
          </button>
          <button type="button" class="scheme-fold-btn" :disabled="!hasUnsavedChanges" @click="confirmDiscard">放弃修改</button>
          <button type="button" class="scheme-lib-btn" @click="openSchemeLibrary">方案库</button>
          <button
            v-if="!arcade"
            type="button"
            class="scheme-clear-btn"
            title="清空当前页面配置，不删除方案库里的存档"
            @click="clearCurrentScheme"
          >
            清空当前配置
          </button>
        </template>
        <!-- 右下角：收起 / 展开整个顶部准备区 -->
        <button
          type="button"
          class="scheme-fold-btn"
          :aria-expanded="!topAreaCollapsed"
          :title="
            topAreaCollapsed
              ? '展开顶部准备区（角色槽位 / 配装 / 方案库）'
              : '收起整个顶部准备区，只保留这颗按钮'
          "
          @click="toggleTopArea"
        >
          {{ topAreaCollapsed ? (hasUnsavedChanges ? '未保存 · 展开' : '展开') : '收起' }}
        </button>
      </div>
    </div>
    <UnifiedPresetPicker
      v-model:open="teamPresetPickerOpen"
      :arcade="arcade"
      :initial-tab="presetTab"
      :initial-set="presetSet"
      hide-trigger
      :agents="agents"
      :wengines="wengines"
      :drive-discs="driveDiscs"
      :team-slots="teamSlots"
      :active-slot="activeSlot"
      :slot-panels="slotPanels"
      :skill-talent-levels-by-agent="skillTalentLevelsByAgent"
      :final-panel-token="importFinalPanelToken"
      :trial-discs="trialDiscs"
      :resolve-panel-preview="resolveImportPreview"
      @confirm="applyUnifiedImport"
      @update:active-panel-source="setSlotPanelActiveSource"
    />
    <!-- 构图：方案库 → 编队/邦布 → 局内Buff → 敌方与环境 → 计算方式 → 伤害 → 招式流程 -->
    <DamageCalcHistorySection
      :arcade="arcade"
      ref="historySectionRef"
      :catalog-snapshot="catalogSnapshot"
      :save-copy-only="saveCopyOnly"
      :agents="agents"
      :wengines="wengines"
      :drive-discs="driveDiscs"
      :active-entry-id="activeHistoryId"
      :message="historyMessage"
      :save-scheme="saveHistoryEntry"
      :overwrite-scheme="overwriteHistoryEntry"
      :load-scheme="loadHistoryEntry"
      :refresh-catalog="() => refreshCatalogSnapshot(true)"
      :clear-loaded="onClearLoadedScheme"
      :preview-import="previewImport"
      :import-scheme-pack="importSchemePack"
      :use-shared-scheme-preset="useSharedSchemePreset"
      :retry-scheme-pack="restoreCommittedSchemePack"
      :has-unsaved-changes="hasUnsavedChanges"
      :pack-read-error="packReadError"
      @catalog-items-deleted="onCatalogItemsDeleted"
    />

    <div class="calculator-workspace">
      <nav v-if="arcade" class="arcade-rail" aria-label="计算器模块">
        <button v-for="item in calculatorSections" :key="item.id" type="button"
          :aria-current="workspaceSection === item.id ? 'page' : undefined" :title="item.title"
          @click="navigateWorkspace(item.id)">
          <ArcadeIcon :name="item.id" :size="25" />{{ item.label }}
        </button>
        <button class="arcade-exit" type="button" title="切回经典版" @click="emit('classic')">
          <ArcadeIcon name="back" :size="20" />经典版
        </button>
      </nav>
      <!-- 各模块内部沿用现有明暗主题，1E 的顶栏、导航和统计总览有独立配色。 -->
      <div
        ref="workspaceScroll"
        class="calculator-workspace-scroll"
        :class="{ 'calculator-page theme-light': arcade && light && workspaceSection === 'gear' && panelCalcMode !== 'optimal' }"
        :data-section="workspaceSection"
      >
    <ArcadeReference v-if="arcade && hasOpenedReference" v-show="workspaceSection === 'book'"
      :agents="agents" :wengines="wengines" :bangboos="bangboos" :drive-discs="driveDiscs"
      :slots="teamSlots" :active="activeSlot" :bangboo-id="selectedBangbooId" :bangboo-refine="bangbooRefine" />
    <ArcadeTeam
      v-if="arcade && workspaceSection === 'team'"
      :slots="teamSlots"
      :active="activeSlot"
      :agents="agents"
      :wengines="wengines"
      :discs="driveDiscs"
      :sources="slotPanelSourceKinds"
      :previews="stickySlotPanelPreviews"
      :bangboos="bangboos"
      :bangboo-id="selectedBangbooId"
      v-model:refine="bangbooRefine"
      @select="selectSlot"
      @edit="openTeamPresetPicker"
      @remove="requestSlotRemoval"
      @bangboo="selectBangboo"
    />
    <TeamBuilderSection
      v-if="!arcade"
      :agents="agents"
      :wengines="wengines"
      :drive-discs="driveDiscs"
      :team-slots="teamSlots"
      :active-slot="activeSlot"
      :active-agent="activeAgent"
      :slot-panels="slotPanels"
      :skill-talent-levels-by-agent="skillTalentLevelsByAgent"
      :final-panel-token="importFinalPanelToken"
      :trial-discs="trialDiscs"
      :resolve-panel-preview="resolveImportPreview"
      @update:active-panel-source="setSlotPanelActiveSource"
      @select-slot="selectSlot"
      @assign-agent="assignAgent"
      @clear-slot="clearSlot"
      @select-wengine="selectWengine"
      @confirm-import="applyUnifiedImport"
    />

    <BangbooPickerSection
      v-if="!arcade"
      :bangboos="bangboos"
      :selected-id="selectedBangbooId"
      :refine="bangbooRefine"
      @select="selectBangboo"
      @update:refine="bangbooRefine = $event"
    />

    <ArcadeConditions
      v-if="workspace && (workspaceSection === 'enemy' || flowBuffOverlay)"
      :flow="flowBuffOverlay || conditionFlow" @update:flow="conditionFlow = $event" v-model:gains="extraGains"
      :overlay="flowBuffOverlay" @close="closeFlowBuffs"
      :workspace="workspace" :context="battleContext" :agents="agents" :team="teamSlots"
      :active="activeSlot" :board="flowBuffOverlay || conditionFlow ? skillFlowSectionRef?.flowBoard : undefined"
      :start-row="conditionRow" @apply="applyBattleTarget" @reload="loadEnvironmentBuffCatalogs" @view-effect="viewDefaultEffect"
    >
      <template #default="{ locate, effect }">
        <BuffEffectPickerModal embedded arcade
          v-model:multi-selection="multiSlotBuffSelection" v-model:view-slot-index="buffPickerViewSlotIndex"
          :effects="collectedEffectsForPicker.filter(item => !isEnvironmentBuffSourceKey(item.sourceKey))"
          :configuration-parameters="buffPickerConfigurationParameters" :slot-options="buffPickerSlotOptions"
          :team-slots="teamSlots" :agents="agents" :locate-effect="effect" @locate="locate"
        />
      </template>
      <template #summary>
        <template v-if="combatBuffBreakdown">
          <label class="buff-zero-toggle">
            <input v-model="showZeroBuffTotals" type="checkbox" />显示为 0 的项
          </label>
          <ul v-if="visibleBuffTotalFields.length" class="bc-totals">
            <li v-for="field in visibleBuffTotalFields" :key="field.key">
              <span>{{ buffStatFieldLabel(field) }}</span>
              <strong>{{ formatCalcDecimal(combatBuffBreakdown.totalMods[field.key]) }}</strong>
            </li>
          </ul>
          <p v-else class="buff-zero-empty">当前没有非 0 的增益数值</p>
          <BuffModSourcesDisplay arcade :sources="combatBuffBreakdown.sources" />
        </template>
        <p v-else class="bc-empty">当前角色暂无增益汇总</p>
      </template>
    </ArcadeConditions>

    <section
      v-if="!arcade"
      id="damage-combat-buff"
      class="calc-mode-section combat-buff-section damage-anchor"
    >
      <header class="calc-mode-header">
        <h2 class="calc-peer-title">
          局内 Buff 增益
          <InfoTip
            label="局内 Buff 说明"
            text="勾选局内 Buff、补充额外增益，并查看当前局内增益汇总。失衡判定跟招式流程条目走。"
          />
        </h2>
      </header>
      <div class="skill-context-row">
        <button type="button" class="buff-open-btn" @click="buffPickerOpen = true">
          选择局内 Buff（已选 {{ buffEnabledCount }} ）
        </button>
        <button type="button" class="buff-open-btn" @click="extraBuffModalOpen = true">
          额外 Buff 增益（已加 {{ extraGains.length }} ）
        </button>
        <p class="buff-set-hint">2件套数值均已自动配置，无需选择2件套。</p>
      </div>

      <details v-if="combatBuffBreakdown" class="buff-breakdown">
        <summary>查看局内增益汇总数值</summary>
        <label class="buff-zero-toggle">
          <input v-model="showZeroBuffTotals" type="checkbox" />显示为 0 的项
        </label>
        <ul v-if="visibleBuffTotalFields.length" class="mods-summary">
          <li v-for="field in visibleBuffTotalFields" :key="field.key">
            <span>{{ buffStatFieldLabel(field) }}</span>
            <strong>{{ combatBuffBreakdown.totalMods[field.key] }}</strong>
          </li>
        </ul>
        <p v-else class="buff-zero-empty">当前没有非 0 的增益数值</p>
        <BuffModSourcesDisplay
          :sources="combatBuffBreakdown.sources"
        />
      </details>
    </section>

    <ExtraBuffGainModal v-if="!arcade"
      v-model:open="extraBuffModalOpen"
      v-model:gains="extraGains"
      :team-slots="teamSlots"
      :agents="agents"
    />

    <BuffEffectPickerModal v-if="!arcade"
      v-model:open="buffPickerOpen"
      @edit-environment="unlinkBattleTarget"
      v-model:multi-selection="multiSlotBuffSelection"
      v-model:view-slot-index="buffPickerViewSlotIndex"
      :effects="collectedEffectsForPicker"
      :configuration-parameters="buffPickerConfigurationParameters"
      :force-groups="envBuffForceGroups"
      :slot-options="buffPickerSlotOptions"
      :team-slots="teamSlots"
      :agents="agents"
    >
      <template #environment-filter>
        <EnvironmentBuffFilterBar
          v-model:mode="envBuffMode"
          v-model:version="envBuffVersion"
          v-model:phase-id="envBuffPhaseId"
          v-model:frontier-id="envBuffFrontierId"
          v-model:node-id="envBuffNodeId"
          :phase-options="envPhaseOptions"
          :phase-label-mode="envBuffMode === 'deduction' ? 'deduction' : 'default'"
          :frontier-options="defenseFrontierOptions"
          :node-options="deductionNodeOptions"
          :hint="envBuffFilterHint"
        />
      </template>
    </BuffEffectPickerModal>

    <section v-if="!arcade" id="damage-enemy" class="calc-mode-section enemy-env-section damage-anchor">
      <EnemyEnvironmentSection
        :key="workspaceGeneration"
        v-model="enemyInput"
        title="敌方与环境"
        description="选择 Boss 或手动录入防御、抗性与失衡倍率，供面板导入与最优词条共用。"
      />
    </section>

    <!-- 流程编辑在可变高度的计算结果之前；切换只更新下游，不移动上方操作区。 -->
    <SkillFlowSection
      v-show="!arcade || workspaceSection === 'flow' || workspaceSection === 'stat'"
      ref="skillFlowSectionRef"
      :workspace="workspace"
      @open-flow-buffs="openFlowBuffs"
      :team-slots="teamSlots"
      :agents="agents"
      :preview-results="previewResults"
      :preview-hits="previewHits"
      :hits="hits"
      :buff-configuration-hits="buffConfigurationHits"
      :hit-damages="hitDamages"
      :hit-calc-results="hitCalcResults"
      :resolve-calculation-detail="resolveFlowCalculationDetail"
      :buff-analysis-runtime="flowCalculationRuntime"
      :resolve-flow-problem="currentFlowProblem"
      :buff-effects="collectedEffectsForFlowTable"
      :buff-effect-texts="flowBuffEffectTexts"
      :buff-effect-text-for="flowBuffEffectTextFor"
      :buff-effect-note-for="flowBuffRecipientNoteFor"
      :convert-resolve-inputs="buffConvertResolveInputsForSlot"
      :multi-buff-selection="multiSlotBuffSelection"
      :skill-talent-levels-by-agent="skillTalentLevelsByAgent"
      :scheme-name="currentSchemeName"
      :slot-meta="recordSlotMeta"
      :panel-source-mode="skillFlowPanelSource"
      :panel-source-availability="skillFlowPanelAvailability"
      :display-panel-sources="displayPanelSources"
      :config-panel-preview="configPanelPreviewForSkillFlow"
      @update:panel-source-mode="skillFlowPanelSource = $event"
      v-model:slots="schemeSlots"
      :blank-rows="currentFlow?.blankRows"
      @update:blank-rows="setFlowBlankRows"
      v-model:edited-slot-index="activeSlot"
      :flow-generation="flowGeneration"
      :flow-archive="flowArchive"
      :flow-editable="!!currentFlow"
      :flow-switching="flowSwitching"
      :all-flow-slots="allFlowSlots"
      :flow-names="comparisonFlows.map(row => row.name)"
      :extra-gains="extraGains"
    >
      <template #damage-comparison="{ open, close }">
        <FixedDamageComparison
          :arcade="arcade"
          :open="open" :session="comparisonSession" :suspended="comparisonRestoring || flowSwitching"
          :active-slot="activeSlot" :active-flow="flowArchive.activeId ?? ''"
          :roles="comparisonRoles" :wengines="comparisonWeapons" :flows="comparisonFlows"
          :capture="captureComparisonInputs" :fingerprint="fingerprintComparisonInputs"
          :affix-preset="optimalAffixSectionRef?.captureComparisonAffixPreset"
          :search-editor="optimalAffixSectionRef?.comparisonSearchEditor"
          @close="close"
        />
      </template>
      <template #flow-variants="{ viewing, openFlow }">
        <SkillFlowVariantControls
          :archive="flowArchive"
          :source="flowRecoverySource"
          :arcade="arcade"
          :busy="flowSwitching"
          :viewing="viewing" @select="openFlow(); switchFlow($event)"
          @create="(sourceId) => { if (!sourceId) openFlow(); createFlow(sourceId) }"
          @rename="renameFlow"
          @remove="removeFlow"
          @recover="exportFlowRecovery"
        />
        <span v-if="!arcade" class="flow-switch-notice" :class="{ 'flow-switch-notice--busy': flowSwitching }" role="status">
          {{ flowSwitching ? '正在切换流程…' : flowSwitchNotice }}
        </span>
      </template>
    </SkillFlowSection>

    <PanelCalcSection
      v-show="panelCalcMode !== 'optimal' && (!arcade || workspaceSection === 'gear')"
      :arcade="arcade"
      ref="panelCalcSectionRef"
      :flow-calculation-runtime="flowCalculationRuntime"
      :configuration-calculation-runtime="configurationCalculationRuntime"
      :calc-suspended="panelCalcMode === 'optimal' && !referenceProblem"
      :section-id="panelCalcMode !== 'optimal' ? 'damage-panel' : undefined"
      :team-slots="teamSlots"
      :agents="agents"
      :wengines="wengines"
      :bangboos="bangboos"
      :drive-discs="driveDiscs"
      :selected-bangboo-id="selectedBangbooId"
      :bangboo-refine="bangbooRefine"
      :edited-slot-index="activeSlot"
      :calc-mode="panelCalcMode === 'optimal' ? 'panel' : panelCalcMode"
      :damage-kind="damageKind"
      :anomaly-sub-kind="anomalySubKind"
      :trigger-anomaly-agent-id="triggerAnomalyAgentId"
      :slot-panels="slotPanels"
      :skill-talent-levels-by-agent="skillTalentLevelsByAgent"
      :slot-buff-selections="multiSlotBuffSelection"
      :stagger-phase="staggerPhase"
      :hits="hits"
      :environment-buffs="activeEnvironmentBuffs"
      :skill-flow-main-external-override="skillFlowMainExternalOverride"
      :skill-flow-source-extra-gains="skillFlowSourceExtraGains"
      v-model:enemy-input="enemyInput"
      v-model:extra-gains="extraGains"
      @update:slot-panels="applySlotPanelPatch"
      @update:hit-damages="hitDamages = $event"
      @update:hit-calc-results="updateFlowResults"
    />

    <p v-if="referenceProblem && panelCalcMode === 'optimal'" v-show="!arcade || workspaceSection === 'gear'" role="alert" id="damage-panel">
      {{ referenceProblem }}。修正后可进行词条分析。
    </p>
    <KeepAlive>
      <OptimalAffixAllocSection
        :workspace="workspace"
        @open-import="openTeamPresetPicker"
        v-if="panelCalcMode === 'optimal' && !referenceProblem"
        v-show="!arcade || workspaceSection === 'gear'"
        ref="optimalAffixSectionRef"
        id="damage-panel"
        class="damage-anchor"
        :optimizer-flows="optimizerFlows"
        :inventory-bridge="inventoryBridge"
        :prepare-theory="prepareTheory"
        :flow-calculation-runtime="flowCalculationRuntime"
        :active="panelCalcMode === 'optimal'"
        :flow-generation="calculationGeneration"
        :team-slots="teamSlots"
        :agents="agents"
        :wengines="wengines"
        :bangboos="bangboos"
        :drive-discs="driveDiscs"
        :selected-bangboo-id="selectedBangbooId"
        :bangboo-refine="bangbooRefine"
        :edited-slot-index="activeSlot"
        :damage-kind="damageKind"
        :anomaly-sub-kind="anomalySubKind"
        :trigger-anomaly-agent-id="triggerAnomalyAgentId"
        :active-slot-panels="activeSlotPanels"
        :slot-panels="slotPanels"
        :buff-selection="mainSlotBuffSelection"
        :slot-buff-selections="multiSlotBuffSelection"
        :stagger-phase="staggerPhase"
        :hits="hits"
        :environment-buffs="activeEnvironmentBuffs"
        :skill-flow-main-external-override="skillFlowMainExternalOverride"
        :skill-flow-source-extra-gains="skillFlowSourceExtraGains"
        :skill-talent-levels-by-agent="skillTalentLevelsByAgent"
        v-model:enemy-input="enemyInput"
        v-model:extra-gains="extraGains"
        @update:hit-damages="hitDamages = $event"
        @update:hit-calc-results="updateFlowResults"
        @update:panel-source-options="skillFlowPanelOptions = $event"
        @update:display-panel-sources="displayPanelSources = $event"
      />
    </KeepAlive>
      </div>
    </div>

    </div>
  </div>
</template>

<style scoped>
:where(.calculator-workspace, .calculator-workspace-scroll) { display: contents; }
.damage-page :deep(.calc-peer-title) {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  margin: 0;
  font-size: 1.05rem;
  font-weight: 600;
  line-height: 1.4;
}

.flow-switch-notice {
  min-width: 0;
  max-width: 100%;
  font-size: 0.82rem;
  line-height: 2rem;
}
.flow-switch-notice:empty { display: none; }
.flow-switch-notice--busy {
  position: absolute;
  inset-block-start: calc(100% + 0.35rem);
  inset-inline-end: 0.65rem;
  z-index: 2;
  padding-inline: 0.55rem;
  border-radius: 6px;
  background: var(--color-background-mute, #222832);
  color: var(--color-text, #e3e9f2);
  pointer-events: none;
}

.damage-page {
  display: flex;
  flex-direction: column;
  gap: 1.35rem;
}

.draft-save-warning {
  margin: 0;
  padding: 0.55rem 0.8rem;
  border-radius: 8px;
  border: 1px solid #7a4a2a;
  background: rgba(160, 90, 40, 0.18);
  color: #f0c9a8;
  font-size: 0.82rem;
  line-height: 1.5;
}

.team-slot-sticky {
  position: sticky;
  top: 0;
  z-index: 30;
  overflow: visible;
  display: flex;
  align-items: stretch;
  gap: 0.65rem;
  width: calc(100% + 2rem);
  margin: 0 -1rem 0;
  padding: 0.55rem 1rem 0.6rem;
  border: none;
  border-bottom: 1px solid rgba(201, 165, 92, 0.35);
  border-radius: 0;
  background: linear-gradient(180deg, #1c222c 0%, #151920 100%);
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.04) inset,
    0 8px 20px rgba(0, 0, 0, 0.28);
}

.team-slot-sticky :deep(.team-slot-switcher) {
  flex: 1;
  min-width: 0;
}

.scheme-quick-btn.save-pending {
  box-shadow: 0 0 0 2px #f8cf35;
  animation: save-glow 2.4s ease-in-out infinite;
}
@keyframes save-glow {
  50% { box-shadow: 0 0 0 2px #f8cf35, 0 0 14px #f8cf3588; }
}
@media (prefers-reduced-motion: reduce) {
  .scheme-quick-btn.save-pending { animation: none; }
}
.scheme-fold-btn:disabled { opacity: .5; cursor: default; }

.scheme-lib-actions {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: stretch;
  gap: 0.28rem;
  padding-left: 0.55rem;
  border-left: 1px solid rgba(201, 165, 92, 0.22);
}

.scheme-lib-btn,
.scheme-clear-btn,
.scheme-fold-btn {
  appearance: none;
  border-radius: 8px;
  font: inherit;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: none;
  transition:
    background 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
  padding: 0.38rem 0.8rem;
  font-size: 0.78rem;
  border: 1px solid #343a44;
  background: #12161d;
  color: #d5dae4;
}

.scheme-lib-btn:hover,
.scheme-clear-btn:hover,
.scheme-fold-btn:hover {
  border-color: #c9a55c;
  color: #f0d7a2;
  background: #161b24;
}

/* 收起 / 展开：比上面两颗轻一档，收起来以后它就是这一条唯一的按钮 */
.scheme-fold-btn {
  padding: 0.26rem 0.8rem;
  font-size: 0.74rem;
  font-weight: 600;
  border-color: #4c5563;
  background: transparent;
  color: #c3ccdb;
}

.scheme-fold-btn:hover {
  border-color: rgba(214, 178, 104, 0.7);
  background: rgba(201, 165, 92, 0.16);
  color: #ffe9bd;
}

/* 收起后整条只剩右下角那颗按钮 */
.team-slot-sticky.is-folded {
  justify-content: flex-end;
  align-items: center;
  padding: 0.35rem 1rem 0.4rem;
}

.team-slot-sticky.is-folded .scheme-lib-actions {
  justify-content: flex-end;
}

.damage-page :deep(.damage-anchor) {
  /* 顶栏高度由 ResizeObserver 写到 --top-area-h（展开/收起、换行、提示条都会自动跟上） */
  scroll-margin-top: calc(var(--top-area-h, 4.2rem) + 0.6rem);
}

/*
 * 远距离瞬移落地提示：只画 outline，不参与布局、不触发重排。
 * 由 scrollToSection() 在瞬移后临时挂 1 秒。
 */
.damage-page :deep(.damage-anchor.nav-landed) {
  animation: nav-landed-flash 1s ease-out 1;
}

@keyframes nav-landed-flash {
  0% {
    outline: 2px solid rgba(201, 165, 92, 0.9);
    outline-offset: 2px;
  }
  100% {
    outline: 2px solid rgba(201, 165, 92, 0);
    outline-offset: 2px;
  }
}

.calc-mode-section {
  border: 1px solid #343a44;
  border-radius: 14px;
  background: linear-gradient(180deg, #1a1e26 0%, #12151a 100%);
  padding: 1.05rem 1.1rem 1.15rem;
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.04) inset,
    0 10px 28px rgba(0, 0, 0, 0.22);
}

.calc-mode-section + .calc-mode-section,
.calculator-workspace-scroll > .opt-section,
.calculator-workspace-scroll > :deep(.panel-section),
.damage-page :deep(.history-section),
.calculator-workspace-scroll > :deep(.team-section),
.calculator-workspace-scroll > :deep(.upload-section) {
  position: relative;
}

.calc-mode-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.65rem 1rem;
}

.calc-mode-header h2 {
  margin: 0;
  font-size: 1.05rem;
  color: #f0f2f6;
}


.calc-mode-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.calc-mode-tab {
  border: 1px solid #2d323a;
  border-radius: 999px;
  background: #0f1217;
  color: #d5dae4;
  padding: 0.35rem 0.95rem;
  font-size: 0.84rem;
  cursor: pointer;
  transition:
    border-color 0.2s,
    background-color 0.2s;
}

.calc-mode-tab.active {
  border-color: #c9a55c;
  background: rgba(201, 165, 92, 0.14);
  color: #f0d7a2;
  font-weight: 600;
}

/* 【临时冻结 · 2026-09-11】「面板导入 / 词条导入」停用态：仍在原位，但明确不可点 */
.calc-mode-tab--frozen,
.calc-mode-tab--frozen:hover {
  border-color: #23272e;
  background: #0c0e12;
  color: #5b6270;
  cursor: not-allowed;
  text-decoration: line-through;
  text-decoration-color: rgba(91, 98, 112, 0.8);
}

.skill-context-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 1.25rem;
  margin-top: 0;
  align-items: center;
}

.combat-buff-section {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.enemy-env-section :deep(.enemy-environment) {
  margin-top: 0;
  border: none;
  padding: 0;
  background: transparent;
}

.combat-buff-section .buff-breakdown {
  border: 1px solid #2d323a;
  border-radius: 10px;
  padding: 0.55rem 0.75rem;
  background: #0f1217;
}

.combat-buff-section .buff-breakdown summary {
  cursor: pointer;
  color: #d5dae4;
  font-size: 0.86rem;
}

.buff-zero-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.8rem;
  cursor: pointer;
}

.bc-summary-dialog .buff-zero-toggle {
  margin-bottom: 0.5rem;
}

.combat-buff-section .buff-zero-toggle {
  margin-top: 0.55rem;
  color: #aeb6c6;
}

.buff-zero-empty {
  margin: 0.55rem 0 0;
  font-size: 0.8rem;
  color: #8b93a3;
}

.combat-buff-section .mods-summary {
  list-style: none;
  margin: 0.65rem 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  gap: 0.35rem 0.75rem;
}

.combat-buff-section .mods-summary li {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: 0.78rem;
  color: #9aa3b0;
}

.combat-buff-section .mods-summary strong {
  color: #e8edf5;
  font-weight: 600;
}

.buff-open-btn {
  align-self: center;
  border: 1px solid #c9a55c;
  border-radius: 8px;
  background: rgba(201, 165, 92, 0.14);
  color: #f0d7a2;
  padding: 0.45rem 0.85rem;
  font-size: 0.84rem;
  cursor: pointer;
}

.buff-set-hint {
  align-self: center;
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.45;
  color: #9aa3b0;
  flex: 1 1 12rem;
  min-width: 0;
}

@media (max-width: 768px) {
  .damage-page {
    gap: 0.75rem;
  }

  .damage-page :deep(.damage-anchor) {
    /* 窄屏同样吃测量值，只把间隙收小（原来写死 0.65rem，会把顶栏高度漏掉） */
    scroll-margin-top: calc(var(--top-area-h, 4.2rem) + 0.35rem);
  }

  .calc-mode-section {
    padding: 0.75rem;
  }

  .calc-mode-header h2 {
    font-size: 0.98rem;
  }


  .calc-mode-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.4rem;
  }

  .calc-mode-tab {
    width: 100%;
    min-height: 2.4rem;
    border-radius: 8px;
    text-align: center;
  }
}
</style>
