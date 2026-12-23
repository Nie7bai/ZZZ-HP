import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { loadVueSetupImports, mountVueSetup } from './_vueSetupHarness.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './_paths.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { analyzeBuffCoverage, simulateEffectRemoval } from '../src/utils/flowBuffAnalysis.ts'
import { effectRecipientNote } from '../src/utils/flowBuffTable.ts'
import { buildOptimalEvalContext, evaluateAffixCounts, projectEventEffectRecords } from '../src/utils/optimalAffixAlloc.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { activeSchemeSlots } from '../src/utils/skillFlowVariants.ts'
import { buildDamageCalcHistoryPack, importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'
import {
  buildDefaultBuffSelection, collectAllBuffEffects, createEmptyMultiSlotBuffSelection,
  mergeDefaultBuffSelectionIntoMulti,
} from '../src/utils/panelBuffCalc.ts'

const { driveDiscs } = JSON.parse(readFileSync(join(REPO_ROOT, 'zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json'), 'utf8'))
function evaluatePair(skillType, pairId, position, enabled = true, stored, discs = driveDiscs) {
  const fixture = eventFixture({ damageType: 'normal', effects: [],
    skillDefinition: { multiplierMode: 'fixed', baseMult: 100, skillTypes: [skillType].flat() } })
  const slot = {
    ...fixture.teamSlots[0], usesImportedPanel: false,
    fourPieceDriveDiscId: position === 'four' ? pairId : 'none',
    twoPieceDriveDiscId: position === 'first' ? pairId : 'SuitSoulRock',
    discBuild: { individual: false, extraPairs: position === 'second' ? [pairId] : [], pieces: [] },
  }
  const contextInput = { ...eventRuntimeInput(fixture).contextInput, driveDiscs: discs, teamSlots: [slot, fixture.teamSlots[1]] }
  contextInput.activeSlotPanels = { ...contextInput.activeSlotPanels,
    owner: computeExternalPanelFromTeamSlot({ ...contextInput, slot }) }
  const effects = collectAllBuffEffects(contextInput)
  const defaults = buildDefaultBuffSelection(effects)
  for (const { sourceKey, effect } of effects) {
    if (sourceKey.endsWith('-4set') || !enabled) defaults.enabledIds[effect.id] = false
  }
  const selections = structuredClone(stored?.multiSlotBuffSelection ?? createEmptyMultiSlotBuffSelection())
  if (stored) fixture.hits[0].buffOverride = activeSchemeSlots(stored)[0].flow[0].buffOverrides
  mergeDefaultBuffSelectionIntoMulti(selections, 0, effects, defaults)
  contextInput.slotBuffSelections = selections
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, { contextInput }))
  const [hit] = fixture.hits
  const details = runtime.getHitDetail(hit).evaluation
  const total = evaluateAffixCounts(buildOptimalEvalContext(contextInput), createEmptyAffixCounts()).grandTotal
  assert.equal(runtime.getHitNumbers(hit).total, details.total)
  assert.equal(total, fixture.hits.reduce((sum, item) => sum + runtime.getHitNumbers(item).total, 0))
  return { details, runtime, hit, total, effects, skill: fixture.skill }
}

function checkPair(...args) {
  const { details, total } = evaluatePair(...args)
  return [details.finalPanel.dmgBonus, total]
}

for (const position of ['second', 'first', 'four']) {
  assert.deepEqual(checkPair('basic', 'SuitDawnsBloom', position), [15, 4964], position)
  assert.deepEqual(checkPair('basic', 'SuitDawnsBloom', position, false), [0, 4316])
  assert.deepEqual(checkPair('basic', 'SuitShadow', position), [0, 4316])
  for (const type of ['dash', 'followUp']) assert.deepEqual(checkPair(type, 'SuitShadow', position), [15, 4964])
  assert.deepEqual(checkPair(['dash', 'followUp'], 'SuitShadow', position), [15, 4964], position)
  assert.deepEqual(checkPair(['dash', 'followUp'], 'SuitShadow', position, false), [0, 4316])
}

// 同一效果的两个命中条件共享一个开关，方案写出、导入、重新打开和换位置后保持一致。
const shadow = evaluatePair('dash', 'SuitShadow', 'first')
const [bonus] = shadow.effects.filter(item => item.effect.stat === 'skillDmgBonus')
assert.equal(bonus.effect.skillTargets.length, 2)
const id = bonus.effect.id
for (const [enabled, firstOnly, expected] of [[true, false, 4964], [true, true, 4640], [false, false, 4316]]) {
  const selection = createEmptyMultiSlotBuffSelection()
  selection.bySlot[0] = { ...structuredClone(selection.team), enabledIds: { [id]: enabled }, manualTouchedIds: { [id]: true } }
  const entry = { id: 's:/A', name: 'A', savedAt: 1, panelState: {}, multiSlotBuffSelection: selection,
    teamSlots: [{ agentId: 'owner', twoPieceDriveDiscId: 'SuitShadow', fourPieceDriveDiscId: 'none' }],
    slots: [{ prepared: [{ id: 'p', skillId: shadow.skill.id, skillSource: 'preset' }],
      flow: [{ id: 'r', ownerAgentId: 'owner', preparedId: 'p', count: 1,
        ...(firstOnly ? { buffOverrides: { disabledEffectIds: [id] } } : {}) }] }] }
  const factory = new IDBFactory()
  const open = () => createCalculatorStorage({ factory, databaseName: 'shadow' })
  const storage = open()
  const pack = buildDamageCalcHistoryPack({
    store: { schemes: { [entry.id]: entry }, dirs: {} }, currentSchemeId: entry.id, customSkills: [], customGroups: [],
  })
  const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), {
    storage, mode: 'merge', presetSkills: [{ ...shadow.skill, source: 'preset' }],
  })
  assert.deepEqual(result.errors, [])
  assert.equal(result.added, 1)
  storage.close()
  const reopened = open()
  const saved = Object.values((await reopened.readFullSnapshot()).store.schemes)[0]
  assert.equal(saved.multiSlotBuffSelection.bySlot[0].manualTouchedIds[id], true)
  for (const type of ['dash', 'followUp', ['dash', 'followUp']]) {
    for (const position of ['first', 'second', 'four']) {
      assert.equal(checkPair(type, 'SuitShadow', position, true, saved)[1], expected)
    }
  }
  reopened.close()
}

// 独立的两条效果显式声明共用一次加成，分析必须区分命中、重复和未命中。
const pairedDiscs = driveDiscs.map(disc => disc.id !== 'SuitShadow' ? disc : {
  ...disc,
  twoPieceEffectBlocks: disc.twoPieceEffectBlocks.map(block => ({
    ...block,
    effects: block.effects.flatMap(effect => effect.skillTargets.map(target => ({
      ...effect, id: target.skillType, skillTargets: [target], sharedApplicationId: 'attack-bonus',
    }))),
  })),
})
for (const position of ['first', 'second', 'four']) {
  const { runtime, hit, details } = evaluatePair(['dash', 'followUp'], 'SuitShadow', position, true, undefined, pairedDiscs)
  const signal = new AbortController().signal
  const scope = { single: true, lines: [{ hit, total: details.total }] }
  const report = await analyzeBuffCoverage(scope, runtime, signal)
  assert.equal(report.total, 2482)
  assert.equal(report.rows.length, 1, '同次冲刺与追加只统计实际采用的加成')
  const winner = report.rows[0].effectId
  const other = details.effectRecords.find(record => record.status === 'already-applied').effectId
  const summaries = projectEventEffectRecords(details.effectRecords)
  assert.equal(effectRecipientNote(summaries[winner], 0), '')
  assert.equal(effectRecipientNote(summaries[other], 0), '已命中，同一增益只计一次')
  const single = evaluatePair('followUp', 'SuitShadow', position, true, undefined, pairedDiscs)
  const missed = projectEventEffectRecords(single.details.effectRecords)[other]
  assert.equal(effectRecipientNote(missed, 0), '未命中生效条件')
  const remove = ids => simulateEffectRemoval(scope, runtime, ids, signal)
  assert.equal(await remove([other]), 2482)
  assert.equal(await remove([winner, other]), 2158)
  assert.equal(await remove([winner]), 2158, position + ' 移除该击唯一计入的加成')

  // 第二击仍可单独启用另一条。第一击的去重关系不能跨事件扩散。
  const second = { ...hit, id: 'other', buffOverride: { disabledEffectIds: [winner] } }
  const mixed = { single: false, lines: [...scope.lines, { hit: second, total: runtime.getHitNumbers(second).total }] }
  const before = JSON.stringify(mixed)
  const both = await analyzeBuffCoverage(mixed, runtime, signal)
  assert.equal(both.total, 4964)
  assert.equal(both.rows.length, 2)
  assert.equal(await simulateEffectRemoval(mixed, runtime, [winner], signal, both), 2158 + 2482)
  assert.equal(await simulateEffectRemoval(mixed, runtime, [other], signal, both), 2482 + 2158)
  assert.equal(await simulateEffectRemoval(mixed, runtime, [winner, other], signal, both), 4316)
  assert.equal(JSON.stringify(mixed), before)
}

// 点选列表中唯一的效果。试算只能复用这次分析的命中关系，不再逐击取详情。
{
  const { hit, details, runtime } = evaluatePair(['dash', 'followUp'], 'SuitShadow', 'first')
  const url = new URL('../src/components/calculator/FlowBuffAnalysis.vue', import.meta.url)
  let reads = 0
  const view = mountVueSetup(url, {
    imports: await loadVueSetupImports(url),
    props: {
      analysis: { slots: [], lines: [{ hit, total: details.total }] },
      runtime: {
        getHitDetail(item) { reads++; return runtime.getHitDetail(item) },
        getHitNumbers: item => runtime.getHitNumbers(item),
      },
    },
    expose: ['open', 'report', 'toggleSelection', 'without', 'pending', 'error'],
  })
  async function settle() {
    await nextTick()
    for (let i = 0; view.vm.pending && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(view.vm.pending, '')
    assert.equal(view.vm.error, '')
  }
  try {
    view.vm.open = true
    await settle()
    const [selected] = view.vm.report.rows
    view.vm.toggleSelection(selected.effectId)
    await settle()
    assert.equal(view.vm.without, 2158)
    assert.equal(reads, 1)
    view.vm.toggleSelection(selected.effectId)
    await settle()
    assert.equal(view.vm.without, undefined)
  } finally { view.unmount() }
}
