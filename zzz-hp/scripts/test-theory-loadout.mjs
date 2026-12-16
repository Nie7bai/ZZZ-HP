import { prepareFlowObjective } from '../src/utils/affixFlowObjective.ts'
import assert from 'node:assert/strict'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { evaluateAffixCounts, clearAffixEvalCache } from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { solveTheoryLoadout, theoryContext, withTheoryMains } from '../src/utils/theoryLoadout.ts'
import { eventFixture } from './_eventElementHarness.mjs'
import { mindscapeWithEffects } from './_effectPipelineHarness.mjs'

const discs = ['A', 'B', 'C'].map(id => ({
  id, name: id, twoPieceMods: { ...createEmptyBuffStatModifiers(), critDmg: id === 'B' ? 100 : 0 },
  twoPieceEffects: [], fourPieceBuffs: mindscapeWithEffects(id === 'C' ? [
    createEmptyBuffEffect({ id: 'large', stat: 'atk', value: 5000, enabledDefault: true, applyTarget: 'team' }),
  ] : [])[0],
}))
const { context: ctx } = eventFixture({ effects: [], damageType: 'normal',
  skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
ctx.panelContext.driveDiscs = ctx.driveDiscs = discs
const before = JSON.stringify(ctx.panelContext.teamSlots)
const entries = createGameAffixLibraryEntries()
const input = { ctx, entries, enabledIds: entries.map(e => e.id), extraCost: 1, maxTotalRolls: 12 }
const original = await solveTheoryLoadout(input)
assert.equal(original.four, 'C')
assert.equal(original.two, 'B')
assert.ok(original.used <= 12)
for (const slot of [4, 5, 6]) {
  assert.equal(original.rows.filter(r => r.entry.group === slot + '号位').length, 1)
}
assert.ok(!original.rows.some(r => r.entry.group === '2件套'))
assert.equal(JSON.stringify(ctx.panelContext.teamSlots), before)
const swapped = await solveTheoryLoadout({ ...input, fourId: 'B', twoId: 'C' })
assert.ok(swapped.total < original.total)
const custom = [{ id: 'custom:1', label: '假设攻击', group: '分析', target: 'gain:atk', perRoll: 4000, cap: 2, rollCost: 1 }]
const mixed = await solveTheoryLoadout({ ...input, fourId: 'C', twoId: 'B', custom, groupCaps: { 分析: 1 } })
assert.equal(mixed.rolls['custom:1'], 1)
assert.ok(mixed.total > original.total)
assert.ok(mixed.used <= 12)
await assert.rejects(solveTheoryLoadout({ ...input, fourId: 'C', twoId: 'C' }), /不同/)
const controller = new AbortController()
controller.abort()
await assert.rejects(solveTheoryLoadout(input, { signal: controller.signal }), { name: 'AbortError' })
clearAffixEvalCache()
const chosen = withTheoryMains(theoryContext(ctx, original.pair), original.rolls)
const counts = createEmptyAffixCounts()
for (const { entry, rolls } of original.rows) {
  if (entry.id.startsWith('substat:')) counts[entry.id.slice(8)] = rolls
}
assert.equal(evaluateAffixCounts(chosen, counts).grandTotal, original.total)
console.log('PASS 套装交叉选择、主属性、额外假设、原流程复算与中止')

const constrained = await solveTheoryLoadout({ ...input, attributeLimits: [
  { key: 'atk', mode: 'max', threshold: 4999, eventId: ctx.hits[0].id },
] })
assert.equal(constrained.comparison.passed, true)
assert.notEqual(constrained.four, 'C')
assert.ok(constrained.total < original.total)

const flowInputs = [1, 3].map(n => ({ id: String(n), name: String(n), weight: 1,
  hits: ctx.hits.map(hit => ({ ...hit, count: hit.count * n })) }))
const joint = await solveTheoryLoadout({ ...input, ...prepareFlowObjective(ctx, flowInputs) })
assert.equal(joint.four, 'C')
assert.equal(joint.two, 'B')
assert.equal(joint.total, joint.flowScore.rows[0].damage)
assert.equal(joint.flowScore.rows[1].damage, joint.total * 3)
assert.ok(Math.abs(joint.flowScore.improvement - joint.flowScore.rows[0].improvement) < 1e-8)
