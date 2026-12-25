<script setup lang="ts">
import AttributePicker from './AttributePicker.vue'
import { AFFIX_TARGET_BRANCH_GROUPS, affixTargetPickerSummary } from '@/utils/affixTargetBranches'

defineProps<{
  modelValue: string
  disabled?: boolean
  allowCustom?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; custom: [] }>()
</script>

<template>
  <AttributePicker :groups="AFFIX_TARGET_BRANCH_GROUPS" :model-value="modelValue" :disabled="disabled"
    title="选择词条属性" :summary="affixTargetPickerSummary(modelValue)"
    :allow-custom="allowCustom"
    @pick="emit('update:modelValue', $event)" @custom="emit('custom')" />
</template>
