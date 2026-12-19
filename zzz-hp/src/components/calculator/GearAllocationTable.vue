<script setup lang="ts">
import { computed } from 'vue'
import InfoTip from '@/components/common/InfoTip.vue'
import { formatAffixPerRoll } from '@/utils/affixLibrary'
import type { buildAllocationRows } from '@/utils/affixOptimizer'

const props = defineProps<{
  rows: ReturnType<typeof buildAllocationRows>
  used: number
  addedBudget?: number
  freeRollGroups?: string[]
}>()

const showGroup = computed(() => props.rows.some(({ entry }) => entry.group && entry.group !== '副词条'))
const maxRolls = computed(() => Math.max(1, ...props.rows.map((row) => row.rolls)))
const budgetHelp = computed(() => {
  const items = props.addedBudget != null
    ? ['保留原配装，只列出本次新增的副词条。', '每分配 1 档，使用 1 个新增词条。']
    : ['预算占用包含主副属性冲突的额外消耗。', '主属性本身不占预算，分配档数之和可能与占用不同。']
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
    <span v-else>预算占用 <b>{{ used }} 档</b></span>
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
  <p v-else class="hint">当前约束下没有可分配的词条。</p>
</template>
