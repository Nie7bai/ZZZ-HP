import { criticalAffixField, isDefenseZoneAffixTarget, type AffixLibraryEntry } from './affixLibrary'
import { isFixedPenetration, penetrationBreakpoints } from './affixDefenseSearch'
import { compareAffixScore } from './affixRecovery'

type Rolls = Record<string, number>
type Rating = { total: number; comparison?: { distance: number }; defenses?: readonly number[] }
type Route = Rating & { rolls: Rolls }
type Allowance = (rolls: Rolls, entry: AffixLibraryEntry) => number

/**
 * 固定穿透的收益可能先低后高，逐档排名会提前淘汰这条路线。
 * 保持其余分配，每个临界档分别试双暴的不同分法，不能只从一项挪出穿透预算。
 */
function* redistributeCritAtBreakpoints(
  source: Rolls, choices: AffixLibraryEntry[], fixed: Rolls, allowed: Allowance,
): Generator<Rolls, void, Rating> {
  const rates = choices.filter(e => criticalAffixField(e.target) === 'critRate')
  const damages = choices.filter(e => criticalAffixField(e.target) === 'critDmg')
  if (!rates.length || !damages.length) return
  for (const pen of choices.filter(isFixedPenetration)) {
    const held = fixed[pen.id] ?? 0
    const neutral = { ...source, [pen.id]: held }
    const { defenses = [] } = yield neutral
    for (const rate of rates) for (const damage of damages) {
      const base = { ...neutral, [rate.id]: fixed[rate.id] ?? 0, [damage.id]: fixed[damage.id] ?? 0 }
      for (const point of penetrationBreakpoints(defenses, pen.perRoll, allowed(base, pen))) {
        const row = { ...base, [pen.id]: held + point }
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
