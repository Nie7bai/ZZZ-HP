<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, watch } from 'vue'
import type { AgentBuffDoc, WengineBuffDoc, BangbooBuffDoc, DriveDiscBuffDoc } from '@/types/calculator'
import InfoTip from '@/components/common/InfoTip.vue'
import type { TeamSlot } from './DamageCalcPage.vue'
import ArcadeIcon from './ArcadeIcon.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import ReferenceDetail from './ReferenceDetail.vue'
import ReferenceSearch from './ReferenceSearch.vue'
import {
  rankText, referenceCatalog, sourceTypes, teamReferences,
  type ReferenceEntry, type SourceType,
} from '@/components/calculator/calculatorReference'

const props = defineProps<{
  agents: AgentBuffDoc[]
  wengines: WengineBuffDoc[]
  bangboos: BangbooBuffDoc[]
  driveDiscs: DriveDiscBuffDoc[]
  slots: TeamSlot[]
  active: number
  bangbooId: string
  bangbooRefine: number
}>()
const catalog = computed(() => referenceCatalog(props))
const team = computed(() => teamReferences(props.slots, props.active, props.bangbooId, props.bangbooRefine))
const scope = ref(false)
const category = ref<SourceType>('agent')
const searching = ref(false)
const hasSearched = ref(false)
const search = ref<InstanceType<typeof ReferenceSearch>>()
const scroll = ref<HTMLElement>()
const filters = ref<HTMLDivElement>()
const directory = ref<HTMLElement>()
const compact = ref(false)
const makeFilter = () => ({ query: '', profession: '', element: '', rarity: '', selected: '', scroll: null as number | null })
const saved = reactive({ agent: makeFilter(), wengine: makeFilter(), bangboo: makeFilter(), disc: makeFilter() })
const filter = computed(() => saved[category.value])
const cumulative = ref(true)
const levels = reactive(new Map<string, number>())

function previewRank(entry: ReferenceEntry) {
  const key = entry.kind + '/' + entry.id
  return levels.get(key) ?? (entry.kind === 'disc' ? 0 :
    team.value[entry.kind].get(entry.id) ?? (entry.kind === 'agent' ? 0 : 1))
}
const preview = computed({
  get: () => selected.value ? previewRank(selected.value) : 0,
  set: (value: number) => {
    const item = selected.value
    if (item) levels.set(item.kind + '/' + item.id, value)
  },
})

const filterOptions = computed(() => {
  const entries = catalog.value[category.value]
  return (['profession', 'element', 'rarity'] as const).map(key => ({
    key, label: { profession: '特性', element: '属性', rarity: '稀有度' }[key],
    choices: [...new Set(entries.map(entry => entry[key]).filter((s): s is string => !!s))],
  })).filter(group => group.choices.length)
})
const filtered = computed(() => {
  const f = filter.value
  const terms = f.query.toLowerCase().trim().split(/\s+/)
  return catalog.value[category.value].filter(entry => {
    if (scope.value && !team.value[entry.kind].has(entry.id)) return false
    if (filterOptions.value.some(({ key }) => f[key] && f[key] !== entry[key])) return false
    const text = [entry.name, entry.meta, entry.id].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
})
const selected = computed(() => {
  const kind = category.value
  const list = filtered.value
  const slot = props.slots[props.active]
  const preferred = { agent: slot?.agentId, wengine: slot?.wengineId, bangboo: props.bangbooId, disc: slot?.fourPieceDriveDiscId }
  return list.find(entry => entry.id === filter.value.selected)
    ?? list.find(entry => entry.id === preferred[kind])
    ?? list.find(entry => team.value[kind].has(entry.id)) ?? list[0]
})

function resetAttributes() {
  Object.assign(filter.value, { profession: '', element: '', rarity: '' })
}
function reset() {
  resetAttributes()
  filter.value.query = ''
  scope.value = false
}
function closeFilters() {
  filters.value?.hidePopover?.()
}
function closeDirectory() {
  closeFilters()
  if (compact.value) directory.value?.hidePopover?.()
}
onDeactivated(closeDirectory)

function switchTab(kind?: SourceType) {
  closeDirectory()
  if (!searching.value && scroll.value) filter.value.scroll = scroll.value.scrollTop
  if (kind) category.value = kind
  else hasSearched.value = true
  searching.value = !kind
}
async function lookup(stat: string) {
  switchTab()
  await nextTick()
  search.value?.lookup(stat)
}
function revealSelected() {
  const body = scroll.value
  const current = body?.querySelector('[aria-pressed="true"]')
  if (!body || !current) return
  const item = current.getBoundingClientRect()
  const box = body.getBoundingClientRect()
  if (item.top < box.top || item.bottom > box.bottom) body.scrollTop += item.top - box.top - 4
}
// 只跟随原本可见的选中项，手动浏览到其它位置后不抢回目录。
let followSelection = true
let previousWidth = 0
let previousHeight = 0
function rememberVisibility() {
  const body = scroll.value
  if (!body || !body.clientHeight || body.clientWidth !== previousWidth || body.clientHeight !== previousHeight) return
  const item = body.querySelector('[aria-pressed="true"]')?.getBoundingClientRect()
  const area = body.getBoundingClientRect()
  followSelection = !!item && item.bottom > area.top && item.top < area.bottom
}
function resizeDirectory() {
  const body = scroll.value
  if (!body?.clientHeight) return
  previousWidth = body.clientWidth
  previousHeight = body.clientHeight
  if (followSelection) revealSelected()
  rememberVisibility()
}
function pickEntry(id: string) {
  filter.value.selected = id
  followSelection = true
  closeDirectory()
}

let observer: ResizeObserver | undefined
let shortScreen: MediaQueryList | undefined
function syncLayout() {
  closeDirectory()
  compact.value = !!shortScreen?.matches
}
onMounted(() => {
  shortScreen = window.matchMedia?.('(max-width: 670px) and (max-height: 750px), (max-height: 540px)')
  syncLayout()
  shortScreen?.addEventListener('change', syncLayout)
  if (scroll.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(resizeDirectory)
    observer.observe(scroll.value)
  }
  revealSelected()
})
onBeforeUnmount(() => {
  shortScreen?.removeEventListener('change', syncLayout)
  observer?.disconnect()
})
watch(() => props.active, revealSelected, { flush: 'post' })
watch([category, searching, filtered], ([kind, inSearch], [previous, wasSearching]) => {
  if (inSearch || !scroll.value) return
  const savedTop = filter.value.scroll
  if ((kind !== previous || wasSearching) && savedTop !== null) {
    scroll.value.scrollTop = savedTop
    rememberVisibility()
    return
  }
  followSelection = true
  scroll.value.scrollTop = 0
  revealSelected()
}, { flush: 'post' })
watch(scope, () => {
  for (const f of Object.values(saved)) f.scroll = null
})
</script>

<template>
  <section id="damage-reference" class="arc-reference" aria-label="增益资料库">
    <header class="arc-toolbar ref-toolbar">
      <div class="ref-title">
        <h2>资料库</h2>
        <InfoTip label="资料库说明" title="资料库">
          <dl class="arc-tip-guide">
            <dt>查阅</dt><dd>切换影画、精炼和套装只改变预览。上方队伍保留实际配置。</dd>
            <dt>检索</dt><dd>点属性数值，查找也提供这项增益的来源。点结果可以查看原文与生效限制。</dd>
            <dt>当前队伍</dt><dd>只显示已编入的角色和装备，仍可查看各层级。查到的效果不一定已在流程中生效。</dd>
          </dl>
        </InfoTip>
      </div>
      <nav aria-label="资料分类">
        <button v-for="(label, kind) in sourceTypes" :key="kind" type="button"
          :aria-pressed="!searching && category === kind" @click="switchTab(kind)">{{ label }}</button>
        <button type="button" :aria-pressed="searching" class="ref-lookup" @click="switchTab()">
          <ArcadeIcon name="enemy" :size="17" />增益检索
        </button>
      </nav>
      <button type="button" class="arc-btn ref-scope" :class="{ 'arc-primary': scope }" :aria-pressed="scope" @click="scope = !scope">
        <ArcadeIcon :name="scope ? 'check' : 'team'" :size="18" />当前队伍
      </button>
    </header>

    <div v-show="!searching" class="ref-layout" :class="{ 'ref-compact': compact }">
      <div id="ref-directory" ref="directory" class="ref-panel ref-index" :popover="compact ? 'auto' : undefined"
        @toggle="resizeDirectory">
        <header class="ref-head">
          <h3><i><ArcadeIcon name="list" /></i>{{ sourceTypes[category] }}目录</h3>
          <span class="ref-count">{{ filtered.length }}</span>
          <button v-if="filterOptions.length" type="button" class="arc-btn"
            :class="{ 'arc-primary': filterOptions.some(g => filter[g.key]) }" popovertarget="ref-filters">
            <ArcadeIcon name="gear" :size="16" />筛选
          </button>
          <button v-if="compact" class="arc-dismiss" type="button" aria-label="关闭目录" @click="closeDirectory">
            <ArcadeIcon name="x" :size="16" />
          </button>
        </header>
        <div id="ref-filters" ref="filters" class="ref-popover" popover="auto">
          <div v-for="group in filterOptions" :key="group.key" class="ref-group">
            <h4>{{ group.label }}</h4>
            <div class="ref-chips">
              <button v-for="value in ['', ...group.choices]" :key="value" type="button"
                :aria-pressed="filter[group.key] === value" @click="filter[group.key] = filter[group.key] === value ? '' : value">{{ value || '全部' }}</button>
            </div>
          </div>
          <footer>
            <button type="button" @click="resetAttributes">清除条件</button>
            <button type="button" class="arc-btn arc-primary" @click="closeFilters">查看 {{ filtered.length }} 项</button>
          </footer>
        </div>
        <div class="ref-find">
          <input v-model="filter.query" type="search" :aria-label="'搜索' + sourceTypes[category]"
            :placeholder="category === 'agent' ? '搜索角色、属性或特性' : '搜索' + sourceTypes[category] + '名称'" />
        </div>
        <div ref="scroll" class="ref-body ref-entries" @scroll="rememberVisibility">
          <button v-for="entry in filtered" :key="entry.kind + entry.id" type="button" class="ref-item"
            :aria-pressed="entry.id === selected?.id" :title="entry.name" @click="pickEntry(entry.id)">
            <CalculatorAvatar :avatar-image="entry.avatar" :name="entry.name" />
            <span class="ref-lines"><strong>{{ entry.name }}</strong><small>{{ entry.meta }}</small></span>
            <span v-if="team[entry.kind].has(entry.id)" class="ref-count ref-owned">
              <ArcadeIcon name="team" :size="13" />{{ rankText(entry.kind, team[entry.kind].get(entry.id)!) }}
            </span>
            <ArcadeIcon name="go" :size="16" />
          </button>
          <div v-if="!filtered.length" class="ref-empty">
            <b>没有匹配的{{ sourceTypes[category] }}</b>
            <button type="button" class="arc-btn" @click="reset">重置筛选</button>
          </div>
        </div>
      </div>
      <div class="ref-panel">
        <ReferenceDetail v-if="selected" v-model:rank="preview" v-model:cumulative="cumulative" :entry="selected"
          :equipped="team[category].get(selected.id)" @lookup="lookup">
          <template v-if="compact" #directory>
            <button type="button" class="arc-btn ref-open-index" popovertarget="ref-directory">
              {{ sourceTypes[category] }}目录 <ArcadeIcon name="go" :size="15" />
            </button>
          </template>
        </ReferenceDetail>
        <div v-else class="ref-empty">
          <ArcadeIcon name="book" :size="34" />暂无可查阅的资料
          <button v-if="compact" type="button" class="arc-btn" popovertarget="ref-directory">打开目录</button>
        </div>
      </div>
    </div>

    <ReferenceSearch v-if="hasSearched" v-show="searching" ref="search" :catalog="catalog" :team="team" :scope="scope"
      :preview-rank="previewRank" @reset-scope="scope = false" />
  </section>
</template>
