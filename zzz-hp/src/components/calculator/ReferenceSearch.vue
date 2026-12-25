<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { BUFF_APPLY_TARGET_LABELS, type BuffApplySituation, type BuffApplyTarget } from '@/types/calculator'
import { REFINEMENT_RANKS } from '@/utils/calculatorUi'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import ReferenceDetail from './ReferenceDetail.vue'
import {
  attributeName, matchesReference, rankText, referenceRows, sourceTypes,
  type ReferenceEntry, type ReferenceHit, type SourceType,
} from '@/components/calculator/calculatorReference'

const props = defineProps<{
  catalog: Record<SourceType, ReferenceEntry[]>
  team: Record<SourceType, Map<string, number>>
  previewRank: (entry: ReferenceEntry) => number
  scope: boolean
}>()
const emit = defineEmits<{ resetScope: [] }>()
const icons = { agent: 'team', wengine: 'gear', bangboo: 'star', disc: 'pie' } as const
const situations = { global: '全局', stagger: '失衡期', non_stagger: '非失衡期' } as const
const popular = ['critDmg', 'critRate', 'dmgBonus', 'reduceDefense', 'def', 'penRate', 'atk']
const query = ref('')
const source = ref<SourceType | ''>('')
const attribute = ref('')
const target = ref<BuffApplyTarget | ''>('')
const situation = ref<BuffApplySituation | ''>('')
const rank = ref(0)
const filtersOpen = ref(false)
const filterButton = ref<HTMLButtonElement>()
const closeButton = ref<HTMLButtonElement>()
async function toggleFilters(show: boolean) {
  filtersOpen.value = show
  await nextTick()
  const button = show ? closeButton.value : filterButton.value
  button?.focus({ preventScroll: true })
}
const help = ref(false)
const list = ref<HTMLElement>()
const rowIndex = ref(-1)
const preview = ref(0)
const cumulative = ref(false)

const rows = computed(() => Object.values(props.catalog).flatMap(entries => entries.flatMap(entry => {
  if (props.scope && !props.team[entry.kind].has(entry.id)) return []
  // 影画按获得层级列一次。每件音擎、邦布同时列出固定效果和一档精炼，避免重复五遍。
  const refinement = rank.value || props.previewRank(entry) || 1
  const groups = entry.kind === 'wengine' || entry.kind === 'bangboo'
    ? entry.groups.filter(group => !group.rank || group.rank === refinement) : entry.groups
  return referenceRows(entry, groups)
})))
const attributes = computed(() => {
  const options = new Set<string>(rows.value.map(row => row.effect.stat))
  if (attribute.value) options.add(attribute.value)
  return [...options].sort((a, b) => attributeName(a).localeCompare(attributeName(b), 'zh-CN'))
})
const matches = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return rows.value.filter(row =>
    (!source.value || source.value === row.entry.kind)
    && (!target.value || target.value === (row.effect.applyTarget ?? 'self'))
    && (!situation.value || situation.value === (row.effect.applySituation || 'global'))
    && (!words.length || matchesReference(row, words)))
})
const counts = computed(() => {
  const map = new Map<string, number>()
  for (const { effect } of matches.value) map.set(effect.stat, (map.get(effect.stat) ?? 0) + 1)
  return map
})
const results = computed(() => attribute.value
  ? matches.value.filter(row => row.effect.stat === attribute.value)
  : matches.value)
const sourceCount = computed(() => new Set(results.value.map(row => row.entry)).size)
const highlight = computed(() => results.value[rowIndex.value])
const activeFilters = computed(() => [
  attribute.value && attributeName(attribute.value),
  target.value && BUFF_APPLY_TARGET_LABELS[target.value],
  source.value && sourceTypes[source.value],
  situation.value && situations[situation.value],
  rank.value ? '精 ' + rank.value : '',
].filter(Boolean))
const batch = 60
const limit = ref(batch)
watch(results, () => {
  limit.value = batch
  rowIndex.value = -1
  if (list.value) list.value.scrollTop = 0
}, { flush: 'pre' })

function showMore() {
  const el = list.value
  if (el && limit.value < results.value.length && el.scrollHeight - el.clientHeight - el.scrollTop < 350) limit.value += batch
}
function reset() {
  query.value = ''
  source.value = ''
  target.value = ''
  situation.value = ''
  rank.value = 0
  attribute.value = ''
}
function lookup(stat: string) {
  rowIndex.value = -1
  filtersOpen.value = false
  reset()
  attribute.value = stat
}
function open(index: number) {
  const row = results.value[index]
  if (!row) return
  rowIndex.value = index
  preview.value = row.rank
  cumulative.value = false
}
function rowTitle(row: ReferenceHit) {
  return [row.entry.name, rankText(row.entry.kind, row.rank), row.block.name, row.label, row.amount,
    row.target, row.condition, row.explanation].filter(Boolean).join(' · ')
}
defineExpose({ lookup })
</script>

<template>
  <div class="ref-layout ref-search">
    <aside class="ref-panel ref-facets" :class="{ 'filters-open': filtersOpen }"
      @keydown.esc="filtersOpen && toggleFilters(false)">
      <header class="ref-head">
        <h3><i><ArcadeIcon name="gear" /></i>筛选条件</h3>
        <button type="button" class="ref-reset" @click="reset">重置</button>
        <button ref="closeButton" type="button" class="ref-mobile" aria-label="关闭筛选" @click="toggleFilters(false)"><ArcadeIcon name="x" /></button>
      </header>
      <div class="ref-body ref-fields">
        <div class="ref-group">
          <h4>来源类型</h4>
          <div class="ref-chips ref-categories">
            <button v-for="(label, kind) in sourceTypes" :key="kind" type="button" :aria-pressed="source === kind"
              @click="source = source === kind ? '' : kind"><ArcadeIcon :name="icons[kind]" :size="16" />{{ label }}</button>
          </div>
        </div>
        <div class="ref-group">
          <h4>增益属性</h4>
          <select v-model="attribute" aria-label="全部增益属性">
            <option value="">全部增益（{{ matches.length }}）</option>
            <option v-for="stat in attributes" :key="stat" :value="stat">{{ attributeName(stat) }}（{{ counts.get(stat) || 0 }}）</option>
          </select>
          <button v-for="stat in popular" :key="stat" type="button" class="ref-facet"
            :aria-pressed="attribute === stat" @click="attribute = attribute === stat ? '' : stat">
            {{ attributeName(stat) }}<b>{{ counts.get(stat) || 0 }}</b>
          </button>
        </div>
        <div class="ref-group">
          <h4>作用对象</h4>
          <div class="ref-chips">
            <button type="button" :aria-pressed="!target" @click="target = ''">全部</button>
            <button v-for="(label, value) in BUFF_APPLY_TARGET_LABELS" :key="value" type="button"
              :aria-pressed="target === value" @click="target = target === value ? '' : value">{{ label }}</button>
          </div>
        </div>
        <div class="ref-group">
          <h4>生效阶段</h4>
          <div class="ref-chips">
            <button type="button" :aria-pressed="!situation" @click="situation = ''">全部</button>
            <button v-for="(label, value) in situations" :key="value" type="button"
              :aria-pressed="situation === value" @click="situation = situation === value ? '' : value">{{ label }}</button>
          </div>
        </div>
        <div class="ref-group">
          <h4>音擎与邦布</h4>
          <select v-model="rank" aria-label="精炼等级">
            <option :value="0">跟随预览等级</option>
            <option v-for="n in REFINEMENT_RANKS" :key="n" :value="n">精 {{ n }}</option>
          </select>
        </div>
      </div>
      <button type="button" class="ref-mobile arc-btn arc-primary" @click="toggleFilters(false)">查看 {{ results.length }} 条</button>
    </aside>

    <div class="ref-panel ref-results">
      <header class="ref-head">
        <h3><i><ArcadeIcon name="buff" /></i>增益来源</h3>
        <span class="ref-count" aria-live="polite">{{ results.length }}</span>
        <input v-model="query" type="search" placeholder="搜增益、来源或条件" aria-label="检索增益" />
      </header>
      <div class="ref-mobile ref-quick">
        <button ref="filterButton" type="button" class="arc-btn" :aria-expanded="filtersOpen" @click="toggleFilters(true)">
          <ArcadeIcon name="gear" :size="15" />筛选 {{ activeFilters.length || '' }}
        </button>
        <button v-if="activeFilters.length" class="ref-selected-filters" type="button"
          :aria-label="'已选筛选条件，' + activeFilters.join('、')" @click="toggleFilters(true)">
          <span v-for="label in activeFilters.slice(0, 2)" :key="label">{{ label }}</span>
          <b v-if="activeFilters.length > 2">+{{ activeFilters.length - 2 }}</b>
        </button>
        <template v-else>
          <button v-for="stat in popular.slice(0, 2)" :key="stat" type="button"
            @click="attribute = stat">{{ attributeName(stat) }}</button>
        </template>
        <button type="button" @click="reset">重置</button>
      </div>
      <div class="ref-columns ref-captions">
        <span>来源对象</span><span>增益 / 招式</span><span>数值</span><span>对象</span><span>生效条件</span>
      </div>
      <div ref="list" class="ref-body ref-hits" @scroll.passive="showMore">
        <button v-for="(row, index) in results.slice(0, limit)" :key="row.key" type="button" class="ref-columns ref-hit"
          :title="rowTitle(row)" @click="open(index)">
          <span class="ref-source">
            <CalculatorAvatar :avatar-image="row.entry.avatar" :name="row.entry.name" />
            <span class="ref-lines"><strong>{{ row.entry.name }}</strong>
              <small>{{ sourceTypes[row.entry.kind] }} · {{ rankText(row.entry.kind, row.rank) }}</small>
            </span>
          </span>
          <span class="ref-lines"><strong>{{ row.label }}</strong><small>{{ row.block.name || row.entry.name }}</small></span>
          <strong>{{ row.amount }}</strong>
          <span>{{ row.target }}</span>
          <span>{{ row.condition }}</span>
          <ArcadeIcon name="go" :size="16" />
        </button>
        <div v-if="!results.length" class="ref-empty">
          <ArcadeIcon name="empty" :size="32" /><b>没有匹配的增益</b>
          <button type="button" class="arc-btn" @click="reset(); emit('resetScope')">重置筛选</button>
        </div>
      </div>
      <footer class="ref-results-footer">
        <span>共 <b>{{ sourceCount }}</b> 个来源 · {{ results.length }} 条效果</span>
        <button type="button" class="ref-note-btn" @click="help = true"><ArcadeIcon name="book" :size="16" />检索说明</button>
      </footer>
    </div>

    <ArcadeLayer v-if="highlight" open kind="sheet" class="ref-source-layer" icon="buff" title="来源详情" @close="rowIndex = -1">
      <template #actions>
        <button type="button" class="ref-return" @click="rowIndex = -1"><ArcadeIcon name="back" :size="16" />返回结果</button>
        <span class="ref-page">{{ rowIndex + 1 }} / {{ results.length }}</span>
        <button type="button" class="ref-prev" aria-label="上一个来源" :disabled="rowIndex === 0" @click="open(rowIndex - 1)"><ArcadeIcon name="go" /></button>
        <button type="button" aria-label="下一个来源" :disabled="rowIndex + 1 === results.length" @click="open(rowIndex + 1)"><ArcadeIcon name="go" /></button>
      </template>
      <ReferenceDetail v-model:rank="preview" v-model:cumulative="cumulative" :entry="highlight.entry"
        :equipped="team[highlight.entry.kind].get(highlight.entry.id)" :focus-key="highlight.key" @lookup="lookup" />
    </ArcadeLayer>
    <ArcadeLayer v-if="help" open kind="sheet" class="ref-help" icon="list" title="检索说明" @close="help = false">
      <dl>
        <dt>按增益找来源</dt><dd>输入属性、名称、招式或生效条件，可用空格组合关键词。支持「爆伤」「减防」等简写。点结果可定位对应的效果。</dd>
        <dt>影画与精炼</dt><dd>影画按获得增益的层级各列一次。音擎和邦布显示固定增益与一档精炼，默认跟随资料预览，未选时用队内等级或精 1。可在筛选中指定等级。</dd>
        <dt>作用范围</dt><dd>仅检索有数值配置的增益。全局表示不限制失衡阶段，具体发动条件请看注释。转模、叠层和按人数变化的数值在详情中说明。</dd>
        <dt>当前队伍</dt><dd>筛选队内来源，保留所有影画和套装层级。查询结果不会改动配置，也不代表增益已在当前流程生效。</dd>
      </dl>
    </ArcadeLayer>
  </div>
</template>
