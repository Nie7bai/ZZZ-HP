<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import BuffRichText from './BuffRichText.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import InfoTip from '@/components/common/InfoTip.vue'
import NumberStepper from '@/components/common/NumberStepper.vue'
import { editableFlowStacks, flowTuning, type FlowBuffBoard, type FlowChange } from '@/utils/flowBuffEditing'
import { flowBuffColumnMatchesName, type FlowBuffTableColumn } from '@/utils/flowBuffTable'
import { formatCalcDecimal } from '@/utils/calcNumberFormat'
import { isEnvironmentBuffSourceKey } from '@/utils/buffEffect'

const props = defineProps<{
  board: FlowBuffBoard
  title: string
  active: number
  members: { name: string; avatar?: string | null }[]
  startRow?: string
  startEffect?: string
}>()
const emit = defineEmits<{ defaults: [effectId: string]; editFlow: []; extra: [effectId: string]; environment: [] }>()
const rows = computed(() => props.board.rows)
const columns = computed(() => props.board.columns)
const horizontal = ref(false)
const query = ref('')
const rowKey = ref(props.startRow ?? '')
const effectId = ref(props.startEffect ?? '')
const currentRow = computed(() => Math.max(0, rows.value.findIndex(r => r.key === rowKey.value)))
const currentColumn = computed(() => Math.max(0, columns.value.findIndex(c => c.key === effectId.value)))
const column = computed(() => columns.value[currentColumn.value])
const isField = computed(() => isEnvironmentBuffSourceKey(props.board.effects.get(column.value?.key ?? '')?.sourceKey ?? ''))
const scroller = ref<HTMLElement>()
const width = ref(214)
const range = shallowRef<{ anchor: number; to: number } | null>(null)
const dialog = ref<'locked' | 'number' | 'column' | null>(null)
const initialAmount = ref<number>()
const amount = ref<number>()
const status = ref('')
const groups = computed(() => {
  const out: { key: string; label: string; slot: number | null; span: number }[] = []
  for (const c of columns.value) {
    const last = out.at(-1)
    if (last?.key === c.groupKey) last.span++
    else out.push({ key: c.groupKey, slot: c.providerSlotIndex, label: c.groupLabel, span: 1 })
  }
  return out
})
const own = computed(() => rows.value.map(r => props.board.entries.get(r.entryId)?.buffOverrides))
const tuning = computed(() => flowTuning(props.board.effects.get(column.value?.key ?? '')))
const start = computed(() => Math.min(range.value?.anchor ?? 0, range.value?.to ?? 0))
const end = computed(() => Math.max(range.value?.anchor ?? 0, range.value?.to ?? 0))
const pad = (n: number) => String(n + 1).padStart(2, '0')
const state = (i: number, j: number) => props.board.states[rows.value[i]!.key + '|' + columns.value[j]!.key] ?? 'na'
const editable = computed(() => rows.value.filter((_, i) => props.board.editable && state(i, currentColumn.value) !== 'na' &&
  (!range.value || (i >= start.value && i <= end.value))))
const adjustable = computed(() => {
  const values = new Map<string, number>()
  if (!tuning.value || !column.value) return values
  for (const row of editable.value) {
    const stacks = editableFlowStacks(props.board, row, column.value.key)
    if (stacks != null) values.set(row.key, stacks)
  }
  return values
})
const missingStacks = computed(() => tuning.value &&
  editable.value.some(row => props.board.states[row.key + '|' + column.value!.key] === 'on' &&
    !adjustable.value.has(row.key)))
const matches = computed(() => columns.value.filter(c => flowBuffColumnMatchesName(c, query.value)))
const position = computed(() => matches.value.findIndex(c => c.key === column.value?.key) + 1)
function heading(c: FlowBuffTableColumn) {
  return c.badge ? c.badge + ' · ' + c.label : c.label
}
function fullHeading(c: FlowBuffTableColumn) {
  return (c.badge ? c.badge + ' · ' : '') + (c.tipTitle || c.label)
}
// 范围可以列出多段招式，招式名里还可能带 [4命]。先展示实际效果，范围在说明中另起一段。
/** 说明按换行与句号拆成多段，与危局 buff 文本同口径 */
function noteParagraphs(text: string | null | undefined) {
  return String(text ?? '')
    .split(/\n+|(?<=。)(?![」』】])/u)
    .map((part) => part.trim())
    .filter(Boolean)
}

function effectLines(text: string) {
  const end = text.startsWith('[') ? text.lastIndexOf(']') + 1 : 0
  const effect = text.slice(end).trim()
  return end && effect ? [effect, '适用范围　' + text.slice(0, end)] : [text]
}
function effectLabel(c: FlowBuffTableColumn) {
  if (!props.board.enabled.has(c.key)) return '未启用'
  return effectLines(c.details?.[0] ?? '')[0]
}
function step(i: number) {
  const r = rows.value[i]!
  return r.label + (r.badge ? ' · ' + r.badge : '')
}
function lockReason(j: number) {
  if (!props.board.enabled.has(columns.value[j]!.key)) return '方案未启用'
  return '受益者不匹配'
}
const lock = computed(() => column.value && rows.value.length ? lockReason(currentColumn.value) : '')
const matrix = computed(() => {
  const data = rows.value.map((r, i) => columns.value.map((c, j) => {
    const mode = state(i, j)
    const stacks = own.value[i]?.stacksByEffectId?.[c.key]
    const value = mode !== 'on' ? '' : stacks != null ? formatCalcDecimal(stacks) + ' 层' : ''
    const label = mode === 'na' ? lockReason(j) : mode === 'off' ? '已关闭' : value || '继承'
    return { i, j, mode, value, label: step(i) + ' · ' + heading(c) + ' · ' + label,
      before: mode === 'on' && i > 0 && state(i-1,j) === 'on',
      after: mode === 'on' && i < rows.value.length-1 && state(i+1,j) === 'on' }
  }))
  return horizontal.value ? columns.value.map((_, j) => data.map(rr => rr[j]!)) : data
})
function focus(i: number, j: number) {
  rowKey.value = rows.value[i]?.key ?? ''
  effectId.value = columns.value[j]?.key ?? ''
}
async function reveal() {
  await nextTick()
  const box = scroller.value
  const cell = box?.querySelector<HTMLElement>('.bt-node.current')
  if (!box || !cell) return
  const first = box.querySelector('thead th')!.getBoundingClientRect()
  const area = box.getBoundingClientRect(), rect = cell.getBoundingClientRect()
  const left = first.right, top = box.querySelector('thead')!.getBoundingClientRect().bottom
  if (rect.left < left || rect.right > area.right - 10) box.scrollLeft += rect.left - left - (area.right - left - rect.width)/2
  if (rect.top < top || rect.bottom > area.bottom - 10) box.scrollTop += rect.top - top - (area.bottom - top - rect.height)/2
}
onMounted(() => {
  if (props.startEffect && !columns.value.some(c => c.key === props.startEffect)) status.value = '当前流程未涉及这项增益'
  void reveal()
})
watch([() => rows.value.map(r => r.key).join('|'), () => columns.value.map(c => c.key).join('|')], () => {
  range.value = null
  dialog.value = null
  tip.value = null
})
function orient(value: boolean) {
  horizontal.value = value
  void reveal()
}
function locate(delta: number) {
  const all = query.value.trim() ? matches.value : columns.value
  if (!all.length) return
  const idx = all.findIndex(c => c.key === column.value?.key)
  effectId.value = all[idx < 0 || !delta ? 0 : (idx + delta + all.length) % all.length]!.key
  void reveal()
}
watch(query, () => { if (query.value.trim()) locate(0) })
function selectColumn(j: number) {
  focus(currentRow.value, j)
  if (!range.value) dialog.value = 'column'
}
function selectRow(i: number) {
  focus(i, currentColumn.value)
  if (range.value) range.value = { ...range.value, to: i }
}
function toggleRange() {
  hideTip()
  dialog.value = null
  range.value = range.value ? null : { anchor: currentRow.value, to: currentRow.value }
  void reveal()
}
function adjustEdge(which: 'start' | 'end', event: Event) {
  const i = Number((event.target as HTMLSelectElement).value)
  range.value = which === 'start' ? { anchor: i, to: end.value } : { anchor: start.value, to: i }
  focus(i, currentColumn.value)
  void reveal()
}
function apply(action: FlowChange) {
  if (!column.value || !editable.value.length) return
  const keys = typeof action === 'object' ? [...adjustable.value.keys()] : editable.value.map(r => r.key)
  props.board.apply(keys, column.value.key, action)
  range.value = null
  dialog.value = null
}
function editNumber() {
  if (!adjustable.value.size) return
  const values = new Set(adjustable.value.values())
  initialAmount.value = values.size === 1 ? values.values().next().value : undefined
  amount.value = initialAmount.value
  dialog.value = 'number'
}
function applyNumber() {
  if (amount.value == null || amount.value === initialAmount.value) {
    dialog.value = null
    range.value = null
    return
  }
  apply({ key: 'stacksByEffectId', value: amount.value })
}
function defaults() {
  const c = column.value
  if (!c) return
  dialog.value = null
  if (isField.value) emit('environment')
  else if (c.groupKey === 'extra') emit('extra', c.key)
  else emit('defaults', c.key)
}
const tip = shallowRef<{ title: string; lines: string[]; x: number; top: number; maxHeight: number; above: boolean; cell: boolean } | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined
function hideTip() {
  clearTimeout(timer)
  tip.value = null
}
function keepTip() {
  clearTimeout(timer)
}
function leaveTip() {
  clearTimeout(timer)
  if (tip.value) timer = setTimeout(hideTip, 160)
}
onBeforeUnmount(hideTip)
watch(dialog, hideTip)
function hover(event: MouseEvent, j: number, i?: number) {
  hideTip()
  if (drag || dialog.value) return
  if (window.matchMedia?.('(hover: none)').matches) return
  const width = Math.min(400, innerWidth - 20)
  const x = event.clientX + width + 16 <= innerWidth
    ? event.clientX + 8 : Math.max(10, event.clientX - width - 8)
  const cell = i == null ? null : (event.currentTarget as HTMLElement).getBoundingClientRect()
  const above = !!cell && cell.top > innerHeight - cell.bottom
  const top = cell ? (above ? cell.top - 6 : cell.bottom + 6) : event.clientY
  const limit = Math.min(360, innerHeight * .52)
  const maxHeight = cell ? Math.max(0, Math.min(limit, (above ? top : innerHeight - top) - 10)) : limit
  timer = setTimeout(() => {
    const c = columns.value[j]
    if (!c) return
    const r = i == null ? null : rows.value[i]
    const lines = [...(c.details ?? [])]
    if (r && i != null) {
      lines[0] = props.board.cellText(r.key, c.key) ?? '事件参数未确定'
      const note = props.board.cellNote(r.key, c.key)
      if (note) lines.push(note)
      if (state(i,j) === 'na') lines.unshift(lockReason(j))
    }
    tip.value = {
      x, top: cell ? top : Math.max(8, Math.min(innerHeight - limit - 10, top)),
      maxHeight, above, cell: !!r,
      title: (r ? r.label + ' · ' : '') + fullHeading(c), lines: lines.flatMap(effectLines),
    }
  }, 380)
}

let drag: { index: number; col: number; pointer: number; active: boolean; prior: typeof range.value } | null = null
let consumed = false
function press(e: PointerEvent, i: number, j: number) {
  consumed = false
  hideTip()
  if (e.button !== 0 || !e.isPrimary || (e.pointerType === 'touch' && !range.value)) return
  drag = { index:i, col:j, pointer:e.pointerId, active:false, prior:range.value }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function dragTo(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.pointer) return
  const node = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.bt-node')
  if (!node || !scroller.value?.contains(node)) return
  const i = Number(node.dataset.row)
  if (!drag.active && i === drag.index) return
  drag.active = true
  focus(i, drag.col)
  range.value = { anchor: drag.index, to: i }
}
function release(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.pointer) return
  consumed = drag.active
  if (e.type === 'pointercancel') range.value = drag.prior
  drag = null
}
function clickCell(event: MouseEvent, i: number, j: number) {
  if (consumed && event.detail) { consumed = false; return }
  hideTip()
  focus(i,j)
  if (range.value) {
    range.value = { ...range.value, to: i }
    return
  }
  const mode = state(i,j)
  if (mode === 'na') { dialog.value = 'locked'; return }
  props.board.apply([rowKey.value], effectId.value, mode === 'on' ? 'off' : 'on')
}
let resizeStart = 0
function resize(e: PointerEvent) {
  if (e.type === 'pointerdown') {
    resizeStart = width.value - e.clientX
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  } else if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
    width.value = Math.max(110, Math.min(540, resizeStart + e.clientX))
  }
}
</script>

<template>
  <section class="bc-card bt-table" :class="{ horizontal, choosing: range }" :style="{ '--bt-lead': width + 'px' }" @keydown.esc="!dialog && (range = null)">
    <header class="bc-head">
      <CalculatorAvatar :avatar-image="members[active]?.avatar" :name="members[active]?.name || '未选择'" />
      <h3 :title="title">{{ title }}</h3>
      <InfoTip label="流程增益表说明" title="流程增益表">
        <dl class="arc-tip-guide">
          <dt>单击开关</dt><dd>点一下关闭，再点恢复。数字表示自定义的层数，开关保留改值。</dd>
          <dt>批量调整</dt><dd>沿一条增益拖选，在底栏调整整段。触屏可先点「区间调整」再拖动。锁定项会跳过。</dd>
          <dt>整条增益</dt><dd>点增益名查看来源和说明，可整条开关或恢复继承。只影响当前流程。</dd>
          <dt>查看</dt><dd>拖动表头左上角右边缘可调整名称列宽。搜索框按回车定位下一项。</dd>
        </dl>
      </InfoTip>
      <div class="bc-segment">
        <button type="button" :aria-pressed="!horizontal" @click="orient(false)">纵排</button>
        <button type="button" :aria-pressed="horizontal" @click="orient(true)">横排</button>
      </div>
      <div class="bt-tools">
        <label class="bt-search">
          <input v-model="query" type="search" aria-label="定位增益" placeholder="定位增益" @keydown.enter.prevent="locate($event.shiftKey ? -1 : 1)" />
          <small v-if="query">{{ position }}/{{ matches.length }}</small>
        </label>
        <button v-for="dir in [-1,1]" :key="dir" class="arc-btn" type="button" :aria-label="dir === 1 ? '下一项' : '上一项'" @click="locate(dir)">
          <ArcadeIcon name="go" :size="16" :style="{ transform: dir === 1 ? 'none' : 'rotate(180deg)' }" />
        </button>
        <button class="arc-btn arc-primary" type="button" :disabled="!column || !rows.length || !board.editable"
          :aria-pressed="!!range" @click="toggleRange">{{ range ? '退出区间' : '区间调整' }}</button>
      </div>
    </header>
    <div v-if="!rows.length || !columns.length" class="bc-empty">
      {{ !rows.length ? '当前角色在这套流程中没有出招' : '当前流程没有可用的增益' }}
      <button class="arc-btn" type="button" @click="!rows.length ? emit('editFlow') : emit('defaults', '')">{{ !rows.length ? '编辑流程' : '查看方案默认' }}</button>
    </div>
    <div v-else ref="scroller" class="bt-scroll" :inert="!board.editable" @scroll="hideTip" @pointermove="dragTo" @pointerup="release" @pointercancel="release">
      <table :style="{ '--bt-count': horizontal ? rows.length : columns.length }" aria-label="流程增益表">
        <colgroup><col class="bt-lead" /><col :span="horizontal ? rows.length : columns.length" /></colgroup>
        <thead>
          <tr>
            <th class="bt-axis" :rowspan="horizontal ? 1 : 2">
              <b>{{ horizontal ? '增益来源' : '招式流程' }}</b>
              <small>{{ rows.length }} 步 · {{ columns.length }} 项增益</small>
              <span aria-label="调整名称列宽" class="bt-resize" @pointerdown="resize" @pointermove="resize" />
            </th>
            <template v-if="horizontal">
              <th v-for="(r,i) in rows" :key="r.key" :class="{ active: currentRow === i }">
                <button type="button" :title="step(i)" @click="selectRow(i)"><em>{{ pad(i) }}</em><b>{{ step(i) }}</b></button>
              </th>
            </template>
            <template v-else>
              <th v-for="g in groups" :key="g.key" :colspan="g.span" class="bt-source" :data-provider="g.slot">
                <div><CalculatorAvatar v-if="g.slot != null" :avatar-image="members[g.slot]?.avatar" :name="g.label" /><b>{{ g.label }}</b></div>
              </th>
            </template>
          </tr>
          <tr v-if="!horizontal">
            <th v-for="(c, j) in columns" :key="c.key" :class="{ active:currentColumn === j, inactive: !board.enabled.has(c.key) }">
              <button type="button" @click="selectColumn(j)" @mouseenter="hover($event,j)" @mouseleave="leaveTip">
                <b>{{ heading(c) }}</b><small>{{ effectLabel(c) }}</small>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(line,n) in matrix" :key="horizontal ? columns[n]!.key : rows[n]!.key"
            :class="{ active: n === (horizontal ? currentColumn : currentRow) }">
            <th v-if="horizontal" :data-provider="columns[n]!.providerSlotIndex">
              <button type="button" @click="selectColumn(n)" @mouseenter="hover($event,n)" @mouseleave="leaveTip">
                <CalculatorAvatar :avatar-image="columns[n]!.providerSlotIndex != null ? members[columns[n]!.providerSlotIndex!]?.avatar : null" :name="columns[n]!.groupLabel" />
                <span><b>{{ heading(columns[n]!) }}</b><small>{{ effectLabel(columns[n]!) }} · {{ columns[n]!.groupLabel }}</small></span>
              </button>
            </th>
            <th v-else>
              <button type="button" :title="step(n)" @click="selectRow(n)"><em>{{ pad(n) }}</em><b>{{ step(n) }}</b>
              </button>
            </th>
            <td v-for="cell in line" :key="horizontal ? cell.i : cell.j"
              :class="{ stripe: horizontal ? cell.i === currentRow : cell.j === currentColumn,
                selected: range && cell.j === currentColumn && cell.i >= start && cell.i <= end }">
              <button type="button" class="bt-node" :data-row="cell.i" :data-col="cell.j" :aria-label="cell.label"
                :aria-pressed="cell.mode === 'on'" :class="[cell.mode, { before:cell.before, after:cell.after, chosen:cell.j === currentColumn, current: cell.i === currentRow && cell.j === currentColumn }]"
                @pointerdown="press($event,cell.i,cell.j)" @click="clickCell($event,cell.i,cell.j)"
                @mouseenter="hover($event,cell.j,cell.i)" @mouseleave="leaveTip">
                <ArcadeIcon v-if="cell.mode === 'na'" name="lock" :size="15" />
                <span v-else-if="cell.mode === 'off'">−</span>
                <span v-else-if="cell.value" class="bt-custom">{{ cell.value }}</span>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer class="bt-foot" aria-live="polite">
      <template v-if="range && column">
        <div class="bt-bounds">
          <b>{{ heading(column) }}</b>
          <template v-for="edge in (['start','end'] as const)" :key="edge">
            <span v-if="edge === 'end'">至</span>
            <select :value="edge === 'start' ? start : end" :aria-label="edge === 'start' ? '区间起点' : '区间终点'" @change="adjustEdge(edge, $event)">
              <option v-for="(r,i) in rows" :key="r.key" :value="i">{{ pad(i) }}</option>
            </select>
          </template>
          <small v-if="tuning">可调层 {{ adjustable.size }} 步{{ missingStacks ? '，参数未确定的出招将跳过' : '' }}</small>
          <small v-else>可调 {{ editable.length }} 步</small>
        </div>
        <div class="bt-actions">
          <button type="button" class="arc-btn" :disabled="!editable.length" @click="apply('inherit')">恢复继承</button>
          <button type="button" class="arc-btn" :disabled="!editable.length" @click="apply('off')">区间关闭</button>
          <button v-if="tuning" type="button" class="arc-btn arc-primary" :disabled="!adjustable.size" @click="editNumber">设{{ tuning.label }}</button>
        </div>
      </template>
      <template v-else>
        <div class="bt-legend"><span>● 继承</span><span>⊖ 关闭</span><span><b>2</b> 改值</span><span><ArcadeIcon name="lock" :size="14" /> 锁定</span></div>
        <div v-if="column && rows.length" class="bt-actions">
          <b>{{ status || [fullHeading(column), effectLabel(column)].join(' · ') }}</b>
          <button v-if="status" type="button" class="arc-btn" @click="status = ''">知道了</button>
          <button v-else type="button" class="arc-btn" @click="selectColumn(currentColumn)">整条设置</button>
        </div>
      </template>
    </footer>
    <div v-if="tip" class="bt-tip" :class="{ 'bt-cell-tip': tip.cell }"
      @mouseenter="keepTip" @mouseleave="hideTip"
      :style="{ left: tip.x + 'px', top: tip.top + 'px', maxHeight: tip.maxHeight + 'px', transform: tip.above ? 'translateY(-100%)' : undefined }">
      <b>{{ tip.title }}</b><p v-for="(line,i) in tip.lines" :key="i"><BuffRichText :text="line" /></p>
    </div>
    <ArcadeLayer v-if="dialog && column" open kind="sheet" class="bt-settings" icon="buff"
      :title="dialog === 'locked' ? lock : dialog === 'number' ? '调整' + tuning?.label : '整条设置'" @close="dialog = null">
      <h4>{{ fullHeading(column) }}</h4>
      <p v-if="dialog !== 'locked' && missingStacks">部分出招参数未确定，调层时将跳过。</p>
      <p v-for="(detail, i) in column.details?.flatMap(effectLines)" :key="i"><BuffRichText :text="detail" /></p>
      <div v-if="column.note" class="bt-note">
        <p v-for="(paragraph, i) in noteParagraphs(column.note)" :key="i"><BuffRichText :text="paragraph" /></p>
      </div>
      <p v-if="dialog === 'locked'">{{ lock === '方案未启用' ? (isField ? '场地效果取决于当前目标和队伍条件。' : '先在方案默认中启用此项。') : '此步的参与角色不适用这项增益。' }}</p>
      <template v-if="dialog === 'number' && tuning">
        <label>{{ range ? pad(start) + ' 至 ' + pad(end) : '全流程' }} · {{ tuning.label }}
          <NumberStepper v-if="initialAmount != null" :model-value="amount!" :min="0" :max="tuning.max"
            :step="tuning.step" :button-step="1" @update:model-value="amount = $event" />
          <input v-else type="number" min="0" :max="tuning.max" :step="tuning.step"
            placeholder="层数不同，请输入" @input="amount = ($event.target as HTMLInputElement).valueAsNumber" />
        </label>
      </template>
      <div v-if="dialog === 'column'" class="bt-bulk">
        <button v-for="(label, action) in {on:'全部开启', off:'全部关闭', inherit:'恢复继承'}" :key="action"
          type="button" class="arc-btn" :disabled="!editable.length" @click="apply(action)">{{ label }}</button>
        <button type="button" class="arc-btn" :disabled="!editable.length" @click="toggleRange">选取区间</button>
        <button v-if="tuning" type="button" class="arc-btn" :disabled="!adjustable.size" @click="editNumber">设{{ tuning.label }}</button>
      </div>
      <template #footer>
        <template v-if="dialog === 'number' && tuning">
          <button type="button" class="arc-btn" @click="dialog = null">取消</button>
          <button type="button" class="arc-btn arc-primary" @click="applyNumber">应用</button>
        </template>
        <button v-else type="button" class="arc-btn" @click="defaults">{{ isField ? '查看场地' : column.groupKey === 'extra' ? '编辑额外增益' : '查看方案默认' }}</button>
      </template>
    </ArcadeLayer>
  </section>
</template>

<style scoped>
.bt-note p {
  margin: 0 0 0.4rem;
}
.bt-note p:last-child {
  margin-bottom: 0;
}
</style>
