<script setup lang="ts">
import { onBeforeUnmount, ref, watchEffect } from 'vue'
import { useMaskClose } from '@/composables/useMaskClose'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'

const props = withDefaults(defineProps<{ title: string; busy?: boolean; open?: boolean }>(), { open: true })
const emit = defineEmits<{ close: [] }>()
const panel = ref<HTMLDialogElement>()
function dismiss() {
  if (!props.busy) emit('close')
}
const { onMaskPointerDown, onMaskClick } = useMaskClose(dismiss)
watchEffect(() => {
  if (!panel.value) return
  if (props.open && !panel.value.open) panel.value.showModal()
  else if (!props.open && panel.value.open) panel.value.close()
}, { flush: 'post' })
onBeforeUnmount(() => panel.value?.close())
</script>

<template>
  <dialog ref="panel" class="admin-work-dialog" :aria-label="title"
    @cancel.prevent="dismiss" @pointerdown="onMaskPointerDown" @click="onMaskClick">
    <section>
      <header class="admin-card-title">
        <ArcadeIcon name="grid" />{{ title }}
        <button type="button" :disabled="busy" aria-label="关闭" @click="dismiss"><ArcadeIcon name="x" /></button>
      </header>
      <div class="admin-dialog-body"><slot /></div>
    </section>
  </dialog>
</template>
