<script setup lang="ts">
import GearOutcome from './GearOutcome.vue'
import GearAllocationTable from './GearAllocationTable.vue'
import { computed } from 'vue'
import { AFFIX_PHASE_LABELS, buildAllocationRows } from '@/utils/affixOptimizer'
import type { AffixOptimizerProgress, AffixOptimizerResult } from '@/utils/affixOptimizer'
import type { AffixLibraryEntry } from '@/utils/affixLibrary'
import { formatAffixPerRoll } from '@/utils/affixLibrary'

/**
 * 最优分配结果面板
 *
 * 展示求解器给出的分配方案、总伤与提升。与旧柱图是并列的独立功能，
 * 不把结果写回柱图输入。
 */

const props = defineProps<{
  arcade?: boolean
  result: AffixOptimizerResult | null
  library: AffixLibraryEntry[]
  loading?: boolean
  error?: string | null
  /** 求解进度（仅求解中传入） */
  progress?: AffixOptimizerProgress | null
  /** 上一次完成的结果已过期（中止或条件已变） */
  stale?: boolean
  /** 最近一次求解的实际耗时（毫秒）：从点下按钮到返回，含取样、预测、复算和换档；中止或没跑过为 null */
  elapsedMs?: number | null
  /** 求解中的实时耗时（毫秒，由外层每 200ms 推一次）；没在跑为 null */
  liveMs?: number | null
  /**
   * 普通模式里「不占词条数」的组名（词条库 → 组管理里勾的）。
   *
   * 只用来在总词条数那行补一句「· 不占词条数：X」—— 否则用户看到「4 档被吃掉了」会以为规则没生效。
   */
  freeRollGroups?: string[]
}>()

const rows = computed(() =>
  props.result ? buildAllocationRows(props.library, props.result.rollsByEntryId) : [],
)

const maxRolls = computed(() =>
  rows.value.reduce((max, row) => Math.max(max, row.rolls), 0),
)

const progressLabel = computed(() => {
  const progress = props.progress
  if (!progress) return '正在准备…'
  const phase = AFFIX_PHASE_LABELS[progress.phase] ?? progress.phase
  const routes = progress.survivedRoutes != null ? `存活 ${progress.survivedRoutes} 条 · ` : ''
  return `${routes}${phase}`
})

/** 预算进度百分比；manual 模式无预算，用「已评估次数」的相对量给个粗略进度 */
const progressPercent = computed(() => {
  const progress = props.progress
  if (!progress) return 0
  if (progress.workBudget == null) return 0
  if (progress.workBudget <= 0) return 100
  return Math.min(100, Math.round((progress.workUsed / progress.workBudget) * 100))
})

function barWidth(rolls: number) {
  if (maxRolls.value <= 0) return '0%'
  return `${(rolls / maxRolls.value) * 100}%`
}

function formatNumber(value: number) {
  return Math.round(value).toLocaleString('en-US')
}

/** 耗时显示：10 秒以内保留一位小数，超过给整秒 */
function formatDuration(ms: number) {
  const seconds = Math.max(0, ms) / 1000
  return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`
}
</script>

<template>
  <div class="alloc-result">
    <template v-if="loading">
      <p class="hint">
        {{ progressLabel }}
        <template v-if="liveMs != null"> · 已用 {{ formatDuration(liveMs) }}</template>
      </p>
      <div v-if="progress && progress.workBudget != null" class="progress-track">
        <div class="progress-fill" :style="{ width: `${progressPercent}%` }" />
      </div>
      <p v-if="progress" class="hint">
        已评估 {{ progress.engineCalls }} 个方案（缓存命中 {{ progress.cacheHits }}）·
        预算用量 {{ progressPercent }}%
        <template v-if="!progress.joint && progress.baselineDamage > 0 && progress.bestTotal > progress.baselineDamage">
          · 当前最好 {{ formatNumber(progress.bestTotal) }}
        </template>
      </p>
      <p class="hint">点击「停止求解」可取消本次计算，保留上次成功的结果。</p>
    </template>
    <p v-else-if="error" class="err">{{ error }}</p>
    <p v-else-if="!result" class="hint">输入总词条数后点「开始求解」。</p>
    <template v-else>
      <p v-if="stale && !arcade" class="hint warn">
        求解条件已变，此结果已过期。请重新点「开始求解」。
      </p>
      <GearOutcome :arcade="arcade" :score="result.flowScore" :baseline="result.baselineDamage"
        :damage="result.totalDamage" :stale="stale" :changes="!!result.panels && !stale">
        <template #notice>
          <slot />
          <p v-if="result.truncated" class="hint warn">
            搜索达到计算量上限，结果可能不是全局最优。可减少参与词条、调小预算，或改用更快的搜索预设。
          </p>
          <p v-else class="hint">{{ result.exhaustive ? '已穷举，当前范围内最优' : '本次搜索找到的最佳分配' }}</p>
        </template>
        <template #changes><slot name="changes" /></template>
        <template #curve><slot name="curve" /></template>
        <template v-if="!arcade" #budget>
          <div class="budget-row">
            <div class="budget-item">
              <span class="budget-label">总词条数</span>
              <strong class="budget-value">{{ result.usedRolls }} / {{ result.maxTotalRolls }}</strong>
              <span class="budget-hint">
                每条词条 1 档 = 1 个词条
                <template v-if="freeRollGroups?.length"> · 不占词条数：{{ freeRollGroups.join('、') }}</template>
              </span>
            </div>
          </div>
        </template>
        <template #search>
          <component :is="arcade ? 'section' : 'details'" class="search-report">
            <component :is="arcade ? 'h4' : 'summary'">搜索详情 · {{ result.engineCalls }} 次评估</component>
            <div class="budget-row">
              <div class="budget-item">
                <span class="budget-label">理论求解</span>
                <strong v-if="result.exhaustive" class="budget-value">穷举 {{ result.expandedRoutes }} 种分配</strong>
                <strong v-else class="budget-value">复算 {{ result.survivedRoutes }} 条</strong>
                <span v-if="!result.exhaustive" class="budget-hint">
                  预测 {{ result.fitRounds }} 轮 · 精修 {{ result.polishPasses }} 轮 ·
                  <template v-if="result.phasesCompleted.includes('逐档搜索')">逐档搜索每档最多保留 {{ result.searchParams.beamWidth }} 条 · </template>
                  每轮复算设置 {{ result.searchParams.minRetainedRoutes }}–{{ result.searchParams.maxRetainedRoutes }} 条<template
                    v-if="result.routeFloorSaved > 0"
                    >（下限补足 {{ result.routeFloorSaved }} 条）</template><template
                    v-if="result.routeCapDropped > 0"
                    >（上限截掉 {{ result.routeCapDropped }} 条）</template>·
                  门槛 {{ Math.round(result.searchParams.initialCandidateThreshold * 1000) / 10 }}%（淘汰 {{ result.initialDropped }} 条<template
                    v-if="result.initialFloorSaved > 0"
                    > · 兜底救回 {{ result.initialFloorSaved }} 条</template>）·
                  复算门槛 {{ Math.round(result.searchParams.routeRetentionRatio * 1000) / 10 }}%（淘汰 {{ result.layerRatioDropped }} 条）
                </span>
              </div>
              <div class="budget-item">
                <span class="budget-label">搜索工作量</span>
                <strong class="budget-value">
                  {{ result.engineCalls }} 次评估
                </strong>
                <span class="budget-hint">
                  真实引擎调用（缓存命中 {{ result.cacheHits }} 次不计价）·
                  计算量 {{ Math.round(result.workUsed) }}<template v-if="result.workBudget != null"> / {{ result.workBudget }}</template>
                </span>
              </div>
            </div>


            <div class="actions">
              <span class="hint">
                引擎调用 {{ result.engineCalls }} 次 · 扩展 {{ result.expandedRoutes }} 条路线
                · 走完阶段 {{ result.phasesCompleted.join(' → ') }}
                <template v-if="elapsedMs != null"> · 耗时 {{ formatDuration(elapsedMs) }}</template>
              </span>
            </div>
          </component>
        </template>
        <GearAllocationTable v-if="arcade" :rows="rows" :used="result.usedRolls"
          :added-budget="result.maxTotalRolls" :free-roll-groups="freeRollGroups" />
        <div v-else-if="rows.length" class="table-wrap">
          <table class="alloc-table">
            <thead>
              <tr>
                <th class="group-head">组</th>
                <th>词条</th>
                <th class="num-head">每档</th>
                <th class="num-head">分配档数</th>
                <th class="num-head">合计数值</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.entry.id">
                <td class="group-cell">{{ row.entry.group || '—' }}</td>
                <td>
                  {{ row.entry.label }}
                </td>
                <td class="num-cell">{{ formatAffixPerRoll(row.entry.target, row.entry.perRoll) }}</td>
                <td class="num-cell rolls-cell">
                  <span class="rolls-bar" :style="{ width: barWidth(row.rolls) }" />
                  <span class="rolls-text">{{ row.rolls }}</span>
                </td>
                <td class="num-cell">
                  +{{ Number(row.totalValue.toFixed(2)).toLocaleString('en-US') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="hint">当前约束下没有可分配的词条。</p>


      </GearOutcome>
    </template>
  </div>
</template>

<style scoped>
.alloc-result {
  margin-top: 0.5rem;
  color: var(--calc-text, #1c212a);
}

.hint {
  margin: 0.25rem 0 0;
  font-size: 0.8rem;
  color: var(--calc-muted, #6b7280);
}

/**
 * 「组」列（2026-09-16 加）：同一字段可能同时落在 5 号位与 6 号位两组（标签一样），
 * 只靠词条名分不清；组名让两行可辨。数据本来按条目 id 记，这里纯显示。
 */
.group-head,
.group-cell {
  white-space: nowrap;
  color: var(--calc-muted, #6b7280);
  font-size: 0.92em;
}


.err {
  margin: 0.3rem 0 0;
  font-size: 0.78rem;
  color: #b42318;
}

.search-report summary { cursor:pointer; font-size:.82rem; padding: .45rem 0; }
.budget-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0.5rem;
  margin-bottom: 0.6rem;
}

.budget-item {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--calc-border, #d5dae3);
  border-radius: 8px;
  background: var(--calc-surface-2, #f1efe9);
}

.budget-label {
  font-size: 0.72rem;
  color: var(--calc-muted, #6b7280);
}

.budget-value {
  font-size: 0.95rem;
  color: var(--calc-text, #1c212a);
}

.budget-hint {
  font-size: 0.68rem;
  color: var(--calc-muted, #6b7280);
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

.rolls-cell {
  position: relative;
  min-width: 110px;
}

.rolls-bar {
  position: absolute;
  left: 0;
  top: 50%;
  height: 60%;
  transform: translateY(-50%);
  background: rgba(201, 165, 92, 0.28);
  border-radius: 2px;
  pointer-events: none;
}

.rolls-text {
  position: relative;
}

.actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-top: 0.65rem;
}

.warn {
  color: #8a6d2e;
}

.progress-track {
  position: relative;
  height: 6px;
  margin: 0.35rem 0;
  border-radius: 3px;
  background: var(--calc-border, #d5dae3);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: rgba(201, 165, 92, 0.85);
  transition: width 0.15s ease-out;
}

/*
 * ── 暗色主题（与 `AffixBenefitTable.vue` 同一处问题、同一套修法）──
 *
 * 颜色写成 `var(--calc-*, 浅色兜底)`，而 `--calc-*` 只在白天主题下定义 ——
 * 暗色下取不到变量，全部落到浅色兜底：表头米白、表体近黑字（黑底黑字）。
 * 这里按同一个模式在根元素上重定义变量，并覆盖少量硬编码色；
 * 前缀带 `[data-theme='dark']`，白天一个像素不动。
 */
[data-theme='dark'] .alloc-result {
  --calc-surface-2: rgba(0, 0, 0, 0.25);
  --calc-border: #2a2f37;
  --calc-text: #e8eaed;
  --calc-muted: #9aa3b0;
}



/* 冲突提示：与「组额度」同一对强调色（浅 #a8781f / 深 #f0d7a2） */

[data-theme='dark'] .alloc-result .warn {
  color: #e0c27a;
}

[data-theme='dark'] .alloc-result .err {
  color: #f07178;
}
</style>
