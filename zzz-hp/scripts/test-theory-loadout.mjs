import { prepareFlowObjective } from '../src/utils/affixFlowObjective.ts'
import { analysisLibraryStorage, findDuplicateAnalysisEntry, resolveAnalysisLibrary } from '../src/utils/analysisLibrary.ts'
import { computeAffixBenefitTable, rollsToEvalInput } from '../src/utils/affixBenefitAnalysis.ts'
import { solveOptimalAffixAllocationAsync } from '../src/utils/affixOptimizer.ts'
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
assert.equal(original.total, 33582)
const shallow = await solveTheoryLoadout({ ...input, fitRounds: 1, polishPasses: 0,
  setRounds: 1, setTop: 1, setRefits: 1 })
assert.equal(shallow.searchStats.setRounds, 1)
assert.equal(shallow.searchStats.refits, 1)
assert.equal(shallow.searchStats.polishPasses, 0)
assert.equal(shallow.searchStats.maxFitRounds, 1)
assert.ok(original.searchStats.polishPasses > 0)
assert.ok(original.searchStats.refits > shallow.searchStats.refits)
assert.ok(original.searchStats.crossPairs > shallow.searchStats.crossPairs)
const expanded = await solveTheoryLoadout({ ...input, setRounds: 1, setTop: 3, setRefits: 1 })
assert.ok(expanded.searchStats.crossPairs > shallow.searchStats.crossPairs)
assert.equal(expanded.searchStats.refits, 1)
assert.equal(expanded.searchStats.setRounds, 1)
assert.ok(original.searchStats.setRounds > 1)
assert.ok(original.searchStats.maxFitRounds > 1)
const refitted = await solveTheoryLoadout({ ...input, setRounds: 1, setTop: 3, setRefits: 3 })
assert.equal(refitted.searchStats.refits, 3)
const restricted = await solveTheoryLoadout({ ...input, fourIds: ['B'], twoIds: ['A'],
  enabledIds: input.enabledIds.filter(id => !id.startsWith('main:slot4:') || id === 'main:slot4:critRate') })
assert.equal(restricted.four, 'B')
assert.equal(restricted.two, 'A')
assert.equal(restricted.rolls['main:slot4:critRate'], 1)
await assert.rejects(solveTheoryLoadout({ ...input, fourIds: [], fourId: 'B' }), /不同/)
await assert.rejects(solveTheoryLoadout({ ...input, enabledIds: input.enabledIds.filter(id => !id.startsWith('main:slot6:')) }), /6号位/)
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
const [game, study] = analysisLibraryStorage.initial().sets
assert.equal(study.name, '自定义')
const makeEntry = (id, group, target, perRoll) => ({
  id: 'custom:' + id, label: '测试' + id, group, target, perRoll, cap: 30, rollCost: 1, enabledByDefault: true,
})
const conditional = { ...makeEntry(9, '副词条', 'gain:atk', 10),
  skillTargets: [{ kind: 'skill', skillId: 'a' }, { kind: 'skill', skillId: 'b' }] }
const reordered = { ...conditional, id: '', skillTargets: [...conditional.skillTargets].reverse() }
assert.equal(findDuplicateAnalysisEntry(reordered, [conditional]), conditional)
assert.equal(findDuplicateAnalysisEntry({ ...reordered, skillTargets: [] }, [conditional]), undefined)
assert.equal(findDuplicateAnalysisEntry({ ...reordered, scope: ['skill'], skillTargets: [{ kind: 'skill', skillId: 'a' }] }, [conditional]), undefined)
assert.equal(findDuplicateAnalysisEntry(makeEntry(8, '4号位', 'panel:critRate', 24), []).id, 'main:slot4:critRate')
study.state.customEntries = [
  makeEntry(1, '副词条', 'gain:atk', 4000),
  makeEntry(2, '4号位', 'panel:critRate', 45),
  makeEntry(3, '2件套', 'gain:atk', 50000),
  makeEntry(4, '4件套', 'gain:atk', 60000),
]
study.state.enabledOverride = { 'substat:critRate': false, 'four:B': false, 'two:A': false }
const library = resolveAnalysisLibrary(study, discs)
assert.ok(!library.append.some(e => e.id === 'substat:critRate' || e.id.startsWith('main:')))
assert.deepEqual(library.sets.four.map(d => d.id), ['A', 'C', 'custom:4'])
assert.deepEqual(library.sets.two.map(d => d.id), ['B', 'C', 'custom:3'])
assert.ok(resolveAnalysisLibrary(game, discs).append.some(e => e.id === 'substat:critRate'))
const benefit = computeAffixBenefitTable({ ctx, baseCounts: createEmptyAffixCounts(), entries: library.benefits })
assert.ok(benefit.rows.some(row => row.entryId === 'custom:1'))
assert.ok(!benefit.rows.some(row => row.entryId === 'substat:critRate'))
const append = await solveOptimalAffixAllocationAsync({ ctx, entries: library.append, maxTotalRolls: 12 })
assert.equal(append.rollsByEntryId['custom:1'], 12)
assert.deepEqual(library.append.filter(e => e.id.startsWith('custom:')).map(e => e.id), ['custom:1'])
const studyInput = { ...input, entries: library.defaults, enabledIds: library.defaults.map(e => e.id),
  fourIds: library.sets.four.map(d => d.id), twoIds: library.sets.two.map(d => d.id), custom: library.custom }
const mixed = await solveTheoryLoadout(studyInput)
assert.equal(mixed.two, '测试3')
assert.equal(mixed.four, '测试4')
const locked = await solveTheoryLoadout({ ...studyInput, fourId: 'C', twoId: 'B' })
assert.ok(locked.total < mixed.total)
assert.equal(locked.rolls['custom:3'], undefined)
assert.equal(locked.rolls['custom:4'], undefined)
const onlyCustomMain = { ...studyInput, enabledIds: ['main:slot5:penRate', 'main:slot6:impact'],
  fourId: 'custom:4', twoId: 'custom:3' }
const paid = await solveTheoryLoadout({ ...onlyCustomMain, extraCost: 3 })
assert.equal(paid.rolls['custom:2'], 1)
assert.equal(paid.rolls['custom:1'], 9)
assert.equal(paid.used, 12)
assert.equal(paid.rows.filter(r => r.entry.group === '4号位').length, 1)
const expected = rollsToEvalInput(study.state.customEntries,
  { 'custom:1': 9, 'custom:2': 1, 'custom:3': 1, 'custom:4': 1 }, createEmptyAffixCounts())
const direct = evaluateAffixCounts(withTheoryMains(theoryContext(ctx, {
  fourPieceDriveDiscId: 'none', twoPieceDriveDiscId: 'none',
}), paid.rolls), expected.counts, expected.panelDeltas, expected.valuePerCount, expected.extraGains)
assert.equal(paid.total, direct.grandTotal)
const withoutSetOptions = await solveTheoryLoadout({ ...studyInput, fourId: 'C', twoId: 'B',
  custom: library.custom.filter(e => !e.group.endsWith('件套')) })
assert.equal(locked.total, withoutSetOptions.total)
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
