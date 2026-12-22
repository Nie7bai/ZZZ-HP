import { createEmptyAffixCounts } from '@/types/calculatorPanel'
import { evaluateAffixCounts, type OptimalEvalContext, type AffixCountsEvalResult } from './optimalAffixAlloc'
import type { ResolvedHit } from './resolvedHit'

export interface AffixFlow {
  id: string
  name: string
  hits: ResolvedHit[]
  weight: number
  problem?: string
}

interface FlowRange {
  name: string
  id: string
  weight: number
  start: number
  end: number
}

export interface FlowScore {
  improvement: number
  rows: { id: string; name: string; weight: number; baseline: number; damage: number; improvement: number }[]
}

function flowDamage(range: FlowRange, hits: ResolvedHit[], result: AffixCountsEvalResult) {
  let damage = 0
  for (let i = range.start; i < range.end; i++) {
    const line = result.eventLines[i]
    if (!line || line.eventId !== hits[i]!.id || !Number.isFinite(line.total)) {
      throw new Error(`「${range.name}」第 ${i - range.start + 1} 次出手无法计算，请检查招式和提供者。`)
    }
    damage += line.total
  }
  return damage
}

// 当前流程保留原事件 ID，其他流程按本次排序分配独立 ID，避免副本共用事件缓存。
export function prepareFlowObjective(ctx: OptimalEvalContext, flows: AffixFlow[]) {
  if (flows.length < 2) return { ctx }
  const hits: ResolvedHit[] = []
  const ids = new Set((ctx.hits ?? []).map(h => h.id))
  const ranges = flows.map(({ id, name, weight, hits: source, problem }, index) => {
    if (problem) throw new Error(`「${name}」${problem}`)
    if (!source.length) throw new Error(`「${name}」没有招式事件。`)
    if (!Number.isFinite(weight) || weight <= 0) throw new Error(`「${name}」的权重必须大于 0。`)
    const start = hits.length
    for (const hit of source) {
      if (hit.count === 0) continue
      if (!index) hits.push(hit)
      else {
        let key = JSON.stringify([id, hit.id, hits.length - start])
        while (ids.has(key)) key = '_' + key
        ids.add(key)
        hits.push({ ...hit, id: key })
      }
    }
    if (hits.length === start) throw new Error(`「${name}」没有正次数出招，无法计算。`)
    return { id, name, weight, start, end: hits.length }
  })
  const combined = { ...ctx, hits }
  const original = evaluateAffixCounts(combined, createEmptyAffixCounts())
  const reference = ranges.map(range => {
    const baseline = flowDamage(range, hits, original)
    return { ...range, baseline }
  })
  const rateDamage = createFlowRater(reference)
  function rateFlows(result: AffixCountsEvalResult): FlowScore {
    return rateDamage(reference.map(range => flowDamage(range, hits, result)))
  }
  return { ctx: combined, rateFlows }
}
export function createFlowRater(reference: {id:string;name:string;baseline:number;weight:number}[]) {
  for(const flow of reference) {
    if(!(flow.baseline>0)) throw Error('「'+flow.name+'」基准总伤必须大于 0，无法比较提升率。')
    if(!Number.isFinite(flow.weight)||flow.weight<=0) throw Error('「'+flow.name+'」的权重必须大于 0。')
  }
  const sum = reference.reduce((n, r) => n + r.weight, 0)
  if (!Number.isFinite(sum)) throw new Error('流程权重之和过大。')
  return (values:number[]):FlowScore=>{
    let improvement = 0
    const rows = reference.map((range,i) => {
      const { id, name, weight, baseline } = range
      const damage = values[i]!
      const gain = (damage / baseline - 1) * 100
      improvement += gain * (weight / sum)
      return { id, name, weight, baseline, damage, improvement: gain }
    })
    return { improvement, rows }
  }
}

export type RateFlows = (result: AffixCountsEvalResult) => FlowScore

export function flowObjectiveValue(score: FlowScore | undefined, damage: number) {
  return score ? (100 + score.improvement) * 100 : damage
}
