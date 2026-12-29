<script setup lang="ts">
import { useArcadeDialog } from '@/composables/useArcadeDialog'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeDiscSummary from './ArcadeDiscSummary.vue'
import ArcadeDiscAdjust from './ArcadeDiscAdjust.vue'
import DiscSetText from './DiscSetText.vue'
import { summarizeDiscAffixes } from '@/utils/teamPanelPreview'
import DiscInventoryPicker from './DiscInventoryPicker.vue'
import { occupiedBy } from '@/utils/discInventory'
import DriveDiscEditor from './DriveDiscEditor.vue'
import { discSelection, discInputs, discBuildError, additionalPairs, type DiscBuild } from '@/utils/driveDiscBuild'
import { computed, inject, reactive, ref, watch } from 'vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import PanelScreenshotUploadSection from '@/components/calculator/PanelScreenshotUploadSection.vue'
import SlotPanelEntryForm from '@/components/calculator/SlotPanelEntryForm.vue'
import { useMaskClose } from '@/composables/useMaskClose'
import type { TeamSlot } from '@/components/calculator/DamageCalcPage.vue'
import type {
  AgentBuffDoc,
  CharacterAttrKey,
  DriveDiscBuffDoc,
  WengineBuffDoc,
} from '@/types/calculator'
import type { PanelScreenshotRecognition } from '@/types/panelScreenshot'
import {
  createEmptyAffixCounts, missingAffixCountKeys, normalizeBlankAffixCounts,
  createEmptyAffixDriveDiscMainStats,
  createEmptyExternalPanelDraft,
  EXTERNAL_PANEL_INPUT_FIELDS,
  isPlaceholderExternalPanel,
  missingExternalPanelInputs,
  resolveExternalPanelDraft,
  type AffixDriveDiscMainStats,
  type ExternalPanelDraft,
  type PanelCalcMode,
  type PanelStats,
} from '@/types/calculatorPanel'
import { AFFIX_COUNT_FIELDS, computeExternalPanelFromTeamSlot, hasAvailableAffixEquipment, hasAvailableWengine } from '@/utils/affixPanelCalc'
import {
  describePanelSources,
  formatPanelImportedAt,
  panelOfSource,
  setActivePanelSource,
  writePanelSource,
  writeAffixInputsIntoSource,
} from '@/utils/agentPanelSources'
import type { AgentPanelSourceKind } from '@/types/damageCalcHistory'
import {
  AGENT_ELEMENTS,
  AGENT_ROLES,
  WENGINE_RARITIES,
  isWengineProfessionMatch,
} from '@/utils/calculatorUi'
import {
  collectConvertSourceMarksForSlot,
  type ConvertSourceMark,
  type PanelCalcContext,
} from '@/utils/panelBuffCalc'
import {
  EMPTY_BANGBOO_DOC,
  applyImportedConvertBaked,
  collectImportedConvertBaked,
  sumImportedConvertBaked,
  mergeImportedConvertBaked,
} from '@/utils/panelImportConvertBaked'
import { formatCalcDecimal } from '@/utils/calcNumberFormat'
import { CHARACTER_ATTR_OPTIONS } from '@/types/calculator'
import {
  createDefaultSkillTalentLevels,
  fillSkillTalentLevels,
  skillTalentLevelBoundsForRank,
  isDefaultSkillTalentLevels,
  type SkillTalentLevels,
} from '@/utils/skillTalentLevels'
import { teamSlotStructureIssue } from '@shared/schemeValidation.js'
import { duplicateAgentIssue } from '@shared/slotConfiguration.js'
import { resolvePresetPickerAutoFilters } from '@/utils/presetPickerAutoFilter'
import BuffEffectPickerModal from '@/components/calculator/BuffEffectPickerModal.vue'
import { MULTI_SLOT_BUFF_SELECTION_KEY, filterPresetBuffEffects } from '@/utils/presetBuffScope'
import {
  collectAllBuffEffects,
  type CollectedEffect,
  type MultiSlotBuffSelection,
  type ConvertResolveInputs,
} from '@/utils/panelBuffCalc'

export type ResolvePanelPreview = (draft: {
  slotIndex: number
  teamSlots: TeamSlot[]
  externalPanel: PanelStats
  skillTalentLevels: SkillTalentLevels
  driveDiscMainStats: AffixDriveDiscMainStats
}) => {
  finalPanel: PanelStats
  configurationParameters: ConvertResolveInputs['configurationParameters']
}

export type UnifiedPresetConfirmPayload = TeamSlot & { targetSlot: number }

const props = defineProps<{
  arcade?: boolean
  initialTab?: PresetTab
  initialSet?: 'four' | 'two'
  agents: AgentBuffDoc[]
  wengines: WengineBuffDoc[]
  driveDiscs: DriveDiscBuffDoc[]
  teamSlots: TeamSlot[]
  activeSlot: number
  trialDiscs?: import('@/utils/discTrial').DiscTrial
  /** 父级增益/邦布等签名：变化时重算局内预览 */
  finalPanelToken?: string
  resolvePanelPreview?: ResolvePanelPreview
  hideTrigger?: boolean
}>()

const emit = defineEmits<{
  confirm: [payload: UnifiedPresetConfirmPayload]
  /** 手动切换本槽当前生效的那份面板（只改 active） */
  'update:activePanelSource': [index: number, kind: AgentPanelSourceKind]
}>()

const open = defineModel<boolean>('open', { default: false })
// 以进入时的槽位区分添加和编辑，切换预览对象时不改变按钮含义。
const editingSlot = computed(() => !!props.teamSlots[props.activeSlot]?.agentId)
const pickerTitle = computed(() => props.arcade ? (editingSlot.value ? '编辑角色' : '添加角色') : '导入预设')
const confirmLabel = computed(() => props.arcade ? (editingSlot.value ? '确认修改' : '确认添加') : '确定导入')

export type PresetTab = 'agent' | 'wengine' | 'disc' | 'panel'
const activeTab = ref<PresetTab>('agent')
const activeDiscSet = ref<'four' | 'two'>('four')
const mask = useArcadeDialog(open)

const selected = ref({
  agentId: '',
  rank: 0,
  wengineId: 'none',
  wengineRefine: 1,
  twoPieceId: 'none',
  fourPieceId: 'none',
})
const selectedAgent = computed(() => props.agents.find((a) => a.id === selected.value.agentId))

/**
 * 面板草稿：录入项留空就是 null（「空就是空」）。
 *
 * 回归（2026-09-12）：曾经初始化为 `createDefaultExternalPanel()`（占位毕业面板 攻击 4008 /
 * 生命 9873），于是**没导入过的角色**打开弹窗，面板页显示的是一组看起来像配置的假数字；
 * 用户只改其中一两项再确定导入，剩下的假数字就被当成他填的写进记录。
 */
const draftExternalPanel = reactive<ExternalPanelDraft>(createEmptyExternalPanelDraft())
const draftAffixCounts = reactive(createEmptyAffixCounts())
const savedAffixCounts = ref(createEmptyAffixCounts())
const draftAffixMains = reactive(createEmptyAffixDriveDiscMainStats())
const draftSkillTalentLevels = reactive<SkillTalentLevels>(createDefaultSkillTalentLevels())
const editedSlot = computed(() => props.teamSlots[props.activeSlot])
const sourceAtSlot = computed(() => editedSlot.value?.panelSources)
const entryMode = ref<Extract<PanelCalcMode, 'panel' | 'affix'> | null>(null)
const buildDraft = ref<DiscBuild>({ individual:false, pieces:[], extraPairs:[] })
// 仅词条页编辑盘件和模式，直录的预览、校验与提交均取原槽盘件。
const discAffixes = computed(() => summarizeDiscAffixes(buildDraft.value.pieces))
function resolveDiscInput(useAffixDraft: boolean) {
  const draft = useAffixDraft ? buildDraft.value : editedSlot.value?.discBuild
  const { twoPieceId, fourPieceId } = selected.value
  if (draft?.individual) {
    const sets = discSelection(draft.pieces)
    return {
      twoPieceDriveDiscId: sets.twoPieceDriveDiscId, fourPieceDriveDiscId: sets.fourPieceDriveDiscId,
      discBuild: { individual: true, pieces: draft.pieces, extraPairs: [] as string[] },
      affixCounts: createEmptyAffixCounts(), affixDriveDiscMainStats: discInputs(draft.pieces),
    }
  }
  const extraPairs = fourPieceId === 'none'
    ? (draft?.extraPairs ?? []).filter(id => id && id !== twoPieceId && id !== 'none') : []
  // 旧方案或识别结果可能只记录了增伤。仅在编辑草稿中补出具体元素，保留手选值。
  const element = draftAffixMains.slot5MainStat === 'dmgBonus'
    ? buildDraft.value.element ?? AGENT_ELEMENTS.find(item => item === selectedAgent.value?.element)
    : undefined
  return {
    twoPieceDriveDiscId: twoPieceId, fourPieceDriveDiscId: fourPieceId,
    discBuild: extraPairs.length || element ? { individual: false, pieces: [], extraPairs, element } : undefined,
    // 直录页换装备时，重算依据是已保存的词条，不能取另一页尚未确认的草稿。
    affixCounts: useAffixDraft ? { ...draftAffixCounts } : savedAffixCounts.value,
    affixDriveDiscMainStats: { ...draftAffixMains },
  }
}
const discInput = computed(() => resolveDiscInput(entryMode.value === 'affix'))
const effectiveBuild = computed(() => discInput.value.discBuild)
const individual = computed(() => effectiveBuild.value?.individual ?? false)
function validateDiscs(build?: DiscBuild) {
  if (!build) return ''
  const error = discBuildError(build)
  if (error) return error
  if (build.individual && build.pieces.some(p => p.inventory && occupiedBy(props.teamSlots, props.activeSlot, p.id) >= 0)) {
    return '该库存盘已由队友穿戴，请先在队友的逐盘配置中卸下'
  }
  const ids = build.individual ? build.pieces.map(p=>p.setId) : build.extraPairs
  return ids.some(id => !props.driveDiscs.some(d=>d.id===id)) ? '套装不存在，请重新选择' : ''
}
const discIssue = computed(() => validateDiscs(discInput.value.discBuild))
const editingDiscs = ref<DiscBuild>()
const editingDiscIssue = computed(() => validateDiscs(editingDiscs.value))

function adjustDiscs() {
  if (!individual.value) return
  editingDiscs.value = { individual: true, pieces: JSON.parse(JSON.stringify(buildDraft.value.pieces)), extraPairs: [] }
}

function finishDiscAdjustment() {
  if (!editingDiscs.value || editingDiscIssue.value) return
  // 只合并逐盘草稿，保留用户在汇总模式暂填的套装、元素和词条。
  buildDraft.value.pieces = editingDiscs.value.pieces
  editingDiscs.value = undefined
}

/** 仅用于标记截图识别的来历。 */
let draftFromRecognition = false
/** 识别写进草稿的那份数值快照：用来区分「识别来的」与「后来手改的」 */
let recognitionPanelSignature = ''
watch(
  draftExternalPanel,
  () => {
    if (draftFromRecognition && JSON.stringify(draftExternalPanel) !== recognitionPanelSignature) {
      draftFromRecognition = false
    }
  },
  { deep: true },
)

/** 导入时未填属性的处理统一由 resolveExternalPanelDraft 决定。 */
const committedDraftPanel = computed(() =>
  resolveExternalPanelDraft(draftExternalPanel, selectedAgent.value?.basePanel ?? null),
)

const normalizedDraftCounts = computed(() => normalizeBlankAffixCounts(discInput.value.affixCounts))
const missingWengine = computed(() => !hasAvailableWengine(selected.value.wengineId, props.wengines))
const affixIssue = computed(() => {
  if (missingWengine.value) return '音擎 ' + selected.value.wengineId + ' 不在当前库中，请重新选择或明确卸下。'
  if (individual.value || entryMode.value !== 'affix') return ''
  const missing = missingAffixCountKeys(normalizedDraftCounts.value)
  if (!missing.length) return ''
  const labels = AFFIX_COUNT_FIELDS.filter(field => missing.includes(field.key)).map(field => field.label)
  return '副词条不完整，请补齐档数（没有请填 0）' + labels.join('、')
})

const resolvedDraftLevels = computed(() => fillSkillTalentLevels(draftSkillTalentLevels, selected.value.rank))
const draftAffixPanel = computed(() => computeExternalPanelFromTeamSlot({
  slot: {
    agentId: selected.value.agentId,
    wengineId: selected.value.wengineId,
    ...discInput.value,
  },
  agents: props.agents,
  wengines: props.wengines,
  driveDiscs: props.driveDiscs,
}))

/** 草稿装备下的编队（只替换当前编辑槽位） */
const draftTeamSlots = computed(() => {
  const draft = selected.value
  return props.teamSlots.map((slot, index) =>
    index !== props.activeSlot
      ? { ...slot }
      : {
          ...slot,
          agentId: draft.agentId,
          rank: draft.rank,
          wengineId: draft.wengineId,
          wengineRefine: draft.wengineRefine,
          ...discInput.value,
          usesImportedPanel: entryMode.value === 'panel',
        },
  )
})

/** 草稿级结算上下文（转模来源标记、面板折算都按这套装备/影画算） */
const draftCalcContext = computed((): PanelCalcContext => ({
  teamSlots: draftTeamSlots.value,
  agents: props.agents,
  wengines: props.wengines,
  driveDiscs: props.driveDiscs,
  mainSlotIndex: props.activeSlot,
  bangboo: EMPTY_BANGBOO_DOC,
  bangbooRefine: 1,
}))

/** 按导入草稿装备，标出该槽位局外/局内转模会读哪些属性（不依赖 Buff 是否已勾选） */
const draftConvertSourceMarks = computed((): ConvertSourceMark[] => {
  if (!selected.value.agentId) return []
  return collectConvertSourceMarksForSlot(draftCalcContext.value, props.activeSlot, {
    requireEnabled: false,
  })
})

/**
 * 草稿面板里**已经含着**的转模折算（见 `utils/panelImportConvertBaked.ts`）。
 * 仅「面板导入」这条路：词条导入推导出来的面板不含折算。
 */
const screenshotFields = ref(new Set<string>())
const recordedFields = computed(() => {
  const recorded = new Set(screenshotFields.value)
  for (const { key } of EXTERNAL_PANEL_INPUT_FIELDS) {
    if (draftExternalPanel[key] !== (sourceAtSlot.value?.importedPanel?.[key] ?? null)) recorded.add(key)
  }
  return recorded
})
const draftImportedConvertEntries = computed(() => {
  const panel = committedDraftPanel.value
  if (!panel) return []
  return collectImportedConvertBaked(draftCalcContext.value, props.activeSlot, panel, {
    skillTalentLevels: resolvedDraftLevels.value,
  })
})
const draftImportedConvertBaked = computed(() => mergeImportedConvertBaked(
  sourceAtSlot.value, recordedFields.value, sumImportedConvertBaked(draftImportedConvertEntries.value),
))

/** 喂给局内预览的草稿面板：扣掉已含折算，再由转模加回（与导入后落库口径一致） */
const draftPanelForCalc = computed(() => {
  const panel = committedDraftPanel.value
  if (!panel) return null
  return applyImportedConvertBaked(panel, draftImportedConvertBaked.value)
})

/** 「面板导入」表单里的折算说明：让用户知道面板数字会被怎么处理 */
const draftImportedConvertNotes = computed(() => {
  const labelOf = (attr: CharacterAttrKey) =>
    CHARACTER_ATTR_OPTIONS.find((option) => option.id === attr)?.label ?? attr
  return draftImportedConvertEntries.value.filter(entry =>
    !sourceAtSlot.value?.importedPanel || recordedFields.value.has(entry.stat),
  ).map(
    (entry) =>
      `${entry.blockName}：${labelOf(entry.stat)}已含 ${labelOf(entry.from)} × ${formatCalcDecimal(entry.ratioPercent)}%（${formatCalcDecimal(entry.amount)}），计算时自动加回`,
  )
})

function resetDraftPanelFromSlot() {
  editingDiscs.value = undefined
  const slot = props.teamSlots[props.activeSlot]
  const savedBuild = slot?.discBuild
  buildDraft.value = savedBuild ? JSON.parse(JSON.stringify(savedBuild)) : { individual:false,pieces:[],extraPairs:[] }
  if (savedBuild?.individual) {
    selected.value.twoPieceId = 'none'
    selected.value.fourPieceId = 'none'
  }
  const sources = slot?.panelSources
  // 未记录的档数保持空缺，只有新配置默认零档。
  for (const field of AFFIX_COUNT_FIELDS) Reflect.deleteProperty(draftAffixCounts, field.key)
  Object.assign(draftAffixCounts, sources?.affixDerivedPanel || sources?.affixCounts ? {} : createEmptyAffixCounts(),
    sources?.affixCounts && normalizeBlankAffixCounts(sources.affixCounts))
  Object.assign(
    draftAffixMains,
    createEmptyAffixDriveDiscMainStats(),
    savedBuild?.individual ? undefined : sources?.affixDriveDiscMainStats,
  )
  Object.assign(
    draftSkillTalentLevels,
    createDefaultSkillTalentLevels(selected.value.rank),
    fillSkillTalentLevels(
      slot?.skillTalentLevels,
      selected.value.rank,
    ),
  )
  const saved = panelOfSource(sources, 'imported')
  screenshotFields.value = new Set()
  Object.assign(draftExternalPanel, createEmptyExternalPanelDraft(), saved ?? {})
  draftFromRecognition = false
}

/** 当前选中角色的来源一览（激活标记 + 导入时间），供面板页显示与切换 */
const currentSlotPanelSources = computed(() =>
  describePanelSources(sourceAtSlot.value),
)
/** 只列有数据的那份（§4.3）：某份从未导入过时它就不会出现在切换项里 */
const switchablePanelSources = computed(() =>
  currentSlotPanelSources.value.filter((item) => item.hasData),
)

function switchActivePanelSource(kind: AgentPanelSourceKind) {
  if (!open.value || !editedSlot.value?.agentId) return
  emit('update:activePanelSource', props.activeSlot, kind)
  entryMode.value = kind === 'imported' ? 'panel' : 'affix'
}

let openedSlot = -1
let initialDiscs = ''
let initialCounts = ''
let initialMains = ''
let applyingRecognition = false

watch(() => props.activeSlot, () => {
  if (open.value && openedSlot >= 0 && props.activeSlot !== openedSlot) open.value = false
})

watch(open, (isOpen) => {
  editingDiscs.value = undefined
  buffAdvancedOpen.value = false
  confirmError.value = ''
  openedSlot = isOpen ? props.activeSlot : -1
  if (!isOpen) return
  const slot = editedSlot.value
  if (!slot) return
  const active = slot.panelSources?.active
  entryMode.value = active === 'affixDerived' ? 'affix' : active === 'imported' ? 'panel' : null
  selected.value = {
    agentId: slot.agentId || '',
    rank: slot.rank,
    wengineId: slot.wengineId,
    wengineRefine: slot.wengineRefine,
    twoPieceId: slot.twoPieceDriveDiscId,
    fourPieceId: slot.fourPieceDriveDiscId,
  }
  // 筛选随选中项自动打开（用户口径 2026-10-22）：角色页按角色特性，武器页按音擎的特性 + 稀有度。
  // 取值不在既有筛选项里时留空（不筛），不会出现点不亮的假筛选；规则见 utils/presetPickerAutoFilter.ts。
  const autoFilters = resolvePresetPickerAutoFilters({
    agent: props.agents.find((item) => item.id === selected.value.agentId) ?? null,
    wengine: props.wengines.find((item) => item.id === selected.value.wengineId) ?? null,
  })
  agentRoleFilter.value = autoFilters.agentRoleFilter
  agentElementFilter.value = autoFilters.agentElementFilter
  wengineRoleFilter.value = autoFilters.wengineRoleFilter
  wengineRarityFilter.value = autoFilters.wengineRarityFilter
  agentSearch.value = ''
  wengineSearch.value = ''
  discSearch.value = ''
  if (props.arcade && props.initialTab) activeTab.value = props.initialTab
  else activeTab.value = 'agent'
  activeDiscSet.value = props.initialSet ?? 'four'
  resetDraftPanelFromSlot()
  savedAffixCounts.value = { ...draftAffixCounts }
  initialDiscs = discSignature()
  initialCounts = JSON.stringify(normalizedDraftCounts.value)
  initialMains = JSON.stringify(discInput.value.affixDriveDiscMainStats)
})

// 打开时整体替换对象。手动调影画才重置等级，换人沿用本槽的设置。
watch(
  () => [selected.value, selected.value.rank] as const,
  ([selection, rank], [previous]) => {
    if (open.value && selection === previous && !applyingRecognition) {
      Object.assign(draftSkillTalentLevels, createDefaultSkillTalentLevels(rank))
    }
  }, { flush: 'sync' },
)

function discSignature() {
  const { twoPieceDriveDiscId, fourPieceDriveDiscId, discBuild } = discInput.value
  return JSON.stringify([twoPieceDriveDiscId, fourPieceDriveDiscId, discBuild])
}

// --- Agent tab ---
const agentSearch = ref('')
const agentRoleFilter = ref('')
const agentElementFilter = ref('')

const filteredAgents = computed(() => {
  const kw = agentSearch.value.trim().toLowerCase()
  return props.agents.filter((a) => {
    const byRole = !agentRoleFilter.value || a.profession === agentRoleFilter.value
    const byElement = !agentElementFilter.value || a.element === agentElementFilter.value
    const byKw = !kw || a.name.includes(kw) || a.profession.includes(kw) || a.element.includes(kw)
    return byRole && byElement && byKw
  })
})

const agentChipGroups = computed(() => [
  {
    label: '特性',
    chips: AGENT_ROLES.map((r) => ({ id: `role-${r}`, label: r, active: agentRoleFilter.value === r })),
  },
  {
    label: '属性',
    chips: AGENT_ELEMENTS.map((e) => ({ id: `el-${e}`, label: e, active: agentElementFilter.value === e })),
  },
])

function onAgentChip(id: string) {
  if (id.startsWith('role-')) {
    const v = id.slice(5)
    agentRoleFilter.value = agentRoleFilter.value === v ? '' : v
  } else if (id.startsWith('el-')) {
    const v = id.slice(3)
    agentElementFilter.value = agentElementFilter.value === v ? '' : v
  }
}

function duplicateSelection(id: string) {
  return duplicateAgentIssue(props.teamSlots.map((slot, i) => i === openedSlot ? { agentId: id } : slot))
}

function pickAgent(id: string) {
  confirmError.value = duplicateSelection(id)
  if (!confirmError.value) selected.value.agentId = id
}

// --- Wengine tab ---
const wengineSearch = ref('')
const wengineRoleFilter = ref('')
const wengineRarityFilter = ref('')

const selectableWengines = computed(() => props.wengines.filter((w) => w.id !== 'none'))

const filteredWengines = computed(() => {
  const kw = wengineSearch.value.trim().toLowerCase()
  return selectableWengines.value.filter((w) => {
    const byRarity = !wengineRarityFilter.value || w.rarity === wengineRarityFilter.value
    const byRole = !wengineRoleFilter.value || w.profession === wengineRoleFilter.value
    const byKw = !kw || w.name.includes(kw)
    return byRarity && byRole && byKw
  })
})

const wengineProfessionMatch = computed(() => {
  if (!selectedAgent.value || !selectedWengine.value || selectedWengine.value.id === 'none') {
    return true
  }
  return isWengineProfessionMatch(selectedAgent.value.profession, selectedWengine.value.profession)
})

const wengineChipGroups = computed(() => [
  {
    label: '特性',
    chips: AGENT_ROLES.map((r) => ({
      id: `role-${r}`,
      label: r,
      active: wengineRoleFilter.value === r,
      highlight: selectedAgent.value?.profession === r,
    })),
  },
  {
    label: '稀有度',
    chips: WENGINE_RARITIES.map((r) => ({
      id: `rar-${r}`,
      label: r,
      active: wengineRarityFilter.value === r,
      highlight: false,
    })),
  },
])

function onWengineChip(id: string) {
  if (id.startsWith('role-')) {
    const v = id.slice(5)
    wengineRoleFilter.value = wengineRoleFilter.value === v ? '' : v
  } else if (id.startsWith('rar-')) {
    const v = id.slice(4)
    wengineRarityFilter.value = wengineRarityFilter.value === v ? '' : v
  }
}

function pickWengine(id: string) {
  if (id !== 'none' && selected.value.wengineId === id) {
    selected.value.wengineId = 'none'
    selected.value.wengineRefine = 1
    return
  }
  const firstEquip = selected.value.wengineId === 'none'
  selected.value.wengineId = id
  if (id === 'none') selected.value.wengineRefine = 1
  if (firstEquip && id !== 'none') {
    const we = props.wengines.find((w) => w.id === id)
    if (we && we.rarity !== 'S') {
      selected.value.wengineRefine = 5
    }
  }
}

// --- Disc tab ---
const discSearch = ref('')

const filteredDiscs = computed(() => {
  const kw = discSearch.value.trim().toLowerCase()
  return props.driveDiscs.filter((d) => !kw || d.name.includes(kw))
})

function pickTwoPiece(id: string) {
  selected.value.twoPieceId = selected.value.twoPieceId === id ? 'none' : id
}

function pickFourPiece(id: string) {
  selected.value.fourPieceId = selected.value.fourPieceId === id ? 'none' : id
}

// --- Summary ---
const selectedWengine = computed(() => props.wengines.find((w) => w.id === selected.value.wengineId))
const selectedTwoPiece = computed(() => props.driveDiscs.find((d) => d.id === discInput.value.twoPieceDriveDiscId))
const selectedFourPiece = computed(() => props.driveDiscs.find((d) => d.id === discInput.value.fourPieceDriveDiscId))

// --- 高级设置：本页「对自身」的增益（用户口径 2026-10-22） ---
/**
 * 页面的「按槽位 Buff 勾选」由宿主注入（与局内 Buff 选择器同一份，勾选即时生效）。
 * 没有注入的宿主（如编队卡片里的入口）不显示这个按钮 —— 不猜、不另建一份状态。
 */
const multiSlotBuffSelection = inject<MultiSlotBuffSelection | null>(
  MULTI_SLOT_BUFF_SELECTION_KEY,
  null,
)
const buffAdvancedOpen = ref(false)
/** 高级设置里勾的是哪个槽位：跟当前编辑槽位一致，弹窗内部不再给切人入口 */
const buffAdvancedSlotIndex = ref(props.activeSlot)
watch(
  () => props.activeSlot,
  (index) => {
    buffAdvancedSlotIndex.value = index
  },
)

/**
 * 按**弹窗里的草稿**收集自身增益：用户可能正在把音擎换成另一把，
 * 拿槽位当前（还没导入）的配装去收集，列表会显示成旧音擎的增益。
 */
const draftSelfBuffEffects = computed((): CollectedEffect[] =>
  collectAllBuffEffects({
    ...draftCalcContext.value,
    // 高级设置只调本页对自身的增益：邦布 / 场地 / 额外 Buff 都不在这份列表里
    environmentBuffs: [],
    extraGains: [],
  }),
)

/** 局内预览和高级设置共用编辑中的队伍、局外面板和技能等级，确认前不写回。 */
const panelPreview = computed(() => {
  if (!props.resolvePanelPreview || affixIssue.value || !selected.value.agentId) return null
  const externalPanel = entryMode.value === 'affix' ? draftAffixPanel.value : draftPanelForCalc.value
  if (!externalPanel) return null
  return props.resolvePanelPreview({
    slotIndex: props.activeSlot,
    teamSlots: draftTeamSlots.value,
    externalPanel,
    skillTalentLevels: resolvedDraftLevels.value,
    driveDiscMainStats: discInput.value.affixDriveDiscMainStats,
  })
})
const liveFinalPanel = computed(() => panelPreview.value?.finalPanel ?? null)
const advancedConfigurationParameters = computed(() =>
  buffAdvancedOpen.value ? panelPreview.value?.configurationParameters : undefined,
)

/** 当前页签允许调的增益（角色页=自身、武器页=自身音擎、驱动盘页=自身驱动盘、面板页=三者） */
const advancedBuffEffects = computed(() =>
  filterPresetBuffEffects(draftSelfBuffEffects.value, activeTab.value),
)

function openBuffAdvanced() {
  if (!multiSlotBuffSelection || !advancedBuffEffects.value.length) return
  buffAdvancedSlotIndex.value = props.activeSlot
  buffAdvancedOpen.value = true
}

/** 面板 Tab：确定导入前不画 √（基础面板有攻/生命时也不算已填） */
const panelTabFilled = computed(() => false)

const summary = computed(() => {
  const parts: string[] = []
  if (selectedAgent.value) parts.push(`${selectedAgent.value.name}（${selected.value.rank}影）`)
  if (missingWengine.value) {
    parts.push('缺少音擎 ' + selected.value.wengineId)
  } else if (selectedWengine.value && selectedWengine.value.id !== 'none') {
    const refineLabel = wengineProfessionMatch.value
      ? `精${selected.value.wengineRefine}`
      : '异职·仅基础'
    parts.push(`${selectedWengine.value.name}（${refineLabel}）`)
  } else {
    parts.push('未佩戴武器')
  }
  const discParts: string[] = []
  if (selectedFourPiece.value) discParts.push(`${selectedFourPiece.value.name}（4件）`)
  if (selectedTwoPiece.value && selectedTwoPiece.value.id !== 'none') {
    discParts.push(`${selectedTwoPiece.value.name}（2件）`)
  }
  for (const id of additionalPairs(discInput.value.discBuild)) {
    discParts.push((props.driveDiscs.find(d=>d.id===id)?.name ?? id) + '（2件）')
  }
  const discs = discParts.join(' + ') || (individual.value && effectiveBuild.value?.pieces.length ? '散搭' : '未佩戴驱动盘')
  const character = parts.join('  |  ')
  let detail = ''
  if (!selectedAgent.value) {
    detail = '面板暂无'
  } else if (entryMode.value === null) {
    detail = '未选录入方式'
  } else if (individual.value || entryMode.value === 'affix') {
    if (!props.arcade) {
      detail = individual.value
        ? '已装备 ' + effectiveBuild.value?.pieces.length + ' / 6'
        : '词条 ' + Object.values(draftAffixCounts).reduce((sum, n) => sum + (Number(n) || 0), 0) + ' 条'
    }
  } else if (!committedDraftPanel.value) {
    detail = '面板未配置'
  } else {
    detail = `局外 生命${Math.round(committedDraftPanel.value.hp)} / 攻击${Math.round(committedDraftPanel.value.atk)}`
  }
  return { character, discs, detail }
})

function applyRecognitionToDraft(result: PanelScreenshotRecognition) {
  if (!open.value || openedSlot !== props.activeSlot) return
  const agentId = result.agentId || selected.value.agentId
  confirmError.value = duplicateSelection(agentId)
  if (confirmError.value) return
  const { twoPieceDriveDiscId: two, fourPieceDriveDiscId: four, driveDiscMainStats: mains } = result
  const fields = Object.entries(result.externalPanel).filter(([, value]) => Number.isFinite(value))
  const discs = fields.length ? resolveDiscInput(false) : discInput.value
  const conflicts = discs.discBuild?.individual && (
    (two && two !== discs.twoPieceDriveDiscId) || (four && four !== discs.fourPieceDriveDiscId) ||
    Object.entries(mains ?? {}).some(([key, value]) =>
      value && value !== discs.affixDriveDiscMainStats[key as keyof AffixDriveDiscMainStats])
  )
  const extraPairs = discs.discBuild?.extraPairs
  if (conflicts || (extraPairs?.length && (four || (two && extraPairs.includes(two))))) {
    confirmError.value = '截图与已有盘件或追加套装冲突，请先核对驱动盘。本次识别未应用。'
    return
  }
  const rank = result.rank ?? selected.value.rank
  const { min, max } = skillTalentLevelBoundsForRank(rank)
  const defaults = !editedSlot.value?.skillTalentLevels &&
    isDefaultSkillTalentLevels(draftSkillTalentLevels, selected.value.rank)
  if (!defaults && Object.values(draftSkillTalentLevels).some(level => level < min || level > max)) {
    confirmError.value = '识别的影画与手填技能等级冲突，请先调整影画或等级。本次识别未应用。'
    return
  }

  // 所有可能拒绝整次识别的检查都在写第一项之前完成。
  applyingRecognition = true
  try {
    selected.value.agentId = agentId
    selected.value.rank = rank
    if (defaults) Object.assign(draftSkillTalentLevels, createDefaultSkillTalentLevels(rank))
    if (result.wengineId) selected.value.wengineId = result.wengineId
    if (result.wengineRefine != null) selected.value.wengineRefine = result.wengineRefine
    if (!discs.discBuild?.individual) {
      if (two) selected.value.twoPieceId = two
      if (four) selected.value.fourPieceId = four
      if (mains?.slot4MainStat) draftAffixMains.slot4MainStat = mains.slot4MainStat
      if (mains?.slot5MainStat) draftAffixMains.slot5MainStat = mains.slot5MainStat
      if (mains?.slot6MainStat) draftAffixMains.slot6MainStat = mains.slot6MainStat
    }
    if (fields.length) {
      Object.assign(draftExternalPanel, Object.fromEntries(fields))
      for (const [key] of fields) screenshotFields.value.add(key)
      entryMode.value = 'panel'
      draftFromRecognition = true
      recognitionPanelSignature = JSON.stringify(draftExternalPanel)
    }
    activeTab.value = 'panel'
  } finally {
    applyingRecognition = false
  }
}

const draftRevision = ref(0)
watch([selected, draftExternalPanel, draftSkillTalentLevels, draftAffixCounts, draftAffixMains,
  buildDraft, editingDiscs, entryMode], () => { draftRevision.value++ }, { deep: true, flush: 'sync' })

const trialResult = ref('')
watch([buildDraft, editingDiscs, selected, draftSkillTalentLevels, entryMode, () => props.finalPanelToken], () => {
  trialResult.value = ''
}, { deep:true })
function compareDraft() {
  const slot=props.teamSlots[props.activeSlot]
  const draft=selected.value
  if (!slot?.discBuild?.individual || slot.panelSources?.active !== 'affixDerived') {
    trialResult.value = props.arcade ? '请先保存原有逐盘配置，再试算换盘。' : '请先确定导入原有逐盘配置，再试算换盘。'
    return
  }
  const levels=fillSkillTalentLevels(slot.skillTalentLevels,slot.rank)
  if(slot.agentId!==draft.agentId||slot.wengineId!==draft.wengineId||slot.rank!==draft.rank||
    slot.wengineRefine!==draft.wengineRefine||Object.keys(levels).some(k=>levels[k as keyof SkillTalentLevels]!==draftSkillTalentLevels[k as keyof SkillTalentLevels])){
    trialResult.value='请先确定角色、影画、技能等级和音擎的改动，再单独试算换盘。'
    return
  }
  const build = editingDiscs.value ?? discInput.value.discBuild
  if(!props.trialDiscs || !build)return
  try{
    const {before,after}=props.trialDiscs(build)
    const diff=after-before
    trialResult.value='当前流程总伤（角色配置） '+before.toLocaleString()+' → '+after.toLocaleString()+'（'+(diff>0?'+':'')+diff.toLocaleString()+'）'
  }catch(e){trialResult.value=e instanceof Error?e.message:String(e)}
}
/** 点「确定导入」时的校验提示（空就是空：没有实际内容就不写盘、不生成面板） */
const confirmError = ref('')
const confirmHint = computed(() => {
  if (confirmError.value || affixIssue.value) return confirmError.value || affixIssue.value
  if (entryMode.value === 'panel' && sourceAtSlot.value?.affixDerivedPanel && !individual.value &&
      missingAffixCountKeys(normalizedDraftCounts.value).length) {
    return '词条档数不完整。换人或换装备后需补齐档数，才能再使用词条面板。'
  }
  return ''
})

// 草稿补齐后提示就该消失 —— 否则会一边写着「还缺 12 项」一边已经填满
watch(
  [() => committedDraftPanel.value, () => JSON.stringify(draftAffixMains)],
  () => {
    confirmError.value = ''
  },
)

function confirm() {
  const original = editedSlot.value
  const choice = selected.value
  if (!open.value || !original || openedSlot !== props.activeSlot || !choice.agentId) return
  confirmError.value = duplicateSelection(choice.agentId)
  if (confirmError.value || discIssue.value || affixIssue.value) return
  if (entryMode.value == null) {
    confirmError.value = '先选一种录入方式：面板导入 / 词条导入'
    return
  }
  const { affixCounts, affixDriveDiscMainStats, ...equipment } = discInput.value
  const existing = original.panelSources
  const discChanged = discSignature() !== initialDiscs
  const countsChanged = JSON.stringify(normalizedDraftCounts.value) !== initialCounts
  const mainsChanged = JSON.stringify(affixDriveDiscMainStats) !== initialMains
  const changedEquipment = choice.agentId !== original.agentId || choice.wengineId !== original.wengineId || discChanged
  const enterPanel = entryMode.value === 'panel'
  const recordPanel = enterPanel && (!!recordedFields.value.size || !existing?.importedPanel)
  const changedInputMode = !enterPanel && !!original.discBuild?.individual !== individual.value
  const recordAffix = !enterPanel && (countsChanged || changedInputMode ||
    !existing?.affixDerivedPanel || (mainsChanged && !individual.value))
  const refreshAffix = !!existing?.affixDerivedPanel && (!enterPanel || changedEquipment || mainsChanged)
  const missing = !individual.value && missingAffixCountKeys(normalizedDraftCounts.value).length
  const slot: TeamSlot = {
    agentId: choice.agentId, rank: choice.rank, wengineId: choice.wengineId, wengineRefine: choice.wengineRefine,
    ...equipment,
    skillTalentLevels: original.skillTalentLevels || !isDefaultSkillTalentLevels(resolvedDraftLevels.value, choice.rank)
      ? { ...resolvedDraftLevels.value } : undefined,
  }
  const canBuild = !missing && !!selectedAgent.value && hasAvailableAffixEquipment(slot, props.wengines, props.driveDiscs)
  if (!canBuild && (recordAffix || (refreshAffix && !enterPanel))) {
    confirmError.value = '词条面板缺少角色、装备或词条，请补齐后确认。'
    return
  }

  let sources = existing
  const importedAt = Date.now()
  if (recordPanel) {
    const panel = committedDraftPanel.value
    if (!panel) {
      const labels = missingExternalPanelInputs(draftExternalPanel).map(item => item.label)
      confirmError.value = '面板还缺 ' + labels.join('、')
      return
    }
    if (isPlaceholderExternalPanel(panel)) {
      confirmError.value = '请先填写或识别面板，再' + confirmLabel.value
      return
    }
    sources = writePanelSource(sources, 'imported', panel, {
      importedAt, source: draftFromRecognition ? 'screenshot' : 'manual',
      importedConvertBaked: draftImportedConvertBaked.value,
    })
  }
  if (recordAffix) {
    sources = writePanelSource(sources, 'affixDerived', draftAffixPanel.value, { importedAt, source: 'affix' })
  } else if (refreshAffix && sources) {
    // 仅重算依赖值，不改变导入时间。缺失输入时清除失效结果，保留录入项。
    sources = { ...sources, affixDerivedPanel: canBuild ? draftAffixPanel.value : undefined }
    if (missing) sources.affixCounts = normalizedDraftCounts.value
  }
  if (recordAffix || mainsChanged || (recordPanel && !sources?.affixDriveDiscMainStats)) {
    sources = writeAffixInputsIntoSource(sources, {
      affixCounts: recordAffix ? affixCounts : undefined, affixDriveDiscMainStats,
    })
  }
  slot.panelSources = setActivePanelSource(sources, enterPanel ? 'imported' : 'affixDerived')
  const candidate = props.teamSlots.map((member, index) => index === openedSlot ? slot : member)
  confirmError.value = teamSlotStructureIssue({ teamSlots: candidate })
  if (confirmError.value) return
  emit('confirm', { ...JSON.parse(JSON.stringify(slot)), targetSlot: openedSlot })
  open.value = false
}

const canConfirm = computed(() => !!selected.value.agentId && !missingWengine.value)

// 遮罩点击关闭：只有「按下 + 松开都在遮罩上」才关，拖选文字/拖滑块出界松手不误关
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => {
  open.value = false
})
</script>

<template>
  <!-- Summary trigger button -->
  <button v-if="!hideTrigger" type="button" class="unified-trigger" @click="open = true">
    <span class="trigger-label">{{ arcade ? (editingSlot ? '编辑' : '添加') : '导入' }}</span>
    <span class="trigger-hint">选择角色/武器/驱动盘/面板</span>
  </button>

  <!-- Modal -->
  <Teleport to="body">
    <component
      :is="arcade ? 'dialog' : 'div'"
      v-if="open"
      ref="mask"
      :class="arcade ? 'arc-preset' : 'unified-overlay'"
      :role="arcade ? 'dialog' : 'presentation'"
      :aria-label="arcade ? pickerTitle : undefined"
      @cancel.prevent="open = false"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
    >
      <div :class="arcade ? 'arc-import-window' : 'unified-modal'"
        :role="arcade ? undefined : 'dialog'" :aria-modal="arcade ? undefined : true" :aria-label="pickerTitle">
        <!-- Header -->
        <header class="modal-header">
          <h2><ArcadeIcon v-if="arcade" name="team" :size="22" />{{ pickerTitle }}</h2>
          <span v-if="arcade" class="preset-slot">槽位 0{{ activeSlot + 1 }} · {{ selectedAgent?.name || '未选择角色' }}</span>
          <button type="button" class="close-btn" aria-label="关闭" @click="open = false">&times;</button>
        </header>

        <!-- Tabs -->
        <nav class="tab-bar">
          <button
            class="tab-btn"
            :class="{ active: activeTab === 'agent' }"
            @click="activeTab = 'agent'"
          >
            角色
            <span v-if="selectedAgent" class="tab-check">&check;</span>
          </button>
          <button
            class="tab-btn"
            :class="{ active: activeTab === 'wengine' }"
            @click="activeTab = 'wengine'"
          >
            {{ arcade ? '音擎' : '武器' }}
            <span v-if="selectedWengine && selectedWengine.id !== 'none'" class="tab-check">&check;</span>
          </button>
          <button
            class="tab-btn"
            :class="{ active: activeTab === 'disc' }"
            @click="activeTab = 'disc'"
          >
            驱动盘
            <span v-if="selectedTwoPiece || selectedFourPiece" class="tab-check">&check;</span>
          </button>
          <button
            class="tab-btn"
            :class="{ active: activeTab === 'panel' }"
            @click="activeTab = 'panel'"
          >
            面板
            <span v-if="panelTabFilled" class="tab-check">&check;</span>
          </button>
        </nav>

        <!-- Tab: Agent -->
        <div v-if="activeTab === 'agent'" class="tab-panel">
          <div class="tab-filters">
            <div class="tab-toolbar">
              <input v-model="agentSearch" type="search" class="search" placeholder="搜索代理人…" />
            </div>
            <div v-for="group in agentChipGroups" :key="group.label" class="chip-group">
              <p class="chip-group-label">{{ group.label }}</p>
              <div class="chip-row">
                <button
                  v-for="chip in group.chips"
                  :key="chip.id"
                  type="button"
                  class="chip"
                  :class="{ active: chip.active }"
                  @click="onAgentChip(chip.id)"
                >
                  {{ chip.label }}
                </button>
              </div>
            </div>
            <!-- Rank selector (always rendered; visibility hidden when no agent to hold row height) -->
            <div class="rank-bar" :class="{ 'rank-bar-hidden': !selectedAgent }">
              <span class="rank-label">{{ selectedAgent ? selectedAgent.name + ' · ' : '' }}影画</span>
              <input
                type="range"
                min="0"
                max="6"
                step="1"
                class="rank-slider"
                :value="selected.rank"
                @input="selected.rank = Number(($event.target as HTMLInputElement).value)"
              />
              <span class="rank-badge">{{ selected.rank }}影</span>
            </div>
          </div>
          <div class="tab-grid-wrap">
            <div class="item-grid">
              <button
                v-for="item in filteredAgents"
                :key="item.id"
                type="button"
                class="item-cell"
                :class="{ active: selected.agentId === item.id }"
                @click="pickAgent(item.id)"
              >
                <CalculatorAvatar class="item-avatar" :avatar-image="item.avatar_image" :name="item.name" />
                <span class="item-name">{{ item.name }}</span>
              </button>
            </div>
            <p v-if="!filteredAgents.length" class="empty-hint">无匹配角色</p>
          </div>
        </div>

        <!-- Tab: Wengine -->
        <div v-if="activeTab === 'wengine'" class="tab-panel">
          <div class="tab-filters">
            <div class="tab-toolbar">
              <input v-model="wengineSearch" type="search" class="search" placeholder="搜索音擎…" />
            </div>
            <div v-for="group in wengineChipGroups" :key="group.label" class="chip-group">
              <p class="chip-group-label">{{ group.label }}</p>
              <div class="chip-row">
                <button
                  v-for="chip in group.chips"
                  :key="chip.id"
                  type="button"
                  class="chip"
                  :class="{ active: chip.active, highlight: chip.highlight }"
                  @click="onWengineChip(chip.id)"
                >
                  {{ chip.label }}
                </button>
              </div>
            </div>
            <!-- Refine selector (always rendered; visibility hidden when no wengine) -->
            <div
              class="rank-bar"
              :class="{
                'rank-bar-hidden': !selectedWengine || selectedWengine.id === 'none',
                'rank-bar-off-spec': selectedWengine && !wengineProfessionMatch,
              }"
            >
              <span class="rank-label">
                {{ selectedWengine && selectedWengine.id !== 'none' ? selectedWengine.name + ' · ' : '' }}精炼
              </span>
              <input
                type="range"
                min="1"
                max="5"
                step="1"
                class="rank-slider"
                :value="selected.wengineRefine"
                :disabled="!wengineProfessionMatch"
                @input="selected.wengineRefine = Number(($event.target as HTMLInputElement).value)"
              />
              <span class="rank-badge">
                {{ wengineProfessionMatch ? `精${selected.wengineRefine}` : '仅基础' }}
              </span>
            </div>
          </div>
          <div class="tab-grid-wrap">
            <div class="item-grid">
              <button
                type="button"
                class="item-cell"
                :class="{ active: !selected.wengineId || selected.wengineId === 'none' }"
                @click="pickWengine('none')"
              >
                <span class="item-placeholder">—</span>
                <span class="item-name">不佩戴</span>
              </button>
              <button
                v-for="item in filteredWengines"
                :key="item.id"
                type="button"
                class="item-cell"
                :class="{
                  active: selected.wengineId === item.id,
                  'off-spec-wengine': selectedAgent && !isWengineProfessionMatch(selectedAgent.profession, item.profession),
                }"
                @click="pickWengine(item.id)"
              >
                <CalculatorAvatar class="item-avatar" :avatar-image="item.avatar_image" :name="item.name" />
                <span class="item-name">{{ item.name }}</span>
              </button>
            </div>
            <p v-if="!filteredWengines.length" class="empty-hint">无匹配音擎</p>
          </div>
        </div>

        <!-- Tab: Drive Discs -->
        <div v-if="activeTab === 'disc'" class="tab-panel">
          <div class="tab-filters">
            <div class="tab-toolbar">
              <input v-model="discSearch" type="search" class="search" placeholder="搜索驱动盘…" />
              <div v-if="arcade && !individual" class="disc-target">
                <button type="button" :aria-pressed="activeDiscSet === 'four'" @click="activeDiscSet = 'four'">
                  4 件套 <DiscSetText :sets="driveDiscs" :text="selectedFourPiece?.name || '不佩戴'" />
                </button>
                <button type="button" :aria-pressed="activeDiscSet === 'two'" @click="activeDiscSet = 'two'">
                  2 件套 <DiscSetText :sets="driveDiscs" :text="selectedTwoPiece?.name || '不佩戴'" />
                </button>
              </div>
            </div>
          </div>
          <div class="tab-grid-wrap">
            <p v-if="individual" class="empty-hint">逐盘录入中，套装由各盘件数决定。{{ arcade ? '在「面板」页点「调整驱动盘」即可换盘。' : '请在面板页更换单盘。' }}</p>
            <div v-else class="disc-stack">
              <div v-show="!arcade || activeDiscSet === 'four'" class="disc-col">
                <header class="disc-col-header">
                  <h3>4 件套</h3>
                  <p>含该套装 2 件套效果</p>
                </header>
                <div class="item-grid">
                  <button
                    type="button"
                    class="item-cell"
                    :class="{ active: !selected.fourPieceId || selected.fourPieceId === 'none' }"
                    @click="pickFourPiece('none')"
                  >
                    <span class="item-placeholder">—</span>
                    <span class="item-name">不佩戴</span>
                  </button>
                  <button
                    v-for="item in filteredDiscs"
                    :key="item.id"
                    type="button"
                    class="item-cell"
                    :class="{ active: selected.fourPieceId === item.id }"
                    @click="pickFourPiece(item.id)"
                  >
                    <CalculatorAvatar class="item-avatar" :avatar-image="item.avatar_image" :name="item.name" />
                    <span class="item-name">{{ item.name }}</span>
                  </button>
                </div>
              </div>
              <div v-show="!arcade || activeDiscSet === 'two'" class="disc-col">
                <header class="disc-col-header">
                  <h3>2 件套</h3>
                  <p>额外 2 件套套装；与 4 件套同套时不重复计入</p>
                </header>
                <div class="item-grid">
                  <button
                    type="button"
                    class="item-cell"
                    :class="{ active: !selected.twoPieceId || selected.twoPieceId === 'none' }"
                    @click="pickTwoPiece('none')"
                  >
                    <span class="item-placeholder">—</span>
                    <span class="item-name">不佩戴</span>
                  </button>
                  <button
                    v-for="item in filteredDiscs"
                    :key="item.id"
                    type="button"
                    class="item-cell"
                    :class="{ active: selected.twoPieceId === item.id }"
                    @click="pickTwoPiece(item.id)"
                  >
                    <CalculatorAvatar class="item-avatar" :avatar-image="item.avatar_image" :name="item.name" />
                    <span class="item-name">{{ item.name }}</span>
                  </button>
                </div>
              </div>
            </div>
            <p v-if="!filteredDiscs.length" class="empty-hint">无匹配驱动盘</p>
          </div>
        </div>

        <!-- Tab: Panel -->
        <div v-if="activeTab === 'panel'" class="tab-panel tab-panel--panel">
          <div class="tab-grid-wrap tab-grid-wrap--panel">
            <div v-if="!selected.agentId" class="panel-locked-state" role="status">
              <p class="panel-locked-title">{{ arcade ? '请先选择角色' : '面板暂不可导入' }}</p>
              <p class="panel-locked-desc">请先在「角色」Tab 选择代理人，再录入或识别局外面板。</p>
            </div>
            <div v-else-if="entryMode === null" class="panel-locked-state" role="status">
              <p class="panel-locked-title">{{ arcade ? '首次录入角色面板' : '当前角色首次导入面板' }}</p>
              <p class="panel-locked-desc">
                两种录入方式严格区分、独立保存<br />
                请选一种：
              </p>
              <div class="entry-mode-row">
                <button type="button" class="entry-mode-tab" @click="entryMode = 'panel'">
                  面板导入
                </button>
                <button type="button" class="entry-mode-tab" @click="entryMode = 'affix'">
                  词条导入
                </button>
              </div>
            </div>
            <div v-else class="panel-import-stack">
              <div class="panel-source-stack">
                <div class="panel-source-bar">
                  <span class="panel-source-title">面板来源</span>
                  <button
                    v-for="item in switchablePanelSources"
                    :key="item.kind"
                    type="button"
                    class="panel-source-btn"
                    :class="{ active: item.active }"
                    :aria-pressed="item.active"
                    :title="(item.active ? '当前使用这份' : '切换为这份') + (arcade && item.importedAt ? ' · ' + formatPanelImportedAt(item.importedAt) : '')"
                    @click="switchActivePanelSource(item.kind)"
                  >
                    <span v-if="item.active" class="panel-source-current">当前 · </span>{{ item.label }}
                    <span v-if="item.importedAt" class="panel-source-time">
                      · {{ formatPanelImportedAt(item.importedAt) }}
                    </span>
                  </button>
                  <span v-if="!switchablePanelSources.length" class="panel-source-empty">
                    还没有面板数据 —— 请在下方录入或截图识别后点「{{ confirmLabel }}」
                  </span>
                </div>
                <PanelScreenshotUploadSection
                  :arcade="arcade"
                  embedded
                  :agents="agents"
                  :wengines="wengines"
                  :drive-discs="driveDiscs"
                  :draft-revision="draftRevision"
                  @apply-recognition="applyRecognitionToDraft"
                />
              </div>
              <SlotPanelEntryForm
                :arcade="arcade"
                @pending-input="draftRevision++"
                :external-panel="draftExternalPanel"
                @update:external-panel="Object.assign(draftExternalPanel, $event)"
                :affix-counts="draftAffixCounts"
                @update:affix-counts="Object.assign(draftAffixCounts, $event)"
                :affix-drive-disc-main-stats="draftAffixMains"
                @update:disc-element="buildDraft.element = $event"
                @update:affix-drive-disc-main-stats="Object.assign(draftAffixMains, $event)"
                :skill-talent-levels="draftSkillTalentLevels"
                @update:skill-talent-levels="Object.assign(draftSkillTalentLevels, $event)"
                :calc-mode="entryMode ?? 'panel'"
                @update:calc-mode="entryMode = $event"
                :agents="agents"
                :wengines="wengines"
                :drive-discs="driveDiscs"
                :agent-id="selected.agentId"
                :agent-rank="selected.rank"
                :wengine-id="selected.wengineId"
                :disc-build="discInput.discBuild"
                :two-piece-id="discInput.twoPieceDriveDiscId"
                :four-piece-id="discInput.fourPieceDriveDiscId"
                :final-panel="liveFinalPanel"
                :convert-source-marks="draftConvertSourceMarks"
                :baked-convert-notes="draftImportedConvertNotes"
              >
                <DiscInventoryPicker v-if="!arcade && individual && open" v-model="buildDraft" :sets="driveDiscs"
                  :team="teamSlots" :active="activeSlot" :agents="agents" />
                <DriveDiscEditor v-model="buildDraft" :arcade="arcade" :sets="driveDiscs" :four="selected.fourPieceId"
                  :two="selected.twoPieceId">
                  <template v-if="arcade && individual" #actions>
                    <button type="button" class="adjust-discs" @click="adjustDiscs">调整驱动盘</button>
                  </template>
                  <template v-if="arcade && individual" #overview>
                    <ArcadeDiscSummary :pieces="buildDraft.pieces" :sets="driveDiscs" :summary="discAffixes"
                      :profession="selectedAgent?.profession" />
                  </template>
                </DriveDiscEditor>
                <ArcadeDiscAdjust v-if="arcade && individual && editingDiscs" v-model="editingDiscs"
                  :sets="driveDiscs" :team="teamSlots" :active="activeSlot" :agents="agents"
                  :issue="editingDiscIssue" :can-compare="!!trialDiscs" :result="trialResult" :profession="selectedAgent?.profession"
                  @compare="compareDraft" @close="editingDiscs = undefined" @finish="finishDiscAdjustment" />
                <div v-if="!arcade && individual && trialDiscs">
                  <button type="button" class="entry-mode-tab" :disabled="!!discIssue" @click="compareDraft">试算换盘</button>
                  <span role="status"> {{trialResult}}</span>
                </div>
              </SlotPanelEntryForm>
            </div>
          </div>
        </div>

        <!-- Bottom bar -->
        <footer class="modal-footer">
          <div class="footer-summary">
            <p class="summary-title">{{ arcade ? '配置预览' : '导入预览' }}</p>
            <p class="summary-text">
              {{ summary.character }} |
              <DiscSetText v-if="arcade" :sets="driveDiscs" :text="summary.discs" />
              <template v-else>{{ summary.discs }}</template>
              <template v-if="summary.detail"> | {{ summary.detail }}</template>
            </p>
            <p v-if="discIssue" class="summary-hint">{{ discIssue }}</p>
            <p v-else-if="confirmHint" class="summary-hint">{{ confirmHint }}</p>
          </div>
          <div class="footer-actions">
            <button
              v-if="arcade || (multiSlotBuffSelection && advancedBuffEffects.length)"
              :disabled="!multiSlotBuffSelection || !advancedBuffEffects.length"
              type="button"
              class="advanced-buff-btn"
              title="只列出本页物件作用在自己身上的增益；队友 / 全队增益仍到「选择 Buff」里调"
              @click="openBuffAdvanced"
            >
              高级设置
            </button>
            <button type="button" class="cancel-btn" @click="open = false">取消</button>
            <button type="button" class="confirm-btn" :disabled="!canConfirm || !!discIssue" @click="confirm">
              {{ confirmLabel }}
            </button>
          </div>
        </footer>

        <!-- 高级设置：复用「选择 Buff」界面，只喂本页自身的增益（勾选即时生效，改的是同一份状态） -->
        <BuffEffectPickerModal
          v-if="multiSlotBuffSelection"
          :arcade="arcade"
          v-model:open="buffAdvancedOpen"
          :multi-selection="multiSlotBuffSelection"
          v-model:view-slot-index="buffAdvancedSlotIndex"
          :effects="advancedBuffEffects"
          :team-slots="draftTeamSlots"
          :agents="agents"
          :configuration-parameters="advancedConfigurationParameters"
        />
      </div>
    </component>
  </Teleport>
</template>

<style scoped>
.panel-source-stack { display: contents }
/* === Layout + dark default === */
.unified-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(0, 0, 0, 0.55);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.unified-modal {
  width: 1100px;
  height: 780px;
  max-width: calc(100vw - 2rem);
  max-height: calc(100vh - 2rem);
  border: 1px solid #2d323a;
  border-radius: 14px;
  background: linear-gradient(180deg, #171a1f 0%, #12151a 100%);
  color: #e4e8ef;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.5);
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.85rem 1rem;
  border-bottom: 1px solid #2d323a;
  flex-shrink: 0;
}

.modal-header h2 {
  margin: 0;
  font-size: 1rem;
  color: #f0f2f6;
}

.close-btn {
  border: none;
  background: transparent;
  color: #9aa3b0;
  font-size: 1.4rem;
  line-height: 1;
  cursor: pointer;
}

.close-btn:hover {
  color: #f0f2f6;
}

.tab-bar {
  display: flex;
  gap: 0;
  border-bottom: 1px solid #2d323a;
  flex-shrink: 0;
}

.tab-btn {
  flex: 1;
  padding: 0.55rem 0.75rem;
  border: none;
  background: transparent;
  color: #9aa3b0;
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
}

.tab-btn.active {
  color: #c9a55c;
  border-bottom-color: #c9a55c;
}

.tab-check {
  color: #4caf50;
  font-size: 0.75rem;
}

/* Tab panel: split into fixed top (filters) + scrollable bottom (grid) */
.tab-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.tab-filters {
  flex-shrink: 0;
  padding: 0.95rem 1.1rem 0.7rem;
  border-bottom: 1px solid #2d323a;
}

.tab-grid-wrap {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 0.85rem 1rem 1rem;
}

.tab-grid-wrap--panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.panel-import-stack {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

/* 当前使用哪一份面板（面板导入 / 词条导入）：点一下即切换，不用重新导入 */
.panel-source-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  font-size: 0.78rem;
}

.panel-source-title {
  color: #8b97a8;
}

.panel-source-btn {
  padding: 0.15rem 0.55rem;
  border: 1px solid #3a4658;
  border-radius: 999px;
  background: transparent;
  color: #cbd5e1;
  cursor: pointer;
  font-size: 0.78rem;
}

.panel-source-btn.active {
  border-color: #7dd3a0;
  color: #7dd3a0;
}

.panel-source-empty {
  color: #6b7688;
}

.panel-locked-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  min-height: 16rem;
  padding: 1.5rem 1.25rem;
  border: 1px dashed #3a4250;
  border-radius: 12px;
  background: #14181f;
  text-align: center;
}

.panel-locked-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 700;
  color: #c9a55c;
}

.panel-locked-desc {
  margin: 0;
  max-width: 22rem;
  font-size: 0.8rem;
  line-height: 1.45;
  color: #9aa3b0;
}

.tab-toolbar {
  margin-bottom: 0.55rem;
}

.search {
  width: 100%;
  border: 1px solid #343a44;
  border-radius: 8px;
  background: #0f1217;
  color: #edf0f5;
  padding: 0.6rem 0.8rem;
  font-size: 0.92rem;
}

.search:focus {
  outline: none;
  border-color: #c9a55c;
}

.chip-group {
  margin-bottom: 0.5rem;
}

.chip-group-label {
  margin: 0 0 0.25rem;
  font-size: 0.74rem;
  color: #9aa3b0;
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.chip {
  border: 1px solid #343a44;
  border-radius: 999px;
  background: #12161d;
  color: #d5dae4;
  padding: 0.35rem 0.8rem;
  font-size: 0.82rem;
  line-height: 1;
  cursor: pointer;
}

.chip.active {
  border-color: #c9a55c;
  background: rgba(201, 165, 92, 0.14);
  color: #f0d7a2;
}
.chip.highlight {
  border: 1px dashed #4a90d9 !important;
}

/* Rank / Refine bar (now in top-fixed area, always visible) */
.rank-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  margin-top: 0.2rem;
  margin-bottom: 0.2rem;
  padding: 0.4rem 0.7rem;
  border: 1px solid #34302a;
  border-radius: 8px;
  background: #14120f;
  width: auto;
}

.rank-bar-hidden {
  visibility: hidden;
  pointer-events: none;
}

.rank-label {
  font-size: 0.8rem;
  color: #d8c39a;
  font-weight: 600;
  white-space: nowrap;
}

.rank-slider {
  width: 110px;
  accent-color: #c9a55c;
}

.rank-bar-off-spec {
  border-color: #5a4a31;
}

.item-cell.off-spec-wengine:not(.active) {
  border-style: dashed;
  opacity: 0.92;
}

.rank-slider:disabled {
  opacity: 0.4;
}

.rank-badge {
  min-width: 2.4rem;
  text-align: center;
  border: 1px solid #5a4a31;
  border-radius: 999px;
  padding: 0.15rem 0.5rem;
  font-size: 0.76rem;
  color: #d8c39a;
  font-weight: 600;
  background: #1a1510;
}

/* Item grid (scrollable) */
.item-grid {
  display: grid;
  grid-template-columns: repeat(9, 1fr);
  gap: 0.6rem;
}

.item-cell {
  border: 1px solid #2d323a;
  border-radius: 10px;
  background: #10141a;
  color: #e4e8ef;
  padding: 0.7rem 0.4rem 0.55rem;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 0.4rem;
}

.item-cell.active {
  border-color: #c9a55c;
  background: rgba(201, 165, 92, 0.08);
}

.item-avatar :deep(.calculator-avatar) {
  width: 72px;
  height: 72px;
  border-radius: 10px;
}

.item-placeholder {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: #1a1f27;
  color: #7d8796;
  font-size: 0.75rem;
}

.item-name {
  font-size: 0.85rem;
  text-align: center;
  line-height: 1.2;
  max-width: 100px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.empty-hint {
  margin: 0.6rem 0 0;
  font-size: 0.78rem;
  color: #9aa3b0;
  text-align: center;
}

/* Disc tab stack */
.disc-stack {
  display: flex;
  flex-direction: column;
  gap: 0.95rem;
}

.disc-col-header {
  margin-bottom: 0.4rem;
}

.disc-col-header h3 {
  margin: 0;
  font-size: 0.9rem;
  color: #f0f2f6;
  font-weight: 700;
}

.disc-col-header p {
  margin: 0.18rem 0 0;
  font-size: 0.72rem;
  color: #9aa3b0;
}

.modal-footer {
  border-top: 1px solid #2d323a;
  padding: 0.65rem 1rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-shrink: 0;
  background: #14171d;
}

.footer-summary {
  min-width: 0;
  flex: 1;
}

.summary-title {
  margin: 0 0 0.18rem;
  font-size: 0.72rem;
  color: #c9a55c;
  font-weight: 600;
}

.summary-text {
  margin: 0;
  font-size: 0.8rem;
  color: #d5dae4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.footer-actions {
  display: flex;
  gap: 0.5rem;
  flex-shrink: 0;
}

.cancel-btn {
  padding: 0.42rem 1rem;
  border: 1px solid #3a3e47;
  border-radius: 8px;
  background: #12161d;
  color: #d5dae4;
  font-size: 0.84rem;
  cursor: pointer;
}

.cancel-btn:hover {
  background: #1a1f27;
}

/* 高级设置：与「取消」同款正常按钮（用户 2026-10-22：不要虚线） */
.advanced-buff-btn {
  padding: 0.42rem 0.9rem;
  border: 1px solid #3a3e47;
  border-radius: 8px;
  background: #12161d;
  color: #d5dae4;
  font-size: 0.84rem;
  cursor: pointer;
}

.advanced-buff-btn:hover {
  background: #1a1f27;
}

.confirm-btn {
  padding: 0.42rem 1.25rem;
  border: none;
  border-radius: 8px;
  background: linear-gradient(180deg, #c9a55c 0%, #a8863e 100%);
  color: #1a1510;
  font-size: 0.84rem;
  font-weight: 700;
  cursor: pointer;
}

.confirm-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.confirm-btn:not(:disabled):hover {
  background: linear-gradient(180deg, #d8b56c 0%, #b8964e 100%);
}

.unified-trigger {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.65rem;
  width: 100%;
  padding: 0.65rem 1rem;
  border: 1px dashed #3a3e47;
  border-radius: 12px;
  background: #12161d;
  cursor: pointer;
  font: inherit;
  transition:
    border-color 0.2s,
    background-color 0.2s;
}

.unified-trigger:hover {
  border-color: #c9a55c;
  background: #1a1f27;
}

.trigger-label {
  font-size: 0.92rem;
  font-weight: 700;
  color: #c9a55c;
}

.trigger-hint {
  font-size: 0.78rem;
  color: #9aa3b0;
}

:global([data-theme='light']) .unified-overlay {
  background: rgba(40, 70, 95, 0.28);
}

:global([data-theme='light']) .unified-modal {
  border-color: #b7d3e8;
  background: linear-gradient(180deg, #f7fbfe 0%, #eaf4fb 100%);
  color: #16324a;
  box-shadow: 0 12px 36px rgba(22, 50, 74, 0.18);
}

:global([data-theme='light']) .modal-header,
:global([data-theme='light']) .tab-bar,
:global([data-theme='light']) .tab-filters,
:global([data-theme='light']) .modal-footer {
  border-color: #c5d7e8;
}

:global([data-theme='light']) .modal-header h2,
:global([data-theme='light']) .disc-col-header h3 {
  color: #16324a;
}

:global([data-theme='light']) .tab-btn {
  color: #4d6a80;
}

:global([data-theme='light']) .tab-btn.active {
  color: #8a6a2e;
  border-bottom-color: #c9a55c;
}

:global([data-theme='light']) .search,
:global([data-theme='light']) .item-cell,
:global([data-theme='light']) .chip,
:global([data-theme='light']) .advanced-buff-btn,
:global([data-theme='light']) .cancel-btn {
  border-color: #b7d3e8;
  background: #ffffff;
  color: #16324a;
}

:global([data-theme='light']) .item-cell.active,
:global([data-theme='light']) .chip.active {
  border-color: #c9a55c;
  background: rgba(201, 165, 92, 0.14);
  color: #6a4e1d;
}

:global([data-theme='light']) .rank-bar {
  border-color: #e0c88a;
  background: #fff8ea;
}

:global([data-theme='light']) .rank-label,
:global([data-theme='light']) .rank-badge,
:global([data-theme='light']) .summary-title {
  color: #8a6a2e;
}

:global([data-theme='light']) .summary-text,
:global([data-theme='light']) .chip-group-label,
:global([data-theme='light']) .empty-hint,
:global([data-theme='light']) .disc-col-header p,
:global([data-theme='light']) .trigger-hint {
  color: #4d6a80;
}

:global([data-theme='light']) .panel-locked-state {
  border-color: #b7d3e8;
  background: #ffffff;
}

:global([data-theme='light']) .panel-locked-title {
  color: #8a6a2e;
}

:global([data-theme='light']) .panel-locked-desc {
  color: #4d6a80;
}

:global([data-theme='light']) .modal-footer {
  background: #eef6fc;
}

:global([data-theme='light']) .unified-trigger {
  border-color: #b7d3e8;
  background: #f7fbfe;
}

:global([data-theme='light']) .unified-trigger:hover {
  border-color: #c9a55c;
  background: #fff8ea;
}

/* Responsive */
@media (max-width: 768px) {
  .unified-modal {
    width: 100vw;
    height: 100vh;
    max-width: 100vw;
    max-height: 100vh;
    border-radius: 0;
  }

  .modal-footer {
    flex-direction: column;
    align-items: stretch;
  }

  .footer-actions {
    justify-content: flex-end;
  }
}
</style>
