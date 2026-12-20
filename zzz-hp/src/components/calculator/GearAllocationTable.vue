<script setup lang="ts">
import { computed } from 'vue'
import InfoTip from '@/components/common/InfoTip.vue'
import { formatAffixPerRoll } from '@/utils/affixLibrary'
import type { buildAllocationRows } from '@/utils/affixOptimizer'

const props = defineProps<{
  rows: ReturnType<typeof buildAllocationRows>
  used: number
  addedBudget?: number
  totalBudget?: number
  costPerConflict?: number
  freeRollGroups?: string[]
}>()

const showGroup = computed(() => props.rows.some(({ entry }) => entry.group && entry.group !== '副词条'))
const maxRolls = computed(() => Math.max(1, ...props.rows.map((row) => row.rolls)))
// 重新分配和重建的 used 都已包含冲突占用。主属性行不算副词条，未使用的预算也不能算成冲突。
const budget = computed(() => {
  if (props.totalBudget == null) return undefined
  const subs = props.rows.filter(row => row.entry.group === '副词条')
  const rolls = subs.reduce((sum, row) => sum + row.rolls, 0)
  const cost = subs.reduce((sum, row) => sum + row.rolls * Math.max(1, row.entry.rollCost), 0)
  const conflict = props.used - cost
  const places = props.costPerConflict ? conflict / props.costPerConflict : 0
  return { rolls, cost, conflict, places, unused: props.totalBudget - props.used }
})
const budgetHelp = computed(() => {
  const items = props.addedBudget != null
    ? ['保留原配装，只列出本次新增的副词条。', '每分配 1 档，使用 1 个新增词条。']
    : [
        '主属性与副词条同类时，每处冲突会按求解条件里的设置占用预算。主属性本身和套装不占预算。',
        '先扣除主副冲突占用，再分配副词条。没用完的部分记作剩余预算。',
      ]
  if (props.rows.length > 1) items.push('横条越长，分配档数越多。最长的横条代表本表分配档数最多的一项。')
  if (props.freeRollGroups?.length) items.push('不占词条数的组有' + props.freeRollGroups.join('、') + '。')
  return items
})
</script>

<template>
  <h4 class="ag-result-title">
    {{ addedBudget != null ? '新增词条分配' : '词条分配' }}
    <InfoTip label="词条预算说明" :items="budgetHelp" />
    <span v-if="addedBudget != null">已分配 <b>{{ used }} / {{ addedBudget }}</b></span>
    <span v-else>总预算 <b>{{ totalBudget }} 档</b></span>
  </h4>
  <div v-if="rows.length" class="table-wrap">
    <table class="ag-allocation" aria-label="词条分配">
      <thead>
        <tr>
          <th>词条</th>
          <th>每档</th>
          <th>分配档数</th>
          <th>合计</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.entry.id">
          <th scope="row"><small v-if="showGroup">{{ row.entry.group || '未分组' }}</small>{{ row.entry.label }}</th>
          <td>{{ formatAffixPerRoll(row.entry.target, row.entry.perRoll) }}</td>
          <td>
            <div class="ag-quantity">
              <span v-if="rows.length > 1" class="ag-track" aria-hidden="true">
                <i :style="{ width: (row.rolls / maxRolls) * 100 + '%' }" />
              </span>
              <b>{{ row.rolls }}</b>
            </div>
          </td>
          <td>{{ row.totalValue > 0 ? '+' : '' }}{{ formatAffixPerRoll(row.entry.target, row.totalValue) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <p v-else-if="!budget" class="hint">本次未追加副词条。</p>
  <div v-if="budget" class="roll-budget" role="group" aria-label="词条预算明细">
    <div class="budget-bar" aria-hidden="true">
      <i :style="{ flex: budget.cost }" />
      <i class="conflict" :style="{ flex: budget.conflict }" />
      <i class="unused" :style="{ flex: budget.unused }" />
    </div>
    <div class="budget-items">
      <span>副词条已分配 <b>{{ budget.rolls }} 档</b><template v-if="budget.rolls !== budget.cost">（占用 {{ budget.cost }} 档）</template></span>
      <span v-if="budget.conflict" class="conflict">
        主副冲突占用 <b>{{ budget.conflict }} 档</b>
        <small v-if="budget.places">（{{ budget.places }} 处 × {{ costPerConflict }} 档）</small>
      </span>
      <span v-if="budget.unused" class="unused">剩余 <b>{{ budget.unused }} 档</b></span>
    </div>
  </div>
</template>

<style scoped>
.roll-budget {
  --roll-fill: #35383c;
  margin-top: 14px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.conflict {
  --roll-fill: repeating-linear-gradient(120deg, #ffcc00 0 5px, #f5a600 5px 8px);
}
.unused { --roll-fill: #cccdca }
.budget-bar { display: flex; overflow: hidden; height: 8px; border-radius: 5px }
.budget-bar i, .budget-items span::before { background: var(--roll-fill) }
.budget-items { display: flex; align-items: baseline; flex-wrap: wrap; gap: 5px 22px; margin-top: 9px }
.budget-items span { display: inline-flex; align-items: center; gap: 5px; font-weight: 650 }
.budget-items span::before { content: ''; width: 10px; height: 10px; border-radius: 3px; transform: skew(-10deg) }
.budget-items b { color: var(--arc-ink); font-weight: 900; font-size: 14px }
.budget-items small { color: var(--calc-muted); font-size: 12px; font-weight: 550; margin-inline: -5px }
</style>
