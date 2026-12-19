import type { FlowEntry, FlowBuffOverride } from '@/types/damageCalcHistory'
import type { CollectedEffect, ResolvedEffectParameters } from '@/utils/panelBuffCalc'
import {
  isFlowBuffOverrideEmpty, ownRowOverride, setFlowBuffEffectDisabled,
  type FlowBuffTableColumn, type FlowBuffTableRow, type FlowBuffCellState,
} from '@/utils/flowBuffTable'
import { isSkillConvertFromKey } from '@/utils/skillTalentLevels'

export type FlowChange = 'on' | 'off' | 'inherit' | { key: 'stacksByEffectId' | 'convertInputsByEffectId'; value: number }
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
  if (effect.kind === 'convert' && effect.convert &&
    (!isSkillConvertFromKey(effect.convert.from) || effect.convert.panelSource === 'manual')) {
    return { key: 'convertInputsByEffectId', label: '转模基数', step: 10, max: 999999 } as const
  }
}

// 批量写回只换一次 slots 引用。保持经典表格的同块开关、整组继承与灰格限制。
export function editFlowBuffRange(
  board: FlowBuffBoard, keys: string[], columnKey: string, action: FlowChange,
): Map<string, FlowEntry> {
  const changed = new Map<string, FlowEntry>()
  const column = board.columns.find(c => c.key === columnKey)
  if (!board.editable || !column) return changed
  const tuning = flowTuning(board.effects.get(columnKey))
  if (typeof action === 'object' && (!tuning || action.key !== tuning.key ||
    !Number.isFinite(action.value) || action.value < 0 || action.value > tuning.max)) return changed
  const siblingEffectIds = board.columns.filter(c => c.blockKey === column.blockKey && c !== column).map(c => c.key)
  const selected = new Set(keys)
  for (const row of board.rows) {
    const state = board.states[row.key + '|' + columnKey]
    if (!selected.has(row.key) || (state !== 'on' && state !== 'off')) continue
    const original = board.entries.get(row.entryId)
    if (!original) continue
    const entry = changed.get(row.entryId) ?? { ...original }
    if (row.kind === 'member' && selected.has(row.entryId) && action === 'off'
      && board.states[row.entryId + '|' + columnKey] === 'on') continue
    setFlowBuffEffectDisabled({
      entry, effectId: columnKey, blockKey: column.blockKey, siblingEffectIds,
      disabled: action === 'off', memberKey: row.memberKey, skillId: row.skillId,
    })
    if (action === 'inherit' || typeof action === 'object') {
      const current = ownRowOverride(entry, row.memberKey)
      const next: FlowBuffOverride = {
        disabledBlockIds: current?.disabledBlockIds ?? [],
        disabledEffectIds: current?.disabledEffectIds ?? [],
        stacksByEffectId: { ...current?.stacksByEffectId },
        convertInputsByEffectId: { ...current?.convertInputsByEffectId },
      }
      delete next.stacksByEffectId![columnKey]
      delete next.convertInputsByEffectId![columnKey]
      if (typeof action === 'object') next[action.key]![columnKey] = action.value
      const value = isFlowBuffOverrideEmpty(next) ? null : next
      if (!row.memberKey) entry.buffOverrides = value
      else {
        const member = entry.memberOverrides?.find(m => m.memberKey === row.memberKey)
        if (member) member.buffOverrides = value
      }
    }
    changed.set(entry.id, entry)
  }
  return changed
}
