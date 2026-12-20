<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { discOptions, discMainValue, discRollValues, type DriveDiscPiece } from '@/utils/driveDiscBuild'
import { AFFIX_COUNT_FIELDS } from '@/utils/affixPanelCalc'
import type { InventoryItem } from '@/utils/discInventory'
import { commonDiscStat, discChoiceStyle, type DiscSetItem } from '@/components/calculator/discDisplay'
import CalculatorAvatar from './CalculatorAvatar.vue'
const props = defineProps<{
  items: InventoryItem[]
  sets: DiscSetItem[]
  arcade?: boolean
  profession?: string
  position?: number
}>()
const set = ref(''),
  slot = ref(0),
  rank = ref(''),
  main = ref(''),
  sub = ref(''),
  order = ref('new'),
  limit = ref(48)
const byId = computed(() => new Map(props.sets.map((d) => [d.id, d])))
const options = new Map(
  [1, 2, 3, 4, 5, 6].flatMap((i) => discOptions(i, 'S').map((o) => [o.id, o.label] as const)),
)
const labels = new Map(AFFIX_COUNT_FIELDS.map((f) => [f.key, f.label]))
function value(p: DriveDiscPiece, key: string) {
  const field = p.subs.find((s) => s.key === key)
  return field ? Number(((field.upgrades + 1) * discRollValues[p.rank][field.key]).toFixed(3)) : 0
}
function unit(key: string) {
  return /Flat$|^mastery$|^pen$/.test(key) ? '' : '%'
}
const filtered = computed(() => {
  const position = props.position || slot.value
  const result = props.items
    .filter(
      ({ piece: p }) =>
        (!position || p.slot === position) &&
        (!set.value || p.setId === set.value) &&
        (!rank.value || p.rank === rank.value) &&
        (!main.value || p.main === main.value) &&
        (!sub.value || p.subs.some((s) => s.key === sub.value)),
    )
    .reverse()
  if (order.value === 'level') result.sort((a, b) => b.piece.level - a.piece.level)
  else if (order.value !== 'new')
    result.sort((a, b) => value(b.piece, order.value) - value(a.piece, order.value))
  return result
})
watch(filtered, () => (limit.value = 48))
</script>
<template>
  <div class="filters">
    <select v-model="set" aria-label="筛选套装" class="inventory-set-select" :style="arcade ? discChoiceStyle(byId.get(set)) : undefined">
      <option value="">全部套装</option>
      <option v-for="d in sets.filter((s) => s.id !== 'none')" :key="d.id" :value="d.id"
        :style="arcade ? discChoiceStyle(d) : undefined">
        {{ d.name }}
      </option>
    </select>
    <select v-if="!position" v-model="slot" aria-label="筛选位置">
      <option :value="0">全部位置</option>
      <option v-for="i in 6" :key="i" :value="i">{{ i }} 号位</option>
    </select>
    <select v-model="rank" aria-label="筛选品质">
      <option value="">全部品质</option>
      <option>S</option>
      <option>A</option>
      <option>B</option>
    </select>
    <select v-model="main" aria-label="筛选主属性">
      <option value="">全部主属性</option>
      <option v-for="[id, label] in options" :key="id" :value="id">{{ label }}</option>
    </select>
    <select v-model="sub" aria-label="筛选副属性">
      <option value="">全部副属性</option>
      <option v-for="f in AFFIX_COUNT_FIELDS" :key="f.key" :value="f.key">{{ f.label }}</option>
    </select>
    <select v-model="order" aria-label="排序">
      <option value="new">最新入库</option>
      <option value="level">等级从高到低</option>
      <option v-for="f in AFFIX_COUNT_FIELDS" :key="f.key" :value="f.key">
        副属性 · {{ f.label }} ↓
      </option>
    </select>
    <span>{{ filtered.length }} / {{ items.length }} 张</span>
  </div>
  <p v-if="!filtered.length">
    {{ items.length ? '没有符合条件的盘。' : '仓库为空，先新增、导入或从逐盘配置收录。' }}
  </p>
  <div class="cards">
    <article v-for="item in filtered.slice(0, limit)" :key="item.piece.id" :data-rank="item.piece.rank">
      <header>
        <b>
          <CalculatorAvatar v-if="arcade && byId.has(item.piece.setId)" class="inventory-disc-icon" aria-hidden="true"
            :avatar-image="byId.get(item.piece.setId)?.avatar_image" :name="byId.get(item.piece.setId)?.name || '盘'" />
          {{ item.piece.slot }} 号 · {{ byId.get(item.piece.setId)?.name ?? '未知套装 ' + item.piece.setId }}
        </b>
        <span>{{ item.piece.rank }} · Lv.{{ item.piece.level }}</span>
      </header>
      <strong
        >{{ item.piece.element || '' }}{{ options.get(item.piece.main) }} +{{ discMainValue(item.piece)
        }}{{ unit(item.piece.main) }}</strong
      >
      <div class="stats">
        <span v-for="s in item.piece.subs" :key="s.key" :class="{ 'common-stat': arcade && commonDiscStat(profession, s.key) }"
          >{{ labels.get(s.key) }} +{{ value(item.piece, s.key) }}{{ unit(s.key) }}</span
        >
      </div>
      <small>{{ item.locked ? '已锁定 · ' : '' }}{{ item.piece.id }}</small>
      <footer><slot :item="item" /></footer>
    </article>
  </div>
  <button v-if="filtered.length > limit" type="button" @click="limit += 48">显示更多</button>
</template>
<style scoped>
.inventory-disc-icon { width: 23px; height: 23px; vertical-align: middle; margin-right: 3px }
.stats .common-stat { font-weight: 750; color: var(--arc-ink); background-color: var(--arc-common-stat-bg) }
.filters,
header,
footer {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.filters {
  margin: 14px 0;
  font-size: 14px;
}
select {
  padding: 7px;
  color: inherit;
  background: transparent;
  border-radius: 7px;
  max-width: 100%;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
}
option {
  background: Canvas;
  color: CanvasText;
}
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr));
  gap: 14px;
}
article {
  --accent: #7d9cb7;
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  background: color-mix(in srgb, currentColor 4%, transparent);
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-top: 3px solid var(--accent);
}
article[data-rank='S'] {
  --accent: #e6af4a;
}
article[data-rank='A'] {
  --accent: #ae89db;
}
header {
  justify-content: space-between;
}
header span,
small {
  font-size: 12px;
  opacity: 0.78;
  overflow-wrap: anywhere;
}
strong {
  font-size: 18px;
}
.stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  font-size: 13px;
  flex: 1;
}
</style>
