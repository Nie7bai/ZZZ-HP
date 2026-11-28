<script setup lang="ts">
import type { SkillIntrinsicMultipliers } from '@/types/calculator'
import { createDefaultIntrinsicMultipliers } from '@/utils/skillIntrinsicMultipliers'

const values = defineModel<SkillIntrinsicMultipliers | undefined>()
defineProps<{ readonly?: boolean }>()

const fields: ReadonlyArray<{ key: keyof SkillIntrinsicMultipliers; label: string }> = [
  { key: 'directDmgMult', label: '直伤倍率' },
  { key: 'settlementDmgMult', label: '决算倍率' },
  { key: 'directDmgMultFactor', label: '直伤与决算修正' },
  { key: 'anomalyReleaseMult', label: '异放倍率' },
  { key: 'anomalyReleaseMultFactor', label: '异放倍率修正' },
  { key: 'disorderMult', label: '紊乱基础倍率' },
  { key: 'disorderMultFactor', label: '紊乱倍率修正' },
]

function toggleIntrinsic(event: Event) {
  values.value = (event.target as HTMLInputElement).checked
    ? createDefaultIntrinsicMultipliers()
    : undefined
}
</script>

<template>
  <fieldset class="intrinsic-multipliers">
    <legend>招式固有倍率</legend>
    <label v-if="!readonly" class="intrinsic-toggle">
      <input :checked="Boolean(values)" type="checkbox" @change="toggleIntrinsic" />
      <span>使用固有倍率</span>
    </label>
    <span v-else-if="!values" class="intrinsic-unset">沿用面板</span>
    <div v-if="values" class="intrinsic-fields">
      <label v-for="field in fields" :key="field.key" class="intrinsic-field">
        <span>{{ field.label }}</span>
        <span class="intrinsic-input">
          <input v-model.number="values[field.key]" type="number" step="any" :readonly="readonly" />
          <span aria-hidden="true">%</span>
        </span>
      </label>
    </div>
  </fieldset>
</template>

<style scoped>
.intrinsic-multipliers {
  display: grid;
  gap: 0.55rem;
  min-width: 0;
  margin: 0;
  padding: 0.6rem 0.75rem 0.75rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  color: var(--color-text);
  background: var(--color-background-soft, var(--color-background));
  font-size: 0.8rem;
}

.intrinsic-multipliers legend {
  padding-inline: 0.25rem;
  color: var(--color-heading);
  font-weight: 600;
}

.intrinsic-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr));
  gap: 0.5rem;
}

.intrinsic-toggle,
.intrinsic-input {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}

.intrinsic-field {
  display: grid;
  gap: 0.2rem;
  min-width: 0;
}

.intrinsic-input input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0.25rem 0.4rem;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-heading);
  background: var(--color-background);
  font: inherit;
  font-variant-numeric: tabular-nums;
}
</style>
