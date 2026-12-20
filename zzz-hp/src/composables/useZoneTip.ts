import { onBeforeUnmount, ref, shallowRef, watchPostEffect } from 'vue'
import type { StatSourceGroup } from '@/utils/statSourceTips'

/** 统计和流程共用乘区说明。挂载后测量，优先放在格子侧面。 */
export function useZoneTip<T extends { label: string }>(groupsFor: (row: T) => StatSourceGroup[]) {
  const zoneTip = shallowRef<{ label: string; groups: StatSourceGroup[]; anchor: HTMLElement } | null>(null)
  const zoneTipEl = ref<HTMLElement | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  function cancelZoneTipHide() {
    clearTimeout(timer)
  }
  function scheduleZoneTipHide() {
    cancelZoneTipHide()
    timer = setTimeout(() => { zoneTip.value = null }, 120)
  }
  onBeforeUnmount(cancelZoneTipHide)

  function showZoneTip(row: T, event: Event) {
    cancelZoneTipHide()
    const anchor = event.currentTarget as HTMLElement
    if (anchor && anchor !== zoneTip.value?.anchor) {
      zoneTip.value = { anchor, label: row.label, groups: groupsFor(row) }
    }
  }

  watchPostEffect(onCleanup => {
    const tip = zoneTipEl.value
    const anchor = zoneTip.value?.anchor
    if (!tip || !anchor) return
    tip.scrollTop = 0
    if (!anchor.closest('.calc-arcade')) {
      const cell = anchor.getBoundingClientRect()
      const below = cell.top < 260
      tip.style.left = Math.min(Math.max(8, cell.left + cell.width / 2 - 200), innerWidth - 408) + 'px'
      tip.style.top = (below ? cell.bottom + 8 : cell.top - 8) + 'px'
      tip.style.transform = below ? 'none' : 'translateY(-100%)'
      return
    }
    const position = (event?: Event) => {
      if (event?.target === tip) return
      const cell = anchor.getBoundingClientRect()
      const gap = 8
      const width = tip.offsetWidth
      const right = innerWidth - cell.right
      const side = Math.max(right, cell.left) >= width + 2 * gap
      const below = innerHeight - cell.bottom >= cell.top
      const space = side ? innerHeight : Math.max(cell.top, innerHeight - cell.bottom)
      tip.style.maxHeight = Math.max(0, space - gap * 2) + 'px'
      const height = tip.offsetHeight
      const left = side
        ? (right >= cell.left ? cell.right + gap : cell.left - gap - width)
        : cell.left + (cell.width - width) / 2
      const top = side
        ? cell.top + (cell.height - height) / 2
        : (below ? cell.bottom + gap : cell.top - height - gap)
      tip.style.left = Math.max(gap, Math.min(left, innerWidth - width - gap)) + 'px'
      tip.style.top = Math.max(gap, Math.min(top, innerHeight - height - gap)) + 'px'
      tip.style.pointerEvents = tip.scrollHeight > tip.clientHeight ? 'auto' : 'none'
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    onCleanup(() => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    })
  })
  return { zoneTip, zoneTipEl, showZoneTip, cancelZoneTipHide, scheduleZoneTipHide }
}
