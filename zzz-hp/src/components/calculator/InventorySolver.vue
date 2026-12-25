<script setup lang="ts">
import GearLayout from './GearLayout.vue'
import GearDisclosure from './GearDisclosure.vue'
import { visibleAttributeWarnings } from '@/components/calculator/attributeNotices'
import ArcadeLayer from './ArcadeLayer.vue'
import { computed, onMounted, nextTick, shallowRef, ref, watch, onDeactivated, onBeforeUnmount } from 'vue'
import { inventoryRule, solveInventory, type InventoryBridge } from '@/utils/inventoryOptimizer'
import { discSelection, discOptions, discMainValue, type DriveDiscPiece } from '@/utils/driveDiscBuild'
import { discSignature, inventoryStorage, type InventorySnapshot } from '@/utils/discInventory'
import { AFFIX_COUNT_FIELDS } from '@/utils/affixPanelCalc'
import { resolveActivePanelSourceKind } from '@/utils/agentPanelSources'
import type { AgentPanelSources } from '@/types/damageCalcHistory'
import { attributeLimitEventIssue, attributeLimitEvents, type AffixAttributeLimit } from '@/utils/affixAttributeLimits'
import type { AffixFlow } from '@/utils/affixFlowObjective'
import type { PanelStats } from '@/types/calculatorPanel'
import type { TeamSlot } from './DamageCalcPage.vue'
import { AGENT_ELEMENTS } from '@/constants/agentElements'
import { snapshotCalculationInput } from '@/utils/reactiveUnwrap'
import LoadoutOverview from './LoadoutOverview.vue'
import LoadoutChanges from './LoadoutChanges.vue'
import AttributeLimitEditor from './AttributeLimitEditor.vue'
import DiscInventoryGrid from './DiscInventoryGrid.vue'
import DiscSetText from './DiscSetText.vue'
import { commonDiscStat, discChoiceStyle, type DiscSetItem } from '@/components/calculator/discDisplay'

const incompleteMember = ref<string>()
const props = defineProps<{
  arcade?: boolean
  visible?: boolean
  bridge: InventoryBridge
  team: TeamSlot[]
  agents: { id: string; name: string; profession?: string }[]
  sets: DiscSetItem[]
  panels?: Record<string, AgentPanelSources>
  limits: Map<string, AffixAttributeLimit[]>
  fields: { key: keyof PanelStats; label: string }[]
  flows: AffixFlow[]
  flowProblem: string
  constraintFlow: Pick<AffixFlow, 'id' | 'hits'>
  generation?: number
}>()
type Report = Awaited<ReturnType<typeof solveInventory>>
const report = shallowRef<Report>()
const warehouse = shallowRef<InventorySnapshot>()
const status = ref(''),
  progress = ref(0),
  busy = ref(false)
const emit = defineEmits<{ theory: []; running: [value: boolean] }>()
watch(busy, value => emit('running', value), { flush: 'sync' })

const excluded = ref<string[]>([])
const members = ref<{ rule: ReturnType<typeof inventoryRule>; id: string; enabled: boolean }[]>([])
const selected = computed(() => members.value.filter((m) => m.enabled))
const sets = computed(() => props.sets.filter((d) => d.id !== 'none'))
const setById = computed(() => new Map(sets.value.map(set => [set.id, set])))
const profession = (index: number) => props.agents.find(agent => agent.id === props.team[index]?.agentId)?.profession
const eligible = (id: string) => resolveActivePanelSourceKind(props.panels?.[id]) === 'affixDerived'
const agentName = (i: number) =>
  props.agents.find((a) => a.id === props.team[i]?.agentId)?.name ?? props.team[i]?.agentId
const eventsByAgent = computed(() => new Map(props.team.map(({ agentId }) =>
  [agentId, attributeLimitEvents(props.constraintFlow, agentId)])))
const events = (id: string) => eventsByAgent.value.get(id) ?? []
const solverIssue = computed(() => {
  if (props.flowProblem) return props.flowProblem
  for (const { id, rule } of selected.value) {
    const issue = attributeLimitEventIssue(
      props.limits.get(id) ?? [], events(id), props.flows[0]?.id ?? props.constraintFlow.id,
    )
    if (issue) return agentName(rule.index) + ' 的' + issue
  }
  return ''
})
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
  () => (report.value || busy.value ? JSON.stringify([props.constraintFlow, props.flows, props.flowProblem]) : ''),
  (v, old) => {
    if (v && old && v !== old) clear()
  },
)
onBeforeUnmount(() => {
  clear()
  emit('running', false)
})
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
onMounted(refresh)
async function run() {
  if (busy.value || solverIssue.value) return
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
      : [{ ...props.constraintFlow, name: '当前流程', weight: 1 }]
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
const drawer = defineModel<boolean>('drawer', { default: false })
const candidate = ref(0)
const memberIndex = ref(0)
const pending = shallowRef<Report['results'][number]>()
watch(report, () => {
  candidate.value = 0
  memberIndex.value = 0
  pending.value = undefined
})
function confirmChoice(choice: Report['results'][number]) {
  if (props.arcade) pending.value = choice
  else if (window.confirm('将所选角色的配装替换为这套逐盘配置，原汇总词条会被替换。确认应用？')) void apply(choice)
}
async function apply(choice: Report['results'][number]) {
  const result = report.value
  pending.value = undefined
  if (!result || busy.value || !result.results.includes(choice)) return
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
  <section class="inventory">
    <GearLayout v-if="!arcade || visible !== false" v-model:drawer="drawer"
      :arcade="arcade" target="inventory" settings="求解条件" title="库存分盘"
      :summary="'库存求解 · 已选 ' + selected.length + ' 人'" :context="'库存 ' + (warehouse?.items.length ?? '—') + ' 张'"
      :busy="busy" @switch="$event === 'theory' && emit('theory')"
      hint="为已选角色各配齐六张盘，音擎和未选角色的穿戴保持不变。仓库锁定只防编辑和删除。">
      <template #settings>
        <slot />
        <h3>优化角色 · 已选 {{ selected.length }} 人</h3>
        <p v-if="!arcade">
          每人配齐六个位置。未选角色保留原盘，音擎不变。以整队角色配置为基准，沿用上方流程与权重。仓库锁定只防编辑和删除。
        </p>
        <fieldset :disabled="busy">
          <div class="row">
            <button @click="refresh">刷新库存</button><span>{{ warehouse?.items.length ?? '—' }} 张</span
            ><a href="/drive-disc-inventory" target="_blank" rel="noopener">管理仓库 ↗</a>
          </div>
          <GearDisclosure v-if="warehouse?.items.length" :arcade="arcade" wide title="排除指定盘" :summary="excluded.length + ' 张'">
            <DiscInventoryGrid :sets="sets" :arcade="arcade" :items="warehouse.items" v-slot="{ item }"
              ><label
                ><input v-model="excluded" type="checkbox" :value="item.piece.id" />排除</label
              ></DiscInventoryGrid
            >
          </GearDisclosure>
          <div v-for="({ rule, id }, idx) in members" :key="id" class="member">
            <label
              ><input v-model="members[idx]!.enabled" type="checkbox" :disabled="!eligible(id)" />
              {{ agentName(rule.index) }}</label
            >
            <span v-if="!eligible(id)">请先确认词条导入，可从逐盘空装开始</span>
            <GearDisclosure v-else-if="selected.some((m) => m.id === id)" :arcade="arcade" wide
              :completion-issue="incompleteMember === id ? '请填写属性限值' : undefined"
              :title="agentName(rule.index) + ' · 配装限制'" :summary="(limits.get(id)?.length ?? 0) + ' 项属性限制'">
              <template #label>套装、位置与属性约束 · {{ limits.get(id)?.length ?? 0 }} 项属性限制</template>
              <div class="row">
                <label
                  >四件套
                  <select v-model="rule.four" class="inventory-set-select" :style="arcade ? discChoiceStyle(setById.get(rule.four)) : undefined">
                    <option value="">不限</option>
                    <option v-for="d in sets" :key="d.id" :value="d.id" :style="arcade ? discChoiceStyle(d) : undefined">{{ d.name }}</option>
                  </select></label
                >
                <label
                  >两件套
                  <select v-model="rule.two" class="inventory-set-select" :style="arcade ? discChoiceStyle(setById.get(rule.two)) : undefined">
                    <option value="">不限</option>
                    <option v-for="d in sets" :key="d.id" :value="d.id" :style="arcade ? discChoiceStyle(d) : undefined">{{ d.name }}</option>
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
              <GearDisclosure v-for="pos in rule.positions" :key="pos.slot" :arcade="arcade"
                :title="pos.slot + ' 号位'" :summary="pos.fixed ? '固定' : pos.mains.length || pos.element || pos.sub ? '已限制' : '不限'">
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
              </GearDisclosure>
              <p v-if="!arcade">属性约束 · 与该角色的词条分析共用，事件取当前流程。</p>
              <AttributeLimitEditor
                :model-value="limits.get(id)!"
                :limit-fields="fields"
                :limit-events="arcade ? undefined : events(id)"
                @incomplete="incompleteMember = $event ? id : undefined"
                @update:model-value="limits.set(id, $event)"
              />
            </GearDisclosure>
            <span v-else>保留原配装</span>
          </div>
        </fieldset>
      </template>
      <template #actions>
        <div class="solve-actions row">
          <button v-if="!busy" class="primary solve-primary" :disabled="!selected.length || !!solverIssue" @click="run">
            开始求解
          </button>
          <button v-else @click="controller?.abort()">停止 · 已评估 {{ progress }} 套</button>
          <span v-if="!arcade" role="status">{{ solverIssue || status }}</span>
          <small v-else>整队分配 · 确认后应用</small>
        </div>
      </template>
      <template #default>
        <p v-if="arcade && (solverIssue || status)" class="ag-warning" role="status">{{ solverIssue || status }}</p>
        <div v-if="arcade && !report && !status && !solverIssue" class="ag-empty ag-ready">
          <strong>库存分盘 · 已选 {{ selected.length }} 人</strong>
          <span v-if="busy">正在匹配库存…</span>
          <span v-else-if="!warehouse">正在读取库存…</span>
          <template v-else-if="!warehouse.items.length">
            <span>仓库没有驱动盘。添加后返回这里刷新库存。</span>
            <a href="/drive-disc-inventory" target="_blank" rel="noopener">去管理仓库 ↗</a>
          </template>
          <span v-else-if="!selected.length">请选择参与优化的角色，并确认词条导入。</span>
          <span v-else>确认配装限制后，点「开始求解」查看分盘方案。</span>
        </div>
        <p class="scope-note">按库存实际等级与属性计算。冲击力、掌控或能量回复变化不会自动调整出手及触发次数。</p>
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
          <div v-if="arcade && report.results.length" class="ag-candidates">
            <select v-model.number="candidate" aria-label="库存候选配装" @change="memberIndex = 0">
              <option v-for="(item, index) in report.results" :key="index" :value="index">
                第 {{ index + 1 }} 套 · {{ item.flowScore ? '综合提升 ' + format(item.score) + '%' : '总伤 ' + format(item.damage) }}
              </option>
            </select>
            <button type="button" class="ag-primary" :disabled="busy" @click="confirmChoice(report.results[candidate]!)">应用整套配装</button>
          </div>
          <component :is="arcade ? 'section' : 'details'" v-for="(result, i) in report.results" :key="i"
            v-show="!arcade || candidate === i" :open="!arcade && i === 0">
            <summary v-if="!arcade">
              第 {{ i + 1 }} 套 ·
              {{ result.flowScore ? '综合提升 ' + format(result.score) + '% · ' : '' }}当前流程
              {{ format(result.baseline) }} → {{ format(result.damage) }}
              <span v-if="!result.flowScore && result.baseline > 0"
                >（{{ result.damage > result.baseline ? '+' : ''
                }}{{ format((result.damage / result.baseline - 1) * 100) }}%）</span
              >
            </summary>
            <LoadoutOverview :score="result.flowScore" :baseline="result.baseline" :damage="result.damage" />
            <div v-if="arcade" class="ag-subtabs">
              <button v-for="(member, j) in result.members" :key="member.index" type="button"
                :aria-pressed="memberIndex === j" @click="memberIndex = j">{{ agentName(member.index) }}</button>
            </div>
            <div v-for="(member, j) in result.members" v-show="!arcade || j === memberIndex" :key="member.index" class="member">
              <strong>{{ agentName(member.index) }}</strong>
              <span>
                <DiscSetText v-if="arcade" :sets="sets" :text="setsFor(result.assignments[j]!.build.pieces)" />
                <template v-else>{{ setsFor(result.assignments[j]!.build.pieces) }}</template>
              </span>
              <GearDisclosure :arcade="arcade" flat :title="agentName(member.index) + ' · 属性变化'">
                <LoadoutChanges :embedded="arcade" :before="member.before" :after="member.after" :fields="fields" />
              </GearDisclosure>
              <p v-for="(row, k) in member.comparison.rows" :key="k">
                {{
                  row.eventId
                    ? events(team[member.index]!.agentId).find((e) => e.id === row.eventId)?.label
                    : '局外'
                }}
                · {{ fields.find((f) => f.key === row.key)?.label }} {{ row.after }}
                {{ row.mode === 'max' ? '≤' : '≥' }} {{ row.target }} ✓
              </p>
              <p v-for="warning in visibleAttributeWarnings(member.warnings)" :key="warning.key">
                注意 · {{ fields.find((f) => f.key === warning.key)?.label }}
                {{ warning.unknown ? '数据不足' : '下降' }}
              </p>
              <div v-for="p in result.assignments[j]!.build.pieces" :key="p.id" class="piece">
                <b>{{ p.slot }} 号 · {{ changes(member.index, p) }}</b>
                <DiscSetText v-if="arcade" :sets="sets" :text="describe(p)" />
                <template v-else>{{ describe(p) }}</template>
                <small>
                  <template v-for="(s, i) in p.subs" :key="s.key">
                    <template v-if="i"> / </template>
                    <span :class="{ 'common-stat': arcade && commonDiscStat(profession(member.index), s.key) }">{{ AFFIX_COUNT_FIELDS.find(f => f.key === s.key)?.label }} +{{ s.upgrades }}</span>
                  </template>（强化次数）
                </small>
              </div>
            </div>
            <button v-if="!arcade" class="primary" :disabled="busy" @click="confirmChoice(result)">应用整套配装</button>
          </component>
          <ArcadeLayer v-if="arcade && pending" open title="应用整套配装" kind="confirm" icon="grid" @close="pending = undefined">
            <p>第 {{ candidate + 1 }} 套将替换以下角色的逐盘配置和原汇总词条。</p>
            <p v-for="(member, j) in pending.members" :key="member.index">
              <strong>{{ agentName(member.index) }}</strong> · <DiscSetText :sets="sets" :text="setsFor(pending.assignments[j]!.build.pieces)" />
            </p>
            <template #footer>
              <button type="button" @click="pending = undefined">取消</button>
              <button type="button" class="ag-primary" :disabled="busy" @click="apply(pending)">确认应用</button>
            </template>
          </ArcadeLayer>
        </template>
      </template>
    </GearLayout>
  </section>
</template>
<style scoped>
.piece .common-stat { color: var(--arc-ink); font-weight: 750; background-color: var(--arc-common-stat-bg) }
.inventory {min-width:0; overflow-wrap:anywhere}
.inventory h3{font-size:.95rem;margin:0}
.inventory p{font-size:.84rem;line-height:1.6}
.inventory .member{background:var(--analysis-surface);border-color:var(--analysis-line)}
.inventory .member>label:first-child{font-weight:700}
.inventory .member>details>summary{font-weight:500}
.inventory .solve-primary{color:var(--calc-run-text);background:var(--calc-run-bg);border-color:var(--calc-run-border);min-width:9rem;padding:.65rem 1.5rem}
.inventory .scope-note{opacity:.8}
.inventory select{max-width:100%}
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
