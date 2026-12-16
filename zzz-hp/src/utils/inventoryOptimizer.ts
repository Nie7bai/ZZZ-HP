import type { PanelStats } from '@/types/calculatorPanel'
import { createBuffCalculationRuntime, type BuffCalculationRuntimeInput } from './skillFlowCalculation'
import { buildDiscTeam, type DiscAssignment, type SyncDiscBuffs } from './discTrial'
import { type DriveDiscPiece as Piece, rankLevels } from './driveDiscBuild'
import {
  attributeWarnings,
  compareAttributes,
  type Reading,
  type AffixAttributeLimit,
} from './affixAttributeLimits'
import { createFlowRater, type AffixFlow } from './affixFlowObjective'

export function inventoryRule(index: number) {
  return {
    index,
    four: '',
    two: '',
    rank: '',
    maxLevel: false,
    limits: [] as AffixAttributeLimit[],
    positions: Array.from({ length: 6 }, (_, i) => ({
      slot: i + 1,
      fixed: false,
      mains: [] as string[],
      sub: '',
      element: '',
    })),
  }
}
export type InventoryRule = ReturnType<typeof inventoryRule>
export type InventoryTeamInput = {
  input: BuffCalculationRuntimeInput
  sync: SyncDiscBuffs
  flows: AffixFlow[]
  rules: InventoryRule[]
  pieces: Piece[]
  excluded: string[]
}
type Context = BuffCalculationRuntimeInput['contextInput']
export type InventoryBridge = {
  source: () => { input: BuffCalculationRuntimeInput; sync: SyncDiscBuffs }
  apply: (assignments: DiscAssignment[]) => void
  token: string
}
function evaluate(
  input: BuffCalculationRuntimeInput,
  ctx: Context,
  flows: AffixFlow[],
  rules: InventoryRule[],
) {
  const panels = rules.map(({ index }) => {
    const id = ctx.teamSlots[index]!.agentId
    const external = ctx.activeSlotPanels?.[id]
    if (!external) throw Error('缺少已确认的局外面板')
    return { external, eventLines: [] as Reading['eventLines'] }
  })
  const damage = flows.map(({ hits, name }, i) => {
    const runtime = createBuffCalculationRuntime({
      ...input,
      contextInput: { ...ctx, hits },
      mainExternal: null,
      externalPanelPolicy: 'configured',
      sourceExtraGains: [],
    })
    let sum = 0
    for (const hit of hits) {
      const index =
        i === 0
          ? rules.findIndex(
              (r) =>
                ctx.teamSlots[r.index]?.agentId === hit.ownerAgentId &&
                r.limits.some((l) => l.eventId === hit.id),
            )
          : -1
      if (hit.count === 0) continue
      const value = index >= 0 ? runtime.getHitDetail(hit)?.evaluation : runtime.getHitNumbers(hit)
      if (!value || !Number.isFinite(value.total))
        throw Error('无法计算「' + name + '」中的' + hit.skill.name)
      if (index >= 0 && 'finalPanel' in value)
        panels[index]!.eventLines.push({
          eventId: hit.id,
          constraintPanel: value.finalPanel as PanelStats,
        })
      sum += value.total
    }
    return sum
  })
  return { damage, panels }
}
function evaluator({ input, sync, flows, rules }: InventoryTeamInput) {
  const original = input.contextInput
  for (const f of flows)
    if (f.problem || !f.hits.length) throw Error(f.problem || '「' + f.name + '」没有招式事件')
  if (!flows.length) throw Error('请先选择流程')
  const before = evaluate(input, original, flows, rules)
  const rate =
    flows.length > 1
      ? createFlowRater(
          flows.map(({ id, name, weight }, i) => ({ id, name, weight, baseline: before.damage[i]! })),
        )
      : null
  return (assignments: DiscAssignment[]) => {
    const next = buildDiscTeam(original, assignments, sync)
    const after = evaluate(input, next, flows, rules)
    const members = rules.map((r, i) => {
      const a = before.panels[i]!,
        b = after.panels[i]!
      return {
        index: r.index,
        comparison: compareAttributes(r.limits, a, b),
        warnings: attributeWarnings(a, b),
        before: a.external,
        after: b.external,
      }
    })
    const flowScore = rate?.(after.damage)
    return {
      assignments,
      members,
      baseline: before.damage[0]!,
      damage: after.damage[0]!,
      score: flowScore?.improvement ?? after.damage[0]!,
      flowScore,
      distance: members.reduce((sum, m) => sum + m.comparison.distance, 0),
    }
  }
}
type Result = ReturnType<ReturnType<typeof evaluator>>
function candidates({ rules, pieces, excluded, input }: InventoryTeamInput) {
  const { teamSlots, driveDiscs, agents } = input.contextInput
  const available = new Set(driveDiscs.map((d) => d.id))
  const blocked = new Set(excluded)
  const selected = new Set(rules.map((r) => r.index))
  if (!rules.length || selected.size !== rules.length) throw Error('请选择参与优化的角色')
  teamSlots.forEach((s, i) => {
    if (!selected.has(i)) for (const p of s.discBuild?.pieces ?? []) blocked.add(p.id)
  })
  const inventory = pieces
    .filter((p) => available.has(p.setId) && !blocked.has(p.id))
    .map((p) => ({ ...p, inventory: true as const }))
  return rules.flatMap((rule, m) => {
    const owner = teamSlots[rule.index]
    if (!owner?.agentId || owner.usesImportedPanel) throw Error('参与角色需先确认词条导入')
    if (rule.two && rule.two === rule.four) throw Error('指定四件套和两件套时请选择不同套装')
    const label = agents.find((a) => a.id === owner.agentId)?.name ?? owner.agentId
    if (rule.limits.some((l) => l.mode !== 'maintain' && !Number.isFinite(l.threshold)))
      throw Error(label + ' 的属性限值未填完整')
    return rule.positions.map(({ slot, fixed, mains, sub, element }) => {
      const old = owner.discBuild?.pieces.find((p) => p.slot === slot)
      const options: Piece[] = (fixed ? (old ? [old] : []) : inventory).filter(
        (p) =>
          p.slot === slot &&
          !blocked.has(p.id) &&
          available.has(p.setId) &&
          (!rule.rank || p.rank === rule.rank) &&
          (!rule.maxLevel || p.level === rankLevels[p.rank]) &&
          (!mains.length || mains.includes(p.main)) &&
          (!element || element === p.element) &&
          (!sub || p.subs.some((s) => s.key === sub)) &&
          (!rule.two || !rule.four || p.setId === rule.two || p.setId === rule.four),
      )
      if (!options.length)
        throw Error(label + ' ' + slot + ' 号位没有符合限制的盘，请检查库存、占用和固定位置')
      return { options, m, slot, old, fixed }
    })
  })
}

function enoughSets(pieces: Piece[], rule: InventoryRule, remaining = 0) {
  const need = (id: string, n: number) =>
    id ? Math.max(0, n - pieces.filter((p) => p.setId === id).length) : 0
  return need(rule.four, 4) + need(rule.two, 2) <= remaining
}
function rank(a: Result, b: Result) {
  return a.distance - b.distance || b.score - a.score
}

export async function solveInventory(
  request: InventoryTeamInput,
  signal: AbortSignal,
  progress: (count: number) => void = () => {},
  budget = 600,
) {
  const { rules } = request
  signal.throwIfAborted()
  const rows = candidates(request)
  const calculate = evaluator(request)
  const best: Result[] = []
  const seen = new Set<string>()
  let unknown = false
  let last = performance.now()
  async function checkpoint() {
    signal.throwIfAborted()
    if (performance.now() - last < 45) return
    progress(seen.size)
    await new Promise((resolve) => setTimeout(resolve, 0))
    signal.throwIfAborted()
    last = performance.now()
  }
  const sorted = rows.map((r, i) => ({ ...r, i })).sort((a, b) => a.options.length - b.options.length)
  // 预先统计每个位置还剩多少次凑套机会，不能指望后面的盘补齐已错过的套装。
  const capacity = sorted.map(({ m }, depth) => {
    const { four, two } = rules[m]!
    const remaining = sorted.slice(depth + 1).filter((row) => row.m === m)
    const possible = (id: string) =>
      remaining.filter((row) => row.options.some((p) => p.setId === id)).length
    return {
      four,
      two,
      fourNeeded: four ? 4 - possible(four) : 0,
      twoNeeded: two ? 2 - possible(two) : 0,
    }
  })
  function evaluateTeam(pieces: Piece[]) {
    const key = JSON.stringify(pieces.map((p) => p.id))
    if (seen.has(key)) return
    const assignments = rules.map(({ index }, i) => ({
      index,
      build: { individual: true, extraPairs: [], pieces: pieces.slice(i * 6, i * 6 + 6) },
    }))
    if (assignments.some(({ build }, i) => !enoughSets(build.pieces, rules[i]!))) return
    seen.add(key)
    const result = calculate(assignments)
    if (result.members.some((m) => m.comparison.rows.some((r) => r.unknown))) unknown = true
    best.push(result)
    best.sort(rank)
    if (best.length > 10) best.pop()
  }
  let seed = 749
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  // 先试完整枚举，限制树节点数量，避免互斥或套装条件导致长时间空转。
  function* lineups(pools: Piece[][], maxNodes: number) {
    const used = new Set<string>()
    const group = rules.map(() => [] as Piece[])
    const team: Piece[] = []
    let nodes = 0
    function* visit(depth: number): Generator<Piece[], boolean> {
      if (depth === sorted.length) {
        yield team.slice()
        return true
      }
      const { i, m } = sorted[depth]!
      const partial = group[m]!
      for (const p of pools[i]!) {
        if (++nodes > maxNodes) return false
        if (used.has(p.id)) continue
        partial.push(p)
        team[i] = p
        used.add(p.id)
        const { four, two, fourNeeded, twoNeeded } = capacity[depth]!
        if (
          partial.filter((p) => p.setId === four).length >= fourNeeded &&
          partial.filter((p) => p.setId === two).length >= twoNeeded &&
          enoughSets(partial, rules[m]!, 6 - partial.length) &&
          !(yield* visit(depth + 1))
        )
          return false
        partial.pop()
        used.delete(p.id)
      }
      return true
    }
    return yield* visit(0)
  }
  const pools = rows.map((row) => row.options)
  const sequence = lineups(pools, 40000)
  const small: Piece[][] = []
  let step = sequence.next()
  while (!step.done && small.length < budget) {
    small.push(step.value)
    step = sequence.next()
  }
  const exact = !!(step.done && step.value)
  if (exact) {
    for (const team of small) {
      await checkpoint()
      evaluateTeam(team)
    }
  } else {
    // 用不同的套装偏好、当前穿戴和不加偏好的抽样起步。所有分数均来自整队实算。
    const sets = rules.map((_, m) => [
      ...new Set(rows.slice(m * 6, m * 6 + 6).flatMap((r) => r.options.map((p) => p.setId))),
    ])
    const samples = Math.max(1, Math.floor(budget / 3))
    for (let round = 0; round < samples * 2 && seen.size < samples; round++) {
      await checkpoint()
      const focus = sets.map((list) => list[Math.floor(random() * list.length)])
      const variants = rows.map(({ options, m, old }) => {
        const rule = rules[m]!
        const parent =
          round % 4 === 2 && best.length ? best[Math.floor(random() * best.length)] : undefined
        const weighted = options.map((p) => {
          let weight = random()
          if (!round && old?.id === p.id) weight += 10
          if (p.setId === rule.four || p.setId === rule.two) weight += 1
          if (round % 3 === 1 && p.setId === focus[m]) weight += 1
          if (parent) {
            // 将实算后更接近属性目标的多套配装交叉组合，保留新盘探索机会。
            if (parent.assignments[m]!.build.pieces[p.slot - 1]?.id === p.id) weight += 0.8
          }
          if (round % 3 === 2) weight += p.level / 20
          return { p, weight }
        })
        return weighted.sort((a, b) => b.weight - a.weight).map((w) => w.p)
      })
      const first = lineups(variants, 2500).next()
      if (!first.done) evaluateTeam(first.value)
    }
    for (const team of small.slice(0, 10)) {
      if (seen.size >= budget) break
      await checkpoint()
      evaluateTeam(team)
    }
    // 在前排组合中同时尝试单盘替换与跨角色对调，队员之间不重复占用。
    const allowed = pools.map((pool) => new Map(pool.map((p) => [p.id, p])))
    for (let round = 0; round < budget * 8 && best.length && seen.size < budget; round++) {
      await checkpoint()
      const parent = best[round % 3 === 0 ? Math.floor(random() * best.length) : 0]!
      const team = parent.assignments.flatMap((a) => a.build.pieces)
      const i = Math.floor(random() * team.length)
      const pool = pools[i]!
      const other = team.filter((p, j) => j !== i && p.slot === team[i]!.slot)
      const pick = round % 3 === 1 && other.length ? other : pool
      const p = pick[Math.floor(random() * pick.length)]!
      const j = team.findIndex((t) => t.id === p.id)
      if (i === j || !allowed[i]!.has(p.id)) continue
      if (j >= 0) {
        const exchange = allowed[j]!.get(team[i]!.id)
        if (!exchange) continue
        team[j] = exchange
      }
      team[i] = allowed[i]!.get(p.id)!
      evaluateTeam(team)
    }
  }
  signal.throwIfAborted()
  progress(seen.size)
  return { exact, count: seen.size, unknown, results: best.filter((r) => !r.distance), nearest: best[0] }
}
