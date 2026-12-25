<script setup lang="ts">
import type { FlowScore } from '@/utils/affixFlowObjective'

defineProps<{ score: FlowScore }>()
const format = (value: number) => Math.round(value).toLocaleString('en-US')
</script>

<template>
  <div class="flow-scores">
    <strong>综合提升 {{ score.improvement.toFixed(2) }}%</strong>
    <table>
      <thead><tr><th>流程</th><th>权重</th><th>基准总伤</th><th>配装总伤</th><th>提升</th></tr></thead>
      <tbody>
        <tr v-for="row in score.rows" :key="row.id">
          <td>{{ row.name }}</td><td>{{ row.weight }}</td>
          <td>{{ format(row.baseline) }}</td><td>{{ format(row.damage) }}</td>
          <td :class="{ loss: row.improvement < 0 }">{{ row.improvement.toFixed(2) }}%</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.flow-scores { overflow: auto; margin-block: 12px; font-variant-numeric: tabular-nums; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: right; white-space: nowrap; padding: 6px 10px; }
th:first-child, td:first-child { text-align: left; }
.loss { color: var(--danger, #b54b34); }
</style>
