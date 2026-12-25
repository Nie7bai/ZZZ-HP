<script setup lang="ts">
import { onBeforeUnmount, onDeactivated, provide, ref, watch } from 'vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import { useMaskClose } from '@/composables/useMaskClose'

const props = defineProps<{
  title: string
  icon: 'enemy' | 'flow' | 'history' | 'pulse' | 'grid' | 'stat' | 'list' | 'gear' | 'buff' | 'swap' | 'team'
  open: boolean
  inline?: boolean
  kind?: 'drawer' | 'wide' | 'sheet' | 'confirm'
}>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const scroll = ref<HTMLElement | null>(null)
// 原生模态框在浏览器顶层，乘区来源和帮助提示也要渲染在这一层内。
provide('arcadeTipHost', dialog)

function closeDialog() {
  if (dialog.value?.open) dialog.value.close()
}

watch([dialog, () => props.open], ([el, open]) => {
  if (!el || !el.isConnected) return
  if (!open) return closeDialog()
  if (!el.open) {
    el.showModal?.()
    if (scroll.value) scroll.value.scrollTop = 0
  }
}, { flush: 'post' })

onBeforeUnmount(closeDialog)
onDeactivated(() => {
  if (dialog.value?.open) {
    closeDialog()
    emit('close')
  }
})

const { onMaskPointerDown, onMaskClick } = useMaskClose(() => emit('close'), outside)
function outside(event: MouseEvent) {
  const rect = dialog.value?.getBoundingClientRect()
  return !!rect && (event.clientX < rect.left || event.clientX > rect.right ||
    event.clientY < rect.top || event.clientY > rect.bottom)
}
</script>

<template>
  <slot v-if="inline" />
  <dialog v-else ref="dialog" class="arc-layer" :data-kind="kind || 'drawer'" :aria-label="title"
    @cancel.prevent="emit('close')"
    @pointerdown="onMaskPointerDown"
    @click="onMaskClick">
    <header class="arc-layer-head">
      <h3><span><ArcadeIcon :name="icon" :size="22" /></span><strong class="arc-layer-title" :title="title">{{ title }}</strong></h3>
      <slot name="actions" />
      <button type="button" class="arc-dismiss" :aria-label="'关闭' + title" @click="emit('close')">
        <ArcadeIcon name="x" :size="20" />
      </button>
    </header>
    <div ref="scroll" class="arc-layer-content"><slot /></div>
    <footer v-if="$slots.footer" class="arc-layer-foot"><slot name="footer" /></footer>
  </dialog>
</template>
