import { computed, onBeforeUnmount, shallowRef } from 'vue'

/** 未填完的列表随弹窗关闭而丢弃。完整的修改仍按原有约定即时共享。 */
export function useLimitDraft<T>(
  current: () => readonly T[],
  missing: (rule: T) => boolean,
  save: (rules: T[]) => void,
  setIncomplete: (value: boolean) => void,
) {
  const draft = shallowRef<T[]>()
  const rules = computed(() => draft.value ?? current())
  function change(next: T[]) {
    const incomplete = next.some(missing)
    draft.value = incomplete ? next : undefined
    setIncomplete(incomplete)
    if (incomplete) return
    // 添加空行后直接移除，不应让上一次求解结果过期。
    const saved = current()
    if (next.length !== saved.length || next.some((rule, i) => rule !== saved[i])) save(next)
  }
  onBeforeUnmount(() => {
    if (draft.value) setIncomplete(false)
  })
  return { rules, change, draft }
}
