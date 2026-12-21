import { deltaFieldOfTarget, isDefenseZoneAffixTarget, type AffixLibraryEntry } from './affixLibrary'
import { collectEffectsFromPack } from './buffEffect'
import type { AttributeComparison } from './affixAttributeLimits'
import type { OptimalEvalContext, OptimalEventDamageLine } from './optimalAffixAlloc'

type Rolls = Record<string, number>
type Allowance = (rolls: Rolls, entry: AffixLibraryEntry) => number
type Pair = OptimalEvalContext['driveDiscSelection']

/** 跟随套装实际属性识别候选，四件套同时获得本套的两件效果。 */
export function setsAffecting(
  discs: OptimalEvalContext['driveDiscs'], custom: AffixLibraryEntry[], matches: (target: string) => boolean,
) {
  const two = new Set(custom.filter(e => matches(e.target)).map(e => e.id))
  const four = new Set<string>()
  for (const disc of discs) {
    const effects = collectEffectsFromPack({ effectBlocks: disc.twoPieceEffectBlocks, effects: disc.twoPieceEffects })
    if (Object.entries(disc.twoPieceMods).some(([key, value]) => value && matches(key)) ||
        effects.some(effect => matches(effect.stat))) two.add(disc.id)
    if (collectEffectsFromPack(disc.fourPieceBuffs).some(effect => matches(effect.stat))) four.add(disc.id)
  }
  return { two, four: new Set([...two, ...four]) }
}

export function* defenseSetPairs(
  winner: Pair, discs: OptimalEvalContext['driveDiscs'], custom: AffixLibraryEntry[],
  fourIds: string[], twoIds: string[], rankedFours: string[], rankedTwos: string[],
) {
  const { two: defenseTwo, four: defenseFour } = setsAffecting(discs, custom, isDefenseZoneAffixTarget)
  const fours = fourIds.filter(id => defenseFour.has(id))
  const twos = twoIds.filter(id => defenseTwo.has(id))
  const { fourPieceDriveDiscId: bestFour, twoPieceDriveDiscId: bestTwo } = winner
  const regular = [...rankedTwos, ...twoIds].filter(id => !defenseTwo.has(id))
  yield winner
  // 只与靠前的四件套交叉。穿透套装已经胜出时也要留一个普通两件套作反向比较。
  for (const four of new Set([bestFour, ...rankedFours, ...fours])) {
    const alternatives = new Set<string>()
    if (four === bestFour || fours.includes(four)) {
      alternatives.add(bestTwo)
      const other = regular.find(id => id !== four)
      if (other) alternatives.add(other)
    }
    for (const id of twos) alternatives.add(id)
    for (const two of alternatives) {
      if (four !== two && (four !== bestFour || two !== bestTwo)) {
        yield { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two }
      }
    }
  }
}

export function remainingDefenses(lines: readonly OptimalEventDamageLine[], byEvent = false) {
  // 比例属性每档降低的防御量随事件变化。对照不同档数时不能去重或跳过零防御的行。
  if (byEvent) return lines.map(line => line.effectiveDefense ?? 0)
  const values = new Set<number>()
  for (const line of lines) {
    if (line.total > 0 && line.effectiveDefense != null) values.add(line.effectiveDefense)
  }
  return [...values]
}

export function isFixedPenetration(entry: AffixLibraryEntry) {
  return entry.perRoll > 0 && deltaFieldOfTarget(entry.target) === 'pen'
}

export function isProportionalDefense(entry: AffixLibraryEntry) {
  const field = deltaFieldOfTarget(entry.target)
  return entry.perRoll > 0 && field != null && field !== 'pen' && isDefenseZoneAffixTarget(field)
}

// 先还原已有分配，再分配换主属性或减少穿透后腾出的档数。每次放回都检查冲突和预算。
function* refill(base: Rolls, source: Rolls, entries: AffixLibraryEntry[], room: Allowance) {
  const row = { ...base }
  for (const entry of entries) {
    const kept = row[entry.id] ?? 0
    const amount = Math.min((source[entry.id] ?? 0) - kept, room(row, entry))
    if (amount > 0) row[entry.id] = kept + amount
  }
  const options = entries.filter(e => room(row, e) > 0)
  if (!options.length) {
    yield row
    return
  }
  // 换主属性时，优先把退回的预算补给原分配中仍有空间的词条。
  const active = options.filter(e => source[e.id])
  for (const first of active.length ? active : options) {
    const next = { ...row }
    for (const entry of [first, ...options.filter(e => e !== first)]) {
      const amount = room(next, entry)
      if (amount > 0) next[entry.id] = (next[entry.id] ?? 0) + amount
    }
    yield next
  }
}

function withoutVariableRolls(source: Rolls, entries: AffixLibraryEntry[], locked: Rolls) {
  const row = { ...source }
  for (const entry of entries) row[entry.id] = locked[entry.id] ?? 0
  return row
}

/** 换主属性时先保留锁定档数，再按新主属性对应的占用和数量上限放回副词条。 */
export function* swapMainStat(
  source: Rolls, current: AffixLibraryEntry, alternative: AffixLibraryEntry,
  subs: AffixLibraryEntry[], room: Allowance, locked: Rolls,
) {
  const base = withoutVariableRolls(source, subs, locked)
  base[current.id] = 0
  if (room(base, alternative) < 1) return
  base[alternative.id] = 1
  yield* refill(base, source, subs, room)
}

/** 只交换涉及防御区的主属性。保留原主属性和免费替代项，避免穿透率胜出后无法回看增伤。 */
export function* defenseMainVariants(
  source: Rolls, mains: AffixLibraryEntry[], subs: AffixLibraryEntry[], room: Allowance,
  locked: Rolls = {},
) {
  yield source
  for (const current of mains.filter(e => source[e.id])) {
    const choices = mains.filter(e => e.group === current.group && e !== current)
    const defense = choices.filter(e => isDefenseZoneAffixTarget(e.target))
    if (isDefenseZoneAffixTarget(current.target) || (defense.length && current.rollCost > 1)) {
      const regular = choices.filter(e => !isDefenseZoneAffixTarget(e.target))
      const free = regular.filter(e => e.rollCost === 1)
      defense.push(...(free.length ? free : regular))
    }
    for (const alternative of defense) {
      yield* swapMainStat(source, current, alternative, subs, room, locked)
    }
  }
}

/** 各次实际出手的固定穿透临界档和相邻档。max 指预留档数之外还能新增的上限。 */
export function penetrationBreakpoints(defenses: readonly number[], perRoll: number, max: number) {
  const points = new Set<number>()
  for (const defense of defenses) {
    const n = Math.ceil(defense / perRoll)
    if (n <= 0 || n > max) continue
    points.add(n - 1)
    points.add(n)
    // 引擎展示的剩余防御保留两位小数，正好在整档时也核对后一档。
    if (n < max && defense === n * perRoll) points.add(n + 1)
  }
  return points
}

/** 从去掉可调固定穿透后的实际出手读临界点。已经溢出的面板只显示 0，无法反推要退几档。 */
export function* penetrationVariants(
  source: Rolls, pen: AffixLibraryEntry, subs: AffixLibraryEntry[], locked: Rolls,
  room: Allowance, defenses: readonly number[], comparison?: AttributeComparison,
): Generator<Rolls, void, AttributeComparison | undefined> {
  const held = locked[pen.id] ?? 0
  if (!comparison && (!defenses.length || (!defenses.some(d => d > 0) && !source[pen.id]))) return
  const base = withoutVariableRolls(source, subs, locked)
  const max = room(base, pen)
  const points = new Set([0, max, ...penetrationBreakpoints(defenses, pen.perRoll, max)])
  const rest = subs.filter(e => e !== pen)
  const active = rest.filter(e => (source[e.id] ?? 0) > (locked[e.id] ?? 0))
  const original = (source[pen.id] ?? 0) - held
  // 两次实测跨过某个属性限制时，补试交界两侧的整数档。只用插值选点，
  // 新点走同一次遍历、档数限制和实际事件计分，Set 保证每个穿透档位只展开一次。
  function* probe(row: Rolls): Generator<Rolls, void, AttributeComparison | undefined> {
    const result = yield row
    if (!comparison || !result) return
    const end = (row[pen.id] ?? 0) - held
    for (const [index, rule] of comparison.rows.entries()) {
      const other = result.rows[index]
      if (!other || (rule.gap === 0) === (other.gap === 0) || rule.target == null ||
        rule.after == null || other.after == null || rule.after === other.after) continue
      const crossing = original + (end - original) * (rule.target - rule.after) / (other.after - rule.after)
      for (const n of [Math.floor(crossing), Math.ceil(crossing)]) {
        if (n >= 0 && n <= max) points.add(n)
      }
    }
  }
  for (const n of points) {
    if (held + n === (source[pen.id] ?? 0)) continue
    const start = { ...base, [pen.id]: held + n }
    // 多个副词条可以供出预算时，分别试让每个条目最后放回，避免由词条表顺序决定取舍。
    if (held + n > (source[pen.id] ?? 0) && active.length > 1 && active.some(e => room(start, e))) {
      for (const donor of active) {
        for (const row of refill(start, source, [...rest.filter(e => e !== donor), donor], room)) yield* probe(row)
      }
    } else {
      for (const row of refill(start, source, rest, room)) {
        // 其他条目已到上限时，满预算的最低固定穿透可能大于零。
        const unused = room(row, pen)
        if (unused > 0) row[pen.id] = held + n + unused
        yield* probe(row)
      }
    }
  }
}
