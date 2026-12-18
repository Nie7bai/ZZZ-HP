<script setup lang="ts">
import { computed, ref } from 'vue'
import AttributePicker from './AttributePicker.vue'
import {
  AFFIX_TARGET_TIMING_OPTIONS, affixTargetTiming, affixTargetPickerSummary,
  groupsForAffixTargetTiming,
} from '@/utils/affixTargetBranches'

const props = defineProps<{
  modelValue: string
  disabled?: boolean
  allowCustom?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; custom: [] }>()
const timing = ref(affixTargetTiming(props.modelValue))
const groups = computed(() => groupsForAffixTargetTiming(timing.value))
</script>

<template>
  <AttributePicker :groups="groups" :model-value="modelValue" :disabled="disabled"
    title="选择词条属性" :summary="affixTargetPickerSummary(modelValue)"
    :allow-custom="allowCustom" @open="timing = affixTargetTiming(modelValue)"
    @pick="emit('update:modelValue', $event)" @custom="emit('custom')">
    <template #filters>
      <div class="timings" role="group" aria-label="生效时机">
        <button v-for="item in AFFIX_TARGET_TIMING_OPTIONS" :key="item.id" type="button"
          :value="item.id" :aria-pressed="timing === item.id"
          @click="timing = item.id">{{ item.label }}</button>
      </div>
    </template>
  </AttributePicker>
</template>

<style scoped>
.timings {
  display: flex; gap: .25rem; background: var(--color-background-soft);
  border-radius: .6rem; padding: .22rem;
}
.timings button {
  flex: 1; padding: .45rem; font: inherit; font-size: .9rem; color: inherit;
  border: 1px solid transparent; background: transparent; border-radius: .45rem; cursor: pointer;
}
.timings button[aria-pressed=true] {
  background: #d6a5432b; border-color: #c99a4b; font-weight: 650;
}
</style>
