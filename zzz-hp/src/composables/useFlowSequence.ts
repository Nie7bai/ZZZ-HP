import { computed, ref, type Ref } from 'vue'
import type { FlowBlankRow, FlowEntry } from '@/types/damageCalcHistory'
import { reserveFlowId } from '@/utils/flowIds'
import { normalizeEventElement } from '@/utils/resolvedHit'

export type FlowEditField = 'staggerPhase' | 'elementOverride' | 'anomalyPowerAgentId' | 'triggerAgentId'

/** 单改和批改均写行输入，清除覆盖后由普通结算继续解析默认值。 */
export function editFlowField(entry: FlowEntry, field: FlowEditField, value: string) {
  if (field === 'staggerPhase') {
    if (value === 'normal' || value === 'stagger') entry.staggerPhase = value
  } else if (field === 'elementOverride') {
    const element = normalizeEventElement(value)
    if (element) entry.elementOverride = element
    else delete entry.elementOverride
  } else if (value) entry[field] = value
  else delete entry[field]
}

export interface FlowEditorGroup {
  id: string
  number: number
  members: FlowEntry[]
}

type SequenceRow =
  | { id: string; entry: FlowEntry; ordinal: number; blank?: undefined }
  | { id: string; entry?: undefined; ordinal: 0; blank: FlowBlankRow }

// 空行只在编排界面和招式穿插显示。实际出招、增益表、统计一直使用原来的 flow。
export function useFlowSequence(
  entries: () => FlowEntry[],
  slot: Ref<number>,
  blanks: Ref<FlowBlankRow[]>,
  showBlanks: () => boolean,
  allEntries: () => FlowEntry[] = entries,
) {
  const collapsed = ref(new Set<string>())
  const collapseKey = (id: string) => `${slot.value}:${id}`
  function isCollapsed(id: string) {
    return collapsed.value.has(collapseKey(id))
  }
  function toggleCollapsed(id: string) {
    const key = collapseKey(id)
    const next = new Set(collapsed.value)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    collapsed.value = next
  }
  function clearCollapsed() {
    collapsed.value = new Set()
  }
  function isEntryHidden(entry?: FlowEntry) {
    return Boolean(entry?.editorGroupId && isCollapsed(entry.editorGroupId))
  }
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
  const ordinals = computed(() => sequence.value.filter(row => !isEntryHidden(row.entry)).map(row => row.ordinal))
  function visibleBefore(index: number) {
    return sequence.value.slice(0, index).filter(row => !isEntryHidden(row.entry)).length
  }

  // 组和显示序号均从本槽的实际出招派生。勾选只在当前编排界面有效。
  const groups = computed(() => {
    const byId = new Map<string, FlowEditorGroup>()
    for (const entry of entries()) {
      const id = entry.editorGroupId
      if (!id) continue
      let group = byId.get(id)
      if (!group) {
        group = { id, number: byId.size + 1, members: [] }
        byId.set(id, group)
      }
      group.members.push(entry)
    }
    return byId
  })
  const picked = ref(new Set<string>())
  const groupNotice = ref('')
  function clearSelection() {
    picked.value.clear()
    groupNotice.value = ''
  }
  function pick(id: string, checked: boolean) {
    groupNotice.value = ''
    if (checked) picked.value.add(id)
    else picked.value.delete(id)
  }
  function expandGroup(id: string) {
    const key = collapseKey(id)
    if (!collapsed.value.has(key)) return
    const next = new Set(collapsed.value)
    next.delete(key)
    collapsed.value = next
  }
  function groupSelection(targetId?: string) {
    const candidates = entries().filter(entry => picked.value.has(entry.id))
    if (!candidates.length || candidates.length !== picked.value.size ||
        candidates.some(entry => entry.editorGroupId !== undefined) ||
        (targetId !== undefined && !groups.value.has(targetId))) {
      groupNotice.value = '请重新勾选未分组的出招。'
      return
    }
    let id: string
    try {
      id = targetId ?? reserveFlowId('group', new Set(groups.value.keys()))
    } catch (error) {
      groupNotice.value = String(error)
      return
    }
    for (const entry of candidates) entry.editorGroupId = id
    if (targetId !== undefined) expandGroup(targetId)
    clearSelection()
  }
  function leaveGroup(id: string) {
    const entry = entries().find(row => row.id === id)
    if (!entry) return
    const groupId = entry.editorGroupId
    delete entry.editorGroupId
    if (groupId && !entries().some(row => row.editorGroupId === groupId)) expandGroup(groupId)
  }
  function dissolveGroup(id: string) {
    for (const entry of groups.value.get(id)?.members ?? []) delete entry.editorGroupId
    expandGroup(id)
  }
  function removeGroup(id: string) {
    const members = groups.value.get(id)?.members
    if (!members?.length) return
    for (const entry of [...members]) removeEntry(entry.id)
    expandGroup(id)
  }

  function occupiedRowIds() {
    return new Set([...allEntries(), ...blanks.value].map(row => row.id))
  }

  function addBlank() {
    let id: string
    try {
      id = reserveFlowId('blank', occupiedRowIds())
    } catch (error) {
      groupNotice.value = String(error)
      return
    }
    blanks.value = [...blanks.value, {
      id, slotIndex: slot.value, after: entries().length, note: '',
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
    const groupId = flow[index]?.editorGroupId
    pick(id, false)
    flow.splice(index, 1)
    if (groupId && !flow.some(entry => entry.editorGroupId === groupId)) expandGroup(groupId)
    if (blanks.value.length) {
      blanks.value = blanks.value.map(row => row.slotIndex === slot.value && row.after > index
        ? { ...row, after: row.after - 1 } : row)
    }
  }

  function moveRows(matches: (row: SequenceRow) => boolean, seam: number) {
    const source = sequence.value
    const moving = source.filter(matches)
    if (!moving.length) return
    const rows = source.filter(row => !matches(row))
    // 落点以原列表的缝隙计，抽出非连续成员时只扣除落点之前的成员。
    const before = source.slice(0, Math.max(0, seam)).filter(row => !matches(row)).length
    rows.splice(before, 0, ...moving)
    if (rows.every((row, index) => row === source[index])) return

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
  function moveRow(id: string, seam: number) {
    moveRows(row => row.id === id, seam)
  }
  function moveGroup(id: string, seam: number) {
    moveRows(row => row.entry?.editorGroupId === id, seam)
  }
  return {
    sequence, ordinals, visibleBefore, isCollapsed, toggleCollapsed, clearCollapsed, isEntryHidden,
    addBlank, editBlank, removeBlank, removeEntry, moveRow, moveGroup,
    groups, occupiedRowIds, picked, pick, groupNotice, clearSelection, groupSelection, leaveGroup, dissolveGroup, removeGroup,
  }
}
