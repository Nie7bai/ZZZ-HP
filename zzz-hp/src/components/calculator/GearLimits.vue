<script setup lang="ts">
import type { AffixAttributeLimit } from '@/utils/affixAttributeLimits'
import AttributeLimitEditor from './AttributeLimitEditor.vue'
import GearDisclosure from './GearDisclosure.vue'

defineProps<{
  modelValue: readonly AffixAttributeLimit[]
  agentName?: string
  fields: { key: string; label: string }[]
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [rules: AffixAttributeLimit[]] }>()
</script>

<template>
  <GearDisclosure
    arcade
    class="ag-constraints"
    title="属性约束"
    :disabled="disabled"
    :summary="modelValue.length ? modelValue.length + ' 项' : '不限'"
  >
    <AttributeLimitEditor
      :model-value="modelValue"
      :agent-name="agentName"
      :limit-fields="fields"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </GearDisclosure>
</template>

<style>
/* 同一张面板从配装和统计打开，增删约束时只滚动内部列表。 */
.calc-arcade :is(#flow-records, #damage-panel.arc-gear) dialog.arc-layer[data-kind="sheet"]:has(> .arc-layer-content > .ag-constraints) {
  width: min(640px, 96vw);
  --arc-sheet-height: min(404px, 90dvh);
  & > .arc-layer-content { padding: 16px }
  & .ag-constraints { display: flex; flex-direction: column; height: 100%; font-size: 14px; font-weight: 600; line-height: 1.35 }
  & .ag-limit-list { overflow-y: auto; scrollbar-gutter: stable; margin-right: -10px }
  & .ag-constraints :is(.ag-limit-add,.ghost-btn) { padding: 6px 12px; min-height: 32px; font-size: 13px; line-height: 1.35 }
  /* 统计页对浅色主题的表单有强制配色，在共享弹窗内统一到配装控件。 */
  & .ag-limit-row :is(input[type=number],select) {
    padding: 6px 10px; height: 36px; font-size: 13px; line-height: 1.35;
    border: 1px solid #8c929b !important; border-radius: 12px; box-shadow: none;
    background: #ffffffde !important; color: var(--arc-ink) !important;
    &:is(:focus,:hover) { border-color: #323439 !important }
    &:disabled { background: #e2e3df !important; color: #575d67 !important }
  }
  & > .arc-layer-foot { justify-content: flex-end }
  & > .arc-layer-foot button.ag-primary {
    background: var(--arc-solid); color: var(--arc-ink); font-size: 14px;
    padding: 7px 20px; min-height: 38px; box-shadow: 0 2px #0b0b0c, inset 0 1px white, inset 0 -2px #efa600;
  }
}
</style>
