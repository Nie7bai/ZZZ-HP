import type { AffixLibraryEntry } from './affixLibrary'
import type { createAffixRollLimits } from './affixOptimizer'

type Rolls = Record<string, number>
type Limits = Pick<ReturnType<typeof createAffixRollLimits>, 'fixedRolls' | 'allowed'>

// 限制的是精细档自动切换到穷举的规模。超过上限时整批退回常规搜索，不按词条顺序取前 N 项。
export const MAX_PANEL_CHECKS = 20_000
export function exhaustiveEvaluationLimit(workBudget: number, price: number) {
  return Math.min(1500, Math.floor(Math.min(6000, workBudget) / price))
}

/** 套装之间只共享档数规则。主属性先占位，后续上限和剩余预算全部由正式分配规则判断。 */
export function smallRollSpace(
  entries: AffixLibraryEntry[], requiredGroups: string[], { fixedRolls, allowed }: Limits, limit: number,
) {
  if (limit < 1) return
  const mains = requiredGroups.map(group => entries.filter(e => e.group === group))
  const subs = entries.filter(e => e.group === '副词条' && allowed(fixedRolls, e) > 0)
  const rows: Rolls[] = []
  // 只递归增加有投入的条目，每个前缀本身也是合法的未用满分配。
  function distribute(row: Rolls, index: number): boolean {
    if (rows.length >= limit) return false
    rows.push(row)
    for (let i = index; i < subs.length; i++) {
      const entry = subs[i]!
      const max = allowed(row, entry)
      for (let n = 1; n <= max; n++) {
        const next = { ...row, [entry.id]: (row[entry.id] ?? 0) + n }
        if (!distribute(next, i + 1)) return false
      }
    }
    return true
  }
  function chooseMains(row: Rolls, index: number): boolean {
    const choices = mains[index]
    if (!choices) return distribute(row, 0)
    for (const entry of choices) {
      if (allowed(row, entry) && !chooseMains({ ...row, [entry.id]: 1 }, index + 1)) return false
    }
    return true
  }
  if (chooseMains(fixedRolls, 0) && rows.length) return rows
}
