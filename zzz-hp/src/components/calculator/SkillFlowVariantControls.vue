<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { SkillFlowVariantArchive } from '@/types/damageCalcHistory'
import { activeFlowVariant, isEditableFlow, type IsolatedSkillFlowVariant } from '@/utils/skillFlowVariants'

const props = defineProps<{ archive: SkillFlowVariantArchive; busy: boolean }>()
const emit = defineEmits<{
  select: [id: string]
  create: [copy: boolean]
  rename: [name: string]
  remove: []
  recover: [variant: IsolatedSkillFlowVariant]
}>()
const active = computed(() => activeFlowVariant(props.archive))
const editable = computed(() => props.archive.variants.filter(isEditableFlow))
const isolated = computed(() => props.archive.variants.filter(row => row.kind === 'isolated'))
const mode = ref<'rename' | 'remove' | null>(null)
const name = ref('')
const nameInput = ref<HTMLInputElement | null>(null)
const nameTaken = computed(() => props.archive.variants.some(row =>
  row.id !== props.archive.activeId && row.name === name.value.trim(),
))
watch(() => props.archive.activeId, () => { mode.value = null })

function beginRename() {
  if (!active.value) return
  name.value = active.value.name
  mode.value = 'rename'
  void nextTick(() => { nameInput.value?.focus(); nameInput.value?.select() })
}

function submitName() {
  if (!name.value.trim() || nameTaken.value || props.busy) return
  emit('rename', name.value.trim())
  mode.value = null
}
</script>

<template>
  <div class="flow-variant-controls">
    <div class="flow-variant-actions">
      <label>
        <span>当前流程</span>
        <select
          data-testid="skill-flow-variant"
          :value="archive.activeId ?? ''"
          :disabled="busy || editable.length === 0"
          @change="emit('select', ($event.target as HTMLSelectElement).value)"
        >
          <option v-if="!active" value="">没有可用流程</option>
          <option v-for="row in editable" :key="row.id" :value="row.id">{{ row.name }}</option>
        </select>
      </label>
      <button type="button" :disabled="busy" @click="emit('create', false)">新建空流程</button>
      <button type="button" :disabled="busy || !active" @click="emit('create', true)">复制当前流程</button>
      <button type="button" :disabled="busy || !active" @click="beginRename">重命名</button>
      <button type="button" :disabled="busy || editable.length <= 1" @click="mode = 'remove'">删除当前流程</button>
    </div>
    <form v-if="mode === 'rename'" class="flow-variant-actions" @submit.prevent="submitName">
      <label>流程名称 <input ref="nameInput" v-model="name" /></label>
      <button type="submit" :disabled="busy || !name.trim() || nameTaken">保存名称</button>
      <button type="button" @click="mode = null">取消</button>
      <span v-if="nameTaken" role="status">已有同名流程</span>
    </form>
    <div v-if="mode === 'remove' && active" class="flow-variant-actions" role="group" aria-label="确认删除流程">
      <span>删除「{{ active.name }}」？其他流程不会改变。</span>
      <button type="button" :disabled="busy" @click="mode = null; emit('remove')">确认删除</button>
      <button type="button" @click="mode = null">取消</button>
    </div>
    <details v-if="isolated.length" class="flow-variant-isolated">
      <summary>已隔离 {{ isolated.length }} 套损坏流程</summary>
      <ul>
        <li v-for="row in isolated" :key="row.id">
          <span>{{ row.name }}：{{ row.reason }}，无法在编辑器中安全读取。</span>
          <button type="button" @click="emit('recover', row)">导出原始数据</button>
        </li>
      </ul>
    </details>
  </div>
</template>

<style scoped>
.flow-variant-controls {
  min-width: 0;
  padding: 0.45rem 0.65rem;
  display: grid;
  gap: 0.45rem;
  font-size: 0.82rem;
}

.flow-variant-actions, .flow-variant-actions label, .flow-variant-isolated li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
}

.flow-variant-actions select {
  max-width: min(14rem, 65vw);
}

.flow-variant-actions :is(button, select, input), .flow-variant-isolated button {
  color: inherit;
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 0.2rem 0.35rem;
}

.flow-variant-actions button:disabled {
  opacity: 0.45;
}

.flow-variant-isolated summary {
  cursor: pointer;
}

.flow-variant-isolated ul {
  margin: 0.3rem 0 0;
  padding: 0;
}
</style>
