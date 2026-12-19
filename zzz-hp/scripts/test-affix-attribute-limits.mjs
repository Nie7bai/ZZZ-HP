import { compareAttributes, withConstraintEvents } from '../src/utils/affixAttributeLimits.ts'
import { solveOptimalAffixAllocationAsync } from '../src/utils/affixOptimizer.ts'
import assert from 'node:assert/strict'
import { eventFixture } from './_eventElementHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { solveOptimalAffixAllocation } from '../src/utils/affixOptimizer.ts'
import { evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'

const fixture = (mode) => {
  const f = eventFixture({ mode, damageType: 'normal', effects: [
    createEmptyBuffEffect({ id: 'fixed', stat: 'atk', value: 500, enabledDefault: true, applyTarget: 'team' }),
  ], skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
  return { ...f.context, mainBaseExternalPanel: { ...f.panels.owner, impact: 100 }, agentBase: { ...f.context.agentBase, impact: 100 } }
}
const ctx = fixture('ordinary')
const input = { ctx, entries: ['atk', 'impact'].map(id => ({ id, label: id, target: id === 'atk' ? 'panel:atkFlat' : 'panel:impact', perRoll: 20,
  cap: 2, group: 'test', rollCost: 1, enabledByDefault: true })), maxTotalRolls: 2,
  maxRetainedRoutes: 1, minRetainedRoutes: 1 }
const limit = { key: 'impact', mode: 'min', threshold: 140 }
const solve = (...attributeLimits) => solveOptimalAffixAllocation({ ...input, attributeLimits })
assert.equal(solve().rollsByEntryId.atk, 2)
assert.equal(solve(limit).rollsByEntryId.impact, 2)
assert.equal(solve({ ...limit, threshold: 120 }).rollsByEntryId.atk, 1)
assert.equal(solve({ ...limit, threshold: 141 }).comparison.passed, false)

const panel = impact => ({ external: { impact }, eventLines: [] })
const min = { ...limit, threshold: 0 }
assert.equal(compareAttributes([min], panel(undefined), panel(0)).passed, true)
assert.equal(compareAttributes([min], panel(0), panel(undefined)).passed, false)
assert.equal(compareAttributes([{ ...limit, mode: 'maintain' }], panel(undefined), panel(0)).passed, false)
assert.equal(solve({ key: 'atk', mode: 'max', threshold: 1020 }).rollsByEntryId.atk, 1)
const mains = input.entries.map((entry, i) => ({ ...entry, group: '6号位', cap: 1,
  id: i ? 'main:slot6:impact' : 'main:slot6:externalAtkPercent' }))
const game = { ...input, entries: mains, groupCaps: { '6号位': 1 } }
assert.equal((await solveOptimalAffixAllocationAsync(game)).rollsByEntryId[mains[0].id], 1)
const constrained = await solveOptimalAffixAllocationAsync({ ...game, attributeLimits: [{ ...limit, threshold: 120 }] })
assert.equal(constrained.comparison.passed, true)
assert.equal(constrained.rollsByEntryId[mains[1].id], 1)
const fixed = solveOptimalAffixAllocation({ ...input, fixedRollsByEntryId: { impact: 1 },
  attributeLimits: [{ ...limit, mode: 'maintain' }] })
assert.equal(fixed.comparison.rows[0].target, 100)
assert.equal(fixed.comparison.rows[0].after, 120)
for (const mode of ['ordinary', 'extra-team', 'extra-slot']) {
  const context = fixture(mode)
  const rules = context.hits.map(hit => ({ key: 'atk', mode: 'min', threshold: 1040, eventId: hit.id }))
  const run = (...attributeLimits) => solveOptimalAffixAllocation({ ...input, ctx: context, attributeLimits })
  const result = run(...rules)
  assert.deepEqual(result.comparison.rows.map(r => r.before), [1000, 1500], mode)
  assert.deepEqual(result.comparison.rows.map(r => r.after), [1040, 1540], mode)
  assert.equal(run(rules[1], limit).comparison.passed, true)
  assert.equal(run(...rules, limit).comparison.passed, false)
  assert.equal(run({ ...rules[0], eventId: 'missing' }).comparison.rows[0].unknown, true)
  const tracked = evaluateAffixCounts(withConstraintEvents(context, rules), createEmptyAffixCounts())
  assert.equal(tracked.eventLines[0].constraintPanel.atk, 1000)
  assert.equal(evaluateAffixCounts(context, createEmptyAffixCounts()).eventLines[0].constraintPanel, undefined)
}

const rollInput = { ...input, entries: input.entries.map(e => ({ ...e, group: '副词条', cap: 4 })), maxTotalRolls: 4 }
const quantity = (entryId, mode, count) => ({ entryId, mode, count })
const constrainedRolls = (...rollLimits) => solveOptimalAffixAllocation({ ...rollInput, rollLimits })
const unrestricted = constrainedRolls()
const lower = constrainedRolls(quantity('impact', 'min', 2))
assert.deepEqual(lower.rollsByEntryId, { impact: 2, atk: 2 }, '零伤害收益的保底也必须预留')
assert.equal(lower.baselineDamage, unrestricted.baselineDamage)
assert.deepEqual(lower.panels.before, unrestricted.panels.before)
assert.equal(constrainedRolls(quantity('atk', 'fixed', 0)).rollsByEntryId.atk ?? 0, 0)
assert.equal(constrainedRolls(quantity('atk', 'max', 1)).rollsByEntryId.atk, 1)
assert.equal(constrainedRolls(quantity('atk', 'min', 1), quantity('atk', 'max', 3)).rollsByEntryId.atk, 3)
const locked = await solveOptimalAffixAllocationAsync({ ...rollInput, attributeLimits: [limit],
  rollLimits: [quantity('atk', 'fixed', 2)] })
assert.equal(locked.comparison.passed, true)
assert.equal(locked.baselineDamage, unrestricted.baselineDamage)
assert.deepEqual(locked.rollsByEntryId, { atk: 2, impact: 2 })
const incompatible = constrainedRolls(quantity('atk', 'fixed', 1), quantity('impact', 'fixed', 0))
assert.equal(incompatible.usedRolls, 1, '可以不花完预算，不能突破上限')
assert.equal(incompatible.baselineDamage, unrestricted.baselineDamage)
for (const n of ['', -1, 1.5, NaN, 61]) assert.throws(() => constrainedRolls(quantity('atk', 'fixed', n)), /整数/)
assert.throws(() => constrainedRolls(quantity('missing', 'min', 1)), /词条库/)
assert.throws(() => constrainedRolls(quantity('atk', 'fixed', 5)), /上限/)
assert.throws(() => constrainedRolls(quantity('atk', 'min', 3), quantity('impact', 'fixed', 2)), /预算/)
assert.throws(() => constrainedRolls(quantity('atk', 'min', 3), quantity('atk', 'max', 2)), /冲突/)
console.log('PASS 词条数量 · 固定、上下限、零档、预算、原始基准与面板条件')
