import type { AffixLibraryEntry } from './affixLibrary'
import type { TheoryMode } from './theoryLoadout'

/** 按副词条的条目 ID 限制档数，不能按属性合并不同数值或生效条件的条目。 */
export interface AffixRollLimit {
  entryId: string
  mode: 'fixed' | 'min' | 'max'
  count: number | ''
}

export const rollLimitLabels = { fixed: '固定', min: '至少', max: '至多' } as const

interface RollLimitPlan {
  entries: readonly AffixLibraryEntry[]
  available: number | ''
  budgetIssue?: string
}

export interface RollLimitEditorState extends RollLimitPlan {
  rules: readonly AffixRollLimit[]
  mode: TheoryMode
  issue: string
}

/** 编辑与求解共用同一次校验。零档是有效上限，不能写回表示“不限”的 entry.cap = 0。 */
export function checkRollLimits(
  { entries, available, budgetIssue }: RollLimitPlan,
  rules: readonly AffixRollLimit[],
) {
  const bounds = new Map<string, { min: number; max: number }>()
  const invalidRows = new Set<number>()
  let issue = ''
  if (!rules.length) return { bounds, reserved: 0, issue, invalidRows }
  function flag(index: number, message: string) {
    invalidRows.add(index)
    issue ||= message
  }
  if (budgetIssue) {
    rules.forEach((_, index) => flag(index, budgetIssue))
  }
  for (const [index, { entryId, count, mode }] of rules.entries()) {
    const entry = entries.find(e => e.id === entryId && e.group === '副词条')
    if (!entry) {
      flag(index, '受限副词条已停用或不在当前词条库，请重选或移除。')
      continue
    }
    const name = entry.label.replace(/%$/, '')
    if (count === '' || !Number.isSafeInteger(count) || count < 0 || count > 60) {
      flag(index, count === '' ? '请填写词条档数' : `「${name}」的档数需填写 0～60 的整数。`)
      continue
    }
    if (mode !== 'fixed' && mode !== 'min' && mode !== 'max') {
      flag(index, '请选择词条数量的限制方式。')
      continue
    }
    if (entry.cap > 0 && count > entry.cap) {
      flag(index, `「${name}」填写了 ${count} 档，当前上限为 ${entry.cap} 档。`)
    }
    const range = bounds.get(entry.id) ?? { min: 0, max: Infinity }
    if (mode !== 'max') range.min = Math.max(range.min, count)
    if (mode !== 'min') range.max = Math.min(range.max, count)
    bounds.set(entry.id, range)
  }
  let reserved = 0
  for (const entry of entries) {
    const range = bounds.get(entry.id)
    if (!range) continue
    if (range.min > range.max) {
      const fixed = (value: number) => rules.some(r => r.entryId === entry.id && r.mode === 'fixed' && r.count === value)
      const low = (fixed(range.min) ? '固定' : '至少') + ' ' + range.min + ' 档'
      const high = (fixed(range.max) ? '固定' : '至多') + ' ' + range.max + ' 档'
      const message = `「${entry.label.replace(/%$/, '')}」${low}与${high}冲突。`
      rules.forEach(({ entryId, count, mode }, index) => {
        if (entryId !== entry.id || count === '') return
        if ((mode !== 'max' && count > range.max) || (mode !== 'min' && count < range.min)) flag(index, message)
      })
    }
    reserved += range.min * Math.max(1, entry.rollCost)
  }
  // 同一条目只预留最大的下限。单独的「至多」不消耗预算。
  const budget = available === '' ? 60 : available
  if (reserved > budget) {
    const message = `至少需要 ${reserved} 档，${available === '' ? '预算上限为' : '可分配预算只有'} ${budget} 档。`
    rules.forEach(({ entryId, count, mode }, index) => {
      if (mode !== 'max' && count !== '' && count > 0 && count === bounds.get(entryId)?.min) flag(index, message)
    })
  }
  return { bounds, reserved, issue, invalidRows }
}

export function resolveRollBounds(
  entries: readonly AffixLibraryEntry[],
  rules: readonly AffixRollLimit[],
  budget: number,
) {
  const { bounds, reserved, issue } = checkRollLimits({ entries, available: budget }, rules)
  if (issue) throw new Error(issue)
  return { bounds, reserved }
}
