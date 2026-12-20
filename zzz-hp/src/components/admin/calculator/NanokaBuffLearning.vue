<script setup lang="ts">
import AdminActionPrompt from './AdminActionPrompt.vue'
import AdminWorkDialog from './AdminWorkDialog.vue'
import NanokaBuffValidation from './NanokaBuffValidation.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { nanokaLearning, NanokaBuffsApiError, type NanokaBuffItem, type NanokaBuffKind,
  type NanokaEvidence, type NanokaReviewBatch, type NanokaSuggestions } from '@/api/nanokaBuffs'
import type { BuffEffect } from '@/types/calculator'
import type { NanokaDraftSlots } from '@/utils/nanokaBuffDraft'
import { sentenceRanges, type LinkedKeyword } from '@/utils/nanokaBuffSource'

const props = defineProps<{
  kind: NanokaBuffKind; ownerId: string; name: string; items: NanokaBuffItem[]
  rows: LinkedKeyword[]; draft: NanokaDraftSlots; busy: boolean
}>()
const emit = defineEmits<{ reject: [key: string] }>()
const open = ref(false)
const panel = ref<'suggest' | 'batch'>('suggest')
const reading = ref(false)
const saving = ref(false)
const message = ref('')
const warning = ref('')
const suggestions = ref<NanokaSuggestions | null>(null)
const batch = ref<NanokaReviewBatch | null>(null)
const entryKey = ref('')
const blind = ref(false)
const entry = computed(() => batch.value?.entries.find((e) => e.key === entryKey.value))
const verdict = ref('暂缓')
const action = ref<'correct' | 'miss' | 'false' | 'special'>('correct')
const actionLabels: Record<string, string> = { correct: '确认纠正', miss: '补录漏提', false: '标记误提',
  special: '特殊处理', revoke: '撤销', review: '复核', validate: '独立验收', release: '规则版本',
  enable: '启用', disable: '停用', rollback: '回退', close: '全部关闭' }
const numberLabels: Record<string, string> = {
  amount: '数值', duration: '持续或间隔', name: '名称', count: '次数', layer: '层数', maxStacks: '层数上限',
  multiplier: '倍率', threshold: '门槛', step: '步长', cap: '上限', resource: '资源',
}
const slot = ref('')
const start = ref(-1)
const item = computed(() => props.items.find((i) => i.slot === slot.value) ?? props.items[0])
const ranges = computed(() => item.value ? sentenceRanges(item.value).filter((r) => r != null) : [])
const range = computed(() => ranges.value.find((s) => s.start === start.value) ?? ranges.value[0])
const sourceRows = computed(() => props.rows.filter((row) => row.itemSlot === item.value?.slot &&
  row.sentenceIndex === range.value?.index && !row.needsReview && row.prediction))
const duplicate = computed(() => new Set(sourceRows.value.map((r) => r.identity)).size !== sourceRows.value.length)
const original = ref('')
const focus = ref('')
const reason = ref('')
const fields = ref<string[]>([])
const activation = ref('')
const chosen = computed(() => sourceRows.value.find((r) => r.key === original.value))
const available = computed(() => {
  const target = item.value
  if (!target) return []
  const key = target.source === 'fixed' ? 'fixed' : String(target.containerIndex ?? 0)
  return (props.draft[key] ?? []).flatMap((block) => block.effects).filter((effect) => {
    if (props.rows.some((r) => r.learning && r.key === effect.origin)) return false
    if (action.value === 'special') return true
    if (action.value === 'miss') {
      const linked = props.rows.find((r) => r.key === effect.origin)
      return !linked || (!linked.prediction && !linked.needsReview && linked.itemSlot === target.slot &&
        linked.sentenceIndex === range.value?.index)
    }
    return action.value === 'correct' && chosen.value && effect.origin === chosen.value.key
  })
})
const corrected = computed(() => available.value.find((e) => e.id === focus.value))
const related = ref<string[]>([])
const meta = computed(() => panel.value === 'suggest' ? suggestions.value : batch.value)
const stamp = computed(() => JSON.stringify([props.kind, props.ownerId, item.value?.slot, item.value?.rawText, range.value?.start,
  sourceRows.value.map((r) => [r.key, r.keywordRevision, r.prediction])]))
let sequence = 0
let disposed = false
onBeforeUnmount(() => { disposed = true; sequence++ })

function title(effect?: BuffEffect | null) {
  if (!effect) return '无预测'
  const value = effect.kind === 'convert' ? '转模' : effect.kind === 'stacked'
    ? effect.valuePerStack + ' × ' + effect.maxStacks : String(effect.value)
  return [effect.stat, value, effect.applyTarget].join(' · ')
}
function read(effect: BuffEffect | null | undefined, field: string): unknown {
  if (!effect) return undefined
  return field.split('.').reduce<unknown>((o, k) => o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined, effect)
}
const display = (v: unknown) => v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v)
function evidenceText(ex: NanokaEvidence) {
  const old = ex.previous ?? ex.historical
  const selected = Object.keys(ex.selected).length ? display(ex.selected) : ''
  const related = ex.related?.length ? display(ex.related) : ''
  return [old ? display(old) : '', related, selected].filter(Boolean).join(' → ')
}
const relevantFields = computed(() => Object.entries(meta.value?.fields ?? {}).filter(([key]) => {
  if (key === 'activation') return true
  const source = action.value === 'false' ? chosen.value?.prediction : corrected.value
  if (key === 'value' && source?.kind !== 'fixed') return false
  if (['maxStacks', 'valuePerStack'].includes(key) && source?.kind !== 'stacked') return false
  return read(source, key) != null
}))

// 不发送用户备注、开关和其他正式存档字段。原预测用稳定的片段身份，草稿的拆分项各留自己的编号。
function project(e: BuffEffect, id: string) {
  const { stat, kind, value, applyTarget, maxStacks, valuePerStack, convert, elementFilter, scope,
    applyProfession, applySituation, skillTargets, teammateProfessions, conditions, teamProfession, teamProfessionValues,
    skillTargetsPendingReview } = e
  return { id, stat, kind, value, applyTarget, maxStacks, valuePerStack, convert, elementFilter, scope,
    applyProfession, applySituation, skillTargets, teammateProfessions, conditions, teamProfession, teamProfessionValues,
    skillTargetsPendingReview }
}
function sourcePayload() {
  if (!item.value || !range.value) return
  const { start, end, fragment } = range.value
  return { doc: { kind: props.kind, objectId: props.ownerId, name: props.name,
    slot: item.value.slot, raw: item.value.rawText }, start, end, fragment,
    before: sourceRows.value.map((r) => project(r.prediction!, duplicate.value ? r.key : r.identity)) }
}

type Operation = 'feedback' | 'review' | 'revoke' | 'recover' | 'validate' | 'release'
interface Attempt { op: Operation; data: Record<string, unknown>; stamp: string; rejectKey?: string }
const retry = ref<Attempt | null>(null)

function resetSelection() {
  fields.value = []
  focus.value = ''
  original.value = ''
  related.value = []
  activation.value = ''
  reason.value = ''
}
async function load() {
  const id = ++sequence
  warning.value = ''
  suggestions.value = null
  batch.value = null
  reading.value = true
  try {
    if (panel.value === 'batch') {
      const result = await nanokaLearning<NanokaReviewBatch>('batch')
      if (id !== sequence) return
      batch.value = result
      if (!entry.value) entryKey.value = result.entries[0]?.key ?? ''
    } else {
      const input = sourcePayload()
      if (!input) return
      if (sourceRows.value.some((r) => r.rawText !== item.value?.rawText)) {
        warning.value = '原文已经修改，请先重新化简。'
        return
      }
      const result = await nanokaLearning<NanokaSuggestions>('suggest', input)
      if (id === sequence) suggestions.value = result
    }
  } catch (err) {
    if (id === sequence) warning.value = err instanceof Error ? err.message : '查询失败，仍可继续基础解析'
  } finally {
    if (id === sequence) reading.value = false
  }
}
watch([open, panel, stamp], () => {
  resetSelection()
  retry.value = null
  message.value = ''
  if (open.value) void load()
  else sequence++
})
watch(action, () => resetSelection())
watch(original, () => { focus.value = '' })
watch([original, focus, entryKey], () => {
  fields.value = []
  activation.value = ''
  reason.value = ''
  related.value = []
  verdict.value = '暂缓'
})

async function send(attempt: Attempt) {
  if (saving.value || attempt.stamp !== stamp.value) return
  saving.value = true
  message.value = ''
  warning.value = ''
  retry.value = null
  try {
    await nanokaLearning(attempt.op, attempt.data)
    if (disposed || attempt.stamp !== stamp.value) return
    if (attempt.rejectKey) emit('reject', attempt.rejectKey)
    resetSelection()
    message.value = '学习资料已更新，未写入正式增益。'
    await load()
  } catch (err) {
    if (disposed || attempt.stamp !== stamp.value) return
    warning.value = err instanceof Error ? err.message : '学习操作失败'
    if (!(err instanceof NanokaBuffsApiError) || err.status >= 500 || err.status === 200) retry.value = attempt
  } finally { saving.value = false }
}
function submit(op: Operation, extra: Record<string, unknown>, rejectKey?: string) {
  if (!meta.value || saving.value || props.busy || retry.value) return
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')
  // 固定请求内容，重试期间编辑草稿也不能让同一编号对应两份数据。
  const data = JSON.parse(JSON.stringify({ ...extra, id, revision: meta.value.revision, version: meta.value.version }))
  void send({ op, rejectKey, stamp: stamp.value, data })
}
async function confirmFeedback() {
  const data = sourcePayload()
  if (!data || duplicate.value || !suggestions.value?.writable) return
  const reject = action.value === 'false'
  const child = action.value === 'miss' ? 'manual-' + focus.value : chosen.value?.identity
  const source = suggestions.value
  if (reject && !await actionPrompt.value?.ask('记录误提', '确认记录误提，并移除本次草稿中这条预测及其拆分项？', '记录并移除')) return
  if (source !== suggestions.value || !ready.value) return
  submit('feedback', { ...data, sourceVersion: suggestions.value.sourceVersion, action: action.value,
    child: child || 'group-' + focus.value, focus: focus.value,
    fields: fields.value, reason: reason.value.trim(), activation: activation.value,
    after: available.value.filter((e) => e.id === focus.value || related.value.includes(e.id) ||
      e.origin === chosen.value?.key && Boolean(chosen.value)).map((e) => project(e, e.id)),
  }, reject ? chosen.value?.key : undefined)
}
const ready = computed(() => !props.busy && !saving.value && !retry.value && reason.value.trim() &&
  (action.value !== 'correct' && action.value !== 'false' || chosen.value) &&
  (action.value === 'false' || corrected.value) && (action.value === 'special' || fields.value.length) &&
  (!fields.value.includes('activation') || activation.value))
async function recover() {
  if (await actionPrompt.value?.ask('恢复上版学习资料', '将保留损坏的原件并恢复上一版历史。最近一次修改可能丢失，旧证据须重新核实才会计票。继续恢复？', '恢复')) {
    submit('recover', { recovery: meta.value?.recovery })
  }
}

const actionPrompt = ref<InstanceType<typeof AdminActionPrompt>>()
</script>
<template>
  <section class="learning">
    <button type="button" class="secondary-btn" :aria-expanded="open" @click="open = !open">
      {{ open ? '收起学习复核' : '学习建议与复核' }}
    </button>
    <div v-if="open" class="editor-panel learning-host">
      <AdminWorkDialog title="学习建议与复核" class="learning-dialog" :busy="saving" @close="open = false">
        <div class="actions learning-nav">
          <button type="button" :aria-pressed="panel === 'suggest'" :disabled="saving || panel === 'suggest'" @click="panel = 'suggest'">原文与纠正</button>
          <button type="button" :aria-pressed="panel === 'batch'" :disabled="saving || panel === 'batch'" @click="panel = 'batch'">批次复核与撤销</button>
          <button type="button" :disabled="reading || saving" @click="retry = null; resetSelection(); load()">重新查询</button>
          <span v-if="reading">查询中…</span>
          <span v-else-if="meta">版本 {{ meta.version.slice(0, 10) }} · 仅作建议，不自动录入</span>
        </div>
        <p v-if="warning" class="form-error">{{ warning }}</p>
        <p v-if="message" class="form-success">{{ message }}</p>
        <p v-if="meta?.message">{{ meta.message }}</p>
        <button v-if="meta?.recovery" type="button" :disabled="saving" @click="recover">恢复上版学习资料</button>
        <button v-if="retry" type="button" :disabled="saving" @click="send(retry)">重试上一次学习操作</button>

        <template v-if="panel === 'suggest'">
          <p v-if="!item">抓取后可查看原文建议，历史清单可直接在批次复核中查看。</p>
          <div v-else class="actions">
            <select :value="item.slot" aria-label="学习来源" :disabled="saving"
              @change="slot = ($event.target as HTMLSelectElement).value; start = -1">
              <option v-for="i in items" :key="i.slot" :value="i.slot">{{ i.slotLabel }} · {{ i.title }}</option>
            </select>
            <select v-if="range" :value="range.start" aria-label="原文片段" :disabled="saving"
              @change="start = Number(($event.target as HTMLSelectElement).value)">
              <option v-for="r in ranges" :key="r.start" :value="r.start">{{ r.fragment }}</option>
            </select>
            <span v-else>没有可定位的原句，请先化简。</span>
          </div>
          <template v-if="suggestions">
            <p>{{ range?.fragment }}</p>
            <details v-if="suggestions.numbers.length">
              <summary>核对数字出处（{{ suggestions.numbers.length }}）</summary>
              <span v-for="n in suggestions.numbers" :key="n.start">
                {{ item?.rawText.slice(n.start, n.end) }} · {{ numberLabels[n.role] ?? n.role }}（位置 {{ n.start }}–{{ n.end }}）
              </span>
            </details>
            <p v-for="issue in suggestions.warnings" :key="issue" class="form-error">{{ issue }}，需要单独核对。</p>
            <p v-if="!suggestions.differences.length">尚无符合条件的字段建议。需至少两个独立来源支持同一关系。</p>
            <p v-else>建议只适用于列出的字段。请对照原文核实受益范围、持续时间及限制。</p>
            <details v-for="(d, i) in suggestions.differences" :key="i">
              <summary>{{ suggestions.fields[d.field!] }} · {{ display(d.old) }} → {{ display(d.proposed) }}
                · {{ d.state }} · {{ d.sources }} 个来源（已核实 {{ d.verified }}）</summary>
              <p>{{ d.text }}（位置 {{ d.start }}–{{ d.end }}） · {{ d.reason }} · {{ d.version.slice(0, 10) }}</p>
              <p v-for="(ex, n) in [...d.examples, ...d.counterexamples]" :key="n">
                {{ ex.status }} · {{ ex.name }} · {{ ex.context }} · {{ evidenceText(ex) }}
              </p>
            </details>
            <details v-if="suggestions.examples.length">
              <summary>相似原文（{{ suggestions.examples.length }}）</summary>
              <p v-for="(ex, i) in suggestions.examples" :key="i">
                {{ ex.name }} · {{ ex.slot }} · {{ ex.status }} · {{ ex.context }} · {{ evidenceText(ex) }} · {{ ex.reason }}
              </p>
            </details>
            <p v-if="duplicate" class="form-error">当前片段有无法区分的重复项，仅可查看。请先核对原文和子项。</p>
            <fieldset v-if="suggestions.writable && !duplicate" :disabled="saving || busy || !!retry">
              <legend>只确认本次核实的字段，普通保存不会学习</legend>
              <div class="actions">
                <select v-model="action" aria-label="反馈类型">
                  <option v-for="key in ['correct', 'miss', 'false', 'special']" :key="key" :value="key">{{ actionLabels[key] }}</option>
                </select>
                <select v-if="action !== 'miss'" v-model="original" aria-label="原预测">
                  <option value="">选择原预测</option>
                  <option v-for="row in sourceRows" :key="row.key" :value="row.key">{{ title(row.prediction) }}</option>
                </select>
                <select v-if="action !== 'false'" v-model="focus" aria-label="草稿效果">
                  <option value="">选择关联的草稿效果</option>
                  <option v-for="effect in available" :key="effect.id" :value="effect.id">{{ title(effect) }}</option>
                </select>
              </div>
              <p v-if="action === 'miss' && !available.length">可先到阶段二手工补录，再返回此处关联原句。</p>
              <div v-if="action !== 'special'" class="actions">
                <label v-for="[key, label] in relevantFields" :key="key">
                  <input v-model="fields" type="checkbox" :value="key" />{{ label }}
                  <template v-if="key !== 'activation'">{{ display(read(chosen?.prediction, key)) }} → {{ display(read(corrected, key)) }}</template>
                </label>
                <select v-if="fields.includes('activation')" v-model="activation" aria-label="触发条件">
                  <option value="">选择触发条件</option><option value="full">满层</option>
                  <option value="perStack">每层</option><option value="trigger">招式触发</option>
                </select>
              </div>
              <div v-if="action !== 'false' && available.length > 1" class="actions">关联其他子项
                <label v-for="e in available.filter((v) => v.id !== focus)" :key="e.id">
                  <input v-model="related" type="checkbox" :value="e.id" />{{ title(e) }}
                </label>
              </div>
              <textarea v-model="reason" rows="2" maxlength="500" placeholder="核实依据、错误原因或特殊处理的整体结算方式" />
              <button type="button" class="secondary-btn" :disabled="!ready" @click="confirmFeedback">{{ actionLabels[action] }}</button>
            </fieldset>
          </template>
        </template>

        <template v-if="panel === 'batch' && batch">
          <div class="actions">
            <select v-model="entryKey" aria-label="复核项目">
              <option v-for="e in batch.entries" :key="e.key" :value="e.key">
                {{ blind ? '待盲评' : e.review?.verdict || '待核' }} · {{ blind ? '' : e.reason }} · {{ batch.fields[e.field ?? ''] }} {{ e.scope?.[1] }} · {{ e.affected }} 个对象
              </option>
            </select>
            <label><input v-model="blind" type="checkbox" />先隐藏预测</label>
          </div>
          <NanokaBuffValidation v-if="batch.cards" :batch="batch" :entry-key="entryKey" :blind="blind"
            :busy="saving || busy || !!retry" @send="(op, input) => submit(op, input)" />
          <div v-if="entry">
            <p>{{ entry.reason }} · {{ entry.sources }} 个来源 · {{ entry.version.slice(0, 10) }}</p>
            <p v-if="!blind && entry.field">{{ batch.fields[entry.field] }} · {{ entry.alternatives?.join(' / ') }}
              · 适用范围 {{ entry.scope?.filter(Boolean).join(' · ') }}</p>
            <p v-for="(ex, i) in entry.examples" :key="i">{{ ex.name }} · {{ ex.slot }} · {{ ex.context }}
              <span v-if="!blind">{{ evidenceText(ex) }} · {{ ex.reason }}</span>
            </p>
            <p v-for="(ex, i) in entry.counterexamples" :key="'c' + i" class="form-error">
              反例 · {{ ex.name }} · {{ ex.context }} <span v-if="!blind">{{ evidenceText(ex) }} · {{ ex.reason }}</span>
            </p>
            <p v-if="entry.review">{{ entry.review.verdict }} · {{ entry.review.reason }}</p>
            <div v-if="batch.writable && !blind" class="actions">
              <select v-model="verdict" aria-label="复核结论">
                <option v-for="v in ['暂缓', '通过', '缩小范围', '旧标签疑点', '特殊处理']" :key="v">{{ v }}</option>
              </select>
              <input v-model="reason" maxlength="500" placeholder="复核依据" />
              <button type="button" :disabled="saving || !!retry || !reason.trim()"
                @click="submit('review', { target: entry.key, ruleVersion: entry.version, verdict, reason })">记录结论</button>
            </div>
          </div>
          <details>
            <summary>反馈与复核记录（{{ batch.history.length }}）</summary>
            <p v-for="e in batch.history" :key="e.id">
              {{ e.archived ? '仅存档 · ' : '' }}{{ actionLabels[e.action] }} {{ actionLabels[e.mode ?? ''] }} {{ e.name }} · {{ e.slot }} {{ e.fragment }}
              {{ e.fields?.map((f) => batch?.fields[f] ?? f).join('、') }} {{ e.verdict }} {{ e.reason }} · {{ e.time }}
              <button v-if="e.active && batch.writable" type="button" :disabled="saving || !!retry"
                @click="submit('revoke', { target: e.id })">撤销证据</button>
            </p>
          </details>
        </template>
      </AdminWorkDialog>
    </div>
    <AdminActionPrompt ref="actionPrompt" />
  </section>
</template>

<style scoped>
.learning { margin-block: 0.75rem; overflow-wrap: anywhere; }
.learning > div { margin-top: 0.75rem; padding: 0.75rem; border: 1px solid var(--border-color, #8885); border-radius: 8px; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; margin-block: 0.5rem; }
select, textarea, input, button { color: inherit; background: inherit; border: 1px solid #8887; border-radius: 6px; padding: 0.4rem; }
select { max-width: 100%; }
button, summary { cursor: pointer; }
button:disabled { opacity: 0.55; cursor: default; }
textarea { display: block; width: 100%; box-sizing: border-box; margin-bottom: 0.5rem; }
details, fieldset { min-width: 0; margin-block: 0.6rem; }
</style>
