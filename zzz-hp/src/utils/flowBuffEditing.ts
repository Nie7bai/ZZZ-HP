import type { FlowEntry, FlowBuffOverride } from '@/types/damageCalcHistory'
import type { CollectedEffect, ResolvedEffectParameters } from '@/utils/panelBuffCalc'
import {
  isFlowBuffOverrideEmpty, setFlowBuffEffectDisabled,
  type FlowBuffTableColumn, type FlowBuffTableRow, type FlowBuffCellState,
} from '@/utils/flowBuffTable'

export type FlowChange = 'on' | 'off' | 'inherit' | 'inheritStacks' | { key: 'stacksByEffectId'; value: number }
export interface FlowBuffBoard {
  rows: FlowBuffTableRow[]
  columns: FlowBuffTableColumn[]
  states: Record<string, FlowBuffCellState>
  effects: Map<string, CollectedEffect>
  entries: Map<string, FlowEntry>
  enabled: Set<string>
  editable: boolean
  cellText: (row: string, effect: string) => string | null
  cellNote: (row: string, effect: string) => string | null
  parameters: (row: FlowBuffTableRow, effectId: string) => ResolvedEffectParameters | undefined
  apply: (keys: string[], columnKey: string, action: FlowChange) => void
}
export function flowTuning(item?: CollectedEffect) {
  const effect = item?.effect
  if (!effect) return
  if (effect.kind === 'stacked' || effect.stackable) {
    return { key: 'stacksByEffectId', label: '层数', step: 0.01, max: effect.maxStacks ?? 99 } as const
  }
}

/** 已开启且能确定层数的出招，才参与调层。 */
export function editableFlowStacks(board: FlowBuffBoard, row: FlowBuffTableRow, effectId: string) {
  if (!board.editable || board.states[row.key + '|' + effectId] !== 'on') return
  return board.parameters(row, effectId)?.stacks
}

export function editFlowBuffRange(
  board: FlowBuffBoard, keys: string[], columnKey: string, action: FlowChange,
): Map<string, FlowEntry> {
  const changed = new Map<string, FlowEntry>()
  const column = board.columns.find(c => c.key === columnKey)
  if (!board.editable || !column) return changed
  const tuning = flowTuning(board.effects.get(columnKey))
  if (typeof action === 'object' && (!tuning || action.key !== tuning.key ||
    !Number.isFinite(action.value) || action.value < 0 || action.value > tuning.max)) return changed
  const selected = new Set(keys)
  for (const row of board.rows) {
    const state = board.states[row.key + '|' + columnKey]
    if (!selected.has(row.key) || (state !== 'on' && state !== 'off')) continue
    const original = board.entries.get(row.entryId)
    if (!original) continue
    const entry = { ...original }
    if (typeof action === 'object') {
      if (editableFlowStacks(board, row, columnKey) == null) continue
    } else if (action !== 'inheritStacks') {
      setFlowBuffEffectDisabled({ entry, effectId: columnKey, disabled: action === 'off' })
    }
    if (action === 'inherit' || action === 'inheritStacks' || typeof action === 'object') {
      const current = entry.buffOverrides
      const next: FlowBuffOverride = {
        disabledEffectIds: current?.disabledEffectIds ?? [],
        stacksByEffectId: { ...current?.stacksByEffectId },
      }
      delete next.stacksByEffectId![columnKey]
      if (typeof action === 'object') next[action.key]![columnKey] = action.value
      entry.buffOverrides = isFlowBuffOverrideEmpty(next) ? null : next
    }
    changed.set(entry.id, entry)
  }
  return changed
}
