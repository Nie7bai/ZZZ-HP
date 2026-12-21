import assert from 'node:assert/strict'
import { eventFixture } from './_eventElementHarness.mjs'
import { makePanel, mindscapeWithEffects, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { resolveAffixSearchParams, solveOptimalAffixAllocation } from '../src/utils/affixOptimizer.ts'
import { unsatisfiedLoadoutReason } from '../src/utils/affixAttributeLimits.ts'
import { prepareFlowObjective } from '../src/utils/affixFlowObjective.ts'
import { clearAffixEvalCache, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { solveReallocation, solveTheoryLoadout, theoryContext, withTheoryMains } from '../src/utils/theoryLoadout.ts'

const pen = 'substat:pen'
const rate = 'substat:critRate'
const damage = 'substat:critDmg'
const mainRate = 'main:slot4:critRate'
const mainDamage = 'main:slot4:critDmg'
const otherMains = { 'main:slot5:penRate': 1, 'main:slot6:externalAtkPercent': 1 }
const entries = createGameAffixLibraryEntries().filter(e =>
  e.id in otherMains || [pen, rate, damage, mainRate, mainDamage].includes(e.id))
function disc(id, mods) {
  return { id, name: id, twoPieceMods: { ...createEmptyBuffStatModifiers(), ...mods },
    twoPieceEffects: [], fourPieceBuffs: mindscapeWithEffects([])[0] }
}
function fixture(critRate, critDmg, penetration, reduction, defense, lower, upper, minimumDamage) {
  const owner = testAgent('owner')
  Object.assign(owner.basePanel, { atk: 1439, critRate, critDmg })
  const effect = (id, stat, value) => createEmptyBuffEffect({ id, stat, value, enabledDefault: true, applyTarget: 'team' })
  // 第一次出手禁用减防，第二次保留。两次共用同一套配装。
  const { context: ctx } = eventFixture({ agents: [owner, testAgent('power')], damageType: 'normal',
    effects: [effect('penRate', 'penRate', penetration), effect('fixed', 'reduceDefense', reduction)],
    skillDefinition: { multiplierMode: 'fixed', baseMult: 850 }, enemyInput: { defense } })
  ctx.panelContext.driveDiscs = ctx.driveDiscs = [
    disc('暴击四', { critRate: 8 }), disc('穿透四', { penRate: 8 }), disc('穿透二', { penRate: 8 }),
    disc('暴击二', { critRate: 8 }), disc('暴伤二', { critDmg: 16 }),
  ]
  return { ctx, entries, maxTotalRolls: 16, extraCost: 1, searchPreset: 'fine',
    fourIds: ['暴击四', '穿透四'], twoIds: ['穿透二', '暴击二', '暴伤二'],
    attributeLimits: [{ key: 'critRate', mode: 'min', threshold: lower },
      { key: 'critRate', mode: 'max', threshold: upper }, { key: 'critDmg', mode: 'min', threshold: minimumDamage }],
    rollLimits: [{ entryId: pen, mode: 'max', count: 10 }, { entryId: rate, mode: 'min', count: 1 },
      { entryId: rate, mode: 'max', count: 8 }, { entryId: damage, mode: 'min', count: 1 },
      { entryId: damage, mode: 'max', count: 10 }] }
}

// 4、6 号位各占 1 档，剩余 14 档。手工列举含未用完的分配，不借用搜索、预筛或排序。
function enumerate(input) {
  clearAffixEvalCache()
  const [lower, upper, minimumDamage] = input.attributeLimits.map(rule => rule.threshold)
  const rows = []
  let count = 0
  for (const four of input.fourIds) for (const two of input.twoIds) for (const main of [mainRate, mainDamage]) {
    const pair = { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two }
    const plan = withTheoryMains(theoryContext(input.ctx, pair), { ...otherMains, [main]: 1 })
    for (let p = 0; p <= 10; p++) for (let c = 1; c <= 8; c++) for (let d = 1; d <= 10 && p + c + d <= 14; d++) {
      count++
      const value = evaluateAffixCounts(plan, { ...createEmptyAffixCounts(), pen: p, critRate: c, critDmg: d })
      const { critRate, critDmg } = value.external
      if (critRate < lower || critRate > upper || critDmg < minimumDamage) continue
      rows.push({ four, two, main, p, c, d, total: value.grandTotal })
    }
  }
  assert.equal(count, 4872)
  return rows.sort((a, b) => b.total - a.total || a.p + a.c + a.d - b.p - b.c - b.d)
}

async function check(input, expected) {
  clearAffixEvalCache()
  const result = await solveTheoryLoadout(input)
  assert.equal(result.truncated, false)
  assert.ok(result.comparison.passed)
  const { four, two, rolls, total, ctx, values } = result
  const actual = { four, two, main: rolls[mainRate] ? mainRate : mainDamage,
    p: rolls[pen] ?? 0, c: rolls[rate], d: rolls[damage], total }
  assert.equal(result.used, 2 + actual.p + actual.c + actual.d)
  clearAffixEvalCache()
  const replay = evaluateAffixCounts(ctx, values.counts, values.panelDeltas, values.valuePerCount, values.extraGains)
  assert.equal(replay.eventLines.reduce((sum, hit) => sum + hit.total, 0), total)
  assert.deepEqual(replay.external, result.panels.after)
  assert.deepEqual(actual, expected)
  return result
}

const reversal = fixture(58, 119, 46, 45, 950, 73, 98, 168)
const rows = enumerate(reversal)
assert.equal(rows.length, 1381)
assert.deepEqual(rows[0], { four: '穿透四', two: '暴伤二', main: mainRate, p: 0, c: 4, d: 10, total: 165663 })
const previous = rows.find(r => r.two === '穿透二')
assert.equal(previous.total, 165459)
assert.equal(rows.find(r => r.four === previous.four && r.two === '暴伤二' && r.main === previous.main &&
  r.p === previous.p && r.c === previous.c && r.d === previous.d).total, 163114)
const complete = await check(reversal, rows[0])
assert.equal(complete.exhaustive, true)
assert.equal(complete.searchStats.enumerated, 4872)
assert.equal(complete.searchStats.screened, 4872 - rows.length)
// 降低工作量上限，完整枚举放不下时仍要保留落后的暴伤套。
const bounded = await check({ ...reversal, maxWorkUnits: 1800 }, rows[0])
assert.equal(bounded.exhaustive, false)
assert.ok(bounded.searchStats.jointRefits + bounded.searchStats.jointRefinements > 0)

const boundary = fixture(72, 298, 53, 24, 1030, 85, 100, 305)
const alternatives = enumerate(boundary)
assert.equal(alternatives[0].p, 6)
for (const neighbor of [5, 7]) assert.ok(alternatives.find(r => r.p === neighbor).total < alternatives[0].total)
await check(boundary, alternatives[0])

// 7 套驱动盘的受控复现。沿用暴伤主属性时，换攻击套只有 88.4% 暴击率。
// 不能因它不提供双暴或穿透就直接淘汰。独立对照覆盖 42 对套装 × 6 组主属性 × 72 种副词条。
function attackSetCase() {
  const boosted = (id, mods, value) => ({
    ...disc(id, mods),
    fourPieceBuffs: mindscapeWithEffects([createEmptyBuffEffect({
      id: 'inCombatAtkPercent', stat: 'inCombatAtkPercent', value, enabledDefault: true, applyTarget: 'team',
    })])[0],
  })
  const owner = testAgent('owner')
  Object.assign(owner.basePanel, { atk: 1213, critRate: 62, critDmg: 156 })
  const { context: ctx } = eventFixture({
    agents: [owner, testAgent('power')], damageType: 'normal',
    effects: [createEmptyBuffEffect({ id: 'reduce', stat: 'reduceDefense', value: 21, enabledDefault: true, applyTarget: 'team' })],
    skillDefinition: { multiplierMode: 'fixed', baseMult: 850 }, enemyInput: { defense: 939 },
  })
  const sets = [disc('暴击', { critRate: 8 }), boosted('穿透', { penRate: 8 }, 15),
    boosted('攻击', { externalAtkPercent: 10 }, 25), boosted('电伤', { dmgBonus: 10 }, 28),
    disc('暴伤', { critDmg: 16 }), disc('防御一', { externalDefPercent: 16 }), disc('防御二', { externalDefPercent: 16 })]
  ctx.panelContext.driveDiscs = ctx.driveDiscs = sets
  const ids = sets.map(set => set.id)
  return { ...reversal, ctx, fourIds: ids, twoIds: ids,
    entries: [...entries, ...createGameAffixLibraryEntries().filter(e =>
      ['main:slot4:externalAtkPercent', 'main:slot5:dmgBonus'].includes(e.id))],
    rollLimits: [{ entryId: pen, mode: 'fixed', count: 3 }, { entryId: rate, mode: 'max', count: 11 },
      { entryId: damage, mode: 'max', count: 8 }],
    attributeLimits: [{ key: 'critRate', mode: 'min', threshold: 92 },
      { key: 'critRate', mode: 'max', threshold: 114 }, { key: 'critDmg', mode: 'min', threshold: 171 }] }
}
const attackCase = attackSetCase()
const electric = 'main:slot5:dmgBonus:电'
const attackPlan = withTheoryMains(theoryContext(attackCase.ctx, {
  fourPieceDriveDiscId: '电伤', twoPieceDriveDiscId: '攻击',
}), { ...otherMains, 'main:slot5:penRate': 0, [mainRate]: 1, [electric]: 1 })
const attackValue = evaluateAffixCounts(attackPlan, { ...createEmptyAffixCounts(), pen: 3, critRate: 4, critDmg: 7 })
assert.equal(attackValue.grandTotal, 181640)
const solved = await check(attackCase, { four: '电伤', two: '攻击', main: mainRate, p: 3, c: 4, d: 7, total: attackValue.grandTotal })
assert.equal(solved.rolls[electric], 1)
assert.equal(solved.exhaustive, false)

// 极小可行域与无解、出手数据未知和预算内搜索未找到必须能区分。
const small = { ...reversal, fourId: '穿透四', twoId: '暴伤二', maxTotalRolls: 6,
  searchPreset: undefined, ...resolveAffixSearchParams(reversal) }
const impossible = await solveTheoryLoadout({ ...small, attributeLimits: [{ key: 'critRate', mode: 'min', threshold: 200 }] })
assert.equal(impossible.comparison.passed, false)
assert.equal(impossible.searchStats.screened, impossible.searchStats.enumerated)
assert.match(unsatisfiedLoadoutReason(impossible), /已穷举/)
const uncertain = await solveTheoryLoadout({ ...small,
  attributeLimits: [{ key: 'critRate', eventId: '不存在的出手', mode: 'min', threshold: 70 }] })
assert.equal(uncertain.exhaustive, false)
assert.match(unsatisfiedLoadoutReason(uncertain), /数据不足/)
assert.match(unsatisfiedLoadoutReason({ truncated: true }), /搜索未完成/)
const controller = new AbortController()
await assert.rejects(solveTheoryLoadout({ ...small, attributeLimits: [] }, {
  signal: controller.signal, chunkSize: 1,
  onProgress(progress) {
    assert.equal(progress.phase, 'verify')
    assert.equal(progress.engineCalls + progress.cacheHits, 1)
    controller.abort()
  },
}), { name: 'AbortError' })

// 把两次受减防影响不同的出手作为两个独立流程。第一条出手参与约束，按两个流程的权重判优。
const objective = prepareFlowObjective(small.ctx, small.ctx.hits.map((hit, i) =>
  ({ id: hit.id, name: hit.id, weight: i ? 3 : 1, hits: [hit] })))
const weighted = { ...small, ...objective, attributeLimits: [{ key: 'critRate', mode: 'min', threshold: 60 },
  { key: 'critRate', eventId: small.ctx.hits[0].id, mode: 'min', threshold: 80 }] }
const multi = await solveTheoryLoadout(weighted)
assert.ok(multi.exhaustive && multi.comparison.passed)
let high = -Infinity
for (const main of [mainRate, mainDamage]) {
  const ctx = withTheoryMains(theoryContext(objective.ctx, multi.pair), { ...otherMains, [main]: 1 })
  for (let c = 1; c <= 3; c++) for (let d = 1; d + c <= 4; d++) for (let p = 0; p + c + d <= 4; p++) {
    const val = evaluateAffixCounts(ctx, { ...createEmptyAffixCounts(), pen: p, critRate: c, critDmg: d })
    // 本例没有局内暴击率增益，出手的暴击率等于局外。
    if (val.external.critRate >= 80) high = Math.max(high, objective.rateFlows(val).improvement)
  }
}
assert.equal(multi.flowScore.improvement, high)
assert.equal(multi.total, multi.flowScore.rows[0].damage)

// 固定装备时只枚举副词条。零上限、最低档数和未用满预算都必须计入。
const subs = { ...small, entries: entries.filter(e => e.group === '副词条'), attributeLimits: [],
  rollLimits: [{ entryId: pen, mode: 'max', count: 0 }, { entryId: rate, mode: 'min', count: 1 },
    { entryId: rate, mode: 'max', count: 2 }, { entryId: damage, mode: 'fixed', count: 2 }] }
const append = solveOptimalAffixAllocation(subs)
assert.equal(append.exhaustive, true)
assert.equal(append.expandedRoutes, 2)
assert.equal(append.usedRolls, 4)
const realloc = await solveReallocation(subs)
assert.equal(realloc.exhaustive, true)
// 现有 4、5、6 号位分别占用 1 档，6 档预算下只剩 1 暴击、2 暴伤一种分配。
assert.equal(realloc.fixedMainExtraCost, 3)
assert.equal(realloc.allocation.expandedRoutes, 1)
assert.equal(realloc.used, 6)
assert.equal(realloc.rolls[rate], 1)
assert.equal(realloc.rolls[damage], 2)
assert.equal(realloc.rolls[pen] ?? 0, 0)
for (const searchPreset of ['fast', 'balanced']) {
  const standard = await solveTheoryLoadout({ ...reversal, searchPreset, fourId: '穿透四', twoId: '暴伤二' })
  assert.equal(standard.exhaustive, false)
  assert.equal(standard.searchStats.jointRefits, 0)
}
// 零暴击率的手动面板。单档暴伤没有收益，穿透有收益，但不能在试算双暴组合前淘汰暴伤。
for (const critDmg of [50, 0]) {
  const effect = (id, stat, value) => createEmptyBuffEffect({ id, stat, value, enabledDefault: true, applyTarget: 'team' })
  const { context: ctx } = eventFixture({ damageType: 'normal',
    effects: [effect('fixed', 'reduceDefense', 16), effect('rate', 'penRate', critDmg ? 0 : 5)],
    panels: { owner: makePanel({ atk: 2439, critRate: 0, critDmg }), power: makePanel() },
    skillDefinition: { multiplierMode: 'fixed', baseMult: 850 }, enemyInput: { defense: 950 } })
  const evaluate = (p, c, d) => evaluateAffixCounts(ctx,
    { ...createEmptyAffixCounts(), pen: p, critRate: c, critDmg: d }).grandTotal
  assert.equal(evaluate(0, 0, 1), evaluate(0, 0, 0))
  let best = 0
  for (let p = 0; p <= 30; p++) for (let c = 0; c + p <= 30; c++) {
    for (let d = 0; d + c + p <= 30; d++) best = Math.max(best, evaluate(p, c, d))
  }
  clearAffixEvalCache()
  const allocation = solveOptimalAffixAllocation({ ctx, entries: subs.entries, maxTotalRolls: 30, searchPreset: 'fine' })
  assert.ok(!allocation.exhaustive && !allocation.truncated)
  assert.equal(allocation.totalDamage, best)
  assert.ok(allocation.rollsByEntryId[rate] && allocation.rollsByEntryId[damage])
}
console.log('通过：分段减防、穿透与双暴联合换装，精细档和独立穷举一致')
