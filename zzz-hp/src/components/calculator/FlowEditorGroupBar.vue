<script setup lang="ts">
import { computed } from 'vue'
import { AGENT_ELEMENTS } from '@/constants/agentElements'
import type { FlowEditField, FlowEditorGroup } from '@/composables/useFlowSequence'
import type { FlowEntry } from '@/types/damageCalcHistory'
import { resolveFlowStaggerPhase } from '@/utils/resolvedHit'

const props = defineProps<{
  group: FlowEditorGroup
  agents: { id: string; name: string }[]
  needsAgents: (row: FlowEntry) => boolean
  hasSelection: boolean
  collapsed: boolean
}>()
const emit = defineEmits<{
  edit: [members: FlowEntry[], field: FlowEditField, value: string]
  append: []
  toggle: []
  dissolve: []
  remove: []
  drag: [event: DragEvent]
  end: []
  position: []
}>()

type Option = { id: string; name: string }
const phases = [{ id: 'normal', name: '常态' }, { id: 'stagger', name: '失衡' }]
const elements = [{ id: '', name: '自动' }, ...AGENT_ELEMENTS.map(id => ({ id, name: id }))]
function control(members: FlowEntry[], key: FlowEditField, label: string, options: Option[]) {
  const inputs = new Set(members.map(row => key === 'staggerPhase'
    ? resolveFlowStaggerPhase(row) : row[key]?.trim() || ''))
  const value = inputs.size === 1 ? [...inputs][0] : undefined
  return { key, members, label, value, options }
}

const fields = computed(() => {
  const all = props.group.members
  const controls = [
    control(all, 'staggerPhase', '失衡', phases),
    control(all, 'elementOverride', '事件元素', elements),
  ]
  const dual = all.filter(props.needsAgents)
  if (dual.length) {
    const actors = [{ id: '', name: '所属角色' }, ...props.agents]
    controls.push(
      control(dual, 'anomalyPowerAgentId', '异常强度提供者', actors),
      control(dual, 'triggerAgentId', '触发者', actors),
    )
  }
  return controls
})
</script>

<template>
  <li class="flow-editor-group" :class="{ 'is-collapsed': collapsed }" :aria-label="'组 ' + group.number + ' 批改'">
    <button type="button" class="flow-group-grip" draggable="true"
      title="拖动整组，或点击指定位置" @click="emit('position')"
      @dragstart="emit('drag', $event)" @dragend="emit('end')">
      ⠿ 组{{ group.number }} · {{ group.members.length }} 招
    </button>
    <button type="button" class="flow-group-toggle" :aria-expanded="!collapsed"
      :title="collapsed ? '展开组内出招' : '收起组内出招'" @click="emit('toggle')">
      {{ collapsed ? '展开' : '收起' }}
    </button>
    <label v-for="field in fields" :key="field.key" :class="{ mixed: field.value === undefined }">
      {{ field.label }}
      <select :data-field="field.key" :value="field.value ?? ' '"
        @change="emit('edit', field.members, field.key, ($event.target as HTMLSelectElement).value)">
        <option v-if="field.value === undefined" disabled value=" ">{{ field.label }}不同</option>
        <option v-else-if="field.value && !field.options.some(opt => opt.id === field.value)"
          disabled :value="field.value">{{ field.value }}（不在队伍）</option>
        <option v-for="opt in field.options" :key="opt.id" :value="opt.id">{{ opt.name }}</option>
      </select>
    </label>
    <button type="button" class="flow-group-append" :disabled="!hasSelection" @click="emit('append')">加入勾选行</button>
    <button type="button" class="flow-group-dissolve" @click="emit('dissolve')">解散</button>
    <button type="button" class="flow-group-remove" @click="emit('remove')">移除整组</button>
  </li>
</template>

<style scoped>
.flow-editor-group {
  display: flex;
  flex: none;
  align-items: center;
  flex-wrap: wrap;
  gap: .35rem .55rem;
  padding: .45rem .55rem;
  background: #233642;
  color: #edf9ff;
  border-left: 4px solid #7cd8cf;
  font-size: .77rem;
  font-weight: 650;
}
.flow-editor-group label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: .25rem;
  max-width: 100%;
}
.flow-editor-group :is(select, button) {
  border-radius: .45rem;
  padding: .28rem .45rem;
  font: inherit;
  cursor: pointer;
  border: 1px solid #708996;
  background: #14232e;
  color: #fff;
  max-width: min(13em, 100%);
}
.flow-editor-group :is(button,select):hover { border-color: #7cd8cf }
.flow-editor-group .mixed select { color: #ffdd88; border-color: #e7ad44 }
.flow-editor-group .flow-group-grip {
  background: #99ece0;
  color: #0c3036;
  cursor: grab;
  font-weight: 850;
  user-select: none;
}
.flow-editor-group button:disabled { opacity: .55; cursor: default }
.flow-group-append { margin-left: auto }
.flow-group-remove { color: #ffb4a8; border-color: #8f4a43; }
</style>
