<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useMaskClose } from '@/composables/useMaskClose'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'

const props = defineProps<{ title: string; busy?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const panel = ref<HTMLDialogElement>()
function dismiss() {
  if (!props.busy) emit('close')
}
const { onMaskPointerDown, onMaskClick } = useMaskClose(dismiss)
onMounted(() => panel.value?.showModal())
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
