<script setup lang="ts">
import { ref, watch } from 'vue'
import { resolveAssetUrl } from '@/utils/gameData'
import ArcadeIcon from './ArcadeIcon.vue'

const props = defineProps<{ image?: string | null }>()
// 名可名的旧记录使用中文文件名，随项目提供的同一张卡图以编号命名。
const namedCard = resolveAssetUrl('/boss_image/秽息妖鬼·名可名.png')
const bundledCard = '/boss_image/10.png'
const url = ref<string>()
const cropPoster = ref(false)

watch(() => props.image, image => {
  url.value = resolveAssetUrl(image)
  cropPoster.value = false
}, { immediate: true })

function onImageError() {
  url.value = url.value === namedCard ? bundledCard : undefined
}

function onImageLoad(event: Event) {
  const image = event.currentTarget as HTMLImageElement
  // 只避开这张竖版卡图的标题和角标，换成方形素材后直接使用原图。
  cropPoster.value = (url.value === bundledCard || url.value === namedCard) && image.naturalHeight > image.naturalWidth
}
</script>

<template>
  <span class="bc-emblem" aria-hidden="true">
    <img v-if="url" :key="url" :src="url" :class="{ 'bc-poster-crop': cropPoster }"
      loading="lazy" alt="" @load="onImageLoad" @error="onImageError" />
    <ArcadeIcon v-else name="enemy" />
  </span>
</template>
