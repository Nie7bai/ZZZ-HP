<script setup lang="ts">
import { resourceRecoveryRows } from '@/utils/calculatorUi'
import { isDirectSkillType, defaultDirectSkillType } from '@shared/skillDefinition.js'
import { buildEventZoneDisplay, describeEventSkillMultiplier } from '@/utils/eventDamageSourceTips'
import { skillCalcZoneGroup } from '@/utils/skillCalcZones'
import InfoTip from '@/components/common/InfoTip.vue'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch, watchEffect } from 'vue'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import FlowCount from './FlowCount.vue'
import FlowListRange from './FlowListRange.vue'
import FlowBlankLine from './FlowBlankLine.vue'
import { useFlowSequence } from '@/composables/useFlowSequence'
import { flowDamageLabels, flowRowOptions, useFlowLayout } from '@/composables/useFlowLayout'
import { buildSkillFlowDamageAnalysis } from '@/utils/skillFlowDamageAnalysis'
import FlowPopover from './FlowPopover.vue'
import SkillFlowDialog from './SkillFlowDialog.vue'
import type { TeamSlot } from '@/components/calculator/DamageCalcPage.vue'
import type {
  AgentBuffDoc,
  BuffEffect,
  Skill,
  SkillDamageType,
  SkillGroup,
  SkillTypeId,
} from '@/types/calculator'
import type {
  FlowBlankRow,
  FlowEntry,
  FlowGroupMemberOverride,
  PreparedSkill,
  SchemeSlot,
} from '@/types/damageCalcHistory'
import SkillFlowCard from '@/components/calculator/SkillFlowCard.vue'
import FlowSkillEmblem from '@/components/calculator/FlowSkillEmblem.vue'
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
  buildDefaultMemberAgents,
  normalizeEventElement,
  resolveEventElement,
  defaultAnomalyAgents,
  ensureSchemeSlots,
  getHitSkipReason,
  newLocalId,
  resolveFlowEntryCount,
  resolveFlowMemberCount,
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
  createCustomSkillGroupId,
  findMemberAgents,
  findMemberOverride,
  isCustomSkillGroup,
  skillGroupMemberKey,
  sortSkillGroupMembers,
  sumHitDamagesForEntry,
} from '@/utils/skillGroup'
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
import { formatCalcDecimal } from '@/utils/calcNumberFormat'
import type { PanelStats } from '@/types/calculatorPanel'
import type { AgentPanelSourceKind } from '@/types/damageCalcHistory'
import { AGENT_PANEL_SOURCE_LABELS, AGENT_PANEL_SOURCE_ORDER } from '@/utils/agentPanelSources'
import type { SkillFlowDisplayOption } from '@/utils/skillFlowPanelSource'
import {
  resolveBuffSelectionForSlot,
  getBuffEffectConvertInput,
  getBuffEffectStacks,
  type CollectedEffect,
  type ConvertResolveInputs,
  type MultiSlotBuffSelection,
} from '@/utils/panelBuffCalc'
import type { FlowBuffOverride } from '@/types/damageCalcHistory'
import SkillBuffOverrideModal from '@/components/calculator/SkillBuffOverrideModal.vue'
import FlowBuffTableModal from '@/components/calculator/FlowBuffTableModal.vue'
import { isEffectEnabled } from '@/utils/buffEffect'
import { editFlowBuffRange, type FlowBuffBoard } from '@/utils/flowBuffEditing'
import {
  buildFlowBuffTableColumns,
  buildFlowBuffTableRows,
  buildFlowBuffTableStates,
  effectiveRowOverride,
  flowBuffOverrideExceptionCount,
  isFlowBuffOverrideEmpty,
  resolveRowBeneficiarySlots,
  setFlowBuffEffectDisabled,
} from '@/utils/flowBuffTable'

const props = defineProps<{
  flowGeneration?: number
  flowArchive?: object
  flowSwitching?: boolean
  workspace?: CalculatorWorkspace
  flowEditable?: boolean
  allFlowSlots?: SchemeSlot[]
  usedPreparedIds?: ReadonlySet<string>[]
  teamSlots: TeamSlot[]
  agents: AgentBuffDoc[]
  invalidSkillTypes?: string[]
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
   * 单元格文本：按**该行合并后的例外**（组 + 成员）取事件值。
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
/** 组成员从「技能组详情」（流程行）进来的成员键（null = 整行；组行的增益例外要区分整行 / 单成员） */
const buffOverrideMemberKey = ref<string | null>(null)

const buffOverrideOpen = computed({
  get: () => buffOverrideEntryId.value != null,
  set: (value: boolean) => {
    if (!value) {
      buffOverrideEntryId.value = null
      buffOverrideMemberKey.value = null
    }
  },
})

const buffOverrideEntry = computed(() =>
  currentSlot.value?.flow.find((item) => item.id === buffOverrideEntryId.value) ?? null,
)

const buffOverrideRowKey = computed(() => flowBuffTableRows.value.find((row) =>
  row.entryId === buffOverrideEntryId.value &&
  (buffOverrideMemberKey.value ? row.memberKey === buffOverrideMemberKey.value : row.kind !== 'member'),
)?.key)

/** 正在编辑的组内成员（整行编辑时为 null） */
const buffOverrideMember = computed(() => {
  const entry = buffOverrideEntry.value
  const key = buffOverrideMemberKey.value
  if (!entry || !key) return null
  const prepared = currentSlot.value.prepared.find((item) => item.id === entry.preparedId)
  const groupId = prepared?.skillGroupId?.trim() || ''
  const group = groupId ? buffStore.findSkillGroup(groupId) : null
  if (!group) return null
  return sortSkillGroupMembers(group.members).find((item) => skillGroupMemberKey(item) === key) ?? null
})

/** 弹窗双向绑定：整行 → `FlowEntry.buffOverrides`；组内成员 → `memberOverrides[].buffOverrides` */
const buffOverrideModel = computed<FlowBuffOverride | null>({
  get: () => {
    const entry = buffOverrideEntry.value
    if (!entry) return null
    const member = buffOverrideMember.value
    if (member) return memberOverrideFor(entry, member)?.buffOverrides ?? null
    return entry.buffOverrides ?? null
  },
  set: (value) => {
    const entry = buffOverrideEntry.value
    if (!entry) return
    const member = buffOverrideMember.value
    if (member) {
      setMemberOverride(entry.id, member, { buffOverrides: value })
      return
    }
    updateFlow(entry.id, { buffOverrides: value })
  },
})

/** 成员行编辑时：整组那一层的例外（父级关掉的项在这一段同样不吃，也开不回来） */
const buffOverrideParent = computed<FlowBuffOverride | null>(() => {
  const entry = buffOverrideEntry.value
  if (!entry || !buffOverrideMember.value) return null
  return entry.buffOverrides ?? null
})

/** 本行增益例外弹窗要列的效果：**与流程增益表同一口径** —— *  表里该行（整行编辑 = 组行含其成员行；成员编辑 = 该成员行）呈 on/off 的才列；
 *  表里是 na 的不列（na = 全局未开 / 受益者与本行对不上 / 整组已关）。 */
/** 本行弹窗的「继承全局」读取函数：与局内增益同一份按槽合并的勾选状态（multi → 槽位合并） */

function globalStacksFor(effect: BuffEffect): number {
  if (effect.extraGain) return effect.defaultStacks ?? 1
  const multi = props.multiBuffSelection
  if (!multi) return effect.defaultStacks ?? 1
  return (
    getBuffEffectStacks(
      multi,
      activeSlotIndex.value,
      effect.id,
      effect.applyTarget,
      effect.defaultStacks ?? 1,
    ) || 0
  )
}

function globalConvertInput(effect: BuffEffect): number | undefined {
  if (effect.extraGain) return undefined
  const multi = props.multiBuffSelection
  if (!multi) return undefined
  return getBuffEffectConvertInput(
    multi,
    activeSlotIndex.value,
    effect.id,
    effect.applyTarget,
  )
}

const buffOverrideEffects = computed(() => {  const entry = buffOverrideEntry.value
  if (!entry) return []
  const member = buffOverrideMember.value
  let rowKeys: string[]
  if (member) {
    const prepared = currentSlot.value.prepared.find((item) => item.id === entry.preparedId)
    const groupId = prepared?.skillGroupId?.trim() || ''
    const group = groupId ? buffStore.findSkillGroup(groupId) : null
    const memberIndex = group
      ? sortSkillGroupMembers(group.members).findIndex(
          (item) => skillGroupMemberKey(item) === skillGroupMemberKey(member),
        )
      : -1
    rowKeys = memberIndex >= 0 ? [`${entry.id}#${memberIndex}:${member.skillId}`] : []
  } else {
    const rows = flowBuffTableRows.value.filter((row) => row.entryId === entry.id)
    rowKeys = rows.length ? rows.map((row) => row.key) : [entry.id]
  }
  const states = flowBuffTableStates.value
  const applicable = new Set<string>()
  for (const rowKey of rowKeys) {
    for (const column of flowBuffTableColumns.value) {
      const state = states[`${rowKey}|${column.key}`]
      if (state === 'on' || state === 'off') applicable.add(column.key)
    }
  }
  return (props.buffEffects ?? []).filter((item) => applicable.has(item.effect.id))
})

/**
 * 本行增益例外弹窗的行标题：招式 / 组名（成员编辑再加段名）+ 次数。
 *
 * 前面加「整组 / 组内」：同一个组与其中某一段各有各的例外，光看名字分不清改的是哪一层
 * （组名与成员名还可能撞）。
 */
const buffOverrideRowLabel = computed(() => {
  const entry = buffOverrideEntry.value
  if (!entry) return ''
  const member = buffOverrideMember.value
  const name = member
    ? (buffStore.findSkillRecord(member.skillId)?.name ?? member.skillId)
    : flowSkillName(entry)
  if (!name) return entry.id
  const count = member
    ? memberTuneCount(entry, member) * Math.max(0, Number(entry.count) || 0)
    : Math.max(0, Number(entry.count) || 0)
  const scope = member ? '组内' : flowIsGroup(entry) ? '整组' : ''
  return `${scope ? `${scope} · ` : ''}${name} · ${count} 次`
})

/**
 * 组成员编辑时：整组当前关着几条（合并语义下这一段同样不吃、也开不回来）。
 * 只数禁用（块 / 单条）—— 层数、转模是数值覆盖，不会让列表少东西。
 */
const buffOverrideInheritedDisabledCount = computed(() => {
  const entry = buffOverrideEntry.value
  if (!entry || !buffOverrideMember.value) return 0
  const group = entry.buffOverrides
  return (
    (group?.disabledBlockIds?.length ?? 0) + (group?.disabledEffectIds?.length ?? 0)
  )
})

function openBuffOverride(entryId: string, memberKey: string | null = null) {
  if (props.workspace) {
    const row = flowBuffTableRows.value.find(r => r.entryId === entryId &&
      (memberKey ? r.memberKey === memberKey : r.kind !== 'member'))
    emit('open-flow-buffs', row?.key)
    return
  }
  buffOverrideEntryId.value = entryId
  buffOverrideMemberKey.value = memberKey
}

/** 该行的例外条数（整行 + 组内成员的覆盖），0 = 与全局一致 */
function buffExceptionCount(entry: FlowEntry): number {
  return (
    flowBuffOverrideExceptionCount(entry.buffOverrides) +
    (entry.memberOverrides ?? []).reduce(
      (sum, item) => sum + flowBuffOverrideExceptionCount(item.buffOverrides),
      0,
    )
  )
}

/* ============ 流程增益表（表格形态，2026-09-21 用户方案） ============ */

const flowBuffTableOpen = ref(false)

/** 表格行 = 当前槽位的流程招式；技能组展开为「组行 + 成员行」 */
const flowBuffTableRows = computed(() =>
  buildFlowBuffTableRows({
    flow: currentSlot.value?.flow ?? [],
    preparedName: (entry) => flowSkillName(entry),
    groupOf: (entry) => {
      const prepared = flowPrepared(entry)
      return prepared && isPreparedGroup(prepared) ? preparedGroup(prepared) : null
    },
    memberKeyOf: (member) => skillGroupMemberKey(member),
    sortMembers: (members) => sortSkillGroupMembers(members),
    skillName: (skillId) => buffStore.findSkill(skillId)?.name,
  }),
)

/** 表格列 = 一条增益一列，按提供者（角色1/2/3 → 其它 → 额外 Buff）分组 */
const flowBuffTableColumns = computed(() =>
  buildFlowBuffTableColumns({
    items: props.buffEffects ?? [],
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

const flowBuffTableStates = computed(() =>
  buildFlowBuffTableStates({
    rows: flowBuffTableRows.value,
    columns: flowBuffTableColumns.value,
    items: props.buffEffects ?? [],
    flow: currentSlot.value?.flow ?? [],
    selection: resolveBuffSelectionForSlot(props.multiBuffSelection ?? null, activeSlotIndex.value),
    beneficiarySlotsOf: (rowKey) =>
      flowBuffRowBeneficiarySlots.value.get(rowKey) ?? [activeSlotIndex.value],
  }),
)

/**
 * 单元格文本：行键 → 该行有效例外（组 + 成员合并）→ 页面给的按行求值函数。
 * 列级说明（`buffEffectTexts`）不含行级覆盖，二者不能混用。
 */
function flowBuffCellText(rowKey: string, effectId: string): string | null {
  const row = flowBuffTableRows.value.find((item) => item.key === rowKey)
  const entry = row
    ? ((currentSlot.value?.flow ?? []).find((item) => item.id === row.entryId) ?? null)
    : null
  const rowOverride = entry ? effectiveRowOverride(entry, row?.memberKey ?? null) : null
  return props.buffEffectTextFor?.(effectId, rowOverride, rowKey) ?? null
}

/** 单元格说明：显式传查看槽位（就是这次预览的 slotIndex），不从页面活动态猜 */
function flowBuffCellNote(rowKey: string, effectId: string): string | null {
  const row = flowBuffTableRows.value.find((item) => item.key === rowKey)
  if (!row) return null
  const entry = currentSlot.value?.flow.find((item) => item.id === row.entryId)
  const rowOverride = entry ? effectiveRowOverride(entry, row?.memberKey ?? null) : null
  return props.buffEffectNoteFor?.(effectId, rowOverride, rowKey) ?? null
}

const flowBuffTableSubtitle = computed(() => {  const agentId = props.teamSlots[activeSlotIndex.value]?.agentId
  const agentName = props.agents.find((item) => item.id === agentId)?.name
  return [props.schemeName, agentName].filter(Boolean).join(' · ')
})

function toggleFlowBuffCell(rowKey: string, columnKey: string) {
  const row = flowBuffTableRows.value.find((item) => item.key === rowKey)
  const entry = currentSlot.value?.flow.find((item) => item.id === row?.entryId) ?? null
  const column = flowBuffTableColumns.value.find((item) => item.key === columnKey)
  if (!row || !entry || !column) return
  const disabled = flowBuffTableStates.value[`${rowKey}|${columnKey}`] !== 'off'
  setFlowBuffEffectDisabled({
    entry,
    effectId: column.key,
    blockKey: column.blockKey,
    // 同块其它效果：老数据"整组关"时，单开一条 = 只留这一条
    siblingEffectIds: flowBuffTableColumns.value
      .filter((item) => item.blockKey === column.blockKey && item.key !== column.key)
      .map((item) => item.key),
    disabled,
    memberKey: row.memberKey ?? null,
    skillId: row.skillId ?? null,
  })
  // 换引用要**换到位**：只换外层数组不够 —— 下游 `resolvedFlow` / 指纹 / 缓存键靠引用或内容比较，
  // 行内 entry 对象不变时整条链可能都不触发（2026-09-21 实测：改完要刷新页面才更新伤害）。
  const slotIndex = activeSlotIndex.value
  slots.value = slots.value.map((slot, index) => {
    if (index !== slotIndex) return slot
    return {
      ...slot,
      flow: slot.flow.map((item) =>
        item.id === entry.id
          ? {
              ...item,
              buffOverrides: entry.buffOverrides ?? null,
              memberOverrides: entry.memberOverrides,
            }
          : item,
      ),
    }
  })
  // 命中求值缓存里存的是「某个生效集」的结果，行级例外改了必须不复用旧条目。
  // ⚠️ 2026-09-21 两次实测（含硬刷新 + 确认加载新模块）：加 clearHitEvalCache() **都没修好**
  // "改完要刷新才更新"，故不留；真正卡点在"最优分配那条路的求值输入"，见 dev-docs/calculator/buffs/skill-buff-per-row.md。
}

/**
 * 整列「全开 / 全关」（2026-09-23 用户要求）。
 *
 * 逐行写完之后**只换一次** slots 引用 —— 一次重算，代价与点一格同量级。
 * 灰格（全局未启用、或这些行不吃这条增益）**跳过**，所以"全开"之后仍可能留着灰格，
 * 这是对的：列级控制只在"能调整的格子"这种维度上有意义。
 */
function setFlowBuffColumn(columnKey: string, enabled: boolean) {
  const column = flowBuffTableColumns.value.find((item) => item.key === columnKey)
  if (!column) return
  const siblingEffectIds = flowBuffTableColumns.value
    .filter((item) => item.blockKey === column.blockKey && item.key !== column.key)
    .map((item) => item.key)
  const touchedEntryIds = new Set<string>()
  for (const row of flowBuffTableRows.value) {
    const state = flowBuffTableStates.value[`${row.key}|${columnKey}`]
    if (state !== 'on' && state !== 'off') continue
    const entry = currentSlot.value?.flow.find((item) => item.id === row.entryId) ?? null
    if (!entry) continue
    setFlowBuffEffectDisabled({
      entry,
      effectId: column.key,
      blockKey: column.blockKey,
      siblingEffectIds,
      disabled: !enabled,
      memberKey: row.memberKey ?? null,
      skillId: row.skillId ?? null,
    })
    touchedEntryIds.add(entry.id)
  }
  if (!touchedEntryIds.size) return
  const slotIndex = activeSlotIndex.value
  slots.value = slots.value.map((slot, index) => {
    if (index !== slotIndex) return slot
    return {
      ...slot,
      flow: slot.flow.map((item) =>
        touchedEntryIds.has(item.id)
          ? {
              ...item,
              buffOverrides: item.buffOverrides ?? null,
              memberOverrides: item.memberOverrides,
            }
          : item,
      ),
    }
  })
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
type FlowCardLink = { preparedId: string; flowEntryId?: string }
const hoveredFlowCardLink = ref<FlowCardLink | null>(null)
const pinnedFlowCardLink = ref<FlowCardLink | null>(null)
const flowDragEnabled = ref(false)
const flowDraggingId = ref<string | null>(null)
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
  | { kind: 'libraryGroup'; groupId: string }
  | { kind: 'prepared'; preparedId: string }
  | { kind: 'preparedMember'; preparedId: string; memberKey: string; skillId: string }
  | { kind: 'flow'; entryId: string }
  | {
      kind: 'flowMember'
      entryId: string
      memberIndex: number
      skillId: string
      memberKey: string
    }
  | null
>(null)
/** 从组详情钻进招式时压栈，关闭招式回到组 */
const detailReturnStack = ref<NonNullable<typeof detail.value>[]>([])

const flowGroupTuneId = ref<string | null>(null)

watch(() => props.flowGeneration, () => {
  detail.value = null
  detailReturnStack.value = []
  flowGroupTuneId.value = null
  buffOverrideEntryId.value = null
  flowDraggingId.value = null
  prepDraggingId.value = null
  pinnedFlowCardLink.value = null
  hoveredFlowCardLink.value = null
})
/** 组内新建：绑定到当前编辑中的技能组 id */
const customFormOwnerGroupId = ref<string | null>(null)
const showCustomGroupForm = ref(false)
const customGroupName = ref('')
const customGroupHint = ref('')
const customSaveHint = ref('')
/** 招式库列表面向写盘失败的提示 */
const libraryWriteHint = ref('')
/** 组详情里添加已有招式 */
const groupAddSkillId = ref('')
const calcMemberLibraryQuery = ref('')
const calcGroupMemberIds = computed(
  () => new Set((detailGroup.value?.members ?? []).map((item) => item.skillId)),
)

watch(
  () => props.teamSlots.length,
  (count) => {
    const need = Math.max(3, count)
    if (slots.value.length === need) return
    slots.value = ensureSchemeSlots(slots.value, need)
  },
)

watch(modalTab, () => {
  flowDraggingId.value = null
  flowDropIndex.value = null
})

watch(flowDragEnabled, (on) => {
  if (on) return
  flowDraggingId.value = null
  flowDropIndex.value = null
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

/** 旧数据未选双代理人时，回填为当前角色（普通招式 + 技能组内异常段） */
function hydratePreparedAnomalyAgents() {
  const next = ensureSchemeSlots(slots.value, Math.max(3, props.teamSlots.length))
  let changed = false
  next.forEach((slot, index) => {
    const ownerId = props.teamSlots[index]?.agentId
    if (!ownerId) return
    for (const item of slot.prepared) {
      const groupId = item.skillGroupId?.trim()
      if (groupId) {
        const group = buffStore.findSkillGroup(groupId)
        if (!group) continue
        const list = [...(item.memberAgents ?? [])]
        let memberChanged = false
        for (const member of sortSkillGroupMembers(group.members)) {
          const skill = buffStore.findSkill(member.skillId)
          if (!skill || !skillNeedsDualAgents(skill.damageType)) continue
          const key = skillGroupMemberKey(member)
          const defaults = defaultAnomalyAgents(skill.damageType, ownerId)
          let row = list.find((entry) => entry.memberKey === key)
          if (!row) {
            row = {
              memberKey: key,
              skillId: member.skillId,
              anomalyPowerAgentId: defaults.anomalyPowerAgentId,
              triggerAgentId: defaults.triggerAgentId,
            }
            list.push(row)
            memberChanged = true
            continue
          }
          if (!row.anomalyPowerAgentId && defaults.anomalyPowerAgentId) {
            row.anomalyPowerAgentId = defaults.anomalyPowerAgentId
            memberChanged = true
          }
          if (!row.triggerAgentId && defaults.triggerAgentId) {
            row.triggerAgentId = defaults.triggerAgentId
            memberChanged = true
          }
        }
        if (memberChanged) {
          item.memberAgents = list
          changed = true
        }
        continue
      }
      const skillId = item.skillId?.trim()
      if (!skillId) continue
      const skill = buffStore.findSkill(skillId)
      if (!skill || !skillNeedsDualAgents(skill.damageType)) continue
      const defaults = defaultAnomalyAgents(skill.damageType, ownerId)
      if (!item.anomalyPowerAgentId && defaults.anomalyPowerAgentId) {
        item.anomalyPowerAgentId = defaults.anomalyPowerAgentId
        changed = true
      }
      if (!item.triggerAgentId && defaults.triggerAgentId) {
        item.triggerAgentId = defaults.triggerAgentId
        changed = true
      }
    }
  })
  if (changed) slots.value = next
}

watch(
  () =>
    [
      props.teamSlots.map((slot) => slot.agentId).join(','),
      slots.value
        .map((slot) =>
          slot.prepared
            .map((item) => item.skillId || item.skillGroupId || '')
            .join('+'),
        )
        .join('|'),
    ].join('#'),
  () => hydratePreparedAnomalyAgents(),
  { immediate: true },
)

const currentSlot = computed(() => slots.value[activeSlotIndex.value] ?? { prepared: [], flow: [] })
const { sequence, ordinals, addBlank, editBlank, removeBlank, removeEntry: removeFlow, moveRow: reorderFlowToIndex } =
  useFlowSequence(() => currentSlot.value.flow, activeSlotIndex, blankRows, () => !!props.workspace)
/** 真正会换位时才画线；停在自己原来那条缝上不显示。 */
const flowInsertIndex = computed(() => {
  const drop = flowDropIndex.value
  const draggingId = flowDraggingId.value
  if (drop == null || !draggingId) return null
  const from = sequence.value.findIndex((item) => item.id === draggingId)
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
const currentAgentId = computed(() => props.teamSlots[activeSlotIndex.value]?.agentId ?? '')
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

const preparedSkillIds = computed(() => {
  const ids = new Set<string>()
  for (const item of currentSlot.value.prepared) {
    const sid = item.skillId?.trim()
    if (sid) ids.add(sid)
  }
  return ids
})

const flowPreparedIds = computed(
  () => new Set(currentSlot.value.flow.map((item) => item.preparedId)),
)
const preparedEntryIds = computed(() => new Set(currentSlot.value.prepared.map((item) => item.id)))
const flowAssociationActive = computed(
  () => expanded.value && modalTab.value === 'flow' && flowAssociationEnabled.value,
)
const activeFlowCardLink = computed(() => {
  if (!flowAssociationActive.value || flowDraggingId.value) return null
  return hoveredFlowCardLink.value ?? pinnedFlowCardLink.value
})

function flowCardLinkExists({ preparedId, flowEntryId }: FlowCardLink) {
  if (!preparedEntryIds.value.has(preparedId)) return false
  if (flowEntryId == null) return flowPreparedIds.value.has(preparedId)
  return currentSlot.value.flow.some(
    (entry) => entry.id === flowEntryId && entry.preparedId === preparedId,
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

function flowCardBindings(preparedId: string, flowEntryId?: string) {
  const hasCounterpart = flowEntryId == null
    ? flowPreparedIds.value.has(preparedId)
    : preparedEntryIds.value.has(preparedId)
  const associationAvailable = flowAssociationActive.value && hasCounterpart
  const activeLink = activeFlowCardLink.value
  const isSource = (link: FlowCardLink | null) =>
    link?.preparedId === preparedId && link.flowEntryId === flowEntryId

  return {
    nameTooltipEnabled: modalTab.value !== 'flow' || flowNameTooltipEnabled.value,
    associationAvailable,
    associationHighlighted:
      isSource(activeLink) ||
      (activeLink?.preparedId === preparedId &&
        (activeLink.flowEntryId == null) !== (flowEntryId == null)),
    associationPinned: associationAvailable && isSource(pinnedFlowCardLink.value),
    onAssociationHover(hovered: boolean) {
      if (hovered && associationAvailable && !flowDraggingId.value) {
        hoveredFlowCardLink.value = { preparedId, flowEntryId }
      } else if (!hovered && isSource(hoveredFlowCardLink.value)) {
        hoveredFlowCardLink.value = null
      }
    },
    onToggleAssociation() {
      if (!associationAvailable || flowDraggingId.value) return
      pinnedFlowCardLink.value = isSource(pinnedFlowCardLink.value) ? null : { preparedId, flowEntryId }
    },
  }
}

const visibleLibrarySkills = computed(() => {
  if (!currentAgentId.value) return [] as Skill[]
  const element = props.agents.find((item) => item.id === currentAgentId.value)?.element ?? ''
  return buffStore.skillsForAgent(currentAgentId.value, element)
})

const visibleLibraryGroups = computed(() => {
  if (!currentAgentId.value) return [] as SkillGroup[]
  return buffStore.skillGroupsForAgent(currentAgentId.value)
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

const libraryGroups = computed(() => {
  let list = visibleLibraryGroups.value
  const srcCustom = librarySourceCustom.value
  const srcPreset = librarySourcePreset.value
  if (srcCustom || srcPreset) {
    list = list.filter((group) => {
      const custom = isCustomSkillGroup(group)
      const matchCustom = srcCustom && custom
      const matchPreset = srcPreset && !custom
      return matchCustom || matchPreset
    })
  }
  const q = libraryQuery.value.trim().toLowerCase()
  if (!q) return list
  return list.filter((group) => group.name.toLowerCase().includes(q))
})

const libraryEmptyText = computed(() => {
  if (!visibleLibrarySkills.value.length && !visibleLibraryGroups.value.length) {
    return '该角色还没有招式或技能组。可先新建自定义，或到管理端录入。'
  }
  return '当前筛选没有招式。'
})

const preparedColHint = computed(() =>
  modalTab.value === 'prep'
    ? '同一招式可多次加入准备（每条分别配异常强度提供者 / 显示名）。'
    : '可多次加入流程；双代理人在准备详情选。',
)

/** 「全部加入」只补还没加过的招式（同一招式可以多次单独加入准备，用于不同异常强度提供者） */
const unpreparedFilteredCount = computed(
  () => librarySkills.value.filter((skill) => !preparedSkillIds.value.has(skill.id)).length,
)

function damageTypeLabel(type: SkillDamageType) {
  return DAMAGE_EVENT_KIND_OPTIONS.find((item) => item.id === type)?.label ?? type
}

/** 计算页标签：有小类只显示小类（如强化特殊技），隐藏被蕴含的大类（特殊技） */
function skillStypeLabels(skill: Skill): string[] {
  return skillTypeLabelsForDisplay(skill.skillTypes)
}

function flowTypeIcon(skill: Skill | 'group' | null | undefined) {
  return props.workspace ? skillTypeIcon(skill) : undefined
}

function formatGroupMultSum(sum: number): string {
  if (!Number.isFinite(sum)) return ''
  const rounded = Math.round(sum * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function parseDisplayedMult(text: string): number | null {
  const raw = text.trim()
  if (!raw || raw === '—' || raw === '待选择') return null
  const n = Number(raw.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

/** 组内某段在库/准备/流程下的倍率展示键（勿用 skill.id 误撞结算结果） */
function groupMemberCalcKey(
  member: { skillId: string },
  memberIndex: number,
  options?: { entry?: FlowEntry | null; preparedId?: string | null },
): string | null {
  if (options?.entry) return `${options.entry.id}#${memberIndex}:${member.skillId}`
  if (options?.preparedId) return `${options.preparedId}#preview:${memberIndex}:${member.skillId}`
  return null
}

function groupMemberEffectiveCount(
  member: import('@/types/calculator').SkillGroupMember,
  options?: { entry?: FlowEntry | null },
): number {
  if (options?.entry) return memberTuneCount(options.entry, member)
  return Math.max(0, Number(member.count) || 0)
}

/**
 * 组内总倍率 = Σ(段倍率 × 段次数)。
 * 流程卡上的整组「次数」另算，不乘进这里（与结算：segmentCount = memberCount × entry.count 一致）。
 */
function groupMultText(
  group: SkillGroup,
  options?: { entry?: FlowEntry | null; preparedId?: string | null },
): string {
  let sum = 0
  let counted = 0
  const members = sortSkillGroupMembers(group.members)
  members.forEach((member, memberIndex) => {
    const skill = buffStore.findSkill(member.skillId)
    if (!skill) return
    const calcKey = groupMemberCalcKey(member, memberIndex, options)
    const text = skillMultText(skill, calcKey)
    if (options?.entry || options?.preparedId) {
      const prepared =
        options.entry != null
          ? flowPrepared(options.entry)
          : currentSlot.value.prepared.find((item) => item.id === options.preparedId) ?? null
      if (prepared && cardTriggerWarnForMember(skill, prepared, member, options.entry ?? null)) {
        return
      }
    }
    const n = parseDisplayedMult(text)
    if (n == null) return
    sum += n * groupMemberEffectiveCount(member, options)
    counted += 1
  })
  if (!counted) return group.members.length ? `${group.members.length} 段` : ''
  return formatGroupMultSum(sum)
}

/** 详情（含技能组详情弹窗）里单段倍率：跟总倍率同一数据源 */
function groupMemberMultText(
  skill: Skill | null | undefined,
  member: import('@/types/calculator').SkillGroupMember,
  memberIndex: number,
  options?: { entry?: FlowEntry | null; preparedId?: string | null },
): string {
  if (!skill) return ''
  if (options?.entry || options?.preparedId) {
    const prepared =
      options.entry != null
        ? flowPrepared(options.entry)
        : currentSlot.value.prepared.find((item) => item.id === options.preparedId) ?? null
    if (prepared && cardTriggerWarnForMember(skill, prepared, member, options.entry ?? null)) {
      return '—'
    }
    return skillMultText(skill, groupMemberCalcKey(member, memberIndex, options))
  }
  return libraryMultText(skill)
}

/** 成员触发者不合规的提醒；有流程行时按**行级生效值**判（准备与流程解耦） */
function cardTriggerWarnForMember(
  skill: Skill,
  prepared: PreparedSkill,
  member: import('@/types/calculator').SkillGroupMember,
  entry?: FlowEntry | null,
): string | null {
  const memberTrigger = entry
    ? flowMemberAgents(entry, member).triggerAgentId
    : memberAgentsFor(prepared, member)?.triggerAgentId
  const triggerId = memberTrigger ?? prepared.triggerAgentId
  if (!triggerId) return null
  return anomalyTriggerMultHint(skill, triggerId)
}

/** 未结算时，按槽位技能等级读取定义倍率。 */
function libraryEffectiveBaseMult(skill: Skill): number {
  const ownerId = currentAgentId.value || skill.agentId
  const rank = props.teamSlots.find((slot) => slot.agentId === ownerId)?.rank ?? 0
  return resolveEffectiveBaseMult(skill, props.skillTalentLevelsByAgent?.[ownerId], rank).baseMult
}

/** 结算后读取倍率区。结算前只取可用的固定或成长定义。 */
function skillMultText(skill: Skill, calcKey?: string | null) {
  if (calcKey) {
    const result = props.hitCalcResults?.[calcKey]
    if (result) {
      const ratio = pickSkillMultPercentRatio(result, skill.damageType)
      if (ratio != null) return formatSkillMultZoneAsPercent(ratio)
    }
  }
  return resolveSkillMultiplierSettings(skill).multiplierMode === 'event'
    ? ''
    : String(libraryEffectiveBaseMult(skill))
}

function skillMultLabel(calcKey?: string | null) {
  return calcKey && props.hitCalcResults?.[calcKey] ? '实际倍率' : '定义倍率'
}

function skillMultSourceText(skill: Skill, calcKey?: string | null) {
  if (calcKey && props.hitCalcResults?.[calcKey]) return undefined
  if (resolveSkillMultiplierSettings(skill).multiplierMode === 'event') {
    return `按事件计算 · ${skillEventMultiplierSource(skill.damageType)}`
  }
  return undefined
}

function findPreparedForMultContext(
  skill: Skill,
  calcKey?: string | null,
): PreparedSkill | null {
  if (calcKey) {
    const byPreparedId = currentSlot.value.prepared.find((item) => item.id === calcKey)
    if (byPreparedId) return byPreparedId
    const flow = currentSlot.value.flow.find((item) => item.id === calcKey)
    if (flow) {
      return currentSlot.value.prepared.find((item) => item.id === flow.preparedId) ?? null
    }
  }
  return currentSlot.value.prepared.find((item) => item.skillId === skill.id) ?? null
}

function cardTriggerWarn(skill: Skill | null, calcKey?: string | null): string | null {
  if (!skill) return null
  const prepared = findPreparedForMultContext(skill, calcKey)
  if (!prepared?.triggerAgentId) return null
  return anomalyTriggerMultHint(skill, prepared.triggerAgentId)
}

function libraryMultKey(skill: Skill): string | null {
  if (!skillNeedsDualAgents(skill.damageType)) return skill.id
  const prepared = currentSlot.value.prepared.find((item) => item.skillId === skill.id)
  if (!prepared?.anomalyPowerAgentId || !prepared.triggerAgentId) return null
  if (anomalyTriggerMultHint(skill, prepared.triggerAgentId)) return null
  return prepared.id
}

function libraryMultText(skill: Skill) {
  return skillMultText(skill, libraryMultKey(skill))
}

function libraryMultWarn(skill: Skill): string | null {
  const prepared = currentSlot.value.prepared.find((item) => item.skillId === skill.id)
  if (!prepared?.triggerAgentId) return null
  return anomalyTriggerMultHint(skill, prepared.triggerAgentId)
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
function agentPairText(prepared: PreparedSkill, skill: Skill) {
  if (!skillNeedsDualAgents(skill.damageType)) return ''
  const left = agentShortName(prepared.anomalyPowerAgentId)
  const right = agentShortName(prepared.triggerAgentId)
  if (!left && !right) return ''
  if (left && right) return `${left}→${right}`
  if (right) return `→${right}`
  return `${left}→`
}

function agentPairTitle(prepared: PreparedSkill, skill: Skill) {
  if (!skillNeedsDualAgents(skill.damageType)) return ''
  const left = agentFullName(prepared.anomalyPowerAgentId)
  const right = agentFullName(prepared.triggerAgentId)
  if (!left && !right) return ''
  return `${left || '未选'} → ${right || '未选'}`
}

function formatDamage(value: number | undefined) {
  if (value == null || !Number.isFinite(value) || value < 0) return ''
  return Math.round(value).toLocaleString('en-US')
}

function damageForFlow(entryId: string) {
  return formatDamage(sumHitDamagesForEntry(props.hitDamages, entryId) ?? undefined)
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
const preparedIsUsed = (id: string, slotIndex = activeSlotIndex.value) =>
  props.usedPreparedIds?.[slotIndex]?.has(id) === true

watch([activeSlotIndex, () => props.flowGeneration], () => { preparationNotice.value = '' })

function clearPrepared() {
  if (!currentSlot.value.prepared.length) return
  if (currentSlot.value.prepared.some(item => preparedIsUsed(item.id))) {
    preparationNotice.value = '仍有流程在用这些准备招式，请先移除引用再清空。'
    return
  }
  preparationNotice.value = ''
  const slotIndex = activeSlotIndex.value
  const generation = props.flowGeneration
  openConfirm(
    {
      title: '清空准备招式',
      message: '清空当前角色的共用准备招式？',
      confirmText: '清空',
      danger: true,
    },
    () => {
      const next = ensureSchemeSlots(slots.value)
      if (slotIndex !== activeSlotIndex.value || generation !== props.flowGeneration) return
      const slot = next[slotIndex]!
      if (slot.prepared.some(item => preparedIsUsed(item.id))) {
        preparationNotice.value = '仍有流程在用这些准备招式，请先移除引用再清空。'
        return
      }
      slot.prepared = []
      slots.value = next
      detail.value = null
    },
  )
}

function closeDetail() {
  const prev = detailReturnStack.value.pop()
  detail.value = prev ?? null
}

function pushDetail(next: NonNullable<typeof detail.value>) {
  if (detail.value) detailReturnStack.value.push(detail.value)
  detail.value = next
}

function openDetailRoot(next: NonNullable<typeof detail.value>) {
  detailReturnStack.value = []
  detail.value = next
}

function closeCustomForm() {
  showCustomForm.value = false
  customFormOwnerGroupId.value = null
  const prev = detailReturnStack.value.pop()
  if (prev) detail.value = prev
}

function openCustomForm(ownerGroupId?: string | null) {
  detailReturnStack.value = []
  // 组内新建时保留组详情在栈底，保存后回到组
  if (ownerGroupId && detail.value?.kind === 'libraryGroup') {
    detailReturnStack.value = [detail.value]
  }
  detail.value = null
  customFormOwnerGroupId.value = ownerGroupId?.trim() || null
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

function openCustomGroupForm() {
  showCustomForm.value = false
  customGroupHint.value = ''
  customGroupName.value = ''
  showCustomGroupForm.value = true
}

function closeCustomGroupForm() {
  showCustomGroupForm.value = false
  customGroupHint.value = ''
}

async function saveCustomGroup() {
  const name = customGroupName.value.trim()
  if (!name) {
    customGroupHint.value = '请填写技能组名称'
    return
  }
  if (!currentAgentId.value) {
    customGroupHint.value = '请先选择角色'
    return
  }
  const existing = buffStore.skillGroupsForAgent(currentAgentId.value)
  if (existing.some((item) => item.name.trim() === name)) {
    customGroupHint.value = '已有同名技能组'
    return
  }
  const id = createCustomSkillGroupId(currentAgentId.value)
  customGroupHint.value = ''
  try {
    await buffStore.upsertCustomSkillGroupDoc({
      id,
      agentId: currentAgentId.value,
      name,
      note: '',
      source: 'custom',
      members: [],
    })
  } catch (error) {
    customGroupHint.value = error instanceof Error ? error.message : '保存技能组失败'
    return
  }
  customGroupName.value = ''
  showCustomGroupForm.value = false
  openLibraryGroupDetail(id)
}

function openPreparedDetail(preparedId: string) {
  showCustomForm.value = false
  openDetailRoot({ kind: 'prepared', preparedId })
}

function openFlowDetail(entryId: string) {
  showCustomForm.value = false
  openDetailRoot({ kind: 'flow', entryId })
}

function openLibraryDetail(skillId: string, fromGroup = false) {
  showCustomForm.value = false
  if (fromGroup) pushDetail({ kind: 'library', skillId })
  else openDetailRoot({ kind: 'library', skillId })
}

function openLibraryGroupDetail(groupId: string) {
  showCustomForm.value = false
  openDetailRoot({ kind: 'libraryGroup', groupId })
}

function openPreparedMemberDetail(
  preparedId: string,
  member: { order: number; skillId: string },
) {
  showCustomForm.value = false
  pushDetail({
    kind: 'preparedMember',
    preparedId,
    memberKey: skillGroupMemberKey(member),
    skillId: member.skillId,
  })
}

function onGroupMemberDetail(member: { order: number; skillId: string }) {
  if (detail.value?.kind === 'prepared' && detailPrepared.value) {
    openPreparedMemberDetail(detailPrepared.value.id, member)
    return
  }
  openLibraryDetail(member.skillId, true)
}

const detailSkill = computed((): Skill | null => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'library') return buffStore.findSkill(current.skillId)
  if (current.kind === 'preparedMember' || current.kind === 'flowMember') {
    return buffStore.findSkill(current.skillId)
  }
  if (current.kind === 'libraryGroup') return null
  if (current.kind === 'prepared') {
    const prepared = currentSlot.value.prepared.find((item) => item.id === current.preparedId)
    if (!prepared || isPreparedGroup(prepared)) return null
    return preparedSkill(prepared)
  }
  if (current.kind === 'flow') {
    const entry = currentSlot.value.flow.find((item) => item.id === current.entryId)
    if (!entry) return null
    const prepared = currentSlot.value.prepared.find((item) => item.id === entry.preparedId)
    if (!prepared || isPreparedGroup(prepared)) return null
    return preparedSkill(prepared)
  }
  return null
})

/**
 * 详情弹窗里正在看的流程行（用户 2026-10-26：事件元素移进详情里选，流程行上内容太多）。
 * 只对「流程行」生效：技能组行走技能组详情，成员行的事件元素仍在该弹窗内。
 */
const detailFlowRow = computed((): FlowEntry | null => {
  const current = detail.value
  if (!current) return null
  if (current.kind !== 'flow' && current.kind !== 'flowMember') return null
  return currentSlot.value.flow.find((item) => item.id === current.entryId) ?? null
})

const detailPrepared = computed((): PreparedSkill | null => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'prepared' || current.kind === 'preparedMember') {
    return currentSlot.value.prepared.find((item) => item.id === current.preparedId) ?? null
  }
  if (current.kind === 'flow' || current.kind === 'flowMember') {
    const entry = currentSlot.value.flow.find((item) => item.id === current.entryId)
    if (!entry) return null
    return currentSlot.value.prepared.find((item) => item.id === entry.preparedId) ?? null
  }
  return null
})

const detailGroup = computed((): SkillGroup | null => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'libraryGroup') return buffStore.findSkillGroup(current.groupId)
  if (current.kind === 'prepared' || current.kind === 'flow') {
    const prepared = detailPrepared.value
    return prepared ? preparedGroup(prepared) : null
  }
  return null
})

const detailGroupEditable = computed(() => {
  const group = detailGroup.value
  return Boolean(group && isCustomSkillGroup(group) && detail.value?.kind === 'libraryGroup')
})

const detailGroupMultText = computed(() => {
  const group = detailGroup.value
  if (!group) return ''
  const current = detail.value
  if (current?.kind === 'flow') {
    const entry = currentSlot.value.flow.find((item) => item.id === current.entryId) ?? null
    return groupMultText(group, { entry })
  }
  if (current?.kind === 'prepared' || current?.kind === 'preparedMember') {
    return groupMultText(group, { preparedId: detailPrepared.value?.id ?? null })
  }
  return groupMultText(group)
})

/** 详情成员行倍率/次数用的上下文（库详情无 entry/prepared） */
const detailGroupMultOptions = computed(() => {
  const current = detail.value
  if (!current) return {}
  if (current.kind === 'flow' || current.kind === 'flowMember') {
    const entry = currentSlot.value.flow.find((item) => item.id === current.entryId) ?? null
    return { entry }
  }
  if (
    current.kind === 'prepared' ||
    current.kind === 'preparedMember' ||
    current.kind === 'libraryGroup'
  ) {
    const preparedId = detailPrepared.value?.id ?? null
    return preparedId ? { preparedId } : {}
  }
  return {}
})

const detailTitle = computed(() => {
  if (detail.value?.kind === 'libraryGroup' || (detail.value?.kind === 'prepared' && detailGroup.value)) {
    return detailGroup.value?.name || '技能组详情'
  }
  const current = detail.value
  const skillId = current && 'skillId' in current ? current.skillId : detailPrepared.value?.skillId
  return detailSkill.value?.name
    || (skillId && buffStore.findSkillRecord(skillId)?.name)
    || '招式详情'
})

const detailCanEditDefinition = computed(
  () =>
    (detail.value?.kind === 'library' || detail.value?.kind === 'preparedMember') &&
    detailSkill.value?.source === 'custom',
)

const detailCanEditAgents = computed(() => {
  if (detail.value?.kind === 'preparedMember' || detail.value?.kind === 'flowMember') return true
  // 流程行也放行：提供者配置按行存（准备与流程解耦），不写回准备条目
  if (detail.value?.kind === 'flow') return !detailGroup.value
  return detail.value?.kind === 'prepared' && !detailGroup.value
})

const detailMemberForAgents = computed(() => {
  const current = detail.value
  if (current?.kind !== 'preparedMember' && current?.kind !== 'flowMember') return null
  const group = preparedGroup(detailPrepared.value!)
  if (!group) return null
  return (
    sortSkillGroupMembers(group.members).find(
      (item) => skillGroupMemberKey(item) === current.memberKey,
    ) ?? null
  )
})

const groupDetailAddCandidates = computed(() => {
  const group = detailGroup.value
  if (!group || !detailGroupEditable.value) return [] as Skill[]
  const element = (currentAgent.value?.element ?? '').trim()
  let list = buffStore.availableSkills.filter((item) => {
    // 计算页组只引用本角色可见招式；组私有仅本组；新建只进浏览器缓存
    if (item.agentId && item.agentId !== currentAgentId.value) return false
    if (item.ownerGroupId && item.ownerGroupId !== group.id) return false
    if (!item.agentId) {
      const skillEl = String(item.element ?? '').trim()
      if (skillEl && element && skillEl !== element) return false
    }
    return true
  })
  const q = calcMemberLibraryQuery.value.trim().toLowerCase()
  if (q) {
    list = list.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        damageTypeLabel(item.damageType).toLowerCase().includes(q),
    )
  }
  return list.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
})

const detailCalcKey = computed(() => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'flow') return current.entryId
  if (current.kind === 'flowMember') {
    return `${current.entryId}#${current.memberIndex}:${current.skillId}`
  }
  if (current.kind === 'prepared') return current.preparedId
  if (current.kind === 'preparedMember') {
    const group = preparedGroup(detailPrepared.value!)
    if (!group) return null
    const memberIndex = sortSkillGroupMembers(group.members).findIndex(
      (item) => skillGroupMemberKey(item) === current.memberKey,
    )
    if (memberIndex < 0) return null
    return `${current.preparedId}#preview:${memberIndex}:${current.skillId}`
  }
  if (current.kind === 'library') {
    const prepared = currentSlot.value.prepared.find((item) => item.skillId === current.skillId)
    return prepared?.id ?? current.skillId
  }
  return null
})

/** 详情顶部的组行警告：有流程行按行级生效值，否则按准备条目 */
const detailGroupDualHint = computed(() => {
  const prepared = detailPrepared.value
  if (!prepared || !isPreparedGroup(prepared)) return null
  const entry = detailFlowEntry()
  return entry ? groupDualAgentHintForEntry(entry, prepared) : groupDualAgentHint(prepared)
})

const detailSkipReason = computed(() => {
  const current = detail.value
  if (!current) return null
  if (current.kind === 'flowMember') {
    // 行级覆盖优先（准备与流程解耦后，警告必须按本行生效值判）
    const skill = detailSkill.value
    if (!skill) return missingCloneSourceMessage(current.skillId)
    return dualAgentHintForAgents(skill, detailAgentPowerId.value, detailAgentTriggerId.value)
  }
  if (current.kind === 'flow') {
    const entry = currentSlot.value.flow.find((item) => item.id === current.entryId)
    return entry ? flowSkipReason(entry) : null
  }
  if (current.kind === 'preparedMember') {
    const prepared = detailPrepared.value
    const skill = detailSkill.value
    const member = detailMemberForAgents.value
    if (!skill) return missingCloneSourceMessage(current.skillId)
    if (!prepared || !member) return null
    const agents = memberAgentsFor(prepared, member)
    return dualAgentHintForAgents(skill, agents?.anomalyPowerAgentId, agents?.triggerAgentId)
  }
  const prepared = detailPrepared.value
  const skill = detailSkill.value
  if (prepared && skill) return dualAgentHint(prepared, skill)
  return missingCloneSourceMessage(prepared?.skillId)
})

/** 详情当前生效的强度提供者：行级覆盖 > 准备条目（组内成员取成员配置） */
const detailAgentPowerId = computed(() => {
  const target = detailAgentWriteTarget()
  const prepared = detailPrepared.value
  if (!target || !prepared) return ''
  const member = target.memberKey ? detailMemberForAgents.value : null
  if (member) {
    const entry = detailFlowEntry()
    if (target.scope === 'flow' && entry) {
      const ov = memberOverrideFor(entry, member)
      if (ov?.anomalyPowerAgentId) return ov.anomalyPowerAgentId
    }
    return memberAgentsFor(prepared, member)?.anomalyPowerAgentId ?? ''
  }
  const entry = detailFlowEntry()
  if (target.scope === 'flow' && entry?.anomalyPowerAgentId) return entry.anomalyPowerAgentId
  return prepared.anomalyPowerAgentId ?? ''
})

/** 详情当前生效的异常类触发者：行级覆盖 > 准备条目（组内成员取成员配置） */
const detailAgentTriggerId = computed(() => {
  const target = detailAgentWriteTarget()
  const prepared = detailPrepared.value
  if (!target || !prepared) return ''
  const member = target.memberKey ? detailMemberForAgents.value : null
  if (member) {
    const entry = detailFlowEntry()
    if (target.scope === 'flow' && entry) {
      const ov = memberOverrideFor(entry, member)
      if (ov?.triggerAgentId) return ov.triggerAgentId
    }
    return memberAgentsFor(prepared, member)?.triggerAgentId ?? ''
  }
  const entry = detailFlowEntry()
  if (target.scope === 'flow' && entry?.triggerAgentId) return entry.triggerAgentId
  return prepared.triggerAgentId ?? ''
})

/** 格子、来源和实际角色来自同一正式详情。 */
const detailZoneDisplay = computed(() => {
  if (detail.value?.kind !== 'flow' && detail.value?.kind !== 'flowMember') return []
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

interface ZoneTipState {
  label: string
  value: string
  groups: StatSourceGroup[]
  x: number
  y: number
  transform: string
}

const zoneTip = ref<ZoneTipState | null>(null)
let zoneTipHideTimer: ReturnType<typeof setTimeout> | null = null

function clearZoneTipHideTimer() {
  if (zoneTipHideTimer == null) return
  clearTimeout(zoneTipHideTimer)
  zoneTipHideTimer = null
}

const detailZoneCalc = computed(() => {
  const key = detailCalcKey.value
  if (!key) return null
  return props.resolveCalculationDetail?.(key) ?? null
})

const detailMultiplier = computed(() => {
  if (detail.value?.kind !== 'flow' && detail.value?.kind !== 'flowMember') return null
  const calculation = detailZoneCalc.value
  return calculation ? describeEventSkillMultiplier(calculation) : null
})

/** 多次结算：在计算过程末尾列出「期望 × 次数 = 合计」。
 *  只读已结算的 hit 结果（与结算同一口径），缺结果时不显示，避免为合计触发完整来源解析 */
const detailDamageSummary = computed(() => {
  const current = detail.value
  if (!current || (current.kind !== 'flow' && current.kind !== 'flowMember')) return null
  const key = detailCalcKey.value
  const skill = detailSkill.value
  const entry = detailFlowEntry()
  if (!key || !skill || !entry) return null
  const result = props.hitCalcResults?.[key]
  if (!result) return null
  let count = 0
  if (current.kind === 'flow') {
    count = resolveFlowEntryCount(entry)
  } else {
    const member = detailMemberForAgents.value
    if (!member) return null
    count = resolveFlowMemberCount(entry, member, memberOverrideFor(entry, member))
  }
  return summarizeFlowHit(result, skill, count)
})

function formatDamageNumber(value: number) {
  return Math.round(value).toLocaleString('en-US')
}

function zoneTipGroupLabel(label: string, zoneKey?: string): string {
  return detailZoneDisplay.value.find((row) => row.label === label && row.zoneKey === zoneKey)?.sourceLabel ?? '事件参数'
}

/**
 * 格子内占比填充条（与 FlowZoneCalculation 同一口径）：
 * 倍率 ≥ 1 按「超出 1 的幅度」填充（封顶 100%），< 1 用减益色；伤害行不画条。
 */



function zoneTipGroups(row: SkillCalcZoneRow): StatSourceGroup[] {
  const projected=detailZoneDisplay.value.find(item=>item.label===row.label&&item.zoneKey===row.zoneKey)
  return projected ? [{label:zoneTipGroupLabel(row.label, row.zoneKey),items:[row.label+' '+row.value]},...projected.groups] : []
}

/** 悬停即显示；定位贴着对应格子，并按上下空间自动翻转 */
function windowHeight() { return window.innerHeight }
function showZoneTip(row: SkillCalcZoneRow, event: Event) {
  clearZoneTipHideTimer()
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  const rect = el.getBoundingClientRect()
  const width = props.workspace ? Math.min(400, window.innerWidth - 16) : 400
  const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8)
  const below = props.workspace ? rect.top < window.innerHeight / 2 : rect.top < 260
  zoneTip.value = {
    label: row.label,
    value: row.value,
    groups: zoneTipGroups(row),
    x: left,
    y: below ? rect.bottom + 8 : rect.top - 8,
    transform: below ? 'none' : 'translateY(-100%)',
  }
}

function scheduleZoneTipHide() {
  clearZoneTipHideTimer()
  zoneTipHideTimer = setTimeout(() => {
    zoneTip.value = null
    zoneTipHideTimer = null
  }, 120)
}

function cancelZoneTipHide() {
  clearZoneTipHideTimer()
}

/** 详情实际倍率只读取本次结算；无结算结果时仅展示招式定义。 */
const detailResolvedMultDisplay = computed(() => {
  const skill = detailSkill.value
  const key = detailCalcKey.value
  if (!skill || !key) return null
  if (detailCanEditDefinition.value && detailDraft.damageType !== skill.damageType) return null
  const prepared = detailPrepared.value
  if (prepared?.triggerAgentId) {
    const hint = anomalyTriggerMultHint(skill, prepared.triggerAgentId)
    if (hint) return null
  }
  const result = props.hitCalcResults?.[key]
  if (result) {
    const ratio = pickSkillMultPercentRatio(result, skill.damageType)
    if (ratio != null) return formatSkillMultZoneAsPercent(ratio)
  }
  return null
})

/** 详情里改双代理人：流程视图写本行（行级覆盖），准备视图写准备条目（默认值） */
function setDetailAgent(field: 'anomalyPowerAgentId' | 'triggerAgentId', raw: string) {
  const current = detail.value
  if (!current) return
  const target = detailAgentWriteTarget()
  if (!target) return
  const value = raw || null
  if (target.memberKey) {
    const member = detailMemberForAgents.value
    if (!member) return
    if (target.scope === 'flow' && target.entryId) {
      setMemberOverride(target.entryId, member, { [field]: value })
      return
    }
    setMemberDetailAgent(member, field, raw)
    return
  }
  if (target.scope === 'flow' && target.entryId) {
    const entry = detailFlowEntry()
    if (!entry) return
    if (field === 'anomalyPowerAgentId') entry.anomalyPowerAgentId = value
    else entry.triggerAgentId = value
    return
  }
  const prepared = detailPrepared.value
  if (!prepared || isPreparedGroup(prepared)) return
  updatePrepared(prepared.id, { [field]: value })
}

function memberAgentsFor(prepared: PreparedSkill, member: import('@/types/calculator').SkillGroupMember) {
  return findMemberAgents(prepared.memberAgents, member)
}

function setMemberDetailAgent(
  member: import('@/types/calculator').SkillGroupMember,
  field: 'anomalyPowerAgentId' | 'triggerAgentId',
  raw: string,
) {
  const prepared = detailPrepared.value
  if (!prepared?.skillGroupId) return
  const key = skillGroupMemberKey(member)
  const list = [...(prepared.memberAgents ?? [])]
  const index = list.findIndex((item) => item.memberKey === key)
  const nextRow = {
    memberKey: key,
    skillId: member.skillId,
    anomalyPowerAgentId: index >= 0 ? list[index]!.anomalyPowerAgentId ?? null : null,
    triggerAgentId: index >= 0 ? list[index]!.triggerAgentId ?? null : null,
    [field]: raw || null,
  }
  if (index >= 0) list[index] = { ...list[index]!, ...nextRow }
  else list.push(nextRow)
  updatePrepared(prepared.id, { memberAgents: list })
}

/**
 * 「按提供者拆次数」——把本行次数按异常强度提供者分段。
 *
 * 落盘位置（用户口径 2026-10-06「准备与流程解耦」）：
 * - 准备视图 → 写准备条目（`PreparedSkill` / 其 `memberAgents`），作为**默认值**
 * - 流程视图 → 写**本流程行**（`FlowEntry` / `memberOverrides[]`），只影响这一行
 * 行次数仍是总次数的唯一来源：分段合计不足回落基础提供者，超出的部分按次数截断。
 */
type DetailAgentWriteTarget = {
  /** prepared = 写准备条目（默认值）；flow = 写本流程行（行级覆盖） */
  scope: 'prepared' | 'flow'
  preparedId: string
  entryId?: string
  memberKey?: string
}

function detailAgentWriteTarget(): DetailAgentWriteTarget | null {
  const current = detail.value
  const prepared = detailPrepared.value
  if (!current || !prepared) return null
  if (current.kind === 'preparedMember') {
    if (!detailMemberForAgents.value) return null
    return { scope: 'prepared', preparedId: prepared.id, memberKey: current.memberKey }
  }
  if (current.kind === 'flowMember') {
    if (!detailMemberForAgents.value) return null
    return {
      scope: 'flow',
      preparedId: prepared.id,
      entryId: current.entryId,
      memberKey: current.memberKey,
    }
  }
  if (current.kind === 'flow') {
    if (isPreparedGroup(prepared)) return null
    return { scope: 'flow', preparedId: prepared.id, entryId: current.entryId }
  }
  if (current.kind !== 'prepared') return null
  if (isPreparedGroup(prepared)) return null
  return { scope: 'prepared', preparedId: prepared.id }
}

/** 详情所属的流程行（流程视图才有） */
function detailFlowEntry(): FlowEntry | null {
  const current = detail.value
  if (!current || (current.kind !== 'flow' && current.kind !== 'flowMember')) return null
  return currentSlot.value.flow.find((item) => item.id === current.entryId) ?? null
}

async function addSkillToCustomGroup(skillId: string) {
  const group = detailGroup.value
  if (!group || !detailGroupEditable.value) return
  const skill = buffStore.findSkill(skillId)
  if (!skill) return
  const members = [
    ...group.members,
    {
      skillId,
      order: group.members.length,
      count: 1,
      includeInFlow: true,
    },
  ]
  detailSaveHint.value = ''
  try {
    await buffStore.upsertCustomSkillGroupDoc({
      ...group,
      members: members.map((item, index) => ({ ...item, order: index })),
    })
  } catch (error) {
    detailSaveHint.value = error instanceof Error ? error.message : '更新技能组失败'
    return
  }
  groupAddSkillId.value = ''
}

async function removeMemberFromCustomGroup(index: number) {
  const group = detailGroup.value
  if (!group || !detailGroupEditable.value) return
  const members = group.members
    .filter((_, i) => i !== index)
    .map((item, i) => ({ ...item, order: i }))
  detailSaveHint.value = ''
  try {
    await buffStore.upsertCustomSkillGroupDoc({ ...group, members })
  } catch (error) {
    detailSaveHint.value = error instanceof Error ? error.message : '更新技能组失败'
  }
}

async function moveCustomGroupMember(index: number, delta: number) {
  const group = detailGroup.value
  if (!group || !detailGroupEditable.value) return
  const next = index + delta
  const list = sortSkillGroupMembers(group.members)
  if (next < 0 || next >= list.length) return
  const copy = [...list]
  const row = copy[index]
  if (!row) return
  copy.splice(index, 1)
  copy.splice(next, 0, row)
  detailSaveHint.value = ''
  try {
    await buffStore.upsertCustomSkillGroupDoc({
      ...group,
      members: copy.map((item, i) => ({ ...item, order: i })),
    })
  } catch (error) {
    detailSaveHint.value = error instanceof Error ? error.message : '更新技能组失败'
  }
}

async function patchCustomGroupMember(index: number, patch: Partial<{ count: number }>) {
  const group = detailGroup.value
  if (!group || !detailGroupEditable.value) return
  const members = sortSkillGroupMembers(group.members).map((item, i) =>
    i === index
      ? { ...item, ...patch, includeInFlow: true, order: i }
      : { ...item, includeInFlow: true, order: i },
  )
  detailSaveHint.value = ''
  try {
    await buffStore.upsertCustomSkillGroupDoc({ ...group, members })
  } catch (error) {
    detailSaveHint.value = error instanceof Error ? error.message : '更新技能组失败'
  }
}

function deleteGroupPrivateSkill(skillId: string) {
  const skill = buffStore.findSkill(skillId)
  const group = detailGroup.value
  if (!skill || skill.source !== 'custom' || !group || !detailGroupEditable.value) return
  openConfirm(
    {
      title: '删除组内招式',
      message: `确认删除自建招式「${skill.name}」？会从技能组中移除并删除定义。`,
      confirmText: '删除',
      danger: true,
    },
    async () => {
      detailSaveHint.value = ''
      try {
        await buffStore.removeCustomSkillWithGroupMembership(skillId, group.id)
      } catch (error) {
        detailSaveHint.value = error instanceof Error ? error.message : '删除招式失败'
        return
      }
      if (detail.value?.kind === 'library' && detail.value.skillId === skillId) {
        closeDetail()
      }
    },
  )
}

const deletingGroupIds = reactive(new Set<string>())

function deleteCustomGroup(group: SkillGroup) {
  if (!isCustomSkillGroup(group) || deletingGroupIds.has(group.id)) return
  function blockIfUsed() {
    const used = slots.value.some((slot, index) =>
      slot.prepared.some(item => item.skillGroupId === group.id && preparedIsUsed(item.id, index)),
    )
    if (used) {
      const message = '仍有流程在用这个技能组，请先移除编排引用再删除。'
      libraryWriteHint.value = message
      detailSaveHint.value = message
    }
    return used
  }
  if (blockIfUsed()) return
  const archive = props.flowArchive
  const generation = props.flowGeneration
  openConfirm(
    {
      title: '删除技能组',
      message: `确认删除自建技能组「${group.name}」？组内私有招式也会删除。`,
      confirmText: '删除',
      danger: true,
    },
    async () => {
      if (archive !== props.flowArchive || generation !== props.flowGeneration
        || deletingGroupIds.has(group.id) || blockIfUsed()) return
      deletingGroupIds.add(group.id)
      libraryWriteHint.value = ''
      detailSaveHint.value = ''
      try {
        await buffStore.removeCustomSkillGroupDoc(group.id)
        if (archive !== props.flowArchive) return
        writeSlots(slots.value.map((slot, index) => ({
          ...slot,
          prepared: slot.prepared.filter(item => item.skillGroupId !== group.id || preparedIsUsed(item.id, index)),
        })))
        if (detail.value?.kind === 'libraryGroup' && detail.value.groupId === group.id) {
          detailReturnStack.value = []
          detail.value = null
        }
      } catch (error) {
        if (archive !== props.flowArchive) return
        const message = error instanceof Error ? error.message : '删除技能组失败'
        libraryWriteHint.value = message
        detailSaveHint.value = message
      } finally {
        deletingGroupIds.delete(group.id)
      }
    },
  )
}

function dualAgentHintForAgents(
  skill: Skill,
  anomalyPowerAgentId: string | null | undefined,
  triggerAgentId: string | null | undefined,
): string | null {
  if (!skillNeedsDualAgents(skill.damageType)) return null
  const teamIds = new Set(props.teamSlots.map((slot) => slot.agentId).filter(Boolean))
  if (!anomalyPowerAgentId || !triggerAgentId) {
    return '双代理人未选全，加入流程后不会出伤'
  }
  if (!teamIds.has(anomalyPowerAgentId) || !teamIds.has(triggerAgentId)) {
    return '选定的代理人已不在当前队伍'
  }
  if (skill.damageType === 'turbulence') {
    if (!isTurbulenceWindTrigger(props.agents, triggerAgentId)) {
      return '乱流仅当异常类触发者为风属性角色时才能生效'
    }
  }
  if (skill.damageType === 'radiance') {
    const trigger = props.agents.find((item) => item.id === triggerAgentId)
    if (!isLuminousAgent(trigger)) {
      return '耀变仅当异常类触发者为蕾米埃尔时才能生效'
    }
  }
  return null
}

function dualAgentHint(prepared: PreparedSkill, skill: Skill): string | null {
  return dualAgentHintForAgents(skill, prepared.anomalyPowerAgentId, prepared.triggerAgentId)
}

/** 详情里某个成员生效的双代理人：流程行 → 行级覆盖优先；准备 / 招式库 → 准备条目成员配置 */
function detailMemberAgents(member: import('@/types/calculator').SkillGroupMember): {
  anomalyPowerAgentId: string | null
  triggerAgentId: string | null
} {
  const prepared = detailPrepared.value
  const entry = detailFlowEntry()
  if (entry) {
    const agents = flowMemberAgents(entry, member)
    return {
      anomalyPowerAgentId: agents.anomalyPowerAgentId ?? null,
      triggerAgentId: agents.triggerAgentId ?? null,
    }
  }
  const agents = prepared ? memberAgentsFor(prepared, member) : null
  return {
    anomalyPowerAgentId: agents?.anomalyPowerAgentId ?? null,
    triggerAgentId: agents?.triggerAgentId ?? null,
  }
}

/** 技能组内某成员在当前详情上下文里为什么算不进伤害（成员列表的红字原因） */
function detailMemberSkipReason(
  member: import('@/types/calculator').SkillGroupMember,
): string | null {
  const skill = buffStore.findSkill(member.skillId)
  if (!skill) return missingCloneSourceMessage(member.skillId)
  if (!detailPrepared.value) return null
  const agents = detailMemberAgents(member)
  return dualAgentHintForAgents(skill, agents.anomalyPowerAgentId, agents.triggerAgentId)
}

/** 组行警告（按**本流程行生效值**判：成员行级覆盖优先） */
function groupDualAgentHintForEntry(entry: FlowEntry, prepared: PreparedSkill): string | null {
  const group = preparedGroup(prepared)
  if (!group) return '技能组已从库中删除'
  for (const member of sortSkillGroupMembers(group.members)) {
    const skill = buffStore.findSkill(member.skillId)
    if (!skill || !skillNeedsDualAgents(skill.damageType)) continue
    const agents = flowMemberAgents(entry, member)
    const hint = dualAgentHintForAgents(skill, agents.anomalyPowerAgentId, agents.triggerAgentId)
    if (hint) return hint
  }
  return null
}

function groupDualAgentHint(prepared: PreparedSkill): string | null {
  const group = preparedGroup(prepared)
  if (!group) return '技能组已从库中删除'
  for (const member of sortSkillGroupMembers(group.members)) {
    const skill = buffStore.findSkill(member.skillId)
    if (!skill || !skillNeedsDualAgents(skill.damageType)) continue
    const agents = memberAgentsFor(prepared, member)
    const hint = dualAgentHintForAgents(
      skill,
      agents?.anomalyPowerAgentId,
      agents?.triggerAgentId,
    )
    if (hint) return `「${skill.name}」${hint}`
  }
  return null
}

function preparedSkill(prepared: PreparedSkill): Skill | null {
  const skillId = prepared.skillId?.trim()
  if (!skillId) return null
  return buffStore.findSkill(skillId)
}

function missingCloneSourceMessage(skillId: string | null | undefined): string | null {
  if (!skillId || buffStore.skillRelationState(skillId) !== 'missing') return null
  return buffStore.findSkillRecord(skillId)?.cloneRelationMode === 'follow'
    ? '源招式缺失，暂不可用'
    : null
}

function groupMissingSourceWarning(group: SkillGroup | null): string | null {
  const missing = group?.members.find(member => missingCloneSourceMessage(member.skillId) !== null)
  if (!missing) return null
  const name = buffStore.findSkillRecord(missing.skillId)?.name ?? missing.skillId
  return '「' + name + '」源招式缺失，暂不可用'
}

function preparedGroup(prepared: PreparedSkill): SkillGroup | null {
  const groupId = prepared.skillGroupId?.trim()
  if (!groupId) return null
  return buffStore.findSkillGroup(groupId)
}

/** 组已删除或正在删除时，旧准备项不能继续加入流程 */
function preparedGroupUnavailable(prepared: PreparedSkill): boolean {
  const groupId = prepared.skillGroupId?.trim()
  if (!groupId) return false
  return deletingGroupIds.has(groupId) || !buffStore.findSkillGroup(groupId)
}

function preparedDisplayName(prepared: PreparedSkill): string {
  const alias = prepared.alias?.trim()
  if (alias) return alias
  const group = preparedGroup(prepared)
  if (group) return group.name
  if (prepared.skillGroupId) return '技能组已删除'
  const skill = prepared.skillId ? buffStore.findSkillRecord(prepared.skillId) : null
  if (skill) return skill.name
  if (prepared.skillId) return '招式已删除'
  return '未知'
}

function isPreparedGroup(prepared: PreparedSkill): boolean {
  return Boolean(prepared.skillGroupId?.trim())
}

function slotLabel(slot: TeamSlot, index: number) {
  return teamSlotDisplayLabel(slot, index, props.agents)
}

function addPrepared(skill: Skill) {
  const ownerId = currentAgentId.value
  if (!ownerId || !buffStore.findSkill(skill.id)) return
  const slotIndex = activeSlotIndex.value
  const agents = defaultAnomalyAgents(skill.damageType, ownerId)
  const next = ensureSchemeSlots(slots.value, Math.max(3, props.teamSlots.length))
  const slot = next[slotIndex]
  if (!slot) return
  slot.prepared.push({
    id: newLocalId('prep'),
    skillId: skill.id,
    skillGroupId: null,
    skillSource: skill.source === 'preset' ? 'preset' : 'custom',
    anomalyPowerAgentId: agents.anomalyPowerAgentId,
    triggerAgentId: agents.triggerAgentId,
    extraMods: null,
  })
  writeSlots(next)
  scrollToAppend('prep')
}

function addPreparedGroup(group: SkillGroup) {
  if (deletingGroupIds.has(group.id) || !buffStore.findSkillGroup(group.id)) return
  const ownerId = currentAgentId.value
  if (!ownerId) return
  const next = ensureSchemeSlots(slots.value, Math.max(3, props.teamSlots.length))
  const slot = next[activeSlotIndex.value]
  if (!slot) return
  slot.prepared.push({
    id: newLocalId('prep'),
    skillId: null,
    skillGroupId: group.id,
    skillSource: 'preset',
    anomalyPowerAgentId: null,
    triggerAgentId: null,
    memberAgents: buildDefaultMemberAgents(group, ownerId, (id) => buffStore.findSkill(id)),
    extraMods: null,
  })
  writeSlots(next)
  scrollToAppend('prep')
}

function addFilteredToPrepared() {
  const ownerId = currentAgentId.value
  if (!ownerId) return
  const existingIds = new Set(
    currentSlot.value.prepared.map((item) => item.skillId).filter(Boolean) as string[],
  )
  const next = ensureSchemeSlots(slots.value, Math.max(3, props.teamSlots.length))
  const slot = next[activeSlotIndex.value]
  if (!slot) return
  for (const skill of librarySkills.value) {
    if (existingIds.has(skill.id)) continue
    existingIds.add(skill.id)
    const agents = defaultAnomalyAgents(skill.damageType, ownerId)
    slot.prepared.push({
      id: newLocalId('prep'),
      skillId: skill.id,
      skillGroupId: null,
      skillSource: skill.source === 'preset' ? 'preset' : 'custom',
      anomalyPowerAgentId: agents.anomalyPowerAgentId,
      triggerAgentId: agents.triggerAgentId,
      extraMods: null,
    })
  }
  writeSlots(next)
  scrollToAppend('prep')
}

function removePrepared(preparedId: string) {
  if (preparedIsUsed(preparedId)) {
    preparationNotice.value = '这条准备招式仍被流程引用，请先从编排中移除。'
    return
  }
  preparationNotice.value = ''
  const next = ensureSchemeSlots(slots.value)
  const slot = next[activeSlotIndex.value]!
  slot.prepared = slot.prepared.filter((item) => item.id !== preparedId)
  slots.value = next
}

function updatePrepared(preparedId: string, patch: Partial<PreparedSkill>) {
  const next = ensureSchemeSlots(slots.value)
  const slot = next[activeSlotIndex.value]!
  const index = slot.prepared.findIndex((item) => item.id === preparedId)
  if (index < 0) return
  slot.prepared[index] = { ...slot.prepared[index]!, ...patch }
  slots.value = next
}

/** 本方案内的显示名称覆盖：留空恢复原名；允许同名招式并存 */
function getActiveSlot(): SchemeSlot | undefined {
  return slots.value[activeSlotIndex.value]
}

function addToFlow(prepared: PreparedSkill) {
  if (prepared.skillGroupId && preparedGroupUnavailable(prepared)) return
  const ownerId = currentAgentId.value
  if (!ownerId) return
  const slot = getActiveSlot()
  if (!slot) return
  slot.flow.push({
    id: newLocalId('flow'),
    ownerAgentId: ownerId,
    preparedId: prepared.id,
    count: 1,
    // 新增流程行默认非失衡（失衡由用户按需勾选；2026-11-09 口径）
    staggerPhase: 'normal',
    critMode: 'expected',
  })
  scrollToAppend('flow')
}

function updateFlow(entryId: string, patch: Partial<FlowEntry>) {
  const entry = getActiveSlot()?.flow.find((item) => item.id === entryId)
  if (!entry) return
  Object.assign(entry, patch)
}


function setFlowElement(entryId: string, value: unknown) {
  const entry = getActiveSlot()?.flow.find(item => item.id === entryId)
  if (!entry) return
  const element = normalizeEventElement(value)
  if (element) entry.elementOverride = element
  else delete entry.elementOverride
}

function setMemberElement(entryId: string, member: { order: number; skillId: string; count: number }, value: unknown) {
  setMemberOverride(entryId, member, { elementOverride: normalizeEventElement(value) ?? null })
}

function eventElementLabel(entry: FlowEntry, member?: { order: number; skillId: string }) {
  if (!member && flowIsGroup(entry)) return entry.elementOverride ? `整组：${entry.elementOverride}` : '整组：自动'
  const memberIndex = member ? sortSkillGroupMembers(flowGroup(entry)?.members ?? []).findIndex(item => skillGroupMemberKey(item) === skillGroupMemberKey(member)) : -1
  const key = member ? `${entry.id}#${memberIndex}:${member.skillId}` : entry.id
  const hit = props.hits?.find(item => item.id === key)
  const element = hit ? resolveEventElement(hit, props.agents) : undefined
  const own = member ? memberOverrideFor(entry, member)?.elementOverride : entry.elementOverride
  const origin = own ? '手动' : member && entry.elementOverride ? '继承整组' : '自动'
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
  const seamY = (i: number) => {
    if (i <= 0) return cards[0]!.getBoundingClientRect().top
    if (i >= n) return cards[n - 1]!.getBoundingClientRect().bottom
    const prev = cards[i - 1]!.getBoundingClientRect()
    const next = cards[i]!.getBoundingClientRect()
    return (prev.bottom + next.top) / 2
  }
  let best = 0
  let bestDist = Infinity
  for (let i = 0; i <= n; i += 1) {
    const dist = Math.abs(clientY - seamY(i))
    if (dist < bestDist) {
      bestDist = dist
      best = i
    }
  }
  return best
}

function nearestSeamIndex(clientY: number): number | null {
  return nearestSeamIndexInList(flowListEl.value, clientY)
}

function onFlowDragStart(entryId: string, event: DragEvent) {
  if (!flowDragEnabled.value || isFlowDragIgnoreTarget(event)) {
    event.preventDefault()
    return
  }
  event.dataTransfer?.setData('text/plain', entryId)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  hoveredFlowCardLink.value = null
  flowDraggingId.value = entryId
}

function onFlowSortDragOver(event: DragEvent) {
  if (!flowDragEnabled.value || !flowDraggingId.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const index = nearestSeamIndex(event.clientY)
  if (index == null) return
  flowDropIndex.value = index
}

function onFlowSortDrop(event: DragEvent) {
  if (!flowDragEnabled.value || !flowDraggingId.value) return
  event.preventDefault()
  const index = nearestSeamIndex(event.clientY) ?? flowDropIndex.value
  if (index != null) reorderFlowToIndex(flowDraggingId.value, index)
  flowDraggingId.value = null
  flowDropIndex.value = null
}

function onFlowDragEnd() {
  flowDraggingId.value = null
  flowDropIndex.value = null
}

function onPrepDragStart(preparedId: string, event: DragEvent) {
  if (!prepDragEnabled.value || (!props.workspace && modalTab.value !== 'prep') || isFlowDragIgnoreTarget(event)) {
    event.preventDefault()
    return
  }
  event.dataTransfer?.setData('text/plain', preparedId)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  prepDraggingId.value = preparedId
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
  const prepared = currentSlot.value.prepared.find((item) => item.id === entry.preparedId)
  if (!prepared) return '准备阶段里找不到这条招式'
  if (isPreparedGroup(prepared)) {
    if (!preparedGroup(prepared)) return '技能组已从库中删除'
    return groupDualAgentHintForEntry(entry, prepared)
  }
  const hit = props.hits?.find((item) => item.id === entry.id)
  if (!hit) {
    if (!preparedSkill(prepared)) return missingCloneSourceMessage(prepared.skillId) ?? '招式已从库中删除'
    return null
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
  /** 本方案显示名（仅准备/流程条目） */
  alias: '',
})
const detailSaveHint = ref('')

watch(
  () => {
    if (!detailSkill.value) return ''
    const preparedId = detailPrepared.value?.id ?? ''
    return `${detail.value?.kind}:${detailSkill.value.id}:${preparedId}`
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
  const ownerGroupId = customFormOwnerGroupId.value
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
    ownerGroupId: ownerGroupId || null,
    note: customDraft.note.trim() || undefined,
  }
  try {
    if (ownerGroupId) {
      await buffStore.upsertCustomSkillWithGroupMembership(skill, ownerGroupId)
    } else {
      await buffStore.upsertCustomSkillDoc(skill)
    }
  } catch (error) {
    customSaveHint.value = error instanceof Error ? error.message : '保存招式失败'
    return
  }
  if (!ownerGroupId) addPrepared(skill)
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
  customFormOwnerGroupId.value = null
  // 组内新建：回到组详情
  const prev = detailReturnStack.value.pop()
  detail.value = prev ?? null
}

function syncPreparedAgentsForSkill(skillId: string, damageType: SkillDamageType) {
  const next = ensureSchemeSlots(slots.value)
  let changed = false
  next.forEach((slot, index) => {
    const ownerId = props.teamSlots[index]?.agentId
    if (!ownerId) return
    const defaults = defaultAnomalyAgents(damageType, ownerId)
    const needsDual = skillNeedsDualAgents(damageType)
    for (const item of slot.prepared) {
      if (item.skillId !== skillId) continue
      if (!needsDual) {
        if (item.anomalyPowerAgentId || item.triggerAgentId) {
          item.anomalyPowerAgentId = null
          item.triggerAgentId = null
          changed = true
        }
        continue
      }
      if (!item.anomalyPowerAgentId && !item.triggerAgentId) {
        item.anomalyPowerAgentId = defaults.anomalyPowerAgentId
        item.triggerAgentId = defaults.triggerAgentId
        changed = true
      }
    }
  })
  if (changed) slots.value = next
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
  if (prepared && (prepared.alias ?? '') !== (alias || null)) {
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
  syncPreparedAgentsForSkill(skill.id, detailDraft.damageType)
  detailDraft.intrinsicMultipliers = intrinsicMultipliers
  detailSaveHint.value = '已保存'
}

/** 已保存方案的引用只读查询（IDB 侧按 slots[].prepared[].skillId），等读完再提示 */
async function skillRefPlaces(skillId: string): Promise<{ inCurrent: boolean; inSaved: boolean }> {
  const inCurrent = (props.allFlowSlots ?? slots.value).some((slot) =>
    slot.prepared.some((item) => item.skillId === skillId),
  )
  const references = await findSchemeSkillReferences(skillId)
  return { inCurrent, inSaved: references.length > 0 }
}

async function deleteCustomSkill(skill: Skill) {
  if (skill.source !== 'custom') return
  let places: { inCurrent: boolean; inSaved: boolean }
  try {
    places = await skillRefPlaces(skill.id)
  } catch (error) {
    // 读取失败保留招式数据，不改动引用；只报错
    libraryWriteHint.value = `读取方案引用失败：${error instanceof Error ? error.message : String(error)}`
    return
  }
  const { inCurrent, inSaved } = places
  let message = `删除自定义招式「${skill.name}」？`
  if (inCurrent && inSaved) {
    message = `「${skill.name}」还在当前方案的流程里，也有已保存的方案在用。删除后那些条目会显示招式已删除且不出伤。确定删除？`
  } else if (inCurrent) {
    message = `「${skill.name}」还在当前方案的流程里。删除后那些条目会显示招式已删除且不出伤。确定删除？`
  } else if (inSaved) {
    message = `「${skill.name}」仍被已保存的方案使用。删除后那些条目会显示招式已删除且不出伤。确定删除？`
  }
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

function flowPrepared(entry: FlowEntry): PreparedSkill | null {
  return currentSlot.value.prepared.find((item) => item.id === entry.preparedId) ?? null
}

function flowSkill(entry: FlowEntry): Skill | null {
  const prepared = flowPrepared(entry)
  return prepared ? preparedSkill(prepared) : null
}

function flowGroup(entry: FlowEntry): SkillGroup | null {
  const prepared = flowPrepared(entry)
  return prepared ? preparedGroup(prepared) : null
}

function flowSkillName(entry: FlowEntry): string {
  const prepared = flowPrepared(entry)
  if (!prepared) return '未知招式'
  return preparedDisplayName(prepared)
}

function flowIsGroup(entry: FlowEntry): boolean {
  return Boolean(flowPrepared(entry)?.skillGroupId?.trim())
}

const tuningFlowEntry = computed(() => {
  const id = flowGroupTuneId.value
  if (!id) return null
  return currentSlot.value.flow.find((item) => item.id === id) ?? null
})

const tuningGroup = computed(() => {
  const entry = tuningFlowEntry.value
  return entry ? flowGroup(entry) : null
})

/**
 * 技能组详情（流程行）标题上的「第几项」：同一个技能组可以放很多次进流程，只有组名看不出调的是哪一条。
 * 序号与流程列表左侧的编号同一套（`index + 1`）。
 */
const tuningFlowRowIndex = computed(() => {
  const entry = tuningFlowEntry.value
  if (!entry) return 0
  return currentSlot.value.flow.findIndex((item) => item.id === entry.id) + 1
})

/** 技能组详情（流程行）里这一段自己的例外条数（层数 / 转模覆盖也算，否则改完看不出是哪一段） */
function memberExceptionCount(entry: FlowEntry, member: { order: number; skillId: string }) {
  return flowBuffOverrideExceptionCount(
    memberOverrideFor(entry, member)?.buffOverrides ?? null,
  )
}

function openFlowGroupTune(entryId: string) {
  flowGroupTuneId.value = entryId
}

/**
 * 流程行「详情」的唯一入口（用户 2026-10-22：按钮一律叫「详情」、一律排最左）：
 * - 技能组行 → 技能组详情（本行每段的次数 / 失衡 / 增益例外）
 * - 普通招式行 → 招式详情
 */
function openFlowRowDetail(entry: FlowEntry) {
  if (flowIsGroup(entry)) openFlowGroupTune(entry.id)
  else openFlowDetail(entry.id)
}

function closeFlowGroupTune() {
  flowGroupTuneId.value = null
}


/** 技能组详情（流程行）里看招式详情：叠在其上，关闭后仍回该弹窗；带上流程段 id 以便展示计算过程 */
function openTuneMemberDetail(
  member: { order: number; skillId: string },
  memberIndex: number,
) {
  const entryId = flowGroupTuneId.value
  if (!entryId || !buffStore.findSkill(member.skillId)) return
  openDetailRoot({
    kind: 'flowMember',
    entryId,
    memberIndex,
    skillId: member.skillId,
    memberKey: skillGroupMemberKey(member),
  })
}

function memberOverrideFor(entry: FlowEntry, member: { order: number; skillId: string }) {
  return findMemberOverride(entry.memberOverrides, member as import('@/types/calculator').SkillGroupMember)
}

/** 技能组详情（流程行）展示次数：覆盖优先，否则组定义默认 */
function memberTuneCount(
  entry: FlowEntry,
  member: { order: number; skillId: string; count: number },
) {
  const ov = memberOverrideFor(entry, member)
  if (ov?.count != null && Number.isFinite(Number(ov.count))) return Math.max(0, Number(ov.count))
  return Math.max(0, Number(member.count) || 0)
}

/** 流程行生效的提供者配置（行级优先，缺省继承准备条目）——胶囊 / 提示展示用 */
function flowRowAgents(entry: FlowEntry, prepared: PreparedSkill): Partial<PreparedSkill> {
  return {
    anomalyPowerAgentId: entry.anomalyPowerAgentId?.trim() || prepared.anomalyPowerAgentId || null,
    triggerAgentId: entry.triggerAgentId?.trim() || prepared.triggerAgentId || null,
  }
}

/** 组内成员在流程行里生效的提供者配置（行级成员覆盖优先） */
function flowMemberAgents(
  entry: FlowEntry,
  member: import('@/types/calculator').SkillGroupMember,
): Partial<PreparedSkill> {
  const prepared = flowPrepared(entry)
  const ma = prepared ? memberAgentsFor(prepared, member) : null
  const ov = memberOverrideFor(entry, member)
  return {
    anomalyPowerAgentId: ov?.anomalyPowerAgentId?.trim() || ma?.anomalyPowerAgentId || null,
    triggerAgentId: ov?.triggerAgentId?.trim() || ma?.triggerAgentId || null,
  }
}

/** 技能组详情（流程行）展示失衡：覆盖优先，否则继承整组流程行 */
function memberTuneStagger(
  entry: FlowEntry,
  member: { order: number; skillId: string },
) {
  const ov = memberOverrideFor(entry, member)
  if (ov?.staggerPhase === 'stagger' || ov?.staggerPhase === 'normal') {
    return ov.staggerPhase === 'stagger'
  }
  return entry.staggerPhase === 'stagger'
}

function setMemberOverride(
  entryId: string,
  member: { order: number; skillId: string; count: number },
  patch: Partial<Omit<FlowGroupMemberOverride, 'memberKey' | 'skillId'>>,
) {
  const entry = getActiveSlot()?.flow.find((item) => item.id === entryId)
  if (!entry) return
  const key = skillGroupMemberKey(member)
  const list = [...(entry.memberOverrides ?? [])]
  const index = list.findIndex((item) => item.memberKey === key)
  const prev = index >= 0 ? list[index] : undefined
  const base: FlowGroupMemberOverride = {
    memberKey: key,
    skillId: member.skillId,
    ...prev,
    count: prev?.count ?? null,
    staggerPhase: prev?.staggerPhase ?? null,
    // 技能组详情（流程行）不再提供暴击覆盖
    critMode: null,
    anomalyPowerAgentId: prev?.anomalyPowerAgentId ?? null,
    triggerAgentId: prev?.triggerAgentId ?? null,
    ...patch,
  }
  if (!normalizeEventElement(base.elementOverride)) delete base.elementOverride
  if (patch.count === null) base.count = null
  if (patch.staggerPhase === null) base.staggerPhase = null
  if (patch.anomalyPowerAgentId === null) base.anomalyPowerAgentId = null
  if (patch.triggerAgentId === null) base.triggerAgentId = null
  // 成员例外的空条目判据：次数 / 失衡 / 两个代理人 + 例外本身是否为空（同一份判据）
  const empty =
    !base.elementOverride &&
    base.count == null &&
    base.staggerPhase == null &&
    !base.anomalyPowerAgentId &&
    !base.triggerAgentId &&
    isFlowBuffOverrideEmpty(base.buffOverrides)
  if (index >= 0) {
    if (empty) list.splice(index, 1)
    else list[index] = base
  } else if (!empty) {
    list.push(base)
  }
  entry.memberOverrides = list.length ? list : null
}

function clearMemberOverride(entryId: string, member: { order: number; skillId: string }) {
  const entry = getActiveSlot()?.flow.find((item) => item.id === entryId)
  if (!entry?.memberOverrides?.length) return
  const key = skillGroupMemberKey(member)
  entry.memberOverrides = entry.memberOverrides.filter((item) => item.memberKey !== key)
  if (!entry.memberOverrides.length) entry.memberOverrides = null
}

watch(expanded, (open) => {
  if (!open) {
    detail.value = null
    detailReturnStack.value = []
    showCustomForm.value = false
    showCustomGroupForm.value = false
    customFormOwnerGroupId.value = null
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
        !flowDraggingId.value && !prepDraggingId.value &&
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
  const selection = resolveBuffSelectionForSlot(props.multiBuffSelection ?? null, activeSlotIndex.value)
  const entries = new Map(currentSlot.value.flow.map(entry => [entry.id, entry]))
  const items = props.buffEffects ?? []
  return {
    rows: flowBuffTableRows.value, columns: flowBuffTableColumns.value, states: flowBuffTableStates.value,
    entries, effects: new Map(items.map(item => [item.effect.id, item])),
    enabled: new Set(items.filter(item => isEffectEnabled(item.effect, selection)).map(item => item.effect.id)),
    editable: props.flowEditable !== false && !props.flowSwitching,
    cellText: flowBuffCellText, cellNote: flowBuffCellNote,
    parameters(row, effectId) {
      const override = effectiveRowOverride(entries.get(row.entryId), row.memberKey)
      return props.convertResolveInputs?.(activeSlotIndex.value, override, row.key).configurationParameters[effectId]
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
  return [
    {
      mode: 'config' as const,
      label: '角色配置面板',
      enabled: availability?.config?.enabled ?? true,
      reason: availability?.config?.reason ?? null,
      detail: availability?.config?.detail ?? null,
      help: '用「代理人 → 导入」里录入的激活面板',
    },
    {
      mode: 'allocation' as const,
      label: '词条分析 · 最优分配',
      enabled: availability?.allocation?.enabled ?? false,
      reason: availability?.allocation?.reason ?? null,
      detail: availability?.allocation?.detail ?? null,
      help: '用求解出的词条数叠加在基准面板上',
    },
    {
      mode: 'sweep' as const,
      label: '词条分析 · 当前点击柱',
      enabled: availability?.sweep?.enabled ?? false,
      reason: availability?.sweep?.reason ?? null,
      detail: availability?.sweep?.detail ?? null,
      help: '用柱图上当前点击那根柱的词条数叠加',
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

function formatPanelStat(key: keyof PanelStats, value: number | null): string {
  if (value == null) return '未知'
  if (
    key === 'hp' ||
    key === 'atk' ||
    key === 'def' ||
    key === 'pen' ||
    key === 'mastery' ||
    key === 'anomalyControl'
  ) {
    return Math.round(value).toLocaleString('en-US')
  }
  return formatCalcDecimal(value, 2)
}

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
  if (mode === 'config') return props.configPanelPreview ?? null
  const option = showcaseDisplayOption.value
  if (!option || showcaseUnavailableReason.value) return null
  return { external: option.mainExternal, final: option.finalPanel }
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
      const height = list.querySelector('[data-row="flow"],[data-row="blank"]')?.getBoundingClientRect().height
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
const preparedGroups = computed(() => new Set(currentSlot.value.prepared.map(p => p.skillGroupId)))
const references = computed(() => {
  const counts = new Map<string, number>()
  for (const { preparedId } of currentSlot.value.flow) counts.set(preparedId, (counts.get(preparedId) ?? 0) + 1)
  return counts
})
const staggered = computed(() => currentSlot.value.flow.filter(item => item.staggerPhase === 'stagger').length)

// 与统计页共用已结算的正式流程，排除准备区的预览值。
const flowAnalysis = computed(() => buildSkillFlowDamageAnalysis({
  slotCount: props.teamSlots.length, slots: slots.value, hits: props.hits, hitDamages: props.hitDamages,
}))
const teamDamageText = computed(() =>
  props.invalidSkillTypes?.length || props.flowSwitching ? '—' : formatDamage(flowAnalysis.value.total),
)
const rowDamageLabel = computed(() => damageMode.value === 'single' ? '单次伤害' : '本行伤害')
const shortDamage = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })

function flowDamageDisplay(entry: FlowEntry) {
  const total = sumHitDamagesForEntry(props.hitDamages, entry.id)
  const damage = formatDamage(total ?? undefined)
  if (!props.workspace || damageMode.value === 'hidden') return { damage }
  // 行总伤已含次数。技能组的“一次”保留各成员在组内的次数。
  const count = resolveFlowEntryCount(entry)
  const available = total != null && damage !== '' && count > 0 && !props.flowSwitching && !props.invalidSkillTypes?.length
  const amount = available ? total / (damageMode.value === 'single' ? count : 1) : undefined
  const text = formatDamage(amount) || '—'
  const short = amount != null && amount >= 10000 ? shortDamage.format(amount) : text
  return { damage, rowDamage: { text, short, title: rowDamageLabel.value + '　' + text } }
}

const sortTarget = ref<{ id: string; name: string; size: number; index: number; list: 'flow' | 'prep' } | null>(null)
const sortPosition = ref(1)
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
  if (target.index !== pos) {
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
    if (props.workspace.section !== 'flow') closeFlowGroupTune()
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
          text="从招式库加入当前角色的准备招式，再排进流程。异常类必须选定双代理人才能出伤；换掉队伍角色后不会自动改成新人。"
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
              v-for="field in EXTERNAL_PREVIEW_FIELDS"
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
              '选中流程后，点击准备招式旁的加号即可编排。点招式名看详情。',
              '右侧每屏可选 12、16 或 20 行。窗口高度不足时，优先保证按钮可操作。',
              '专注编排临时收起编队栏和导航，按 Esc 退出。两种视图分别记住行数。',
              '切换角色使用顶部编队栏。异常类的双代理人不会随换人自动更新。'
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
                  <b>{{ librarySkills.length + libraryGroups.length }}</b>
                  <FlowPopover class="af-circle af-right" label="新建招式或技能组">
                    <template #trigger><ArcadeIcon name="plus" /></template>
                    <template #default="{ close }">
                      <button type="button" @click="close(); openCustomForm()">新建招式</button>
                      <button type="button" @click="close(); openCustomGroupForm()">新建技能组</button>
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
                    <button type="button" class="mini-btn" @click="openCustomGroupForm">
                      新建技能组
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
                <li v-if="libraryGroups.length" class="list-section-label">技能组 <b v-if="workspace">{{ libraryGroups.length }}</b></li>
                <SkillFlowCard
                  v-for="group in libraryGroups"
                  :key="`g-${group.id}`"
                  :name="group.name"
                  :type-icon="flowTypeIcon('group')"
                  :arcade="workspace ? 'library' : undefined"
                  :context="group.members.length + ' 段' + (isCustomSkillGroup(group) ? ' · 自建' : '') + (preparedGroups.has(group.id) ? ' · 已准备' : '')"
                  @open-detail="openLibraryGroupDetail(group.id)"
                  :note="group.note?.trim() || ''"
                  :pop-mult="groupMultText(group)"
                  pop-mult-label="总倍率"
                  dtype="技能组"
                  dtype-kind="direct"
                >
                  <template #actions>
                    <button
                      v-if="!workspace"
                      type="button"
                      class="mini-btn"
                      @click.stop="openLibraryGroupDetail(group.id)"
                    >
                      详情
                    </button>
                    <button
                      type="button"
                      class="mini-btn add-prepared-btn"
                      :class="{ 'af-again': workspace && preparedGroups.has(group.id) }"
                      :disabled="deletingGroupIds.has(group.id)"
                      @click.stop="addPreparedGroup(group)"
                    >
                      {{ workspace && preparedGroups.has(group.id) ? '再加' : '加入' }}
                    </button>
                    <button
                      v-if="isCustomSkillGroup(group)"
                      type="button"
                      class="mini-btn danger"
                      :disabled="deletingGroupIds.has(group.id)"
                      @click.stop="deleteCustomGroup(group)"
                    >
                      删除
                    </button>
                  </template>
                </SkillFlowCard>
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
                  :context="[skill.source === 'custom' ? '自建' : '', preparedSkillIds.has(skill.id) ? '已准备' : ''].filter(Boolean).join(' · ')"
                  @open-detail="openLibraryDetail(skill.id)"
                  :note="displaySkillNote(skill)"
                  :pop-mult="libraryMultText(skill)"
                  :pop-mult-label="skillMultLabel(libraryMultKey(skill))"
                  :pop-mult-source="skillMultSourceText(skill, libraryMultKey(skill))"
                  :warn="libraryMultWarn(skill)"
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
                      :class="{ 'af-again': workspace && preparedSkillIds.has(skill.id) }"
                      @click.stop="addPrepared(skill)"
                    >
                      {{ workspace && preparedSkillIds.has(skill.id) ? '再加' : '加入' }}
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
                <li v-if="!librarySkills.length && !libraryGroups.length" class="list-empty">
                  {{ libraryEmptyText }}
                </li>
                <li v-else-if="!librarySkills.length" class="list-empty">当前筛选没有招式。</li>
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
                    <InfoTip label="准备招式说明" :text="'同一方案的所有流程共用。' + preparedColHint" />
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
                <template v-for="(prepared, preparedIndex) in currentSlot.prepared" :key="prepared.id">
                  <li
                    v-if="(workspace || modalTab === 'prep') && prepDragEnabled"
                    class="sf-insert-slot"
                    :class="{ 'is-active': prepInsertIndex === preparedIndex }"
                    aria-hidden="true"
                  />
                  <SkillFlowCard
                    v-if="isPreparedGroup(prepared)"
                    v-bind="flowCardBindings(prepared.id)"
                    :name="preparedDisplayName(prepared)"
                    :type-icon="flowTypeIcon('group')"
                    :arcade="workspace ? 'prepared' : undefined"
                    :reference-count="references.get(prepared.id)"
                    :context="(preparedGroup(prepared)?.members.length ?? 0) + ' 段'"
                    @open-detail="openPreparedDetail(prepared.id)"
                    @position="choosePosition(prepared.id, preparedDisplayName(prepared), 'prep')"
                    :note="preparedGroup(prepared)?.note?.trim() || ''"
                    :pop-mult="
                      preparedGroup(prepared)
                        ? groupMultText(preparedGroup(prepared)!, { preparedId: prepared.id })
                        : ''
                    "
                    pop-mult-label="总倍率"
                    dtype="技能组"
                    dtype-kind="direct"
                    :warn="groupMissingSourceWarning(preparedGroup(prepared))"
                    :skip="Boolean(groupDualAgentHint(prepared))"
                    :skip-reason="groupDualAgentHint(prepared)"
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
                        :disabled="preparedGroupUnavailable(prepared)"
                        :aria-label="workspace ? '加入流程 ' + preparedDisplayName(prepared) : undefined"
                        @click="addToFlow(prepared)"
                      >
                        <template v-if="workspace"><ArcadeIcon name="plus" :size="14" /><span>{{ flowPreparedIds.has(prepared.id) ? '再加' : '加入' }}</span></template>
                        <template v-else>{{ flowPreparedIds.has(prepared.id) ? '再加一条' : '加入流程' }}</template>
                      </button>
                    </template>
                  </SkillFlowCard>
                  <SkillFlowCard
                    v-else-if="preparedSkill(prepared)"
                    v-bind="flowCardBindings(prepared.id)"
                    :name="preparedDisplayName(prepared)"
                    :type-icon="flowTypeIcon(preparedSkill(prepared))"
                    :preserve-name="!!prepared.alias || preparedSkill(prepared)?.source === 'custom'"
                    :arcade="workspace ? 'prepared' : undefined"
                    :reference-count="references.get(prepared.id)"
                    @open-detail="openPreparedDetail(prepared.id)"
                    @position="choosePosition(prepared.id, preparedDisplayName(prepared), 'prep')"
                    :note="displaySkillNote(preparedSkill(prepared)!)"
                    :pop-mult="skillMultText(preparedSkill(prepared)!, prepared.id)"
                    :pop-mult-label="skillMultLabel(prepared.id)"
                    :pop-mult-source="skillMultSourceText(preparedSkill(prepared)!, prepared.id)"
                    :warn="cardTriggerWarn(preparedSkill(prepared)!, prepared.id)"
                    :dtype="damageTypeLabel(preparedSkill(prepared)!.damageType)"
                    :dtype-kind="dtypeKind(preparedSkill(prepared)!.damageType)"
                    :stypes="skillStypeLabels(preparedSkill(prepared)!)"
                    :agent-pair="agentPairText(prepared, preparedSkill(prepared)!)"
                    :agent-title="agentPairTitle(prepared, preparedSkill(prepared)!)"
                    :skip="Boolean(dualAgentHint(prepared, preparedSkill(prepared)!))"
                    :skip-reason="dualAgentHint(prepared, preparedSkill(prepared)!)"
                    :damage="
                      dualAgentHint(prepared, preparedSkill(prepared)!)
                        ? ''
                        : damageForFlow(prepared.id)
                    "
                    :row-draggable="(workspace || modalTab === 'prep') && prepDragEnabled"
                    :dragging="prepDraggingId === prepared.id"
                    @select-agents="openPreparedDetail(prepared.id)"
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
                        :disabled="preparedGroupUnavailable(prepared)"
                        :aria-label="workspace ? '加入流程 ' + preparedDisplayName(prepared) : undefined"
                        @click="addToFlow(prepared)"
                      >
                        <template v-if="workspace"><ArcadeIcon name="plus" :size="14" /><span>{{ flowPreparedIds.has(prepared.id) ? '再加' : '加入' }}</span></template>
                        <template v-else>{{ flowPreparedIds.has(prepared.id) ? '再加一条' : '加入流程' }}</template>
                      </button>
                    </template>
                  </SkillFlowCard>
                  <SkillFlowCard
                    v-else
                    v-bind="flowCardBindings(prepared.id)"
                    :name="missingCloneSourceMessage(prepared.skillId) ? preparedDisplayName(prepared) : '招式已删除'"
                    :arcade="workspace ? 'prepared' : undefined"
                    :reference-count="references.get(prepared.id)"
                    :can-open="false"
                    @position="choosePosition(prepared.id, preparedDisplayName(prepared), 'prep')"
                    skip
                    :skip-reason="missingCloneSourceMessage(prepared.skillId)"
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
                      ? '还没有准备招式。'
                      : '先在准备阶段加入招式，才能排进流程。'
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
              <template v-if="workspace">
                <header class="af-head">
                  <i><ArcadeIcon name="flow" /></i><h3>流程编排</h3><b>{{ currentSlot.flow.length }}</b>
                  <InfoTip label="流程编排说明" :items="[
                    flowDensityHint,
                    '点击名称查看详情或设置事件元素。拖动序号排序，点击序号指定位置。',
                    '空白行加在末尾，可独立拖动，点击留白写备注。空白行不占招式编号。',
                    '列表设置中可切换行伤害。单次指执行一次招式或整组，按次数显示本行合计。',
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
              </template>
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
              <ul
                ref="flowListEl"
                class="sf-list sf-list--flow"
                @dragover="onFlowSortDragOver"
                @drop="onFlowSortDrop"
              >
                <template v-for="({ id, entry, blank, ordinal }, index) in sequence" :key="id">
                  <li
                    class="sf-insert-slot"
                    :class="{ 'is-active': flowInsertIndex === index }"
                    aria-hidden="true"
                  />
                  <FlowBlankLine v-if="blank" :model-value="blank.note" :draggable="flowDragEnabled"
                    :dragging="flowDraggingId === id" @update:model-value="editBlank(id, $event)"
                    @position="choosePosition(id, blank.note || '空白行', 'flow')" @remove="removeBlank(id)"
                    @dragstart="onFlowDragStart(id, $event)" @dragend="onFlowDragEnd" />
                  <SkillFlowCard v-else-if="entry"
                    v-bind="{ ...flowCardBindings(entry.preparedId, id), ...flowDamageDisplay(entry) }"
                    :index="ordinal"
                    :name="flowSkillName(entry)"
                    :preserve-name="!!flowPrepared(entry)?.alias || flowSkill(entry)?.source === 'custom'"
                    :type-icon="flowTypeIcon(flowIsGroup(entry) ? 'group' : flowSkill(entry))"
                    :arcade="workspace ? 'flow' : undefined"
                    :context="flowIsGroup(entry) && flowGroup(entry) ? flowGroup(entry)!.members.length + ' 段' : undefined"
                    @open-detail="openFlowRowDetail(entry)"
                    @position="choosePosition(id, flowSkillName(entry), 'flow')"
                    compact
                    :note="
                      flowIsGroup(entry)
                        ? flowGroup(entry)?.note?.trim() || ''
                        : flowSkill(entry)
                          ? displaySkillNote(flowSkill(entry)!)
                          : ''
                    "
                    :pop-mult="
                      flowIsGroup(entry) && flowGroup(entry)
                        ? groupMultText(flowGroup(entry)!, { entry })
                        : flowSkill(entry)
                          ? skillMultText(flowSkill(entry)!, id)
                          : ''
                    "
                    :pop-mult-label="flowIsGroup(entry) ? '总倍率' : skillMultLabel(id)"
                    :pop-mult-source="!flowIsGroup(entry) && flowSkill(entry) ? skillMultSourceText(flowSkill(entry)!, id) : undefined"
                    :warn="
                      flowIsGroup(entry)
                        ? groupMissingSourceWarning(flowGroup(entry))
                        : flowSkill(entry)
                          ? cardTriggerWarn(flowSkill(entry)!, id)
                          : null
                    "
                    :count="entry.count"
                    :stagger="entry.staggerPhase === 'stagger'"
                    :dtype="
                      flowIsGroup(entry)
                        ? '技能组'
                        : flowSkill(entry)
                          ? damageTypeLabel(flowSkill(entry)!.damageType)
                          : ''
                    "
                    :dtype-kind="
                      flowIsGroup(entry)
                        ? 'direct'
                        : flowSkill(entry)
                          ? dtypeKind(flowSkill(entry)!.damageType)
                          : 'direct'
                    "
                    :agent-pair="
                      !flowIsGroup(entry) && flowSkill(entry) && flowPrepared(entry)
                        ? agentPairText(
                            { ...flowPrepared(entry)!, ...flowRowAgents(entry, flowPrepared(entry)!) },
                            flowSkill(entry)!,
                          )
                        : ''
                    "
                    :agent-title="
                      !flowIsGroup(entry) && flowSkill(entry) && flowPrepared(entry)
                        ? agentPairTitle(
                            { ...flowPrepared(entry)!, ...flowRowAgents(entry, flowPrepared(entry)!) },
                            flowSkill(entry)!,
                          )
                        : ''
                    "
                    :agents-clickable="false"
                    :row-draggable="flowDragEnabled"
                    :dragging="flowDraggingId === id"
                    :skip="Boolean(flowSkipReason(entry))"
                    :skip-reason="flowSkipReason(entry)"
                    @update:count="updateFlow(id, { count: $event })"
                    @update:stagger="
                      updateFlow(id, { staggerPhase: $event ? 'stagger' : 'normal' })
                    "
                    @dragstart="onFlowDragStart(id, $event)"
                    @dragend="onFlowDragEnd"
                  >
                    <template #actions>
                      <!-- 顺序统一（用户 2026-10-22）：详情一律最左，其次增益，危险操作最右 -->
                      <button
                        v-if="!workspace"
                        type="button"
                        class="mini-btn"
                        draggable="false"
                        @click="openFlowRowDetail(entry)"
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
                  aria-hidden="true"
                />
                <li v-if="!sequence.length" class="list-empty">
                  {{ workspace ? '从「准备招式」中加入第一条。' : '还没有流程条目。从左侧把准备招式加进来。' }}
                </li>
              </ul>
              <footer v-if="workspace" class="af-foot">
                <FlowListRange :key="sequence[0]?.id" :list="flowListEl" :ordinals="ordinals" :total="currentSlot.flow.length" />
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
              :global-stacks-for="globalStacksFor"
              :global-convert-input="globalConvertInput"
              :parent-override="buffOverrideParent"
              :row-key="buffOverrideRowKey"
              :slot-index="activeSlotIndex"
              :convert-resolve-inputs="convertResolveInputs"
              :skill-talent-levels-by-agent="skillTalentLevelsByAgent"
              :team-slots="teamSlots"
              :inherited-disabled-count="buffOverrideInheritedDisabledCount"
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
          <section v-if="invalidSkillTypes?.length" class="flow-type-error" role="alert">
            <strong>当前流程的总伤、对比和词条分析不可用</strong>
            <p v-for="issue in invalidSkillTypes" :key="issue">{{ issue }}</p>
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
          {{ sortTarget.list === 'flow' && sequence.length !== currentSlot.flow.length ? '行（含空白行）' : '项' }}
        </label>
        <button type="submit" class="arc-btn arc-primary">移动</button>
      </form>
    </ArcadeLayer>
    <SkillFlowDialog v-if="tuningFlowEntry && tuningGroup" :arcade="!!workspace"
      :label="'技能组详情 · ' + tuningGroup.name" @close="closeFlowGroupTune">
        <div class="skill-detail-panel group-tune-panel" :role="workspace ? undefined : 'dialog'" :aria-modal="workspace ? undefined : true">
          <header class="skill-detail-head">
            <i v-if="workspace"><ArcadeIcon name="flow" /></i>
            <h3>
              技能组详情 · {{ tuningGroup.name }}
              <span v-if="tuningFlowRowIndex" class="muted">
                （流程第 {{ tuningFlowRowIndex }} 项）
              </span>
            </h3>
            <InfoTip v-if="workspace" label="组调整说明" :items="[
              '整组设置适用于所有未单独调整的段。',
              '点招式名看详情。每段可单独调整次数、失衡和事件元素。',
              '重置后沿用组定义次数、整组失衡及事件元素。'
            ]" />
            <button type="button" class="close-btn" :autofocus="!!workspace" aria-label="关闭" @click="closeFlowGroupTune">
              ×
            </button>
          </header>
          <div class="skill-detail-body">
            <div v-if="workspace" class="af-group-controls">
              <span>整组</span>
              <FlowCount :count="tuningFlowEntry.count" :stagger="tuningFlowEntry.staggerPhase === 'stagger'" :label="tuningGroup.name"
                @count="updateFlow(tuningFlowEntry!.id, { count: $event })"
                @stagger="updateFlow(tuningFlowEntry!.id, { staggerPhase: $event ? 'stagger' : 'normal' })" />
              <label class="sf-event-element">事件元素
                <select :value="tuningFlowEntry.elementOverride ?? ''" @change="setFlowElement(tuningFlowEntry!.id, ($event.target as HTMLSelectElement).value)">
                  <option value="">自动</option>
                  <option v-for="element in AGENT_ELEMENTS" :key="element" :value="element">{{ element }}</option>
                </select>
              </label>
            </div>
            <p v-if="tuningGroup.note?.trim()" class="group-note-banner">
              {{ tuningGroup.note.trim() }}
            </p>
            <p class="group-total-mult">
              组内总倍率
              <strong>{{
                groupMultText(tuningGroup, { entry: tuningFlowEntry }) || '—'
              }}</strong>
              <span class="muted">（各段倍率×次数之和）</span>
            </p>

            <InfoTip v-if="!workspace"
              label="组调整说明"
              text="与流程里普通招式相同：可改本段次数、失衡与事件元素。留空/重置则继承组定义次数、整组失衡与整组元素。"
            />
            <ul class="sf-list group-tune-list">
              <SkillFlowCard
                v-for="(member, memberIndex) in sortSkillGroupMembers(tuningGroup.members)"
                :key="skillGroupMemberKey(member)"
                :index="memberIndex + 1"
                :name="buffStore.findSkillRecord(member.skillId)?.name ?? member.skillId"
                :type-icon="flowTypeIcon(buffStore.findSkill(member.skillId))"
                :arcade="workspace ? 'member' : undefined"
                :can-open="!!buffStore.findSkill(member.skillId)"
                @open-detail="openTuneMemberDetail(member, memberIndex)"
                :note="displaySkillNote(buffStore.findSkill(member.skillId))"
                :mult="
                  buffStore.findSkill(member.skillId)
                    ? groupMemberMultText(
                        buffStore.findSkill(member.skillId),
                        member,
                        memberIndex,
                        { entry: tuningFlowEntry! },
                      )
                    : ''
                "
                :warn="
                  !buffStore.findSkill(member.skillId)
                    ? missingCloneSourceMessage(member.skillId) ?? '已删除'
                    : tuningFlowEntry && flowPrepared(tuningFlowEntry)
                      ? cardTriggerWarnForMember(
                          buffStore.findSkill(member.skillId)!,
                          flowPrepared(tuningFlowEntry)!,
                          member,
                          tuningFlowEntry,
                        )
                      : null
                "
                :count="memberTuneCount(tuningFlowEntry!, member)"
                :stagger="memberTuneStagger(tuningFlowEntry!, member)"
                :dtype="
                  buffStore.findSkill(member.skillId)
                    ? damageTypeLabel(buffStore.findSkill(member.skillId)!.damageType)
                    : '—'
                "
                :dtype-kind="
                  buffStore.findSkill(member.skillId)
                    ? dtypeKind(buffStore.findSkill(member.skillId)!.damageType)
                    : 'direct'
                "
                :stypes="
                  buffStore.findSkill(member.skillId)
                    ? skillStypeLabels(buffStore.findSkill(member.skillId)!)
                    : []
                "
                :agent-pair="
                  tuningFlowEntry &&
                  flowPrepared(tuningFlowEntry) &&
                  buffStore.findSkill(member.skillId)
                    ? agentPairText(
                        {
                          ...flowPrepared(tuningFlowEntry)!,
                          ...flowMemberAgents(tuningFlowEntry!, member),
                        },
                        buffStore.findSkill(member.skillId)!,
                      )
                    : ''
                "
                :agent-title="
                  tuningFlowEntry &&
                  flowPrepared(tuningFlowEntry) &&
                  buffStore.findSkill(member.skillId)
                    ? agentPairTitle(
                        {
                          ...flowPrepared(tuningFlowEntry)!,
                          ...flowMemberAgents(tuningFlowEntry!, member),
                        },
                        buffStore.findSkill(member.skillId)!,
                      )
                    : ''
                "
                :damage="
                  damageForFlow(`${tuningFlowEntry!.id}#${memberIndex}:${member.skillId}`)
                "
                @select-agents="openTuneMemberDetail(member, memberIndex)"
                @update:count="
                  setMemberOverride(tuningFlowEntry!.id, member, {
                    count: $event,
                  })
                "
                @update:stagger="
                  setMemberOverride(tuningFlowEntry!.id, member, {
                    staggerPhase: $event ? 'stagger' : 'normal',
                  })
                "
              >
                <template #parameters>
                  <label class="sf-event-element">事件元素
                    <select :value="memberOverrideFor(tuningFlowEntry!, member)?.elementOverride ?? ''" @change="setMemberElement(tuningFlowEntry!.id, member, ($event.target as HTMLSelectElement).value)">
                      <option value="">继承整组</option>
                      <option v-for="element in AGENT_ELEMENTS" :key="element" :value="element">{{ element }}</option>
                    </select>
                    <span>{{ eventElementLabel(tuningFlowEntry!, member) }}</span>
                  </label>
                </template>
                <template #actions>
                  <button
                    v-if="!workspace"
                    type="button"
                    class="mini-btn"
                    :disabled="!buffStore.findSkill(member.skillId)"
                    @click="openTuneMemberDetail(member, memberIndex)"
                  >
                    详情
                  </button>
                  <button
                    type="button"
                    class="mini-btn"
                    :title="
                      memberExceptionCount(tuningFlowEntry!, member)
                        ? `这一段有 ${memberExceptionCount(tuningFlowEntry!, member)} 条例外`
                        : '本段增益例外（缺省继承整组 / 全局）'
                    "
                    @click="openBuffOverride(tuningFlowEntry!.id, skillGroupMemberKey(member))"
                  >
                    增益<span
                      v-if="memberExceptionCount(tuningFlowEntry!, member)"
                      style="margin-left: 0.25rem; color: #ffd479"
                      >{{ memberExceptionCount(tuningFlowEntry!, member) }}</span
                    >
                  </button>
                  <button
                    type="button"
                    class="mini-btn"
                    @click="clearMemberOverride(tuningFlowEntry!.id, member)"
                  >
                    重置
                  </button>
                </template>
              </SkillFlowCard>
              <li v-if="!tuningGroup.members.length" class="list-empty">技能组暂无成员。</li>
            </ul>
          </div>
          <div v-if="workspace" class="skill-detail-foot">
            <button class="mini-btn" type="button" @click="openBuffOverride(tuningFlowEntry.id)">整组增益</button>
            <button class="primary-btn" type="button" @click="closeFlowGroupTune">完成</button>
          </div>
        </div>
    </SkillFlowDialog>

    <SkillFlowDialog v-if="detail" :arcade="!!workspace" :label="detailTitle" @close="closeDetail">
          <div class="skill-detail-panel" :role="workspace ? undefined : 'dialog'" :aria-modal="workspace ? undefined : true" :aria-label="detailTitle">
            <header class="skill-detail-head">
              <i v-if="workspace"><ArcadeIcon :name="detailGroup ? 'flow' : 'book'" /></i>
              <h3>
                {{ detailGroup ? '技能组详情' : '招式详情' }} · {{ detailTitle }}
              </h3>
              <button type="button" class="close-btn" aria-label="关闭详情" @click="closeDetail">×</button>
            </header>
            <div v-if="detailGroup" class="skill-detail-body">
              <p v-if="detailGroup.note?.trim()" class="group-note-banner">
                {{ detailGroup.note.trim() }}
              </p>
              <p class="group-total-mult">
                组内总倍率
                <strong>{{ detailGroupMultText || '—' }}</strong>
                <span class="muted">（各段倍率×次数之和）</span>
              </p>
              <p class="col-desc">
                <template v-if="workspace">{{ detailGroupEditable ? '从普通招式中添加成员，点「详情」配置。组内新建招式仅保存在本机。' : '点击招式名查看详情，关闭后回到本组。' }}</template>
                <template v-else>组内招式与普通招式相同。点「详情」查看/配置；关闭招式详情会回到本组。自建组新建招式只缓存在本机。</template>
              </p>
              <p v-if="detailGroupDualHint" class="warn-hint">{{ detailGroupDualHint }}</p>
              <p v-if="detailSaveHint" class="warn-hint foot-hint" role="alert">
                {{ detailSaveHint }}
              </p>

              <div v-if="detailGroupEditable" class="calc-member-picker">
                <section class="calc-member-col">
                  <header class="calc-member-col-head">
                    <h4>普通招式</h4>
                    <input
                      v-model="calcMemberLibraryQuery"
                      class="field-input"
                      type="search"
                      placeholder="搜索招式名"
                    />
                    <button type="button" class="mini-btn" @click="openCustomForm(detailGroup.id)">
                      组内新建
                    </button>
                  </header>
                  <ul class="calc-member-list">
                    <li
                      v-for="sk in groupDetailAddCandidates"
                      :key="sk.id"
                      class="calc-member-card"
                    >
                      <div class="calc-member-main">
                        <strong :title="sk.name">
                          <FlowSkillEmblem v-if="workspace" :icon="skillTypeIcon(sk)" />{{ sk.name }}
                        </strong>
                        <span class="muted">
                          {{ damageTypeLabel(sk.damageType)
                          }}{{ sk.ownerGroupId ? ' · 组内私有' : ''
                          }}{{ sk.source === 'custom' ? ' · 自建' : '' }}
                        </span>
                      </div>
                      <div class="calc-member-actions">
                        <button type="button" class="mini-btn" @click="addSkillToCustomGroup(sk.id)">
                          {{ calcGroupMemberIds.has(sk.id) ? '再加一条' : '加入' }}
                        </button>
                        <button
                          v-if="sk.source === 'custom' && sk.ownerGroupId === detailGroup.id"
                          type="button"
                          class="mini-btn danger"
                          @click="deleteGroupPrivateSkill(sk.id)"
                        >
                          删除
                        </button>
                      </div>
                    </li>
                    <li v-if="!groupDetailAddCandidates.length" class="list-empty">
                      {{
                        calcMemberLibraryQuery.trim()
                          ? '当前筛选没有可加入的招式。'
                          : '没有可加入的招式。'
                      }}
                    </li>
                  </ul>
                </section>
                <section class="calc-member-col">
                  <header class="calc-member-col-head">
                    <h4>技能组内（{{ detailGroup.members.length }}）</h4>
                    <p class="muted">调次数与顺序。</p>
                  </header>
                  <ul class="calc-member-list">
                    <li
                      v-for="(member, memberIndex) in sortSkillGroupMembers(detailGroup.members)"
                      :key="skillGroupMemberKey(member)"
                      class="calc-member-card calc-member-card--in"
                    >
                      <div class="calc-member-main">
                        <strong
                          class="calc-member-name"
                          :title="buffStore.findSkillRecord(member.skillId)?.name ?? member.skillId"
                        >
                          <FlowSkillEmblem v-if="workspace" :icon="skillTypeIcon(buffStore.findSkill(member.skillId))" />{{ memberIndex + 1 }}.
                          {{ buffStore.findSkillRecord(member.skillId)?.name ?? member.skillId }}
                        </strong>
                        <span v-if="missingCloneSourceMessage(member.skillId)" class="warn-hint">
                          {{ missingCloneSourceMessage(member.skillId) }}
                        </span>
                        <label class="calc-member-count">
                          次数
                          <input
                            class="field-input narrow"
                            type="number"
                            min="0"
                            step="1"
                            :value="member.count"
                            @change="
                              patchCustomGroupMember(memberIndex, {
                                count: Number(($event.target as HTMLInputElement).value) || 0,
                              })
                            "
                          />
                        </label>
                      </div>
                      <div class="calc-member-actions">
                        <button
                          type="button"
                          class="mini-btn"
                          :disabled="!buffStore.findSkill(member.skillId)"
                          @click="onGroupMemberDetail(member)"
                        >
                          详情
                        </button>
                        <button
                          type="button"
                          class="order-btn"
                          :disabled="memberIndex === 0"
                          @click="moveCustomGroupMember(memberIndex, -1)"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          class="order-btn"
                          :disabled="memberIndex === detailGroup.members.length - 1"
                          @click="moveCustomGroupMember(memberIndex, 1)"
                        >
                          ▼
                        </button>
                        <button
                          type="button"
                          class="mini-btn danger"
                          aria-label="移除成员"
                          @click="removeMemberFromCustomGroup(memberIndex)"
                        >
                          {{ workspace ? '×' : '移除' }}
                        </button>
                        <button
                          v-if="
                            buffStore.findSkill(member.skillId)?.source === 'custom' &&
                            buffStore.findSkill(member.skillId)?.ownerGroupId === detailGroup.id
                          "
                          type="button"
                          class="mini-btn danger"
                          @click="deleteGroupPrivateSkill(member.skillId)"
                        >
                          删除招式
                        </button>
                      </div>
                    </li>
                    <li v-if="!detailGroup.members.length" class="list-empty">
                      {{ workspace ? '还没有成员。从普通招式中加入。' : '还没有成员。从左侧加入。' }}
                    </li>
                  </ul>
                </section>
              </div>

              <ul v-else class="sf-list group-member-list">
                <SkillFlowCard
                  v-for="(member, memberIndex) in sortSkillGroupMembers(detailGroup.members)"
                  :key="skillGroupMemberKey(member)"
                  :index="memberIndex + 1"
                  :name="buffStore.findSkillRecord(member.skillId)?.name ?? member.skillId"
                  :type-icon="flowTypeIcon(buffStore.findSkill(member.skillId))"
                  :arcade="workspace ? 'member' : undefined"
                  :can-open="!!buffStore.findSkill(member.skillId)"
                  @open-detail="onGroupMemberDetail(member)"
                  :note="displaySkillNote(buffStore.findSkill(member.skillId))"
                  :mult="
                    buffStore.findSkill(member.skillId)
                      ? groupMemberMultText(
                          buffStore.findSkill(member.skillId),
                          member,
                          memberIndex,
                          detailGroupMultOptions,
                        )
                      : ''
                  "
                  :warn="
                    buffStore.findSkill(member.skillId)
                      ? detailPrepared
                        ? cardTriggerWarnForMember(
                            buffStore.findSkill(member.skillId)!,
                            detailPrepared,
                            member,
                            detailFlowEntry(),
                          )
                        : libraryMultWarn(buffStore.findSkill(member.skillId)!)
                      : missingCloneSourceMessage(member.skillId) ?? '已删除'
                  "
                  :count="
                    detailGroupMultOptions.entry
                      ? memberTuneCount(detailGroupMultOptions.entry, member)
                      : member.count
                  "
                  count-readonly
                  :dtype="
                    buffStore.findSkill(member.skillId)
                      ? damageTypeLabel(buffStore.findSkill(member.skillId)!.damageType)
                      : '—'
                  "
                  :dtype-kind="
                    buffStore.findSkill(member.skillId)
                      ? dtypeKind(buffStore.findSkill(member.skillId)!.damageType)
                      : 'direct'
                  "
                  :stypes="
                    buffStore.findSkill(member.skillId)
                      ? skillStypeLabels(buffStore.findSkill(member.skillId)!)
                      : []
                  "
                  :agent-pair="
                    detailPrepared && buffStore.findSkill(member.skillId)
                      ? agentPairText(
                          { ...detailPrepared, ...detailMemberAgents(member) },
                          buffStore.findSkill(member.skillId)!,
                        )
                      : ''
                  "
                  :skip="Boolean(detailMemberSkipReason(member))"
                  :skip-reason="detailMemberSkipReason(member)"
                >
                  <template #actions>
                    <button
                      v-if="!workspace"
                      type="button"
                      class="mini-btn"
                      :disabled="!buffStore.findSkill(member.skillId)"
                      @click="onGroupMemberDetail(member)"
                    >
                      详情
                    </button>
                  </template>
                </SkillFlowCard>
                <li v-if="!detailGroup.members.length" class="list-empty">组内还没有成员。</li>
              </ul>
            </div>
            <div v-else-if="detailSkill" class="skill-detail-body">
              <!-- 事件元素：用户 2026-10-26 移到详情里选，流程行上不再占位 -->
              <div v-if="detailFlowRow && !flowIsGroup(detailFlowRow)" class="detail-element-row">
                <span class="detail-element-label">事件元素</span>
                <select
                  class="detail-element-select"
                  :value="detailFlowRow.elementOverride ?? ''"
                  @change="
                    setFlowElement(detailFlowRow!.id, ($event.target as HTMLSelectElement).value)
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
              <template v-if="detailPrepared && skillNeedsDualAgents(detailSkill.damageType)">
                <p class="detail-section-title">双代理人</p>
                <div class="agent-row">
                  <label>
                    <span>异常强度提供者</span>
                    <select
                      v-if="detailCanEditAgents"
                      :value="detailAgentPowerId"
                      @change="
                        setDetailAgent(
                          'anomalyPowerAgentId',
                          ($event.target as HTMLSelectElement).value,
                        )
                      "
                    >
                      <option value="">未选</option>
                      <option v-for="agent in teamAgentOptions" :key="agent.id" :value="agent.id">
                        {{ agent.name }}
                      </option>
                    </select>
                    <input
                      v-else
                      :value="agentFullName(detailAgentPowerId) || '未选'"
                      type="text"
                      readonly
                      tabindex="-1"
                    />
                  </label>
                  <label>
                    <span>异常类触发者</span>
                    <select
                      v-if="detailCanEditAgents"
                      :value="detailAgentTriggerId"
                      @change="
                        setDetailAgent(
                          'triggerAgentId',
                          ($event.target as HTMLSelectElement).value,
                        )
                      "
                    >
                      <option value="">未选</option>
                      <option v-for="agent in teamAgentOptions" :key="agent.id" :value="agent.id">
                        {{ agent.name }}
                      </option>
                    </select>
                    <input
                      v-else
                      :value="agentFullName(detailAgentTriggerId) || '未选'"
                      type="text"
                      readonly
                      tabindex="-1"
                    />
                  </label>
                </div>
                <p v-if="!workspace && detailSkipReason" class="warn-hint">
                  {{ detailSkipReason }}
                </p>
              </template>
              <p
                v-else-if="detail.kind === 'library' && skillNeedsDualAgents(detailSkill.damageType)"
                class="empty-hint"
              >
                加入准备后，异常类可在详情里按次数配异常强度提供者。
              </p>
              <p
                v-if="
                  detail.kind === 'prepared' ||
                  detail.kind === 'preparedMember' ||
                  detail.kind === 'flowMember'
                "
                class="empty-hint"
              >
                {{
                  skillNeedsDualAgents(detailSkill.damageType)
                    ? '招式定义（倍率/类型）请到招式库里改；显示名称可在上方单独设置（仅本方案）。这里还可改双代理人与本机备注。'
                    : '招式定义请到招式库里改；显示名称可在上方单独设置（仅本方案）。备注可在此本机修改。'
                }}
              </p>
              <p v-else-if="detail.kind === 'flow'" class="empty-hint">
                次数和失衡在流程行改。招式定义请回招式库。备注可在此本机修改。
              </p>

              <label v-if="detailPrepared" class="detail-alias">
                <span>显示名称（仅本方案）</span>
                <input
                  v-model="detailDraft.alias"
                  type="text"
                  maxlength="40"
                  placeholder="留空则用招式 / 技能组原名"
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
                  detail.kind === 'flow' || detail.kind === 'flowMember'
                    ? '还没有这段的结算结果。确认已加入流程并完成计算。'
                    : '还没有结算结果。直伤预览在准备行；异常类要先加入准备并选双代理人。计算过程在流程详情里看。'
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
                  class="zone-tip stat-value-tip"
                  :style="{
                    left: `${zoneTip.x}px`,
                    maxHeight: workspace ? (zoneTip.transform === 'none' ? Math.max(90, windowHeight() - zoneTip.y - 10) : zoneTip.y - 10) + 'px' : undefined,
                    top: `${zoneTip.y}px`,
                    transform: zoneTip.transform,
                  }"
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
              v-else-if="!detailSkill && !detailGroup"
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
              <h3>{{ customFormOwnerGroupId ? '组内新建招式' : '新建招式' }}</h3>
              <button type="button" class="close-btn" aria-label="关闭" @click="closeCustomForm">×</button>
            </header>
            <div class="skill-detail-body">
              <SkillDefinitionForm :model-value="customDraft" />
            </div>
            <div class="skill-detail-foot">
              <button type="button" class="primary-btn save-action" @click="saveCustomSkill">
                {{ customFormOwnerGroupId ? '保存并加入技能组' : '保存并加入准备' }}
              </button>
              <p v-if="customSaveHint" class="warn-hint foot-hint">{{ customSaveHint }}</p>
            </div>
          </div>
    </SkillFlowDialog>

    <SkillFlowDialog v-if="showCustomGroupForm" :arcade="!!workspace" label="新建技能组" @close="closeCustomGroupForm">
          <div class="skill-detail-panel" :role="workspace ? undefined : 'dialog'" :aria-modal="workspace ? undefined : true" aria-label="新建技能组">
            <header class="skill-detail-head">
              <i v-if="workspace"><ArcadeIcon name="plus" /></i>
              <h3>新建技能组</h3>
              <button type="button" class="close-btn" aria-label="关闭" @click="closeCustomGroupForm">×</button>
            </header>
            <div class="skill-detail-body">
              <label class="field-block">
                <span>名称</span>
                <input v-model="customGroupName" class="field-input" type="text" placeholder="技能组名称" />
              </label>
              <p class="empty-hint">创建后可在详情里添加招式，或用「新建招式」做组内招式。</p>
            </div>
            <div class="skill-detail-foot">
              <button type="button" class="primary-btn save-action" @click="saveCustomGroup">
                创建技能组
              </button>
              <p v-if="customGroupHint" class="warn-hint foot-hint">{{ customGroupHint }}</p>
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

.order-btn {
  width: 1.6rem;
  height: 1.25rem;
  line-height: 1;
  border: 1px solid #3a4a31;
  border-radius: 5px;
  background: #161a20;
  color: #d8e8c8;
  font-size: 0.7rem;
  cursor: pointer;
  text-align: center;
  padding: 0;
}
.order-btn:hover:not(:disabled) {
  border-color: #c9a55c;
}
.order-btn:disabled {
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
.group-tune-panel {
  width: min(920px, 96vw);
}
.group-tune-list {
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.group-note-banner {
  margin: 0;
  padding: 0.55rem 0.7rem;
  border: 1px solid #c9a55c;
  border-radius: 8px;
  background: transparent;
  color: #e8edf5;
  font-size: 0.86rem;
  font-weight: 600;
  line-height: 1.45;
}
.group-total-mult {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: 0.55rem;
  font-size: 0.82rem;
  color: #9aa3b0;
}
.group-total-mult strong {
  font-size: 1.05rem;
  font-weight: 800;
  color: #e8edf5;
  font-variant-numeric: tabular-nums;
}
.muted {
  color: #8b919c;
  font-size: 0.75rem;
}
.group-member-detail {
  border: 1px solid #2d323a;
  border-radius: 10px;
  padding: 0.75rem 0.85rem;
  display: grid;
  gap: 0.55rem;
  background: #0f1217;
}
.group-member-detail-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem 0.75rem;
}
.group-member-detail-head strong {
  font-size: 0.95rem;
}
.group-edit-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  align-items: center;
}
.group-edit-bar .field-input {
  flex: 1 1 12rem;
  min-width: 0;
}
.group-member-list {
  margin: 0;
  padding: 0;
}
.calc-member-picker {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.75rem;
  min-height: 280px;
}
.calc-member-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid #2a3038;
  border-radius: 10px;
  background: #12161d;
  overflow: hidden;
}
.calc-member-col-head {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.65rem 0.7rem;
  border-bottom: 1px solid #2a3038;
  background: #161a22;
}
.calc-member-col-head h4 {
  margin: 0;
  font-size: 0.88rem;
  color: #e8edf5;
}
.calc-member-list {
  list-style: none;
  margin: 0;
  padding: 0.55rem;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  overflow: auto;
  max-height: min(48vh, 420px);
}
.calc-member-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.45rem;
  padding: 0.5rem 0.55rem;
  border: 1px solid #2a3038;
  border-radius: 8px;
  background: #0f1217;
}
.calc-member-card--in {
  flex-direction: row;
  align-items: center;
  flex-wrap: nowrap;
  min-height: 2.15rem;
  padding: 0.28rem 0.45rem;
}
.calc-member-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 0.45rem;
}
.calc-member-main strong,
.calc-member-name {
  display: inline-block;
  flex: 0 0 13em;
  width: 13em;
  min-width: 13em;
  max-width: 13em;
  font-size: 0.86rem;
  font-weight: 600;
  color: #e8edf5;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}
.calc-member-count {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 0.28rem;
  font-size: 0.78rem;
  color: #9aa3b0;
  white-space: nowrap;
}
.calc-member-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem 0.7rem;
  align-items: center;
  font-size: 0.78rem;
  color: #9aa3b0;
}
.calc-member-controls .narrow,
.calc-member-count .narrow {
  width: 2.75rem;
  min-height: 1.55rem;
  padding: 0.12rem 0.28rem;
  font-size: 0.78rem;
  line-height: 1.2;
}
.calc-member-actions {
  display: flex;
  flex-wrap: nowrap;
  gap: 0.3rem;
  flex-shrink: 0;
  align-items: center;
}
.calc-member-card--in .calc-member-actions {
  width: auto;
  justify-content: flex-end;
  padding-top: 0;
  border-top: none;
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
:global([data-theme='light']) .calc-member-col {
  border-color: #d7dde6;
  background: #f7f8fb;
}
:global([data-theme='light']) .calc-member-col-head {
  border-color: #e4e8ef;
  background: #fff;
}
:global([data-theme='light']) .calc-member-col-head h4,
:global([data-theme='light']) .calc-member-main strong,
:global([data-theme='light']) .calc-member-name {
  color: #2b3038;
}
:global([data-theme='light']) .calc-member-count {
  color: #5a6575;
}
:global([data-theme='light']) .calc-member-card {
  border-color: #d7dde6;
  background: #fff;
}
@media (max-width: 720px) {
  .calc-member-picker {
    grid-template-columns: minmax(0, 1fr);
  }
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
:global([data-theme='light']) .group-member-detail,
:global([data-theme='light']) .zone-display-item {
  background: #f7f8fb;
  border-color: #d7dde6;
  color: #2b3038;
}
:global([data-theme='light']) .warn-hint {
  color: #b54747;
}
:global([data-theme='light']) .group-note-banner {
  border-color: #9a7318;
  background: transparent;
  color: #1a1f27;
  font-weight: 700;
}
:global([data-theme='light']) .group-total-mult {
  color: #3a4250;
}
:global([data-theme='light']) .group-total-mult strong {
  color: #12161d;
}
:global([data-theme='light']) .group-total-mult .muted {
  color: #5a6575;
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
:global([data-theme='light']) .order-btn {
  border-color: #cfd6e0;
  background: #fff;
  color: #3a4250;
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
:global([data-theme='light']) .calc-member-controls {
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

<style scoped>
.sf-event-element { display: inline-flex; align-items: center; gap: 0.3rem; flex-wrap: wrap; font-size: 0.78rem; }
/* 明暗两套都自己给底色：弹窗 Teleport 到 body，--calc-input-bg 只在
   .calculator-page.theme-light 下定义，取不到会变成无底色。 */
.sf-event-element select { color: inherit; background: #0f1217; border: 1px solid #2d323a; border-radius: 5px; padding: 0.15rem 0.3rem; }
:global([data-theme='light']) .sf-event-element select { background: #ffffff; border-color: #d5dae3; color: #1c212a; }
.sf-event-element span { opacity: 0.75; }
</style>
