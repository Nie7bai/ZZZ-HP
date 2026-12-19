import { computed, type Ref } from 'vue'
import type { FlowBlankRow, FlowEntry } from '@/types/damageCalcHistory'
import { newLocalId } from '@/utils/resolvedHit'

type SequenceRow =
  | { id: string; entry: FlowEntry; ordinal: number; blank?: undefined }
  | { id: string; entry?: undefined; ordinal: 0; blank: FlowBlankRow }

// 空行只在编排界面和招式穿插显示。实际出招、增益表、统计一直使用原来的 flow。
export function useFlowSequence(
  entries: () => FlowEntry[],
  slot: Ref<number>,
  blanks: Ref<FlowBlankRow[]>,
  showBlanks: () => boolean,
) {
  const sequence = computed(() => {
    const flow = entries()
    const gaps = new Map<number, FlowBlankRow[]>()
    if (showBlanks()) {
      for (const row of blanks.value) {
        if (row.slotIndex !== slot.value) continue
        const index = Math.min(flow.length, row.after)
        if (!gaps.has(index)) gaps.set(index, [])
        gaps.get(index)!.push(row)
      }
    }
    const rows: SequenceRow[] = []
    for (let i = 0; i <= flow.length; i++) {
      for (const blank of gaps.get(i) ?? []) rows.push({ id: blank.id, blank, ordinal: 0 })
      const entry = flow[i]
      if (entry) rows.push({ id: entry.id, entry, ordinal: i + 1 })
    }
    return rows
  })
  const ordinals = computed(() => sequence.value.map(row => row.ordinal))

  function addBlank() {
    blanks.value = [...blanks.value, {
      id: newLocalId('blank'), slotIndex: slot.value, after: entries().length, note: '',
    }]
  }
  function editBlank(id: string, note: string) {
    blanks.value = blanks.value.map(row => row.id === id ? { ...row, note } : row)
  }
  function removeBlank(id: string) {
    blanks.value = blanks.value.filter(row => row.id !== id)
  }
  function removeEntry(id: string) {
    const flow = entries()
    const index = flow.findIndex(entry => entry.id === id)
    if (index < 0) return
    flow.splice(index, 1)
    if (blanks.value.length) {
      blanks.value = blanks.value.map(row => row.slotIndex === slot.value && row.after > index
        ? { ...row, after: row.after - 1 } : row)
    }
  }

  function moveRow(id: string, seam: number) {
    const rows = sequence.value.slice()
    const from = rows.findIndex(row => row.id === id)
    if (from < 0 || seam === from || seam === from + 1) return
    const [item] = rows.splice(from, 1)
    rows.splice(Math.max(0, from < seam ? seam - 1 : seam), 0, item!)

    const ordered: FlowEntry[] = []
    const notes: FlowBlankRow[] = []
    for (const row of rows) {
      if (row.entry) ordered.push(row.entry)
      else notes.push({ ...row.blank, after: ordered.length })
    }
    const flow = entries()
    // 只移动分隔，或招式仅跨过分隔时，不能触发真正的出招重排。
    if (ordered.some((entry, i) => flow[i]?.id !== entry.id)) flow.splice(0, flow.length, ...ordered)
    if (notes.length) blanks.value = [...blanks.value.filter(row => row.slotIndex !== slot.value), ...notes]
  }
  return { sequence, ordinals, addBlank, editBlank, removeBlank, removeEntry, moveRow }
}
