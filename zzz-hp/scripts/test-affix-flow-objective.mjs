import assert from 'node:assert/strict'
import { eventFixture } from './_eventElementHarness.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { solveOptimalAffixAllocation } from '../src/utils/affixOptimizer.ts'
import { solveOptimalAffixAllocationAsync } from '../src/utils/affixOptimizer.ts'
import { prepareFlowObjective } from '../src/utils/affixFlowObjective.ts'

const f = eventFixture({ effects: [], damageType: 'normal',
  skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
const a = { id: 'A', name: '长流程', weight: 1, hits: [{ ...f.hits[0], count: 20, critMode: 'noCrit' }] }
const b = { id: 'B', name: '短流程', weight: 1, hits: [{ ...f.hits[0], count: 1, critMode: 'fullCrit' }] }
const ctx = { ...f.context, mainBaseExternalPanel: f.panels.owner, hits: a.hits }
const entries = ['atkFlat', 'critDmg'].map((id, i) => ({ id, label: id, group: '试算', target: 'panel:' + id,
  perRoll: i ? 40 : 100, cap: 1, rollCost: 1 }))
const input = { ctx, entries, maxTotalRolls: 1 }
const solve = (...flows) => solveOptimalAffixAllocation({ ...input, ...prepareFlowObjective(ctx, flows) })
const alone = solveOptimalAffixAllocation(input)
assert.deepEqual(solve(a).rollsByEntryId, alone.rollsByEntryId)
assert.equal(solve(a).totalDamage, alone.totalDamage)
const both = solve(a, b)
assert.equal(both.rollsByEntryId.critDmg, 1)
assert.equal(solve({ ...a, weight: 4 }, b).rollsByEntryId.atkFlat, 1)
assert.equal(solve(b, a).flowScore.improvement, both.flowScore.improvement)
assert.equal(both.flowScore.rows[0].damage, both.totalDamage)
assert.equal(f.hits[0].id, b.hits[0].id)
for (const flow of [a, b]) {
  const single = { ...ctx, hits: flow.hits }
  const row = both.flowScore.rows.find(r => r.id === flow.id)
  assert.equal(row.baseline, evaluateAffixCounts(single, createEmptyAffixCounts()).grandTotal)
  assert.equal(row.damage, evaluateAffixCounts(single, both.counts, both.panelDeltas, both.valuePerCount).grandTotal)
}
const joint = prepareFlowObjective(ctx, [a, b])
const game = await solveOptimalAffixAllocationAsync({ ...input, ...joint, groupCaps: { '6号位': 1 } })
assert.deepEqual(game.flowScore, both.flowScore)
const constrained = solveOptimalAffixAllocation({ ...input, ...joint,
  attributeLimits: [{ eventId: a.hits[0].id, key: 'atk', mode: 'min', threshold: 1100 }] })
assert.equal(constrained.rollsByEntryId.atkFlat, 1)
assert.equal(constrained.comparison.passed, true)
assert.throws(() => solve(a, { ...b, weight: 0 }), /权重/)
assert.throws(() => solve(a, { ...b, hits: [] }), /短流程.*没有招式/)
assert.throws(() => solve(a, { ...b, problem: '缺失技能' }), /短流程.*缺失技能/)
assert.throws(() => solve(a, { ...b, hits: [{ ...b.hits[0], count: 0 }] }), /短流程.*无法计算/)
const zero = eventFixture({ effects: [], damageType: 'normal', skillDefinition: { multiplierMode: 'fixed', baseMult: 0 } })
assert.throws(() => solve(a, { ...b, hits: zero.hits }), /短流程.*基准总伤/)
assert.throws(() => joint.rateFlows({ eventLines: [] }), /长流程.*无法计算/)
// 组外保留的零次出招不会产生伤害行。前、中、后均不得挤占下一套流程的索引。
for (const index of [0, 1, 2]) {
  const row = { skillId: 'event-skill', skillSource: 'custom', anomalyPowerAgentId: 'power', triggerAgentId: 'owner', ownerAgentId: 'owner', staggerPhase: 'normal' }
  const flow = [b.hits[0].id, 'r#0:y'].map(id => ({ ...row, id, count: 1, editorGroupId: 'g' }))
  flow.splice(index, 0, { ...row, id: 'unused', count: 0 })
  const { hits } = eventFixture({ effects: [], damageType: 'normal', flow,
    skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
  const mixed = { ...a, hits }
  const counts = createEmptyAffixCounts()
  for (const flows of [[mixed, b], [b, mixed]]) {
    const objective = prepareFlowObjective({ ...ctx, hits: flows[0].hits }, flows)
    const score = objective.rateFlows(evaluateAffixCounts(objective.ctx, counts))
    assert.deepEqual(score.rows.map(r => r.damage),
      flows.map(flow => evaluateAffixCounts({ ...ctx, hits: flow.hits }, counts).grandTotal))
    assert.deepEqual(objective.ctx.hits.slice(0, -1).map(h => h.count), [1, 1])
  }
  assert.equal(hits[index].count, 0)
}
console.log('PASS 单流程、联合选优、权重、同 ID、事件限制、独立复算和缺失事件')
