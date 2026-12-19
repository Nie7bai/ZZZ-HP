import { computed, onDeactivated, provide, ref, watch, type Ref } from 'vue'

// 1E 复用经典版的遮罩事件。原生 dialog 负责顶层、锁定焦点和嵌套弹窗的 Esc 顺序。
export function useArcadeDialog(open: Ref<boolean>) {
  const mask = ref<HTMLDivElement | HTMLDialogElement | null>(null)
  const dialog = computed(() => mask.value && 'showModal' in mask.value ? mask.value : null)
  provide('arcadeTipHost', dialog)
  onDeactivated(() => {
    if (dialog.value) open.value = false
  })
  watch(dialog, (el, _, onCleanup) => {
    if (!el?.isConnected) return
    el.showModal()
    onCleanup(() => el.close())
  }, { flush: 'sync' })
  return mask
}
