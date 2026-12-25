import type { AffixLibraryEntry } from './affixLibrary'

type Rolls = Record<string, number>
type Score = { total: number; comparison?: { distance: number } }
type Route = Score & { rolls: Rolls }
type Room = (row: Rolls, entry: AffixLibraryEntry) => number

// 保持与正式求解一致的顺序。成本只在属性约束和流程目标都相同时参与排序。
export function compareAffixScore(a: Score, b: Score) {
  return (a.comparison?.distance ?? 0) - (b.comparison?.distance ?? 0) || b.total - a.total
}

/**
 * 只生成合法试算请求。调用方负责真实事件评分、预算、缓存、停止及终选，
 * 因此中途截断也不会把尚未核实的预测值带到结果里。
 */
export function* recoverAffixBudget(
  source: Route, entries: AffixLibraryEntry[], fixed: Rolls, room: Room, removable = entries,
  checkExchanges = false,
): Generator<Rolls, void, Score> {
  // 补算胜者可能没有经过逐档精修。单独扣一档会降伤，也要比较同成本的一进一出。
  if (checkExchanges) {
    for (const from of removable) {
      const count = source.rolls[from.id] ?? 0
      if (from.group !== '副词条' || count <= (fixed[from.id] ?? 0)) continue
      const base = { ...source.rolls, [from.id]: count - 1 }
      for (const to of entries) {
        if (to.group !== '副词条' || to.id === from.id || to.rollCost !== from.rollCost || room(base, to) < 1) continue
        yield { ...base, [to.id]: (base[to.id] ?? 0) + 1 }
      }
    }
  }
  let current = source
  // 减一档确认有无损失。遇到连续无收益区间，二分查找可退回的档数。
  // 不按面板字段设置上限。不同条件、转模和多流程均以每次实算为准。
  for (const { id } of removable) {
    const count = current.rolls[id] ?? 0
    let low = fixed[id] ?? 0
    if (count <= low) continue
    let high = count
    let n = count - 1
    while (low < high) {
      const rolls: Rolls = { ...current.rolls, [id]: n }
      const score = yield rolls
      if (compareAffixScore(score, current) <= 0) {
        current = { ...score, rolls }
        high = n
      } else {
        low = n + 1
      }
      n = Math.floor((low + high) / 2)
    }
  }
  if (current === source) return

  // 同时实测单档和整笔转给每个合法去向。整笔可跨过起步时没有收益的阈值。
  // 有多个去向时逐档比较，保留中间分配，避免只在两个端点中选择。
  let first = true
  for (;;) {
    let next: Route | undefined
    let improving = 0
    let fullTransfer = false
    for (const entry of entries) {
      const free = room(current.rolls, entry)
      if (!free) continue
      const id = entry.id
      const count = current.rolls[id] ?? 0
      const rolls: Rolls = { ...current.rolls, [id]: count + 1 }
      const score = yield rolls
      const improves = compareAffixScore(score, current) < 0
      if (improves) {
        improving++
        if (!next || compareAffixScore(score, next) < 0) next = { ...score, rolls }
      }
      if (first && free > 1) {
        const full = yield { ...rolls, [id]: count + free }
        // 转入全部余量可能超出属性上限。此时继续按档实测，不能在第一档停下。
        if (improves && compareAffixScore(full, score) <= 0) fullTransfer = true
      }
    }
    if (!next || (fullTransfer && improving === 1)) return
    current = next
    first = false
  }
}
