<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ list: HTMLUListElement | null; total: number }>()
const range = ref('')

// 独立更新范围，滚动时不重渲染编辑器。只在尺寸变化时测量，避免逐行读布局。
watch([() => props.list, () => props.total], ([list, total], _, cleanup) => {
  range.value = ''
  const first = list?.querySelector<HTMLElement>('[data-row="flow"]')
  if (!list || !first || typeof ResizeObserver === 'undefined') return
  let height = 0
  let viewport = 0
  const update = () => {
    if (!height || !viewport || viewport >= height * total - 1) {
      range.value = ''
      return
    }
    const top = Math.max(0, list.scrollTop)
    // 只统计行中心落在视窗内的招式，避免上下边缘的半行重复占数。
    const from = Math.min(total, Math.round(top / height) + 1)
    const to = Math.min(total, Math.round((top + viewport) / height))
    range.value = String(from).padStart(2, '0') + '–' + String(to).padStart(2, '0') + ' / '
  }
  const observer = new ResizeObserver(() => {
    height = first.getBoundingClientRect().height
    viewport = list.getBoundingClientRect().height
    update()
  })
  observer.observe(list)
  observer.observe(first)
  list.addEventListener('scroll', update, { passive: true })
  cleanup(() => {
    observer.disconnect()
    list.removeEventListener('scroll', update)
  })
}, { immediate: true, flush: 'post' })
</script>

<template>
  <span class="af-range">{{ range }}{{ total }} 项</span>
</template>
