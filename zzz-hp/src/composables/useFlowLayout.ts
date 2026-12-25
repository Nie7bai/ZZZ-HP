import { computed, nextTick, onDeactivated, ref, watch, type Ref } from 'vue'

export const flowRowOptions = [12, 16, 20] as const
type RowCount = typeof flowRowOptions[number]
const damageModes = ['hidden', 'single', 'total'] as const
export const flowDamageLabels = { hidden: '不显示', single: '单次伤害', total: '按次数' }

function preference<T extends string | number>(key: string, options: readonly T[], fallback: T) {
  const value = ref(fallback) as Ref<T>
  try {
    const saved = localStorage.getItem(key)
    value.value = options.find(n => String(n) === saved) ?? fallback
  } catch { /* 禁用本地存储时使用默认值。 */ }
  watch(value, n => {
    try {
      localStorage.setItem(key, String(n))
    } catch { /* 仍保留本次页面内的选择。 */ }
  })
  return value
}

// 编排列按行记位置，切换密度或专注状态后仍从同一招式读起。招式库行高不固定，沿用像素。
function rowHeight(list: HTMLUListElement) {
  return list.querySelector<HTMLElement>('[data-row="flow"],[data-row="blank"]')?.getBoundingClientRect().height || 1
}

export function useFlowLayout(
  visible: () => boolean,
  scrollKey: () => string,
  scheme: () => string | undefined,
  sequence: Ref<HTMLUListElement | null>,
  library: Ref<HTMLUListElement | undefined>,
) {
  const focused = ref(false)
  const compactRows = preference('zzz-hp-1e-flow-rows-compact', flowRowOptions, 16)
  const focusRows = preference('zzz-hp-1e-flow-rows-focus', flowRowOptions, 20)
  const damageMode = preference('zzz-hp-1e-flow-row-damage', damageModes, 'total')
  function cycleDamageMode() {
    damageMode.value = damageModes[(damageModes.indexOf(damageMode.value) + 1) % damageModes.length]!
  }
  const rows = computed({
    get: () => focused.value ? focusRows.value : compactRows.value,
    set: (count: RowCount) => { (focused.value ? focusRows : compactRows).value = count },
  })

  // 离开流程即恢复全局操作，不改变用户原来折叠顶栏的偏好。
  watch(visible, open => { if (!open) focused.value = false })
  onDeactivated(() => { focused.value = false })

  const positions = new Map<string, number>()
  watch([scrollKey, visible, focused, rows], ([key, open], [previous, wasOpen]) => {
    const list = sequence.value ?? library.value
    if (wasOpen && list) positions.set(previous, list.scrollTop / rowHeight(list))
    if (!open) return
    void nextTick(() => {
      const current = sequence.value ?? library.value
      if (current) current.scrollTop = (positions.get(key) ?? 0) * rowHeight(current)
    })
  })
  watch(scheme, () => positions.clear())

  return { focused, rows, damageMode, cycleDamageMode }
}
