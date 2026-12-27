<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{
  list: HTMLUListElement | null
  total: number
  ordinals: number[]
  groups: ReadonlyMap<string, unknown>
}>()
const range = ref('')

// 独立更新范围，滚动时不重渲染编辑器。只在尺寸变化时测量，避免逐行读布局。
// 首行变动时父组件按 id 重建。编辑备注时沿用测量值，不让底栏闪回总数。
watch([() => props.list, () => props.groups, () => props.ordinals], ([list], _, cleanup) => {
  range.value = ''
  if (!list || typeof ResizeObserver === 'undefined') return
  // 折叠组内的行仍在 DOM 中但不可见，量行高要跳过它们
  const first = Array.from(list.querySelectorAll<HTMLElement>('[data-row="flow"],[data-row="blank"]'))
    .find((row) => row.getBoundingClientRect().height > 0)
  if (!first) return
  let height = 0
  let viewport = 0
  const bars = Array.from(list.querySelectorAll<HTMLElement>('.flow-editor-group'))
  let offsets: { before: number; height: number }[] = []
  // 批改栏可换行，只有它们占用额外高度。将像素位置折回等高的出招和空白行。
  const indexAt = (position: number) => {
    for (const bar of offsets) {
      if (position <= bar.before * height) break
      position = Math.max(bar.before * height, position - bar.height)
    }
    return Math.round(position / height)
  }
  const update = () => {
    const ordinals = props.ordinals
    if (!height || !viewport || viewport >= list.scrollHeight - 1) {
      range.value = ''
      return
    }
    const top = Math.max(0, list.scrollTop)
    // 只统计行中心落在视窗内的招式，避免上下边缘的半行重复占数。
    const visible = ordinals.slice(indexAt(top), indexAt(top + viewport)).filter(Boolean)
    range.value = visible.length
      ? String(visible[0]).padStart(2, '0') + '–' + String(visible.at(-1)).padStart(2, '0') + ' / '
      : ''
  }
  const observer = new ResizeObserver(() => {
    height = first.getBoundingClientRect().height
    viewport = list.getBoundingClientRect().height
    offsets = bars.map(bar => ({ before: Number(bar.dataset.before), height: bar.getBoundingClientRect().height }))
    update()
  })
  bars.forEach(bar => observer.observe(bar))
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
