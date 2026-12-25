<script setup lang="ts">
import { onBeforeUnmount, onDeactivated, onMounted, provide, ref } from 'vue'
import { useMaskClose } from '@/composables/useMaskClose'

defineProps<{ arcade: boolean; label: string; confirm?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const host = ref<HTMLDialogElement | null>(null)
provide('arcadeTipHost', host)
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => emit('close'))
onMounted(() => host.value?.showModal?.())
onBeforeUnmount(() => host.value?.close?.())
onDeactivated(() => {
  if (host.value?.open) {
    host.value.close()
    emit('close')
  }
})
</script>

<template>
  <dialog v-if="arcade" ref="host" class="af-mask" :aria-label="label"
    @cancel.prevent="emit('close')" @pointerdown="onMaskPointerDown" @click="onMaskClick">
    <slot />
  </dialog>
  <Teleport v-else to="body">
    <div :class="confirm ? 'scheme-confirm-overlay' : 'skill-detail-overlay'"
      @pointerdown="onMaskPointerDown" @click="onMaskClick">
      <slot />
    </div>
  </Teleport>
</template>

<style scoped>
.skill-detail-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.5rem;
  background: rgba(7, 10, 16, 0.55);
}
:global([data-theme='light'] .skill-detail-overlay) { background: rgba(40, 48, 60, 0.35) }
</style>
