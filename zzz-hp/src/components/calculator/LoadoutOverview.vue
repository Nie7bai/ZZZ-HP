<script setup lang="ts">
import AffixFlowScores from './AffixFlowScores.vue'
import type { FlowScore } from '@/utils/affixFlowObjective'
defineProps<{ baseline: number; damage: number; score?: FlowScore; separateFlows?: boolean }>()
const number = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
</script>

<template>
  <div class="overview">
    <div>
      <span>当前流程 · 基准总伤</span><strong>{{ number(baseline) }}</strong>
    </div>
    <div>
      <span>配装后总伤</span><strong>{{ number(damage) }}</strong>
    </div>
    <div class="delta">
      <span>{{ score ? '多流程综合提升' : '当前流程提升' }}</span>
      <strong v-if="!score && baseline <= 0">—</strong>
      <strong v-else :class="{ loss: score ? score.improvement < 0 : damage < baseline }">
        {{
          (score ? score.improvement : (damage / baseline - 1) * 100).toLocaleString('zh-CN', {
            signDisplay: 'exceptZero',
            maximumFractionDigits: 2,
          })
        }}%
      </strong>
    </div>
  </div>
  <AffixFlowScores v-if="score && !separateFlows" :score="score" />
</template>

<style scoped>
.overview {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr));
  gap: 1px;
  overflow: hidden;
  border: 1px solid var(--analysis-line);
  border-radius: 12px;
  margin: 12px 0;
}
.overview > div {
  display: grid;
  gap: 6px;
  padding: 14px;
  background: var(--analysis-surface);
  font-variant-numeric: tabular-nums;
}
.overview span {
  font-size: 0.8rem;
  opacity: 0.78;
}
.overview strong {
  font-size: clamp(1rem, 1.5vw, 1.32rem);
  overflow-wrap: anywhere;
}
.overview .delta {
  background: var(--calc-run-bg);
}
.delta strong {
  color: var(--analysis-gain);
}
.delta strong.loss {
  color: var(--analysis-loss);
}
</style>
