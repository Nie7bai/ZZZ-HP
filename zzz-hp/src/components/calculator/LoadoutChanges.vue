<script setup lang="ts">
import { computed } from 'vue'
import type { PanelStats } from '@/types/calculatorPanel'
const props = defineProps<{
  embedded?: boolean
  before: PanelStats
  after: PanelStats
  fields: { key: keyof PanelStats; label: string }[]
}>()
const rows = computed(() =>
  props.fields.flatMap(({ key, label }) => {
    const a = props.before[key]
    const b = props.after[key]
    if (a === b || (a == null && b == null)) return []
    const unit = props.embedded && label.endsWith('%') ? '%' : ''
    return [{ key, label: unit ? label.slice(0, -1) : label, unit, a, b, delta: a == null || b == null ? null : b - a }]
  }),
)
const show = (v: number | null | undefined, unit: string) =>
  v == null ? '未知' : v.toLocaleString('zh-CN', { maximumFractionDigits: 4 }) + unit
</script>

<template>
  <component :is="embedded ? 'div' : 'details'" v-if="rows.length" class="changes">
    <summary v-if="!embedded">局外属性变化 · {{ rows.length }} 项</summary>
    <table>
      <thead>
        <tr>
          <th>属性</th>
          <th>原值</th>
          <th>配装后</th>
          <th>变化</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.key">
          <th>{{ r.label }}</th>
          <td>{{ show(r.a, r.unit) }}</td>
          <td>{{ show(r.b, r.unit) }}</td>
          <td :class="r.delta == null ? '' : r.delta > 0 ? 'up' : 'down'">
            {{ r.delta != null && r.delta > 0 ? '+' : '' }}{{ show(r.delta, r.unit) }}
          </td>
        </tr>
      </tbody>
    </table>
  </component>
  <p v-else-if="embedded" class="hint">局外属性没有变化。</p>
</template>

<style scoped>
.changes {
  width: 100%;
  font-size: 0.85rem;
  overflow: auto;
}
summary {
  cursor: pointer;
  padding: 8px 0;
  font-weight: 600;
}
table {
  border-collapse: collapse;
  width: 100%;
  font-variant-numeric: tabular-nums;
}
th,
td {
  border-top: 1px solid var(--analysis-line);
  padding: 8px;
  text-align: right;
  white-space: nowrap;
}
th:first-child {
  text-align: left;
}
.up {
  color: var(--analysis-gain);
}
.down {
  color: var(--analysis-loss);
}
</style>
