import { computed, ref, watch, type Ref } from 'vue'

/** 整个对象一次保存，所有影画、精炼档和套装共用提示。切换档位不会重新建立基准。 */
export function useAdminBuffFormState(form: Ref<object>, saving: Ref<boolean>) {
  const snapshot = computed(() => JSON.stringify(form.value))
  const baseline = ref(snapshot.value)
  let submitted = baseline.value

  watch(form, () => { baseline.value = snapshot.value }, { flush: 'sync' })
  watch(saving, busy => {
    if (busy) submitted = snapshot.value
  }, { flush: 'sync' })

  const saveState = computed(() => saving.value ? 'saving' : snapshot.value === baseline.value ? 'clean' : 'dirty')
  function markSaved() {
    baseline.value = submitted
  }
  return { saveState, markSaved }
}
