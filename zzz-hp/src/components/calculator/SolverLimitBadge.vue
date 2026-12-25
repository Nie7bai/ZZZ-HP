<script setup lang="ts">
import { computed } from 'vue'
import type { AffixAttributeLimit } from '@/utils/affixAttributeLimits'
import type { RollLimitEditorState } from '@/utils/affixRollLimits'

const props = defineProps<{
  placement: 'entry' | 'report'
  limits?: readonly AffixAttributeLimit[]
  editor: RollLimitEditorState
  stale?: boolean
}>()

// 只读当前角色、当前模式已确认的条件。固定 0 档也有限制作用。
const count = computed(() => props.editor.issue ? 0 : (props.limits?.length ?? 0) + props.editor.rules.length)
const pending = computed(() => props.stale || props.editor.available === '' || !!props.editor.budgetIssue)
</script>

<template>
  <b v-if="count" class="ag-limit-badge" :data-placement="placement">
    <template v-if="placement === 'entry'">{{ pending ? '待应用' : '生效中' }}</template>
    <template v-else><span>{{ count }} 项</span>{{ pending ? '约束待应用' : '约束生效' }}</template>
  </b>
</template>

<style>
.calc-arcade .ag-limit-badge {
  display: inline-flex; flex: none; align-items: center; white-space: nowrap;
  font-size: 12px; font-weight: 850; line-height: 20px;
}
.calc-arcade .ag-limit-badge[data-placement="entry"] {
  background: #202124; color: var(--arc-yellow); border-radius: 10px; padding: 0 8px;
}
.calc-arcade :is(#damage-panel.arc-gear, #flow-records .fixed-comparison)
  :is(.ag-fields, .arc-search-editor) button.ag-disclose:has(> .ag-limit-badge[data-placement="entry"]) {
  background: #fff2b3; border-color: #bd8500; box-shadow: inset 4px 0 #ffca00;
}
.calc-arcade .ag-limit-badge[data-placement="report"] {
  margin-left: 4px; gap: 4px; padding: 1px 9px; border-radius: 14px;
  font-style: normal; text-shadow: none;
  color: var(--arc-yellow); background: #141517; border: 1px solid #ffdc3866;
}
.calc-arcade .ag-limit-badge[data-placement="report"]::before {
  content: ''; width: 6px; height: 6px; margin-right: 2px; border-radius: 50%; background: currentColor;
}
/* 中等宽度下，试算报告会多出切换按钮，配装也会恢复左右分栏。 */
@media (max-width: 480px), (min-width: 721px) and (max-width: 960px) {
  .calc-arcade .ag-limit-badge[data-placement="report"] { margin: 0; padding-inline: 6px; font-size: 11px }
  .calc-arcade .ag-limit-badge span { display: none }
}
@media (max-width: 380px) {
  .calc-arcade #flow-records .comparison-head h4:has(.ag-limit-badge) {
    gap: 3px;
    & small { margin: 0; padding-inline: 2px; font-size: 11px }
    & .ag-limit-badge { margin-left: auto; background: none; border: none; padding: 0 }
    & .ag-limit-badge::before { display: none }
  }
}
</style>
