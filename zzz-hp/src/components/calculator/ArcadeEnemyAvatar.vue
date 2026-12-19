<script setup lang="ts">
import { computed, ref } from 'vue'
import { resolveAssetUrl } from '@/utils/gameData'
import ArcadeIcon from './ArcadeIcon.vue'

const props = defineProps<{ image?: string | null }>()
const url = computed(() => resolveAssetUrl(props.image))
const failed = ref('')
</script>

<template>
  <span class="bc-emblem" aria-hidden="true">
    <img v-if="url && failed !== url" :key="url" :src="url" loading="lazy" alt="" @error="failed = url" />
    <ArcadeIcon v-else name="enemy" />
  </span>
</template>
