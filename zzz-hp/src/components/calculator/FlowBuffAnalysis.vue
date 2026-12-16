<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { BuffCalculationRuntime } from '@/utils/skillFlowCalculation'
import type { CollectedEffect } from '@/utils/panelBuffCalc'
import type { SkillFlowDamageAnalysis } from '@/utils/skillFlowDamageAnalysis'
import { analyzeBuffCoverage, simulateEffectRemoval } from '@/utils/flowBuffAnalysis'
import { buffStatDisplayLabel } from '@/utils/buffStatZones'

const props = defineProps<{
  resolveFlowProblem?: () => string
  runtime: BuffCalculationRuntime
  analysis: SkillFlowDamageAnalysis
  effects?: CollectedEffect[]
}>()
const open = ref(false)
const hitId = ref('')
const scope = computed(() => ({
  single: Boolean(hitId.value),
  lines: hitId.value ? props.analysis.lines.filter(line => line.hit.id === hitId.value) : props.analysis.lines,
}))
const problem = computed(() => open.value ? props.resolveFlowProblem?.() : '')
const skipped = computed(() => props.analysis.slots.reduce((sum, slot) => sum + slot.uncomputedCount, 0))
const labels = computed(() => new Map(props.effects?.map(item =>
  [item.effect.id, item.blockName || item.sourceLabel] as const)))
const report = shallowRef<Awaited<ReturnType<typeof analyzeBuffCoverage>>>()
const removal = shallowRef<{ id: string; without: number }>()
const pending = ref('')
const error = ref('')
let controller: AbortController | undefined
const format = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })

async function run(effectId = '') {
  controller?.abort()
  const task = new AbortController()
  controller = task
  error.value = ''
  removal.value = undefined
  if (!effectId) report.value = undefined
  pending.value = ''
  if (!open.value || !scope.value.lines.length) { controller = undefined; return }
  pending.value = effectId || 'coverage'
  try {
    const range = scope.value
    const runtime = props.runtime
    if (effectId) {
      const without = await simulateEffectRemoval(range, runtime, effectId, task.signal)
      if (!task.signal.aborted) removal.value = { id: effectId, without }
    } else {
      const data = await analyzeBuffCoverage(range, runtime, task.signal)
      if (!task.signal.aborted) report.value = data
    }
  } catch (e) {
    if (!task.signal.aborted) error.value = e instanceof Error ? e.message : '本次分析未完成。'
  } finally {
    if (!task.signal.aborted) pending.value = ''
  }
}
watch([open, hitId, () => props.analysis, () => props.runtime], () => {
  if (!open.value && !controller) return
  if (hitId.value && !scope.value.lines.length) {
    hitId.value = ''
    return
  }
  void run()
})
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <section class="coverage">
    <button type="button" class="toggle" :aria-expanded="open" @click="open = !open">
      <span>增益覆盖与贡献</span><span>{{ open ? '收起 −' : '展开 ＋' }}</span>
    </button>
    <div v-if="open" class="body">
      <div class="scope">
        <select v-model="hitId" aria-label="增益分析范围">
          <option value="">全流程 · 全队</option>
          <option v-for="(line, index) in analysis.lines" :key="line.hit.id" :value="line.hit.id">
            #{{ index + 1 }} · 槽位 {{ line.slotIndex + 1 }} · 第 {{ line.flowEntryIndex + 1 }} 行 · {{ line.hit.skill.name }}（单击）
          </option>
        </select>
        <strong v-if="report">{{ report.count }} 次命中 · 总伤 {{ format(report.total) }}</strong>
      </div>
      <p v-if="problem" role="alert">{{ problem }} 统计仅包含已解析且已结算的出手。</p>
      <p v-if="skipped">仅统计已结算出手，流程中有 {{ skipped }} 段未计算。</p>
      <p v-if="!scope.lines.length">暂无已结算的出手。</p>
      <p v-if="error" role="alert">{{ error }} <button type="button" @click="run()">重试</button></p>
      <p v-if="pending && !report" role="status">正在读取命中详情…</p>
      <template v-if="report">
        <p v-if="!report.rows.length">此范围内没有参与计算的非零增益。</p>
        <template v-else>
          <p>覆盖率表示受影响的伤害占比。试算只移除这一条效果，不改方案。各条贡献不能相加。</p>
          <div class="scroll">
            <table>
              <thead><tr><th>增益与来源</th><th>生效次数</th><th>覆盖伤害</th><th>伤害覆盖率</th><th>移除后伤害 / 贡献</th></tr></thead>
              <tbody>
                <tr v-for="row in report.rows" :key="row.effectId">
                  <td :title="row.effectId">{{ labels.get(row.effectId) || row.providerName }}
                    <small>{{ row.providerName }} · {{ buffStatDisplayLabel(row.stat) }}</small>
                  </td>
                  <td>{{ row.count }}</td><td>{{ format(row.damage) }}</td>
                  <td>{{ row.coverage == null ? '无法计算' : (row.coverage * 100).toFixed(2) + '%' }}</td>
                  <td>
                    <template v-if="removal?.id === row.effectId">
                      {{ format(removal.without) }}
                      <strong> / {{ report.total >= removal.without ? '+' : '' }}{{ format(report.total - removal.without) }}</strong>
                    </template>
                    <button v-else type="button" :disabled="!!pending" @click="run(row.effectId)">
                      {{ pending === row.effectId ? '重算中…' : '试算移除' }}
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </template>
    </div>
  </section>
</template>

<style scoped>
.coverage { margin-block: 12px; border: 1px solid var(--sf-analysis-border, #8885); border-radius: 10px; }
.toggle, .scope { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.toggle { border: 0; background: transparent; width: 100%; padding: 12px; text-align: left; font-weight: 600; }
.body { padding: 0 12px 12px; }
button, select { font: inherit; color: inherit; cursor: pointer; }
select, td button { padding: 6px 10px; max-width: 100%; border-radius: 6px; background: var(--calc-card-bg, transparent); border: 1px solid #8886; }
p, small { display: block; font-size: .88em; opacity: .8; }
.scroll { overflow: auto; max-height: 25rem; }
table { width: 100%; font-variant-numeric: tabular-nums; border-collapse: collapse; }
td, th { padding: 8px; white-space: nowrap; text-align: right; border-bottom: 1px solid #8883; }
td:first-child, th:first-child { text-align: left; }
td:last-child { min-width: 10em; }
</style>
