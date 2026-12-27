<script setup lang="ts">
import { resolveSkillReference, eventParticipants, gainTargetSkillIds } from '@shared/skillFlowArchive.js'
import { presetGroupIssue } from '@shared/presetSkillGroup.js'
import { createFlowEntry, createPresetFlowEntries, reserveFlowId } from '@/utils/flowIds'
import { resourceRecoveryRows } from '@/utils/calculatorUi'
import { isDirectSkillType, defaultDirectSkillType } from '@shared/skillDefinition.js'
import { buildEventZoneDisplay, describeEventSkillMultiplier } from '@/utils/eventDamageSourceTips'
import { skillCalcZoneGroup } from '@/utils/skillCalcZones'
import InfoTip from '@/components/common/InfoTip.vue'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch, watchEffect } from 'vue'
import { useZoneTip } from '@/composables/useZoneTip'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import FlowListRange from './FlowListRange.vue'
import FlowBlankLine from './FlowBlankLine.vue'
import FlowEditorGroupBar from './FlowEditorGroupBar.vue'
import { editFlowField, useFlowSequence, type FlowEditField } from '@/composables/useFlowSequence'
import { flowDamageLabels, flowRowOptions, useFlowLayout } from '@/composables/useFlowLayout'
import { buildSkillFlowDamageAnalysis, sumHitDamagesForEntry } from '@/utils/skillFlowDamageAnalysis'
import FlowPopover from './FlowPopover.vue'
import SkillFlowDialog from './SkillFlowDialog.vue'
import type { TeamSlot } from '@/components/calculator/DamageCalcPage.vue'
import type {
  AgentBuffDoc,
  Skill,
  SkillDamageType,
  SkillTypeId,
} from '@/types/calculator'
import type {
  FlowBlankRow,
  FlowEntry,
  PreparedSkill,
  SchemeSlot,
} from '@/types/damageCalcHistory'
import SkillFlowCard from '@/components/calculator/SkillFlowCard.vue'
import { skillTypeIcon } from '@/utils/skillTypeIcons'
import SkillFlowStatsPanel from '@/components/calculator/SkillFlowStatsPanel.vue'
import type { CalculatorWorkspace } from '@/components/calculator/calculatorWorkspace'
import type { SkillFlowCalculationDetail } from '@/utils/skillFlowCalculation'
import SkillDefinitionForm from '@/components/calculator/SkillDefinitionForm.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { findSchemeSkillReferences } from '@/utils/damageCalcCatalog'
import type { DamageCalcResult } from '@/utils/damageCalc'
import {
  DAMAGE_EVENT_KIND_OPTIONS,
  isTurbulenceWindTrigger,
} from '@/utils/damageEvent'
import {
  resolveEventElement,
  ensureSchemeSlots,
  getHitSkipReason,
  resolveFlowEntryCount,
  resolveFlowStaggerPhase,
  skillNeedsDualAgents,
  summarizeFlowHit,
  type ResolvedHit,
} from '@/utils/resolvedHit'
import { AGENT_ELEMENTS } from '@/utils/calculatorUi'
import { isLuminousAgent } from '@/utils/remielUtils'
import {
  formatSkillMultZoneAsPercent,
  filterUnitZoneRows,
  pickSkillMultPercentRatio,
  DISORDER_SECTION_META,
  disorderSectionOf,
  disorderTermOrder,
  splitZoneTailRows,
  type SkillCalcZoneRow,
} from '@/utils/skillCalcZones'
import type { StatSourceGroup } from '@/utils/statSourceTips'
import { createCustomSkillId } from '@/utils/skillLibrary'
import {
  clearSkillNoteOverride,
  hasSkillNoteOverride,
  resolveSkillNote,
  setSkillNoteOverride,
} from '@/utils/skillNoteOverrides'
import {
  normalizeSkillIntrinsicMultipliers as normalizeIntrinsicMultipliers,
  normalizeSkillMultiplierDefinition,
  resolveSkillMultiplierSettings,
} from '@shared/skillDefinition.js'
import { skillTypeLabelsForDisplay } from '@/utils/skillTypes'
import { skillEventMultiplierSource } from '@/utils/skillMultiplierDisplay'
import {
  resolveEffectiveBaseMult,
  type SkillTalentLevels,
} from '@/utils/skillTalentLevels'

import { teamSlotDisplayLabel } from '@/utils/teamSlotLabel'
import { formatStat as formatPanelStat, withBaseSharpenForDisplay } from '@/utils/teamPanelPreview'
import type { PanelStats } from '@/types/calculatorPanel'
import type { AgentPanelSourceKind } from '@/types/damageCalcHistory'
import { AGENT_PANEL_SOURCE_LABELS, AGENT_PANEL_SOURCE_ORDER } from '@/utils/agentPanelSources'
import type { SkillFlowDisplayOption } from '@/utils/skillFlowPanelSource'
import {
  type CollectedEffect,
  type ConvertResolveInputs,
  type MultiSlotBuffSelection,
} from '@/utils/panelBuffCalc'
import type { FlowBuffOverride } from '@/types/damageCalcHistory'
import SkillBuffOverrideModal from '@/components/calculator/SkillBuffOverrideModal.vue'
import FlowBuffTableModal from '@/components/calculator/FlowBuffTableModal.vue'
import { editFlowBuffRange, type FlowBuffBoard } from '@/utils/flowBuffEditing'
import {
  buildFlowBuffTableColumns,
  buildFlowBuffTableRows,
  buildFlowBuffTableStates,
  enabledFlowEffectsBySlot,
  flowBuffOverrideExceptionCount,
  resolveRowBeneficiarySlots,
} from '@/utils/flowBuffTable'

const props = defineProps<{
  flowGeneration?: number
  flowArchive?: object
  flowSwitching?: boolean
  workspace?: CalculatorWorkspace
  flowEditable?: boolean
  allFlowSlots?: SchemeSlot[]
  extraGains?: import('@/types/extraBuff').ExtraBuffGain[]
  teamSlots: TeamSlot[]
  agents: AgentBuffDoc[]
  previewHits?: ResolvedHit[]
  previewResults?: ReturnType<typeof import('@/utils/skillFlowCalculation').evaluateFlowHitMaps>
  hits?: ResolvedHit[]
  hitDamages?: Record<string, number>
  hitCalcResults?: Record<string, DamageCalcResult>
  resolveCalculationDetail?: (hitId: string) => SkillFlowCalculationDetail | null
  /** 每人五大类技能等级，用于未结算招式的成长倍率定义 */
  skillTalentLevelsByAgent?: Record<string, SkillTalentLevels | Partial<SkillTalentLevels>>
  /** 当前加载的方案名；未归档为空 */
  schemeName?: string
  /** 每槽位的配置摘要（影画/音擎/驱动盘），伤害记录保存时一并存入 */
  slotMeta?: import('@/utils/skillFlowDamageRecords').SkillFlowDamageRecordSlotMeta[]
  /** 招式流程「用哪份面板」三选项，见 `utils/skillFlowPanelSource.ts` */
  panelSourceMode?: 'config' | 'allocation' | 'sweep'
  /** 各来源能否选（数据算过且未过期）与禁用原因 */
  panelSourceAvailability?: Record<
    'config' | 'allocation' | 'sweep',
    { enabled: boolean; reason?: string | null; detail?: string | null }
  >
  /** 面板展示专用：②③ 的局外 + 局内（词条分析侧独立通道上报，见 `SkillFlowDisplayOption`） */
  displayPanelSources?: Partial<Record<'allocation' | 'sweep', SkillFlowDisplayOption | null>>
  /** 面板展示（config 选项）：与顶部槽位卡片**同一份**预览（局外 + 局内 + 生效来源），保证数据完全一致 */
  configPanelPreview?: {
    external: PanelStats
    final: PanelStats | null
    sourceKind?: AgentPanelSourceKind | null
  } | null
  /** 本行增益例外的候选列表（与全局增益选择器**同一份**，由页面传入） */
  resolveFlowProblem?: () => string
  buffAnalysisRuntime?: import('@/utils/skillFlowCalculation').BuffCalculationRuntime
  buffEffects?: CollectedEffect[]
  /** 每条增益的显示文本（`effect.id` → `+123 攻击力（数值）`）；与勾选器同一套取值，转模才看得到数 */
  buffEffectTexts?: Record<string, string>
  /**
   * 单元格文本按本行例外取事件值。
   * 与 `buffEffectTexts`（列级说明）分开：单元格显示"这一行吃多少"，列头说明保留全局口径。
   */
  buffEffectTextFor?: (effectId: string, rowOverride: FlowBuffOverride | null, rowKey?: string | null) => string | null
  /** 单元格的来源/受益说明（与数值分开渲染；同参数、同身份） */
  buffEffectNoteFor?: (effectId: string, rowOverride: FlowBuffOverride | null, rowKey?: string | null) => string | null
  /** 全队 + 各槽位的增益勾选（流程增益表用它判断"全局未启用"） */
  multiBuffSelection?: MultiSlotBuffSelection | null
  /** 本行增益例外弹窗的转模解析输入（按槽位现给 —— 与局内增益选择器同一套口径） */
  convertResolveInputs?: (slotIndex: number, rowOverride?: FlowBuffOverride | null, rowKey?: string | null) => ConvertResolveInputs
}>()

const emit = defineEmits<{
  'update:panelSourceMode': [mode: 'config' | 'allocation' | 'sweep']
  'open-flow-buffs': [rowKey?: string]
}>()

/** 本行增益例外只在流程行有；流程行 id（null = 关闭） */
const buffOverrideEntryId = ref<string | null>(null)

const buffOverrideOpen = computed({
  get: () => buffOverrideEntryId.value != null,
  set: (value: boolean) => {
    if (!value) {
      buffOverrideEntryId.value = null
    }
  },
})

const buffOverrideEntry = computed(() =>
  currentSlot.value?.flow.find((item) => item.id === buffOverrideEntryId.value) ?? null,
)

const buffOverrideModel = computed<FlowBuffOverride | null>({
  get: () => buffOverrideEntry.value?.buffOverrides ?? null,
  set: (value) => {
    const entry = buffOverrideEntry.value
    if (!entry) return
    updateFlow(entry.id, { buffOverrides: value })
  },
})

const buffOverrideEffects = computed(() => {
  const entry = buffOverrideEntry.value
  if (!entry) return []
  const states = flowBuffTableStates.value
  const applicable = new Set<string>()
  for (const column of flowBuffTableColumns.value) {
    const state = states[`${entry.id}|${column.key}`]
    if (state === 'on' || state === 'off') applicable.add(column.key)
  }
  return (props.buffEffects ?? []).filter((item) => applicable.has(item.effect.id))
})

const buffOverrideRowLabel = computed(() => {
  const entry = buffOverrideEntry.value
  if (!entry) return ''
  const ordinal = currentSlot.value.flow.indexOf(entry) + 1
  return `第 ${ordinal} 行 · ${flowSkillName(entry) || entry.id} · ${resolveFlowEntryCount(entry)} 次`
})

function openBuffOverride(entryId: string) {
  if (props.workspace) emit('open-flow-buffs', entryId)
  else buffOverrideEntryId.value = entryId
}

function buffExceptionCount(entry: FlowEntry): number {
  return flowBuffOverrideExceptionCount(entry.buffOverrides)
}

/* ============ 流程增益表（表格形态，2026-09-21 用户方案） ============ */

const flowBuffTableOpen = ref(false)

const flowBuffTableRows = computed(() =>
  buildFlowBuffTableRows({
    flow: currentSlot.value?.flow ?? [],
    preparedName: (entry) => flowSkillName(entry),
  }),
)

/** 表格列 = 一条增益一列，按提供者（角色1/2/3 → 其它 → 额外 Buff）分组 */
const flowBuffTableColumns = computed(() =>
  buildFlowBuffTableColumns({
    items: props.buffEffects ?? [],
    teamSlots: props.teamSlots,
    recipientSelection: props.multiBuffSelection?.team,
    textById: props.buffEffectTexts ?? null,
    slotLabels: props.teamSlots.map(
      (slot, index) =>
        props.agents.find((item) => item.id === slot.agentId)?.name ?? `角色${index + 1}`,
    ),
  }),
)

/** 每一行的受益者槽位（持有者 + 强度提供者 + 触发者）；键 = hit.id = 行键 */
const flowBuffRowBeneficiarySlots = computed(() =>
  resolveRowBeneficiarySlots({ hits: props.hits ?? [], teamSlots: props.teamSlots }),
)

const enabledBySlot = computed(() =>
  enabledFlowEffectsBySlot(props.buffEffects ?? [], {
    slotBuffSelections: props.multiBuffSelection, teamSlots: props.teamSlots, agents: props.agents,
  }),
)
const flowBuffTableStates = computed(() =>
  buildFlowBuffTableStates({
    rows: flowBuffTableRows.value,
    columns: flowBuffTableColumns.value,
    flow: currentSlot.value?.flow ?? [],
    enabledBySlot: enabledBySlot.value,
    beneficiarySlotsOf: (rowKey) => flowBuffRowBeneficiarySlots.value.get(rowKey) ?? [],
  }),
)

/**
 * 单元格文本按出招编号查找本行例外。
 * 列级说明（`buffEffectTexts`）不含行级覆盖，二者不能混用。
 */
function flowBuffCellText(rowKey: string, effectId: string): string | null {
  const entry = currentSlot.value.flow.find(item => item.id === rowKey)
  return props.buffEffectTextFor?.(effectId, entry?.buffOverrides ?? null, rowKey) ?? null
}

/** 单元格说明：显式传查看槽位（就是这次预览的 slotIndex），不从页面活动态猜 */
function flowBuffCellNote(rowKey: string, effectId: string): string | null {
  const entry = currentSlot.value.flow.find(item => item.id === rowKey)
  return props.buffEffectNoteFor?.(effectId, entry?.buffOverrides ?? null, rowKey) ?? null
}

const flowBuffTableSubtitle = computed(() => {
  const agentId = props.teamSlots[activeSlotIndex.value]?.agentId
  const agentName = props.agents.find((item) => item.id === agentId)?.name
  return [props.schemeName, agentName].filter(Boolean).join(' · ')
})

function toggleFlowBuffCell(rowKey: string, columnKey: string) {
  const state = flowBuffTableStates.value[`${rowKey}|${columnKey}`]
  flowBoard.value.apply([rowKey], columnKey, state === 'off' ? 'on' : 'off')
}

function setFlowBuffColumn(columnKey: string, enabled: boolean) {
  flowBoard.value.apply(flowBuffTableRows.value.map(row => row.key), columnKey, enabled ? 'on' : 'off')
}

const slots = defineModel<SchemeSlot[]>('slots', { required: true })
const blankRows = defineModel<FlowBlankRow[]>('blankRows', { default: () => [] })
const activeSlotIndex = defineModel<number>('editedSlotIndex', { default: 0 })

function writeSlots(next: SchemeSlot[]) {
  slots.value = ensureSchemeSlots(next, Math.max(3, props.teamSlots.length))
}

const buffStore = useCalculatorBuffStore()

const libraryQuery = ref('')
/** 可选筛选，全不点 = 当前角色可见的全部招式（含本元素公共异常） */
const libraryKindDirect = ref(false)
const libraryKindAnomaly = ref(false)
const librarySourceCustom = ref(false)
const librarySourcePreset = ref(false)

type LibrarySkillCategoryFilter =
  | 'all'
  | 'basic'
  | 'dodge'
  | 'assist'
  | 'special'
  | 'chainUltimate'
  | 'other'

const LIBRARY_SKILL_CATEGORY_FILTERS: { id: LibrarySkillCategoryFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'basic', label: '普通攻击' },
  { id: 'dodge', label: '闪避' },
  { id: 'assist', label: '支援攻击' },
  { id: 'special', label: '特殊技' },
  { id: 'chainUltimate', label: '连携技与终结技' },
  { id: 'other', label: '其他' },
]

const LIBRARY_CATEGORY_TYPE_SETS: Record<
  Exclude<LibrarySkillCategoryFilter, 'all' | 'other'>,
  SkillTypeId[]
> = {
  basic: ['basic'],
  dodge: ['dodge', 'dash', 'dodgeCounter'],
  assist: ['assist'],
  special: ['special', 'specialBasic', 'specialEnhanced'],
  chainUltimate: ['chain', 'ultimate'],
}

const librarySkillCategory = ref<LibrarySkillCategoryFilter>('all')

function skillMatchesLibraryCategory(skill: Skill, category: LibrarySkillCategoryFilter): boolean {
  if (category === 'all') return true
  const types = skill.skillTypes ?? []
  if (category === 'other') {
    const covered = new Set(
      (Object.values(LIBRARY_CATEGORY_TYPE_SETS) as SkillTypeId[][]).flat(),
    )
    return !types.some((type) => covered.has(type))
  }
  const allowed = LIBRARY_CATEGORY_TYPE_SETS[category]
  return types.some((type) => allowed.includes(type))
}
const showCustomForm = ref(false)
const expanded = ref(true)
// 用户 2026-10-26：刷新后默认落在「流程」，准备阶段要点一下才进
const modalTab = ref<'prep' | 'flow'>('flow')
const flowNameTooltipEnabled = ref(true)
const flowAssociationEnabled = ref(true)
type FlowCardLink = { skillId: string; flowEntryId?: string }
const hoveredFlowCardLink = ref<FlowCardLink | null>(null)
const pinnedFlowCardLink = ref<FlowCardLink | null>(null)
const flowDragEnabled = ref(false)
const flowDrag = ref<{ kind: 'group' | 'row'; id: string } | null>(null)
/** n 条招式对应 n+1 条插入缝，拖放只认缝不认行的上/下沿。 */
const flowDropIndex = ref<number | null>(null)
const flowListEl = ref<HTMLUListElement | null>(null)
/** 准备列拖动排序（对齐流程） */
const prepDragEnabled = ref(false)
const prepDraggingId = ref<string | null>(null)
const prepDropIndex = ref<number | null>(null)
const prepListEl = ref<HTMLUListElement | null>(null)
const detail = ref<
  | { kind: 'library'; skillId: string }
  | { kind: 'prepared'; preparationItemId: string }
  | { kind: 'flow'; entryId: string }
  | null
>(null)
watch([activeSlotIndex, () => props.flowGeneration], () => {
  detail.value = null
  buffOverrideEntryId.value = null
  onFlowDragEnd()
  prepDraggingId.value = null
  pinnedFlowCardLink.value = null
  hoveredFlowCardLink.value = null
})
const customSaveHint = ref('')
/** 招式库列表面向写盘失败的提示 */
const libraryWriteHint = ref('')
watch(
  () => props.teamSlots.length,
  (count) => {
    const need = Math.max(3, count)
    if (slots.value.length === need) return
    slots.value = ensureSchemeSlots(slots.value, need)
  },
)

watch(modalTab, () => {
  onFlowDragEnd()
})

watch(flowDragEnabled, (on) => {
  if (on) return
  onFlowDragEnd()
})

watch(prepDragEnabled, (on) => {
  if (on) return
  prepDraggingId.value = null
  prepDropIndex.value = null
})

watch(modalTab, () => {
  if (!props.workspace) prepDragEnabled.value = false
  prepDraggingId.value = null
  prepDropIndex.value = null
})

watch(
  () => props.teamSlots.map((slot) => slot.agentId).join(','),
  () => {
    const firstFilled = props.teamSlots.findIndex((slot) => slot.agentId)
    if (firstFilled >= 0 && !props.teamSlots[activeSlotIndex.value]?.agentId) {
      activeSlotIndex.value = firstFilled
    }
  },
)

const currentSlot = computed(() => slots.value[activeSlotIndex.value] ?? { prepared: [], flow: [] })
const {
  sequence, ordinals, visibleBefore, isCollapsed, toggleCollapsed, clearCollapsed, isEntryHidden,
  addBlank, editBlank, removeBlank, removeEntry: removeFlow, moveRow: reorderFlowToIndex,
  groups, occupiedRowIds, picked, pick, clearSelection, groupSelection, leaveGroup, dissolveGroup, removeGroup, moveGroup, groupNotice,
} = useFlowSequence(() => currentSlot.value.flow, activeSlotIndex, blankRows, () => !!props.workspace,
  () => slots.value.flatMap(slot => slot.flow))

const currentAgentId = computed(() => props.teamSlots[activeSlotIndex.value]?.agentId ?? '')
watch([activeSlotIndex, currentAgentId, () => props.flowGeneration, () => props.flowArchive, modalTab, () => props.workspace?.section],
  () => { clearSelection(); clearCollapsed(); onFlowDragEnd() })

function seamHidden(index: number) {
  const row = sequence.value[index]
  const groupId = row?.entry?.editorGroupId
  if (!groupId || !isCollapsed(groupId)) return false
  return groups.value.get(groupId)?.members[0]?.id !== row.entry?.id
}

function needsAgents(row: FlowEntry) {
  const skill = flowSkill(row)
  return !!skill && skillNeedsDualAgents(skill.damageType)
}
function editMembers(members: FlowEntry[], field: FlowEditField, value: string) {
  for (const entry of members) editFlowField(entry, field, value)
}
/** 真正会换位时才画线；停在自己原来那条缝上不显示。 */
const flowInsertIndex = computed(() => {
  const drop = flowDropIndex.value
  const drag = flowDrag.value
  if (drop == null || !drag) return null
  if (drag.kind === 'group') return drop
  const from = sequence.value.findIndex((item) => item.id === drag.id)
  if (from < 0) return drop
  if (drop === from || drop === from + 1) return null
  return drop
})

const prepInsertIndex = computed(() => {
  const drop = prepDropIndex.value
  const draggingId = prepDraggingId.value
  if (drop == null || !draggingId) return null
  const from = currentSlot.value.prepared.findIndex((item) => item.id === draggingId)
  if (from < 0) return drop
  if (drop === from || drop === from + 1) return null
  return drop
})
const currentAgent = computed(
  () => props.agents.find((item) => item.id === currentAgentId.value) ?? null,
)
const currentTeamSlotLabel = computed(() => {
  const slot = props.teamSlots[activeSlotIndex.value]
  return slot ? slotLabel(slot, activeSlotIndex.value) : '空位'
})

const teamAgentOptions = computed(() =>
  props.teamSlots
    .map((slot) => props.agents.find((item) => item.id === slot.agentId))
    .filter((item): item is AgentBuffDoc => Boolean(item)),
)

const preparedBySkillId = computed(() => {
  const byId = new Map<string, PreparedSkill>()
  for (const item of currentSlot.value.prepared) {
    const skill = preparedSkill(item)
    if (skill && !byId.has(skill.id)) byId.set(skill.id, item)
  }
  return byId
})

const flowAssociationActive = computed(
  () => expanded.value && modalTab.value === 'flow' && flowAssociationEnabled.value,
)
const activeFlowCardLink = computed(() => {
  if (!flowAssociationActive.value || flowDrag.value) return null
  return hoveredFlowCardLink.value ?? pinnedFlowCardLink.value
})

function flowCardLinkExists({ skillId, flowEntryId }: FlowCardLink) {
  if (!preparedBySkillId.value.has(skillId)) return false
  if (flowEntryId == null) return references.value.has(skillId)
  return currentSlot.value.flow.some(
    (entry) => entry.id === flowEntryId && flowSkill(entry)?.id === skillId,
  )
}

watch([flowAssociationActive, activeSlotIndex, currentAgentId], () => {
  hoveredFlowCardLink.value = null
  pinnedFlowCardLink.value = null
})

watchEffect(() => {
  if (hoveredFlowCardLink.value && !flowCardLinkExists(hoveredFlowCardLink.value)) {
    hoveredFlowCardLink.value = null
  }
  if (pinnedFlowCardLink.value && !flowCardLinkExists(pinnedFlowCardLink.value)) {
    pinnedFlowCardLink.value = null
  }
})

function flowCardBindings(skillId: string, flowEntryId?: string) {
  const hasCounterpart = flowEntryId == null
    ? references.value.has(skillId)
    : preparedBySkillId.value.has(skillId)
  const associationAvailable = flowAssociationActive.value && hasCounterpart
  const activeLink = activeFlowCardLink.value
  const isSource = (link: FlowCardLink | null) =>
    link?.skillId === skillId && link.flowEntryId === flowEntryId

  return {
    nameTooltipEnabled: modalTab.value !== 'flow' || flowNameTooltipEnabled.value,
    associationAvailable,
    associationHighlighted:
      isSource(activeLink) ||
      (activeLink?.skillId === skillId &&
        (activeLink.flowEntryId == null) !== (flowEntryId == null)),
    associationPinned: associationAvailable && isSource(pinnedFlowCardLink.value),
    onAssociationHover(hovered: boolean) {
      if (hovered && associationAvailable && !flowDrag.value) {
        hoveredFlowCardLink.value = { skillId, flowEntryId }
      } else if (!hovered && isSource(hoveredFlowCardLink.value)) {
        hoveredFlowCardLink.value = null
      }
    },
    onToggleAssociation() {
      if (!associationAvailable || flowDrag.value) return
      pinnedFlowCardLink.value = isSource(pinnedFlowCardLink.value) ? null : { skillId, flowEntryId }
    },
  }
}

const visibleLibrarySkills = computed(() => {
  if (!currentAgentId.value) return [] as Skill[]
  const element = props.agents.find((item) => item.id === currentAgentId.value)?.element ?? ''
  return buffStore.skillsForAgent(currentAgentId.value, element)
})

const librarySkills = computed(() => {
  let list = visibleLibrarySkills.value
  const kindDirect = libraryKindDirect.value
  const kindAnomaly = libraryKindAnomaly.value
  if (kindDirect !== kindAnomaly) {
    list = list.filter((skill) => skillNeedsDualAgents(skill.damageType) === kindAnomaly)
  }
  const srcCustom = librarySourceCustom.value
  const srcPreset = librarySourcePreset.value
  if (srcCustom || srcPreset) {
    list = list.filter((skill) => {
      const matchCustom = srcCustom && skill.source === 'custom'
      const matchPreset = srcPreset && skill.source === 'preset'
      return matchCustom || matchPreset
    })
  }
  list = list.filter((skill) => skillMatchesLibraryCategory(skill, librarySkillCategory.value))
  const q = libraryQuery.value.trim().toLowerCase()
  if (!q) return list
  return list.filter((skill) => {
    if (skill.name.toLowerCase().includes(q)) return true
    return resolveSkillNote(skill.id, skill.note).toLowerCase().includes(q)
  })
})

const libraryEmptyText = computed(() => {
  if (!visibleLibrarySkills.value.length) {
    return '该角色还没有招式。可先新建自定义，或到管理端录入。'
  }
  return '当前筛选没有招式。'
})

const preparedColHint = '每个招式只准备一次，可反复加入流程。移除或清空不影响出招。单次预览按当前角色、非失衡计算，不含行级设置，不计入总伤。'
const unpreparedFilteredCount = computed(
  () => librarySkills.value.filter((skill) => !preparedBySkillId.value.has(skill.id)).length,
)

function damageTypeLabel(type: SkillDamageType) {
  return DAMAGE_EVENT_KIND_OPTIONS.find((item) => item.id === type)?.label ?? type
}

/** 计算页标签：有小类只显示小类（如强化特殊技），隐藏被蕴含的大类（特殊技） */
function skillStypeLabels(skill: Skill): string[] {
  return skillTypeLabelsForDisplay(skill.skillTypes)
}

function flowTypeIcon(skill: Skill | null | undefined) {
  return props.workspace ? skillTypeIcon(skill) : undefined
}

/** 未结算时，按槽位技能等级读取定义倍率。 */
function libraryEffectiveBaseMult(skill: Skill): number {
  const ownerId = currentAgentId.value || skill.agentId
  const rank = props.teamSlots.find((slot) => slot.agentId === ownerId)?.rank ?? 0
  return resolveEffectiveBaseMult(skill, props.skillTalentLevelsByAgent?.[ownerId], rank).baseMult
}

/** 结算后读取倍率区。结算前只取可用的固定或成长定义。 */
function skillMultText(skill: Skill, result?: DamageCalcResult) {
  if (result) {
    const ratio = pickSkillMultPercentRatio(result, skill.damageType)
    if (ratio != null) return formatSkillMultZoneAsPercent(ratio)
  }
  return resolveSkillMultiplierSettings(skill).multiplierMode === 'event'
    ? ''
    : String(libraryEffectiveBaseMult(skill))
}

function skillMultLabel(result?: DamageCalcResult) {
  return result ? '实际倍率' : '定义倍率'
}

function skillMultSourceText(skill: Skill, result?: DamageCalcResult) {
  if (result) return undefined
  if (resolveSkillMultiplierSettings(skill).multiplierMode === 'event') {
    return `按事件计算 · ${skillEventMultiplierSource(skill.damageType)}`
  }
  return undefined
}

function libraryPreview(skill: Skill) {
  const prepared = preparedBySkillId.value.get(skill.id)
  if (!prepared || previewHint(skill)) return
  return props.previewResults?.results[prepared.id]
}

function agentShortName(agentId: string | null | undefined) {
  if (!agentId) return ''
  return props.agents.find((item) => item.id === agentId)?.name?.slice(0, 1) || ''
}

function agentFullName(agentId: string | null | undefined) {
  if (!agentId) return ''
  return props.agents.find((item) => item.id === agentId)?.name ?? ''
}

/** 异常类才有胶囊；未选为空；异放等预设了触发者则显示「→安」 */
function agentPairText(entry: FlowEntry, skill: Skill) {
  const actors = eventParticipants(entry, currentAgentId.value)
  if (!skillNeedsDualAgents(skill.damageType)) return ''
  const left = agentShortName(actors.anomalyPowerAgentId)
  const right = agentShortName(actors.triggerAgentId)
  if (!left && !right) return ''
  if (left && right) return `${left}→${right}`
  if (right) return `→${right}`
  return `${left}→`
}

function agentPairTitle(entry: FlowEntry, skill: Skill) {
  const actors = eventParticipants(entry, currentAgentId.value)
  if (!skillNeedsDualAgents(skill.damageType)) return ''
  const left = agentFullName(actors.anomalyPowerAgentId)
  const right = agentFullName(actors.triggerAgentId)
  if (!left && !right) return ''
  return `${left || '未选'} → ${right || '未选'}`
}

function formatDamage(value: number | undefined) {
  if (value == null || !Number.isFinite(value) || value < 0) return ''
  return Math.round(value).toLocaleString('en-US')
}

function dtypeKind(type: SkillDamageType) {
  return skillNeedsDualAgents(type) ? 'anomaly' : 'direct'
}

type PendingConfirm = {
  title: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
  onConfirm: () => void
}

const pendingConfirm = ref<PendingConfirm | null>(null)

function closeConfirm() {
  pendingConfirm.value = null
}

function runConfirm() {
  const pending = pendingConfirm.value
  pendingConfirm.value = null
  pending?.onConfirm()
}

function openConfirm(opts: Omit<PendingConfirm, 'onConfirm'>, action: () => void) {
  pendingConfirm.value = { ...opts, onConfirm: action }
}

const preparationNotice = ref('')
watch([activeSlotIndex, () => props.flowGeneration], () => { preparationNotice.value = '' })

function clearPrepared() {
  if (!currentSlot.value.prepared.length) return
  const slotIndex = activeSlotIndex.value
  const generation = props.flowGeneration
  const owner = currentAgentId.value
  openConfirm(
    {
      title: '清空准备招式',
      message: '清空本方案当前角色所有流程共用的准备列表？已有出招和分组不受影响。',
      confirmText: '清空',
      danger: true,
    },
    () => {
      const next = ensureSchemeSlots(slots.value)
      if (slotIndex !== activeSlotIndex.value || generation !== props.flowGeneration || currentAgentId.value !== owner) return
      const slot = next[slotIndex]!
      slot.prepared = []
      slots.value = next
      detail.value = null
    },
  )
}

function closeDetail() {
  detail.value = null
}

function openDetailRoot(next: NonNullable<typeof detail.value>) {
  detail.value = next
}

function closeCustomForm() {
  showCustomForm.value = false
}

function openCustomForm() {
  detail.value = null
  customSaveHint.value = ''
  customDraft.name = ''
  customDraft.damageType = defaultDirectSkillType(currentAgent.value?.profession)
  customDraft.skillTypes = []
  customDraft.intrinsicMultipliers = undefined
  customDraft.baseMult = 0
  customDraft.multiplierMode = 'event'
  customDraft.multiplierCorrectionPercent = 100
  customDraft.isPolarDisorder = false
  customDraft.settlementMult = 0
  customDraft.note = ''
  showCustomForm.value = true
}

function openPreparedDetail(preparationItemId: string) {
  showCustomForm.value = false
  openDetailRoot({ kind: 'prepared', preparationItemId })
}

function openFlowDetail(entryId: string) {
  showCustomForm.value = false
  openDetailRoot({ kind: 'flow', entryId })
}

function openLibraryDetail(skillId: string) {
  showCustomForm.value = false
  openDetailRoot({ kind: 'library', skillId })
}

const detailSkill = computed((): Skill | null => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'library') return buffStore.findSkill(current.skillId)
  if (current.kind === 'flow') return detailFlowRow.value ? flowSkill(detailFlowRow.value) : null
  return detailPrepared.value ? preparedSkill(detailPrepared.value) : null
})

const detailFlowRow = computed((): FlowEntry | null => {
  const current = detail.value
  if (!current) return null
  if (current.kind !== 'flow') return null
  return currentSlot.value.flow.find((item) => item.id === current.entryId) ?? null
})

const detailPrepared = computed((): PreparedSkill | null => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'prepared') {
    return currentSlot.value.prepared.find((item) => item.id === current.preparationItemId) ?? null
  }
  return null
})

const detailTitle = computed(() => {
  const current = detail.value
  const skillId = current?.kind === 'library' ? current.skillId : null
  return detailSkill.value?.name
    || (detailPrepared.value && preparedDisplayName(detailPrepared.value))
    || (skillId && buffStore.findSkillRecord(skillId)?.name)
    || '招式详情'
})

const detailCanEditDefinition = computed(
  () =>
    detail.value?.kind === 'library' &&
    detailSkill.value?.source === 'custom',
)

const detailCalcKey = computed(() => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'flow') return current.entryId
  if (current.kind === 'prepared') return current.preparationItemId
  if (current.kind === 'library') {
    const prepared = preparedBySkillId.value.get(current.skillId)
    return prepared?.id ?? null
  }
  return null
})

const detailSkipReason = computed(() => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'flow') {
    const entry = currentSlot.value.flow.find((item) => item.id === current.entryId)
    return entry ? flowSkipReason(entry) : null
  }
  const prepared = detailPrepared.value
  const skill = detailSkill.value
  if (skill) return previewHint(skill)
  return prepared ? unavailablePreparationReason(prepared) : null
})

const detailAgentTriggerId = computed(() => {
  const entry = detailFlowRow.value
  return entry ? eventParticipants(entry, currentAgentId.value).triggerAgentId : currentAgentId.value
})

/** 格子、来源和实际角色来自同一正式详情。 */
const detailZoneDisplay = computed(() => {
  if (detail.value?.kind !== 'flow') return []
  const calculation=detailZoneCalc.value
  return calculation ? buildEventZoneDisplay(calculation) : []
})
/** 「隐藏乘区为 1」：纯展示开关，只藏等于 1 的乘区格，结算与合计不受影响 */
const HIDE_UNIT_ZONES_KEY = 'zzz-hp-skill-flow-hide-unit-zones'
function loadHideUnitZones(): boolean {
  try {
    return localStorage.getItem(HIDE_UNIT_ZONES_KEY) === '1'
  } catch {
    return false
  }
}
const hideUnitZones = ref(loadHideUnitZones())
watch(hideUnitZones, (on) => {
  try {
    localStorage.setItem(HIDE_UNIT_ZONES_KEY, on ? '1' : '0')
  } catch {
    /* 存不了就只在本次会话生效 */
  }
})
const detailZoneRows = computed(() =>
  hideUnitZones.value ? filterUnitZoneRows(detailZoneDisplay.value) : detailZoneDisplay.value,
)
/** 尾行拆分：烬痕区与期望伤害另起一行（用户口径 2026-12-03） */
const detailZoneTailSplit = computed(() => splitZoneTailRows(detailZoneRows.value))
const detailZoneSplit = computed(() => {
  const rows=detailZoneRows.value
  const singles=[...new Set(rows.filter(row=>row.sourceSlots.length===1 && row.sourceLabel!=='最终伤害').map(row=>row.sourceLabel))]
  if(singles.length<2)return null
  return {producerName:singles[0]!,triggerName:singles[1]!,
    producerRows:rows.filter(row=>row.sourceLabel===singles[0]),
    triggerRows:rows.filter(row=>row.sourceLabel===singles[1]),
    mixedRows:rows.filter(row=>row.sourceLabel!=='最终伤害'&&!singles.slice(0,2).includes(row.sourceLabel)),
    resultRows:rows.filter(row=>row.sourceLabel==='最终伤害')}
})

/** 异常类：按格子归属分成「异常强度提供者 / 异常类触发者 / 共用」三块，与伤害统计同一套归属 */
const detailActorSections = computed(() => {
  const evaluation = detailZoneCalc.value?.evaluation
  const kind = evaluation?.kind
  if (!evaluation || !kind || isDirectSkillType(kind)) return []
  // 紊乱：严格按公式顺序分块
  if (evaluation.anomalySubKind === 'disorder') {
    return DISORDER_SECTION_META.map((meta) => ({
      key: meta.key as string,
      label: meta.label,
      className: meta.className,
      rows: detailZoneRows.value
        .filter((row) => disorderSectionOf(row.label, row.zoneKey) === meta.key)
        .sort((a, b) => disorderTermOrder(a.label) - disorderTermOrder(b.label)),
    })).filter((section) => section.rows.length)
  }
  const pick = (group: 'producer' | 'trigger' | 'mixed') =>
    detailZoneRows.value.filter((row) => skillCalcZoneGroup(row.label, row.zoneKey) === group)
  return [
    {
      key: 'producer' as const,
      label: evaluation.producerAgentLabel ?? '异常强度提供者',
      className: 'zone-box--producer',
      rows: pick('producer'),
    },
    {
      key: 'trigger' as const,
      label: evaluation.defenseTriggerAgentLabel ?? '异常类触发者',
      className: 'zone-box--trigger',
      rows: pick('trigger'),
    },
    {
      key: 'mixed' as const,
      label: '共用 · 敌方与环境',
      className: 'zone-box--mixed',
      rows: pick('mixed'),
    },
  ].filter((section) => section.rows.length)
})
const detailGroupedResultRows = computed(() =>
  detailActorSections.value.length
    ? detailZoneRows.value.filter((row) => skillCalcZoneGroup(row.label, row.zoneKey) === 'result')
    : [],
)

const { zoneTip, zoneTipEl, showZoneTip, cancelZoneTipHide, scheduleZoneTipHide } = useZoneTip(zoneTipGroups)

const detailZoneCalc = computed(() => {
  const key = detailFlowRow.value?.id
  if (!key) return null
  return props.resolveCalculationDetail?.(key) ?? null
})

const detailMultiplier = computed(() => {
  if (detail.value?.kind !== 'flow') return null
  const calculation = detailZoneCalc.value
  return calculation ? describeEventSkillMultiplier(calculation) : null
})

/** 多次结算：在计算过程末尾列出「期望 × 次数 = 合计」。
 *  只读已结算的 hit 结果（与结算同一口径），缺结果时不显示，避免为合计触发完整来源解析 */
const detailDamageSummary = computed(() => {
  const entry = detailFlowRow.value
  if (!entry) return null
  return summarizeFlowHit(props.hitCalcResults?.[entry.id], detailSkill.value, resolveFlowEntryCount(entry))
})

function formatDamageNumber(value: number) {
  return Math.round(value).toLocaleString('en-US')
}

function zoneTipGroupLabel(label: string, zoneKey?: string): string {
  return detailZoneDisplay.value.find((row) => row.label === label && row.zoneKey === zoneKey)?.sourceLabel ?? '事件参数'
}

function zoneTipGroups(row: SkillCalcZoneRow): StatSourceGroup[] {
  const projected=detailZoneDisplay.value.find(item=>item.label===row.label&&item.zoneKey===row.zoneKey)
  return projected ? [{label:zoneTipGroupLabel(row.label, row.zoneKey),items:[row.label+' '+row.value]},...projected.groups] : []
}

/** 详情实际倍率只读取本次结算；无结算结果时仅展示招式定义。 */
const detailResolvedMultDisplay = computed(() => {
  const skill = detailSkill.value
  const key = detailCalcKey.value
  if (!skill || !key) return null
  if (detailCanEditDefinition.value && detailDraft.damageType !== skill.damageType) return null
  if (detailAgentTriggerId.value && anomalyTriggerMultHint(skill, detailAgentTriggerId.value)) return null
  const result = detailFlowRow.value ? props.hitCalcResults?.[key] : props.previewResults?.results[key]
  if (result) {
    const ratio = pickSkillMultPercentRatio(result, skill.damageType)
    if (ratio != null) return formatSkillMultZoneAsPercent(ratio)
  }
  return null
})

function setDetailAgent(field: 'anomalyPowerAgentId' | 'triggerAgentId', raw: string) {
  const entry = detailFlowRow.value
  if (entry) editFlowField(entry, field, raw)
}

function dualAgentHintForAgents(
  skill: Skill,
  anomalyPowerAgentId: string | null | undefined,
  triggerAgentId: string | null | undefined,
): string | null {
  if (!skillNeedsDualAgents(skill.damageType)) return null
  const teamIds = new Set(props.teamSlots.map((slot) => slot.agentId).filter(Boolean))
  if (!anomalyPowerAgentId || !triggerAgentId) {
    return '缺少出招角色，无法计算'
  }
  if (!teamIds.has(anomalyPowerAgentId) || !teamIds.has(triggerAgentId)) {
    return '选定的代理人已不在当前队伍'
  }
  return anomalyTriggerMultHint(skill, triggerAgentId)
}

const previewsBySkillId = computed(() => new Map(props.previewHits
  ?.filter(hit => hit.ownerAgentId === currentAgentId.value)
  .map(hit => [hit.skill.id, hit])))

function previewHint(skill: Skill) {
  const hit = previewsBySkillId.value.get(skill.id)
  return hit ? getHitSkipReason(hit, { teamSlots: props.teamSlots, agents: props.agents })
    : dualAgentHintForAgents(skill, currentAgentId.value, currentAgentId.value)
}

const preparedCards = computed(() => currentSlot.value.prepared.map(prepared => {
  const skill = preparedSkill(prepared)
  return { prepared, skill, hint: skill ? previewHint(skill) : null }
}))

function preparedSkill(prepared: PreparedSkill): Skill | null {
  return resolveSkillReference(prepared, buffStore.skillDirectory.lookup, currentAgentId.value).skill
}

function unavailablePreparationReason(prepared: PreparedSkill): string | null {
  return resolveSkillReference(prepared, buffStore.skillDirectory.lookup, currentAgentId.value).reason || null
}

function preparedDisplayName(prepared: PreparedSkill): string {
  const alias = prepared.alias?.trim()
  if (alias) return alias
  const skill = preparedSkill(prepared)
  if (skill) return skill.name
  if (prepared.skillId) return unavailablePreparationReason(prepared) ?? '招式已删除'
  return '未知'
}

function slotLabel(slot: TeamSlot, index: number) {
  return teamSlotDisplayLabel(slot, index, props.agents)
}

function addPrepared(skill: Skill) {
  prepareSkills([skill])
}

function addFilteredToPrepared() {
  prepareSkills(librarySkills.value)
}

function prepareSkills(skills: Skill[]) {
  if (!currentAgentId.value) return
  const next = ensureSchemeSlots(slots.value, Math.max(3, props.teamSlots.length))
  const slot = next[activeSlotIndex.value]
  if (!slot) return
  const existing = new Set(preparedBySkillId.value.keys())
  const occupied = new Set(next.flatMap(slot => slot.prepared.map(item => item.id)))
  try {
    for (const skill of skills) {
      if (existing.has(skill.id) || !buffStore.findSkill(skill.id)) continue
      existing.add(skill.id)
      slot.prepared.push({
        id: reserveFlowId('prep', occupied),
        skillId: skill.id,
        skillSource: skill.source === 'preset' ? 'preset' : 'custom',
      })
    }
  } catch (error) {
    preparationNotice.value = String(error)
    return
  }
  if (slot.prepared.length === currentSlot.value.prepared.length) return
  writeSlots(next)
  scrollToAppend('prep')
}

function removePrepared(preparationItemId: string) {
  const next = ensureSchemeSlots(slots.value)
  const slot = next[activeSlotIndex.value]!
  slot.prepared = slot.prepared.filter((item) => item.id !== preparationItemId)
  slots.value = next
}

function updatePrepared(preparationItemId: string, patch: Partial<PreparedSkill>) {
  const next = ensureSchemeSlots(slots.value)
  const slot = next[activeSlotIndex.value]!
  const index = slot.prepared.findIndex((item) => item.id === preparationItemId)
  if (index < 0) return
  slot.prepared[index] = { ...slot.prepared[index]!, ...patch }
  slots.value = next
}

function getActiveSlot(): SchemeSlot | undefined {
  return slots.value[activeSlotIndex.value]
}

function appendEntries(entries: FlowEntry[]) {
  // 首次向空流程插入时，投影中的空槽还没有对应的持久化数组。
  const next = ensureSchemeSlots(slots.value, Math.max(3, props.teamSlots.length))
  const slot = next[activeSlotIndex.value]
  if (!slot) return
  slot.flow.push(...entries)
  writeSlots(next)
  scrollToAppend('flow')
}

function addToFlow(prepared: PreparedSkill) {
  const skill = preparedSkill(prepared)
  if (!skill || !currentSlot.value.prepared.includes(prepared)) return
  try {
    if (!currentAgentId.value || props.flowEditable === false || props.flowSwitching) return
    appendEntries([createFlowEntry(skill, currentAgentId.value, occupiedRowIds())])
  } catch (error) {
    preparationNotice.value = String(error)
  }
}

const presetQuery = ref('')
const selectedPresetId = ref('')
const presetBusy = ref(false)
const presetNotice = ref('')
const presetPreviewOpen = ref(false)
const agentPresets = computed(() => buffStore.presetSkillGroups.filter(group =>
  !group.agentId || group.agentId === currentAgentId.value))
const matchingPresets = computed(() => {
  const query = presetQuery.value.trim().toLowerCase()
  return agentPresets.value.filter(group => group.name.toLowerCase().includes(query))
})
const selectedPreset = computed(() => matchingPresets.value.find(group => group.id === selectedPresetId.value)
  ?? matchingPresets.value[0])
const presetIssue = computed(() => selectedPreset.value
  ? presetGroupIssue(selectedPreset.value, buffStore.findSkill, currentAgentId.value, currentAgent.value?.element)
  : '')
const PRESET_PREVIEW_ROW_LIMIT = 200
const presetPreview = computed(() => {
  const group = selectedPreset.value
  if (!group) return null
  const ownerAgentId = group.agentId || currentAgentId.value
  const members = Array.isArray(group.members)
    ? [...group.members].filter(member => member && typeof member === 'object')
      .sort((left, right) => (Number(left.order) || 0) - (Number(right.order) || 0))
    : []
  let totalRows = 0
  let invalidMembers = 0
  const rows: Array<{ key: string; name: string; typeIcon: ReturnType<typeof flowTypeIcon>; invalid: boolean }> = []
  for (const [memberIndex, member] of members.entries()) {
    const skillId = typeof member.skillId === 'string' ? member.skillId : ''
    const validCount = Number.isSafeInteger(member.count) && member.count > 0
    const repeat = validCount ? member.count : 1
    const skill = skillId ? buffStore.findSkill(skillId) : null
    const invalid = !skill || !validCount || Boolean(skill.ownerGroupId) ||
      (skill.source !== undefined && skill.source !== 'preset') ||
      Boolean(skill.agentId && skill.agentId !== ownerAgentId)
    if (invalid) invalidMembers += 1
    totalRows += repeat
    for (let index = 0; index < repeat && rows.length < PRESET_PREVIEW_ROW_LIMIT; index++) {
      rows.push({
        key: `${memberIndex}-${skillId}-${index}`,
        name: skill?.name || skillId || '缺少招式编号',
        typeIcon: flowTypeIcon(skill),
        invalid,
      })
    }
  }
  return {
    ownerName: group.agentId
      ? (props.agents.find(agent => agent.id === group.agentId)?.name ?? group.agentId)
      : (currentAgent.value?.name ?? '通用'),
    totalRows,
    invalidMembers,
    rows,
    truncated: totalRows > rows.length,
  }
})

watch(() => selectedPreset.value?.id, () => {
  presetPreviewOpen.value = false
})

let targetRevision = 0
watch([activeSlotIndex, currentAgentId, () => props.flowGeneration, () => props.workspace?.flowId,
  () => props.workspace?.schemeId, () => props.flowSwitching, modalTab], () => {
  targetRevision++
  selectedPresetId.value = ''
  presetQuery.value = ''
  presetNotice.value = ''
  presetPreviewOpen.value = false
}, { flush: 'sync' })

async function insertPreset() {
  const template = selectedPreset.value
  if (!currentAgentId.value || !template || presetIssue.value || presetBusy.value || buffStore.presetSkillGroupsError) return
  const revision = targetRevision
  const original = JSON.stringify(template)
  const flow = currentSlot.value.flow
  presetBusy.value = true
  presetNotice.value = ''
  try {
    await buffStore.refreshPresetSkillGroups({ refreshSkills: true })
    if (revision !== targetRevision || flow !== currentSlot.value.flow || props.flowSwitching || props.flowEditable === false) {
      presetNotice.value = '目标流程已切换，未插入预设。'
      return
    }
    const latest = selectedPreset.value
    if (!latest || original !== JSON.stringify(latest)) {
      presetNotice.value = '预设已变更或移除，请重新选择。'
      return
    }
    if (buffStore.presetSkillGroupsError) return
    const entries = createPresetFlowEntries(latest, buffStore.findSkill, currentAgentId.value,
      currentAgent.value?.element ?? '', occupiedRowIds(), new Set(groups.value.keys()))
    appendEntries(entries)
  } catch (error) {
    presetNotice.value = String(error)
  } finally {
    presetBusy.value = false
  }
}

function updateFlow(entryId: string, patch: Partial<FlowEntry>) {
  const entry = getActiveSlot()?.flow.find((item) => item.id === entryId)
  if (!entry) return
  if (patch.count !== undefined) groupNotice.value = ''
  Object.assign(entry, patch)
}

function eventElementLabel(entry: FlowEntry) {
  const hit = props.hits?.find(item => item.id === entry.id)
  const element = hit ? resolveEventElement(hit, props.agents) : undefined
  const origin = entry.elementOverride ? '手动' : '自动'
  return `${element ?? '待选择'}（${origin}）`
}

const FLOW_DRAG_IGNORE = 'button, input, label, select, textarea, a'

function isFlowDragIgnoreTarget(event: DragEvent) {
  const fromEvent = event.target instanceof Element ? event.target : null
  const atPoint = document.elementFromPoint(event.clientX, event.clientY)
  return Boolean(
    fromEvent?.closest(FLOW_DRAG_IGNORE) || atPoint?.closest(FLOW_DRAG_IGNORE),
  )
}

function nearestSeamIndexInList(
  list: HTMLUListElement | null,
  clientY: number,
  clientX?: number,
): number | null {
  if (!list) return null
  const cards = list.querySelectorAll<HTMLElement>('.sf-card')
  const n = cards.length
  if (!n) return 0
  // 窄屏的准备列表一行两项，插入位置需同时考虑列和行。
  if (props.workspace && clientX != null && window.getComputedStyle(list).display === 'grid') {
    for (const [index, card] of cards.entries()) {
      const rect = card.getBoundingClientRect()
      if (clientY < rect.top || (clientY < rect.bottom && clientX < rect.left + rect.width / 2)) return index
    }
    return n
  }
  // 组栏可换行，插入线在组栏上方。高亮和放下均以实际插入线为准。
  const seams = list.querySelectorAll<HTMLElement>(':scope > .sf-insert-slot')
  if (!seams.length) return null
  let best = 0
  let bestDist = Infinity
  for (const [i, seam] of seams.entries()) {
    const rect = seam.getBoundingClientRect()
    const dist = Math.abs(clientY - (rect.top + rect.bottom) / 2)
    if (dist < bestDist) {
      bestDist = dist
      best = seam.dataset.seam == null ? i : Number(seam.dataset.seam)
    }
  }
  return best
}

function nearestSeamIndex(clientY: number): number | null {
  return nearestSeamIndexInList(flowListEl.value, clientY)
}

function onFlowDragStart(id: string, event: DragEvent, kind: 'row' | 'group' = 'row') {
  if (kind === 'row' && (!flowDragEnabled.value || isFlowDragIgnoreTarget(event))) {
    event.preventDefault()
    return
  }
  event.dataTransfer?.setData('text/plain', id)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  hoveredFlowCardLink.value = null
  flowDrag.value = { kind, id }
}

function onFlowSortDragOver(event: DragEvent) {
  if (!flowDrag.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const index = nearestSeamIndex(event.clientY)
  if (index == null) return
  flowDropIndex.value = index
}

function onFlowSortDrop(event: DragEvent) {
  const drag = flowDrag.value
  if (!drag) return
  event.preventDefault()
  const index = nearestSeamIndex(event.clientY) ?? flowDropIndex.value
  if (index != null) {
    if (drag.kind === 'group') moveGroup(drag.id, index)
    else reorderFlowToIndex(drag.id, index)
  }
  onFlowDragEnd()
}

function onFlowDragEnd() {
  flowDrag.value = null
  flowDropIndex.value = null
}

function onPrepDragStart(preparationItemId: string, event: DragEvent) {
  if (!prepDragEnabled.value || (!props.workspace && modalTab.value !== 'prep') || isFlowDragIgnoreTarget(event)) {
    event.preventDefault()
    return
  }
  event.dataTransfer?.setData('text/plain', preparationItemId)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  prepDraggingId.value = preparationItemId
}

function onPrepSortDragOver(event: DragEvent) {
  if (!prepDragEnabled.value || !prepDraggingId.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const index = nearestSeamIndexInList(prepListEl.value, event.clientY, event.clientX)
  if (index == null) return
  prepDropIndex.value = index
}

function onPrepSortDrop(event: DragEvent) {
  if (!prepDragEnabled.value || !prepDraggingId.value) return
  event.preventDefault()
  const index =
    nearestSeamIndexInList(prepListEl.value, event.clientY, event.clientX) ?? prepDropIndex.value
  if (index != null) reorderPreparedToIndex(prepDraggingId.value, index)
  prepDraggingId.value = null
  prepDropIndex.value = null
}

function onPrepDragEnd() {
  prepDraggingId.value = null
  prepDropIndex.value = null
}

function reorderPreparedToIndex(fromId: string, toIndex: number) {
  const next = ensureSchemeSlots(slots.value)
  const slot = next[activeSlotIndex.value]
  if (!slot) return
  const fromIndex = slot.prepared.findIndex((item) => item.id === fromId)
  if (fromIndex < 0) return
  let dest = toIndex
  const [item] = slot.prepared.splice(fromIndex, 1)
  if (fromIndex < dest) dest -= 1
  if (dest < 0) dest = 0
  if (dest > slot.prepared.length) dest = slot.prepared.length
  slot.prepared.splice(dest, 0, item!)
  slots.value = next
}

function flowSkipReason(entry: FlowEntry): string | null {
  const ref = resolveSkillReference(entry, buffStore.skillDirectory.lookup, currentAgentId.value)
  if (!ref.skill) return ref.reason
  const hit = props.hits?.find((item) => item.id === entry.id)
  if (!hit) {
    const actors = eventParticipants(entry, currentAgentId.value)
    return dualAgentHintForAgents(ref.skill, actors.anomalyPowerAgentId, actors.triggerAgentId)
  }
  return getHitSkipReason(hit, { teamSlots: props.teamSlots, agents: props.agents })
}

/** 乱流/耀变触发者不合规时不展示倍率，改为提醒文案 */
function anomalyTriggerMultHint(
  skill: Skill,
  triggerAgentId: string | null | undefined,
): string | null {
  if (skill.damageType === 'turbulence') {
    if (!triggerAgentId || !isTurbulenceWindTrigger(props.agents, triggerAgentId)) {
      return '乱流仅当异常类触发者为风属性角色时才能生效'
    }
  }
  if (skill.damageType === 'radiance') {
    const trigger = triggerAgentId
      ? props.agents.find((item) => item.id === triggerAgentId)
      : null
    if (!isLuminousAgent(trigger)) {
      return '耀变仅当异常类触发者为蕾米埃尔时才能生效'
    }
  }
  return null
}

const customDraft = reactive({
  name: '',
  damageType: 'normal' as SkillDamageType,
  skillTypes: [] as SkillTypeId[],
  intrinsicMultipliers: undefined as Skill['intrinsicMultipliers'],
  baseMult: 0 as number | '',
  multiplierMode: 'event' as NonNullable<Skill['multiplierMode']>,
  multiplierCorrectionPercent: 100 as number | '',
  isPolarDisorder: false,
  settlementMult: 0,
  note: '',
})

const detailDraft = reactive({
  name: '',
  damageType: 'normal' as SkillDamageType,
  skillTypes: [] as SkillTypeId[],
  intrinsicMultipliers: undefined as Skill['intrinsicMultipliers'],
  baseMult: 0 as number | '',
  multiplierMode: 'event' as NonNullable<Skill['multiplierMode']>,
  multiplierCorrectionPercent: 100 as number | '',
  isPolarDisorder: false,
  settlementMult: 0,
  note: '',
  /** 本方案显示名（仅准备条目） */
  alias: '',
})
const detailSaveHint = ref('')

watch(
  () => {
    if (!detailSkill.value) return ''
    const preparationItemId = detailPrepared.value?.id ?? ''
    return `${detail.value?.kind}:${detailSkill.value.id}:${preparationItemId}`
  },
  () => {
    const skill = detailSkill.value
    detailSaveHint.value = ''
    if (!skill) return
    detailDraft.name = skill.name
    detailDraft.damageType = skill.damageType
    detailDraft.skillTypes = [...skill.skillTypes]
    detailDraft.intrinsicMultipliers = normalizeIntrinsicMultipliers(skill.intrinsicMultipliers)
    detailDraft.baseMult = skill.baseMult
    detailDraft.multiplierMode = resolveSkillMultiplierSettings(skill).multiplierMode
    detailDraft.multiplierCorrectionPercent = skill.multiplierCorrectionPercent ?? 100
    detailDraft.isPolarDisorder = skill.isPolarDisorder === true
    detailDraft.settlementMult = skill.settlementMult ?? 0
    detailDraft.note = resolveSkillNote(skill.id, skill.note)
    detailDraft.alias = detailPrepared.value?.alias ?? ''
  },
)

function validatedCustomMultiplier(draft: typeof customDraft, source?: Skill) {
  const { multiplierMode } = draft
  return normalizeSkillMultiplierDefinition({
    damageType: draft.damageType,
    baseMult: draft.baseMult === '' ? undefined : draft.baseMult,
    multiplierMode,
    multiplierCorrectionPercent: draft.multiplierCorrectionPercent === '' ? undefined : draft.multiplierCorrectionPercent,
    isPolarDisorder: draft.isPolarDisorder,
    ...(multiplierMode === 'growth' && source ? {
      multiplierTalentLevelKey: source.multiplierTalentLevelKey,
      damagePercentage: source.damagePercentage,
      damagePercentageGrowth: source.damagePercentageGrowth,
    } : {}),
  })
}

async function saveCustomSkill() {
  const name = customDraft.name.trim()
  if (!name) {
    customSaveHint.value = '请填写招式名称'
    return
  }
  customSaveHint.value = ''
  const anomaly = skillNeedsDualAgents(customDraft.damageType)
  let multiplier: ReturnType<typeof validatedCustomMultiplier>
  try {
    multiplier = validatedCustomMultiplier(customDraft)
  } catch (error) {
    customSaveHint.value = error instanceof Error ? error.message : '倍率设置无效'
    return
  }
  const skill: Skill = {
    id: createCustomSkillId(),
    name,
    agentId: currentAgentId.value,
    source: 'custom',
    damageType: customDraft.damageType,
    skillTypes: anomaly ? [] : [...customDraft.skillTypes],
    intrinsicMultipliers: normalizeIntrinsicMultipliers(customDraft.intrinsicMultipliers),
    ...multiplier,
    element: '',
    settlementMult:
      !anomaly && Number(customDraft.settlementMult)
        ? Number(customDraft.settlementMult)
        : undefined,
    note: customDraft.note.trim() || undefined,
  }
  try {
    await buffStore.upsertCustomSkillDoc(skill)
  } catch (error) {
    customSaveHint.value = error instanceof Error ? error.message : '保存招式失败'
    return
  }
  addPrepared(skill)
  customDraft.name = ''
  customDraft.baseMult = 0
  customDraft.multiplierMode = 'event'
  customDraft.multiplierCorrectionPercent = 100
  customDraft.isPolarDisorder = false
  customDraft.settlementMult = 0
  customDraft.skillTypes = []
  customDraft.intrinsicMultipliers = undefined
  customDraft.note = ''
  showCustomForm.value = false
}

function displaySkillNote(skill: Skill | null | undefined): string {
  if (!skill) return ''
  return resolveSkillNote(skill.id, skill.note)
}

async function saveDetailNote(): Promise<boolean> {
  const skill = detailSkill.value
  if (!skill) return false
  const note = detailDraft.note.trim()
  const base = (skill.note ?? '').trim()
  if (skill.source === 'custom' && detailCanEditDefinition.value) {
    try {
      await buffStore.upsertCustomSkillDoc({
        ...skill,
        note: note || undefined,
      })
    } catch (error) {
      detailSaveHint.value = error instanceof Error ? error.message : '保存备注失败'
      return false
    }
    clearSkillNoteOverride(skill.id)
    detailSaveHint.value = '备注已保存'
    return true
  }
  if (note === base) {
    clearSkillNoteOverride(skill.id)
    detailSaveHint.value = note ? '已与管理端备注一致' : '已清除本机备注'
    return true
  }
  setSkillNoteOverride(skill.id, note)
  detailSaveHint.value = '备注已保存到本机'
  return true
}

/** 保存本页可编辑内容：本方案显示名 + 备注（招式定义仍只读） */
async function saveDetailPage() {
  const flowGeneration = props.flowGeneration
  const prepared = detailPrepared.value
  const alias = detailDraft.alias.trim()
  if (!(await saveDetailNote()) || flowGeneration !== props.flowGeneration) return
  if (prepared && (prepared.alias ?? '') !== alias) {
    updatePrepared(prepared.id, { alias: alias || null })
  }
  detailSaveHint.value = '已保存本页内容'
}

function resetDetailNote() {
  const skill = detailSkill.value
  if (!skill) return
  clearSkillNoteOverride(skill.id)
  detailDraft.note = (skill.note ?? '').trim()
  detailSaveHint.value = '已恢复管理端备注'
}

async function saveDetailSkill() {
  const flowGeneration = props.flowGeneration
  const skill = detailSkill.value
  if (!skill || skill.source !== 'custom' || detail.value?.kind !== 'library') return
  const name = detailDraft.name.trim()
  if (!name) {
    detailSaveHint.value = '请填写名称'
    return
  }
  const anomaly = skillNeedsDualAgents(detailDraft.damageType)
  const intrinsicMultipliers = normalizeIntrinsicMultipliers(detailDraft.intrinsicMultipliers)
  try {
    await buffStore.upsertCustomSkillDoc({
      ...skill,
      name,
      damageType: detailDraft.damageType,
      skillTypes: anomaly ? [] : [...detailDraft.skillTypes],
      intrinsicMultipliers,
      ...validatedCustomMultiplier(detailDraft, skill),
      settlementMult:
        !anomaly && Number(detailDraft.settlementMult)
          ? Number(detailDraft.settlementMult)
          : undefined,
      note: detailDraft.note.trim() || undefined,
    })
  } catch (error) {
    detailSaveHint.value = error instanceof Error ? error.message : '保存招式失败'
    return
  }
  clearSkillNoteOverride(skill.id)
  if (flowGeneration !== props.flowGeneration) return
  detailDraft.intrinsicMultipliers = intrinsicMultipliers
  detailSaveHint.value = '已保存'
}

/** 已保存方案的引用只读查询，等读完再提示 */
async function skillRefPlaces(skillId: string): Promise<{ inCurrent: boolean; saved: string[] }> {
  const inCurrent = gainTargetSkillIds(props.extraGains).has(skillId) || (props.allFlowSlots ?? slots.value).some((slot) =>
    slot.flow.some(item => item.skillSource === 'custom' && item.skillId === skillId)
    || slot.prepared?.some(item => !item.unboundReason && item.skillSource === 'custom' && item.skillId === skillId),
  )
  const references = await findSchemeSkillReferences(skillId)
  return { inCurrent, saved: references.map(row => row.folder + '/' + row.name) }
}

async function deleteCustomSkill(skill: Skill) {
  if (skill.source !== 'custom') return
  let places: { inCurrent: boolean; saved: string[] }
  try {
    places = await skillRefPlaces(skill.id)
  } catch (error) {
    // 读取失败保留招式数据，不改动引用；只报错
    libraryWriteHint.value = `读取方案引用失败：${error instanceof Error ? error.message : String(error)}`
    return
  }
  const locations = [...(places.inCurrent ? ['当前方案'] : []), ...places.saved]
  const message = locations.length
    ? `「${skill.name}」仍被以下方案引用，删除后招式或增益目标将不可用。确定删除？\n${locations.join('\n')}`
    : `删除自定义招式「${skill.name}」？`
  openConfirm(
    {
      title: '删除自定义招式',
      message,
      confirmText: '删除',
      danger: true,
    },
    async () => {
      libraryWriteHint.value = ''
      try {
        await buffStore.removeCustomSkillDoc(skill.id)
      } catch (error) {
        libraryWriteHint.value = error instanceof Error ? error.message : '删除招式失败'
        return
      }
      clearSkillNoteOverride(skill.id)
    },
  )
}

const currentFlowSkills = computed(() => new Map(currentSlot.value.flow.map(entry =>
  [entry, resolveSkillReference(entry, buffStore.skillDirectory.lookup, currentAgentId.value)] as const)))

function flowSkill(entry: FlowEntry): Skill | null {
  return (currentFlowSkills.value.get(entry) ??
    resolveSkillReference(entry, buffStore.skillDirectory.lookup, currentAgentId.value)).skill
}

function flowSkillName(entry: FlowEntry): string {
  const skill = flowSkill(entry)
  if (!skill) return resolveSkillReference(entry, buffStore.skillDirectory.lookup, currentAgentId.value).reason
  return preparedBySkillId.value.get(skill.id)?.alias?.trim() || skill.name
}

watch(expanded, (open) => {
  if (!open) {
    detail.value = null
    showCustomForm.value = false
  }
})

function expand() {
  expanded.value = true
}

function onModalKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (props.workspace) {
    // 先让当前弹窗、菜单或正在拖动的行处理 Esc。
    if (flowFocused.value && !event.defaultPrevented && !event.isComposing && !event.repeat &&
        !flowDrag.value && !prepDraggingId.value &&
        !document.querySelector('dialog[open], .af-variant-menu, .af-popup')) {
      flowFocused.value = false
    }
    return
  }
  if (zoneTip.value) {
    zoneTip.value = null
    return
  }
  if (showCustomForm.value) {
    closeCustomForm()
    return
  }
  if (detail.value) closeDetail()
}

onMounted(() => window.addEventListener('keydown', onModalKeydown))
onUnmounted(() => window.removeEventListener('keydown', onModalKeydown))

const flowBoard = computed<FlowBuffBoard>(() => {
  const entries = new Map(currentSlot.value.flow.map(entry => [entry.id, entry]))
  const hits = new Map(props.hits?.map(hit => [hit.id, hit]))
  const items = props.buffEffects ?? []
  return {
    rows: flowBuffTableRows.value, columns: flowBuffTableColumns.value, states: flowBuffTableStates.value,
    entries, effects: new Map(items.map(item => [item.effect.id, item])),
    enabled: new Set([...enabledBySlot.value.values()].flatMap(ids => [...ids])),
    editable: props.flowEditable !== false && !props.flowSwitching,
    cellText: flowBuffCellText, cellNote: flowBuffCellNote,
    parameters(row, effectId) {
      const hit = hits.get(row.key)
      if (!hit) return
      const buffOverride = entries.get(row.entryId)?.buffOverrides ?? null
      return props.buffAnalysisRuntime?.getHitConfiguration(activeSlotIndex.value, { ...hit, buffOverride })[effectId]
    },
    apply(keys, column, action) {
      const changed = editFlowBuffRange(flowBoard.value, keys, column, action)
      if (!changed.size) return
      slots.value = slots.value.map((slot, index) => index === activeSlotIndex.value
        ? { ...slot, flow: slot.flow.map(entry => changed.get(entry.id) ?? entry) } : slot)
    },
  }
})

defineExpose({ expand, flowBoard })

/** 三选项的展示态：可用性由页级判定（数据算过且未过期） */
const panelSourceOptions = computed(() => {
  const availability = props.panelSourceAvailability
  const reason = (text?: string | null) => props.workspace && text
    ? text.replace('配装分析 · 最优求解', '配装 → 最优求解').replace('配装分析 · 词条配比分析', '配装 → 词条配比')
    : text ?? null
  return [
    {
      mode: 'config' as const,
      label: '角色配置面板',
      enabled: availability?.config?.enabled ?? true,
      reason: availability?.config?.reason ?? null,
      detail: availability?.config?.detail ?? null,
      help: props.workspace ? '使用「队伍 → 编辑 → 面板」中选用的面板' : '用「代理人 → 导入」里录入的激活面板',
    },
    {
      mode: 'allocation' as const,
      label: props.workspace ? '配装 · 最优求解' : '词条分析 · 最优分配',
      enabled: availability?.allocation?.enabled ?? false,
      reason: reason(availability?.allocation?.reason),
      detail: availability?.allocation?.detail ?? null,
      help: '用求解出的词条数叠加在基准面板上',
    },
    {
      mode: 'sweep' as const,
      label: props.workspace ? '配装 · 词条配比 · 已选分配' : '词条分析 · 当前点击柱',
      enabled: availability?.sweep?.enabled ?? false,
      reason: reason(availability?.sweep?.reason),
      detail: availability?.sweep?.detail ?? null,
      help: props.workspace ? '使用词条配比图中选中的分配' : '用柱图上当前点击那根柱的词条数叠加',
    },
  ]
})

/** 按钮 tooltip：可用时给「用的是哪一组词条」，不可用时说明原因 */
function panelSourceTitle(option: {
  enabled: boolean
  reason: string | null
  detail: string | null
  help: string
}): string {
  if (!option.enabled) return option.reason ?? '暂不可用'
  return option.detail ? `${option.detail} —— ${option.help}` : option.help
}

/** 选中项失效时的提示（回落 ① 的理由要说清楚，避免看着像 bug） */
const panelSourceNotice = computed(() => {
  const mode = props.panelSourceMode ?? 'config'
  if (mode === 'config') return null
  const option = panelSourceOptions.value.find((item) => item.mode === mode)
  if (!option || option.enabled) return null
  return `${option.label}：${option.reason ?? '暂不可用'}（已回落到角色配置面板）`
})

/**
 * 「查看面板」展示：字段表与格式化与顶部槽位卡片同口径（TeamSlotSwitcher）。
 * 保持单一事实来源的折中：这是纯展示常量，复制维护并注明来源。
 */
const EXTERNAL_PREVIEW_FIELDS: { key: keyof PanelStats; label: string }[] = [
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

/** 局内面板比局外多出的字段（与顶部「局内面板」一致）：锋御专属锐爆 + 异常系 5 项 */
const FINAL_EXTRA_PREVIEW_FIELDS: { key: keyof PanelStats; label: string }[] = [
  { key: 'sharpenCritDmgBonus', label: '锐爆伤害%' },
  { key: 'attributeAnomalyCritRate', label: '属性异常暴击%' },
  { key: 'attributeAnomalyCritDmg', label: '属性异常爆伤%' },
  { key: 'attributeAnomalyDmgBonus', label: '属性异常增伤%' },
  { key: 'disorderDmgBonus', label: '紊乱增伤%' },
  { key: 'turbulenceDmgBonus', label: '乱流增伤%' },
]

/** 局外展示字段：通用 12 项 + 锋御初始锐爆伤害 */
const showcaseExternalFields = computed(() => {
  const slot = props.teamSlots[activeSlotIndex.value]
  const agent = slot?.agentId ? props.agents.find((item) => item.id === slot.agentId) : undefined
  return agent?.profession === '锋御'
    ? [...EXTERNAL_PREVIEW_FIELDS, FINAL_EXTRA_PREVIEW_FIELDS[0]!]
    : EXTERNAL_PREVIEW_FIELDS
})

/** 局内展示字段：通用 12 项 + （锋御加锐爆）+ 异常系 5 项（同顶部「局内面板」） */
const showcaseFinalFields = computed(() => {
  const slot = props.teamSlots[activeSlotIndex.value]
  const agent = slot?.agentId ? props.agents.find((item) => item.id === slot.agentId) : undefined
  if (agent?.profession === '锋御') return [...EXTERNAL_PREVIEW_FIELDS, ...FINAL_EXTRA_PREVIEW_FIELDS]
  return [
    ...EXTERNAL_PREVIEW_FIELDS,
    ...FINAL_EXTRA_PREVIEW_FIELDS.filter((field) => field.key !== 'sharpenCritDmgBonus'),
  ]
})

/** 面板展示开关：三选项下方的「查看面板」按钮控制 */
const panelShowcaseOpen = ref(false)

const showcaseMode = computed<'config' | 'allocation' | 'sweep'>(
  () => props.panelSourceMode ?? 'config',
)

/** ②③ 展示数据（config 用顶部同源预览，不走这条通道） */
const showcaseDisplayOption = computed<SkillFlowDisplayOption | null>(() => {
  const mode = showcaseMode.value
  if (mode === 'config') return null
  return props.displayPanelSources?.[mode] ?? null
})

/** ②③ 未算 / 签名过期的原因（直接引用页级 availability 的口径，不重复判断） */
const showcaseUnavailableReason = computed<string | null>(() => {
  if (showcaseMode.value === 'config') return null
  const option = panelSourceOptions.value.find((item) => item.mode === showcaseMode.value)
  return option && !option.enabled ? (option.reason ?? '暂不可用') : null
})

/** 当前展示的对象：局外 + 局内（②③ 有签名判定；config 就是顶部卡片同源数据） */
const showcasePanel = computed<{ external: PanelStats; final: PanelStats | null } | null>(() => {
  const mode = showcaseMode.value
  const raw = mode === 'config'
    ? (props.configPanelPreview ?? null)
    : (() => {
        const option = showcaseDisplayOption.value
        if (!option || showcaseUnavailableReason.value) return null
        return { external: option.mainExternal, final: option.finalPanel }
      })()
  if (!raw) return null
  return {
    ...raw,
    external: withBaseSharpenForDisplay(
      raw.external, currentAgent.value?.profession, currentAgent.value?.basePanel.sharpenCritDmgBonus,
    ),
  }
})

const showcaseTitle = computed(() => {
  const option = panelSourceOptions.value.find((item) => item.mode === showcaseMode.value)
  return option?.label ?? '角色配置面板'
})

// 左栏跟随角色，右栏跟随流程。切换阶段前记住右栏位置，不滚动整个工作区。
const libraryList = ref<HTMLUListElement>()
function scrollKey() {
  return [props.workspace?.schemeId, activeSlotIndex.value, currentAgentId.value,
    modalTab.value === 'prep' ? 'library' : props.workspace?.flowId].join('/')
}
const { focused: flowFocused, rows: flowRows, damageMode, cycleDamageMode } = useFlowLayout(
  () => props.workspace?.section === 'flow', scrollKey, () => props.workspace?.schemeId,
  flowListEl, libraryList,
)
// 密度档位是目标数。受最小行高限制时，在已有说明中报告真实容量，含空白行。
const flowCapacity = ref(0)
watch([flowListEl, flowRows, flowFocused, () => currentSlot.value.flow.length > 0, () => props.workspace?.section],
  ([list], _, onCleanup) => {
    flowCapacity.value = 0
    if (!list || props.workspace?.section !== 'flow' || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      // 折叠组内的行仍在 DOM 中但不可见，量行高要跳过它们
      const height = Array.from(list.querySelectorAll<HTMLElement>('[data-row="flow"],[data-row="blank"]'))
        .find((row) => row.getBoundingClientRect().height > 0)?.getBoundingClientRect().height
      flowCapacity.value = height ? Math.floor((list.clientHeight + 0.5) / height) : 0
    }
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    onCleanup(() => observer.disconnect())
  }, { flush: 'post' })
const flowDensityHint = computed(() => {
  const target = '每屏目标 ' + flowRows.value + ' 行，空白行也占一行。'
  if (!flowCapacity.value || flowCapacity.value >= flowRows.value) return target
  return target + '当前可完整显示 ' + flowCapacity.value + ' 行。' + (flowFocused.value ? '' : '进入专注编排可增加可用高度。')
})
watch([activeSlotIndex, currentAgentId, () => props.workspace?.schemeId], () => {
  if (props.workspace && prepListEl.value) prepListEl.value.scrollTop = 0
})
watch([libraryQuery, libraryKindDirect, libraryKindAnomaly, librarySourceCustom,
  librarySourcePreset, librarySkillCategory], () => {
  if (props.workspace && libraryList.value) libraryList.value.scrollTop = 0
})
function resetFilters() {
  libraryKindDirect.value = libraryKindAnomaly.value = false
  librarySourceCustom.value = librarySourcePreset.value = false
  librarySkillCategory.value = 'all'
}
const filtered = computed(() => libraryKindDirect.value !== libraryKindAnomaly.value ||
  librarySourceCustom.value !== librarySourcePreset.value || librarySkillCategory.value !== 'all')
const references = computed(() => {
  const counts = new Map<string, number>()
  for (const entry of currentSlot.value.flow) {
    const skill = flowSkill(entry)
    if (skill) counts.set(skill.id, (counts.get(skill.id) ?? 0) + 1)
  }
  return counts
})
const staggered = computed(() => currentSlot.value.flow.filter(item => resolveFlowStaggerPhase(item) === 'stagger').length)

// 与统计页共用已结算的正式流程，排除准备区的预览值。
const flowAnalysis = computed(() => buildSkillFlowDamageAnalysis({
  slotCount: props.teamSlots.length, slots: slots.value, hits: props.hits, hitDamages: props.hitDamages,
}))
const flowProblem = computed(() => props.resolveFlowProblem?.() ?? '')
const teamDamageText = computed(() =>
  flowProblem.value || props.flowSwitching ? '—' : formatDamage(flowAnalysis.value.total),
)
const rowDamageLabel = computed(() => damageMode.value === 'single' ? '单次伤害' : '本行伤害')
const shortDamage = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })

function flowDamageDisplay(entry: FlowEntry) {
  const count = resolveFlowEntryCount(entry)
  const total = count > 0 && !props.flowSwitching && (!props.hits || props.hits.some(hit => hit.id === entry.id))
    ? sumHitDamagesForEntry(props.hitDamages, entry.id) : null
  const damage = formatDamage(total ?? undefined)
  if (!props.workspace || damageMode.value === 'hidden') return { damage }
  const amount = total != null ? total / (damageMode.value === 'single' ? count : 1) : undefined
  const text = formatDamage(amount) || '—'
  const short = amount != null && amount >= 10000 ? shortDamage.format(amount) : text
  return { damage, rowDamage: { text, short, title: rowDamageLabel.value + '　' + text } }
}

const sortTarget = ref<{ id: string; name: string; size: number; index: number; list: 'flow' | 'prep' | 'group' } | null>(null)
const sortPosition = ref(1)
function chooseGroupPosition(id: string) {
  const group = groups.value.get(id)
  if (!group) return
  const index = sequence.value.findIndex(row => row.entry?.editorGroupId === id)
  const size = sequence.value.length - group.members.length + 1
  sortTarget.value = { id, name: '组' + group.number + ' · 首行位置', size, index, list: 'group' }
  sortPosition.value = index + 1
}
function choosePosition(id: string, name: string, list: 'flow' | 'prep') {
  const rows = list === 'flow' ? sequence.value : currentSlot.value.prepared
  const index = rows.findIndex(item => item.id === id)
  if (index < 0) return
  sortTarget.value = { id, name, size: rows.length, index, list }
  sortPosition.value = index + 1
}
function applyPosition() {
  const target = sortTarget.value
  if (!target || !Number.isInteger(sortPosition.value) || sortPosition.value < 1 || sortPosition.value > target.size) return
  const pos = sortPosition.value - 1
  if (target.list === 'group') {
    const rest = sequence.value.filter(row => row.entry?.editorGroupId !== target.id)
    moveGroup(target.id, rest[pos] ? sequence.value.indexOf(rest[pos]) : sequence.value.length)
  } else if (target.index !== pos) {
    const reorder = target.list === 'flow' ? reorderFlowToIndex : reorderPreparedToIndex
    reorder(target.id, pos > target.index ? pos + 1 : pos)
  }
  sortTarget.value = null
}
watch([activeSlotIndex, () => props.flowGeneration, () => props.workspace?.section], () => {
  sortTarget.value = null
  panelShowcaseOpen.value = false
  if (props.workspace) {
    libraryWriteHint.value = ''
    if (props.workspace.section !== 'flow') closeDetail()
  }
})
watch(() => !!props.workspace, enabled => {
  prepDragEnabled.value = flowDragEnabled.value = enabled
}, { immediate: true })

const notice = computed(() => props.flowSwitching ? '正在切换流程…'
  : preparationNotice.value || libraryWriteHint.value || props.workspace?.notice)
function clearNotices() {
  preparationNotice.value = ''
  libraryWriteHint.value = ''
}
watch([preparationNotice, libraryWriteHint], (_, __, cleanup) => {
  if (!props.workspace || !notice.value) return
  const timer = setTimeout(clearNotices, 4600)
  cleanup(() => clearTimeout(timer))
})
function scrollToAppend(list: 'flow' | 'prep') {
  if (props.workspace?.section !== 'flow') return
  void nextTick(() => {
    const el = list === 'flow' ? flowListEl.value : prepListEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}
</script>

<template>
  <section id="skill-flow" class="calc-mode-section damage-anchor"
    :class="{ 'arc-flow': workspace?.section === 'flow', 'af-focus': flowFocused }"
    :aria-busy="flowSwitching || undefined">
    <header v-if="!workspace" class="calc-mode-header">
      <h2 class="calc-peer-title">
        招式流程
        <InfoTip
          label="招式流程说明"
          text="本方案同一角色的流程共用准备列表，招式不重复，移除不影响流程。可直接插入预设招式组。异常角色默认使用出招者，在流程详情单独设置。"
        />
      </h2>
    </header>

    <div v-if="!workspace" class="sf-agent-tabs" role="tablist" aria-label="角色流程">
      <button
        v-for="(slot, index) in teamSlots"
        :key="index"
        type="button"
        class="sf-agent-tab"
        :class="{ active: activeSlotIndex === index }"
        @click="activeSlotIndex = index"
      >
        {{ slotLabel(slot, index) }}
      </button>
    </div>

    <div v-if="!workspace" class="flow-summary">
      <span class="flow-summary-counts">
        {{ currentTeamSlotLabel }} · 已准备 {{ currentSlot.prepared.length }} 条 · 流程 {{ currentSlot.flow.length }} 项
      </span>
      <button type="button" class="sf-toggle-btn" @click="expanded = !expanded">
        {{ expanded ? '收起' : '展开' }}
      </button>
    </div>

    <!--
      用哪份面板（三选项）。三态共用同一张按输入分键的记忆表，切来源时各自留着自己的结果。
      未算过 / 配置改动过的选项禁用（宁可禁用也不显示过期数字），见 utils/skillFlowPanelSource.ts。
    -->
    <div v-if="!workspace" class="sf-panel-source" role="radiogroup" aria-label="招式伤害用哪份面板">
      <span class="sf-panel-source-label">伤害面板</span>
      <button
        v-for="option in panelSourceOptions"
        :key="option.mode"
        type="button"
        role="radio"
        class="chip chip--control"
        :class="{ active: (panelSourceMode ?? 'config') === option.mode }"
        :aria-checked="(panelSourceMode ?? 'config') === option.mode"
        :disabled="!option.enabled"
        :title="panelSourceTitle(option)"
        @click="emit('update:panelSourceMode', option.mode)"
      >
        {{ option.label }}
      </button>
      <span v-if="panelSourceNotice" class="sf-panel-source-notice">{{ panelSourceNotice }}</span>
    </div>

    <!-- 查看面板：三选项下方按钮，点击展示当前选项的局外 + 局内（风格与顶部槽位卡片一致） -->
    <div v-if="!workspace || panelShowcaseOpen" class="sf-panel-showcase">
      <button
        v-if="!workspace"
        type="button"
        class="sf-panel-showcase-toggle"
        :aria-expanded="panelShowcaseOpen"
        @click="panelShowcaseOpen = !panelShowcaseOpen"
      >
        {{ panelShowcaseOpen ? '收起面板' : '查看面板' }}
      </button>
      <ArcadeLayer v-if="panelShowcaseOpen" :inline="!workspace" :open="true" title="当前面板" icon="grid"
        kind="sheet" class="af-preview" @close="panelShowcaseOpen = false">
      <div class="sf-panel-showcase-body">
        <div class="sf-panel-showcase-head">
          <p class="sf-panel-showcase-title">{{ showcaseTitle }}</p>
          <span
            v-if="showcaseMode === 'config' && configPanelPreview?.sourceKind"
            class="sf-panel-showcase-tags"
          >
            <span
              v-for="kind in AGENT_PANEL_SOURCE_ORDER"
              :key="`src-${kind}`"
              class="sf-panel-showcase-tag"
              :class="{ active: configPanelPreview?.sourceKind === kind }"
            >
              {{ AGENT_PANEL_SOURCE_LABELS[kind] }}
            </span>
          </span>
        </div>
        <p v-if="showcaseUnavailableReason" class="sf-panel-showcase-empty">
          {{ showcaseUnavailableReason }}（已回落到角色配置面板）
        </p>
        <template v-else-if="showcasePanel">
          <p class="sf-panel-showcase-sub">局外面板</p>
          <dl class="sf-panel-showcase-grid">
            <div
              v-for="field in showcaseExternalFields"
              :key="`ext-${field.key}`"
              class="sf-panel-showcase-item"
            >
              <dt>{{ field.label }}</dt>
              <dd>{{ formatPanelStat(field.key, showcasePanel.external[field.key]) }}</dd>
            </div>
            <div v-for="row in resourceRecoveryRows(currentAgent?.basePanel)" :key="row.key" class="sf-panel-showcase-item">
              <dt>{{ row.label }}</dt>
              <dd>{{ row.value }}</dd>
            </div>
          </dl>
          <template v-if="showcasePanel.final">
            <p class="sf-panel-showcase-sub sf-panel-showcase-sub--final">局内面板（含增益）</p>
            <dl class="sf-panel-showcase-grid">
              <div
                v-for="field in showcaseFinalFields"
                :key="`fin-${field.key}`"
                class="sf-panel-showcase-item"
              >
                <dt>{{ field.label }}</dt>
                <dd>{{ formatPanelStat(field.key, showcasePanel.final![field.key]) }}</dd>
              </div>
              <div v-for="row in resourceRecoveryRows(currentAgent?.basePanel)" :key="row.key" class="sf-panel-showcase-item">
                <dt>{{ row.label }}</dt>
                <dd>{{ row.value }}</dd>
              </div>
            </dl>
          </template>
          <p v-else class="sf-panel-showcase-empty">暂无局内结果</p>
        </template>
        <p v-else class="sf-panel-showcase-empty">暂无可展示的面板数据</p>
      </div>
      </ArcadeLayer>
    </div>

    <div v-show="expanded || !!workspace" class="skill-flow-modal skill-flow-editor">
        <div class="flow-editor-toolbar" :class="{ 'arc-toolbar af-toolbar': workspace }">
          <h2 v-if="workspace" class="af-title">{{ flowFocused ? '专注编排' : '招式流程' }}
            <InfoTip label="招式流程说明" :items="[
              '准备阶段从招式库选招式，同一角色的所有流程共用准备列表。',
              '每个招式只准备一次，移除不影响流程。点加号可重复出招，也可直接插入预设招式组。',
              '右侧每屏可选 12、16 或 20 行。窗口高度不足时，优先保证按钮可操作。',
              '专注编排临时收起编队栏和导航，按 Esc 退出。两种视图分别记住行数。',
              '异常角色默认使用出招者，可在流程详情分别指定。已指定的角色离队时需重新选择。'
            ]" />
          </h2>
          <button
            type="button"
            class="flow-stage-tab"
            :class="{ active: modalTab === 'prep' }"
            :aria-pressed="modalTab === 'prep'"
            :disabled="flowSwitching"
            @click="modalTab = 'prep'"
          >
            准备阶段
          </button>
          <slot name="flow-variants" :viewing="modalTab === 'flow'" :open-flow="() => { modalTab = 'flow' }" />
          <div v-if="workspace" class="af-tools">
            <div class="af-density" role="group" aria-label="流程编排每屏行数" :title="flowDensityHint"
              :class="{ 'af-density-hidden': modalTab !== 'flow' }">
              <span>编排</span>
              <button v-for="n in flowRowOptions" :key="n" type="button"
                :aria-label="'每屏 ' + n + ' 行'" :aria-pressed="flowRows === n"
                @click="flowRows = n">{{ n }}</button>
              <span>行</span>
            </div>
            <FlowPopover class="arc-btn af-source" label="切换伤害面板">
              <template #trigger>
                <ArcadeIcon name="grid" :size="16" /><span>{{ showcaseTitle }}</span>
                <b v-if="panelSourceNotice">!</b><ArcadeIcon name="down" :size="15" />
              </template>
              <template #default="{ close }">
                <button v-for="option in panelSourceOptions" :key="option.mode" type="button"
                  :aria-pressed="showcaseMode === option.mode" :disabled="!option.enabled"
                  @click="emit('update:panelSourceMode', option.mode); close()">
                  {{ option.label }}<small>{{ panelSourceTitle(option) }}</small>
                </button>
                <p v-if="panelSourceNotice" class="af-source-note">{{ panelSourceNotice }}</p>
                <button type="button" @click="close(); panelShowcaseOpen = true">查看当前面板 ↗</button>
              </template>
            </FlowPopover>
            <button type="button" class="arc-btn arc-primary af-to-buffs" :disabled="flowSwitching || !flowEditable"
              @click="emit('open-flow-buffs')"><ArcadeIcon name="buff" :size="16" />流程增益表</button>
            <button type="button" class="arc-btn af-focus-toggle"
              :title="flowFocused ? '退出专注（Esc）' : '专注编排'" :aria-pressed="flowFocused"
              :aria-label="flowFocused ? '退出专注' : '专注编排'" @click="flowFocused = !flowFocused">
              <ArcadeIcon :name="flowFocused ? 'restore' : 'expand'" :size="17" />
              <span>{{ flowFocused ? '退出专注' : '专注编排' }}</span>
            </button>
          </div>
        </div>
        <div class="modal-body" :inert="flowSwitching || undefined">
          <p v-if="flowEditable === false" class="empty-hint modal-empty">没有可编辑的流程。可以新建空流程，或导出损坏流程的原始数据尝试恢复。</p>
          <p v-else-if="!currentAgentId" class="empty-hint modal-empty">请先在编队里选择角色。
            <button v-if="workspace" type="button" class="arc-btn arc-primary" @click="workspace.navigate('team')">前往队伍</button>
          </p>

          <div v-else class="flow-grid" :class="`tab-${modalTab}`">
            <div v-if="modalTab === 'prep'" class="flow-col af-library">
              <template v-if="workspace">
                <header class="af-head">
                  <i><ArcadeIcon name="book" /></i><h3>招式库</h3>
                  <b>{{ librarySkills.length }}</b>
                  <FlowPopover class="af-circle af-right" label="新建招式">
                    <template #trigger><ArcadeIcon name="plus" /></template>
                    <template #default="{ close }">
                      <button type="button" @click="close(); openCustomForm()">新建招式</button>
                    </template>
                  </FlowPopover>
                </header>
                <div class="af-search">
                  <input v-model="libraryQuery" type="search" placeholder="搜索招式名或备注" aria-label="搜索招式名或备注" />
                  <FlowPopover label="筛选招式库" class="af-pill" :class="{ 'af-hot': filtered }">
                    <template #trigger><ArcadeIcon name="gear" :size="15" />筛选</template>
                    <template #default="{ close }">
                      <div class="af-filters">
                        <strong>伤害大类</strong>
                        <button type="button" :aria-pressed="libraryKindDirect" @click="libraryKindDirect = !libraryKindDirect">直伤类</button>
                        <button type="button" :aria-pressed="libraryKindAnomaly" @click="libraryKindAnomaly = !libraryKindAnomaly">异常类</button>
                        <strong>招式来源</strong>
                        <button type="button" :aria-pressed="librarySourcePreset" @click="librarySourcePreset = !librarySourcePreset">预设</button>
                        <button type="button" :aria-pressed="librarySourceCustom" @click="librarySourceCustom = !librarySourceCustom">自建</button>
                        <strong>招式分类</strong>
                        <button v-for="item in LIBRARY_SKILL_CATEGORY_FILTERS" :key="item.id" type="button"
                          :aria-pressed="librarySkillCategory === item.id" @click="librarySkillCategory = item.id">{{ item.label }}</button>
                        <footer><button type="button" @click="resetFilters">重置</button>
                          <button type="button" @click="close">完成</button></footer>
                      </div>
                    </template>
                  </FlowPopover>
                </div>
              </template>
              <div v-else class="col-head col-head--library">
                <div class="col-title-row">
                  <h3>招式库</h3>
                  <input v-model="libraryQuery" class="search-input search-input--inline" placeholder="搜索招式名 / 备注" />
                </div>
                <div class="filter-row">
                  <div class="chip-group" role="group" aria-label="伤害大类">
                    <button
                      type="button"
                      class="chip"
                      :class="{ active: libraryKindDirect }"
                      @click="libraryKindDirect = !libraryKindDirect"
                    >
                      直伤类
                    </button>
                    <button
                      type="button"
                      class="chip"
                      :class="{ active: libraryKindAnomaly }"
                      @click="libraryKindAnomaly = !libraryKindAnomaly"
                    >
                      异常类
                    </button>
                  </div>
                  <div class="chip-group" role="group" aria-label="招式来源">
                    <button
                      type="button"
                      class="chip"
                      :class="{ active: librarySourceCustom }"
                      @click="librarySourceCustom = !librarySourceCustom"
                    >
                      自建
                    </button>
                    <button
                      type="button"
                      class="chip"
                      :class="{ active: librarySourcePreset }"
                      @click="librarySourcePreset = !librarySourcePreset"
                    >
                      预设
                    </button>
                  </div>
                  <div class="chip-group create-actions" role="group" aria-label="新建">
                    <button type="button" class="mini-btn" @click="openCustomForm()">
                      新建招式
                    </button>
                    <button
                      type="button"
                      class="mini-btn"
                      :disabled="!unpreparedFilteredCount"
                      :title="`将筛选结果全部加入准备（${unpreparedFilteredCount}）`"
                      @click="addFilteredToPrepared"
                    >
                      全部加入 ({{ unpreparedFilteredCount }})
                    </button>
                  </div>
                </div>
              </div>
              <p v-if="!workspace && libraryWriteHint" class="warn-hint library-write-hint" role="alert">
                {{ libraryWriteHint }}
              </p>
              <ul ref="libraryList" class="sf-list">
                <li class="list-section-row">
                  <span class="list-section-label-inline">招式 <b v-if="workspace">{{ librarySkills.length }}</b></span>
                  <div v-if="!workspace" class="chip-group" role="group" aria-label="招式分类">
                    <button
                      v-for="item in LIBRARY_SKILL_CATEGORY_FILTERS"
                      :key="item.id"
                      type="button"
                      class="chip"
                      :class="{ active: librarySkillCategory === item.id }"
                      @click="librarySkillCategory = item.id"
                    >
                      {{ item.label }}
                    </button>
                  </div>
                </li>
                <SkillFlowCard
                  v-for="skill in librarySkills"
                  :key="skill.id"
                  :name="skill.name"
                  :type-icon="flowTypeIcon(skill)"
                  :arcade="workspace ? 'library' : undefined"
                  :context="[skill.source === 'custom' ? '自建' : '', preparedBySkillId.has(skill.id) ? '已准备' : ''].filter(Boolean).join(' · ')"
                  @open-detail="openLibraryDetail(skill.id)"
                  :note="displaySkillNote(skill)"
                  :pop-mult="skillMultText(skill, libraryPreview(skill))"
                  :pop-mult-label="skillMultLabel(libraryPreview(skill))"
                  :pop-mult-source="skillMultSourceText(skill, libraryPreview(skill))"
                  :warn="previewHint(skill)"
                  :dtype="damageTypeLabel(skill.damageType)"
                  :dtype-kind="dtypeKind(skill.damageType)"
                  :stypes="skillStypeLabels(skill)"
                >
                  <template #actions>
                    <button
                      v-if="!workspace"
                      type="button"
                      class="mini-btn"
                      @click.stop="openLibraryDetail(skill.id)"
                    >
                      详情
                    </button>
                    <button
                      type="button"
                      class="mini-btn add-prepared-btn"
                      :disabled="preparedBySkillId.has(skill.id)"
                      @click.stop="addPrepared(skill)"
                    >
                      {{ preparedBySkillId.has(skill.id) ? '已准备' : '加入' }}
                    </button>
                    <button
                      v-if="skill.source === 'custom'"
                      type="button"
                      class="mini-btn danger"
                      @click.stop="deleteCustomSkill(skill)"
                    >
                      删除
                    </button>
                  </template>
                </SkillFlowCard>
                <li v-if="!librarySkills.length" class="list-empty">
                  {{ libraryEmptyText }}
                </li>
              </ul>
              <footer v-if="workspace" class="af-foot">
                <span>仅补齐未准备的招式</span>
                <button type="button" :disabled="!unpreparedFilteredCount" @click="addFilteredToPrepared">
                  <ArcadeIcon name="plus" :size="14" />全部加入 {{ unpreparedFilteredCount }}
                </button>
              </footer>
            </div>

            <div class="flow-col af-prepared">
              <template v-if="workspace">
                <header class="af-head">
                  <i><ArcadeIcon name="list" /></i><h3>准备招式</h3><b>{{ currentSlot.prepared.length }}</b>
                  <InfoTip label="准备招式说明" :items="['同一方案下，该角色的所有流程共用准备列表。', preparedColHint, '点击名称可编辑显示名，点左侧符号可固定关联高亮。']" />
                  <button type="button" class="af-pill af-right" :disabled="flowSwitching" @click="modalTab = modalTab === 'prep' ? 'flow' : 'prep'">
                    <ArcadeIcon v-if="modalTab === 'flow'" name="book" :size="15" />{{ modalTab === 'prep' ? '返回编排' : '招式库' }}
                  </button>
                </header>
                <div class="af-labels"><span>所有流程共用</span><span>引用次数</span></div>
              </template>
              <div v-else class="col-head col-head--prepared">
                <p v-if="preparationNotice && modalTab === 'prep'" class="empty-hint" role="status">{{ preparationNotice }}</p>
                <div class="col-title-row">
                  <h3 class="flow-col-title">
                    准备招式
                    <InfoTip label="准备招式说明" :text="'同一方案下，该角色的所有流程共用准备列表。' + preparedColHint" />
                  </h3>
                  <div class="col-title-actions">
                    <label v-if="modalTab === 'prep'" class="drag-toggle">
                      <input v-model="prepDragEnabled" type="checkbox" />
                      拖动排序
                    </label>
                    <button
                      v-if="modalTab === 'prep'"
                      type="button"
                      class="mini-btn danger"
                      :disabled="!currentSlot.prepared.length"
                      @click="clearPrepared"
                    >
                      清空全部
                    </button>
                  </div>
                </div>
              </div>
              <ul
                ref="prepListEl"
                class="sf-list"
                :class="{ 'sf-list--flow': modalTab === 'prep' && prepDragEnabled && !workspace }"
                @dragover="onPrepSortDragOver"
                @drop="onPrepSortDrop"
              >
                <template v-for="({prepared, skill, hint}, preparedIndex) in preparedCards" :key="prepared.id">
                  <li
                    v-if="(workspace || modalTab === 'prep') && prepDragEnabled"
                    class="sf-insert-slot"
                    :class="{ 'is-active': prepInsertIndex === preparedIndex }"
                    aria-hidden="true"
                  />
                  <SkillFlowCard
                    v-if="skill"
                    v-bind="flowCardBindings(prepared.skillId)"
                    :name="preparedDisplayName(prepared)"
                    :type-icon="flowTypeIcon(skill)"
                    :preserve-name="!!prepared.alias || skill?.source === 'custom'"
                    :arcade="workspace ? 'prepared' : undefined"
                    :reference-count="references.get(prepared.skillId)"
                    @open-detail="openPreparedDetail(prepared.id)"
                    @position="choosePosition(prepared.id, preparedDisplayName(prepared), 'prep')"
                    :note="displaySkillNote(skill)"
                    :pop-mult="skillMultText(skill, previewResults?.results[prepared.id])"
                    :pop-mult-label="skillMultLabel(previewResults?.results[prepared.id])"
                    :pop-mult-source="skillMultSourceText(skill, previewResults?.results[prepared.id])"
                    :warn="hint"
                    :dtype="damageTypeLabel(skill.damageType)"
                    :dtype-kind="dtypeKind(skill.damageType)"
                    :stypes="skillStypeLabels(skill)"
                    :skip="Boolean(hint)"
                    :skip-reason="hint"
                    :damage="
                      hint
                        ? ''
                        : formatDamage(previewResults?.map[prepared.id])
                    "
                    :row-draggable="(workspace || modalTab === 'prep') && prepDragEnabled"
                    :dragging="prepDraggingId === prepared.id"
                    @dragstart="onPrepDragStart(prepared.id, $event)"
                    @dragend="onPrepDragEnd"
                  >
                    <template #actions>
                      <button
                        v-if="!workspace"
                        type="button"
                        class="mini-btn"
                        draggable="false"
                        @click="openPreparedDetail(prepared.id)"
                      >
                        详情
                      </button>
                      <button
                        v-if="modalTab === 'prep'"
                        type="button"
                        class="mini-btn danger"
                        draggable="false"
                        :aria-label="workspace ? '移除 ' + preparedDisplayName(prepared) : undefined"
                        @click="removePrepared(prepared.id)"
                      >
                        <template v-if="workspace">×<span>移除</span></template>
                        <template v-else>移除</template>
                      </button>
                      <button
                        v-else
                        type="button"
                        class="mini-btn"
                        :aria-label="workspace ? '加入流程 ' + preparedDisplayName(prepared) : undefined"
                        @click="addToFlow(prepared)"
                      >
                        <template v-if="workspace"><ArcadeIcon name="plus" :size="14" /><span>{{ references.has(prepared.skillId) ? '再加' : '加入' }}</span></template>
                        <template v-else>{{ references.has(prepared.skillId) ? '再加一条' : '加入流程' }}</template>
                      </button>
                    </template>
                  </SkillFlowCard>
                  <SkillFlowCard
                    v-else
                    :name="preparedDisplayName(prepared)"
                    :arcade="workspace ? 'prepared' : undefined"
                    :can-open="false"
                    @position="choosePosition(prepared.id, preparedDisplayName(prepared), 'prep')"
                    skip
                    :skip-reason="unavailablePreparationReason(prepared)"
                    :row-draggable="(workspace || modalTab === 'prep') && prepDragEnabled"
                    :dragging="prepDraggingId === prepared.id"
                    @dragstart="onPrepDragStart(prepared.id, $event)"
                    @dragend="onPrepDragEnd"
                  >
                    <template #actions>
                      <button
                        type="button"
                        class="mini-btn danger"
                        draggable="false"
                        :aria-label="workspace ? '移除 ' + preparedDisplayName(prepared) : undefined"
                        @click="removePrepared(prepared.id)"
                      >
                        <template v-if="workspace">×<span>移除</span></template>
                        <template v-else>移除</template>
                      </button>
                    </template>
                  </SkillFlowCard>
                </template>
                <li
                  v-if="(workspace || modalTab === 'prep') && prepDragEnabled && currentSlot.prepared.length"
                  class="sf-insert-slot"
                  :class="{ 'is-active': prepInsertIndex === currentSlot.prepared.length }"
                  aria-hidden="true"
                />
                <li v-if="!currentSlot.prepared.length" class="list-empty">
                  {{
                    modalTab === 'prep'
                      ? '从招式库加入常用招式，或在流程页直接插入预设招式组。'
                      : '可从准备阶段加入常用招式，也可直接插入预设招式组。'
                  }}
                </li>
              </ul>
              <footer v-if="workspace" class="af-foot">
                <label><input v-model="prepDragEnabled" type="checkbox" />拖动排序</label>
                <button type="button" :disabled="!currentSlot.prepared.length" @click="clearPrepared">清空全部</button>
              </footer>
            </div>

            <div v-if="modalTab === 'flow'" class="flow-col af-sequence"
              :style="workspace ? { '--af-target': flowRows } : undefined">
              <div class="flow-sequence-header">
                <header v-if="workspace" class="af-head">
                  <i><ArcadeIcon name="flow" /></i><h3>流程编排</h3><b>{{ currentSlot.flow.length }}</b>
                  <InfoTip label="流程编排说明" :items="[
                    flowDensityHint,
                    '点击名称查看详情或设置事件元素。拖动序号排序，点击序号指定位置。',
                    '空白行加在末尾，可独立拖动，点击留白写备注。空白行不占招式编号。',
                    '列表设置中可切换行伤害。单次指执行一次招式，按次数显示本行合计。',
                    '增益按钮会定位到流程增益表的对应行。'
                  ]" />
                  <span class="af-agent" v-if="currentAgent">
                    <CalculatorAvatar :name="currentAgent.name" :avatar-image="currentAgent.avatar_image" />
                    <strong>{{ currentAgent.name }}</strong>
                  </span>
                  <FlowPopover label="列表显示与排序" class="af-circle">
                    <template #trigger><ArcadeIcon name="gear" /></template>
                    <template #default>
                      <label><input v-model="flowNameTooltipEnabled" type="checkbox" />名称提示</label>
                      <label><input v-model="flowAssociationEnabled" type="checkbox" />关联高亮</label>
                      <label><input v-model="flowDragEnabled" type="checkbox" />拖动排序</label>
                      <button type="button" class="af-damage-mode" @click="cycleDamageMode"
                        title="点击切换　不显示 → 单次伤害 → 按次数">
                        行伤害 <span aria-live="polite">{{ flowDamageLabels[damageMode] }}</span>
                        <ArcadeIcon name="swap" :size="15" />
                      </button>
                    </template>
                  </FlowPopover>
                  <button type="button" class="af-add-blank af-pill" aria-label="加入空白行" title="加入空白行，可拖动和填写备注"
                    :disabled="!flowEditable || flowSwitching" @click="addBlank(); scrollToAppend('flow')">
                    <ArcadeIcon name="plus" :size="14" /><span>空白行</span>
                  </button>
                  <div class="af-labels">
                    <span class="af-damage-label" :aria-hidden="damageMode === 'hidden'">{{ rowDamageLabel }}</span>
                    <span>次数</span><span>状态</span><span>增益</span>
                  </div>
                </header>
              <div v-else class="col-head">
                <div class="col-title-row col-title-row--flow">
                  <h3 class="flow-col-title">
                    流程编排
                    <InfoTip label="流程编排说明" text="可改次数、失衡和事件元素。开启拖动排序后，可按住流程行调整顺序。" />
                  </h3>
                  <button type="button" class="chip chip--control" @click="flowBuffTableOpen = true">
                    流程增益表
                  </button>
                  <div class="col-title-actions col-title-actions--flow">
                    <label class="drag-toggle">
                      <input v-model="flowNameTooltipEnabled" type="checkbox" />
                      名称提示
                    </label>
                    <label class="drag-toggle">
                      <input v-model="flowAssociationEnabled" type="checkbox" />
                      关联高亮
                    </label>
                    <label class="drag-toggle">
                      <input v-model="flowDragEnabled" type="checkbox" />
                      拖动排序
                    </label>
                  </div>
                </div>
              </div>
              <div class="flow-presets">
                <span v-if="buffStore.presetSkillGroupsError" role="alert">预设读取失败，{{ buffStore.presetSkillGroupsError }}</span>
                <span v-else-if="!agentPresets.length">当前角色暂无预设招式组</span>
                <template v-else>
                  <input v-model="presetQuery" type="search" aria-label="筛选预设招式组" placeholder="筛选预设招式组" :disabled="presetBusy" />
                  <select v-if="selectedPreset" aria-label="预设招式组" :value="selectedPreset.id" :disabled="presetBusy"
                    @change="selectedPresetId = ($event.target as HTMLSelectElement).value; presetNotice = ''">
                    <option v-for="group in matchingPresets" :key="group.id" :value="group.id">{{ group.name }}</option>
                  </select>
                  <span v-else>无匹配预设</span>
                  <button type="button" class="mini-btn flow-preset-preview-btn"
                    :disabled="!selectedPreset || presetBusy || flowSwitching"
                    title="查看插入后的流程展示（仅展示，不参与计算）"
                    @click="presetPreviewOpen = true">预览</button>
                  <button type="button" class="mini-btn flow-preset-insert"
                    :disabled="!selectedPreset || !!presetIssue || presetBusy || flowSwitching"
                    @click="insertPreset">{{ presetBusy ? '正在核对…' : '插入预设' }}</button>
                  <span v-if="presetIssue" role="alert">{{ presetIssue }}</span>
                </template>
                <span v-if="presetNotice" role="alert">{{ presetNotice }}</span>
              </div>
              <div v-if="currentSlot.flow.length || groupNotice" class="flow-group-toolbar">
                <button type="button" class="flow-group-create" :disabled="!picked.size"
                  @click="groupSelection()">勾选成组{{ picked.size ? ' (' + picked.size + ')' : '' }}</button>
                <button v-if="picked.size" type="button" @click="clearSelection">取消勾选</button>
                <span v-if="groupNotice" role="alert">{{ groupNotice }}</span>
                <span v-else>勾选出招新建或加入已有组，各行次数与设置保留。拖动组号移动整组。</span>
              </div>
              </div>
              <ul
                ref="flowListEl"
                class="sf-list sf-list--flow"
                @dragover="onFlowSortDragOver"
                @drop="onFlowSortDrop"
              >
                <template v-for="({ id, entry, blank, ordinal }, index) in sequence" :key="id">
                  <li
                    v-if="!seamHidden(index)"
                    class="sf-insert-slot"
                    :class="{ 'is-active': flowInsertIndex === index }"
                    :data-seam="index"
                    aria-hidden="true"
                  />
                  <FlowEditorGroupBar
                    v-if="entry?.editorGroupId && groups.get(entry.editorGroupId)?.members[0]?.id === id"
                    :group="groups.get(entry.editorGroupId)!" :data-before="visibleBefore(index)" :agents="teamAgentOptions" :needs-agents="needsAgents"
                    :has-selection="!!picked.size" :collapsed="isCollapsed(entry.editorGroupId)"
                    @edit="editMembers" @append="groupSelection(entry.editorGroupId)" @toggle="toggleCollapsed(entry.editorGroupId)"
                    @dissolve="dissolveGroup(entry.editorGroupId)" @remove="removeGroup(entry.editorGroupId)" @position="chooseGroupPosition(entry.editorGroupId)"
                    @drag="onFlowDragStart(entry.editorGroupId, $event, 'group')" @end="onFlowDragEnd"
                  />
                  <FlowBlankLine v-if="blank" :model-value="blank.note" :draggable="flowDragEnabled"
                    :dragging="flowDrag?.kind === 'row' && flowDrag.id === id" @update:model-value="editBlank(id, $event)"
                    @position="choosePosition(id, blank.note || '空白行', 'flow')" @remove="removeBlank(id)"
                    @dragstart="onFlowDragStart(id, $event)" @dragend="onFlowDragEnd" />
                  <SkillFlowCard v-else-if="entry"
                    v-show="!isEntryHidden(entry)"
                    :data-seq="index"
                    v-bind="{ ...flowCardBindings(flowSkill(entry)?.id ?? '', id), ...flowDamageDisplay(entry) }"
                    :index="ordinal"
                    :name="flowSkillName(entry)"
                    :preserve-name="!!preparedBySkillId.get(entry.skillId)?.alias || flowSkill(entry)?.source === 'custom'"
                    :type-icon="flowTypeIcon(flowSkill(entry))"
                    :arcade="workspace ? 'flow' : undefined"
                    @open-detail="openFlowDetail(id)"
                    @position="choosePosition(id, flowSkillName(entry), 'flow')"
                    compact
                    :note="flowSkill(entry) ? displaySkillNote(flowSkill(entry)!) : ''"
                    :pop-mult="flowSkill(entry) ? skillMultText(flowSkill(entry)!, hitCalcResults?.[id]) : ''"
                    :pop-mult-label="skillMultLabel(hitCalcResults?.[id])"
                    :pop-mult-source="flowSkill(entry) ? skillMultSourceText(flowSkill(entry)!, hitCalcResults?.[id]) : undefined"
                    :warn="flowSkill(entry) ? anomalyTriggerMultHint(flowSkill(entry)!, eventParticipants(entry, currentAgentId).triggerAgentId) : null"
                    :count="entry.count"
                    :stagger="resolveFlowStaggerPhase(entry) === 'stagger'"
                    :dtype="flowSkill(entry) ? damageTypeLabel(flowSkill(entry)!.damageType) : ''"
                    :dtype-kind="flowSkill(entry) ? dtypeKind(flowSkill(entry)!.damageType) : 'direct'"
                    :agent-pair="flowSkill(entry) ? agentPairText(entry, flowSkill(entry)!) : ''"
                    :agent-title="flowSkill(entry) ? agentPairTitle(entry, flowSkill(entry)!) : ''"
                    :agents-clickable="false"
                    :row-draggable="flowDragEnabled"
                    :dragging="flowDrag?.kind === 'group' ? flowDrag.id === entry.editorGroupId : flowDrag?.id === id"
                    :skip="Boolean(flowSkipReason(entry))"
                    :skip-reason="flowSkipReason(entry)"
                    @update:count="updateFlow(id, { count: $event })"
                    @update:stagger="
                      editFlowField(entry!, 'staggerPhase', $event ? 'stagger' : 'normal')
                    "
                    @dragstart="onFlowDragStart(id, $event)"
                    @dragend="onFlowDragEnd"
                  >
                    <template v-if="!entry.editorGroupId" #selection>
                      <input class="flow-pick" type="checkbox" :checked="picked.has(id)"
                        :aria-label="'勾选第 ' + ordinal + ' 招 ' + flowSkillName(entry)" title="勾选出招成组"
                        @change="pick(id, ($event.target as HTMLInputElement).checked)" />
                    </template>
                    <template v-else #group>
                      <button type="button" class="flow-group-leave" title="点击撤出组并保留出招"
                        :aria-label="'第 ' + ordinal + ' 招撤出组 ' + groups.get(entry.editorGroupId)?.number"
                        @click="leaveGroup(id)">组{{ groups.get(entry.editorGroupId)?.number }} · 撤出</button>
                    </template>
                    <template #actions>
                      <!-- 顺序统一（用户 2026-10-22）：详情一律最左，其次增益，危险操作最右 -->
                      <button
                        v-if="!workspace"
                        type="button"
                        class="mini-btn"
                        draggable="false"
                        @click="openFlowDetail(id)"
                      >
                        详情
                      </button>
                      <button
                        type="button"
                        class="mini-btn"
                        draggable="false"
                        :title="
                          buffExceptionCount(entry)
                            ? `本行增益例外 ${buffExceptionCount(entry)} 条`
                            : '本行增益例外（缺省继承全局）'
                        "
                        @click="openBuffOverride(id)"
                      >
                        <ArcadeIcon v-if="workspace && !buffExceptionCount(entry)" name="buff" :size="14" />
                        增益<span
                          v-if="buffExceptionCount(entry)"
                          style="margin-left: 0.25rem; color: #ffd479"
                          >{{ buffExceptionCount(entry) }}</span
                        >
                      </button>
                      <button
                        type="button"
                        class="mini-btn danger"
                        draggable="false"
                        :aria-label="workspace ? '移除 ' + flowSkillName(entry) : undefined"
                        @click="removeFlow(id)"
                      >
                        {{ workspace ? '×' : '移除' }}
                      </button>
                    </template>
                  </SkillFlowCard>
                </template>
                <li
                  v-if="sequence.length"
                  class="sf-insert-slot"
                  :class="{ 'is-active': flowInsertIndex === sequence.length }"
                  :data-seam="sequence.length"
                  aria-hidden="true"
                />
                <li v-if="!sequence.length" class="list-empty">
                  从准备招式加入第一条，或直接插入预设招式组。
                </li>
              </ul>
              <footer v-if="workspace" class="af-foot">
                <FlowListRange :key="sequence[0]?.id" :list="flowListEl" :ordinals="ordinals" :groups="groups" :total="currentSlot.flow.length" />
                <b>失衡 {{ staggered }} 项</b>
                <span class="af-team-total">全队总伤 <strong>{{ teamDamageText }}</strong></span>
                <button type="button" aria-label="查看伤害统计" @click="workspace.navigate('stat')">
                  <span>查看伤害统计</span><ArcadeIcon name="go" :size="14" />
                </button>
              </footer>
            </div>

            <SkillBuffOverrideModal
              v-model:open="buffOverrideOpen"
              v-model:override="buffOverrideModel"
              :effects="buffOverrideEffects"
              :row-label="buffOverrideRowLabel"
              @toggle-effect="buffOverrideEntryId != null && toggleFlowBuffCell(buffOverrideEntryId, $event)"
              @change-stacks="(id, value) => buffOverrideEntryId != null && flowBoard.apply([buffOverrideEntryId], id,
                value == null ? 'inheritStacks' : { key: 'stacksByEffectId', value })"
              :row-key="buffOverrideEntryId"
              :slot-index="activeSlotIndex"
              :convert-resolve-inputs="convertResolveInputs"
              :skill-talent-levels-by-agent="skillTalentLevelsByAgent"
              :team-slots="teamSlots"
            />

            <FlowBuffTableModal
              v-model:open="flowBuffTableOpen"
              :rows="flowBuffTableRows"
              :columns="flowBuffTableColumns"
              :states="flowBuffTableStates"
              :subtitle="flowBuffTableSubtitle"
              :cell-text="flowBuffCellText"
              :cell-note="flowBuffCellNote"
              @toggle="toggleFlowBuffCell"
              @set-column="setFlowBuffColumn"
            />
          </div>
          <section v-if="flowProblem" class="flow-type-error" role="alert">
            <strong>当前流程的总伤、记录、对比和词条分析不可用</strong>
            <p>{{ flowProblem }}</p>
          </section>
          <SkillFlowStatsPanel
            v-else
            v-show="!workspace || workspace.section === 'stat'"
            :workspace="workspace"
            :inert="flowSwitching || undefined"
            :team-slots="teamSlots"
            :agents="agents"
            :slots="slots"
            :hits="hits"
            :hit-damages="hitDamages"
            :live-analysis="workspace ? flowAnalysis : undefined"
            :active-slot-index="activeSlotIndex"
            :resolve-calculation-detail="resolveCalculationDetail"
            :buff-analysis-runtime="buffAnalysisRuntime"
            :resolve-flow-problem="resolveFlowProblem"
            :buff-effects="buffEffects"
            :flow-generation="flowGeneration"
            :scheme-name="schemeName"
            :slot-meta="slotMeta"
          >
            <template v-if="$slots['damage-comparison']" #damage-comparison="comparison">
              <slot name="damage-comparison" v-bind="comparison" />
            </template>
          </SkillFlowStatsPanel>
        </div>
    </div>

    <div v-if="workspace?.section === 'flow' && notice" class="af-notice" role="status">
      {{ notice }}
      <button v-if="preparationNotice || libraryWriteHint" type="button" aria-label="关闭提示" @click="clearNotices">×</button>
    </div>
    <ArcadeLayer v-if="sortTarget" :open="true" kind="confirm" icon="swap" title="调整位置" @close="sortTarget = null">
      <form class="af-position" @submit.prevent="applyPosition">
        <strong>{{ sortTarget.name }}</strong>
        <label>移到第 <input v-model.number="sortPosition" type="number" min="1" :max="sortTarget.size" required />
          {{ sortTarget.list !== 'prep' && sequence.length !== currentSlot.flow.length ? '行（含空白行）' : '项' }}
        </label>
        <button type="submit" class="arc-btn arc-primary">移动</button>
      </form>
    </ArcadeLayer>
    <SkillFlowDialog v-if="detail" :arcade="!!workspace" :label="detailTitle" @close="closeDetail">
          <div class="skill-detail-panel" :role="workspace ? undefined : 'dialog'" :aria-modal="workspace ? undefined : true" :aria-label="detailTitle">
            <header class="skill-detail-head">
              <i v-if="workspace"><ArcadeIcon name="book" /></i>
              <h3>招式详情 · {{ detailTitle }}</h3>
              <button type="button" class="close-btn" aria-label="关闭详情" @click="closeDetail">×</button>
            </header>
            <div v-if="detailSkill" class="skill-detail-body">
              <!-- 事件元素：用户 2026-10-26 移到详情里选，流程行上不再占位 -->
              <div v-if="detailFlowRow" class="detail-element-row">
                <span class="detail-element-label">事件元素</span>
                <select
                  class="detail-element-select"
                  :value="detailFlowRow.elementOverride ?? ''"
                  @change="
                    editFlowField(detailFlowRow!, 'elementOverride', ($event.target as HTMLSelectElement).value)
                  "
                >
                  <option value="">自动</option>
                  <option v-for="element in AGENT_ELEMENTS" :key="element" :value="element">
                    {{ element }}
                  </option>
                </select>
                <span class="detail-element-hint">{{ eventElementLabel(detailFlowRow) }}</span>
              </div>
              <p v-if="detailSkipReason" class="warn-hint">{{ detailSkipReason }}</p>
              <template v-if="detailFlowRow && skillNeedsDualAgents(detailSkill.damageType)">
                <p class="detail-section-title">双代理人</p>
                <div class="agent-row">
                  <label>
                    <span>异常强度提供者</span>
                    <select
                      :value="detailFlowRow.anomalyPowerAgentId || ''"
                      @change="
                        setDetailAgent(
                          'anomalyPowerAgentId',
                          ($event.target as HTMLSelectElement).value,
                        )
                      "
                    >
                      <option value="">默认（{{ agentFullName(currentAgentId) || currentAgentId }}）</option>
                      <option v-if="detailFlowRow.anomalyPowerAgentId && !teamAgentOptions.some(agent => agent.id === detailFlowRow?.anomalyPowerAgentId)"
                        :value="detailFlowRow.anomalyPowerAgentId" disabled>已离队（{{ detailFlowRow.anomalyPowerAgentId }}）</option>
                      <option v-for="agent in teamAgentOptions" :key="agent.id" :value="agent.id">
                        {{ agent.name }}
                      </option>
                    </select>
                  </label>
                  <label>
                    <span>异常类触发者</span>
                    <select
                      :value="detailFlowRow.triggerAgentId || ''"
                      @change="
                        setDetailAgent(
                          'triggerAgentId',
                          ($event.target as HTMLSelectElement).value,
                        )
                      "
                    >
                      <option value="">默认（{{ agentFullName(currentAgentId) || currentAgentId }}）</option>
                      <option v-if="detailFlowRow.triggerAgentId && !teamAgentOptions.some(agent => agent.id === detailFlowRow?.triggerAgentId)"
                        :value="detailFlowRow.triggerAgentId" disabled>已离队（{{ detailFlowRow.triggerAgentId }}）</option>
                      <option v-for="agent in teamAgentOptions" :key="agent.id" :value="agent.id">
                        {{ agent.name }}
                      </option>
                    </select>
                  </label>
                </div>
              </template>
              <p v-if="detail.kind !== 'flow'" class="empty-hint">
                单次预览按当前角色、非失衡计算，不含行级设置，不计入总伤。异常强度提供者和触发者可在流程详情分别设置。
              </p>
              <p v-else class="empty-hint">
                次数和失衡在流程行改。招式定义请回招式库。备注可在此本机修改。
              </p>

              <label v-if="detailPrepared" class="detail-alias">
                <span>显示名称（仅本方案）</span>
                <input
                  v-model="detailDraft.alias"
                  type="text"
                  maxlength="40"
                  placeholder="留空则用招式原名"
                />
              </label>

              <p class="detail-section-title">招式设置</p>
              <p v-if="detailSkill.source === 'preset'" class="empty-hint">
                预设招式定义只读。备注可本机修改，未改时用管理端备注。
              </p>
              <p v-else-if="!detailCanEditDefinition" class="empty-hint">
                自定义招式的定义只在招式库可改。备注可在此本机修改。
              </p>
              <SkillDefinitionForm
                :model-value="detailDraft"
                :readonly="!detailCanEditDefinition"
                note-editable
                :resolved-mult-display="detailResolvedMultDisplay"
              />

              <div class="detail-section-head">
                <p class="detail-section-title">计算过程</p>
                <label
                  class="detail-unit-toggle"
                  title="勾选后把数值等于 1 的乘区格藏起来；只影响显示，结算与合计不变"
                >
                  <input v-model="hideUnitZones" type="checkbox" />
                  <span>隐藏乘区为 1</span>
                </label>
              </div>
              <p v-if="detailMultiplier" class="detail-note">
                {{ detailMultiplier.source }} · 招式倍率修正 {{ detailMultiplier.correctionPercent }}
              </p>
              <template v-if="detailActorSections.length">
                <section
                  v-for="section in detailActorSections"
                  :key="section.key"
                  class="zone-box"
                  :class="section.className"
                >
                  <header class="zone-box-head">
                    <strong class="zone-box-name">{{ section.label }}</strong>
                  </header>
                  <div class="zone-display-grid">
                    <div
                      v-for="row in section.rows"
                      :key="`${section.key}-${row.zoneKey ?? row.label}`"
                      class="zone-display-item zone-display-item--clickable"
                      role="button"
                      tabindex="0"
                      @pointerenter="showZoneTip(row, $event)"
                      @pointerleave="scheduleZoneTipHide"
                      @focus="showZoneTip(row, $event)"
                      @blur="scheduleZoneTipHide"
                    >
                      <span class="zone-display-label">{{ row.label }}</span>
                      <span class="zone-display-val">{{ row.value }}</span>
                    </div>
                  </div>
                </section>

                <div
                  v-if="detailGroupedResultRows.length"
                  class="zone-display-grid zone-result-grid"
                >
                  <div
                    v-for="row in detailGroupedResultRows"
                    :key="`grouped-result-${row.zoneKey ?? row.label}`"
                    class="zone-display-item zone-display-item--clickable zone-display-item--result"
                    role="button"
                    tabindex="0"
                    @pointerenter="showZoneTip(row, $event)"
                    @pointerleave="scheduleZoneTipHide"
                    @focus="showZoneTip(row, $event)"
                    @blur="scheduleZoneTipHide"
                  >
                    <span class="zone-display-label">{{ row.label }}</span>
                    <span class="zone-display-val">{{ row.value }}</span>
                  </div>
                </div>
              </template>
              <template v-else-if="detailZoneSplit">
                <div class="zone-split">
                  <section class="zone-box zone-box--producer">
                    <header class="zone-box-head">
                      <span>采用面板</span>
                      <strong class="zone-box-name">{{ detailZoneSplit.producerName }}</strong>
                    </header>
                    <div class="zone-display-grid">
                      <div
                        v-for="row in detailZoneSplit.producerRows"
                        :key="`producer-${row.zoneKey ?? row.label}`"
                        class="zone-display-item zone-display-item--clickable"
                        role="button"
                        tabindex="0"
                        @pointerenter="showZoneTip(row, $event)"
                        @pointerleave="scheduleZoneTipHide"
                        @focus="showZoneTip(row, $event)"
                        @blur="scheduleZoneTipHide"
                      >
                        <span class="zone-display-label">{{ row.label }}</span>
                        <span class="zone-display-val">{{ row.value }}</span>
                      </div>
                    </div>
                  </section>

                  <section class="zone-box zone-box--trigger">
                    <header class="zone-box-head">
                      <span>采用面板</span>
                      <strong class="zone-box-name">{{ detailZoneSplit.triggerName }}</strong>
                    </header>
                    <div class="zone-display-grid">
                      <div
                        v-for="row in detailZoneSplit.triggerRows"
                        :key="`trigger-${row.zoneKey ?? row.label}`"
                        class="zone-display-item zone-display-item--clickable"
                        role="button"
                        tabindex="0"
                        @pointerenter="showZoneTip(row, $event)"
                        @pointerleave="scheduleZoneTipHide"
                        @focus="showZoneTip(row, $event)"
                        @blur="scheduleZoneTipHide"
                      >
                        <span class="zone-display-label">{{ row.label }}</span>
                        <span class="zone-display-val">{{ row.value }}</span>
                      </div>
                    </div>
                  </section>
                </div>

                <section v-if="detailZoneSplit.mixedRows.length" class="zone-box zone-box--mixed">
                  <header class="zone-box-head">
                    <span>多个面板 / 事件参数</span>
                  </header>
                  <div class="zone-display-grid">
                    <div
                      v-for="row in detailZoneSplit.mixedRows"
                      :key="`mixed-${row.zoneKey ?? row.label}`"
                      class="zone-display-item zone-display-item--clickable"
                      role="button"
                      tabindex="0"
                      @pointerenter="showZoneTip(row, $event)"
                      @pointerleave="scheduleZoneTipHide"
                      @focus="showZoneTip(row, $event)"
                      @blur="scheduleZoneTipHide"
                    >
                      <span class="zone-display-label">{{ row.label }}</span>
                      <span class="zone-display-val">{{ row.value }}</span>
                    </div>
                  </div>
                </section>

                <div v-if="detailZoneSplit.resultRows.length" class="zone-display-grid zone-result-grid">
                  <div
                    v-for="row in detailZoneSplit.resultRows"
                    :key="`result-${row.zoneKey ?? row.label}`"
                    class="zone-display-item zone-display-item--clickable zone-display-item--result"
                    role="button"
                    tabindex="0"
                    @pointerenter="showZoneTip(row, $event)"
                    @pointerleave="scheduleZoneTipHide"
                    @focus="showZoneTip(row, $event)"
                    @blur="scheduleZoneTipHide"
                  >
                    <span class="zone-display-label">{{ row.label }}</span>
                    <span class="zone-display-val">{{ row.value }}</span>
                  </div>
                </div>
              </template>
              <template v-else-if="detailZoneRows.length">
                <div class="zone-display-grid">
                  <div
                    v-for="row in detailZoneTailSplit.main"
                    :key="row.zoneKey ?? row.label"
                    class="zone-display-item zone-display-item--clickable"
                    role="button"
                    tabindex="0"
                    @pointerenter="showZoneTip(row, $event)"
                    @pointerleave="scheduleZoneTipHide"
                    @focus="showZoneTip(row, $event)"
                    @blur="scheduleZoneTipHide"
                  >
                    <span class="zone-display-label">{{ row.label }}</span>
                    <span class="zone-display-val">{{ row.value }}</span>
                  </div>
                </div>
                <!-- 烬痕区起另起一行：末行只放烬痕区与期望伤害（用户口径 2026-12-03） -->
                <div
                  v-if="detailZoneTailSplit.tail.length"
                  class="zone-display-grid zone-result-grid"
                >
                  <div
                    v-for="row in detailZoneTailSplit.tail"
                    :key="`tail-${row.zoneKey ?? row.label}`"
                    class="zone-display-item zone-display-item--clickable"
                    role="button"
                    tabindex="0"
                    @pointerenter="showZoneTip(row, $event)"
                    @pointerleave="scheduleZoneTipHide"
                    @focus="showZoneTip(row, $event)"
                    @blur="scheduleZoneTipHide"
                  >
                    <span class="zone-display-label">{{ row.label }}</span>
                    <span class="zone-display-val">{{ row.value }}</span>
                  </div>
                </div>
              </template>
              <p v-else-if="hideUnitZones && detailZoneDisplay.length" class="empty-hint">
                该段乘区全部等于 1，已按「隐藏乘区为 1」隐去；取消勾选可展开。
              </p>
              <p v-else class="empty-hint">
                {{
                  detail.kind === 'flow'
                    ? '还没有这段的结算结果。确认已加入流程并完成计算。'
                    : '准备列表显示单次预览，实际计算过程请看流程详情。'
                }}
              </p>

              <div v-if="detailDamageSummary" class="zone-summary">
                <span class="zone-summary-label">计算合计</span>
                <span class="zone-summary-formula">
                  期望 {{ formatDamageNumber(detailDamageSummary.perHit) }}
                  <template v-if="detailDamageSummary.count > 1">
                    × {{ detailDamageSummary.count }} 次 = 合计
                    <strong>{{ formatDamageNumber(detailDamageSummary.total) }}</strong>
                  </template>
                  <template v-else>
                    = 合计 <strong>{{ formatDamageNumber(detailDamageSummary.total) }}</strong>
                  </template>
                </span>
              </div>

              <Teleport to="body" :disabled="!!workspace">
                <div
                  v-if="zoneTip"
                  ref="zoneTipEl"
                  class="zone-tip stat-value-tip"
                  @pointerenter="cancelZoneTipHide"
                  @pointerleave="scheduleZoneTipHide"
                >
                  <p class="tip-title">{{ zoneTip.label }}</p>
                  <div class="tip-groups">
                    <div
                      v-for="(group, groupIndex) in zoneTip.groups"
                      :key="groupIndex"
                      class="tip-group"
                      :class="{ 'tip-group--full': group.fullWidth }"
                    >
                      <p class="tip-label">{{ group.label }}</p>
                      <ul class="tip-items">
                        <li v-for="(item, itemIndex) in group.items" :key="itemIndex">
                          {{ item }}
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
              </Teleport>
            </div>
            <div v-if="detailSkill && detailCanEditDefinition" class="skill-detail-foot">
              <button type="button" class="primary-btn save-action" @click="saveDetailSkill">
                保存招式
              </button>
              <button
                v-if="hasSkillNoteOverride(detailSkill.id)"
                type="button"
                class="mini-btn"
                @click="resetDetailNote"
              >
                恢复管理端备注
              </button>
              <p v-if="detailSaveHint" class="empty-hint foot-hint">{{ detailSaveHint }}</p>
            </div>
            <div v-else-if="detailSkill" class="skill-detail-foot">
              <button type="button" class="primary-btn save-action" @click="saveDetailPage">
                保存本页内容
              </button>
              <button
                v-if="hasSkillNoteOverride(detailSkill.id)"
                type="button"
                class="mini-btn"
                @click="resetDetailNote"
              >
                恢复管理端备注
              </button>
              <p v-if="detailSaveHint" class="empty-hint foot-hint">{{ detailSaveHint }}</p>
            </div>
            <p
              v-else-if="!detailSkill"
              class="empty-hint skill-detail-missing"
            >
              {{ detailSkipReason ?? '招式已从库中删除。' }}
            </p>
          </div>
    </SkillFlowDialog>

    <SkillFlowDialog v-if="showCustomForm" :arcade="!!workspace" label="新建招式" @close="closeCustomForm">
          <div class="skill-detail-panel" :role="workspace ? undefined : 'dialog'" :aria-modal="workspace ? undefined : true" aria-label="新建招式">
            <header class="skill-detail-head">
              <i v-if="workspace"><ArcadeIcon name="plus" /></i>
              <h3>新建招式</h3>
              <button type="button" class="close-btn" aria-label="关闭" @click="closeCustomForm">×</button>
            </header>
            <div class="skill-detail-body">
              <SkillDefinitionForm :model-value="customDraft" />
            </div>
            <div class="skill-detail-foot">
              <button type="button" class="primary-btn save-action" @click="saveCustomSkill">
                保存并加入准备
              </button>
              <p v-if="customSaveHint" class="warn-hint foot-hint">{{ customSaveHint }}</p>
            </div>
          </div>
    </SkillFlowDialog>

    <SkillFlowDialog v-if="pendingConfirm" :arcade="!!workspace" :label="pendingConfirm.title" confirm @close="closeConfirm">
            <div class="scheme-confirm" :class="{ danger: pendingConfirm.danger }">
              <div class="scheme-confirm-title">{{ pendingConfirm.title }}</div>
              <p class="scheme-confirm-msg">{{ pendingConfirm.message }}</p>
              <div class="scheme-confirm-btns">
                <button type="button" class="scheme-confirm-cancel" @click="closeConfirm">
                  {{ pendingConfirm.cancelText || '取消' }}
                </button>
                <button
                  type="button"
                  class="scheme-confirm-ok"
                  :class="{ danger: pendingConfirm.danger }"
                  @click="runConfirm"
                >
                  {{ pendingConfirm.confirmText || '确认' }}
                </button>
              </div>
            </div>
    </SkillFlowDialog>
    <SkillFlowDialog v-if="presetPreviewOpen && presetPreview" :arcade="!!workspace" label="预设招式组预览"
      @close="presetPreviewOpen = false">
      <div class="skill-detail-panel flow-preset-preview-panel"
        :role="workspace ? undefined : 'dialog'" :aria-modal="workspace ? undefined : true" aria-label="预设招式组预览">
        <header class="skill-detail-head">
          <i v-if="workspace"><ArcadeIcon name="book" /></i>
          <h3>预设预览 · {{ presetPreview.ownerName }}</h3>
          <button type="button" class="close-btn" aria-label="关闭预设预览" @click="presetPreviewOpen = false">×</button>
        </header>
        <div class="skill-detail-body flow-preset-preview-body">
          <p class="flow-preset-preview-summary">
            共 {{ presetPreview.totalRows }} 行 · 仅展示，不参与计算
            <span v-if="presetPreview.invalidMembers" class="flow-preset-preview-warn"> · {{ presetPreview.invalidMembers }} 个成员不可用</span>
          </p>
          <p v-if="presetIssue" class="flow-preset-preview-warn" role="alert">{{ presetIssue }}</p>
          <ul class="flow-preset-preview-list">
            <SkillFlowCard v-for="(row, index) in presetPreview.rows" :key="row.key"
              :arcade="workspace ? 'flow' : undefined"
              readonly
              compact
              :can-open="false"
              :index="index + 1"
              :name="row.name"
              :type-icon="row.typeIcon"
              :count="1"
              :stagger="false"
              :row-draggable="false"
              :skip="row.invalid"
              :skip-reason="row.invalid ? '招式缺失或不可用于当前角色' : undefined"
              :name-tooltip-enabled="false"
            />
          </ul>
          <p v-if="presetPreview.truncated" class="flow-preset-preview-more">
            其余 {{ presetPreview.totalRows - presetPreview.rows.length }} 行未在预览中显示
          </p>
        </div>
      </div>
    </SkillFlowDialog>
  </section>
</template>

<style scoped>
.flow-type-error {
  padding: 1rem;
  color: var(--color-danger, #d45144);
  border: 1px solid currentColor;
  border-radius: 0.6rem;
  overflow-wrap: anywhere;
}

.flow-editor-toolbar {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: start;
  gap: 0.25rem 0.65rem;
  padding: 0.35rem 0.75rem;
  border-bottom: 1px solid color-mix(in srgb, currentColor 17%, transparent);
}
.flow-col-title {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}

/* 详情里的事件元素：单行紧凑组合（标签 + 下拉 + 解析结果）。
   下拉不依赖 --calc-input-bg —— 该变量只在 .calculator-page.theme-light 下定义，
   弹窗 Teleport 到 body 后取不到，暗夜模式会变成无底色。 */
.detail-element-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
  margin-bottom: 0.5rem;
}
.detail-element-label {
  font-size: 0.7rem;
  color: #9aa3b0;
}
.detail-element-select {
  border: 1px solid #2d323a;
  border-radius: 6px;
  background: #0f1217;
  color: #e8edf5;
  padding: 0.25rem 0.4rem;
  font-size: 0.78rem;
  min-width: 7em;
}
.detail-element-hint {
  font-size: 0.78rem;
  color: inherit;
  opacity: 0.95;
}
:global([data-theme='light']) .detail-element-label {
  color: #667085;
}
:global([data-theme='light']) .detail-element-select {
  border-color: #d5dae3;
  background: #ffffff;
  color: #1c212a;
}

.sf-agent-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}
.sf-agent-tab {
  appearance: none;
  -webkit-appearance: none;
  box-shadow: none;
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #0f1217;
  color: #d5dae4;
  padding: 0.35rem 0.85rem;
  font: inherit;
  font-size: 0.84rem;
  line-height: 1.3;
  cursor: pointer;
}
.sf-agent-tab.active {
  border-color: #c9a55c;
  background: #0f1217;
  color: #e8edf5;
  font-weight: 600;
}
.sf-agent-tab:hover {
  border-color: #4a5160;
}

.flow-summary {
  display: flex;
  align-items: center;
  gap: 0.85rem;
  flex-wrap: wrap;
  margin-top: 0.6rem;
}
.flow-summary-counts {
  color: #9aa3b0;
  font-size: 0.85rem;
}
.sf-toggle-btn {
  margin-left: auto;
  appearance: none;
  border: 1px solid #c9a55c;
  background: #2c2410;
  color: #f0d7a2;
  font: inherit;
  font-weight: 600;
  font-size: 0.82rem;
  line-height: 1.2;
  padding: 0.4rem 0.95rem;
  border-radius: 8px;
  cursor: pointer;
  box-shadow: none;
  transition:
    background 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}
.sf-toggle-btn:hover {
  border-color: #dfc07a;
  background: #3a3018;
  color: #f7e7c0;
}

/* 「伤害面板」三选项：直接用统一 chip（见 assets/calculatorChip.css），这里只管布局与禁用态 */
.sf-panel-source {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-top: 0.55rem;
}
.sf-panel-source-label {
  color: #9aa3b0;
  font-size: 0.82rem;
}
/* 禁用态：划掉 + 压暗，明确「这个来源还没算过 / 已经过期」 */
.sf-panel-source .chip:disabled {
  text-decoration: line-through;
  opacity: 0.5;
}
.sf-panel-source-notice {
  color: #d8a25c;
  font-size: 0.78rem;
}
.sf-panel-showcase {
  margin-top: 0.6rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  align-items: flex-start;
}
.sf-panel-showcase-toggle {
  appearance: none;
  border: 1px solid rgba(201, 165, 92, 0.55);
  background: rgba(201, 165, 92, 0.14);
  color: #c9a55c;
  font: inherit;
  font-size: 0.78rem;
  font-weight: 700;
  padding: 0.32rem 0.85rem;
  border-radius: 6px;
  cursor: pointer;
  transition:
    background 0.12s ease,
    border-color 0.12s ease;
}
.sf-panel-showcase-toggle:hover {
  background: rgba(201, 165, 92, 0.26);
}
/* 展示卡片：与顶部槽位卡片同款视觉（渐变背景 + 金边 + 金色内阴影，见 .slot-btn.active）；
   宽度同顶部悬浮卡片 min(38rem, 94vw)，不撑满整行 */
.sf-panel-showcase-body {
  width: min(38rem, 94vw);
  max-width: 100%;
  box-sizing: border-box;
  padding: 0.65rem 0.8rem;
  border: 1px solid rgba(201, 165, 92, 0.75);
  border-radius: 10px;
  background: linear-gradient(180deg, #242a36 0%, #1c212b 100%);
  box-shadow:
    inset 0 0 0 1px rgba(201, 165, 92, 0.28),
    0 12px 32px rgba(0, 0, 0, 0.45);
  color: #d7dde8;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.sf-panel-showcase-title {
  margin: 0 0 0.2rem;
  font-size: 0.76rem;
  font-weight: 700;
  color: #c9a55c;
}
/* 标题行：标题与来源胶囊同一行，右侧对齐（同顶部卡片） */
.sf-panel-showcase-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin-bottom: 0.1rem;
}
.sf-panel-showcase-head .sf-panel-showcase-title {
  margin: 0;
}
.sf-panel-showcase-tags {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  flex-shrink: 0;
}
/* 两枚胶囊：生效那份绿框，另一枚淡灰（同顶部卡片 panel-source-tag） */
.sf-panel-showcase-tag {
  padding: 0.05rem 0.45rem;
  border: 1px solid #3a4658;
  border-radius: 999px;
  color: #7b8698;
  font-size: 0.68rem;
  line-height: 1.5;
  white-space: nowrap;
}
.sf-panel-showcase-tag.active {
  border-color: #7dd3a0;
  color: #7dd3a0;
  font-weight: 650;
}
.sf-panel-showcase-sub {
  margin: 0.35rem 0 0;
  font-size: 0.76rem;
  font-weight: 700;
  color: #8fbc7a;
}
/* 局内小节：与顶部「局内面板」标题一样带分隔线 */
.sf-panel-showcase-sub--final {
  padding-top: 0.45rem;
  border-top: 1px solid #343a44;
}
.sf-panel-showcase-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.28rem 0.85rem;
}
.sf-panel-showcase-item {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.2rem;
  min-width: 0;
}
.sf-panel-showcase-item dt {
  margin: 0;
  flex: 1 1 auto;
  font-size: 0.72rem;
  color: #8b93a3;
  line-height: 1.35;
}
.sf-panel-showcase-item dd {
  margin: 0;
  flex: 0 0 auto;
  font-size: 0.74rem;
  font-weight: 600;
  color: #e8edf5;
  font-variant-numeric: tabular-nums;
}
.sf-panel-showcase-empty {
  margin: 0.35rem 0 0;
  font-size: 0.72rem;
  color: #d8a25c;
}

/* ── 亮色主题覆盖 ──
   注意：scoped 下必须把「整个选择器」放进一个 :global()，
   `:global([data-theme='light']) .xxx` 会编译成只剩 [data-theme='light']，
   永远不会命中（2026-09-12 实测 compileStyle 验证）。 */
:global([data-theme='light'] .sf-panel-showcase-body) {
  background: linear-gradient(180deg, #faf8f2 0%, #efece2 100%);
  border-color: rgba(140, 110, 50, 0.6);
  box-shadow:
    inset 0 0 0 1px rgba(140, 110, 50, 0.22),
    0 12px 32px rgba(0, 0, 0, 0.16);
  color: #3c3a34;
}
:global([data-theme='light'] .sf-panel-showcase-title) {
  color: #8a6a1f;
}
:global([data-theme='light'] .sf-panel-showcase-tag) {
  border-color: #c9c2b2;
  color: #8a8578;
}
:global([data-theme='light'] .sf-panel-showcase-tag.active) {
  border-color: #4c9a6a;
  color: #3e7d57;
}
:global([data-theme='light'] .sf-panel-showcase-sub) {
  color: #5d7a45;
}
:global([data-theme='light'] .sf-panel-showcase-sub--final) {
  border-top-color: #d8d2c4;
}
:global([data-theme='light'] .sf-panel-showcase-item dt) {
  color: #8a8578;
}
:global([data-theme='light'] .sf-panel-showcase-item dd) {
  color: #221f18;
}
:global([data-theme='light'] .sf-panel-showcase-empty) {
  color: #a0701e;
}
:global([data-theme='light'] .sf-panel-showcase-toggle) {
  background: rgba(140, 110, 50, 0.12);
  border-color: rgba(140, 110, 50, 0.5);
  color: #8a6a1f;
}
:global([data-theme='light'] .sf-panel-showcase-toggle:hover) {
  background: rgba(140, 110, 50, 0.22);
}
.primary-btn {
  border: 1px solid #c9a55c;
  background: rgba(201, 165, 92, 0.16);
  color: #f0d7a2;
  font-weight: 600;
  padding: 0.4rem 0.95rem;
  border-radius: 8px;
  cursor: pointer;
}
.primary-btn:hover {
  background: rgba(201, 165, 92, 0.26);
  border-color: #dfc07a;
}

.skill-flow-editor {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: auto;
  margin-top: 0.75rem;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  container-type: inline-size;
  container-name: skill-flow;
  background: #14181f;
  border: 1px solid #2a3038;
  border-radius: 14px;
}

.skill-flow-modal-header,
.modal-agent-row {
  flex: 0 0 auto;
}

.skill-flow-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.7rem 1rem;
  border-bottom: 1px solid #2a3038;
  background: #181d27;
}
.skill-flow-modal-header h2 {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 1.05rem;
  color: #e8edf5;
}
.close-btn {
  flex: 0 0 auto;
  width: 2rem;
  height: 2rem;
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #0f1217;
  color: #d5dae4;
  font-size: 1.2rem;
  line-height: 1;
  cursor: pointer;
}
.close-btn:hover {
  border-color: #c9a55c;
  color: #e8edf5;
}

.modal-agent-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  padding: 0.65rem 1rem 0.4rem;
  background: #14181f;
}
.modal-agent-tab {
  border: 1px solid #2d323a;
  border-radius: 999px;
  background: #0f1217;
  color: #d5dae4;
  padding: 0.35rem 0.95rem;
  font-size: 0.84rem;
  cursor: pointer;
}
.modal-agent-tab.active {
  border-color: #c9a55c;
  background: rgba(201, 165, 92, 0.14);
  color: #f0d7a2;
  font-weight: 600;
}


.modal-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding: 0.75rem 1rem 1rem;
}
.modal-empty {
  margin: auto;
  text-align: center;
}

.flow-grid {
  display: grid;
  width: 100%;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  column-gap: 0.85rem;
  align-items: stretch;
}
.flow-col {
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: subgrid;
  grid-row: 1 / span 3;
}
@supports not (grid-template-rows: subgrid) {
  .flow-col {
    display: flex;
    flex-direction: column;
    grid-template-columns: none;
    grid-row: auto;
  }
  .col-head {
    min-height: 0;
  }
}
.col-head,
.col-foot {
  min-width: 0;
}
.col-head {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  align-items: stretch;
  justify-content: flex-start;
  margin: 0;
  padding-bottom: 0.4rem;
  border-bottom: 1px solid #2a3038;
}
.col-head--library,
.col-head--prepared {
  min-height: 0;
}
.col-head h3 {
  margin: 0;
  font-size: 0.92rem;
  color: #e8edf5;
  line-height: 1.6rem;
  flex: 0 0 auto;
  white-space: nowrap;
}
.col-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
}

.col-title-row--flow {
  flex-wrap: wrap;
  justify-content: flex-start;
}
.col-title-actions {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex: 0 0 auto;
}
.col-title-actions--flow {
  flex: 0 1 auto;
  flex-wrap: wrap;
  justify-content: flex-end;
  margin-left: auto;
  min-width: 0;
}
.col-head--library .col-title-row {
  gap: 0.55rem;
}
.drag-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.76rem;
  color: #9aa3b0;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.drag-toggle input {
  margin: 0;
  accent-color: #c9a55c;
}
.col-desc,
.empty-hint,
.list-empty {
  margin: 0;
  color: #9aa3b0;
  font-size: 0.78rem;
}
.col-desc {
  line-height: 1.25;
}
.col-desc--compact {
  min-height: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.search-input,
.custom-form input,
.custom-form select,
.agent-row select,
.agent-row input {
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #0f1217;
  color: #e8edf5;
  padding: 0.3rem 0.45rem;
}
.search-input {
  box-sizing: border-box;
  width: 100%;
  height: 2rem;
  margin: 0;
}
.search-input--inline {
  flex: 1 1 auto;
  min-width: 0;
  height: 1.75rem;
}
.filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem 0.45rem;
  margin: 0;
  min-height: 0;
}
.chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.chip-group + .chip-group {
  padding-left: 0.65rem;
  border-left: 1px solid #343a44;
}
.chip-group.create-actions,
.chip-group + .chip-group.create-actions {
  padding-left: 0;
  border-left: none;
  margin-left: auto;
}
.col-head > .mini-btn {
  width: auto;
  height: 1.7rem;
  margin: 0;
}
.list-section-row .chip {
  padding: 0.14rem 0.45rem;
  font-size: 0.7rem;
}

.flow-presets {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 4px 8px;
  font-size: 12px;
}
.flow-presets input, .flow-presets select {
  flex: 1 1 110px;
  min-width: 0;
  max-width: 100%;
  padding: 3px 6px;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 5px;
}
.flow-presets option { color: CanvasText; background: Canvas }
.flow-presets [role="alert"] { width: 100%; overflow-wrap: anywhere; color: #dd643b }
.skill-detail-panel.flow-preset-preview-panel {
  width: min(760px, calc(100vw - 2rem));
  min-height: 0;
  max-height: min(80vh, 680px);
}
.flow-preset-preview-body { gap: 8px; }
.flow-preset-preview-summary { margin: 0; font-size: 12px; opacity: 0.85; }
.flow-preset-preview-warn { color: #dd643b; opacity: 1; }
.flow-preset-preview-list { list-style: none; margin: 0; padding: 0; }
.flow-preset-preview-more { margin: 0; opacity: 0.75; }
.flow-sequence-header { flex: none; min-width: 0 }
.flow-group-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: .3rem .55rem;
  padding: .35rem .5rem;
  font-size: .75rem;
  color: #c6d5e5;
  background: #172632;
}
.flow-group-toolbar span { flex: 1 1 10rem }
.flow-group-toolbar [role=alert] { color: #ffce80 }
.flow-group-toolbar button, .flow-group-leave {
  cursor: pointer;
  border-radius: .45rem;
  font: inherit;
  font-weight: 750;
  padding: .25rem .55rem;
  color: #0f3338;
  background: #99ece0;
  border: 1px solid #58aa9e;
  white-space: nowrap;
}
.flow-group-toolbar button:disabled { opacity: .65; cursor: default }
.flow-group-leave {
  flex: none;
  padding: .15rem;
  font-size: .72rem;
}
.flow-pick { flex: none; cursor: pointer; margin: 0; width: 1rem; height: 1rem; accent-color: #00877d }
.sf-list {
  list-style: none;
  margin: 0.45rem 0 0;
  padding: 0 0.2rem 0 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.sf-list--flow {
  gap: 0;
}
.sf-insert-slot {
  position: relative;
  flex: 0 0 auto;
  height: 0.45rem;
  list-style: none;
}
.sf-insert-slot:first-child,
.sf-insert-slot:last-child {
  height: 0;
}
.sf-insert-slot.is-active::after {
  content: '';
  position: absolute;
  left: 0.12rem;
  right: 0.12rem;
  top: 50%;
  height: 2px;
  background: #c9a55c;
  border-radius: 1px;
  transform: translateY(-50%);
  box-shadow: 0 0 5px rgba(201, 165, 92, 0.85);
  pointer-events: none;
}
.list-empty {
  padding: 0.85rem 0.4rem;
}

.col-foot {
  margin-top: 0.5rem;
}
.custom-form {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.custom-form label,
.type-checks {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.76rem;
  color: #9aa3b0;
}
.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
/* 招式流程的选择按钮一律用统一 chip：见 `assets/calculatorChip.css`（改造前这里自带一套更小的） */

.mini-btn {
  border: 1px solid #3a4150;
  border-radius: 8px;
  background: #1a2030;
  color: #dce4f0;
  padding: 0.2rem 0.55rem;
  cursor: pointer;
  font-size: 0.78rem;
  white-space: nowrap;
}
.mini-btn.danger {
  border-color: #6b3a3a;
  color: #f0c0c0;
}
.mini-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.agent-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.45rem;
}
.agent-row label {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  min-width: 0;
  font-size: 0.7rem;
  color: #9aa3b0;
}
.agent-row select,
.agent-row input {
  min-width: 0;
  width: 100%;
}
.agent-row input[readonly] {
  cursor: default;
}

.warn-hint {
  margin: 0;
  color: #c07a7a;
  font-size: 0.76rem;
}


.skill-detail-panel {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(1040px, calc(100vw - 2.5rem));
  min-height: min(70vh, 640px);
  max-height: min(90vh, 920px);
  overflow: hidden;
  background: #181d27;
  border: 1px solid #2a3038;
  border-radius: 12px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
}
.skill-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex: 0 0 auto;
  padding: 0.75rem 1.1rem;
  border-bottom: 1px solid #2a3038;
}
.skill-detail-head h3 {
  margin: 0;
  font-size: 0.95rem;
  color: #e8edf5;
}
.skill-detail-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 0.7rem;
  min-height: 0;
  padding: 0.95rem 1.1rem 1.15rem;
  overflow: auto;
  overscroll-behavior: contain;
}
.skill-detail-foot {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.7rem 1.1rem 0.9rem;
  border-top: 1px solid #2a3038;
  background: #14181f;
  z-index: 2;
}
.skill-detail-foot .save-action {
  width: 100%;
  margin: 0;
  min-height: 2.2rem;
  padding: 0.5rem 1rem;
  border-radius: 8px;
  font-size: 0.88rem;
  font-weight: 600;
  letter-spacing: 0;
}
.skill-detail-foot .foot-hint {
  margin: 0;
  text-align: center;
}
.skill-detail-missing {
  flex: 1 1 auto;
  padding: 0.95rem 1.1rem 1.15rem;
}
.detail-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.detail-facts .sf-dtype,
.detail-facts .sf-stype,
.sf-dtype,
.sf-stype {
  display: inline-flex;
  align-items: center;
  padding: 0.08rem 0.42rem;
  border-radius: 999px;
  font-size: 0.68rem;
  font-weight: 700;
  white-space: nowrap;
}
.sf-dtype.is-anomaly {
  background: #1a2a38;
  border: 1px solid #3a6a88;
  color: #8ec8e8;
}
.sf-dtype.is-direct {
  background: rgba(201, 165, 92, 0.14);
  border: 1px solid #8a6a1f;
  color: #f0d7a2;
}
.sf-stype {
  background: #15241f;
  border: 1px solid #2f5c52;
  color: #8fd4c4;
}
.detail-alias {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  margin: 0.35rem 0 0.55rem;
  font-size: 0.8rem;
  color: var(--color-text, #d5dae3);
}

.detail-alias input {
  padding: 0.4rem 0.55rem;
  border-radius: 6px;
  border: 1px solid #2a3038;
  background: #12161d;
  color: #e8edf5;
  font-size: 0.85rem;
}

:global([data-theme='light']) .detail-alias input {
  border-color: #d5dae3;
  background: #ffffff;
  color: #1c212a;
}

.detail-mult,
.detail-section-title {
  margin: 0;
  font-size: 0.82rem;
  color: #dce4f0;
}
.detail-section-title {
  font-weight: 700;
}
/* 「计算过程」标题行：右边放「隐藏乘区为 1」开关 */
.detail-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.detail-unit-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.74rem;
  color: #9aa3b0;
  cursor: pointer;
  user-select: none;
}
.detail-unit-toggle input {
  margin: 0;
  cursor: pointer;
}
.zone-display-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr));
  gap: 0.4rem;
}
.zone-display-item {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  padding: 0.4rem 0.5rem;
  border: 1px solid #2a3038;
  border-radius: 8px;
  background: #12161d;
}
.zone-display-label {
  font-size: 0.7rem;
  color: #9aa3b0;
}

.zone-display-val {
  font-size: 0.86rem;
  font-weight: 700;
  color: #e8edf5;
  font-variant-numeric: tabular-nums;
}


/* 提供者 / 触发者两框（两者不同角色时） */
.zone-split {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.zone-box {
  padding: 0.5rem 0.55rem;
  border: 1px solid color-mix(in srgb, var(--color-border) 70%, transparent);
  border-radius: 10px;
}

.zone-box--producer {
  border-color: color-mix(in srgb, #6f9fd0 60%, var(--color-border));
  background: color-mix(in srgb, #6f9fd0 6%, transparent);
}

.zone-box--trigger {
  border-color: color-mix(in srgb, #c9a55c 55%, var(--color-border));
  background: color-mix(in srgb, #c9a55c 6%, transparent);
}

/* 通用乘区：同时含提供者与触发者数据，单独一条，不塞进任一框 */
.zone-box--mixed {
  margin-top: 0.55rem;
  background: transparent;
}

.zone-box-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.4rem;
  font-size: 0.72rem;
  font-weight: 700;
  color: var(--color-heading);
}

.zone-box-name {
  font-weight: 600;
  opacity: 0.8;
}

.zone-result-grid {
  margin-top: 0.5rem;
}


.zone-display-item--clickable {
  cursor: pointer;
}

.zone-display-item--clickable:hover {
  border-color: color-mix(in srgb, #c9a55c 65%, var(--color-border));
}

.zone-display-item--result .zone-display-val {
  color: #8fc9ee;
}

:global([data-theme='light']) .zone-display-item--result .zone-display-val {
  color: #1f6a99;
}

/* 乘区详解弹层：外观复用事件详情用的 .stat-value-tip，这里只补定位 */
.zone-tip {
  position: fixed;
  z-index: 1301;
  width: 400px;
  max-width: calc(100vw - 16px);
}

.zone-tip::after,
.zone-tip::before {
  display: none;
}

/* 多次结算合计：期望 × 次数 = 合计 */
.zone-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.35rem 0.75rem;
  margin-top: 0.6rem;
  padding-top: 0.5rem;
  border-top: 1px dashed color-mix(in srgb, var(--color-border) 60%, transparent);
  font-size: 0.8rem;
  color: var(--color-heading);
}

.zone-summary-label {
  font-weight: 700;
  opacity: 0.85;
}

.zone-summary-formula strong {
  font-size: 0.95rem;
  color: #8fc9ee;
  font-variant-numeric: tabular-nums;
}

:global([data-theme='light']) .zone-summary-formula strong {
  color: #1f6a99;
}

.list-section-label {
  list-style: none;
  margin: 0.55rem 0 0.25rem;
  padding: 0.15rem 0.35rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: #9aa3b0;
  letter-spacing: 0.02em;
}
.list-section-row {
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem 0.5rem;
  margin: 0.55rem 0 0.35rem;
  padding: 0 0.1rem;
}
.list-section-label-inline {
  flex: 0 0 auto;
  font-size: 0.75rem;
  font-weight: 600;
  color: #9aa3b0;
  letter-spacing: 0.02em;
}
.list-section-row .chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  min-width: 0;
}
.muted {
  color: #8b919c;
  font-size: 0.75rem;
}
.inline-check {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
.field-input.narrow {
  width: 2.75rem;
  min-height: 1.55rem;
  padding: 0.12rem 0.28rem;
  font-size: 0.78rem;
  line-height: 1.2;
}
.field-block {
  display: grid;
  gap: 0.35rem;
  color: #c5cad4;
  font-size: 0.85rem;
}
.field-block .field-input,
.field-input {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid #2a3038;
  border-radius: 8px;
  background: #0f1217;
  color: #e8edf5;
  padding: 0.45rem 0.65rem;
  font: inherit;
}
.create-actions {
  margin-left: auto;
}

:global([data-theme='light']) .chip-group + .chip-group {
  border-left-color: #d0d6e0;
}
:global([data-theme='light']) .chip-group + .chip-group.create-actions {
  border-left: none;
}

:global([data-theme='light']) .sf-agent-tab {
  border-color: #cfd6e0;
  background: #fff;
  color: #3a4250;
}
:global([data-theme='light']) .sf-agent-tab.active {
  border-color: #b8923f;
  background: #fff8ea;
  color: #2b3038;
}
:global([data-theme='light']) .sf-agent-tab:hover {
  border-color: #b0b8c4;
}
:global([data-theme='light']) .sf-toggle-btn {
  background: #fff;
  color: #5a4630;
  border-color: #cfd6e0;
}
:global([data-theme='light']) .skill-flow-editor {
  background: #f7f8fb;
  border-color: #d7dde6;
}
:global([data-theme='light']) .skill-flow-modal-header {
  background: #fff;
  border-bottom: 1px solid #e4e8ef;
}
:global([data-theme='light']) .skill-flow-modal-header h2 {
  color: #2b3038;
}
:global([data-theme='light']) .modal-agent-row {
  background: #f7f8fb;
}
:global([data-theme='light']) .flow-summary-counts,
:global([data-theme='light']) .col-desc,
:global([data-theme='light']) .empty-hint,
:global([data-theme='light']) .list-section-label,
:global([data-theme='light']) .list-section-label-inline,
:global([data-theme='light']) .muted,
:global([data-theme='light']) .detail-section-title {
  color: #6a7382;
}

:global([data-theme='light']) .skill-detail-panel {
  background: #fff;
  border-color: #d7dde6;
  box-shadow: 0 18px 48px rgba(40, 48, 60, 0.18);
}
:global([data-theme='light']) .skill-detail-head,
:global([data-theme='light']) .skill-detail-foot {
  border-color: #e4e8ef;
  background: #f7f8fb;
}
:global([data-theme='light']) .skill-detail-head h3,
:global([data-theme='light']) .zone-display-val,
:global([data-theme='light']) .field-block {
  color: #2b3038;
}
:global([data-theme='light']) .skill-detail-body {
  background: #fff;
}
:global([data-theme='light']) .field-input,
:global([data-theme='light']) .zone-display-item {
  background: #f7f8fb;
  border-color: #d7dde6;
  color: #2b3038;
}
:global([data-theme='light']) .warn-hint {
  color: #b54747;
}
:global([data-theme='light']) .close-btn {
  background: #fff;
  border-color: #d7dde6;
  color: #3a4250;
}
:global([data-theme='light']) .close-btn:hover {
  border-color: #b8923f;
  color: #2b3038;
}
:global([data-theme='light']) .primary-btn {
  color: #1a1407;
}
:global([data-theme='light']) .chip {
  border-color: #cfd6e0;
  background: #fff;
  color: #3a4250;
}
:global([data-theme='light']) .chip.active {
  border-color: #b8923f;
  background: #fff8ea;
  color: #2b3038;
}
:global([data-theme='light']) .col-head {
  border-bottom-color: #e4e8ef;
}
:global([data-theme='light']) .col-head h3 {
  color: #2b3038;
}
:global([data-theme='light']) .search-input,
:global([data-theme='light']) .custom-form input,
:global([data-theme='light']) .custom-form select,
:global([data-theme='light']) .agent-row select,
:global([data-theme='light']) .agent-row input {
  border-color: #d7dde6;
  background: #fff;
  color: #2b3038;
}
:global([data-theme='light']) .mini-btn {
  border-color: #cfd6e0;
  background: #fff;
  color: #3a4250;
}
:global([data-theme='light']) .mini-btn.danger {
  border-color: #e2b4b4;
  color: #b54747;
  background: #fff7f7;
}
:global([data-theme='light']) .modal-agent-tab {
  border-color: #cfd6e0;
  background: #fff;
  color: #3a4250;
}
:global([data-theme='light']) .modal-agent-tab.active {
  border-color: #b8923f;
  background: #fff8ea;
  color: #2b3038;
}
:global([data-theme='light']) .drag-toggle {
  color: #5a6575;
}

/* 按展开区实际宽度叠列，不要只看窗口：侧栏会让内容区比 viewport 窄一截 */
@container skill-flow (max-width: 48rem) {
  .flow-grid {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
  }
  .flow-col {
    display: flex;
    flex-direction: column;
  }
}
@media (max-width: 800px) {
  .flow-grid {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
  }
  .flow-col {
    display: flex;
    flex-direction: column;
  }
}
</style>
