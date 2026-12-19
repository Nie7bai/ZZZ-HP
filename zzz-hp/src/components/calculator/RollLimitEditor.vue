<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useLimitDraft } from '@/components/calculator/useLimitDraft'
import InfoTip from '@/components/common/InfoTip.vue'
import { formatAffixPerRoll } from '@/utils/affixLibrary'
import { checkRollLimits, rollLimitLabels, type AffixRollLimit, type RollLimitEditorState } from '@/utils/affixRollLimits'

const props = defineProps<{ editor: RollLimitEditorState; agentName?: string }>()
const emit = defineEmits<{ update: [rules: AffixRollLimit[]]; issue: [message: string | undefined] }>()
const list = ref<HTMLDivElement>()
const check = (rows: readonly AffixRollLimit[]) => checkRollLimits(props.editor, rows)
const { rules, change, finishInput } = useLimitDraft(
  () => props.editor.rules,
  rows => check(rows).issue,
  next => emit('update', next),
  issue => emit('issue', issue),
)
const review = computed(() => check(rules.value))
const entries = computed(() => props.editor.entries.map(entry => ({
  id: entry.id, label: entry.label.replace(/%$/, '') + ' · ' + formatAffixPerRoll(entry.target, entry.perRoll),
})))
async function add() {
  const unused = entries.value.filter(e => !rules.value.some(r => r.entryId === e.id))
  const entry = unused.find(e => e.id === 'substat:critRate') ?? unused[0] ?? entries.value[0]
  if (!entry) return
  change([...rules.value, { entryId: entry.id, mode: 'fixed', count: '' }])
  await nextTick()
  if (list.value) list.value.scrollTop = list.value.scrollHeight
}
function update(index: number, patch: Partial<AffixRollLimit>, editing = false) {
  change(rules.value.map((rule, i) => i === index ? { ...rule, ...patch } : rule), editing)
}
function setCount(index: number, input: HTMLInputElement) {
  // 逐字输入 12 时，先出现的 1 不能单独写进共享约束。
  update(index, { count: Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : '' }, true)
}
</script>

<template>
  <div class="ag-limit-heading">
    <strong>{{ agentName }} · {{ editor.mode === 'append' ? '新增副词条' : '副词条总数' }}</strong>
    <InfoTip label="词条数量说明" title="按档数限制副词条" :items="[
      editor.mode === 'append' ? '仅统计本次新增的档数，保留原配装已有的词条。' : '统计分配后的副词条总档数，主属性和冲突占用不计入档数。',
      ...(editor.mode === 'rebuild' ? ['重建时会按选中的主属性从总预算扣除冲突占用，再分配副词条。'] : []),
      '固定 0 档可排除该词条。设置一个下限和一个上限可以指定范围。',
      '同一词条只预留最高的下限。「至多」可以高于当前预算，但不能超过词条自身上限。',
      '下拉列表显示每档数值。当前词条库内不同条目分别计数。',
      '与统计试算按角色共享。追加单独设置，重新分配与重建共用总数限制。切换当前流程或载入方案后清空。',
    ]" />
    <button type="button" class="ag-limit-add" :disabled="!entries.length" @click="add">＋ 添加限制</button>
  </div>
  <div ref="list" class="ag-limit-list">
    <div v-if="!rules.length" class="ag-limit-empty">
      {{ entries.length ? '当前未限制词条数量' : '请先在词条库中启用副词条' }}
    </div>
    <div v-for="(rule, index) in rules" :key="index" class="ag-limit-row ag-roll-row">
      <select aria-label="副词条" :value="rule.entryId" :aria-invalid="!entries.some(e => e.id === rule.entryId) || undefined"
        @change="update(index, { entryId: ($event.target as HTMLSelectElement).value })">
        <option v-if="!entries.some(e => e.id === rule.entryId)" :value="rule.entryId" disabled>条目不可用，请重选</option>
        <option v-for="entry in entries" :key="entry.id" :value="entry.id">{{ entry.label }}</option>
      </select>
      <select aria-label="数量限制方式" :value="rule.mode"
        @change="update(index, { mode: ($event.target as HTMLSelectElement).value as AffixRollLimit['mode'] })">
        <option v-for="(name, key) in rollLimitLabels" :key="key" :value="key">{{ name }}</option>
      </select>
      <div class="ag-roll-input">
        <input type="number" inputmode="numeric" min="0" max="60" step="1" required :aria-invalid="review.invalidRows.has(index) || undefined" placeholder="输入档数"
          aria-label="词条档数" :value="rule.count" @input="setCount(index, $event.target as HTMLInputElement)"
          @change="finishInput" @keydown.enter.prevent="finishInput" />
        <span>档</span>
      </div>
      <button type="button" class="ghost-btn" @click="change(rules.filter((_, i) => i !== index))">移除</button>
    </div>
  </div>
  <div class="ag-roll-status" role="status" :class="{ 'has-error': review.issue }">
    <span>至少占用 <b>{{ review.reserved }}</b> 档</span>
    <span>{{ editor.mode === 'append' ? '新增预算' : editor.mode === 'rebuild' ? '总预算' : '可分配预算' }} <b>{{ editor.available === '' ? '未填写' : editor.available + ' 档' }}</b></span>
  </div>
</template>

<style scoped>
.ag-roll-input { position: relative; min-width: 0 }
.ag-roll-input span {
  position: absolute; top: 50%; right: 12px; transform: translateY(-50%); pointer-events: none;
  font-size: 12px; color: var(--arc-secondary);
}
.ag-roll-status {
  display: flex; align-items: center; justify-content: space-between; gap: 6px; flex: none;
  height: 46px; margin-top: auto; padding: 5px 10px; border-radius: 12px; background: #16171a10;
  overflow: auto;
  font-size: 13px; font-weight: 750; overflow-wrap: anywhere;
}
.ag-roll-status.has-error { color: #8c3115; background: #ffe7c2 }
.ag-roll-status b { font-weight: 950 }
@media (min-width: 601px) {
  .ag-roll-row { grid-template-columns: minmax(0, 1.6fr) minmax(0, .8fr) minmax(0, 1fr) auto }
}
@media (max-width: 600px) {
  .ag-roll-row { grid-template-columns: minmax(0, 1fr) 88px }
  .ag-roll-status { font-size: 12px; padding-inline: 6px }
}
</style>
