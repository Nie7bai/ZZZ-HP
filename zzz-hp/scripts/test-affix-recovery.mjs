import assert from 'node:assert/strict'
import { recoveryCase, crit, pen, rate, flame, physical } from './_affixRecoveryFixture.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { rollsToEvalInput } from '../src/utils/affixBenefitAnalysis.ts'
import { clearAffixEvalCache, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { prepareFlowObjective } from '../src/utils/affixFlowObjective.ts'
import { solveOptimalAffixAllocation as solve, solveOptimalAffixAllocationAsync } from '../src/utils/affixOptimizer.ts'
import { solveReallocation, solveTheoryLoadout } from '../src/utils/theoryLoadout.ts'
import { solveOptimalAffixAllocation as beam } from '../../zzz-hp-backend/scripts/affix-reference/beam-00910d36.ts'

function damage({ ctx, entries }, rolls) {
  const v = rollsToEvalInput(entries, rolls, createEmptyAffixCounts())
  return evaluateAffixCounts(ctx, v.counts, v.panelDeltas, v.valuePerCount, v.extraGains).grandTotal
}

// 独立遍历未花满预算的分配。同伤时比较实际占用，避免满预算穷举漏掉无效档。
function enumerate(input) {
  const rows = []
  function visit(i, rolls, used) {
    const e = input.entries[i]
    if (!e) {
      rows.push({ rolls, used, total: damage(input, rolls) })
      return
    }
    for (let n = 0; n <= e.cap && used + n * e.rollCost <= input.maxTotalRolls; n++) {
      visit(i + 1, n ? { ...rolls, [e.id]: n } : rolls, used + n * e.rollCost)
    }
  }
  visit(0, {}, 0)
  return rows.sort((a, b) => b.total - a.total || a.used - b.used)
}

const pure = recoveryCase()
const input = pure.fixed(flame)
const truth = enumerate(input)[0]
assert.deepEqual(truth, { rolls: { [crit]: 11 }, used: 11, total: 224498 })
assert.ok(damage(input, { [crit]: 10 }) < truth.total)
assert.equal(damage(input, { [crit]: 28 }), truth.total)
assert.equal(beam(input).usedRolls, truth.used)
for (const searchPreset of ['balanced', 'fine']) {
  const a = solve({ ...input, searchPreset })
  assert.deepEqual(a.rollsByEntryId, truth.rolls)
  assert.equal(a.totalDamage, truth.total)
  const b = await solveReallocation({ ...input, searchPreset, maxTotalRolls: 30, extraCost: 1 })
  const c = await solveTheoryLoadout({ ...pure.loadout, searchPreset })
  for (const result of [b, c]) {
    assert.equal(result.total, truth.total)
    assert.equal(result.used, 13)
    assert.equal(result.rolls[crit], 11)
    assert.equal(result.truncated, false)
  }
  assert.equal(c.rolls[flame], 1)
}
console.log('PASS 追加、重新分配、重建和历史 Beam 同伤时都只用 11 条暴击')

for (const [defense, highest, minPen] of [[180, 324918935, 16], [165, 327854500, 14]]) {
  const { loadout, fixed } = recoveryCase(defense)
  const all = []
  for (const fifth of [rate, flame, physical]) {
    const cfg = fixed(fifth)
    const rows = enumerate(cfg)
    assert.equal(rows.length, 435)
    all.push(...rows.map(r => ({ ...r, fifth })))
    for (const searchPreset of ['balanced', 'fine']) {
      const r = solve({ ...cfg, searchPreset })
      assert.equal(r.totalDamage, rows[0].total)
      assert.equal(r.usedRolls, rows[0].used)
      if (fifth === rate) assert.deepEqual(r.rollsByEntryId, { [pen]: minPen, [crit]: 11 })
    }
  }
  const best = all.sort((a, b) => b.total - a.total || a.used - b.used)[0]
  assert.deepEqual(best, { fifth: physical, rolls: { [pen]: 17, [crit]: 11 }, total: highest, used: 28 })
  for (const searchPreset of ['balanced', 'fine']) {
    const result = await solveTheoryLoadout({ ...loadout, searchPreset })
    assert.equal(result.total, best.total)
    assert.equal(result.used, best.used + 2)
    assert.equal(result.rolls[best.fifth], 1)
    assert.equal(result.rolls[pen], best.rolls[pen])
    assert.equal(result.rolls[crit], best.rolls[crit])
    assert.equal(result.truncated, false)
  }
}
console.log('PASS 两组主副属性联动分别与 1305 种合法分配穷举一致')

// 两轮预测分别偏向全堆暴击或穿透。只保留最终排名靠前的相似分配，均衡会在到达最优点前用尽精修轮数。
for (const [base, expected, fifth] of [[0, 36104824, flame], [100, 67666449, rate]]) {
  const { loadout, fixed } = recoveryCase(290, { base, extraCrit: 10, reduction: 0 })
  const highest = Math.max(...[flame, physical, rate].map(id => enumerate(fixed(id))[0].total))
  assert.equal(highest, expected)
  const r = await solveTheoryLoadout({ ...loadout, searchPreset: 'balanced' })
  assert.equal(r.total, highest)
  assert.equal(r.rolls[fifth], 1)
  assert.equal(r.rolls[pen], 14)
  assert.equal(r.rolls[crit], 14)
}
console.log('PASS 保留不同轮次实算优胜者，在均衡预设内找到中间分配')

// 副词条回收后的两条路线分别倾向 19 和 20 条穿透。两个位置的强势主属性正好相反。
{
  const { loadout, fixed } = recoveryCase(180, { base: 0, extraCrit: 25 })
  const at = (id, n) => damage(fixed(id), { [pen]: n, [crit]: 28 - n })
  assert.ok(at(physical, 19) > at(flame, 19))
  assert.ok(at(flame, 20) > at(physical, 19))
  const highest = Math.max(...[flame, physical, rate].map(id => enumerate(fixed(id))[0].total))
  assert.equal(highest, 43725354)
  for (const searchPreset of ['balanced', 'fine']) {
    const r = await solveTheoryLoadout({ ...loadout, searchPreset })
    assert.equal(r.total, highest)
    assert.equal(r.rolls[flame], 1)
    assert.equal(r.rolls[pen], 20)
    assert.equal(r.rolls[crit], 8)
  }
}

const custom = (id, target, perRoll, rollCost) => ({ id, label: id, target, group: '副词条', perRoll, rollCost, cap: 30 })
const attack = custom('paid', 'panel:atkFlat', 12, 2)
for (const e of [custom('percent', 'panel:penRate', 15, 1), custom('reduction', 'gain:reduceDefense', 20, 1)]) {
  for (const entries of [[e], [e, attack], [attack, e]]) {
    const cfg = { ctx: input.ctx, entries, maxTotalRolls: 21, fitRounds: 1, polishPasses: 0 }
    const best = enumerate(cfg)[0]
    const r = solve(cfg)
    assert.equal(r.usedRolls, best.used)
    assert.equal(r.totalDamage, best.total)
    assert.deepEqual(r.rollsByEntryId, best.rolls)
    if (entries.length > 1) assert.ok(r.rollsByEntryId.paid > 0)
  }
}
console.log('PASS 自定义局外穿透率、局内减防回收，转给双倍费用条目，顺序互换且禁用精修仍命中穷举')

// 一次转完会越过攻击上限。只试第一档和全额会漏掉中间合法的 4 档。
const capped = { ctx: input.ctx, entries: [custom('percent', 'panel:penRate', 15, 1), attack],
  maxTotalRolls: 21, fitRounds: 1, polishPasses: 0,
  attributeLimits: [{ key: 'atk', mode: 'max', threshold: 2266 + 4 * 12 }] }
const partial = solve(capped)
assert.equal(partial.comparison.passed, true)
assert.deepEqual(partial.rollsByEntryId, { percent: 7, paid: 4 })
assert.equal(partial.totalDamage, enumerate(capped).find(r => (r.rolls.paid ?? 0) <= 4).total)

const constrained = solve({ ...input, attributeLimits: [{ key: 'critRate', mode: 'min', threshold: 91 }] })
assert.equal(constrained.comparison.passed, true)
assert.equal(constrained.usedRolls, 15)
for (const mode of ['min', 'fixed']) {
  const rollLimits = [{ entryId: crit, mode, count: 14 }]
  const a = await solveOptimalAffixAllocationAsync({ ...input, rollLimits })
  assert.equal(a.usedRolls, 14)
  assert.equal(a.totalDamage, truth.total)
}
assert.equal(solve({ ...input, fixedRollsByEntryId: { [crit]: 13 } }).usedRolls, 13)
const { ctx } = input
const flows = prepareFlowObjective(ctx, [
  { id: 'a', name: '不暴击', hits: [{ ...ctx.hits[0], critMode: 'noCrit' }], weight: 4 },
  { id: 'b', name: '期望', hits: [ctx.hits[1]], weight: 1 },
])
const both = solve({ ...input, ...flows })
assert.equal(both.flowScore.rows[0].improvement, 0)
assert.ok(both.flowScore.rows[1].improvement > 0)
assert.equal(both.usedRolls, 11)
clearAffixEvalCache()
const cut = solve({ ...input, maxEngineCalls: 9 })
assert.equal(cut.truncated, true)
assert.ok(cut.engineCalls <= 9)
assert.equal(cut.totalDamage, damage(input, cut.rollsByEntryId))
console.log('PASS 固定档、数量下限、属性下限、多流程及预算截断均按实算处理')
