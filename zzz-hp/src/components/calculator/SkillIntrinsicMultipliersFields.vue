<script setup lang="ts">
import type { SkillIntrinsicMultipliers } from '@/types/calculator'

const values = defineModel<SkillIntrinsicMultipliers | undefined>()
defineProps<{ readonly?: boolean }>()

function toggleIntrinsic(event: Event) {
  values.value = (event.target as HTMLInputElement).checked
    ? { settlementDmgMult: 0 }
    : undefined
}
</script>

<template>
  <fieldset class="intrinsic-multipliers">
    <legend>决算设置</legend>
    <label v-if="!readonly" class="intrinsic-toggle">
      <input :checked="Boolean(values)" type="checkbox" @change="toggleIntrinsic" />
      <span>使用固有倍率</span>
    </label>
    <span v-else-if="!values" class="intrinsic-unset">沿用面板</span>
    <label v-if="values" class="intrinsic-field">
      <span>决算倍率</span>
      <span class="intrinsic-input">
        <input v-model.number="values.settlementDmgMult" type="number" step="any" :readonly="readonly" />
        <span aria-hidden="true">%</span>
      </span>
    </label>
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
  max-width: 12rem;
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
