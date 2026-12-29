import { nextTick, ref } from 'vue'
import { bindVueFunctions } from './_vueSetupHarness.mjs'
import { resolveActivePanel } from '../src/utils/agentPanelSources.ts'
import { catalogNameConflictType, catalogExpectedFromSnapshot, createCatalogSchemeV4, readCatalogSnapshot } from '../src/utils/damageCalcCatalog.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { createEmptyAffixCounts, resetSchemeExcludedPanelFields } from '../src/types/calculatorPanel.ts'
import { prepareFlowObjective } from '../src/utils/affixFlowObjective.ts'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'
import { flattenEffectBlocks, normalizeBuffEffectBlocks } from '../src/utils/buffEffect.ts'
import { createCalculatorStorage, CalculatorV4WriteRejectedError, StorageVersionConflictError } from '../src/utils/calculatorStorage.ts'
import { normalizeSelfTeamBuffs, normalizeTwoPieceMods } from '../src/utils/calculatorUi.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { buildOptimalEvalContext, clearAffixEvalCache, evaluateAffixCounts, evaluateAffixCountsWithCacheInfo } from '../src/utils/optimalAffixAlloc.ts'
import {
  buildDefaultBuffSelection, collectAllBuffEffects, createEmptyMultiSlotBuffSelection,
  mergeDefaultBuffSelectionIntoMulti, setBuffEffectEnabled, setBuffEffectStacks,
} from '../src/utils/panelBuffCalc.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { activeSchemeSlots, normalizeSingleFlow, normalizeFlowVariantArchive } from '../src/utils/skillFlowVariants.ts'
import { buildTheoryEquipment } from '../src/utils/theoryEquipment.ts'
import { theoryModeNames, solveTheoryLoadout, theoryContext, withTheoryMains } from '../src/utils/theoryLoadout.ts'
import { testAgent } from './_effectPipelineHarness.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { BUFFS_JSON, readJson } from './_paths.mjs'

const driveDiscs = readJson(BUFFS_JSON).driveDiscs
  .filter(disc => ['SuitSwingJazz', 'hormone', 'woodpecker'].includes(disc.id))
  .map(disc => {
    const twoPieceEffectBlocks = normalizeBuffEffectBlocks(disc.twoPieceEffectBlocks)
    return {
      ...disc, twoPieceEffectBlocks, twoPieceEffects: flattenEffectBlocks(twoPieceEffectBlocks),
      twoPieceMods: normalizeTwoPieceMods(disc.twoPieceMods),
      fourPieceBuffs: normalizeSelfTeamBuffs(disc.fourPieceBuffs),
    }
  })
const fixture = eventFixture({
  agents: [testAgent('owner')], damageType: 'normal', effects: [],
  skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
})
const hormone = { fourPieceDriveDiscId: 'hormone', twoPieceDriveDiscId: 'woodpecker' }
const woodpecker = { fourPieceDriveDiscId: 'woodpecker', twoPieceDriveDiscId: 'hormone' }
const jazz = { ...hormone, fourPieceDriveDiscId: 'SuitSwingJazz' }
const mains = { slot4MainStat: 'externalAtkPercent', slot5MainStat: 'dmgBonus', slot6MainStat: 'externalAtkPercent' }
const rolls = { 'main:slot4:externalAtkPercent': 1, 'main:slot5:dmgBonus:电': 1, 'main:slot6:externalAtkPercent': 1 }
const counts = { ...createEmptyAffixCounts(), atkPercent: 1 }
const eventId = fixture.hits[0].id

function contextInput(pair, slotBuffSelections) {
  return eventRuntimeInput(fixture, { contextInput: {
    driveDiscs, teamSlots: [{ ...fixture.teamSlots[0], ...pair }],
    activeSlotPanels: undefined, slotBuffSelections,
  } }).contextInput
}

function attackEffect(pair) {
  return collectAllBuffEffects(contextInput(pair)).find(item => item.effect.stat === 'inCombatAtkPercent').effect
}

function choose(pair, enabled) {
  const selection = createEmptyMultiSlotBuffSelection()
  const effect = attackEffect(pair)
  setBuffEffectEnabled(selection, 0, effect.id, effect.applyTarget, enabled)
  return selection
}

// 独立穿戴后用角色自己的词条生成局外面板，再按正式流程结算，不沿用求解器的候选上下文。
function equipped(pair, selection, hits = fixture.hits) {
  const input = contextInput(pair, selection)
  const owner = computeExternalPanelFromTeamSlot({
    ...input, slot: input.teamSlots[0], overrideAffix: { affixDriveDiscMainStats: mains, affixCounts: counts },
  })
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, {
    contextInput: { ...input, driveDiscMainStats: mains, activeSlotPanels: { owner }, hits },
  }))
  const atk = runtime.getHitDetail(hits[0]).evaluation.finalPanel.atk
  const total = hits.reduce((sum, hit) => sum + runtime.getHitNumbers(hit).total, 0)
  return { atk, total }
}

function score(pair, selection) {
  const original = buildOptimalEvalContext(contextInput(jazz, selection))
  const candidate = withTheoryMains(theoryContext(original, pair), rolls)
  const result = evaluateAffixCounts({ ...candidate, constraintEventIds: [eventId] }, counts)
  return { atk: result.eventLines[0].constraintPanel.atk, total: result.grandTotal }
}

function search(selection, mode, threshold) {
  return solveTheoryLoadout({
    ctx: buildOptimalEvalContext(contextInput(jazz, selection)), entries: createGameAffixLibraryEntries(),
    fourId: 'hormone', twoId: 'woodpecker', maxTotalRolls: 3, extraCost: 1,
    attributeLimits: [{ key: 'atk', eventId, mode, threshold }],
  })
}

await test('激素朋克四件开启时，换套试算、满足攻击下限的搜索和正式结算一致', async () => {
  const selection = choose(hormone, true)
  const expected = equipped(hormone, selection)
  assert.deepEqual(expected, { atk: 4720, total: 11880 })
  assert.deepEqual(score(hormone, selection), expected)
  const found = await search(selection, 'min', 4500)
  assert.deepEqual([found.comparison.passed, found.comparison.rows[0].after, found.total], [true, expected.atk, expected.total])
})

await test('摇摆爵士换成手动关闭四件效果的激素朋克，固定候选与正式结算一致', () => {
  const selection = choose(hormone, false)
  const expected = equipped(hormone, selection)
  assert.deepEqual(expected, { atk: 3776, total: 9504 })
  assert.deepEqual(score(hormone, selection), expected)
})

await test('搜索不能靠已关闭的激素朋克四件效果通过事件攻击下限', async () => {
  const found = await search(choose(hormone, false), 'min', 4500)
  const { passed, rows: [limit] } = found.comparison
  assert.equal(limit.unknown, false)
  assert.equal(passed, false, JSON.stringify({ atk: limit.after, total: found.total, threshold: limit.threshold }))
})

await test('啄木鸟电音与激素朋克的四件效果在库中同号，手动关闭只影响原套装', () => {
  const expected = equipped(woodpecker)
  assert.ok(expected.atk > equipped(woodpecker, choose(woodpecker, false)).atk)
  assert.deepEqual(equipped(woodpecker, choose(hormone, false)), expected)
})

await test('行级禁用只对原套装生效，换上同号四件效果仍按原层数结算', () => {
  const [first, second] = fixture.hits
  const hits = [{ ...first, buffOverride: { disabledEffectIds: [attackEffect(hormone).id] } }, second]
  const disabled = equipped(hormone, undefined, hits)
  assert.equal(disabled.atk, 3776)
  assert.equal(disabled.total, (9504 + 11880) / 2)
  assert.deepEqual(equipped(woodpecker, undefined, hits), equipped(woodpecker))
})

await test('连续换套后换回原套装，显式零层和手动关闭在冷、热缓存下都保留', () => {
  const selection = choose(hormone, false)
  const effect = attackEffect(woodpecker)
  setBuffEffectEnabled(selection, 0, effect.id, effect.applyTarget, true)
  setBuffEffectStacks(selection, 0, effect.id, effect.applyTarget, 0)
  const original = structuredClone(selection)
  const expected = equipped(woodpecker, choose(woodpecker, false))
  const ctx = buildOptimalEvalContext(contextInput(jazz, selection))
  clearAffixEvalCache()
  for (const pair of [hormone, woodpecker, hormone]) {
    const candidate = withTheoryMains(theoryContext(ctx, pair), rolls)
    const cold = evaluateAffixCountsWithCacheInfo(candidate, counts)
    const hot = evaluateAffixCountsWithCacheInfo(candidate, counts)
    assert.equal(cold.cacheHit, false)
    assert.equal(hot.cacheHit, true)
    assert.equal(cold.value, hot.value)
    assert.equal(hot.value.grandTotal, (pair === hormone ? equipped(pair, selection) : expected).total)
    const items = collectAllBuffEffects(contextInput(pair))
    mergeDefaultBuffSelectionIntoMulti(selection, 0, items, buildDefaultBuffSelection(items))
  }
  for (const { id } of [effect, attackEffect(hormone)]) {
    assert.equal(selection.bySlot[0].enabledIds[id], original.bySlot[0].enabledIds[id])
    assert.equal(selection.bySlot[0].manualTouchedIds[id], true)
  }
  assert.equal(selection.bySlot[0].stacksByEffectId[effect.id], 0)
})

await test('调换两套装备的候选顺序，多流程都按独立穿戴结果选出啄木鸟', async () => {
  const selection = choose(hormone, false)
  const snapshot = structuredClone(selection)
  const alternate = fixture.hits.map(hit => ({ ...hit, count: 2 }))
  const ids = ['hormone', 'woodpecker']
  for (const catalog of [driveDiscs, [...driveDiscs].reverse()]) {
    const base = buildOptimalEvalContext({ ...contextInput(jazz, selection), driveDiscs: catalog })
    const objective = prepareFlowObjective(base, [
      { id: 'first', name: '流程甲', hits: fixture.hits, weight: 1 },
      { id: 'second', name: '流程乙', hits: alternate, weight: 2 },
    ])
    const found = await solveTheoryLoadout({
      ...objective, entries: createGameAffixLibraryEntries(), fourIds: ids, twoIds: ids,
      maxTotalRolls: 3, extraCost: 1,
    })
    assert.deepEqual(found.pair, woodpecker)
    assert.deepEqual(found.flowScore.rows.map(row => row.damage),
      [fixture.hits, alternate].map(hits => equipped(woodpecker, selection, hits).total))
  }
  assert.deepEqual(selection, snapshot)
})

await test('手动关闭时仍能通过攻击上限，应用和另存后重新打开保持同一结果', async () => {
  const selection = choose(hormone, false)
  const input = contextInput(jazz, selection)
  const before = structuredClone(input.teamSlots)
  const found = await search(selection, 'max', 3800)
  const expected = equipped(hormone, selection)
  assert.deepEqual([found.comparison.passed, found.comparison.rows[0].after, found.total], [true, expected.atk, expected.total])
  const slots = [{ prepared: [{ id: 'skill', skillId: fixture.skill.id, skillSource: 'custom' }],
    flow: ['A', 'B'].map(id => ({ id, skillId: fixture.skill.id, skillSource: 'custom', ownerAgentId: 'owner', count: 1,
      staggerPhase: 'stagger', critMode: 'expected' })) }]
  const archive = normalizeSingleFlow(slots.map(({ flow }) => ({ flow })))
  const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'loadout' })
  const live = { teamSlots: structuredClone(input.teamSlots), multiSlotBuffSelection: structuredClone(selection) }
  const ui = bindVueFunctions(new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url), [
    'prepareTheory', 'captureSchemeEntry', 'cloneTeamSlots', 'cloneDraftAsPlainJson',
    'refreshCatalogSnapshot',
  ], {
    calculatorBuffStore: {customSkills:[fixture.skill]}, reviewGainTargets: panel => panel,
    ...live, workspaceGeneration:ref(1), flowArchive: ref(archive), flowPreparation: ref(slots.map(slot => slot.prepared)), normalizeFlowVariantArchive,
    agents: ref(fixture.agents), activeAgent: ref(fixture.agents[0]), activeSlot: ref(0), activeHistoryId: ref(''),
    schemeList: ref([]), skillFlowPanelSource: ref('config'), panelCalcMode: ref('optimal'),
    selectedBangbooId: ref('none'), bangbooRefine: ref(1), staggerPhase: ref('stagger'),
    catalogSnapshot: ref(await readCatalogSnapshot(storage)), catalogNameConflictType, catalogExpectedFromSnapshot,
    createCatalogSchemeV4: opts => createCatalogSchemeV4({ ...opts, storage }),
    readCatalogSnapshot: () => readCatalogSnapshot(storage),
    historyMessage: ref(''), describeStorageFailure: String, StorageVersionConflictError, CalculatorV4WriteRejectedError,
    captureSchemeEnvironmentState: () => ({}), captureSchemePanelState: () => ({ enemyInput: input.enemyInput }),
    canEditWorkspace: () => true, panelCalcSectionRef: ref(null),
    nextTick, resetSchemeExcludedPanelFields, resolveActivePanel, theoryModeNames, buildTheoryEquipment,
  })
  const plan = ui.prepareTheory({ ...found, mode: 'rebuild', index: 0, agentId: 'owner', after: found.panels.after })
  // 同槽换走又换回，角色编号相同，但新配装不能被旧的试算或另存覆盖。
  live.teamSlots[0].agentId = 'other'
  assert.throws(plan.apply,/重新求解/)
  live.teamSlots[0].agentId = 'owner'
  live.teamSlots[0].rank++
  await assert.rejects(plan.saveAs('过期结果'),/重新求解/)
  assert.throws(plan.apply,/重新求解/)
  live.teamSlots[0].rank--
  await plan.saveAs('重建配装')
  assert.deepEqual(live.teamSlots, before)
  assert.deepEqual(live.multiSlotBuffSelection, selection)
  storage.close()
  const saved = Object.values((await storage.readFullSnapshot()).store.schemes)[0]
  storage.close()
  plan.apply()
  await nextTick()
  assert.deepEqual(live.multiSlotBuffSelection, selection)
  assert.deepEqual(saved.multiSlotBuffSelection, selection)
  for (const scheme of [{...live, slots}, saved]) {
    const { teamSlots, multiSlotBuffSelection } = scheme
    const sources = teamSlots[0].panelSources
    assert.equal(teamSlots[0].fourPieceDriveDiscId, hormone.fourPieceDriveDiscId)
    assert.equal(multiSlotBuffSelection.bySlot[0].enabledIds[attackEffect(hormone).id], false)
    const { hits } = resolveFlow({ slots: activeSchemeSlots(scheme), teamSlots,
      findSkill: id => id === fixture.skill.id ? fixture.skill : null })
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, { contextInput: {
      ...input, teamSlots, hits, slotBuffSelections: multiSlotBuffSelection,
      activeSlotPanels: { owner: sources.affixDerivedPanel },
      driveDiscMainStats: sources.affixDriveDiscMainStats,
    } }))
    assert.equal(multiSlotBuffSelection.bySlot[0].manualTouchedIds[attackEffect(hormone).id], true)
    assert.equal(runtime.getHitDetail(hits[0]).evaluation.finalPanel.atk, expected.atk)
    assert.equal(hits.reduce((sum, hit) => sum + runtime.getHitNumbers(hit).total, 0), expected.total)
  }
  assert.deepEqual(input.teamSlots, before)
})
