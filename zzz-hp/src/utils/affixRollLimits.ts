import type { AffixLibraryEntry } from './affixLibrary'
import type { TheoryMode } from './theoryLoadout'

/** 按副词条的条目 ID 限制档数，不能按属性合并不同数值或生效条件的条目。 */
export interface AffixRollLimit {
  entryId: string
  mode: 'fixed' | 'min' | 'max'
  count: number | ''
}

export const rollLimitLabels = { fixed: '固定', min: '至少', max: '至多' } as const

/** 多条规则取交集。零档是有效上限，不能写回表示“不限”的 entry.cap = 0。 */
export function resolveRollBounds(
  entries: readonly AffixLibraryEntry[],
  rules: readonly AffixRollLimit[],
  budget: number,
) {
  const bounds = new Map<string, { min: number; max: number }>()
  for (const rule of rules) {
    const entry = entries.find(e => e.id === rule.entryId && e.group === '副词条')
    if (!entry) throw new Error('受限副词条已停用或不在当前词条库，请重新选择或移除限制。')
    const { count, mode } = rule
    if (count === '' || !Number.isSafeInteger(count) || count < 0 || count > 60) {
      throw new Error(`「${entry.label}」的档数需填写 0～60 的整数。`)
    }
    if (mode !== 'fixed' && mode !== 'min' && mode !== 'max') throw new Error('请选择词条数量的限制方式。')
    const range = bounds.get(entry.id) ?? { min: 0, max: Infinity }
    if (mode !== 'max') range.min = Math.max(range.min, count)
    if (mode !== 'min') range.max = Math.min(range.max, count)
    if (range.min > range.max) throw new Error(`「${entry.label}」的数量限制冲突，至少 ${range.min} 档，至多 ${range.max} 档。`)
    if (entry.cap > 0 && range.min > entry.cap) {
      throw new Error(`「${entry.label}」需要 ${range.min} 档，当前上限为 ${entry.cap} 档。`)
    }
    bounds.set(entry.id, range)
  }
  let reserved = 0
  for (const entry of entries) {
    const range = bounds.get(entry.id)
    if (range) reserved += range.min * Math.max(1, entry.rollCost)
  }
  if (reserved > budget) throw new Error(`词条数量至少需要 ${reserved} 档，可分配预算只有 ${budget} 档。`)
  return { bounds, reserved }
}

export interface RollLimitEditorState {
  entries: readonly AffixLibraryEntry[]
  rules: readonly AffixRollLimit[]
  mode: TheoryMode
  available: number | ''
  reserved: number
  issue: string
}
