<script setup lang="ts">
import type { SkillTypeIconInfo } from '@/utils/skillTypeIcons'

defineProps<{ icon?: SkillTypeIconInfo }>()
const emit = defineEmits<{ error: [] }>()

function hideFailedImage(event: Event) {
  // 保留原尺寸，避免失败时名称跳动。换图时由 key 重建图片。
  if (event.target instanceof HTMLElement) event.target.style.visibility = 'hidden'
  emit('error')
}
</script>

<template>
  <svg v-if="icon?.src && icon.viewBox" class="skill-type-icon" :viewBox="icon.viewBox"
    preserveAspectRatio="none" role="img" :aria-label="icon.label">
    <title>{{ icon.label }}</title>
    <image :href="icon.src" width="2172" height="724" @error="hideFailedImage" />
  </svg>
  <img
    v-else-if="icon?.src"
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
