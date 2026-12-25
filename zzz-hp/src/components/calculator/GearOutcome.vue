<script setup lang="ts">
import { computed, ref, useSlots, watch } from 'vue'
import type { FlowScore } from '@/utils/affixFlowObjective'
import LoadoutOverview from './LoadoutOverview.vue'
import AffixFlowScores from './AffixFlowScores.vue'

const props = defineProps<{
  arcade?: boolean
  baseline: number
  damage: number
  score?: FlowScore
  stale?: boolean
  changes?: boolean
}>()
const box = ref<HTMLElement>()
const wide = ref(false)
watch(box, (element, _, cleanup) => {
  if (!element || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(([entry]) => {
    const width = entry?.contentRect.width
    if (width) wide.value = width >= 850
  })
  observer.observe(element)
  cleanup(() => observer.disconnect())
})
const slots = useSlots()
const options = computed(() => [
  { id: 'allocation', name: wide.value && props.changes ? '分配与属性' : '分配明细' },
  ...(!wide.value && props.changes ? [{ id: 'changes', name: '属性变化' }] : []),
  ...(props.score ? [{ id: 'flows', name: '流程提升' }] : []),
  ...(slots.search ? [{ id: 'search', name: '搜索详情' }] : []),
  ...(slots.curve && !props.stale ? [{ id: 'curve', name: '收益曲线' }] : []),
])
const current = ref('allocation')
watch(options, (tabs) => {
  if (!tabs.some((item) => item.id === current.value)) current.value = 'allocation'
})
</script>

<template>
  <template v-if="!arcade">
    <LoadoutOverview :baseline="baseline" :damage="damage" :score="score" />
    <slot name="notice" /><slot name="changes" /><slot name="budget" /><slot name="search" />
    <slot name="equipment" /><slot /><slot name="curve" />
  </template>
  <div v-else ref="box" class="ag-outcome" :class="{ 'is-old': stale }">
    <LoadoutOverview :baseline="baseline" :damage="damage" :score="score" separate-flows />
    <div v-if="stale" class="ag-warning" role="status">
      求解条件已变，此结果已过期。请重新点「开始求解」。
    </div>
    <slot v-else name="notice" />
    <div v-if="options.length > 1" class="ag-subtabs">
      <button
        v-for="item in options"
        :key="item.id"
        type="button"
        :aria-pressed="current === item.id"
        @click="current = item.id"
      >
        {{ item.name }}
      </button>
    </div>
    <div class="ag-outcome-body" :key="current">
      <template v-if="current === 'allocation'">
        <slot name="equipment" />
        <div :class="{ 'ag-parallel': wide && changes }">
          <div><slot /></div>
          <div v-if="wide && changes">
            <h4 class="ag-result-title">局外属性变化<span>仅显示有变化的属性</span></h4>
            <slot name="changes" />
          </div>
        </div>
      </template>
      <slot v-else-if="current === 'changes'" name="changes" />
      <AffixFlowScores v-else-if="current === 'flows' && score" :score="score" />
      <slot v-else-if="current === 'search'" name="search" />
      <slot v-else-if="current === 'curve'" name="curve" />
    </div>
  </div>
</template>
