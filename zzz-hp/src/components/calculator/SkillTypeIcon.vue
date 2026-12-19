<script setup lang="ts">
import type { SkillTypeIconInfo } from '@/utils/skillTypeIcons'

defineProps<{ icon?: SkillTypeIconInfo }>()

function hideFailedImage(event: Event) {
  // 保留原尺寸，避免失败时名称跳动。换图时由 key 重建图片。
  if (event.target instanceof HTMLElement) event.target.style.visibility = 'hidden'
}
</script>

<template>
  <img
    v-if="icon?.src"
    :key="icon.src"
    class="skill-type-icon"
    :src="icon.src"
    :alt="icon.label"
    :title="icon.label"
    draggable="false"
    @error="hideFailedImage"
  />
</template>

<style scoped>
.skill-type-icon {
  display: inline-block;
  width: 1.15em;
  height: 1.15em;
  margin-inline-end: 0.3em;
  vertical-align: -0.18em;
  object-fit: contain;
}
</style>
