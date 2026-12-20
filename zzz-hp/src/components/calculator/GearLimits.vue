<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AffixAttributeLimit } from '@/utils/affixAttributeLimits'
import type { AffixRollLimit, RollLimitEditorState } from '@/utils/affixRollLimits'
import AttributeLimitEditor from './AttributeLimitEditor.vue'
import RollLimitEditor from './RollLimitEditor.vue'
import GearDisclosure from './GearDisclosure.vue'
import SolverLimitBadge from '@/components/calculator/SolverLimitBadge.vue'

const props = defineProps<{
  modelValue: readonly AffixAttributeLimit[]
  rollEditor?: RollLimitEditorState
  stale?: boolean
  agentName?: string
  fields: { key: string; label: string }[]
  disabled?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [rules: AffixAttributeLimit[]]
  'update:rollLimits': [rules: AffixRollLimit[]]
}>()
const selectedTab = ref<'panel' | 'count'>()
const missingPanel = ref(false)
const draftIssue = ref<string>()
const countIssue = computed(() => draftIssue.value ?? props.rollEditor?.issue)
const completionIssue = computed(() => {
  if (missingPanel.value && countIssue.value) {
    return countIssue.value === '请填写词条档数' ? '请填写属性限值和词条档数' : '属性限值未填。' + countIssue.value
  }
  if (missingPanel.value) return '请填写属性限值'
  return countIssue.value
})
const showCounts = computed(() => selectedTab.value ? selectedTab.value === 'count'
  : !!props.rollEditor?.rules.length && (!props.modelValue.length || !!props.rollEditor.issue))
const summary = computed(() => {
  const panel = props.modelValue.length
  const count = props.rollEditor?.rules.length ?? 0
  if (props.rollEditor?.issue) return '数量待调整'
  if (!count) return panel ? panel + ' 项' : '不限'
  return (panel ? '面板 ' + panel + ' · ' : '') + '数量 ' + count
})
</script>

<template>
  <GearDisclosure
    arcade
    class="ag-constraints"
    :class="{ 'ag-solver-constraints': rollEditor }"
    :title="rollEditor ? '求解约束' : '属性约束'"
    :disabled="disabled"
    :completion-issue="completionIssue"
    :summary="summary"
  >
    <template v-if="rollEditor" #badge>
      <SolverLimitBadge placement="entry" :limits="modelValue" :editor="rollEditor" :stale="stale" />
    </template>
    <div v-if="rollEditor" class="ag-limit-tabs" role="group" aria-label="约束类型">
      <button type="button" :aria-pressed="!showCounts" @click="selectedTab = 'panel'">
        面板属性 <b>{{ missingPanel ? '!' : modelValue.length }}</b>
      </button>
      <button type="button" :aria-pressed="showCounts" @click="selectedTab = 'count'">
        词条数量 <b>{{ countIssue ? '!' : rollEditor.rules.length }}</b>
      </button>
    </div>
    <!-- 切换页签保留未填完的输入，关闭整个弹窗才丢弃。 -->
    <KeepAlive>
      <RollLimitEditor
        v-if="rollEditor && showCounts"
        :agent-name="agentName"
        :editor="rollEditor"
        @issue="draftIssue = $event"
        @update="selectedTab = 'count'; emit('update:rollLimits', $event)"
      />
      <AttributeLimitEditor
        v-else
        :model-value="modelValue"
        :agent-name="agentName"
        :limit-fields="fields"
        @incomplete="missingPanel = $event"
        @update:model-value="selectedTab = 'panel'; emit('update:modelValue', $event)"
      />
    </KeepAlive>
  </GearDisclosure>
</template>

<style>
/* 同一张面板从配装和统计打开，增删约束时只滚动内部列表。 */
.calc-arcade :is(#flow-records, #damage-panel.arc-gear) dialog.arc-layer[data-kind="sheet"]:has(> .arc-layer-content > .ag-constraints) {
  width: min(640px, 96vw);
  --arc-sheet-height: min(404px, 90dvh);
  &:has(.ag-solver-constraints) { --arc-sheet-height: min(514px, 90dvh) }
  @media (max-width: 600px) {
    &:has(.ag-solver-constraints) { --arc-sheet-height: min(610px, 90dvh) }
  }
  & > .arc-layer-content { padding: 16px }
  & .ag-constraints { display: flex; flex-direction: column; height: 100%; font-size: 14px; font-weight: 600; line-height: 1.35 }
  & .ag-limit-list { overflow-y: auto; scrollbar-gutter: stable; margin-right: -10px }
  & .ag-solver-constraints .ag-limit-list { flex: 1; min-height: 48px }
  & .ag-limit-tabs {
    display: grid; grid-template-columns: 1fr 1fr; gap: 4px; flex: none;
    margin-bottom: 16px; padding: 4px; background: #17181a; border-radius: 28px;
    & button[aria-pressed] {
      display: flex; justify-content: center; align-items: center; gap: 8px;
      min-height: 34px; padding: 5px; font-size: 14px; box-shadow: none; border: 0; border-radius: 20px;
      & b { font-size: 12px; font-weight: 900; font-variant-numeric: tabular-nums }
    }
    & button[aria-pressed=false] { background: transparent; color: #ebecef }
    & button[aria-pressed=true] { background: var(--arc-solid); color: var(--arc-ink) }
  }
  & .ag-constraints :is(.ag-limit-add,.ghost-btn) { padding: 6px 12px; min-height: 32px; font-size: 13px; line-height: 1.35 }
  /* 统计页对浅色主题的表单有强制配色，在共享弹窗内统一到配装控件。 */
  & .ag-limit-row :is(input[type=number],select) {
    padding: 6px 10px; height: 36px; font-size: 13px; line-height: 1.35;
    border: 1px solid #8c929b !important; border-radius: 12px; box-shadow: none;
    background: #ffffffde !important; color: var(--arc-ink) !important;
    &:is(:focus,:hover) { border-color: #323439 !important }
    &:disabled { background: #e2e3df !important; color: #575d67 !important }
  }
  & .ag-limit-row .ag-roll-input input[type=number] { padding-right: 30px }
  & > .arc-layer-foot { justify-content: flex-end }
  & > .arc-layer-foot .ag-completion-issue {
    min-width: 0; max-height: 38px; overflow: auto; overflow-wrap: anywhere;
    font-size: 13px; line-height: 18px; color: #973815;
  }
  & > .arc-layer-foot button.ag-primary {
    flex: none;
    background: var(--arc-solid); color: var(--arc-ink); font-size: 14px;
    padding: 7px 20px; min-height: 38px; box-shadow: 0 2px #0b0b0c, inset 0 1px white, inset 0 -2px #efa600;
  }
}
</style>
