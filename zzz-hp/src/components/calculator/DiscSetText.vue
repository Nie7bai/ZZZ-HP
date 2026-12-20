<script setup lang="ts">
import { computed, inject } from 'vue'
import { discCatalogKey, type DiscSetItem } from '@/components/calculator/discDisplay'
import CalculatorAvatar from './CalculatorAvatar.vue'

const props = defineProps<{ text: string; sets?: readonly DiscSetItem[] }>()
const catalog = inject(discCatalogKey, null)

// 只接收套装显示字段。兼容历史记录合并保存的多套名称，原有分隔符、件数和未知名称照常显示。
const parts = computed(() => {
  const sets = props.sets ?? catalog?.value ?? []
  const matches = sets.filter(s => s.id !== 'none' && s.name && props.text.includes(s.name))
    .sort((a, b) => b.name.length - a.name.length)
  const result: { text: string; set?: DiscSetItem }[] = []
  let rest = props.text
  while (rest) {
    const next = matches.map(set => ({ set, index: rest.indexOf(set.name) }))
      .filter(hit => hit.index >= 0).sort((a, b) => a.index - b.index)[0]
    if (!next) {
      result.push({ text: rest })
      break
    }
    if (next.index) result.push({ text: rest.slice(0, next.index) })
    result.push({ text: next.set.name, set: next.set })
    rest = rest.slice(next.index + next.set.name.length)
  }
  return result
})
</script>

<template>
  <template v-for="(part, index) in parts" :key="index">
    <span v-if="part.set" class="disc-set-name">
      <CalculatorAvatar class="disc-set-icon" :avatar-image="part.set.avatar_image" :name="part.text" aria-hidden="true" />
      <span>{{ part.text }}</span>
    </span>
    <template v-else>{{ part.text }}</template>
  </template>
</template>

<style scoped>
.disc-set-name {
  display: inline-flex; vertical-align: middle; align-items: center; gap: 5px;
  max-width: 100%; min-width: 0; white-space: nowrap; line-height: inherit;
}
.disc-set-name > span:last-child { overflow: hidden; text-overflow: ellipsis; min-width: 0 }
.disc-set-name .disc-set-icon {
  width: var(--disc-icon-size, 19px); height: var(--disc-icon-size, 19px);
  box-sizing: border-box; border-color: #22252a; background: #22252a;
}
.disc-set-icon :deep(.fallback) { font-size: 11px; color: var(--arc-yellow, #ffe425) }
</style>
