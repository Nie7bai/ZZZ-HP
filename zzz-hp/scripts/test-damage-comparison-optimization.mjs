import { createEmptySelfTeamBuffs, createEmptyWengineAdvancedStats } from '../src/utils/calculatorUi.ts'
import { extraGainFromLibraryEntry } from '../src/utils/affixLibrary.ts'
import assert from 'node:assert/strict'
import {
  createDefaultAffixDriveDiscMainStats, createEmptyAffixDriveDiscMainStats, createEmptyAffixCounts, normalizeAffixDriveDiscMainStats,
} from '../src/types/calculatorPanel.ts'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { buildDamageCalcHistoryPack, importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { bindVueFunctions } from './_vueSetupHarness.mjs'
import { restoreFifthElement } from '../src/utils/driveDiscBuild.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { calculateFixedDamageComparisonRowAsync } from '../src/utils/fixedDamageComparison.ts'
import {
  countFixedComparisonSolves, optimizeDamageComparisonRow,
  runFixedComparisonOptimizationTrial,
} from '../src/utils/damageComparisonOptimization.ts'

import { fixedSubstatRules, solveTheoryLoadout, solveReallocation } from '../src/utils/theoryLoadout.ts'
import { computeExternalPanelFromTeamSlot, restoreAffixPanelPrecision } from '../src/utils/affixPanelCalc.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { buildOptimalEvalContext } from '../src/utils/optimalAffixAlloc.ts'
const mains = createDefaultAffixDriveDiscMainStats()
const appendEntry = { id: 'test:attack', target: 'panel:atkFlat', label: '攻击', group: '副词条', perRoll: 10, rollCost: 1, cap: 0, enabledByDefault: true }
const knownGame = createGameAffixLibraryEntries().map(e => e.group === '副词条' ? { ...e, cap: 20 } : e)
const af = { extraCost: 1, startFrom: 'reallocate', budget: 30, entries: knownGame }
const plan = fixedSubstatRules(knownGame, 30, mains)
assert.equal(plan.fixedMainExtraCost, 3)
assert.equal(plan.availableRolls, 27)
assert.equal(plan.entries.find(entry => entry.id === 'substat:atkPercent').cap, 15)
assert.equal(plan.entries.find(entry => entry.id === 'substat:critDmg').cap, 15)
assert.throws(() => fixedSubstatRules(knownGame, 2, mains), /预算不足/)
const fixed2Piece = knownGame.find(entry => entry.group === '2件套')
assert.ok(fixed2Piece)
assert.deepEqual(fixedSubstatRules([appendEntry, fixed2Piece], 2).entries.map(entry => entry.id), [appendEntry.id])

function fixture(rowCount) {
  const prepared = [{ id: 'shared', skillId: 'event-skill', skillSource: 'custom' }]
  const rows = count => Array.from({length: rowCount}, (_, i) => ({
    id: `strike-${i}`, ownerAgentId: 'owner', preparedId: 'shared', count,
    critMode: 'expected', staggerPhase: i % 2 === 0 ? 'stagger' : 'normal',
  }))
  const flowA = { id: 'a', name: '流程甲', slots: [{ prepared, flow: rows(1) }, { prepared: [], flow: [] }] }
  const flowB = { id: 'b', name: '流程乙', slots: [{ prepared, flow: rows(2) }, { prepared: [], flow: [] }] }
  const f = eventFixture({ damageType: 'normal', prepared, flow: rows(1), effects: [],
    skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
  })
  const context = eventRuntimeInput(f).contextInput
  const inputs = {
    context, flows: [flowA, flowB], panelSources: {
      owner: { active: 'imported', importedPanel: f.panels.owner, affixDriveDiscMainStats: mains },
    },
    skills: { [f.skill.id]: f.skill },
  }
  return { inputs, f, flowA, flowB }
}
function equipped(count, stats = mains) {
  const { inputs } = fixture(count)
  const context = inputs.context
  context.driveDiscs = ['A', 'B', 'C'].map(id => ({
    id, name: id, twoPieceMods: { ...createEmptyBuffStatModifiers(), critDmg: id === 'B' ? 100 : 0 },
    twoPieceEffects: [], fourPieceBuffs: { effects: [] },
  }))
  const slot = context.teamSlots[0]
  Object.assign(slot, { fourPieceDriveDiscId: 'A', twoPieceDriveDiscId: 'C' })
  const source = { active: 'affixDerived', affixCounts: { ...createEmptyAffixCounts(), atkFlat: 4 }, affixDriveDiscMainStats: stats }
  source.affixDerivedPanel = computeExternalPanelFromTeamSlot({ ...context, slot, overrideAffix: source })
  inputs.panelSources.owner = source
  context.activeSlotPanels = { ...context.activeSlotPanels, owner: source.affixDerivedPanel }
  return inputs
}
const gear = equipped(3)
const config = { startFrom: 'append', entries: [appendEntry], budget: 2 }
const row = (rank = 0, flowId = 'a') => ({ id: String(rank), rank, wengineId: 'none', refine: 1, flowId })
const { inputs, f, flowA } = fixture(3)
{
  const partial = equipped(2)
  const slot = partial.flows[0].slots[0]
  slot.prepared.push({ id: 'lost', skillId: 'deleted', skillSource: 'custom' })
  slot.flow[1].preparedId = 'lost'
  await assert.rejects(optimizeDamageComparisonRow(partial, 0, row(), config, {
    signal: new AbortController().signal,
  }), /deleted/)
  const solve = budget => optimizeDamageComparisonRow(gear, 0, row(), { ...af, entries: [], budget }, {
    signal: new AbortController().signal,
  })
  await assert.rejects(solve(2), /预算不足/)
  assert.equal((await solve(3)).allocation.usedRolls, 0)
  await assert.rejects(solve(4), /副词条/)
}
const original = JSON.stringify(inputs)
const statuses = []
await runFixedComparisonOptimizationTrial(inputs, 0, [row(), row(1, 'b'), row(2)], {
  ...config, constraintFlowId: 'a',
  attributeLimits: [{ eventId: 'strike-0', key: 'atk', mode: 'min', threshold: 1 }],
}, { signal: new AbortController().signal, onResult: (_, value) => statuses.push(value instanceof Error ? value.message : 'ok') })
assert.deepEqual(statuses, ['ok', '约束来源不可用', 'ok'])
const ordinary = await optimizeDamageComparisonRow(inputs, 0, row(), config, { signal: new AbortController().signal })
assert.equal(ordinary.allocation.usedRolls, 2)
const checkHits = resolveFlow({ slots: flowA.slots, teamSlots: f.teamSlots, findSkill: () => f.skill }).hits
const knownPanel = { ...f.panels.owner, atk: f.panels.owner.atk + 20 }
const runtime = createBuffCalculationRuntime(eventRuntimeInput(f, { contextInput: { hits: checkHits }, mainExternal: knownPanel }))
assert.deepEqual(ordinary.analysis.lines.map(line => line.total), checkHits.map(hit => runtime.getHitNumbers(hit).total))
for (const startFrom of ['reallocate', 'rebuild']) {
  await assert.rejects(optimizeDamageComparisonRow(inputs, 0, row(), { ...config, startFrom }, { signal: new AbortController().signal }), /词条导入/)
}
const redo = await optimizeDamageComparisonRow(gear, 0, row(), { ...af, entries: [appendEntry], budget: 5 }, { signal: new AbortController().signal })
assert.equal(redo.allocation.usedRolls, 2)
await assert.rejects(optimizeDamageComparisonRow(gear, 0, row(), {
  ...af, entries: [appendEntry], budget: 5, attributeLimits: [{ key: 'atk', mode: 'maintain', threshold: '' }],
}, { signal: new AbortController().signal }), /未找到满足/)
const ctx = buildOptimalEvalContext({ ...gear.context, hits: checkHits, driveDiscMainStats: mains, slotExternalPanels: { 0: gear.panelSources.owner.affixDerivedPanel } })
for (const searchPreset of ['fast','balanced','fine','custom']) {
  const settings = { ...af, searchPreset, budget: 8, fourId: 'A', ...(searchPreset === 'custom' && { polishPasses: 0, fitRounds: 1 }) }
  for (const [startFrom, solve] of [['reallocate',solveReallocation],['rebuild',solveTheoryLoadout]]) {
    const expected = await solve({ ...settings, ctx, maxTotalRolls: settings.budget })
    const actual = await optimizeDamageComparisonRow(gear, 0, row(), { ...settings, startFrom }, { signal: new AbortController().signal })
    assert.deepEqual(actual.allocation.rollsByEntryId, expected.rolls)
    assert.equal(actual.analysis.total, expected.total)
    assert.equal(actual.allocation.usedRolls + actual.fixedMainExtraCost, expected.used)
    assert.equal(actual.allocation.truncated, expected.truncated)
  }
}
const swapped = structuredClone(gear)
swapped.context.wengines = [{ id: 'extra', refinementBuffs: [], baseAtk: 200, baseDef: 0, advancedStats: createEmptyWengineAdvancedStats() }]
for (const startFrom of ['append', 'reallocate', 'rebuild']) {
  const options = { ...af, startFrom, budget: 8, searchPreset: 'fast', fourId: 'A', twoId: 'C' }
  const sequence = Array.from({ length: 5 }, (_, i) => ({ ...row(), id: 'refine-' + i, wengineId: 'extra', refine: i+1 }))
  const totals = []
  await runFixedComparisonOptimizationTrial(swapped, 0, [row(), ...sequence], options, {
    signal: new AbortController().signal, onResult: (_, result) => {
      if (result instanceof Error) throw result
      for (const line of result.analysis.lines) assert.equal(result.detail(line.hit.id).evaluation.total, line.total)
      totals.push(result.analysis.total)
    },
  })
  assert.equal(totals.length, 6)
  assert.ok(totals[1] > totals[0])
}
const game = await optimizeDamageComparisonRow(gear, 0, row(), { ...af, budget: 8 }, { signal: new AbortController().signal })
assert.equal(game.fixedMainExtraCost, 3)
assert.ok(game.allocation.usedRolls <= 5)
const zeroRemaining = await optimizeDamageComparisonRow(gear, 0, row(), { ...af, budget: 3 }, { signal: new AbortController().signal })
assert.equal(zeroRemaining.allocation.usedRolls, 0, 'paying exactly the required cost permits the base loadout only')
const twoCrit = [{ entryId: 'substat:critRate', mode: 'fixed', count: 2 }]
for (const startFrom of ['append', 'reallocate', 'rebuild']) {
  const result = await optimizeDamageComparisonRow(gear, 0, row(), {
    ...af, startFrom, budget: 8, rollLimits: twoCrit,
  }, { signal: new AbortController().signal })
  assert.equal(result.allocation.rollsByEntryId['substat:critRate'], 2, startFrom)
  assert.ok(result.allocation.usedRolls + result.fixedMainExtraCost <= 8)
}
await assert.rejects(optimizeDamageComparisonRow(gear, 0, row(), { ...af, budget: 4, rollLimits: twoCrit },
  { signal: new AbortController().signal }), /预算/)
assert.equal(JSON.stringify(inputs), original, 'trial leaves original config untouched')
for (const stats of [createEmptyAffixDriveDiscMainStats(), { slot4MainStat: mains.slot4MainStat },
  ...Object.keys(mains).map(key => ({ ...mains, [key]: '' })), undefined]) {
  const candidate = equipped(1, stats ?? createEmptyAffixDriveDiscMainStats())
  if (!stats) delete candidate.panelSources.owner.affixDriveDiscMainStats
  const before = JSON.stringify(candidate)
  for (const startFrom of ['reallocate', 'rebuild']) {
    const result = await optimizeDamageComparisonRow(candidate, 0, row(), {
      ...af, startFrom, budget: 8, searchPreset: 'fast', fourId: 'A', twoId: 'C',
    }, { signal: new AbortController().signal })
    assert.ok(result.allocation)
    if (startFrom === 'reallocate') {
      assert.equal(result.fixedMainExtraCost, Object.values(stats ?? {}).filter(Boolean).length)
    }
  }
  assert.equal(JSON.stringify(candidate), before)
}
const noMains = { ...inputs, panelSources: {
  owner: { ...inputs.panelSources.owner, affixDriveDiscMainStats: undefined },
} }
await assert.rejects(optimizeDamageComparisonRow(noMains, 0, row(), af, {
  signal: new AbortController().signal,
}), /缺少当前生效的词条导入面板/)
assert.equal((await optimizeDamageComparisonRow(noMains, 0, row(), config, { signal: new AbortController().signal })).analysis.total, ordinary.analysis.total)
const fixedWithUnknownMains = await calculateFixedDamageComparisonRowAsync(noMains, 0, row(), new AbortController().signal)
assert.equal(fixedWithUnknownMains.analysis.total, (await calculateFixedDamageComparisonRowAsync(inputs, 0, row(), new AbortController().signal)).analysis.total,
  'non-optimized comparison can still use an imported panel without inferring drive-disc mains')
console.log('PASS 未选择的主属性不阻止试算、不占主副冲突预算，也不改动原配置')

const restoredPanels = {}
const { applySlotPanels } = bindVueFunctions(
  new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url), ['applySlotPanels'], {
    slotPanels: restoredPanels, normalizeAffixDriveDiscMainStats, createEmptyAffixCounts, restoreFifthElement,
    teamSlots: gear.context.teamSlots, agents: { value: gear.context.agents },
    wengines: { value: gear.context.wengines }, driveDiscs: { value: gear.context.driveDiscs }, restoreAffixPanelPrecision,
    fillPanelStatsDefaults: panel => panel, resetSchemeExcludedPanelFields: panel => panel,
  },
)
const { slot4MainStat, slot5MainStat } = mains
const slotPanels = {
  owner: { ...inputs.panelSources.owner, affixDriveDiscMainStats: { slot4MainStat, slot5MainStat } },
  other: { ...inputs.panelSources.owner, affixDriveDiscMainStats: { ...mains } },
  power: { ...inputs.panelSources.owner, affixDriveDiscMainStats: { slot5MainStat } },
}
const entry = {
  name: '空位', id: 'test', savedAt: 1, panelState: {}, slotPanels,
  teamSlots: gear.context.teamSlots, slots: gear.flows[0].slots,
}
const pack = buildDamageCalcHistoryPack({
  store: { schemes: { [entry.id]: entry }, dirs: {} }, currentSchemeId: entry.id,
  customSkills: Object.values(gear.skills), customGroups: [],
})
const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'partial-mains' })
const imported = await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), { storage, mode: 'merge' })
assert.deepEqual(imported.errors, [])
assert.equal(imported.added, 1)
storage.close()
const decoded = Object.values((await storage.readFullSnapshot()).store.schemes)[0]
storage.close()
const originalPanels = JSON.stringify(decoded.slotPanels)
applySlotPanels(decoded.slotPanels)
assert.equal(restoredPanels.owner.affixDriveDiscMainStats.slot6MainStat, '', 'restore must not invent an equipped main')
assert.deepEqual(JSON.parse(JSON.stringify(restoredPanels.other.affixDriveDiscMainStats)), mains)
assert.deepEqual(JSON.parse(JSON.stringify(restoredPanels.power.affixDriveDiscMainStats)), { ...createEmptyAffixDriveDiscMainStats(), slot5MainStat })
assert.equal(JSON.stringify(decoded.slotPanels), originalPanels, 'restoring the scheme does not mutate its stored source')
await assert.rejects(optimizeDamageComparisonRow({ ...inputs, panelSources: restoredPanels }, 0, row(), af, {
  signal: new AbortController().signal,
}), /缺少当前生效的词条导入面板/)
for (const [key, value, slot] of [
  ['slot4MainStat', 'energyRegen', 4], ['slot5MainStat', 'anomalyControl', 5], ['slot6MainStat', 'critRate', 6],
  ['slot6MainStat', 'unknown-stat', 6],
]) {
  const invalid = { ...inputs, panelSources: { owner: {
    ...inputs.panelSources.owner, affixDriveDiscMainStats: { ...mains, [key]: value },
  } } }
  for (const rules of [{ ...af, startFrom: 'rebuild' }, af]) {
    await assert.rejects(optimizeDamageComparisonRow(invalid, 0, row(), rules, {
      signal: new AbortController().signal,
      onProgress: () => assert.fail('a value from the wrong slot must be rejected before starting the solver'),
    }), new RegExp(slot + ' 号位'))
  }
}
console.log('PASS scheme restore preserves unknown mains, and wrong-slot mains never reach affix optimization')

const seven = Array.from({length:7}, (_, rank) => row(rank, rank === 6 ? 'b' : 'a'))
assert.equal(countFixedComparisonSolves(seven), 7)
const rowsResult = []
const cancelled = new AbortController()
const actual = await runFixedComparisonOptimizationTrial(inputs, 0, seven, config, { signal: cancelled.signal,
  onResult: (_row, result) => { rowsResult.push(result); cancelled.abort() },
})
assert.deepEqual(actual, { started: 1, completed: 1, stopped: true })
assert.ok(!(rowsResult[0] instanceof Error))
const interrupted = new AbortController()
let inFlight = 0
const wasInterrupted = await runFixedComparisonOptimizationTrial(equipped(18), 0, seven, { ...af, budget: 15 }, {
  signal: interrupted.signal, onProgress: () => { inFlight++; interrupted.abort() },
  onResult: () => { throw Error('aborted row must not be reported') },
})
assert.ok(inFlight > 0)
assert.deepEqual(wasInterrupted, { started: 1, completed: 0, stopped: true })
console.log('PASS fixed loadout optimizer: ordinary/append, reallocate, game fixed-main taxes, exact budget, independent per-event parity, cancellation')


const deliberatelyCut = await optimizeDamageComparisonRow(inputs, 0, row(), { ...config, maxWorkUnits: 1 }, {
  signal: new AbortController().signal,
})
assert.ok(deliberatelyCut.allocation.truncated)
assert.match(deliberatelyCut.panelNotice, /搜索未完成/)
const swapOnly = { ...inputs, context: { ...inputs.context, wengines: [{
  id: 'weapon-for-reallocation', name: '试算音擎', profession: '强攻', baseAtk: 500,
  advancedStats: createEmptyWengineAdvancedStats(), fixedBuffs: createEmptySelfTeamBuffs(), refinementBuffs: [],
}] } }
const swapRow = { ...row(), wengineId: 'weapon-for-reallocation' }
const blankGear = equipped(1, createEmptyAffixDriveDiscMainStats())
blankGear.context.wengines = swapOnly.context.wengines
delete blankGear.panelSources.owner.affixDriveDiscMainStats
assert.ok((await calculateFixedDamageComparisonRowAsync(blankGear, 0, swapRow, new AbortController().signal)).analysis)
assert.ok((await optimizeDamageComparisonRow(blankGear, 0, swapRow, config, { signal: new AbortController().signal })).allocation)
await assert.rejects(optimizeDamageComparisonRow(swapOnly, 0, swapRow, config, {
  signal: new AbortController().signal,
}), /缺少当前生效的词条/)
const rebuiltSource = { ...swapOnly, panelSources: { owner: {
  ...inputs.panelSources.owner, active: 'affixDerived', affixDerivedPanel: f.panels.owner,
  affixCounts: createEmptyAffixCounts(), affixDriveDiscMainStats: { ...mains, slot6MainStat: 'critRate' },
} } }
await assert.rejects(calculateFixedDamageComparisonRowAsync(rebuiltSource, 0, swapRow, new AbortController().signal), /6 号位.*无法换音擎/)
rebuiltSource.panelSources.owner.affixDriveDiscMainStats.slot6MainStat = mains.slot6MainStat
await assert.rejects(calculateFixedDamageComparisonRowAsync(rebuiltSource, 0, swapRow, new AbortController().signal),
  /已保存面板不一致/, '纠正主属性后仍要核对原始面板')
for (const startFrom of ['reallocate', 'rebuild', 'append']) {
  await assert.rejects(optimizeDamageComparisonRow(rebuiltSource, 0, swapRow, { ...config, startFrom, budget: 5 }, {
    signal: new AbortController().signal,
  }), /已保存面板不一致/)
}
const originalPanel = computeExternalPanelFromTeamSlot({ ...rebuiltSource.context,
  slot: rebuiltSource.context.teamSlots[0], overrideAffix: rebuiltSource.panelSources.owner })
rebuiltSource.panelSources.owner.affixDerivedPanel = originalPanel
rebuiltSource.context = { ...rebuiltSource.context, activeSlotPanels: { ...rebuiltSource.context.activeSlotPanels, owner: originalPanel } }
const correctedSwap = await calculateFixedDamageComparisonRowAsync(rebuiltSource, 0, swapRow, new AbortController().signal)
assert.ok(correctedSwap.analysis.total > 0, '原始配装、面板一致后允许换音擎')
const upgraded = await optimizeDamageComparisonRow(rebuiltSource, 0, swapRow, { ...config, budget: 5, startFrom: 'reallocate' }, {
  signal: new AbortController().signal,
})
assert.ok(upgraded.analysis.total > redo.analysis.total)
console.log('PASS truncation is visible and reallocation can rebuild a swapped weapon without inventing imported stats')

const sharedGainEntry = { ...appendEntry, id: 'collision', label: '独立攻击增益', target: 'gain:atk', perRoll: 100, cap: 1 }
const stableGain = extraGainFromLibraryEntry(sharedGainEntry, 1)
const teamInput = fixture(1)
const otherSkill = { ...teamInput.f.skill, id: 'teammate-strike', agentId: 'power' }
const teammatePanel = { ...teamInput.f.panels.power, atk: 3000 }
const teamFlow = {
  ...teamInput.flowA,
  slots: [teamInput.flowA.slots[0], {
    prepared: [{ id: 'mate', skillId: otherSkill.id, skillSource: 'custom' }],
    flow: [{ id: 'mate-event', preparedId: 'mate', ownerAgentId: 'power', count: 1, staggerPhase: 'stagger', critMode: 'expected' }],
  }],
  panelOverride: { mainExternal: teammatePanel, sourceExtraGains: [stableGain] },
}
const both = { ...teamInput.inputs, flows: [teamFlow], context: { ...teamInput.inputs.context, mainSlotIndex: 1 },
  skills: { ...teamInput.inputs.skills, [otherSkill.id]: otherSkill } }
const collisionTest = await optimizeDamageComparisonRow(both, 0, row(), {
  ...config, budget: 1, entries: [sharedGainEntry],
}, { signal: new AbortController().signal })
assert.deepEqual(collisionTest.allocation.rollsByEntryId, { collision: 1 })
const blockedCollision = await optimizeDamageComparisonRow(both, 0, row(), {
  ...config, budget: 1, entries: [sharedGainEntry], rollLimits: [{ entryId: 'collision', mode: 'fixed', count: 0 }],
}, { signal: new AbortController().signal })
assert.equal(blockedCollision.allocation.usedRolls, 0)
assert.ok(collisionTest.allocation.extraGains.every(gain => gain.id !== stableGain.id))
const teamHits = resolveFlow({ slots: teamFlow.slots, teamSlots: teamInput.f.teamSlots, findSkill: id => both.skills[id] }).hits
const independentTeam = createBuffCalculationRuntime(eventRuntimeInput(teamInput.f, {
  contextInput: { hits: teamHits, activeSlotPanels: { ...teamInput.f.panels, power: teammatePanel },
    extraGains: [{ ...stableGain, applySlot: 1 }] },
  sourceExtraGains: [extraGainFromLibraryEntry({ ...sharedGainEntry, id: 'independent-check' }, 1)],
}))
assert.deepEqual(collisionTest.analysis.lines.map(line => line.total), teamHits.map(hit => independentTeam.getHitNumbers(hit).total))
console.log('PASS retained teammate panel and gain remain independent when both use the same library entry')

if (process.argv.includes('--measure')) {
  const scenarios = [
    ['append', { ...config, entries: knownGame.filter(entry => entry.group === '副词条'), budget: 16 }],
    ['reallocate', { ...af, budget: 16 }], ['rebuild', { ...af, startFrom: 'rebuild', budget: 16 }],
  ]
  for (const count of [3, 24]) for (const [name, settings] of scenarios) {
    const trial = { inputs: equipped(count) }
    const start = performance.now()
    const measurements = []
    let tick = start
    const summary = await runFixedComparisonOptimizationTrial(trial.inputs, 0, seven, settings, {
      signal: new AbortController().signal, onResult: (_row, result) => {
        if (result instanceof Error) throw result
        measurements.push({ ms: Math.round(performance.now() - tick), truncated: result.allocation.truncated, engineCalls: result.allocation.engineCalls })
        tick = performance.now()
      },
    })
    console.log(JSON.stringify({ events: count, rules: name, budget: 16, summary, totalMs: Math.round(performance.now() - start), measurements }))
  }
}
