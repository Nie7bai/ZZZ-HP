<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  affixRelativeWeights,
  type AffixBenefitRow,
  type AffixBenefitTable,
} from '@/utils/affixBenefitAnalysis'
import { formatAffixPerRoll, readAffixLibraryStorageSnapshot, type AffixLibraryEntry, type AffixLibraryGroup } from '@/utils/affixLibrary'
import {
  createDefaultAffixBenefitFilters,
  collectAffixBenefitKnownGroups,
  loadAffixBenefitFilters,
  pruneAffixBenefitFilters,
  saveAffixBenefitFilters,
} from '@/utils/affixBenefitFilters'
import { analysisLibraryStorage } from '@/utils/analysisLibrary'
import { useResizableColumns, type ResizableColumnSpec } from '@/composables/useResizableColumns'

/**
 * 词条收益表（词条功能改造）
 *
 * 每条词条 +N 档的总伤增量、收益率、相对权重。
 */

const props = withDefaults(
  defineProps<{
    table: AffixBenefitTable | null
    library: AffixLibraryEntry[]
    /** 当前激活库的分组（组名 + 组额度） */
    groups: AffixLibraryGroup[]
    rollsPerStep?: number
    loading?: boolean
    arcade?: boolean
    flowName?: string
    mode?: 'new' | 'current'
    /** 当前词条收益口径：single = 当前这一档单独收益，total = 该词条当前全部档数总收益 */
    currentMetric?: 'single' | 'total'
  }>(),
  { rollsPerStep: 1, loading: false, mode: 'new', currentMetric: 'single' },
)

const isCurrentTotal = computed(() => props.mode === 'current' && props.currentMetric === 'total')

function activeDamageDelta(row: AffixBenefitRow) {
  if (props.mode !== 'current') return row.damageDelta
  return isCurrentTotal.value ? row.currentTotalDamageDelta : row.currentDamageDelta
}

function activePercentDelta(row: AffixBenefitRow) {
  if (props.mode !== 'current') return row.percentDelta
  return isCurrentTotal.value ? row.currentTotalPercentDelta : row.currentPercentDelta
}

function formatCurrentRolls(value: number) {
  if (!Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

const emit = defineEmits<{ select: [entryId: string]; recalculate: [] }>()



/**
 * 筛选状态：**进本机存档**（用户 2026-09-13 第 3 条）。
 *
 * 读存档失败 / 没有存档都回落默认；变了就写回（`watch` 在文件下方）。
 * 默认值见 `createDefaultAffixBenefitFilters()`（两个开关都开着）。
 */
const savedFilters = loadAffixBenefitFilters()

/**
 * 分组筛选（**多选**）：只记「被关掉的分组」，空集 = 不筛选、全都显示。
 *
 * 为什么反着记：库里新增的分组要默认可见。记「选中的」就得在分组增减时同步补名字，
 * 漏一处新组就凭空消失（而它明明有收益）；记「关掉的」则新组天然是开的。
 */
const hiddenGroups = ref<Set<string>>(new Set(savedFilters.hiddenGroups))

/** 未分组条目在筛选条上的显示名（`entry.group` 为空串） */
const UNGROUPED_GROUP_LABEL = '未分组'

/**
 * 「隐藏无收益」：只留收益率 **> 0** 的条目（**默认开**，用户 2026-09-13 第 2 条）。
 *
 * 口径写死在这里：收益率为 0（改了等于没改）与为负（越改越低）都算「无收益」，
 * 看收益表时这两类通常是噪声 —— 用户口径「现在所有词条显示太多了」。
 */
const hideNoBenefit = ref(savedFilters.hideNoBenefit)

/** 与存量状态对齐：两个开关任一变化就落盘（含「清除筛选」把状态还原成默认） */
watch([hiddenGroups, hideNoBenefit], () => {
  saveAffixBenefitFilters({
    hideNoBenefit: hideNoBenefit.value,
    hiddenGroups: [...hiddenGroups.value],
  })
})

/**
 * 现存分组名（整份存档所有库的并集）—— 残名判据。
 *
 * 兜底加上当前库快照里的分组与条目：万一盘上内容比页面手里的旧，
 * 也不该把「正显示在筛选条上的组合」当成残名剪掉。
 */
function computeKnownGroupNames(): Set<string> {
  const names = collectAffixBenefitKnownGroups(readAffixLibraryStorageSnapshot(analysisLibraryStorage).store)
  for (const group of props.groups) names.add(group.name)
  for (const entry of props.library) names.add(entry.group)
  return names
}

/**
 * 库一改动（改组名 / 删组 / 换库 / 增删条目）就把存档里的**残名剪掉**。
 *
 * 用户口径（2026-09-13）：残名不能留 —— 留着的话将来又建了同名分组，它会悄悄复活。
 * 依赖用「当前库的分组名 + 条目数」这个签名：分组改名 / 删除 / 换库都会让它变。
 * `immediate` 让首屏也剪一次（剪完触发上面的落盘 watch，把结果固化）。
 */
watch(
  () => [props.groups.map((group) => group.name).join('\u0000'), props.library.length] as const,
  () => {
    const pruned = pruneAffixBenefitFilters(
      {
        hideNoBenefit: hideNoBenefit.value,
        hiddenGroups: [...hiddenGroups.value],
      },
      computeKnownGroupNames(),
    )
    // 没剪掉东西时返回的是同一个对象（空数组长度也相同）—— 此处只比较长度即可
    if (pruned.hiddenGroups.length !== hiddenGroups.value.size) {
      hiddenGroups.value = new Set(pruned.hiddenGroups)
    }
  },
  { immediate: true },
)

/**
 * 表行顺序：**永远按收益率降序**（用户 2026-09-13 口径「不需要按名称排序，没意义」）。
 *
 * 这里显式再排一次，不吃数据源内部的排序：`computeAffixBenefitTable` 现在也按收益率降序，
 * 但那是它的实现细节 —— 靠它等价于把「表格顺序」这条契约挂在别处，哪天那边改了顺序，
 * 表格会静默跟着变。排序是显示层的事，就写在显示层。
 */
const sortedRows = computed(() =>
  [...(props.table?.rows ?? [])].sort((a, b) => activePercentDelta(b) - activePercentDelta(a)),
)

/** 条目 id → 组名（空串 = 未分组）；筛选条与分组统计都用它 */
const groupByEntryId = computed(() => {
  const map = new Map<string, string>()
  for (const entry of props.library) map.set(entry.id, entry.group)
  return map
})

/** 筛选条上的分组：按组表顺序，未分组排最后；只列**当前表里真有条目**的组 */
const tableGroupNames = computed(() => {
  const present = new Set<string>()
  for (const row of sortedRows.value) present.add(groupByEntryId.value.get(row.entryId) ?? '')
  const ordered = props.groups.map((group) => group.name).filter((name) => present.has(name))
  // 组表里没有的组名（例如组被删掉、条目还在）也要给一条，否则那些条目筛不出来
  for (const name of present) {
    if (name && !ordered.includes(name)) ordered.push(name)
  }
  if (present.has('')) ordered.push('')
  return ordered
})

/** 某分组在当前表里的条目数（显示在 chip 上，省得点开才看出来） */
function countInGroup(name: string): number {
  let count = 0
  for (const row of sortedRows.value) {
    if ((groupByEntryId.value.get(row.entryId) ?? '') === name) count += 1
  }
  return count
}

/** 筛选条上的显示名（未分组是空串，得翻译一下） */
function groupChipLabel(name: string): string {
  return name || UNGROUPED_GROUP_LABEL
}

function isGroupVisible(name: string): boolean {
  return !hiddenGroups.value.has(name)
}

function toggleGroupFilter(name: string) {
  const next = new Set(hiddenGroups.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  hiddenGroups.value = next
}

/** 取某行的分组名（空串 = 未分组） */
function groupNameOf(row: AffixBenefitRow): string {
  return groupByEntryId.value.get(row.entryId) ?? ''
}

/**
 * 表格里真正显示的行。
 *
 * 两道处理，顺序有讲究：**先按分组筛，再折叠同效果**。
 * 反过来的话，「4号位」被关掉时，保留下来的 4号位那条会带着整行一起消失 ——
 * 而 5/6 号位的同效果条目明明还在（它们是同一条效果，只是分属不同分组）。
 *
 * 折叠（「同名折叠」）**常开、没有开关**（用户 2026-09-13 第 2 轮口径）：这张表是
 * 「看某个效果值多少收益」的，不是「数当前方案有多少条词条」的；同效果的几条行数值
 * 本来就完全相同（折叠键 = `target + perRoll`，收益由这两者唯一决定），开关只会让
 * 两次会话看到两张不一样的表。
 *
 * 只管显示：不改词条库、不改收益评估、不改求解 —— 折叠掉的行照常参与计算。
 * 键用 `target + perRoll` 而**不是标签字符串**：这样「效果不同的行永远不会被折叠掉」，
 * 标签相同的两条若效果不同（例如被手工改过每档），照旧各占一行。
 * 库里的实际例子：`局外防御力 48%` 是 slot4/5/6 三条主属性，target 都是 `panel:defPercent`、
 * 每档都是 48 —— 同一条效果，折成一条。
 */
const rowDisplay = computed(() => {
  const afterBenefit = props.mode === 'current'
    ? sortedRows.value.filter((row) => row.currentRolls > 0)
    : sortedRows.value.filter((row) => !hideNoBenefit.value || activePercentDelta(row) > 0)
  const afterGroup = afterBenefit.filter((row) => !hiddenGroups.value.has(groupNameOf(row)))

  const rows: AffixBenefitRow[] = []
  /** 保留行的 id → 被折掉了几条（只用来决定基线行要不要给一句说明） */
  const folded = new Map<string, number>()
  const keptIdByKey = new Map<string, string>()

  for (const row of afterGroup) {
    const key = `${row.target}|${row.perRoll}`
    const keptId = keptIdByKey.get(key)
    if (keptId === undefined) {
      keptIdByKey.set(key, row.entryId)
      rows.push(row)
      continue
    }
    folded.set(keptId, (folded.get(keptId) ?? 1) + 1)
  }
  return { rows, folded }
})

const visibleRows = computed(() => rowDisplay.value.rows)

/** 是否有筛选在生效（决定「清除筛选」可不可点）—— 判据是「与默认视图不同」 */
const filteringActive = computed(() => {
  const defaults = createDefaultAffixBenefitFilters()
  return hiddenGroups.value.size > 0 || hideNoBenefit.value !== defaults.hideNoBenefit
})

/**
 * 显示用的相对权重：分母是**当前显示出来的行**里的最大收益率。
 *
 * 为什么不直接用 `row.weight`（那是整表口径）：筛掉收益最高的那几组以后，
 * 显示出来的行里就没有 1.000 了，整列柱子一起变短 —— 看不出这批里谁强谁弱。
 * 公式与整表口径同一个（`affixRelativeWeights`），只是分母换成显示行。
 */
const displayWeights = computed(() => {
  const rows = visibleRows.value
  const weights = affixRelativeWeights(rows.map((row) => ({ percentDelta: activePercentDelta(row) })))
  const map = new Map<string, number>()
  rows.forEach((row, index) => map.set(row.entryId, weights[index] ?? 0))
  return map
})

/** 取某行显示用权重（没算到就是 0，例如全为负收益） */
function displayWeightOf(entryId: string): number {
  return displayWeights.value.get(entryId) ?? 0
}

/**
 * 有没有行被折叠掉（只用来决定基线行要不要给一句说明）。
 *
 * 说明里**不带次数**（用户 2026-09-13 口径：这张表不负责告知方案有多少条词条），
 * 但得说一句「已合并、不影响计算」—— 否则「共 38 条 vs 显示 15 行」看着像 bug。
 */
const hasFoldedRows = computed(() => rowDisplay.value.folded.size > 0)

/** 「清除筛选」= 回到默认视图（分组全显示、隐藏无收益回到默认），不是「什么都不显示」 */
function resetFilters() {
  const defaults = createDefaultAffixBenefitFilters()
  hiddenGroups.value = new Set()
  hideNoBenefit.value = defaults.hideNoBenefit
}

// ---------- 列宽（可拖拽，Excel 式：每列独立像素宽） ----------
/**
 * 列宽规则见 `useResizableColumns`：
 * - 还没拖过：按下面的 `defaultRatio` 铺满容器（首屏与改造前视觉一致）；
 * - 拖过一次之后：每列都是**独立像素宽**，拖某一列不影响其它列，
 *   表格总宽 = 各列之和（超出横向滚动、不足右侧留白，与 Excel 一致）。
 *
 * 所以 `defaultRatio` 不是持久语义，只在「首次铺满」与「双击复位」时用。
 */
const BENEFIT_COLUMN_SPECS: ResizableColumnSpec[] = [
  { key: 'entry', defaultRatio: 22, minWidthPx: 120 },
  { key: 'perRoll', defaultRatio: 12, minWidthPx: 64 },
  { key: 'damageDelta', defaultRatio: 24, minWidthPx: 110 },
  { key: 'percentDelta', defaultRatio: 13, minWidthPx: 80 },
  { key: 'weight', defaultRatio: 29, minWidthPx: 100 },
]

// 经典版的表格较窄，固定像素宽度不应沿用到 1E 的整页表格。
const BENEFIT_COLUMN_STORAGE_KEY = props.arcade
  ? 'zzz-hp-affix-benefit-col-widths-1e'
  : 'zzz-hp-affix-benefit-col-widths'

const benefitTableWrap = ref<HTMLElement | null>(null)

const {
  hasPixelWidths: benefitHasPixelWidths,
  totalWidthPx: benefitTotalWidthPx,
  widthOf: benefitColumnWidth,
  resizingKey: resizingColumnKey,
  startResize: startColumnResize,
  resetColumn: resetColumnWidth,
  resetAll: resetAllColumnWidths,
} = useResizableColumns(BENEFIT_COLUMN_STORAGE_KEY, BENEFIT_COLUMN_SPECS)

/**
 * 像素态下必须把表格宽显式设成各列之和。
 *
 * 仍旧写 `width: 100%` 的话，浏览器会把差值摊回各列 —— 那就又变成「拖一列、别的列跟着变」，
 * 正是本次要去掉的行为。
 */
const benefitTableStyle = computed(() =>
  benefitHasPixelWidths.value ? { width: `${benefitTotalWidthPx.value}px` } : undefined,
)

/** 表头元数据；与 BENEFIT_COLUMN_SPECS 的 key 一一对应 */
const benefitColumns = computed(() => [
  { key: 'entry', label: '词条', compact: '词条 / 每档', numeric: false },
  { key: 'perRoll', label: '每档', numeric: true },
  {
    key: 'damageDelta',
    label: props.mode === 'current'
      ? (isCurrentTotal.value ? '当前词条总伤害增量' : '当前这一档的伤害增量')
      : props.arcade ? `新增 ${props.rollsPerStep} 档的伤害增量` : `+${props.rollsPerStep} 档伤害增量`,
    compact: props.mode === 'current'
      ? (isCurrentTotal.value ? '当前词条总增量' : '当前档伤害增量')
      : '增量 / 收益率',
    numeric: true,
  },
  {
    key: 'percentDelta',
    label: props.mode === 'current'
      ? (isCurrentTotal.value ? '当前词条总收益率' : '当前这一档收益率')
      : '收益率',
    numeric: true,
  },
  {
    key: 'weight',
    label: props.mode === 'current'
      ? (isCurrentTotal.value ? '当前词条总相对权重' : '当前这一档相对权重')
      : '相对权重',
    numeric: true,
  },
])


function formatDelta(value: number) {
  if (!Number.isFinite(value)) return '—'
  return `${value > 0 ? '+' : ''}${Math.round(value).toLocaleString('en-US')}`
}

function formatPercent(value: number) {
  if (!Number.isFinite(value)) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
}

function formatWeight(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value.toFixed(3)
}

</script>

<template>
  <div class="benefit-workbench" :aria-busy="loading">
    <!--
      词条多了以后整表太长，分组是现成的分类维度（用户 2026-09-13 口径「做分类显示」）。
    -->
    <div class="toolbar filter-bar">

      <template v-if="tableGroupNames.length">
        <span v-if="!arcade" class="ctl-label">分组</span>
        <button
          v-for="name in tableGroupNames"
          :key="name || '__ungrouped__'"
          type="button"
          class="chip"
          :class="{ active: isGroupVisible(name) }"
          :aria-pressed="isGroupVisible(name)"
          :title="groupChipLabel(name) + '（' + countInGroup(name) + '） · ' + (isGroupVisible(name) ? '点击隐藏' : '点击显示')"
          @click="toggleGroupFilter(name)"
        >
          {{ groupChipLabel(name) }}<template v-if="!arcade">（{{ countInGroup(name) }}）</template>
        </button>
        <span class="ctl-spacer" />
        <label v-if="arcade && mode !== 'current'" class="ag-hide-zero">
          <input v-model="hideNoBenefit" type="checkbox" />隐藏无收益
        </label>
        <button
          v-else-if="!arcade && mode !== 'current'"
          type="button"
          class="chip"
          :class="{ active: hideNoBenefit }"
          title="只留收益率大于 0 的条目（收益率为 0 或为负的都算无收益）"
          @click="hideNoBenefit = !hideNoBenefit"
        >
          隐藏无收益
        </button>
        <button
          v-if="!arcade"
          type="button"
          class="chip"
          :disabled="!filteringActive"
          :title="filteringActive ? '回到默认视图（分组全显示、隐藏无收益开着）' : '当前就是默认视图'"
          @click="resetFilters"
        >
          清除筛选
        </button>
      </template>
    </div>
    <p v-if="loading && (!arcade || !table?.rows.length)" class="hint">正在计算词条收益…</p>
    <p v-else-if="!table || !table.rows.length" class="hint">
      没有参与计算的词条。请点「管理词条库」启用条目。
    </p>
    <template v-else>
      <div v-if="arcade" class="baseline-line">
        <span class="ag-flow-name" :title="flowName">{{ flowName || '当前流程' }}</span>
        <span>· 基准总伤 <strong>{{ Math.round(table.baselineDamage).toLocaleString('en-US') }}</strong></span>
        <slot name="library" />
      </div>
      <p v-else class="baseline-line">
        基线总伤：<strong>{{ Math.round(table.baselineDamage).toLocaleString('en-US') }}</strong>
        <span class="summary-hint">
          （{{ mode === 'current'
            ? (isCurrentTotal
              ? `按每条当前已投入的全部档数合计评估，共 ${table.evaluatedCount} 条`
              : `比较加回一档前后的伤害（不足一档时按实际投入），共 ${table.evaluatedCount} 条`)
            : `每条按 +${rollsPerStep} 档单独评估，共 ${table.evaluatedCount} 条` }}<span
            v-if="visibleRows.length !== table.rows.length"
          >
            ，当前显示 {{ visibleRows.length }} 行<span v-if="hasFoldedRows">
              （同效果条目已合并显示，不影响计算）</span
            ></span
          >）
        </span>
      </p>
      <div v-if="mode === 'current'" class="current-total-line">
        <span class="current-total-label">全部当前词条合计</span>
        <strong :class="table.currentTotal.damageDelta > 0 ? 'pos' : table.currentTotal.damageDelta < 0 ? 'neg' : ''">
          {{ formatDelta(table.currentTotal.damageDelta) }}
        </strong>
        <span :class="table.currentTotal.percentDelta > 0 ? 'pos' : table.currentTotal.percentDelta < 0 ? 'neg' : ''">
          {{ formatPercent(table.currentTotal.percentDelta) }}
        </span>
        <small>共 {{ formatCurrentRolls(table.currentTotal.rolls) }} 档副词条<template v-if="table.currentTotal.mainStatCount > 0"> + {{ table.currentTotal.mainStatCount }} 项主属性</template>，收益率为伤害增量除以增加前的伤害<template v-if="arcade && !isCurrentTotal">，单独收益最多计一档</template></small>
      </div>
      <p v-if="!arcade && !visibleRows.length" class="hint">
        {{ mode === 'current'
          ? '当前词条导入面板里没有已投入的副词条或主属性。'
          : '当前筛选下没有条目。点「清除筛选」看全部。' }}
      </p>
      <div ref="benefitTableWrap" class="table-wrap benefit-table-wrap">
        <table class="benefit-table" :class="{ 'is-resized': benefitHasPixelWidths }" :style="benefitTableStyle">
          <colgroup>
            <col
              v-for="col in benefitColumns"
              :key="col.key"
              :style="{ width: benefitColumnWidth(col.key) }"
            />
          </colgroup>
          <thead>
            <tr>
              <th
                v-for="col in benefitColumns"
                :key="col.key"
                :class="{ 'num-head': col.numeric }"
              >
                <template v-if="arcade && col.compact">
                  <span class="ag-long-label">{{ col.label }}</span>
                  <span class="ag-short-label">{{ col.compact }}</span>
                </template>
                <template v-else>{{ col.label }}</template>
                <span
                  class="col-resizer"
                  :class="{ active: resizingColumnKey === col.key }"
                  title="拖动调整列宽；双击恢复本列默认宽"
                  @mousedown="startColumnResize(col.key, $event, benefitTableWrap)"
                  @dblclick="resetColumnWidth(col.key, benefitTableWrap)"
                />
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="arcade && !visibleRows.length" class="ag-no-rows">
              <td colspan="5">{{ mode === 'current'
                ? '当前词条导入面板里没有已投入的副词条或主属性。'
                : '当前筛选下没有词条，请调整分组或清除筛选。' }}</td>
            </tr>
            <tr
              v-for="row in visibleRows"
              :key="row.entryId"
              class="benefit-row"
              @click="emit('select', row.entryId)"
            >
              <td :title="row.label">
                {{ row.label }}<small v-if="mode === 'current' && row.currentRolls" class="current-rolls"> · 当前{{ isCurrentTotal ? '共 ' : '第 ' }}{{ formatCurrentRolls(row.currentRolls) }} 档</small>
              </td>
              <td class="num-cell">{{ formatAffixPerRoll(row.target, row.perRoll) }}</td>
              <td
                class="num-cell"
                :class="activeDamageDelta(row) > 0 ? 'pos' : activeDamageDelta(row) < 0 ? 'neg' : ''"
              >
                {{ formatDelta(activeDamageDelta(row)) }}
              </td>
              <td
                class="num-cell"
                :class="activePercentDelta(row) > 0 ? 'pos' : activePercentDelta(row) < 0 ? 'neg' : ''"
              >
                {{ formatPercent(activePercentDelta(row)) }}
              </td>
              <td class="num-cell weight-cell">
                <div v-if="arcade" class="ag-weight">
                  <span class="ag-track" :class="{ 'is-best': displayWeightOf(row.entryId) === 1 }" aria-hidden="true">
                    <i :style="{ width: Math.max(0, displayWeightOf(row.entryId)) * 100 + '%' }" />
                  </span>
                  <span class="weight-text">{{ formatWeight(displayWeightOf(row.entryId)) }}</span>
                </div>
                <template v-else>
                  <span class="weight-bar" :style="{ width: Math.max(0, displayWeightOf(row.entryId)) * 100 + '%' }" />
                  <span class="weight-text">{{ formatWeight(displayWeightOf(row.entryId)) }}</span>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <footer v-if="arcade" class="ag-actions">
      <small>
        <span>同效果合并显示 · </span>{{ (visibleRows[0] ? activePercentDelta(visibleRows[0]) : 0) > 0 ? '当前可见最高收益的权重为 1.000' : '仅正收益显示权重' }}
      </small>
      <button type="button" class="ag-text-action" :disabled="!filteringActive" @click="resetFilters">清除筛选</button>
      <div class="ag-benefit-tools">
        <button v-if="benefitHasPixelWidths" type="button" class="ag-text-action" @click="resetAllColumnWidths">恢复列宽</button>
        <button type="button" class="ag-primary" :disabled="loading" @click="emit('recalculate')">{{ loading ? '计算中…' : '重算收益' }}</button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.benefit-workbench {
  margin-top: 0.5rem;
  color: var(--calc-text, #1c212a);
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
  margin-bottom: 0.5rem;
}

.ctl-label {
  font-size: 0.8rem;
  color: var(--calc-muted, #6b7280);
}

/*
 * 筛选条：与上面排序条同一套控件，视觉上压低一行，避免两条工具栏抢主次。
 * `.chip` 本体见 `assets/calculatorChip.css`（全站唯一来源），这里只写本组件特有的部分。
 */
.filter-bar {
  margin-top: -0.25rem;
}

.ctl-spacer {
  flex: 1;
}

.baseline-line {
  margin: 0 0 0.5rem;
  font-size: 0.82rem;
  color: var(--calc-text, #1c212a);
}

.baseline-line strong {
  color: #8a6d2e;
}

.summary-hint {
  color: var(--calc-muted, #6b7280);
  font-size: 0.75rem;
}

.hint {
  margin: 0.25rem 0 0;
  font-size: 0.8rem;
  color: var(--calc-muted, #6b7280);
}

.err {
  margin: 0.3rem 0 0;
  font-size: 0.78rem;
  color: #b42318;
}

.table-wrap {
  overflow: auto;
  border: 1px solid var(--calc-border, #d5dae3);
  border-radius: 10px;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8rem;
}

th {
  padding: 0.55rem 0.65rem;
  border-bottom: 1px solid var(--calc-border, #d5dae3);
  background: var(--calc-surface-2, #f1efe9);
  color: var(--calc-muted, #6b7280);
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
}

/* 数值列表头必须与 .num-cell 同向（右对齐），否则表头在左、数字在右，看着不对齐 */
th.num-head {
  text-align: right;
}

/* ---------- 收益表：列宽可拖拽（每列独立像素宽） ---------- */

/* 表格默认占满容器（这是「还没拖过」时的观感）；拖过一次后由内联 style 改成各列之和 */
.benefit-table {
  /* fixed 布局：列宽严格按 <col> 走，拖拽才能精确生效 */
  table-layout: fixed;
  width: 100%;
}

/* 表头与数值同一右侧内边距，保证右对齐仍然对齐；超长内容省略号避免撑破列宽 */
.benefit-table th,
.benefit-table td {
  padding-right: 0.9rem;
  overflow: hidden;
  text-overflow: ellipsis;
}

.benefit-table th {
  position: relative;
}

/* 列分界竖线：静止时可见（浅灰），hover / 拖拽时变金色加粗 */
.col-resizer {
  position: absolute;
  top: 0;
  right: 0;
  width: 9px;
  height: 100%;
  cursor: col-resize;
  user-select: none;
  z-index: 2;
}

.col-resizer::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 15%;
  width: 1px;
  height: 70%;
  background: rgba(112, 103, 86, 0.55);
  transition: background 0.12s ease-out, width 0.12s ease-out;
}

.col-resizer:hover::before,
.col-resizer.active::before {
  left: 3px;
  width: 2px;
  background: var(--calc-accent, #c9a55c);
}

td {
  padding: 0.55rem 0.65rem;
  border-bottom: 1px solid var(--calc-border, #d5dae3);
  color: var(--calc-text, #1c212a);
  text-align: left;
}

tbody tr:last-child td {
  border-bottom: none;
}

.num-cell {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

td.pos {
  color: #1f7a47;
}

td.neg {
  color: #b42318;
}

.current-rolls {
  color: var(--calc-muted, #6b7280);
  font-weight: 500;
  white-space: nowrap;
}

.current-total-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.45rem 0.7rem;
  margin: 0.35rem 0 0.55rem;
  padding: 0.5rem 0.7rem;
  border: 1px solid var(--calc-border, #d5dae3);
  border-radius: 0.45rem;
  background: color-mix(in srgb, var(--calc-surface, #ffffff) 82%, transparent);
  font-size: 0.85rem;
  font-variant-numeric: tabular-nums;
}

.current-total-label {
  font-weight: 800;
}

.current-total-line strong {
  font-size: 1rem;
}

.current-total-line small {
  color: var(--calc-muted, #6b7280);
  font-size: 0.78rem;
}

.current-total-line .pos {
  color: #1f7a47;
}

.current-total-line .neg {
  color: #b42318;
}

.benefit-row {
  cursor: pointer;
}

.benefit-row:hover {
  background: rgba(201, 165, 92, 0.1);
}

.weight-cell {
  position: relative;
  min-width: 96px;
}

.weight-bar {
  position: absolute;
  left: 0;
  top: 50%;
  height: 60%;
  transform: translateY(-50%);
  background: rgba(201, 165, 92, 0.28);
  border-radius: 2px;
  pointer-events: none;
}

.weight-text {
  position: relative;
}

.library-editor {
  margin-top: 0.85rem;
  padding-top: 0.75rem;
  border-top: 1px dashed var(--calc-border, #d5dae3);
}

.library-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.4rem;
}

.library-header h4 {
  margin: 0;
  font-size: 0.88rem;
  color: var(--calc-text, #1c212a);
}

.ghost-btn {
  border: 1px solid var(--calc-border, #d5dae3);
  border-radius: 8px;
  background: var(--calc-surface-2, #f1efe9);
  color: var(--calc-text, #1c212a);
  font: inherit;
  font-size: 0.78rem;
  padding: 0.22rem 0.6rem;
  cursor: pointer;
}

.library-table tr.disabled {
  opacity: 0.5;
}

.type-cell {
  white-space: nowrap;
  color: var(--calc-muted, #6b7280);
  font-size: 0.76rem;
}

/* 「每档」输入 + 单位后缀：单位不是输入值的一部分，只是提示 */
.per-roll-cell {
  display: inline-flex;
  align-items: center;
  gap: 0.15rem;
  width: 100%;
}

.unit-hint {
  flex: none;
  color: var(--calc-muted, #6b7280);
  font-size: 0.76rem;
}

.inline-input {
  width: 100%;
  min-width: 4.5rem;
  padding: 0.18rem 0.35rem;
  border: 1px solid var(--calc-border, #d5dae3);
  border-radius: 4px;
  background: var(--calc-input-bg, #ffffff);
  color: var(--calc-text, #1c212a);
  font: inherit;
  font-size: 0.78rem;
}

.inline-input.num {
  width: 5rem;
}

.del-btn {
  width: 1.5rem;
  height: 1.5rem;
  border: 1px solid rgba(196, 92, 92, 0.45);
  border-radius: 4px;
  background: transparent;
  color: #b42318;
  cursor: pointer;
  line-height: 1;
}

.add-entry {
  margin-top: 0.75rem;
  padding: 0.6rem 0.7rem;
  border: 1px solid var(--calc-border, #d5dae3);
  border-radius: 8px;
  background: var(--calc-surface-2, #f1efe9);
}

.add-entry h5 {
  margin: 0 0 0.45rem;
  font-size: 0.82rem;
  color: var(--calc-text, #1c212a);
}

.add-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 0.45rem;
  align-items: end;
}

.add-grid label {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.75rem;
  color: var(--calc-muted, #6b7280);
}

.add-grid input,
.add-grid select {
  padding: 0.25rem 0.35rem;
  border: 1px solid var(--calc-border, #d5dae3);
  border-radius: 4px;
  background: var(--calc-input-bg, #ffffff);
  color: var(--calc-text, #1c212a);
  font: inherit;
  font-size: 0.78rem;
}

.btn-primary {
  border: 1px solid var(--calc-accent, #c9a55c);
  border-radius: 999px;
  background: var(--calc-accent-bg, #fff8eb);
  color: #5c4818;
  font: inherit;
  font-size: 0.78rem;
  font-weight: 600;
  padding: 0.28rem 0.85rem;
  cursor: pointer;
  height: fit-content;
}

.btn-primary:hover {
  background: #fff3d6;
  border-color: #b8944a;
}

/*
 * ── 暗色主题（用户 2026-09-13「这个没有黑夜模式」）──
 *
 * 本组件的颜色一律写成 `var(--calc-*, 浅色兜底)`，而 `--calc-*` 只在
 * `.calculator-page.theme-light` 下定义（`assets/calculatorLight.css`）。
 * 暗色下这些变量**未定义**，于是全部落到浅色兜底：表头米白 `#f1efe9`、
 * 表体近黑字 `#1c212a` —— 黑底黑字，条目名与每档完全看不见。
 *
 * 修法：在根元素上按暗色**重定义同一组变量**（底下所有 `var()` 自动跟着变，
 * 不必逐条重复），再把少量硬编码色对齐 `.opt-section` 那套暗色值 ——
 * 同区块的兄弟表格就是这么写的（「暗色默认 + 浅色覆盖」）。前缀带
 * `[data-theme='dark']`，浅色匹配不到，白天一个像素都不动。
 */
[data-theme='dark'] .benefit-workbench {
  --calc-surface-2: rgba(0, 0, 0, 0.25);
  --calc-border: #2a2f37;
  --calc-text: #e8eaed;
  --calc-muted: #9aa3b0;
  --calc-input-bg: #171a1f;
  --calc-accent-bg: rgba(201, 165, 92, 0.14);
}

/* 涨跌色：浅色那对（深绿 / 深红）在黑底上发闷，换成 `.opt-section` 的亮色 */
[data-theme='dark'] .benefit-workbench td.pos {
  color: #7dd3a0;
}

[data-theme='dark'] .benefit-workbench td.neg,
[data-theme='dark'] .benefit-workbench .err {
  color: #f07178;
}

/* 基准行强调：浅色的深金 `#8a6d2e` 在黑底上读不出来，提亮 */
[data-theme='dark'] .benefit-workbench .baseline-line strong,
[data-theme='dark'] .benefit-workbench .btn-primary {
  color: #e0c27a;
}

/* 列分隔线：浅色那条偏棕，暗色下换成白线 */
[data-theme='dark'] .benefit-workbench .col-resizer::before {
  background: rgba(255, 255, 255, 0.18);
}

[data-theme='dark'] .benefit-workbench .del-btn {
  border-color: rgba(240, 113, 120, 0.45);
  color: #f07178;
}

[data-theme='dark'] .benefit-workbench .btn-primary:hover {
  background: rgba(201, 165, 92, 0.22);
  border-color: #b8944a;
}
</style>
