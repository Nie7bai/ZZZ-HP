import { criticalAffixField, isDefenseZoneAffixTarget, type AffixLibraryEntry } from './affixLibrary'
import { isFixedPenetration, isProportionalDefense, penetrationBreakpoints } from './affixDefenseSearch'
import { compareAffixScore } from './affixRecovery'

type Rolls = Record<string, number>
type Rating = { total: number; comparison?: { distance: number }; defenses?: readonly number[] }
type Route = Rating & { rolls: Rolls }
type Allowance = (rolls: Rolls, entry: AffixLibraryEntry) => number

// 减防、无视防御和穿透率的每档效果随事件而变。对每行查找首次达到最低防御的档位，
// 包括穿透率达到上限但仍有剩余防御的情形。探测和最终候选都由调用方按同一预算实算。
function* proportionalBreakpoints(
  base: Rolls, entry: AffixLibraryEntry, max: number,
): Generator<Rolls, Set<number>, Rating> {
  const points = new Set<number>()
  if (!max) return points
  const samples = new Map<number, readonly number[]>()
  function* sample(n: number): Generator<Rolls, readonly number[], Rating> {
    const known = samples.get(n)
    if (known) return known
    const row = { ...base, [entry.id]: (base[entry.id] ?? 0) + n }
    const { defenses = [] } = yield row
    samples.set(n, defenses)
    return defenses
  }
  const start = yield* sample(0)
  const end = yield* sample(max)
  for (const [i, defense] of start.entries()) {
    const floor = end[i]
    if (floor == null || defense <= floor) continue
    points.add(0)
    points.add(max)
    let lo = 0, hi = max
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if (((yield* sample(mid))[i] ?? defense) > floor) lo = mid
      else hi = mid
    }
    points.add(lo)
    points.add(hi)
  }
  return points
}

/** 防御收益可能先低后高。每个临界档都重新分配双暴，避免从单一条目扣出全部预算。 */
function* redistributeCritAtBreakpoints(
  source: Rolls, choices: AffixLibraryEntry[], fixed: Rolls, allowed: Allowance,
): Generator<Rolls, void, Rating> {
  const rates = choices.filter(e => criticalAffixField(e.target) === 'critRate')
  const damages = choices.filter(e => criticalAffixField(e.target) === 'critDmg')
  if (!rates.length || !damages.length) return
  for (const entry of choices.filter(e => isFixedPenetration(e) || isProportionalDefense(e))) {
    const held = fixed[entry.id] ?? 0
    const neutral = { ...source, [entry.id]: held }
    const flat = isFixedPenetration(entry)
    const defenses = flat ? (yield neutral).defenses ?? [] : []
    for (const rate of rates) for (const damage of damages) {
      const base = { ...neutral, [rate.id]: fixed[rate.id] ?? 0, [damage.id]: fixed[damage.id] ?? 0 }
      const max = allowed(base, entry)
      const points = flat ? penetrationBreakpoints(defenses, entry.perRoll, max)
        : yield* proportionalBreakpoints(base, entry, max)
      for (const point of points) {
        const row = { ...base, [entry.id]: held + point }
        const maxRate = allowed(row, rate)
        for (let c = 0; c <= maxRate; c++) {
          const next = { ...row, [rate.id]: (fixed[rate.id] ?? 0) + c }
          next[damage.id] = (fixed[damage.id] ?? 0) + allowed(next, damage)
          yield next
        }
      }
    }
  }
}

/**
 * 只生成试算请求。按每多投一档的实际结果保留多条路线。
 * 每个中间分配都由调用方参加终选，未用完预算的好结果也能留下。
 */
export function* searchSubstatRoutes(
  source: Rolls, entries: AffixLibraryEntry[], fixed: Rolls, allowed: Allowance, width: number,
): Generator<Rolls, void, Rating> {
  if (!width) return
  const seed = { ...source }
  const subs = entries.filter(e => e.group === '副词条')
  for (const e of subs) seed[e.id] = fixed[e.id] ?? 0
  let choices = subs.filter(e => allowed(seed, e) > 0)
  if (choices.length < 2) return
  const initial = yield seed
  let parents = [seed]
  while (parents.length) {
    const seen = new Set<string>()
    const candidates: Route[] = []
    const useful: AffixLibraryEntry[] = []
    for (const parent of parents) {
      for (const entry of choices) {
        if (allowed(parent, entry) < 1) continue
        const rolls = { ...parent, [entry.id]: (parent[entry.id] ?? 0) + 1 }
        const key = choices.map(e => rolls[e.id] ?? 0).join(',')
        if (seen.has(key)) continue
        seen.add(key)
        const rating = yield rolls
        // 在最终配装下排除单档无收益的普通条目。保留已有投入、双暴、穿透和约束候选。
        if (parent === seed) {
          if (!initial.comparison && rating.total <= initial.total &&
            (source[entry.id] ?? 0) <= (fixed[entry.id] ?? 0) &&
            !criticalAffixField(entry.target) && !isDefenseZoneAffixTarget(entry.target)) continue
          useful.push(entry)
        }
        candidates.push({ rolls, total: rating.total, comparison: rating.comparison })
      }
    }
    if (parents[0] === seed) choices = useful
    parents = candidates.sort(compareAffixScore).slice(0, width).map(row => row.rolls)
  }
  if (width > 1) yield* redistributeCritAtBreakpoints(source, choices, fixed, allowed)
}
