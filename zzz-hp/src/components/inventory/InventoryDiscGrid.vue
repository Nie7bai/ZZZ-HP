<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { discOptions, discMainValue, discRollValues, type DriveDiscPiece } from '@/utils/driveDiscBuild'
import { AFFIX_COUNT_FIELDS } from '@/utils/affixPanelCalc'
import type { InventoryItem } from '@/utils/discInventory'
import type { DiscSetItem } from '@/components/calculator/discDisplay'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import ArcadeLayer from '@/components/calculator/ArcadeLayer.vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'

const props = defineProps<{
  items: InventoryItem[]
  sets: DiscSetItem[]
  hideFilters?: boolean
}>()

const UNTAGGED_KEY = '__UNTAGGED__'

const selectedSets = ref<string[]>([])
const selectedSlots = ref<number[]>([])
const selectedRanks = ref<string[]>([])
const selectedMains = ref<string[]>([])
const selectedSubs = ref<string[]>([])
const selectedTags = ref<string[]>([])
const order = ref('new')
const limit = ref(48)

const setPickerOpen = ref(false)
const setSearch = ref('')
const openPopover = ref<'' | 'main' | 'sub' | 'tag'>('')
const filterPanelRef = ref<HTMLElement | null>(null)

const byId = computed(() => new Map(props.sets.map((d) => [d.id, d])))
const validSets = computed(() => props.sets.filter((s) => s.id !== 'none'))
const searchedSets = computed(() => {
  const q = setSearch.value.trim().toLowerCase()
  if (!q) return validSets.value
  return validSets.value.filter((s) => s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q))
})

const mainOptions = new Map(
  [1, 2, 3, 4, 5, 6].flatMap((i) => discOptions(i, 'S').map((o) => [o.id, o.label] as const)),
)
const subLabels = new Map(AFFIX_COUNT_FIELDS.map((f) => [f.key, f.label]))

const tagOptions = computed(() => {
  const custom = new Set<string>()
  for (const item of props.items) {
    if (item.tag) custom.add(item.tag)
  }
  const list: { value: string; label: string }[] = [
    { value: '扫盘', label: '扫盘' },
    { value: UNTAGGED_KEY, label: '无标签（手动）' },
  ]
  for (const tag of [...custom].sort()) {
    if (tag !== '扫盘') list.push({ value: tag, label: tag })
  }
  return list
})

function toggleValue<T>(list: T[], val: T) {
  const idx = list.indexOf(val)
  if (idx >= 0) list.splice(idx, 1)
  else list.push(val)
}

function subValue(p: DriveDiscPiece, key: string) {
  const field = p.subs.find((s) => s.key === key)
  return field ? Number(((field.upgrades + 1) * discRollValues[p.rank][field.key]).toFixed(3)) : 0
}

function unit(key: string) {
  return /Flat$|^mastery$|^pen$/.test(key) ? '' : '%'
}

const hasActiveFilters = computed(
  () =>
    selectedSets.value.length > 0 ||
    selectedSlots.value.length > 0 ||
    selectedRanks.value.length > 0 ||
    selectedMains.value.length > 0 ||
    selectedSubs.value.length > 0 ||
    selectedTags.value.length > 0,
)

function openSetPicker() {
  setSearch.value = ''
  setPickerOpen.value = true
}

function clearAllFilters() {
  selectedSets.value = []
  selectedSlots.value = []
  selectedRanks.value = []
  selectedMains.value = []
  selectedSubs.value = []
  selectedTags.value = []
  openPopover.value = ''
}

function summarizeSelection(values: string[], labelOf: (v: string) => string, emptyText: string) {
  if (!values.length) return emptyText
  const names = values.map(labelOf)
  const head = names.slice(0, 2).join('、')
  return names.length > 2 ? `${head} +${names.length - 2}` : head
}

const mainSummary = computed(() =>
  summarizeSelection(selectedMains.value, (id) => mainOptions.get(id) ?? id, '主属性（多选）'),
)
const subSummary = computed(() =>
  summarizeSelection(selectedSubs.value, (key) => subLabels.get(key as keyof typeof discRollValues.S) ?? key, '副属性（多选）'),
)
const tagSummary = computed(() =>
  summarizeSelection(
    selectedTags.value,
    (v) => (v === UNTAGGED_KEY ? '无标签' : v),
    '标签（多选）',
  ),
)

const filtered = computed(() => {
  const result = props.items
    .filter((item) => {
      const p = item.piece
      if (selectedSets.value.length && !selectedSets.value.includes(p.setId)) return false
      if (selectedSlots.value.length && !selectedSlots.value.includes(p.slot)) return false
      if (selectedRanks.value.length && !selectedRanks.value.includes(p.rank)) return false
      if (selectedMains.value.length && !selectedMains.value.includes(p.main)) return false
      if (
        selectedSubs.value.length &&
        !selectedSubs.value.every((key) => p.subs.some((s) => s.key === key))
      )
        return false
      if (selectedTags.value.length) {
        const key = item.tag || UNTAGGED_KEY
        if (!selectedTags.value.includes(key)) return false
      }
      return true
    })
    .reverse()
  if (order.value === 'level') result.sort((a, b) => b.piece.level - a.piece.level)
  else if (order.value !== 'new')
    result.sort((a, b) => subValue(b.piece, order.value) - subValue(a.piece, order.value))
  return result
})

watch(filtered, () => {
  limit.value = 48
})

function onDocumentClick(event: MouseEvent) {
  if (!openPopover.value) return
  const target = event.target as Node | null
  if (target && filterPanelRef.value?.contains(target)) {
    const insideWrap = (target as HTMLElement).closest?.('.wh-multi-pop-wrap')
    if (insideWrap) return
  }
  openPopover.value = ''
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && openPopover.value) {
    openPopover.value = ''
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onDocumentKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<template>
  <div class="wh-grid-root">
    <div v-if="!hideFilters" ref="filterPanelRef" class="wh-filter-panel">
      <div class="wh-filter-row">
        <div class="wh-filter-group">
          <span class="wh-filter-label">套装</span>
          <button
            type="button"
            class="wh-pop-trigger"
            :class="{ 'has-value': selectedSets.length > 0 }"
            @click="openSetPicker"
          >
            <ArcadeIcon name="grid" :size="14" />
            筛选套装（搜索多选）
            <span v-if="selectedSets.length" class="wh-count-badge">{{ selectedSets.length }}</span>
          </button>
          <div v-if="selectedSets.length" class="wh-selected-tags">
            <span v-for="id in selectedSets" :key="id" class="wh-set-tag">
              <CalculatorAvatar
                v-if="byId.has(id)"
                class="wh-set-tag-icon"
                aria-hidden="true"
                :avatar-image="byId.get(id)?.avatar_image"
                :name="byId.get(id)?.name || id"
              />
              {{ byId.get(id)?.name ?? id }}
              <button
                type="button"
                aria-label="移除套装筛选"
                @click="toggleValue(selectedSets, id)"
              >
                ×
              </button>
            </span>
          </div>
        </div>

        <div class="wh-filter-right">
          <select v-model="order" class="wh-sort-select" aria-label="排序">
            <option value="new">最新入库</option>
            <option value="level">等级从高到低</option>
            <option v-for="f in AFFIX_COUNT_FIELDS" :key="f.key" :value="f.key">
              副属性 · {{ f.label }} ↓
            </option>
          </select>
          <button
            type="button"
            class="wh-clear-filters"
            :disabled="!hasActiveFilters"
            @click="clearAllFilters"
          >
            清空筛选
          </button>
          <span class="wh-filters-count">{{ filtered.length }} / {{ items.length }} 张</span>
        </div>
      </div>

      <div class="wh-filter-row">
        <div class="wh-filter-group" role="group" aria-label="筛选位置">
          <span class="wh-filter-label">位置</span>
          <button
            v-for="i in 6"
            :key="i"
            type="button"
            class="wh-chip-btn"
            :aria-pressed="selectedSlots.includes(i)"
            @click="toggleValue(selectedSlots, i)"
          >
            {{ i }}号
          </button>
        </div>

        <div class="wh-filter-group" role="group" aria-label="筛选品质">
          <span class="wh-filter-label">品质</span>
          <button
            v-for="r in ['S', 'A', 'B']"
            :key="r"
            type="button"
            class="wh-chip-btn"
            :aria-pressed="selectedRanks.includes(r)"
            @click="toggleValue(selectedRanks, r)"
          >
            {{ r }}
          </button>
        </div>

        <div class="wh-multi-pop-wrap">
          <button
            type="button"
            class="wh-pop-trigger"
            :class="{ 'has-value': selectedMains.length > 0 }"
            :aria-expanded="openPopover === 'main'"
            @click="openPopover = openPopover === 'main' ? '' : 'main'"
          >
            <span>{{ mainSummary }}</span>
            <span v-if="selectedMains.length" class="wh-count-badge">{{ selectedMains.length }}</span>
            <ArcadeIcon name="down" :size="13" />
          </button>
          <div v-if="openPopover === 'main'" class="wh-pop-menu" role="region" aria-label="主属性多选">
            <div class="wh-pop-grid">
              <label v-for="[id, label] in mainOptions" :key="id" class="wh-pop-opt">
                <input
                  type="checkbox"
                  :checked="selectedMains.includes(id)"
                  @change="toggleValue(selectedMains, id)"
                />
                <span>{{ label }}</span>
              </label>
            </div>
            <div class="wh-pop-foot">
              <span>勾选多项取并集</span>
              <button type="button" @click="selectedMains = []">清空</button>
            </div>
          </div>
        </div>

        <div class="wh-multi-pop-wrap">
          <button
            type="button"
            class="wh-pop-trigger"
            :class="{ 'has-value': selectedSubs.length > 0 }"
            :aria-expanded="openPopover === 'sub'"
            @click="openPopover = openPopover === 'sub' ? '' : 'sub'"
          >
            <span>{{ subSummary }}</span>
            <span v-if="selectedSubs.length" class="wh-count-badge">{{ selectedSubs.length }}</span>
            <ArcadeIcon name="down" :size="13" />
          </button>
          <div v-if="openPopover === 'sub'" class="wh-pop-menu" role="region" aria-label="副属性多选">
            <div class="wh-pop-grid">
              <label v-for="f in AFFIX_COUNT_FIELDS" :key="f.key" class="wh-pop-opt">
                <input
                  type="checkbox"
                  :checked="selectedSubs.includes(f.key)"
                  @change="toggleValue(selectedSubs, f.key)"
                />
                <span>{{ f.label }}</span>
              </label>
            </div>
            <div class="wh-pop-foot">
              <span>同时包含所选副属性</span>
              <button type="button" @click="selectedSubs = []">清空</button>
            </div>
          </div>
        </div>

        <div class="wh-multi-pop-wrap">
          <button
            type="button"
            class="wh-pop-trigger"
            :class="{ 'has-value': selectedTags.length > 0 }"
            :aria-expanded="openPopover === 'tag'"
            @click="openPopover = openPopover === 'tag' ? '' : 'tag'"
          >
            <span>{{ tagSummary }}</span>
            <span v-if="selectedTags.length" class="wh-count-badge">{{ selectedTags.length }}</span>
            <ArcadeIcon name="down" :size="13" />
          </button>
          <div v-if="openPopover === 'tag'" class="wh-pop-menu wh-pop-menu-narrow" role="region" aria-label="标签多选">
            <div class="wh-pop-list">
              <label v-for="opt in tagOptions" :key="opt.value" class="wh-pop-opt">
                <input
                  type="checkbox"
                  :checked="selectedTags.includes(opt.value)"
                  @change="toggleValue(selectedTags, opt.value)"
                />
                <span>{{ opt.label }}</span>
              </label>
            </div>
            <div class="wh-pop-foot">
              <span>区分扫盘与手动盘</span>
              <button type="button" @click="selectedTags = []">清空</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="!filtered.length" class="wh-empty-box">
      <p class="wh-empty-tip">
        {{ items.length ? '没有符合当前条件的驱动盘。' : '仓库为空，先新增、导入或通过 OCR 扫盘收录。' }}
      </p>
      <div v-if="!items.length && $slots['empty-actions']" class="wh-empty-actions">
        <slot name="empty-actions" />
      </div>
    </div>

    <div v-else class="wh-cards">
      <article v-for="item in filtered.slice(0, limit)" :key="item.piece.id" class="wh-disc-card">
        <header class="wh-card-head">
          <div class="wh-disc-title">
            <CalculatorAvatar
              v-if="byId.has(item.piece.setId)"
              class="wh-disc-icon"
              aria-hidden="true"
              :avatar-image="byId.get(item.piece.setId)?.avatar_image"
              :name="byId.get(item.piece.setId)?.name || '盘'"
            />
            <span v-else class="wh-disc-icon-fallback" aria-hidden="true">?</span>
            <div class="wh-disc-title-text">
              <b :title="byId.get(item.piece.setId)?.name ?? '未知套装 ' + item.piece.setId">
                {{ byId.get(item.piece.setId)?.name ?? '未知套装 ' + item.piece.setId }}
              </b>
              <span>{{ item.piece.slot }} 号位</span>
            </div>
          </div>
          <span class="wh-rank-badge" :class="'rank-' + item.piece.rank">
            {{ item.piece.rank }} · Lv.{{ item.piece.level }}
          </span>
        </header>

        <div class="wh-main-stat">
          <strong>
            {{ item.piece.element || '' }}{{ mainOptions.get(item.piece.main) }} +{{
              discMainValue(item.piece)
            }}{{ unit(item.piece.main) }}
          </strong>
          <small>主属性</small>
        </div>

        <div class="wh-stats">
          <div
            v-for="s in item.piece.subs"
            :key="s.key"
            class="wh-stat-cell"
            :class="{ hi: s.upgrades + 1 >= 3 }"
          >
            <span class="wh-stat-name">
              {{ subLabels.get(s.key) }} +{{ subValue(item.piece, s.key) }}{{ unit(s.key) }}
            </span>
            <span class="wh-roll-pill">{{ s.upgrades + 1 }}条</span>
          </div>
        </div>

        <div class="wh-disc-meta">
          <small class="wh-disc-id" :title="item.piece.id">{{ item.piece.id }}</small>
          <div class="wh-meta-badges">
            <span
              v-if="item.tag"
              class="wh-tag-badge"
              :class="{ 'is-scan': item.tag === '扫盘' }"
            >
              {{ item.tag }}
            </span>
            <span v-if="item.locked" class="wh-lock-badge">
              <ArcadeIcon name="lock" :size="11" />已锁定
            </span>
          </div>
        </div>

        <footer v-if="$slots.default" class="wh-card-footer">
          <slot :item="item" />
        </footer>
      </article>
    </div>

    <button
      v-if="filtered.length > limit"
      type="button"
      class="wh-load-more"
      @click="limit += 48"
    >
      显示更多（剩余 {{ filtered.length - limit }} 张）
    </button>

    <ArcadeLayer
      :open="setPickerOpen"
      kind="sheet"
      icon="grid"
      title="选择驱动盘套装（多选）"
      class="wh-set-picker-layer"
      @close="setPickerOpen = false"
    >
      <div class="wh-set-picker-body">
        <input
          v-model="setSearch"
          type="search"
          class="wh-search-input"
          placeholder="输入套装名称搜索，例如：折枝、啄木鸟、震星…"
          aria-label="搜索驱动盘套装"
        />
        <div v-if="searchedSets.length" class="wh-set-grid">
          <button
            v-for="set in searchedSets"
            :key="set.id"
            type="button"
            class="wh-set-cell"
            :class="{ active: selectedSets.includes(set.id) }"
            :aria-pressed="selectedSets.includes(set.id)"
            @click="toggleValue(selectedSets, set.id)"
          >
            <CalculatorAvatar
              class="wh-set-cell-icon"
              aria-hidden="true"
              :avatar-image="set.avatar_image"
              :name="set.name"
            />
            <span class="wh-set-cell-name">{{ set.name }}</span>
          </button>
        </div>
        <p v-else class="wh-empty-tip">没有匹配的驱动盘套装。</p>
      </div>
      <template #footer>
        <span class="wh-picker-status">
          {{ selectedSets.length ? `已选择 ${selectedSets.length} 个套装` : '未限制套装（显示全部）' }}
        </span>
        <button
          type="button"
          class="wh-layer-btn"
          :disabled="!selectedSets.length"
          @click="selectedSets = []"
        >
          清空已选
        </button>
        <button
          type="button"
          class="wh-layer-btn wh-layer-btn-primary"
          @click="setPickerOpen = false"
        >
          完成筛选
        </button>
      </template>
    </ArcadeLayer>
  </div>
</template>

<style scoped>
.wh-grid-root {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.wh-filter-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 16px;
  background: #e3e4df;
  border: 1px solid #181a1d24;
}

.wh-filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.wh-filter-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.wh-filter-label {
  font-size: 12px;
  font-weight: 850;
  color: var(--arc-secondary);
  margin-right: 2px;
}

.wh-chip-btn {
  min-height: 30px;
  padding: 2px 10px;
  border-radius: 20px;
  border: 2px solid var(--arc-control-border);
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font: inherit;
  font-size: 12.5px;
  font-weight: 800;
  cursor: pointer;
}

.wh-chip-btn:hover {
  background: #fff9db;
  border-color: var(--arc-selected-border);
}

.wh-chip-btn[aria-pressed='true'] {
  background: var(--arc-solid);
  color: #111;
  border-color: #0b0b0c;
  box-shadow: 0 2px #0b0b0c;
}

.wh-multi-pop-wrap {
  position: relative;
  display: inline-block;
}

.wh-pop-trigger {
  min-height: 32px;
  padding: 4px 12px;
  border-radius: 14px;
  border: var(--arc-panel-edge);
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font: inherit;
  font-size: 12.5px;
  font-weight: 800;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.wh-pop-trigger:hover {
  background: #fff9db;
  border-color: var(--arc-selected-border);
}

.wh-pop-trigger.has-value {
  background: var(--arc-selected);
  border-color: var(--arc-selected-border);
}

.wh-count-badge {
  padding: 1px 6px;
  border-radius: 10px;
  background: #17191c;
  color: var(--arc-yellow);
  font-size: 11px;
  font-weight: 900;
}

.wh-pop-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 20;
  min-width: 248px;
  max-width: min(330px, 88vw);
  padding: 8px;
  border-radius: var(--arc-popup-radius);
  background: var(--arc-popup-bg);
  color: var(--arc-popup-text);
  border: var(--arc-popup-border);
  box-shadow: var(--arc-popup-shadow);
}

.wh-pop-menu-narrow {
  min-width: 200px;
}

.wh-pop-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  max-height: 240px;
  overflow: auto;
  scrollbar-width: thin;
}

.wh-pop-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow: auto;
  scrollbar-width: thin;
}

.wh-pop-opt {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--arc-popup-item-radius);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
}

.wh-pop-opt:hover {
  background: var(--arc-popup-hover);
}

.wh-pop-opt input[type='checkbox'] {
  accent-color: var(--arc-yellow);
  flex: none;
}

.wh-pop-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid #ffffff20;
  font-size: 12px;
  color: #c8cbd0;
}

.wh-pop-foot button {
  background: none;
  border: 0;
  color: var(--arc-yellow);
  font: inherit;
  font-weight: 850;
  cursor: pointer;
}

.wh-selected-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.wh-set-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px 2px 4px;
  border-radius: 20px;
  background: var(--arc-selected);
  border: 1px solid var(--arc-selected-border);
  color: var(--arc-ink);
  font-size: 12px;
  font-weight: 800;
}

.wh-set-tag-icon {
  width: 20px;
  height: 20px;
}

.wh-set-tag button {
  background: none;
  border: 0;
  color: #6b4e00;
  font-weight: 900;
  cursor: pointer;
  padding: 0 2px;
}

.wh-filter-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.wh-sort-select {
  min-height: 32px;
  padding: 4px 10px;
  border: var(--arc-panel-edge);
  border-radius: 14px;
  background-color: var(--arc-control);
  color: var(--arc-ink);
  font: inherit;
  font-size: 12.5px;
  font-weight: 750;
  box-shadow: var(--arc-control-shadow);
  cursor: pointer;
}

.wh-clear-filters {
  background: none;
  border: 0;
  color: #9e2a17;
  font: inherit;
  font-size: 12px;
  font-weight: 850;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.wh-clear-filters:disabled {
  color: var(--arc-secondary);
  opacity: 0.45;
  text-decoration: none;
  cursor: default;
}

.wh-empty-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px;
  border-radius: 16px;
  background: #fffefa;
  border: 1px dashed var(--arc-control-border);
}

.wh-empty-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.wh-filters-count {
  padding: 4px 10px;
  border-radius: 20px;
  background: #16171a14;
  color: var(--arc-ink);
  font-size: 12px;
  font-weight: 850;
}

.wh-empty-tip {
  margin: 4px 0;
  color: var(--arc-secondary);
  font-size: 13.5px;
  font-weight: 700;
}

/* 卡片网格：四边统一深色边框，无单边色条 */
.wh-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 305px), 1fr));
  gap: 12px;
}

.wh-disc-card {
  background: #fffefa;
  color: var(--arc-ink);
  border: var(--arc-panel-edge);
  border-radius: 16px;
  box-shadow: var(--arc-panel-shadow);
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wh-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wh-disc-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.wh-disc-icon {
  width: 34px;
  height: 34px;
  border: 2px solid #242629;
  background: #222427;
  flex: none;
}

.wh-disc-icon-fallback {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 2px solid #242629;
  background: #e3e4df;
  color: var(--arc-secondary);
  font-weight: 900;
  flex: none;
}

.wh-disc-title-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.wh-disc-title-text b {
  font-size: 14px;
  font-weight: 900;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wh-disc-title-text span {
  font-size: 11.5px;
  font-weight: 750;
  color: var(--arc-secondary);
}

.wh-rank-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 20px;
  font-size: 12px;
  font-weight: 900;
  border: 1.5px solid #141518;
  flex: none;
}

.wh-rank-badge.rank-S {
  background: linear-gradient(160deg, #fff2a1, #f6c42d);
  color: #16171a;
}

.wh-rank-badge.rank-A {
  background: linear-gradient(160deg, #cfa6ff, #8e59d6);
  color: #fff;
  border-color: #452572;
}

.wh-rank-badge.rank-B {
  background: linear-gradient(160deg, #9ec7e8, #5788b5);
  color: #fff;
  border-color: #2b4c6b;
}

.wh-main-stat {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 10px;
  background: #f3f2eb;
  border: 1px solid #181a1d14;
}

.wh-main-stat strong {
  font-size: 15.5px;
  font-weight: 900;
  color: #88500a;
}

.wh-main-stat small {
  font-size: 11px;
  font-weight: 800;
  color: var(--arc-secondary);
  flex: none;
}

.wh-stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  flex: 1;
}

.wh-stat-cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 4px 7px;
  border-radius: 8px;
  background: #17191c0a;
  font-size: 12px;
  font-weight: 750;
  min-width: 0;
}

.wh-stat-cell.hi {
  background: #fff5cc;
  border: 1px solid #e0be4e;
}

.wh-stat-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wh-roll-pill {
  flex: none;
  padding: 1px 5px;
  border-radius: 6px;
  background: #17191c18;
  color: var(--arc-ink);
  font-size: 11px;
  font-weight: 900;
}

.wh-stat-cell.hi .wh-roll-pill {
  background: #1a1b1e;
  color: var(--arc-yellow);
}

.wh-disc-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.wh-disc-id {
  color: var(--arc-secondary);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wh-meta-badges {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
}

.wh-tag-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 10px;
  background: #e6e7e2;
  border: 1px solid #9a9da2;
  color: var(--arc-ink);
  font-size: 11px;
  font-weight: 850;
}

.wh-tag-badge.is-scan {
  background: #e3f4ec;
  border-color: #3f8f6b;
  color: #165b3d;
}

.wh-lock-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 10px;
  background: #232528;
  color: var(--arc-yellow);
  font-size: 11px;
  font-weight: 800;
}

.wh-card-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--arc-rule);
}

.wh-card-footer :deep(button) {
  min-height: 30px;
  padding: 4px 11px;
  border-radius: 20px;
  border: 1px solid var(--arc-control-border);
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font: inherit;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}

.wh-card-footer :deep(button:enabled:hover) {
  background: #fff9db;
  border-color: var(--arc-selected-border);
}

.wh-card-footer :deep(button.danger:enabled) {
  color: #a62a17;
  background: #fff5f1;
  border-color: #ba7e72;
}

.wh-card-footer :deep(button.danger:enabled:hover) {
  background: #ffe0d6;
  border-color: #a62a17;
}

.wh-card-footer :deep(button:disabled) {
  opacity: 0.45;
  cursor: default;
}

.wh-load-more {
  align-self: center;
  min-height: 36px;
  padding: 6px 20px;
  border-radius: 24px;
  border: 2px solid #0b0b0c;
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font: inherit;
  font-size: 13px;
  font-weight: 850;
  cursor: pointer;
}

.wh-load-more:hover {
  background: #fff9db;
  border-color: var(--arc-selected-border);
}

/* 套装搜索多选弹窗 */
.wh-set-picker-layer {
  --arc-sheet-height: min(680px, 88dvh);
}

.wh-set-picker-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.wh-search-input {
  width: 100%;
  height: 38px;
  padding: 0 14px;
  border-radius: 20px;
  border: var(--arc-panel-edge);
  background: #fffefa;
  color: var(--arc-ink);
  font: inherit;
  font-size: 13.5px;
  font-weight: 650;
}

.wh-set-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 10px;
}

.wh-set-cell {
  position: relative;
  display: grid;
  grid-template-rows: 58px auto;
  justify-items: center;
  align-items: center;
  gap: 5px;
  padding: 8px 6px;
  border-radius: 16px;
  border: var(--arc-panel-edge);
  box-shadow: var(--arc-panel-shadow);
  background: #fffefa;
  color: var(--arc-ink);
  font: inherit;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
  text-align: center;
}

.wh-set-cell:hover {
  background: #fff7ba;
}

.wh-set-cell.active {
  background: var(--arc-solid);
  border-color: #141519;
  box-shadow: 0 3px #0a0a0a, inset 0 -4px #ffcd07;
}

.wh-set-cell.active::after {
  content: '✓';
  position: absolute;
  top: 4px;
  right: 5px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #151618;
  color: var(--arc-yellow);
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 950;
}

.wh-set-cell-icon {
  width: 54px;
  height: 54px;
  border: 2px solid #242528;
  background: #e4e5e2;
}

.wh-set-cell-name {
  width: 100%;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.wh-picker-status {
  margin-right: auto;
  font-size: 13px;
  font-weight: 750;
  color: var(--arc-ink);
}

.wh-layer-btn {
  min-height: 36px;
  padding: 6px 16px;
  border-radius: 24px;
  border: 1px solid var(--arc-control-border);
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font: inherit;
  font-size: 13px;
  font-weight: 850;
  cursor: pointer;
  white-space: nowrap;
}

.wh-layer-btn:enabled:hover {
  background: #fff9db;
  border-color: var(--arc-selected-border);
}

.wh-layer-btn:disabled {
  opacity: 0.48;
  cursor: default;
}

.wh-layer-btn-primary {
  border: 2px solid #090909;
  background: var(--arc-solid);
  color: #111;
  box-shadow: inset 0 2px #fff9, 0 2px #090909, inset 0 -2px #d99b00;
}

@media (max-width: 720px) {
  .wh-filter-right {
    margin-left: 0;
    width: 100%;
  }

  .wh-set-grid {
    grid-template-columns: repeat(auto-fill, minmax(86px, 1fr));
    gap: 8px;
  }

  .wh-set-cell-icon {
    width: 46px;
    height: 46px;
  }
}
</style>
