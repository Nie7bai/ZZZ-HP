<script setup lang="ts">
import type { Directive } from 'vue'
import { useMaskClose } from '@/composables/useMaskClose'

const props = withDefaults(
  defineProps<{
    visible: boolean
    title: string
    message: string
    confirmText?: string
    cancelText?: string
    danger?: boolean
    loading?: boolean
  }>(),
  {
    confirmText: '确定',
    cancelText: '取消',
    danger: false,
    loading: false,
  },
)

const emit = defineEmits<{
  confirm: []
  cancel: []
}>()

// 遮罩点击关闭：只有「按下 + 松开都在遮罩上」才关，拖选文字出界松手不误关。
// `!loading` 的判断原样保留（处理中不允许点遮罩取消）。
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => {
  if (!props.loading) emit('cancel')
})

// 原生模态层使背景 inert，并在关闭时把焦点交还给调用按钮。
const vModal: Directive<HTMLDialogElement> = {
  mounted(panel) {
    if (typeof panel.showModal === 'function') panel.showModal()
    else {
      panel.open = true
      panel.querySelector<HTMLButtonElement>('[autofocus]')?.focus()
    }
  },
  beforeUnmount(panel) { panel.close?.() },
}

function cycleActions(event: KeyboardEvent) {
  const actions = (event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button:enabled')
  if (actions.length) (document.activeElement === actions[0] ? actions[1] : actions[0])?.focus()
}
</script>

<template>
  <Teleport to="body">
    <dialog
      v-if="visible"
      v-modal
      :aria-label="title"
      @cancel.prevent="!loading && emit('cancel')"
      @keydown.tab.prevent="cycleActions"
      @keydown.esc.stop
      class="confirm-overlay"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
    >
      <div class="confirm-dialog">
        <h3 class="confirm-title">{{ title }}</h3>
        <p class="confirm-message">{{ message }}</p>
        <div class="confirm-actions">
          <button
            type="button"
            class="confirm-btn cancel-btn" autofocus
            :disabled="loading"
            @click="emit('cancel')"
          >
            {{ cancelText }}
          </button>
          <button
            type="button"
            class="confirm-btn confirm-btn-primary"
            :class="{ danger }"
            :disabled="loading"
            @click="emit('confirm')"
          >
            {{ loading ? '处理中...' : confirmText }}
          </button>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.confirm-overlay::backdrop { background: transparent }
:global(body:has(.confirm-overlay[open])) { overflow: hidden }
.confirm-overlay[open] {
  box-sizing: border-box;
  margin: 0;
  border: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  color: inherit;
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.25rem;
  background: rgba(0, 0, 0, 0.62);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}

.confirm-dialog {
  max-height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  width: min(420px, 100%);
  padding: 1.35rem 1.25rem 1.1rem;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-background);
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.35);
}

.confirm-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 700;
  color: var(--color-heading);
  text-align: center;
}

.confirm-message {
  margin: 0.85rem 0 1.15rem;
  font-size: 0.86rem;
  line-height: 1.65;
  color: var(--color-text);
  opacity: 0.88;
  text-align: center;
  white-space: pre-line;
}

.confirm-actions {
  display: flex;
  justify-content: center;
  gap: 0.65rem;
}

.confirm-btn {
  min-width: 5.5rem;
  padding: 0.5rem 1rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-background-soft);
  color: var(--color-heading);
  font-size: 0.86rem;
  font-weight: 600;
  cursor: pointer;
  transition:
    border-color 0.2s,
    background-color 0.2s,
    color 0.2s;
}

.cancel-btn:hover:not(:disabled) {
  border-color: var(--color-border-hover);
  background: var(--color-background-mute);
}

.confirm-btn-primary:hover:not(:disabled) {
  border-color: #e8a838;
  background: var(--color-background-mute);
}

.confirm-btn-primary.danger {
  border-color: rgba(232, 93, 76, 0.55);
  color: #e85d4c;
}

.confirm-btn-primary.danger:hover:not(:disabled) {
  border-color: #e85d4c;
  background: rgba(232, 93, 76, 0.1);
}

.confirm-btn:disabled {
  opacity: 0.65;
  cursor: default;
}
</style>
