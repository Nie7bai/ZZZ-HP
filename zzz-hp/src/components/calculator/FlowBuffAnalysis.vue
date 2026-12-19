<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import ArcadeLayer from '@/components/calculator/ArcadeLayer.vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import type { AgentBuffDoc } from '@/types/calculator'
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
  team?: Array<Pick<AgentBuffDoc, 'name' | 'avatar_image'> | undefined>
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
const source = ref('')
const people = computed(() => [...new Set(props.team?.flatMap(person => person ? [person.name] : []) ?? [])])
const visibleRows = computed(() => (report.value?.rows ?? []).filter(row => {
  if (source.value === 'other') return !people.value.includes(row.providerName)
  return !source.value || row.providerName === source.value
}))
const chosen = computed(() => visibleRows.value.find(row => row.effectId === removal.value?.id))
const difference = computed(() => (report.value?.total ?? 0) - (removal.value?.without ?? 0))
const formatInt = (value: number) => Math.round(value).toLocaleString('en-US')
function coverageLabel(value: number | null) {
  if (value == null) return '—'
  if (value > 0 && value < 0.0001) return '<0.01%'
  if (value < 1 && value > 0.9999) return '>99.99%'
  return (value * 100).toFixed(2).replace(/\.00$/, '') + '%'
}
function openAnalysis() {
  hitId.value = ''
  source.value = ''
  open.value = true
}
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
  <template v-if="team">
    <button type="button" class="arc-buff-open" aria-haspopup="dialog" @click="openAnalysis">
      <ArcadeIcon name="buff" :size="17" />增益分析
    </button>
    <ArcadeLayer v-if="open" open title="增益分析" icon="buff" @close="open = false">
      <template #actions>
        <select v-model="hitId" aria-label="增益分析范围">
          <option value="">全队 · 全流程</option>
          <option v-for="line in analysis.lines" :key="line.hit.id" :value="line.hit.id">
            第 {{ line.flowEntryIndex + 1 }} 项 · {{ team[line.slotIndex]?.name }} · {{ line.hit.skill.name }}（单次）
          </option>
        </select>
      </template>
      <div class="arc-buffs">
        <nav class="arc-tabs" aria-label="增益来源">
          <b>按来源查看</b>
          <button type="button" :aria-pressed="!source" @click="source = ''">全部</button>
          <button v-for="name in people" :key="name" type="button" :aria-pressed="source === name" @click="source = name">{{ name }}</button>
          <button type="button" :aria-pressed="source === 'other'" @click="source = 'other'">其他来源</button>
        </nav>
        <div class="arc-row">
          <h4>{{ !source ? '全部增益' : source === 'other' ? '其他来源' : source + '的增益' }}</h4>
          <span v-if="report">{{ report.count }} 次命中 · {{ formatInt(report.total) }} 伤害</span>
        </div>
        <div class="arc-buff-list">
          <p v-if="problem || skipped" class="arc-explain">{{ problem }} 仅统计已结算的出手，未结算 {{ skipped }} 段。</p>
          <p v-if="!scope.lines.length" class="arc-explain">当前流程没有已结算的出手。</p>
          <p v-else-if="pending && !report" class="arc-explain" role="status">正在读取命中详情…</p>
          <p v-else-if="!visibleRows.length && !error" class="arc-explain">所选范围没有来自此来源的非零增益。</p>
          <table v-if="visibleRows.length" class="arc-table">
            <thead><tr><th>增益效果</th><th>生效次数</th><th>覆盖伤害</th><th>覆盖率</th><th>移除试算</th></tr></thead>
            <tbody>
              <tr v-for="row in visibleRows" :key="row.effectId" :class="{ 'arc-chosen': chosen?.effectId === row.effectId }">
                <td><strong>{{ labels.get(row.effectId) || row.providerName }}</strong>
                  <small>{{ row.providerName }} · {{ buffStatDisplayLabel(row.stat) }}</small>
                </td>
                <td>{{ row.count }}</td><td>{{ formatInt(row.damage) }}</td><td>{{ coverageLabel(row.coverage) }}</td>
                <td>
                  <button type="button" class="arc-btn" :class="{ 'arc-primary': chosen?.effectId === row.effectId }"
                    :disabled="!!pending" :aria-pressed="chosen?.effectId === row.effectId" @click="run(row.effectId)">
                    {{ pending === row.effectId ? '重算中…' : chosen?.effectId === row.effectId ? '正在查看' : '试算移除' }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <section class="arc-receipt" aria-live="polite">
          <p v-if="error" role="alert">{{ error }} <button type="button" class="arc-btn" @click="run()">重试</button></p>
          <template v-else-if="chosen && report && removal">
            <div class="arc-row">
              <CalculatorAvatar :name="chosen.providerName" :avatar-image="team.find(person => person?.name === chosen?.providerName)?.avatar_image" />
              <b>{{ labels.get(chosen.effectId) || chosen.providerName }} · {{ buffStatDisplayLabel(chosen.stat) }}</b>
              <small>仅试算 · 不改变方案</small>
            </div>
            <div class="arc-delta">
              移除后{{ hitId ? '本次' : '全队' }}伤害{{ difference >= 0 ? '减少' : '增加' }}
              <b>{{ formatInt(Math.abs(difference)) }}</b>
              <span v-if="report.total > 0">{{ difference > 0 ? '−' : difference < 0 ? '+' : '' }}{{ coverageLabel(Math.abs(difference / report.total)) }}</span>
            </div>
            <div>当前 <b>{{ formatInt(report.total) }}</b>　→　移除后 <b>{{ formatInt(removal.without) }}</b></div>
          </template>
          <template v-else>
            <ArcadeIcon name="buff" :size="27" />
            <h4>{{ pending && report ? '正在重算伤害…' : '移除一条增益，伤害会差多少？' }}</h4>
            <p>选择上方的「试算移除」查看差值。试算保留当前方案和所有其他增益。</p>
          </template>
        </section>
        <p class="arc-explain">覆盖率是受这条增益影响的伤害占比。多条增益可以同时生效，单独移除得到的差值不能直接相加。</p>
      </div>
      <template #footer>分析范围独立于排行筛选。可在上方切换到单次命中，核对当时生效的增益。</template>
    </ArcadeLayer>
  </template>
  <section v-else class="coverage">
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
