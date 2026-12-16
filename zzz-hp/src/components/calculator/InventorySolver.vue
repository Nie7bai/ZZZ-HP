<script setup lang="ts">
import { computed, nextTick, shallowRef, ref, watch, onDeactivated, onBeforeUnmount } from 'vue'
import { inventoryRule, solveInventory, type InventoryBridge } from '@/utils/inventoryOptimizer'
import { discSelection, discOptions, discMainValue, type DriveDiscPiece } from '@/utils/driveDiscBuild'
import { discSignature, inventoryStorage, type InventorySnapshot } from '@/utils/discInventory'
import { AFFIX_COUNT_FIELDS } from '@/utils/affixPanelCalc'
import { resolveActivePanelSourceKind } from '@/utils/agentPanelSources'
import type { AgentPanelSources } from '@/types/damageCalcHistory'
import type { AffixAttributeLimit } from '@/utils/affixAttributeLimits'
import type { AffixFlow } from '@/utils/affixFlowObjective'
import type { PanelStats } from '@/types/calculatorPanel'
import type { TeamSlot } from './DamageCalcPage.vue'
import { AGENT_ELEMENTS } from '@/constants/agentElements'
import { snapshotCalculationInput } from '@/utils/reactiveUnwrap'
import AffixFlowScores from './AffixFlowScores.vue'
import AttributeLimitEditor from './AttributeLimitEditor.vue'
import DiscInventoryGrid from './DiscInventoryGrid.vue'

const props = defineProps<{
  bridge: InventoryBridge
  team: TeamSlot[]
  agents: { id: string; name: string }[]
  sets: { id: string; name: string }[]
  panels?: Record<string, AgentPanelSources>
  limits: Map<string, AffixAttributeLimit[]>
  fields: { key: keyof PanelStats; label: string }[]
  flows: AffixFlow[]
  hits: AffixFlow['hits']
  generation?: number
}>()
type Report = Awaited<ReturnType<typeof solveInventory>>
const report = shallowRef<Report>()
const warehouse = shallowRef<InventorySnapshot>()
const status = ref(''),
  progress = ref(0),
  busy = ref(false),
  opened = ref(false)
const excluded = ref<string[]>([])
const members = ref<{ rule: ReturnType<typeof inventoryRule>; id: string; enabled: boolean }[]>([])
const selected = computed(() => members.value.filter((m) => m.enabled))
const sets = computed(() => props.sets.filter((d) => d.id !== 'none'))
const eligible = (id: string) => resolveActivePanelSourceKind(props.panels?.[id]) === 'affixDerived'
const agentName = (i: number) =>
  props.agents.find((a) => a.id === props.team[i]?.agentId)?.name ?? props.team[i]?.agentId
const events = (id: string) =>
  props.hits
    .map((h, i) => ({
      id: h.id,
      label: '第 ' + (i + 1) + ' 次 · ' + h.skill.name,
      owner: h.ownerAgentId,
    }))
    .filter((h) => h.owner === id)
const format = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 3 })
function setsFor(pieces: DriveDiscPiece[]) {
  const { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two, extraPairs } = discSelection(pieces)
  const label = (id: string) => sets.value.find((s) => s.id === id)?.name ?? id
  return (
    [
      four === 'none' ? '' : label(four) + ' 4件',
      [two, ...extraPairs]
        .filter((id) => id !== 'none')
        .map((id) => label(id) + ' 2件')
        .join(' · '),
    ]
      .filter(Boolean)
      .join(' · ') || '散搭'
  )
}
function describe(p?: DriveDiscPiece) {
  if (!p) return '空'
  const name = sets.value.find((d) => d.id === p.setId)?.name ?? p.setId
  const main = discOptions(p.slot, p.rank).find((o) => o.id === p.main)?.label ?? p.main
  return [
    name,
    p.rank + ' · Lv.' + p.level,
    (p.element ?? '') +
      main +
      ' +' +
      discMainValue(p) +
      (p.main.endsWith('Flat') || p.main === 'mastery' ? '' : '%'),
    p.id,
  ].join(' · ')
}
function changes(index: number, p: DriveDiscPiece) {
  const old = props.team[index]?.discBuild?.pieces.find((v) => v.slot === p.slot)
  return old?.id === p.id && discSignature(old) === discSignature(p) ? '保留' : old ? '替换' : '穿戴'
}
function differences(a: PanelStats, b: PanelStats) {
  return props.fields
    .flatMap(({ key, label }) =>
      a[key] === b[key] ? [] : [label + ' ' + (a[key] ?? '未知') + ' → ' + (b[key] ?? '未知')],
    )
    .join(' · ')
}
let controller: AbortController | undefined
function clear() {
  controller?.abort()
  report.value = undefined
  status.value = ''
}
function reset() {
  clear()
  members.value = props.team.flatMap((s, i) => {
    if (!s.agentId) return []
    return [{ id: s.agentId, enabled: eligible(s.agentId), rule: inventoryRule(i) }]
  })
}
watch(
  () =>
    [props.generation, ...props.team.map((s) => [s.agentId, eligible(s.agentId)].join('/'))].join('|'),
  reset,
  { immediate: true },
)
watch([members, excluded, () => props.limits], clear, { deep: true })
watch(() => props.bridge.token, clear)
watch(
  () => (report.value || busy.value ? JSON.stringify([props.hits, props.flows]) : ''),
  (v, old) => {
    if (v && old && v !== old) clear()
  },
)
onBeforeUnmount(clear)
onDeactivated(clear)
async function refresh() {
  if (busy.value) return
  clear()
  try {
    const fresh = await inventoryStorage().read()
    if (!busy.value && (!warehouse.value || warehouse.value.revision <= fresh.revision))
      warehouse.value = fresh
  } catch (e) {
    status.value = String(e)
  }
}
function toggle(event: Event) {
  opened.value = (event.target as HTMLDetailsElement).open
  if (opened.value && !warehouse.value) void refresh()
}
async function run() {
  if (busy.value) return
  clear()
  busy.value = true
  progress.value = 0
  const job = (controller = new AbortController())
  try {
    const db = await inventoryStorage().read()
    job.signal.throwIfAborted()
    warehouse.value = db
    const { input, sync } = props.bridge.source()
    const flows = props.flows.length
      ? props.flows
      : [{ id: 'current', name: '当前流程', hits: props.hits, weight: 1 }]
    const rules = selected.value.map(({ rule, id }) => ({ ...rule, limits: props.limits.get(id) ?? [] }))
    const result = await solveInventory(
      { input, sync, rules, flows, pieces: db.items.map((t) => t.piece), excluded: excluded.value },
      job.signal,
      (n) => (progress.value = n),
    )
    if (!job.signal.aborted) report.value = result
  } catch (e) {
    if (!job.signal.aborted) status.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
async function apply(choice: Report['results'][number]) {
  const result = report.value
  if (
    !result ||
    busy.value ||
    !window.confirm('将所选角色的配装替换为这套逐盘配置，原汇总词条会被替换。确认应用？')
  )
    return
  busy.value = true
  try {
    const fresh = await inventoryStorage().read()
    if (result !== report.value || fresh.revision !== warehouse.value?.revision) {
      report.value = undefined
      warehouse.value = fresh
      throw Error('库存或方案发生变化，请重新求解')
    }
    props.bridge.apply(snapshotCalculationInput(choice.assignments))
    report.value = undefined
    await nextTick()
    status.value = '已应用到当前方案'
  } catch (e) {
    status.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <details class="inventory" @toggle="toggle">
    <summary>库存联合求解 · {{ selected.length }} 人</summary>
    <template v-if="opened">
      <p>
        每人配齐六个位置。未选角色保留原盘，音擎不变。以整队角色配置为基准，沿用上方流程与权重。仓库锁定只防编辑和删除。
      </p>
      <fieldset :disabled="busy">
        <div class="row">
          <button @click="refresh">刷新库存</button><span>{{ warehouse?.items.length ?? '—' }} 张</span
          ><a href="/drive-disc-inventory" target="_blank" rel="noopener">管理仓库 ↗</a>
        </div>
        <details v-if="warehouse?.items.length">
          <summary>排除指定盘 · {{ excluded.length }} 张</summary>
          <DiscInventoryGrid :sets="sets" :items="warehouse.items" v-slot="{ item }"
            ><label
              ><input v-model="excluded" type="checkbox" :value="item.piece.id" />排除</label
            ></DiscInventoryGrid
          >
        </details>
        <div v-for="({ rule, id }, idx) in members" :key="id" class="member">
          <label
            ><input v-model="members[idx]!.enabled" type="checkbox" :disabled="!eligible(id)" />
            {{ agentName(rule.index) }}</label
          >
          <span v-if="!eligible(id)">请先确认词条导入，可从逐盘空装开始</span>
          <details v-else-if="selected.some((m) => m.id === id)">
            <summary>套装、位置与属性约束 · {{ limits.get(id)?.length ?? 0 }} 项属性限制</summary>
            <div class="row">
              <label
                >四件套
                <select v-model="rule.four">
                  <option value="">不限</option>
                  <option v-for="d in sets" :key="d.id" :value="d.id">{{ d.name }}</option>
                </select></label
              >
              <label
                >两件套
                <select v-model="rule.two">
                  <option value="">不限</option>
                  <option v-for="d in sets" :key="d.id" :value="d.id">{{ d.name }}</option>
                </select></label
              >
              <label
                >品质
                <select v-model="rule.rank">
                  <option value="">不限</option>
                  <option>S</option>
                  <option>A</option>
                  <option>B</option>
                </select></label
              >
              <label><input type="checkbox" v-model="rule.maxLevel" />仅满级</label>
            </div>
            <details v-for="pos in rule.positions" :key="pos.slot">
              <summary>
                {{ pos.slot }} 号位 ·
                {{ pos.fixed ? '固定' : pos.mains.length || pos.element || pos.sub ? '已限制' : '不限' }}
              </summary>
              <label
                v-if="pos.fixed || team[rule.index]?.discBuild?.pieces.some((p) => p.slot === pos.slot)"
                ><input v-model="pos.fixed" type="checkbox" />固定当前盘</label
              >
              <div v-if="pos.slot >= 4" class="row">
                主属性（不选为不限）<label v-for="o in discOptions(pos.slot, 'S')" :key="o.id"
                  ><input type="checkbox" v-model="pos.mains" :value="o.id" />{{ o.label }}</label
                >
              </div>
              <div class="row">
                <label v-if="pos.slot === 5"
                  >元素增伤
                  <select v-model="pos.element">
                    <option value="">不限</option>
                    <option v-for="e in AGENT_ELEMENTS" :key="e">{{ e }}</option>
                  </select></label
                >
                <label
                  >须有副属性
                  <select v-model="pos.sub">
                    <option value="">不限</option>
                    <option v-for="f in AFFIX_COUNT_FIELDS" :key="f.key" :value="f.key">
                      {{ f.label }}
                    </option>
                  </select></label
                >
              </div>
            </details>
            <p>属性约束 · 与该角色的词条分析共用，事件取当前流程。</p>
            <AttributeLimitEditor
              :model-value="limits.get(id)!"
              :limit-fields="fields"
              :limit-events="events(id)"
            />
          </details>
          <span v-else>保留原配装</span>
        </div>
      </fieldset>
      <div class="row">
        <button v-if="!busy" class="primary" :disabled="!selected.length" @click="run">
          求库存配装
        </button>
        <button v-else @click="controller?.abort()">停止 · 已评估 {{ progress }} 套</button>
        <span role="status">{{ status }}</span>
      </div>
      <template v-if="report">
        <p>
          {{ report.exact ? '已枚举全部符合装备条件的组合' : '限量搜索，结果仅代表本次已评估的组合' }} ·
          实算 {{ report.count }} 套
        </p>
        <p v-if="!report.results.length">
          {{
            !report.count
              ? '未找到能同时满足位置、占用和套装限制的组合。'
              : report.unknown
                ? '部分属性无法验证，未找到确认达标的配装。'
                : '未找到同时满足全部属性约束的配装。'
          }}
        </p>
        <template v-if="!report.results.length && report.nearest">
          <p>最接近的组合仍有以下限制未满足</p>
          <template v-for="m in report.nearest.members" :key="m.index">
            <p v-for="(r, k) in m.comparison.rows.filter((row) => row.gap > 0)" :key="k">
              {{ agentName(m.index) }} · {{ fields.find((f) => f.key === r.key)?.label }}
              {{
                r.unknown
                  ? '数据不足，请核对限制和事件'
                  : format(r.after!) + '，要求 ' + (r.mode === 'max' ? '≤ ' : '≥ ') + format(r.target!)
              }}
            </p>
          </template>
        </template>
        <details v-for="(result, i) in report.results" :key="i" :open="i === 0">
          <summary>
            第 {{ i + 1 }} 套 ·
            {{ result.flowScore ? '综合提升 ' + format(result.score) + '% · ' : '' }}当前流程
            {{ format(result.baseline) }} → {{ format(result.damage) }}
            <span v-if="!result.flowScore && result.baseline > 0"
              >（{{ result.damage > result.baseline ? '+' : ''
              }}{{ format((result.damage / result.baseline - 1) * 100) }}%）</span
            >
          </summary>
          <AffixFlowScores v-if="result.flowScore" :score="result.flowScore" />
          <div v-for="(member, j) in result.members" :key="member.index" class="member">
            <strong>{{ agentName(member.index) }}</strong
            ><span>{{ setsFor(result.assignments[j]!.build.pieces) }}</span>
            <p>{{ differences(member.before, member.after) || '局外面板不变' }}</p>
            <p v-for="(row, k) in member.comparison.rows" :key="k">
              {{
                row.eventId
                  ? events(team[member.index]!.agentId).find((e) => e.id === row.eventId)?.label
                  : '局外'
              }}
              · {{ fields.find((f) => f.key === row.key)?.label }} {{ row.after }}
              {{ row.mode === 'max' ? '≤' : '≥' }} {{ row.target }} ✓
            </p>
            <p v-for="warning in member.warnings" :key="warning.key">
              注意 · {{ fields.find((f) => f.key === warning.key)?.label }}
              {{ warning.unknown ? '数据不足' : '下降' }}
            </p>
            <div v-for="p in result.assignments[j]!.build.pieces" :key="p.id" class="piece">
              <b>{{ p.slot }} 号 · {{ changes(member.index, p) }}</b> {{ describe(p) }}
              <small
                >{{
                  p.subs
                    .map(
                      (s) => AFFIX_COUNT_FIELDS.find((f) => f.key === s.key)?.label + ' +' + s.upgrades,
                    )
                    .join(' / ')
                }}（强化次数）</small
              >
            </div>
          </div>
          <button class="primary" :disabled="busy" @click="apply(result)">应用整套配装</button>
        </details>
      </template>
    </template>
  </details>
</template>
<style scoped>
.inventory {
  margin: 14px 0;
  padding: 14px;
  border: 1px solid #859caa66;
  border-radius: 12px;
  overflow-wrap: anywhere;
}
fieldset {
  min-width: 0;
  padding: 0;
  border: 0;
}
summary {
  font-weight: 600;
  cursor: pointer;
  padding: 7px 0;
}
.row,
.member {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 10px 0;
}
.member {
  padding: 12px;
  border: 1px solid #859caa55;
  border-radius: 10px;
  background: #829eae0a;
}
.member > details,
.member > p,
.piece {
  width: 100%;
  margin: 0;
}
.piece {
  border-top: 1px solid #859caa44;
  padding-top: 7px;
}
small {
  display: block;
  opacity: 0.8;
}
button,
select {
  font: inherit;
  color: inherit;
  border: 1px solid #8888;
  padding: 7px 11px;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
}
.primary {
  background: #dba83422;
  border-color: #da9d37;
  font-weight: 600;
}
button:disabled {
  opacity: 0.5;
}
option {
  background: Canvas;
  color: CanvasText;
}
a {
  color: inherit;
}
</style>
