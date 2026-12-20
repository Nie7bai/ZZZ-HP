<script setup lang="ts">
import { computed } from 'vue'
import type { Skill } from '@/types/calculator'
import { skillTypeIcon } from '@/utils/skillTypeIcons'
import SkillTypeIcon from '@/components/calculator/SkillTypeIcon.vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'

const props = defineProps<{ skill?: Pick<Skill, 'damageType' | 'skillTypes' | 'element'> | null }>()
const icon = computed(() => skillTypeIcon(props.skill))
</script>

<template>
  <i class="skill-mark" :title="icon?.label" aria-hidden="true">
    <SkillTypeIcon v-if="icon?.src" :icon="icon" />
    <ArcadeIcon v-else name="flow" :size="18" />
  </i>
</template>

<style scoped>
.skill-mark {
  width: var(--mark-size, 32px);
  height: var(--mark-size, 32px);
  display: grid;
  place-items: center;
  flex: none;
  border-radius: 50%;
  background: #191b1c;
  color: var(--yellow);
}
.skill-mark .skill-type-icon { width: 100%; height: 100%; margin: 0 }
</style>
