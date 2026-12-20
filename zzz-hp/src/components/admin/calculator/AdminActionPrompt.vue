<script setup lang="ts">
import { onBeforeUnmount, shallowRef } from 'vue'
import AdminWorkDialog from './AdminWorkDialog.vue'

// 跟随原生 dialog 的层叠顺序。即使从编辑弹窗内确认，背景也不能被操作。
const pending = shallowRef<{
  title: string
  message: string
  confirm: string
  danger: boolean
  resolve: (accepted: boolean) => void
}>()

function answer(accepted: boolean) {
  const task = pending.value
  pending.value = undefined
  task?.resolve(accepted)
}

function ask(title: string, message: string, confirm = '确认', danger = true) {
  if (pending.value) return Promise.resolve(false)
  return new Promise<boolean>(resolve => {
    pending.value = { title, message, confirm, danger, resolve }
  })
}

onBeforeUnmount(() => answer(false))
defineExpose({ ask })
</script>

<template>
  <div v-if="pending" class="editor-panel prompt-host">
    <AdminWorkDialog :title="pending.title" class="buff-confirm admin-prompt" @close="answer(false)">
      <p>{{ pending.message }}</p>
      <footer>
        <button type="button" class="secondary-btn" @click="answer(false)">取消</button>
        <button type="button" :class="pending.danger ? 'danger-btn' : 'primary-btn'" @click="answer(true)">{{ pending.confirm }}</button>
      </footer>
    </AdminWorkDialog>
  </div>
</template>

<style scoped>
.prompt-host { display: contents }
p { margin: 0; white-space: pre-line; overflow-wrap: anywhere; max-height: 48dvh; overflow-y: auto }
</style>
