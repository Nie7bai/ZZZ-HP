<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'

defineOptions({ inheritAttrs: false })
defineProps<{ label: string }>()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const open = ref(false)
const position = ref({ left: '0px', top: '0px' })

function close() {
  open.value = false
  trigger.value?.focus({ preventScroll: true })
}
function onTriggerEscape(event: KeyboardEvent) {
  // 关闭后焦点回到触发器，下一次 Esc 留给专注编排。
  if (!open.value) return
  event.preventDefault()
  event.stopPropagation()
  close()
}
function outside(event: Event) {
  if (event.target instanceof Node && !trigger.value?.contains(event.target) && !panel.value?.contains(event.target)) {
    open.value = false
  }
}
function dismiss() { open.value = false }
function place() {
  if (!trigger.value || !panel.value) return
  const rect = trigger.value.getBoundingClientRect()
  const { offsetWidth, offsetHeight } = panel.value
  const left = Math.max(8, Math.min(rect.right - offsetWidth, window.innerWidth - offsetWidth - 8))
  const top = rect.bottom + 6 + offsetHeight <= window.innerHeight - 6
    ? rect.bottom + 6 : Math.max(8, rect.top - offsetHeight - 6)
  position.value = { left: left + 'px', top: top + 'px' }
}
watch(open, async (show, _, cleanup) => {
  if (!show) return
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('focusin', outside, true)
  window.addEventListener('resize', dismiss)
  cleanup(() => {
    document.removeEventListener('pointerdown', outside, true)
    document.removeEventListener('focusin', outside, true)
    window.removeEventListener('resize', dismiss)
  })
  await nextTick()
  place()
  panel.value?.querySelector<HTMLElement>('button:enabled, input:enabled')?.focus({ preventScroll: true })
})
</script>

<template>
  <button ref="trigger" type="button" v-bind="$attrs" :aria-label="label" :aria-expanded="open"
    @click="open = !open" @keydown.esc="onTriggerEscape">
    <slot name="trigger" />
  </button>
  <section v-if="open" ref="panel" class="af-popup" :style="position" :aria-label="label"
    @keydown.esc.prevent.stop="close">
    <slot :close="close" />
  </section>
</template>
