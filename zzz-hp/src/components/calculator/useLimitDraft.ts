import { computed, onBeforeUnmount, shallowRef } from 'vue'

/** 输入中或未通过校验的列表只留在当前弹窗，确认有效的修改才共享。 */
export function useLimitDraft<T>(
  current: () => readonly T[],
  validate: (rules: readonly T[]) => string,
  save: (rules: T[]) => void,
  setIssue: (message: string | undefined) => void,
) {
  const draft = shallowRef<T[]>()
  const rules = computed(() => draft.value ?? current())
  function change(next: T[], editing = false) {
    const issue = validate(next)
    draft.value = issue || editing ? next : undefined
    setIssue(draft.value ? issue : undefined)
    if (draft.value) return
    // 添加空行后直接移除，不应让上一次求解结果过期。
    const saved = current()
    if (next.length !== saved.length || next.some((rule, i) => rule !== saved[i])) save(next)
  }
  onBeforeUnmount(() => {
    if (draft.value) setIssue(undefined)
  })
  function finishInput() {
    if (draft.value) change(draft.value)
  }
  return { rules, change, finishInput }
}
