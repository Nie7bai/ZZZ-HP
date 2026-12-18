<script setup lang="ts">
import { computed } from 'vue'
import AttributePicker from './AttributePicker.vue'
import {
  AFFIX_TARGET_TIMING_OPTIONS, affixTargetTiming, groupsForAffixTargetTiming,
  pickAffixTargetForTiming, type AffixTargetTiming,
} from '@/utils/affixTargetBranches'

const props = defineProps<{
  modelValue: string
  disabled?: boolean
  allowCustom?: boolean
  showLabels?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; custom: [] }>()
const timing = computed(() => affixTargetTiming(props.modelValue))
const groups = computed(() => groupsForAffixTargetTiming(timing.value))

function onPickTiming(event: Event) {
  const next = (event.target as HTMLSelectElement).value as AffixTargetTiming
  emit('update:modelValue', pickAffixTargetForTiming(props.modelValue, next))
}
</script>

<template>
  <div class="affix-target-branch" :class="{ labeled: showLabels }">
    <label>
      <span v-if="showLabels">生效时机</span>
      <select class="branch-select branch-select--timing" aria-label="生效时机"
        :value="timing" :disabled="disabled" @change="onPickTiming">
        <option v-for="item in AFFIX_TARGET_TIMING_OPTIONS" :key="item.id" :value="item.id">
          {{ item.label }}
        </option>
      </select>
    </label>
    <AttributePicker :groups="groups" :model-value="modelValue" :disabled="disabled"
      :title="timing === 'panel' ? '选择局外属性' : '选择局内属性'" :show-labels="showLabels"
      :allow-custom="allowCustom" @pick="emit('update:modelValue', $event)" @custom="emit('custom')" />
  </div>
</template>

<style scoped>
.affix-target-branch {
  display: grid; grid-template-columns: minmax(4.4rem, 1fr) minmax(0, 3.5fr);
  gap: .5rem; width: 100%; align-items: end;
}
.labeled { --pick-height: 2.55rem; --pick-size: .92rem; gap: .85rem; }
label { display: grid; gap: .35rem; }
select {
  width: 100%; min-width: 0; border: 1px solid var(--color-border);
  border-radius: .5rem; background: var(--color-background-soft); color: var(--color-heading);
  font: inherit; font-size: .84rem; height: var(--pick-height, 2rem); padding: 0 .5rem;
}
@media (max-width: 650px) {
  .affix-target-branch { grid-template-columns: 1fr; }
}
</style>
