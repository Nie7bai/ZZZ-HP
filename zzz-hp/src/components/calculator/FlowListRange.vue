<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ list: HTMLUListElement | null; total: number; ordinals: number[] }>()
const range = ref('')

// 独立更新范围，滚动时不重渲染编辑器。只在尺寸变化时测量，避免逐行读布局。
// 首行变动时父组件按 id 重建。编辑备注时沿用测量值，不让底栏闪回总数。
watch(() => props.list, (list, _, cleanup) => {
  range.value = ''
  const first = list?.querySelector<HTMLElement>('[data-row="flow"],[data-row="blank"]')
  if (!list || !first || typeof ResizeObserver === 'undefined') return
  let height = 0
  let viewport = 0
  const update = () => {
    const ordinals = props.ordinals
    if (!height || !viewport || viewport >= height * ordinals.length - 1) {
      range.value = ''
      return
    }
    const top = Math.max(0, list.scrollTop)
    // 只统计行中心落在视窗内的招式，避免上下边缘的半行重复占数。
    const visible = ordinals.slice(Math.round(top / height), Math.round((top + viewport) / height)).filter(Boolean)
    range.value = visible.length
      ? String(visible[0]).padStart(2, '0') + '–' + String(visible.at(-1)).padStart(2, '0') + ' / '
      : ''
  }
  const observer = new ResizeObserver(() => {
    height = first.getBoundingClientRect().height
    viewport = list.getBoundingClientRect().height
    update()
  })
  const stop = watch(() => props.ordinals, update, { flush: 'post' })
  observer.observe(list)
  observer.observe(first)
  list.addEventListener('scroll', update, { passive: true })
  cleanup(() => {
    stop()
    observer.disconnect()
    list.removeEventListener('scroll', update)
  })
}, { immediate: true, flush: 'post' })
</script>

<template>
  <span class="af-range">{{ range }}{{ total }} 项</span>
</template>
