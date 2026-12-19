<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import ArcadeLayer from '@/components/calculator/ArcadeLayer.vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import InfoTip from '@/components/common/InfoTip.vue'
import type { AgentBuffDoc } from '@/types/calculator'
import type { BuffCalculationRuntime } from '@/utils/skillFlowCalculation'
import { parseSourceKeySlotIndex, type CollectedEffect } from '@/utils/panelBuffCalc'
import type { SkillFlowDamageAnalysis } from '@/utils/skillFlowDamageAnalysis'
import {
  analyzeBuffCoverage,
  buffContributionRatio,
  buffSourceCategory,
  buffSourceCategories,
  simulateEffectRemoval,
  type BuffSourceCategory,
} from '@/utils/flowBuffAnalysis'
import { buffStatDisplayLabel, buffStatLabelOf, buffStatUnitOf } from '@/utils/buffStatZones'
import { formatElementFilterLabel } from '@/utils/buffEffect'
import { formatZoneDecimal } from '@/utils/calcNumberFormat'

const props = defineProps<{
  resolveFlowProblem?: () => string
  runtime: BuffCalculationRuntime
  analysis: SkillFlowDamageAnalysis
  effects?: CollectedEffect[]
  inline?: boolean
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
const effectsById = computed(() => new Map(props.effects?.map(item => [item.effect.id, item])))
const report = shallowRef<Awaited<ReturnType<typeof analyzeBuffCoverage>>>()
const without = ref<number>()
const pending = ref<'coverage' | 'removal' | ''>('')
const error = ref('')
const source = ref<number | 'other' | null>(null)
const category = ref<BuffSourceCategory | null>(null)
const selected = ref<string[]>([])
const selectedIds = computed(() => new Set(selected.value))
const people = computed(() => props.team?.flatMap((person, slot) => person ? [{ name: person.name, slot }] : []) ?? [])
const rows = computed(() => (report.value?.rows ?? []).map(row => {
  const effect = effectsById.value.get(row.effectId)
  return {
    ...row,
    title: effect?.blockName || effect?.sourceLabel || row.providerName,
    avatar: effect?.providerAvatar,
    element: effect ? formatElementFilterLabel(effect.effect) : '',
    slot: effect ? effect.providerSlot : parseSourceKeySlotIndex(row.sourceKey),
    category: buffSourceCategory(row.sourceKey || effect?.sourceKey || ''),
  }
}))
const sourceRows = computed(() => rows.value.filter(row => {
  if (source.value === null) return true
  if (source.value === 'other') return !people.value.some(person => person.slot === row.slot)
  return row.slot === source.value
}))
const categories = computed(() => buffSourceCategories.filter(name => sourceRows.value.some(row => row.category === name)))
const visibleRows = computed(() => sourceRows.value.filter(row => !category.value || row.category === category.value))
const singleSelection = computed(() => selected.value.length === 1
  ? rows.value.find(row => row.effectId === selected.value[0])
  : undefined)
const visibleIds = computed(() => visibleRows.value.map(row => row.effectId))
const allVisibleSelected = computed(() => visibleIds.value.length > 0
  && visibleIds.value.every(id => selectedIds.value.has(id)))
const formatInt = (value: number) => Math.round(value).toLocaleString('en-US')
const sourceName = computed(() => typeof source.value === 'number'
  ? people.value.find(person => person.slot === source.value)?.name
  : undefined)
const damageChange = computed(() => {
  if (!report.value || without.value === undefined) return undefined
  const before = report.value.total
  const after = without.value
  return {
    before,
    after,
    remove: buffContributionRatio(before, after, 'remove'),
    restore: buffContributionRatio(before, after, 'restore'),
  }
})
const help = '数值以实际生效为准，因招式或受益者不同而变化时显示范围。覆盖率按当前伤害计算；不同增益可覆盖同一段伤害。全选只影响当前筛选结果，已选的其他项目保留。选择改变后自动一起重算，不把单项百分比相加，也不会修改方案。「移除」和当前伤害比，「加回」和移除后的伤害比。两者基准不同，百分比不只是正负号相反。基准为 0 时显示「—」。分析范围独立于排行筛选。'

function effectAmountLabel(stat: string, min: number, max: number) {
  const unit = buffStatUnitOf(stat) === 'flat' ? '' : '%'
  const format = (amount: number) => (amount > 0 ? '+' : '') + formatZoneDecimal(amount) + unit
  const first = format(min)
  const last = format(max)
  return first === last ? first : first + ' 至 ' + last
}

function coverageLabel(value: number | null) {
  if (value == null) return '—'
  if (value > 0 && value < 0.0001) return '<0.01%'
  if (value < 1 && value > 0.9999) return '>99.99%'
  return (value * 100).toFixed(2).replace(/\.00$/, '') + '%'
}

function contributionLabel(value: number | null) {
  if (value == null) return '—'
  const amount = Math.abs(value) * 100
  const percent = value !== 0 && amount < 0.01 ? '<0.01%' : amount.toFixed(2).replace(/\.00$/, '') + '%'
  return (value > 0 ? '+' : value < 0 ? '−' : '') + percent
}

function setSource(value: typeof source.value) {
  source.value = value
  category.value = null
}

function openAnalysis() {
  hitId.value = ''
  setSource(null)
  open.value = true
}

let controller: AbortController | undefined
function cancel() {
  controller?.abort()
  controller = undefined
  pending.value = ''
}

function changeSelection(ids: string[]) {
  cancel()
  error.value = ''
  without.value = undefined
  selected.value = ids
  if (ids.length) void run('removal')
}

function toggleSelection(id: string) {
  changeSelection(selectedIds.value.has(id)
    ? selected.value.filter(value => value !== id)
    : [...selected.value, id])
}

function toggleVisibleSelection() {
  if (!visibleIds.value.length) return
  const ids = new Set(visibleIds.value)
  changeSelection(allVisibleSelected.value
    ? selected.value.filter(id => !ids.has(id))
    : [...new Set([...selected.value, ...ids])])
}

function clearSelection() {
  changeSelection([])
}

async function run(kind: 'coverage' | 'removal') {
  cancel()
  error.value = ''
  without.value = undefined
  if (kind === 'coverage') report.value = undefined
  if (!open.value || !scope.value.lines.length || (kind === 'removal' && !selected.value.length)) return
  const task = new AbortController()
  controller = task
  pending.value = kind
  try {
    const range = scope.value
    const runtime = props.runtime
    if (kind === 'removal') {
      const total = await simulateEffectRemoval(range, runtime, selected.value, task.signal)
      if (!task.signal.aborted) without.value = total
    } else {
      const data = await analyzeBuffCoverage(range, runtime, task.signal)
      if (!task.signal.aborted) report.value = data
    }
  } catch (e) {
    if (!task.signal.aborted) error.value = e instanceof Error ? e.message : '本次分析未完成。'
  } finally {
    if (!task.signal.aborted) cancel()
  }
}

watch([open, hitId, () => props.analysis, () => props.runtime], () => {
  clearSelection()
  category.value = null
  if (hitId.value && !scope.value.lines.length) {
    hitId.value = ''
    return
  }
  void run('coverage')
})
watch(people, value => {
  if (typeof source.value === 'number' && !value.some(person => person.slot === source.value)) setSource(null)
})
onBeforeUnmount(cancel)
</script>

<template>
  <button v-if="!inline" type="button" class="arc-buff-open" aria-haspopup="dialog" @click="openAnalysis">
    <ArcadeIcon name="buff" :size="17" />增益分析
  </button>
  <button v-else type="button" class="analysis-toggle" :aria-expanded="open" @click="open ? open = false : openAnalysis()">
    <span>增益覆盖与贡献</span><span>{{ open ? '收起 −' : '展开 ＋' }}</span>
  </button>

  <ArcadeLayer v-if="open" open title="增益分析" icon="buff" :inline="inline" @close="open = false">
    <div class="arc-buffs" :class="{ 'buffs-inline': inline }">
      <div class="buff-controls">
        <div class="buff-heading">
          <InfoTip label="增益分析说明" title="增益分析" :text="help" />
          <select v-model="hitId" aria-label="增益分析范围">
            <option value="">全队 · 全流程</option>
            <option v-for="line in analysis.lines" :key="line.hit.id" :value="line.hit.id">
              第 {{ line.flowEntryIndex + 1 }} 项 · {{ team?.[line.slotIndex]?.name || '槽位 ' + (line.slotIndex + 1) }} · {{ line.hit.skill.name }}（单次）
            </option>
          </select>
          <button type="button" class="arc-btn buff-select-all" :class="{ 'arc-primary': allVisibleSelected }"
            :disabled="!visibleIds.length" :aria-pressed="allVisibleSelected" @click="toggleVisibleSelection">
            {{ allVisibleSelected ? '取消当前全选' : '全选当前列表' }}
          </button>
        </div>
        <nav v-if="people.length" class="arc-tabs buff-tabs" aria-label="增益来源">
          <button type="button" :aria-pressed="source === null" @click="setSource(null)">全部</button>
          <button v-for="person in people" :key="person.slot" type="button"
            :aria-pressed="source === person.slot" @click="setSource(person.slot)">{{ person.name }}</button>
          <button type="button" :aria-pressed="source === 'other'" @click="setSource('other')">其他来源</button>
        </nav>
        <nav v-if="typeof source === 'number' && categories.length" class="arc-tabs buff-tabs buff-subtabs" aria-label="角色增益分类">
          <button type="button" :aria-pressed="category === null" @click="category = null">全部</button>
          <button v-for="name in categories" :key="name" type="button" :aria-pressed="category === name"
            @click="category = name">{{ name }}</button>
        </nav>
        <h4>{{ sourceName ? sourceName + '的增益' : source === 'other' ? '其他来源' : '全部增益' }}</h4>
        <p v-if="problem || skipped" class="arc-explain" role="status">
          {{ problem }}<template v-if="skipped"> 未结算 {{ skipped }} 段，不计入分析。</template>
        </p>
      </div>

      <div class="arc-buff-list">
        <p v-if="!scope.lines.length" class="arc-explain">当前没有已结算的出手。</p>
        <p v-else-if="pending === 'coverage'" class="arc-explain" role="status">正在读取命中详情…</p>
        <p v-else-if="!visibleRows.length && !error" class="arc-explain">当前筛选下没有生效的增益。</p>
        <table v-if="visibleRows.length" class="arc-table">
          <thead><tr><th>增益效果</th><th>生效次数</th><th>覆盖伤害</th><th>覆盖率</th><th>选择</th></tr></thead>
          <tbody>
            <tr v-for="row in visibleRows" :key="row.effectId" :class="{ 'arc-chosen': selectedIds.has(row.effectId) }">
              <td><strong>{{ row.title }}</strong>
                <small>{{ row.providerName }} · <span v-if="row.element">{{ row.element }} </span>{{ buffStatLabelOf(row.stat) }}
                  <b class="buff-effect-amount">{{ effectAmountLabel(row.stat, row.minAmount, row.maxAmount) }}</b>
                </small>
              </td>
              <td>{{ row.count }}</td>
              <td>{{ formatInt(row.damage) }}</td>
              <td>{{ coverageLabel(row.coverage) }}</td>
              <td>
                <button type="button" class="arc-btn buff-select" :class="{ 'arc-primary': selectedIds.has(row.effectId) }"
                  :aria-pressed="selectedIds.has(row.effectId)"
                  :aria-label="'选择 ' + row.title + ' · ' + buffStatDisplayLabel(row.stat)" @click="toggleSelection(row.effectId)">
                  {{ selectedIds.has(row.effectId) ? '已选' : '选择' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <section v-if="pending === 'removal' || damageChange || error" class="buff-result" aria-live="polite">
        <p v-if="pending === 'removal'" class="arc-explain" role="status">试算中…</p>
        <p v-if="error" class="arc-explain" role="alert">{{ error }}
          <button type="button" class="arc-btn" @click="run(report ? 'removal' : 'coverage')">重试</button>
        </p>
        <div v-if="damageChange" class="arc-receipt buff-summary">
          <div class="arc-row buff-summary-head">
            <CalculatorAvatar v-if="singleSelection" :name="singleSelection.providerName"
              :avatar-image="singleSelection.avatar || (singleSelection.slot === null ? null : team?.[singleSelection.slot]?.avatar_image)" />
            <ArcadeIcon v-else name="buff" :size="24" />
            <b v-if="singleSelection">{{ singleSelection.title }} · {{ buffStatDisplayLabel(singleSelection.stat) }}</b>
            <b v-else>{{ selected.length }} 项增益合计</b>
          </div>
          <div class="arc-delta">
            <strong>移除后{{ hitId ? '本次' : '全队' }}伤害{{ damageChange.after < damageChange.before ? '减少' : damageChange.after > damageChange.before ? '增加' : '不变' }}</strong>
            <b>{{ formatInt(Math.abs(damageChange.after - damageChange.before)) }}</b>
            <div class="buff-percent-pair">
              <span class="buff-percent"><strong>移除</strong> {{ contributionLabel(damageChange.remove) }}</span>
              <span class="buff-percent"><strong>加回</strong> {{ contributionLabel(damageChange.restore) }}</span>
            </div>
          </div>
          <div>当前 <strong>{{ formatInt(damageChange.before) }}</strong>
            → 移除后 <strong>{{ formatInt(damageChange.after) }}</strong>
          </div>
        </div>
      </section>
    </div>
  </ArcadeLayer>
</template>

<style scoped>
.buff-controls, .buff-result { display: grid; gap: 8px; flex: none; }
.buff-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.buff-controls h4 { margin: 0; }
.buff-heading select { min-width: 0; max-width: calc(100% - 32px); }
.buff-select-all { margin-inline-start: auto; min-block-size: 36px; white-space: nowrap; }
.buff-tabs { border: 0; padding: 0; gap: 6px; }
.buff-subtabs button { font-size: .88em; }
.buff-summary { min-height: 0; }
.buff-summary-head b { min-width: 0; overflow-wrap: anywhere; }
.buff-summary-head :is(svg, .calculator-avatar) { flex: none; color: var(--arc-yellow, #ffdf57); }
.buff-percent-pair { display: inline-flex; flex-wrap: wrap; gap: 4px 12px; }
.buff-percent { white-space: nowrap; }
.buff-summary .buff-percent strong { color: #fff; font-size: 13px; }
.buff-summary .arc-delta span {
  color: var(--arc-yellow, #ffdf57);
  font-size: 18px;
  font-weight: 950;
  font-variant-numeric: tabular-nums;
}
.buffs-inline .buff-summary { background: #292b30; border: 1px solid #18191c; }
.buffs-inline .buff-summary-head { display: flex; align-items: center; gap: 8px; }
.buff-effect-amount { font-weight: 850; color: inherit; font-variant-numeric: tabular-nums; }
.buff-select { min-inline-size: 68px; block-size: 38px; white-space: nowrap; }
.arc-table td:last-child, .arc-table th:last-child { text-align: center; }
.analysis-toggle { display: flex; justify-content: space-between; width: 100%; padding: 10px; font: inherit; }
.buffs-inline { height: auto; min-height: 0; padding: 10px; background: var(--calc-card-bg, transparent); }
.buffs-inline .arc-buff-list { max-height: 25rem; background: transparent; }
.buffs-inline .arc-table small { color: inherit; opacity: .8; }
.buffs-inline tr.arc-chosen { background: #d9a42740; }
.buffs-inline button[aria-pressed='true'] { font-weight: 700; border-color: currentColor; }
</style>
