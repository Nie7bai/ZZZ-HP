import assert from 'node:assert/strict'
import { eventFixture } from './_eventElementHarness.mjs'
import { makePanel, mindscapeWithEffects, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { rollsToEvalInput } from '../src/utils/affixBenefitAnalysis.ts'
import { prepareFlowObjective } from '../src/utils/affixFlowObjective.ts'
import { solveOptimalAffixAllocation } from '../src/utils/affixOptimizer.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { clearAffixEvalCache, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
function solveTheoryLoadout({ enabledIds, ...input }, options) {
  return solveSelected({ ...input, entries: input.entries.filter(e => !enabledIds || enabledIds.includes(e.id)) }, options)
}
import { solveTheoryLoadout as solveSelected, theoryContext, withTheoryMains } from '../src/utils/theoryLoadout.ts'

const entries = createGameAffixLibraryEntries()
const subs = entries.filter(e => e.group === '副词条')
const hold = { 'main:slot4:critDmg': 1, 'main:slot6:externalAtkPercent': 1 }
const bonus = 'main:slot5:dmgBonus'
const rate = 'main:slot5:penRate'
const flat = 'substat:pen'
const attack = 'substat:atkPercent'
const crit = 'substat:critRate'
const effect = (stat, value, id = stat) =>
  createEmptyBuffEffect({ id, stat, value, enabledDefault: true, applyTarget: 'team' })
const disc = (id, mods = {}, effects = []) => ({
  id, name: id, twoPieceMods: { ...createEmptyBuffStatModifiers(), ...mods },
  twoPieceEffects: [], fourPieceBuffs: mindscapeWithEffects(effects)[0],
})
function fixture(discs, effects) {
  clearAffixEvalCache()
  const owner = testAgent('owner')
  Object.assign(owner.basePanel, { atk: 1500, critRate: 55, critDmg: 114 })
  const { context } = eventFixture({
    agents: [owner, testAgent('power')], damageType: 'normal', effects,
    skillDefinition: { multiplierMode: 'fixed', baseMult: 1600 },
  })
  context.panelContext.driveDiscs = context.driveDiscs = discs
  return context
}

function evaluate(ctx, four, two, fifth, rolls) {
  const pair = { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two }
  const panel = withTheoryMains(theoryContext(ctx, pair), { ...hold, [fifth]: 1 })
  const values = rollsToEvalInput(subs, rolls, createEmptyAffixCounts())
  return evaluateAffixCounts(panel, values.counts, values.panelDeltas, values.valuePerCount, values.extraGains)
}

const common = { entries, extraCost: 1, searchPreset: 'fine', maxTotalRolls: 30 }
const gear = [disc('start'), disc('boost', {}, [effect('dmgBonus', 125)]),
  ...Array.from({ length: 8 }, (_, i) => disc('damage' + i, { dmgBonus: 10 })),
  disc('late', { penRate: 8 })]
const sets = {
  ...common, ctx: fixture(gear, []), enabledIds: [...Object.keys(hold), bonus, rate, crit],
  fourIds: ['start', 'boost'], twoIds: gear.slice(2).map(x => x.id),
}
// 初始 5 号位增伤时八个套装都排在穿透之前。换四件套和 5 号位后，名次反转。
const damage = (four, two, fifth) => evaluate(sets.ctx, four, two, fifth, { [crit]: 28 }).grandTotal
assert.ok(damage('start', 'damage0', bonus) > damage('start', 'late', bonus))
const setBest = Math.max(...sets.fourIds.flatMap(four => sets.twoIds.flatMap(two =>
  [bonus, rate].map(fifth => damage(four, two, fifth)))))
assert.equal(setBest, damage('boost', 'late', rate))
assert.ok(setBest > damage('boost', 'damage0', rate))
const setResult = await solveTheoryLoadout(sets)

// 同一套防御区反转场景必须把补算胜者带入报告和逐事件详情。
const { optimizeDamageComparisonRow } = await import('../src/utils/damageComparisonOptimization.ts')
const { computeExternalPanelFromTeamSlot } = await import('../src/utils/affixPanelCalc.ts')
const { createDefaultAffixDriveDiscMainStats } = await import('../src/types/calculatorPanel.ts')
const source = { active: 'affixDerived', affixCounts: createEmptyAffixCounts(), affixDriveDiscMainStats: createDefaultAffixDriveDiscMainStats() }
const original = sets.ctx.panelContext
const slot = original.teamSlots[0]
source.affixDerivedPanel = computeExternalPanelFromTeamSlot({ ...original, slot, overrideAffix: source })
const report = await optimizeDamageComparisonRow({
  context: { ...original, enemyInput: sets.ctx.enemyInput, activeSlotPanels: { ...original.activeSlotPanels, owner: source.affixDerivedPanel } },
  panelSources: { owner: source }, skills: { 'event-skill': sets.ctx.hits[0].skill },
  flows: [{ id: 'a', name: '交叉穿透', slots: [{
    prepared: [{ id: 'p', skillId: 'event-skill', skillSource: 'custom' }],
    flow: ['A', 'B'].map(id => ({ id, ownerAgentId: 'owner', skillId: 'event-skill', skillSource: 'custom', count: 1, staggerPhase: 'stagger', critMode: 'expected' })),
  }, { prepared: [], flow: [] }] }],
}, 0, { id: 'one', rank: slot.rank, refine: 1, flowId: 'a', wengineId: slot.wengineId }, {
  startFrom: 'rebuild', budget: 30, entries: entries.filter(e => sets.enabledIds.includes(e.id)),
  fourIds: sets.fourIds, twoIds: sets.twoIds, searchPreset: 'fine', extraCost: 1,
}, { signal: new AbortController().signal })
assert.equal(report.sets, 'boost / late')
assert.deepEqual(report.allocation.rollsByEntryId, setResult.rolls)
assert.equal(report.analysis.total, setBest)
assert.equal(report.detail('A').evaluation.total + report.detail('B').evaluation.total, setBest)

const boundaryGear = [disc('A'), disc('D', { dmgBonus: 10 }), disc('P', { penRate: 8 })]
const boundaryEffects = [effect('penRate', 48), effect('dmgBonus', 100), effect('atk', 3000)]
const boundary = {
  ...common, ctx: fixture(boundaryGear, boundaryEffects),
  enabledIds: [...Object.keys(hold), bonus, rate, flat, attack], fourId: 'A', twoIds: ['D', 'P'],
}
// 两个付费主属性留 28 档，攻击上限 25。独立遍历所有 104 种满预算分配。
function enumerate(ctx) {
  const all = []
  for (const two of ['D', 'P']) for (const fifth of [bonus, rate]) {
    for (let n = 3; n <= 28; n++) {
      const value = evaluate(ctx, 'A', two, fifth, { [flat]: n, [attack]: 28 - n })
      all.push({ two, fifth, n, total: value.grandTotal, value })
    }
  }
  return all.sort((a, b) => b.total - a.total)
}
const [best] = enumerate(boundary.ctx)
assert.deepEqual([best.two, best.fifth, best.n], ['P', rate, 21])
const boundaryResult = await solveTheoryLoadout(boundary)
assert.deepEqual({ set: setResult.total, flat: boundaryResult.total }, { set: setBest, flat: best.total })
assert.equal(setResult.two, 'late')
const controller = new AbortController()
await assert.rejects(solveTheoryLoadout({ ...sets, rateFlows(value) {
  if (value.grandTotal === setBest) controller.abort()
} }, { signal: controller.signal }), { name: 'AbortError' })
assert.equal(boundaryResult.rolls[flat], 21)
assert.equal(boundaryResult.rolls[attack], 7)
assert.equal(boundaryResult.used, 30)
assert.deepEqual(boundaryResult.panels.after, best.value.external)
assert.ok(boundaryResult.searchStats.defenseChecks > 0)
console.log('PASS 防御区套装重新比较和固定穿透临界点与实际事件穷举一致')

// 禁用穿透套或限制主属性后，补算不能把它们加回来。自定义套装由属性识别。
const restricted = await solveTheoryLoadout({ ...sets, twoIds: sets.twoIds.slice(0, -1),
  enabledIds: sets.enabledIds.filter(id => id !== rate) })
assert.equal(restricted.total, damage('boost', 'damage0', bonus))
assert.equal(restricted.rolls[rate], undefined)
const customSet = { id: 'custom:1', label: '实验套装', target: 'panel:penRate', group: '2件套', perRoll: 8 }
const replaced = await solveTheoryLoadout({ ...sets, twoIds: [...sets.twoIds.slice(0, -1), customSet.id],
  custom: [customSet] })
assert.equal(replaced.total, setBest)
assert.equal(replaced.two, customSet.label)
assert.equal(replaced.rolls[customSet.id], 1)
const locked = await solveTheoryLoadout({ ...boundary, twoId: 'D' })
assert.equal(locked.two, 'D')
assert.equal(locked.total, enumerate(boundary.ctx).find(x => x.two === 'D').total)
const limited = await solveTheoryLoadout({ ...boundary, attributeLimits: [{ key: 'pen', mode: 'max', threshold: 27 }] })
assert.equal(limited.comparison.passed, true)
assert.equal(limited.total, enumerate(boundary.ctx).find(x => x.n === 3).total)
assert.equal(limited.rolls[attack], 25)
assert.equal(limited.used, 30)
console.log('PASS 锁定、停用、自定义套装、主副冲突与属性约束')

// 夹具只对 A 行禁用 id=fixed 的减防。两行分属两个流程，权重变化后应选中不同分配。
const split = fixture(boundaryGear, [effect('penRate', 56), effect('dmgBonus', 100),
  effect('atk', 3800), effect('reduceDefense', 25, 'fixed')])
for (const [weight, two, n] of [[1, 'P', 10], [6, 'D', 16]]) {
  const objective = prepareFlowObjective(split, split.hits.map((hit, i) =>
    ({ id: hit.id, name: hit.id, weight: i ? weight : 1, hits: [hit] })))
  const ranked = enumerate(objective.ctx).map(row => ({ ...row, score: objective.rateFlows(row.value) }))
    .sort((a, b) => b.score.improvement - a.score.improvement)
  const winner = ranked[0]
  assert.deepEqual([winner.two, winner.n], [two, n])
  assert.ok(winner.value.eventLines[0].effectiveDefense > 0)
  assert.equal(winner.value.eventLines[1].effectiveDefense, 0)
  const solved = await solveTheoryLoadout({ ...boundary, ...objective })
  assert.equal(solved.two, two)
  assert.equal(solved.rolls[flat], n)
  assert.equal(solved.total, winner.value.eventLines[0].total)
  assert.deepEqual(solved.flowScore, winner.score)
}
console.log('PASS 两个流程按各自出手的减防临界点复算，权重、显示伤害与实际事件一致')

// 追加词条不换套装。每档 12 点的自定义穿透在两次出手中有不同的临界点。
const appendCtx = fixture(boundaryGear, [effect('penRate', 75), effect('reduceDefense', 65),
  effect('dmgBonus', 100), effect('atk', 3800), effect('reduceDefense', 25, 'fixed')])
appendCtx.mainBaseExternalPanel = makePanel({ atk: 1500, critRate: 55, critDmg: 114 })
const customPen = { ...subs.find(e => e.id === flat), id: 'custom:2', perRoll: 12 }
const append = { ctx: appendCtx, entries: [subs.find(e => e.id === attack), customPen],
  maxTotalRolls: 28, searchPreset: 'fine' }
const byFlat = Array.from({ length: 29 }, (_, n) => {
  const values = rollsToEvalInput(append.entries, { [customPen.id]: n, [attack]: 28 - n }, createEmptyAffixCounts())
  return evaluateAffixCounts(appendCtx, values.counts, values.panelDeltas, values.valuePerCount, values.extraGains).grandTotal
})
assert.equal(byFlat.indexOf(Math.max(...byFlat)), 6)
const added = solveOptimalAffixAllocation(append)
assert.equal(added.totalDamage, byFlat[6])
assert.equal(added.rollsByEntryId[customPen.id], 6)
const held = solveOptimalAffixAllocation({ ...append, fixedRollsByEntryId: { [customPen.id]: 9 } })
assert.equal(held.totalDamage, Math.max(...byFlat.slice(9)))
assert.ok(held.rollsByEntryId[customPen.id] >= 9)
clearAffixEvalCache()
const short = solveOptimalAffixAllocation({ ...append, maxEngineCalls: 2 })
assert.ok(short.engineCalls <= 2)
assert.ok(short.truncated)
console.log('PASS 追加自定义固定穿透、锁定档数与引擎预算')

// 两套空白套装。A 行为火，B 行为物理，夹具只在 A 行禁用 id=fixed 的增益。
const flame = bonus + ':火'
const physical = bonus + ':物理'
function elementalCase(effects, defense, fireCount, physicalCount) {
  const ctx = fixture([disc('A'), disc('D')], effects)
  ctx.enemyInput = { ...ctx.enemyInput, defense }
  ctx.hits = ctx.hits.map((hit, i) => ({ ...hit, elementOverride: i ? '物理' : '火', count: i ? physicalCount : fireCount }))
  return { ...common, ctx, searchPreset: 'balanced', fourId: 'A', twoId: 'D',
    enabledIds: [...Object.keys(hold), bonus, rate, flat, crit] }
}

// 固定两档主副冲突，余下 28 档在穿透和暴击率之间分配。独立遍历三种主属性的 87 种满预算配装。
function enumerateElemental(ctx) {
  return [flame, physical, rate].flatMap(fifth => Array.from({ length: 29 }, (_, n) => {
    const rolls = { [flat]: n, [crit]: 28 - n }
    const total = evaluate(ctx, 'A', 'D', fifth, rolls).grandTotal
    return { fifth, n, total }
  })).sort((a, b) => b.total - a.total)
}

for (const reduction of [[], [effect('reduceDefense', 20)], [effect('reduceDefense', 20, 'fixed')]]) {
  const input = elementalCase([effect('dmgBonus', 1200), ...reduction], 180, 20, 1)
  const screened = await solveTheoryLoadout(input)
  const all = await solveTheoryLoadout({ ...input, initialCandidateThreshold: 0 })
  const [winner] = enumerateElemental(input.ctx)
  assert.equal(screened.truncated, false)
  assert.equal(screened.searchStats.fifthCandidates, 2)
  assert.equal(screened.searchStats.fifthDeferrals, 1)
  assert.equal(all.searchStats.fifthDeferrals, 0)
  assert.equal(winner.fifth, rate)
  assert.equal(screened.rolls[winner.fifth], 1)
  assert.equal(screened.rolls[flat], winner.n)
  assert.equal(screened.total, winner.total)
  assert.deepEqual(screened.rolls, all.rolls)
  assert.ok(screened.searchStats.defenseChecks < all.searchStats.defenseChecks)
}
{
  // 原胜出配装没有变化时，精修后的换盘复核已覆盖它，不为同一个组合再付一次计算成本。
  const sample = elementalCase([effect('dmgBonus', 50), effect('reduceDefense', 20, 'fixed')], 953, 20, 1)
  const input = { ...sample, maxTotalRolls: 12 }
  const screened = await solveTheoryLoadout(input)
  const all = await solveTheoryLoadout({ ...input, initialCandidateThreshold: 0 })
  assert.equal(screened.searchStats.fifthDeferrals, 1)
  assert.equal(screened.rolls[flame], 1)
  assert.deepEqual(screened.rolls, all.rolls)
  assert.equal(screened.searchStats.defenseChecks, all.searchStats.defenseChecks)
}
{
  // 缩短拟合、关闭精修，单独验证穿透重分配后能找回首轮暂缓的火增伤。
  const input = elementalCase([effect('dmgBonus', 900), effect('reduceDefense', 50, 'fixed')], 85, 101, 100)
  const ranked = enumerateElemental(input.ctx)
  const damage = (fifth, n) => ranked.find(row => row.fifth === fifth && row.n === n).total
  assert.ok(damage(flame, 1) < damage(physical, 1))
  assert.ok(damage(flame, 9) > damage(physical, 9))
  assert.equal(ranked[0].fifth, flame)
  assert.equal(ranked[0].n, 9)
  const result = await solveTheoryLoadout({ ...input, initialCandidateThreshold: 1, fitRounds: 1, polishPasses: 0 })
  assert.equal(result.truncated, false)
  assert.equal(result.searchStats.fifthDeferrals, 1)
  assert.equal(result.rolls[flame], 1)
  assert.equal(result.rolls[flat], 9)
  assert.equal(result.total, ranked[0].total)
}
console.log('PASS 无减防、统一减防和分段减防共用元素收益门槛，穿透分配改变后可反超')
