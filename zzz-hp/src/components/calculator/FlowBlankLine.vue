<script setup lang="ts">
import { nextTick, ref } from 'vue'

defineProps<{ draggable: boolean; dragging: boolean }>()
const emit = defineEmits<{ position: []; remove: [] }>()
const note = defineModel<string>({ required: true })
const editing = ref(false)
const field = ref<HTMLInputElement>()
let original = ''

async function edit() {
  if (editing.value) return
  original = note.value
  editing.value = true
  await nextTick()
  field.value?.focus({ preventScroll: true })
}
function cancel() {
  note.value = original
  editing.value = false
}
</script>

<template>
  <li class="sf-card af-blank" data-row="blank" :class="{ 'sf-card--dragging': dragging }"
    :draggable="draggable && !editing" @click="edit">
    <span class="af-index" :class="{ 'is-grip': draggable }" role="button" tabindex="0"
      aria-label="调整空白行位置" @click.stop="emit('position')" @keydown.enter.space.stop.prevent="emit('position')" />
    <input v-if="editing" ref="field" v-model="note" type="text" aria-label="空白行备注"
      placeholder="输入备注" @blur="editing = false" @keydown.esc.stop="cancel"
      @keydown.enter.stop="!$event.isComposing && field?.blur()" />
    <span v-else class="af-blank-note" role="button" tabindex="0" :title="note || '点击添加备注'"
      :aria-label="note ? '编辑备注 ' + note : '添加备注'" @keydown.enter.space.stop.prevent="edit">
      {{ note }}<span v-if="!note" class="af-blank-hint">点击添加备注</span>
    </span>
    <button type="button" class="mini-btn danger" aria-label="移除空白行" @click.stop="emit('remove')">×</button>
  </li>
</template>
