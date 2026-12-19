<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SkillTypeIconInfo } from '@/utils/skillTypeIcons'
import SkillTypeIcon from '@/components/calculator/SkillTypeIcon.vue'

const props = defineProps<{ icon?: SkillTypeIconInfo }>()
const failed = ref(false)
watch(() => props.icon?.src, () => { failed.value = false })
const hasArtwork = computed(() => props.icon?.src && !failed.value)

// 缺图或加载失败时仍在同一格显示可辨认的分类符号。
const marks = {
  sword: 'M4 20 9 15 M5 12 12 19 M8 14 17 4 21 3 20 7 10 16',
  dash: 'M3 6H9L5 12H11L3 20 M13 6H21L17 12H21L13 20',
  guard: 'M12 3 20 6V11 Q20 17 12 21 Q4 17 4 11V6Z M8 11H16 M12 7V15',
  bolt: 'M15 2 4 14H11L9 22 20 10H13Z',
  chain: 'M12 7 15 4A4 4 0 0 1 21 10L16 15 M12 17 9 20A4 4 0 0 1 3 14L8 9 M8 16 16 8',
  star: 'M12 2 15 9 22 10 17 15 18 22 12 18 6 22 7 15 2 10 9 9Z',
  burst: 'M12 2 15 9 22 12 15 15 12 22 9 15 2 12 9 9Z M5 5 6 6 M18 18 19 19 M19 5 18 6 M6 18 5 19',
  group: 'M2 8 12 3 22 8 12 13Z M3 12 12 17 21 12 M3 16 12 21 21 16',
  follow: 'M3 4 11 12 3 20 M12 4 20 12 12 20',
  break: 'M20 4 14 10H20L10 20 12 14H4L11 5',
  other: 'M12 3 21 12 12 21 3 12Z M12 10V14',
}
const symbols: Record<SkillTypeIconInfo['key'], keyof typeof marks> = {
  basic: 'sword', dodge: 'dash', dash: 'dash', dodgeCounter: 'dash', assist: 'guard',
  special: 'bolt', specialEnhanced: 'bolt', specialBasic: 'bolt', chain: 'chain', ultimate: 'star',
  followUp: 'follow', destruction: 'break', group: 'group', untyped: 'other',
  attributeAnomaly: 'burst', disorder: 'burst', turbulence: 'burst', anomalyRelease: 'burst',
  radiance: 'burst', additionalDamage: 'burst',
}
</script>

<template>
  <span class="af-emblem" :class="{ 'af-illustrated': hasArtwork }"
    :data-mark="hasArtwork ? undefined : symbols[icon?.key ?? 'untyped']" aria-hidden="true">
    <SkillTypeIcon v-if="hasArtwork" :icon="icon" @error="failed = true" />
    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path :d="marks[symbols[icon?.key ?? 'untyped']]" />
    </svg>
  </span>
</template>
