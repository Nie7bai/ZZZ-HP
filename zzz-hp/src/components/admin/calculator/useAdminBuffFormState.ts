import { computed, ref, watch, type Ref } from 'vue'

/** 整个对象一次保存，所有影画、精炼档和套装共用提示。切换档位不会重新建立基准。 */
export function useAdminBuffFormState<T extends object>(form: Ref<T>, saving: Ref<boolean>, avatar?: Ref<{ revision: number } | null>) {
  const snapshot = computed(() => JSON.stringify(form.value))
  const baseline = ref(snapshot.value)
  const original = computed<T>(() => JSON.parse(baseline.value))
  const avatarBaseline = ref(0)
  let submittedAvatar = 0
  function changed(key: keyof T, index?: number) {
    const value = (source: T) => {
      const part = source[key]
      return index !== undefined && Array.isArray(part) ? part[index] : part
    }
    return JSON.stringify(value(form.value)) !== JSON.stringify(value(original.value))
  }
  let submitted = baseline.value

  watch(form, () => { baseline.value = snapshot.value; avatarBaseline.value = avatar?.value?.revision ?? 0 }, { flush: 'sync' })
  watch(saving, busy => {
    if (busy) {
      submitted = snapshot.value
      submittedAvatar = avatar?.value?.revision ?? 0
    }
  }, { flush: 'sync' })

  const avatarChanged = computed(() => (avatar?.value?.revision ?? 0) !== avatarBaseline.value)
  const saveState = computed(() => saving.value ? 'saving' : snapshot.value === baseline.value && !avatarChanged.value ? 'clean' : 'dirty')
  function markSaved() {
    baseline.value = submitted
    avatarBaseline.value = submittedAvatar
    return snapshot.value === submitted && !avatarChanged.value
  }
  function captureDraft() {
    const values = snapshot.value
    const revision = avatar?.value?.revision
    return () => values === snapshot.value && revision === avatar?.value?.revision
  }
  return { saveState, markSaved, changed, avatarChanged, original, captureDraft }
}
