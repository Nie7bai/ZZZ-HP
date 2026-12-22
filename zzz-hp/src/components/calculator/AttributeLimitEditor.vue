<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useLimitDraft } from '@/components/calculator/useLimitDraft'
import InfoTip from '@/components/common/InfoTip.vue'
import type { AffixAttributeLimit } from '@/utils/affixAttributeLimits'

const props = defineProps<{
  modelValue: readonly AffixAttributeLimit[]
  agentName?: string
  limitEvents?: { id: string; label: string }[]
  limitFields: { key: string; label: string }[]
}>()
const emit = defineEmits<{
  'update:modelValue': [rules: AffixAttributeLimit[]]
  incomplete: [missing: boolean]
}>()
const list = ref<HTMLDivElement>()
// 经典版为行内编辑，保留原来的更新方式。
const needsThreshold = (rule: AffixAttributeLimit) => !props.limitEvents && rule.mode !== 'maintain'
const missingThreshold = (rule: AffixAttributeLimit) => needsThreshold(rule) && rule.threshold === ''
const { rules, change } = useLimitDraft(
  () => props.modelValue,
  rows => rows.some(missingThreshold) ? '请填写属性限值' : '',
  next => emit('update:modelValue', next),
  issue => emit('incomplete', !!issue),
)

async function add() {
  change([
    ...rules.value,
    {
      key: props.limitEvents ? 'impact' : 'atk',
      mode: 'min',
      threshold: '',
      eventId: '',
    },
  ])
  if (props.limitEvents) return
  await nextTick()
  if (list.value) list.value.scrollTop = list.value.scrollHeight
}

function update(index: number, patch: Partial<AffixAttributeLimit>) {
  change(rules.value.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)))
}

function setThreshold(index: number, input: HTMLInputElement) {
  update(index, { threshold: Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : '' })
}
</script>
<template>
  <div v-if="!limitEvents" class="ag-limit-heading">
    <strong>{{ agentName || '属性约束' }} · 局外面板</strong>
    <InfoTip
      label="属性约束说明"
      title="属性约束"
      :items="[
        '按角色的局外面板筛选配装。单槽和手动试算仍可查看未达标的结果。',
        '统计试算与配装共用该角色的约束。数值填完整后立即生效，关闭时放弃未填完的修改。',
        '约束仅在本次配置中有效，切换当前流程或载入方案后清空。',
      ]"
    />
    <button type="button" class="ag-limit-add" @click="add">＋ 添加限制</button>
  </div>
  <div ref="list" :class="{ 'ag-limit-list': !limitEvents }">
    <div v-if="!limitEvents && !rules.length" class="ag-limit-empty">当前未限制属性</div>
    <div
      v-for="(rule, index) in rules"
      :key="index"
      :class="limitEvents ? 'theory-controls' : 'ag-limit-row'"
    >
      <select
        v-if="limitEvents"
        :value="rule.eventId || ''"
        aria-label="比较范围"
        @change="update(index, { eventId: ($event.target as HTMLSelectElement).value })"
      >
        <option value="">局外面板</option>
        <option
          v-if="rule.eventId && !limitEvents.some((e) => e.id === rule.eventId)"
          :value="rule.eventId"
          disabled
        >
          事件已失效，请重选
        </option>
        <option v-for="event in limitEvents" :key="event.id" :value="event.id">
          {{ event.label }}
        </option>
      </select>
      <span v-else-if="rule.eventId" class="ag-limit-legacy">招式约束 · 可在经典版编辑</span>
      <select
        :value="rule.key"
        aria-label="属性"
        :disabled="!limitEvents && !!rule.eventId"
        @change="
          update(index, {
            key: ($event.target as HTMLSelectElement).value as AffixAttributeLimit['key'],
          })
        "
      >
        <option v-for="field in limitFields" :key="field.key" :value="field.key">
          {{ field.label }}
        </option>
      </select>
      <select
        :value="rule.mode"
        aria-label="限制方式"
        :disabled="!limitEvents && !!rule.eventId"
        @change="
          update(index, {
            mode: ($event.target as HTMLSelectElement).value as AffixAttributeLimit['mode'],
          })
        "
      >
        <option value="min">最低</option>
        <option value="max">最高</option>
        <option value="maintain">不低于原值</option>
      </select>
      <input
        v-if="!limitEvents || rule.mode !== 'maintain'"
        :value="rule.mode === 'maintain' ? '' : rule.threshold"
        :disabled="rule.mode === 'maintain' || (!limitEvents && !!rule.eventId)"
        :required="needsThreshold(rule)"
        :aria-invalid="missingThreshold(rule) || undefined"
        type="number"
        step="any"
        :placeholder="rule.mode === 'maintain' ? '原值' : '输入数值'"
        aria-label="属性限值"
        @input="setThreshold(index, $event.target as HTMLInputElement)"
      />
      <button
        type="button"
        class="ghost-btn"
        @click="change(rules.filter((_, i) => i !== index))"
      >
        移除
      </button>
    </div>
  </div>
  <button v-if="limitEvents" type="button" class="chip" @click="add">＋ 添加限制</button>
</template>
<style scoped>
.theory-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
  flex-wrap: wrap;
}
</style>
<style>
/* 数量与面板共用输入行，切换页签时保持操作列的位置。 */
.calc-arcade :is(#flow-records, #damage-panel.arc-gear) dialog.arc-layer[data-kind]
  .arc-layer-content .ag-options .ag-limit-row :is(input[type=number],select)[aria-invalid=true] {
  border-color: #b74420 !important;
  background: #fff4e7 !important;
}
.ag-limit-heading {
  display: grid;
  flex: none;
  grid-template-columns: auto auto 1fr auto;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  border-bottom: 1px solid var(--arc-rule);
  padding-bottom: 12px;
}
.ag-limit-heading strong {
  font-weight: 900;
  font-size: 15px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.ag-limit-heading .ag-limit-add {
  grid-column: 4;
  white-space: nowrap;
}
.ag-limit-empty {
  text-align: center;
  padding-block: 40px;
  color: var(--arc-secondary);
}
.ag-limit-row {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1fr) auto;
  gap: 9px;
  padding: 12px 0;
  border-bottom: 1px solid var(--arc-rule);
}
.ag-limit-row :is(input, select) {
  width: 100%;
  min-width: 0;
}
.ag-limit-legacy {
  grid-column: 1 / -1;
}
@media (max-width: 600px) {
  .ag-limit-heading {
    gap: 4px;
  }
  .ag-limit-heading strong {
    font-size: 13px;
  }
  .ag-limit-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding-block: 9px;
  }
  .ag-limit-row .ghost-btn {
    justify-self: end;
  }
}
</style>
<style scoped>
select,
input,
button {
  background: transparent;
  color: inherit;
  border: 1px solid #8887;
  border-radius: 7px;
  padding: 6px;
  max-width: 100%;
}
input {
  width: 9em;
}
button {
  cursor: pointer;
}
option {
  background: Canvas;
  color: CanvasText;
}
</style>
