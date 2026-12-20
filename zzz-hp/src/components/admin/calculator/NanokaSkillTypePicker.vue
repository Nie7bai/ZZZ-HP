<script setup lang="ts">
import { useId } from 'vue'
import SkillTypeIcon from '@/components/calculator/SkillTypeIcon.vue'
import type { SkillTypeId } from '@/types/calculator'
import { skillTypeIcon } from '@/utils/skillTypeIcons'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'

const chosen = defineModel<SkillTypeId>({ required: true })
const name = useId()
const choices = SKILL_TYPE_OPTIONS.map(option => ({
  ...option,
  icon: skillTypeIcon({ damageType: 'normal', skillTypes: [option.id] }),
}))
</script>

<template>
  <div class="skill-types" role="radiogroup" aria-label="招式类型">
    <label v-for="item in choices" :key="item.id">
      <input v-model="chosen" type="radio" :name="name" :value="item.id" />
      <SkillTypeIcon :icon="item.icon" aria-hidden="true" />
      {{ item.label }}
    </label>
  </div>
</template>

<style scoped>
.skill-types {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
label {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 63px;
  padding: 8px 14px;
  font-size: 15px;
  font-weight: 800;
  cursor: pointer;
  background: var(--field);
  border: 1px solid var(--line);
  border-radius: 14px;
  box-shadow: 0 2px var(--line);
}
input { order: 1; margin-left: auto; accent-color: #18191a }
label:hover, label:focus-within { border-color: var(--ink) }
label:has(:checked) { background: var(--accent); border-color: #111; color: #111; box-shadow: 0 2px #111 }
label :deep(.skill-type-icon) { width: 36px; height: 36px; margin: 0; flex: none }
@media (max-width: 660px) {
  .skill-types { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px }
  label { min-height: 49px; gap: 6px; padding: 6px; font-size: 13px }
  label :deep(.skill-type-icon) { width: 25px; height: 25px }
}
</style>
