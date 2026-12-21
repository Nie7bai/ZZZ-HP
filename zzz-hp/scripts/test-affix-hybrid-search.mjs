import assert from 'node:assert/strict'
import { eventFixture } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { BUFFS_JSON, readJson } from './_paths.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { solveOptimalAffixAllocation } from '../src/utils/affixOptimizer.ts'
import { clearAffixEvalCache, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { solveTheoryLoadout, theoryContext, withTheoryMains } from '../src/utils/theoryLoadout.ts'

const subIds = ['substat:pen', 'substat:critRate', 'substat:critDmg']
const defaults = createGameAffixLibraryEntries()
const subs = defaults.filter(e => subIds.includes(e.id))
const amounts = rolls => subIds.map(id => rolls[id] ?? 0)
const score = (ctx, pen, critRate, critDmg) => evaluateAffixCounts(ctx, { ...createEmptyAffixCounts(), pen, critRate, critDmg })
const effect = (id, stat, value) => createEmptyBuffEffect({ id, stat, value, enabledDefault: true, applyTarget: 'team' })

function events(owner, penetration, reduction, defense, counts, panels) {
  // 真实事件行 A 禁用减防，B 启用。引擎边界用例另设第一段不暴击。
  const { context: ctx } = eventFixture({
    agents: [owner, testAgent('power')], damageType: 'normal', panels,
    effects: [effect('rate', 'penRate', penetration), effect('fixed', 'reduceDefense', reduction)],
    skillDefinition: { multiplierMode: 'fixed', baseMult: 850 }, enemyInput: { defense },
  })
  ctx.hits = ctx.hits.map((hit, i) => ({ ...hit, count: counts[i] }))
  return ctx
}

function replay(ctx, rolls, total) {
  clearAffixEvalCache()
  const value = score(ctx, ...amounts(rolls))
  assert.equal(value.grandTotal, total)
  assert.equal(value.eventLines.reduce((sum, line) => sum + line.total, 0), total)
  return value
}

const misses = []
for (const [critMode, critRate, critDmg, pen, red, defense, first, optimum, distribution] of [
  ['noCrit', 69, 99, 62, 71, 796, 7, 526193, [9, 6, 15]],
  ['expected', 69, 99, 62, 71, 796, 7, 906799, [0, 11, 19]],
  // 穿透档数已经正确，仍须在临界档内重新分配双暴。单纯加宽到 8 条路线也会漏掉。
  ['noCrit', 90, 109, 47, 70, 746, 8, 582854, [13, 1, 16]],
]) {
  const ctx = events(testAgent('owner'), pen, red, defense, [first, 3],
    { owner: makePanel({ atk: 2439, critRate, critDmg }), power: makePanel() })
  ctx.hits[0].critMode = critMode
  let best = 0, visited = 0
  for (let p = 0; p <= 30; p++) for (let c = 0; p + c <= 30; c++) for (let d = 0; p + c + d <= 30; d++) {
    best = Math.max(best, score(ctx, p, c, d).grandTotal)
    visited++
  }
  assert.equal(visited, 5456)
  assert.equal(best, optimum)
  clearAffixEvalCache()
  const request = { ctx, entries: subs, maxTotalRolls: 30, searchPreset: 'fine' }
  const result = solveOptimalAffixAllocation(request)
  assert.ok(result.phasesCompleted.includes('逐档搜索'))
  assert.ok(!result.exhaustive && !result.truncated)
  replay(ctx, result.rollsByEntryId, result.totalDamage)
  if (result.totalDamage !== best) misses.push({ critMode, actual: result.totalDamage, best })
  else assert.deepEqual(amounts(result.rollsByEntryId), distribution)

  if (critMode === 'noCrit' && first === 7) {
    const solve = options => {
      clearAffixEvalCache()
      return solveOptimalAffixAllocation({ ...request, ...options })
    }
    const off = solve({ beamWidth: 0 })
    assert.ok(!off.phasesCompleted.includes('逐档搜索'))
    const narrow = solve({ beamWidth: 1 })
    assert.equal(narrow.totalDamage, best)
    assert.ok(narrow.engineCalls > off.engineCalls && result.engineCalls > narrow.engineCalls)
    const limited = solve({ maxEngineCalls: off.engineCalls + 5 })
    assert.ok(limited.truncated && limited.totalDamage >= off.totalDamage)
    assert.equal(limited.engineCalls, off.engineCalls + 5)
    replay(ctx, limited.rollsByEntryId, limited.totalDamage)
    const bounded = solve({
      rollLimits: [{ entryId: subIds[0], mode: 'min', count: 5 }, { entryId: subIds[2], mode: 'max', count: 15 }],
      attributeLimits: [{ key: 'critRate', mode: 'min', threshold: 80 }, { key: 'critDmg', mode: 'min', threshold: 160 }],
    })
    assert.ok(bounded.comparison.passed && !bounded.truncated)
    assert.equal(bounded.totalDamage, best)
    assert.deepEqual(amounts(bounded.rollsByEntryId), distribution)
    const small = solve({ maxTotalRolls: 4 })
    assert.ok(small.exhaustive && !small.phasesCompleted.includes('逐档搜索'))
  }
}

const owner = testAgent('owner')
Object.assign(owner.basePanel, { atk: 1461, critRate: 53, critDmg: 155 })
const ctx = events(owner, 53, 39, 973, [5, 1])
const fourIds = ['SuitPufferElectro', 'hormone', 'SuitThunderMetal']
const twoIds = [...fourIds, 'woodpecker', 'SuitBranch&BladeSong']
ctx.panelContext.driveDiscs = ctx.driveDiscs = readJson(BUFFS_JSON).driveDiscs.filter(disc => twoIds.includes(disc.id))
assert.equal(ctx.driveDiscs.length, 5)
const fourth = ['main:slot4:externalAtkPercent', 'main:slot4:critRate', 'main:slot4:critDmg']
const fifth = ['main:slot5:penRate', 'main:slot5:dmgBonus']
const sixth = 'main:slot6:externalAtkPercent'
const input = {
  ctx, entries: defaults.filter(e => [...subIds, ...fourth, ...fifth, sixth].includes(e.id)),
  fourIds, twoIds, maxTotalRolls: 18, extraCost: 1, searchPreset: 'fine',
  rollLimits: subIds.map((entryId, i) => ({ entryId, mode: 'max', count: [13, 13, 14][i] })),
  attributeLimits: [{ key: 'critRate', mode: 'min', threshold: 74 },
    { key: 'critRate', mode: 'max', threshold: 110 }, { key: 'critDmg', mode: 'min', threshold: 197 }],
}

// 不用求解器的筛选、排序或约束判断。每种主属性组合占 2 档，保留所有没有花满预算的分配。
// 固定穿透不改变局外双暴，先核对双暴，再逐档枚举该组合的穿透。
const pairs = []
let best = 0
for (const four of fourIds) for (const two of twoIds) {
  if (four === two) continue
  const pair = { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two }
  pairs.push(pair)
  for (const main of fourth) for (const element of [fifth[0], fifth[1] + ':电']) {
    const plan = withTheoryMains(theoryContext(ctx, pair), { [main]: 1, [element]: 1, [sixth]: 1 })
    for (let c = 0; c <= 13; c++) for (let d = 0; d <= 14 && c + d <= 16; d++) {
      const { external, grandTotal } = score(plan, 0, c, d)
      if (external.critRate < 74 || external.critRate > 110 || external.critDmg < 197) continue
      best = Math.max(best, grandTotal)
      for (let p = 1; p <= 13 && p + c + d <= 16; p++) best = Math.max(best, score(plan, p, c, d).grandTotal)
    }
  }
}
assert.equal(best, 804754)
assert.equal(pairs.length, 12)
for (const initial of pairs) {
  clearAffixEvalCache()
  const result = await solveTheoryLoadout({ ...input, ctx: { ...ctx, driveDiscSelection: initial } })
  assert.ok(result.comparison.passed && !result.exhaustive && !result.truncated)
  assert.equal(result.used, 18)
  assert.ok(result.searchStats.beamChecks > 0)
  assert.ok(result.searchStats.jointRefits <= 4)
  const replayed = replay(result.ctx, result.rolls, result.total)
  assert.deepEqual(replayed.external, result.panels.after)
  if (result.total !== best) misses.push({ initial, actual: result.total, best })
  else {
    assert.equal(result.pair.fourPieceDriveDiscId, 'SuitThunderMetal')
    assert.equal(result.pair.twoPieceDriveDiscId, 'hormone')
    assert.equal(result.rolls[fourth[1]], 1)
    assert.deepEqual(amounts(result.rolls), [0, 7, 9])
  }
}
// 直接固定最优套装和主属性。检查重建只在胜出配装做一次补算，也能关闭或取消。
const locked = {
  ...input, fourId: 'SuitThunderMetal', twoId: 'hormone',
  entries: input.entries.filter(e => [...subIds, fourth[1], fifth[1], sixth].includes(e.id)),
  ctx: { ...ctx, driveDiscSelection: pairs[0] },
}
const without = await solveTheoryLoadout({ ...locked, beamWidth: 0 })
assert.equal(without.searchStats.beamChecks, 0)
assert.equal(without.total, best)
const aborted = new AbortController()
aborted.abort()
await assert.rejects(solveTheoryLoadout(locked, { signal: aborted.signal }), { name: 'AbortError' })

assert.deepEqual(misses, [], '精细档遗漏了已独立枚举并回算的最优分配')
console.log('PASS 穿透与双暴、期望暴击对照、12 种起始套装的换套与主属性联动')
