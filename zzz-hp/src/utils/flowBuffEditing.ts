import type { FlowEntry, FlowBuffOverride } from '@/types/damageCalcHistory'
import type { CollectedEffect, ResolvedEffectParameters } from '@/utils/panelBuffCalc'
import {
  isFlowBuffOverrideEmpty, setFlowBuffEffectDisabled,
  type FlowBuffTableColumn, type FlowBuffTableRow, type FlowBuffCellState,
} from '@/utils/flowBuffTable'

export type FlowChange = 'on' | 'off' | 'inherit' | { key: 'stacksByEffectId'; value: number }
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

// 批量写回只换一次 slots 引用，沿用同块开关与灰格限制。
export function editFlowBuffRange(
  board: FlowBuffBoard, keys: string[], columnKey: string, action: FlowChange,
): Map<string, FlowEntry> | null {
  const changed = new Map<string, FlowEntry>()
  const column = board.columns.find(c => c.key === columnKey)
  if (!board.editable || !column) return changed
  const tuning = flowTuning(board.effects.get(columnKey))
  if (typeof action === 'object' && (!tuning || action.key !== tuning.key ||
    !Number.isFinite(action.value) || action.value < 0 || action.value > tuning.max)) return changed
  const members = board.effects.get(columnKey)?.blockEffectIds
  const selected = new Set(keys)
  for (const row of board.rows) {
    const state = board.states[row.key + '|' + columnKey]
    if (!selected.has(row.key) || (state !== 'on' && state !== 'off')) continue
    const original = board.entries.get(row.entryId)
    if (!original) continue
    const entry = { ...original }
    const applied = setFlowBuffEffectDisabled({
      entry, effectId: columnKey, blockKey: column.blockKey,
      siblingEffectIds: members?.includes(columnKey) ? members : undefined,
      disabled: action === 'off',
    })
    if (!applied) return null
    if (action === 'inherit' || typeof action === 'object') {
      const current = entry.buffOverrides
      const next: FlowBuffOverride = {
        disabledBlockIds: current?.disabledBlockIds ?? [],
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
