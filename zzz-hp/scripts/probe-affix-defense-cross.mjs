import assert from 'node:assert/strict'
import { eventFixture } from './_eventElementHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { makePanel } from './_effectPipelineHarness.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { rollsToEvalInput } from '../src/utils/affixBenefitAnalysis.ts'
import { solveOptimalAffixAllocation } from '../src/utils/affixOptimizer.ts'
import { clearAffixEvalCache, evaluateAffixCountsWithCacheInfo } from '../src/utils/optimalAffixAlloc.ts'

// 离线小池对照。自定义增益档数只为隔离防御区，不代表实装副词条。
const entries = [
  ['panel:critRate', 2.4], ['panel:critDmg', 4.8], ['panel:penRate', 4],
  ['panel:pen', 18], ['gain:reduceDefense', 4], ['panel:ignoreDefense', 3],
].map(([target, perRoll]) => ({
  target, perRoll, id: target, label: target, group: 'probe', cap: 6, rollCost: 1, enabledByDefault: true,
}))
const budget = 6
const maxCalls = Number(process.argv[2] ?? 80)
assert.ok(Number.isInteger(maxCalls) && maxCalls >= 80)
const zero = entries.map(() => 0)
const allocations = []
function enumerate(row, left) {
  if (row.length === entries.length) {
    allocations.push(row)
    return
  }
  for (let i = 0; i <= left; i++) enumerate([...row, i], left - i)
}
enumerate([], budget)
const rolls = row => Object.fromEntries(entries.map((e, i) => [e.id, row[i]]))
function evaluate(ctx, row) {
  const x = rollsToEvalInput(entries, rolls(row), createEmptyAffixCounts())
  return evaluateAffixCountsWithCacheInfo(ctx, x.counts, x.panelDeltas, x.valuePerCount, x.extraGains)
}

// 以当前分配为中心，用真实流程的对数总伤拟合二次模型。边界处向可用的一侧取样。
function fit(center, price, defensePairs) {
  const base = Math.log(price(center))
  const axes = entries.map((entry, i) => {
    const a = center[i] >= 2 ? -2 : 2
    const b = center[i] < 2 ? 4 : center[i] <= entry.cap - 2 ? 2 : -4
    const sample = step => Math.log(price(center.with(i, center[i] + step))) - base
    const da = sample(a)
    const db = sample(b)
    const curvature = (db / b - da / a) / (b - a)
    return { step: a, delta: da, slope: da / a - curvature * a, curvature }
  })
  const pairs = [[0, 1]]
  if (defensePairs) {
    for (let i = 2; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        // 命破及防御已归零时两项单独和联合投入均无收益。
        if (axes[i].delta || axes[j].delta) pairs.push([i, j])
      }
    }
  }
  const terms = pairs.map(([i, j]) => {
    const a = axes[i], b = axes[j]
    const both = center.with(i, center[i] + a.step).with(j, center[j] + b.step)
    const coefficient = (Math.log(price(both)) - base - a.delta - b.delta) / (a.step * b.step)
    return { i, j, coefficient }
  })
  return row => {
    const d = row.map((n, i) => n - center[i])
    let score = base
    axes.forEach(({ slope, curvature }, i) => { score += d[i] * (slope + d[i] * curvature) })
    for (const { i, j, coefficient } of terms) score += coefficient * d[i] * d[j]
    return score
  }
}

function model(ctx, defensePairs) {
  let calls = 0
  const memo = new Map()
  function price(row) {
    const key = row.join(',')
    if (!memo.has(key)) {
      const { value, cacheHit } = evaluate(ctx, row)
      if (!cacheHit) calls++
      assert.ok(value.grandTotal > 0)
      memo.set(key, value.grandTotal)
    }
    return memo.get(key)
  }
  // 采样允许临时超过总档数。参与推荐的向量都来自合法分配表。
  let best = zero
  let damage = price(best)
  const consider = row => {
    if (calls >= maxCalls) return
    const total = price(row)
    if (total > damage) { best = row; damage = total }
  }
  let first
  for (let round = 0; round < 3; round++) {
    if (maxCalls - calls < (defensePairs ? 19 : 13) + 4) break
    const predict = fit(best, price, defensePairs)
    const ranked = allocations.map(row => ({ row, score: predict(row) })).sort((a, b) => b.score - a.score)
    const prev = best
    for (const { row } of ranked.slice(0, 4)) consider(row)
    first ??= damage
    if (prev === best) break
  }
  for (let pass = 0; pass < 12 && calls < maxCalls; pass++) {
    const prev = best
    for (const [i, n] of prev.entries()) {
      if (!n) continue
      for (let j = 0; j < entries.length; j++) {
        if (i !== j) consider(prev.with(i, n - 1).with(j, prev[j] + 1))
      }
    }
    if (prev === best) break
  }
  return { damage, first, calls, row: best }
}

function live(ctx) {
  const r = solveOptimalAffixAllocation({ ctx, entries, maxTotalRolls: budget, maxEngineCalls: maxCalls, enablePenRatePath: true })
  return { damage: r.totalDamage, calls: r.engineCalls, row: entries.map(e => r.rollsByEntryId[e.id] ?? 0) }
}

// 定量分离预测误差和最终漏解。只统计同时投了至少两种防御属性的组合。
function mixedError(truth, cross) {
  const predict = fit(zero, row => truth.get(row.join(',')), cross)
  const mixed = allocations.filter(row => row.slice(2).filter(Boolean).length >= 2)
  return mixed.reduce((sum, row) => sum + Math.abs(Math.exp(predict(row)) / truth.get(row.join(',')) - 1), 0) / mixed.length
}
console.log('每组合法组合数', allocations.length, '每路真算上限', maxCalls)
console.log('场景 方法 档数(双暴/穿透率/固定穿透/减防/无视) 真算次数 首轮或现有差距% 最终差距% 中位毫秒')
for (const [name, defense, penRate, pen, reduceDefense, damageType = 'normal'] of [
  ['常规', 953, 0, 0, 0], ['高穿透率', 953, 72, 30, 10], ['高减防', 953, 12, 30, 65],
  ['混合穿透', 953, 35, 220, 30], ['中防', 680, 15, 185, 35],
  ['低防', 300, 22, 72, 40], ['分行减防', 953, 48, 120, 25], ['临界', 953, 48, 120, 60], ['已穿满', 953, 48, 210, 60], ['命破', 953, 0, 0, 0, 'pierce'],
]) {
  const owner = makePanel({ critRate: 68, critDmg: 140, penRate, pen, reduceDefense })
  // 夹具仅在第一行禁用 id 为 fixed 的效果，第二行正常生效。
  const effects = name === '分行减防' ? [createEmptyBuffEffect({
    id: 'fixed', stat: 'reduceDefense', enabledDefault: true, applyTarget: 'team', value: 35,
  })] : []
  const { context } = eventFixture({ effects, damageType, enemyInput: { defense },
    skillDefinition: { multiplierMode: 'fixed', baseMult: 100 }, panels: { owner, power: makePanel() } })
  const ctx = { ...context, mainBaseExternalPanel: owner }
  clearAffixEvalCache()
  if (effects.length) {
    const { eventLines } = evaluate(ctx, zero).value
    assert.equal(eventLines.length, 2)
    assert.ok(eventLines[1].total > eventLines[0].total)
  }
  const truth = new Map(allocations.map(row => [row.join(','), evaluate(ctx, row).value.grandTotal]))
  const optimum = Math.max(...truth.values())
  assert.equal(truth.size, 924)
  const base = truth.get(zero.join(','))
  for (let i = 2; i < entries.length; i++) {
    const single = truth.get(zero.with(i, 1).join(','))
    if (name === '常规') assert.ok(single > base, entries[i].id)
    if (name === '命破' || name === '已穿满') assert.equal(single, base, entries[i].id)
  }
  assert.ok(optimum > 0)
  console.log(name, '混投平均相对误差%', ...[false, true].map(cross => (100 * mixedError(truth, cross)).toFixed(3)))
  const methods = [live, c => model(c, false), c => model(c, true)]
  const results = new Map()
  const times = methods.map(() => [])
  for (let run = 0; run <= 3; run++) {
    for (let k = 0; k < methods.length; k++) {
      const index = (run + k) % methods.length
      clearAffixEvalCache()
      const start = performance.now()
      const result = methods[index](ctx)
      const ms = performance.now() - start
      assert.ok(result.calls <= maxCalls, String(result.calls))
      assert.equal(result.damage, truth.get(result.row.join(',')))
      if (run) assert.deepEqual(result, results.get(index))
      else results.set(index, result)
      if (run) times[index].push(ms)
      if (run === 3) {
        const gap = x => ((1 - x / optimum) * 100).toFixed(3)
        console.log(name, ['现有', '二次', '二次+防御'][index], result.row.join(','), result.calls,
          gap(result.first ?? result.damage), gap(result.damage), times[index].sort((a,b) => a-b)[1].toFixed(1))
      }
    }
  }
}
