<script setup lang="ts">
import { computed } from 'vue'
import type { PanelStats } from '@/types/calculatorPanel'
import { formatCalcDecimal, roundCalc, sameCalcValue } from '@/utils/calcNumberFormat'
import type { AttributeComparison } from '@/utils/affixAttributeLimits'
import { visibleAttributeWarnings } from '@/components/calculator/attributeNotices'

const props = defineProps<{
  embedded?: boolean
  before: PanelStats
  after: PanelStats
  fields: { key: keyof PanelStats; label: string }[]
  comparison?: AttributeComparison
  warnings?: AttributeComparison['rows']
  events?: { id: string; label: string }[]
}>()
const warnings = computed(() => visibleAttributeWarnings(props.warnings, props.comparison?.rows))
const rows = computed(() =>
  props.fields.flatMap(({ key, label }) => {
    const a = props.before[key]
    const b = props.after[key]
    if (sameCalcValue(a, b)) return []
    const unit = props.embedded && label.endsWith('%') ? '%' : ''
    const warning = props.embedded ? warnings.value.find(row => row.key === key) : undefined
    const delta = a == null || b == null ? null : roundCalc(b) - roundCalc(a)
    return [{ key, label: unit ? label.slice(0, -1) : label, unit, a, b, warning, delta }]
  }),
)
const show = (v: number | null | undefined, unit: string) =>
  v == null ? '未知' : formatCalcDecimal(v) + unit

// 即使属性没有变化，也保留用户指定的目标和本次求解的实际值。
const checks = computed(() => (props.comparison?.rows ?? []).map(row => {
  const label = props.fields.find(field => field.key === row.key)?.label ?? row.key
  const unit = label.endsWith('%') ? '%' : ''
  const scope = row.eventId ? props.events?.find(event => event.id === row.eventId)?.label ?? '招式约束' : ''
  const requirement = { min: '≥', max: '≤', maintain: '不低于原值' }[row.mode]
  return {
    scope, label: label.replace(/%$/, ''), required: requirement + ' ' + show(row.target, unit),
    actual: show(row.after, unit), passed: !row.unknown && !row.gap,
    state: row.unknown ? '无法验证' : row.gap ? '未达标' : '达标',
  }
}))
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
            <template v-if="r.warning?.unknown">无法比较</template>
            <template v-else>
              <small v-if="r.warning">下降 </small>{{ r.delta != null && r.delta > 0 ? '+' : '' }}{{ show(r.delta, r.unit) }}
            </template>
          </td>
        </tr>
      </tbody>
    </table>
  </component>
  <p v-else-if="embedded" class="hint">局外属性没有变化。</p>
  <section v-if="embedded && checks.length" class="attribute-checks" aria-label="面板约束">
    <h4 class="ag-result-title">面板约束</h4>
    <div v-for="(check, index) in checks" :key="index" class="check-row">
      <div><small v-if="check.scope">{{ check.scope }}</small><strong>{{ check.label }}</strong> {{ check.required }}</div>
      <span>实际 <b>{{ check.actual }}</b></span>
      <span class="check-state" :class="{ failed: !check.passed }">{{ check.state }}</span>
    </div>
  </section>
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
.attribute-checks {
  margin-top: 5px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.check-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: 8px 14px;
  padding: 9px 10px;
  align-items: center;
  border-top: 1px solid var(--arc-rule);
  line-height: 1.5;
  color: var(--calc-muted);
  overflow-wrap: anywhere;
}
.check-row :is(strong, b) { color: var(--arc-ink); font-weight: 850 }
.check-row small { display: block }
.check-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 14px;
  padding: 2px 9px;
  background: #d8eee4;
  color: #00644e;
  font-size: 12px;
  font-weight: 850;
}
.check-state:not(.failed)::before {
  content: '';
  width: 8px;
  height: 4px;
  margin-top: -2px;
  border: solid currentColor;
  border-width: 0 0 2px 2px;
  transform: rotate(-45deg);
}
.check-state.failed { background: #ffe2cb; color: #8d3312 }
@media (max-width: 600px) {
  .check-row { padding-inline: 3px; column-gap: 7px }
}
</style>
