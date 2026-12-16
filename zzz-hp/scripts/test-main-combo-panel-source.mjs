import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel } from './_effectPipelineHarness.mjs'
import { loadVueSetupImports, mountVueSetup } from './_vueSetupHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'

const url = new URL('../src/components/calculator/OptimalAffixAllocSection.vue', import.meta.url)
const imports = await loadVueSetupImports(url)
const mains = { slot4MainStat: 'critRate', slot5MainStat: 'penRate', slot6MainStat: 'anomalyControl' }
const owner = makePanel({ atk: 3000, critRate: 75, critDmg: 80, penRate: 24, anomalyControl: 122 })
const flow = [{ id: 'row', ownerAgentId: 'owner', preparedId: 'prepared', count: 1, staggerPhase: 'normal', critMode: 'expected' }]
const skillDefinition = { multiplierMode: 'fixed', baseMult: 100 }
function fixture(mode, effects) {
  return eventFixture({ mode, effects, flow, skillDefinition, damageType: 'normal',
    panels: { owner: { ...owner }, power: makePanel() }, enemyInput: { defense: 794 } })
}
function damage(f, panel) {
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(f, {
    contextInput: { activeSlotPanels: { ...f.panels, owner: panel } },
  }))
  return runtime.getHitNumbers(f.hits[0]).total
}
async function mount(f, source) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
  await router.push('/?mode=sweep')
  return mountVueSetup(url, { imports, plugins: [createPinia(), router],
    props: {
      agents: f.agents, teamSlots: f.teamSlots, wengines: [], driveDiscs: [], bangboos: [],
      selectedBangbooId: 'none', bangbooRefine: 1, activeSlotPanels: f.panels,
      slotPanels: { owner: { active: 'imported', importedPanel: f.panels.owner, affixDriveDiscMainStats: { ...mains }, ...source } },
      extraGains: f.extraGains, enemyInput: f.context.enemyInput, editedSlotIndex: 0, staggerPhase: 'normal',
      damageKind: 'direct', calcMode: 'panel', active: true, hits: f.hits, environmentBuffs: [],
      flowCalculationRuntime: createBuffCalculationRuntime(eventRuntimeInput(f)),
    },
    expose: ['analysisTab', 'showAnalysisTab', 'solverTarget', 'rebuild', 'gameRules', 'ruleName',
      'startLoadoutSolve', 'affixAllocTotalRolls', 'affixAllocMode', 'affixAllocResult', 'showAllocationResult',
      'solverIssue', 'theoryResult', 'theoryError', 'affixAllocError', 'solverContext', 'extraFlowIds', 'flowWeights', 'sectionMode', 'sweepPanelSource', 'directAlloc', 'startCalculation', 'runSweepRecompute',
      'mainStatDiffBuilder', 'buildCombinedMainStatRankings', 'mainCombo', 'combinedMainStatRankings',
      'selectedDirect', 'sweepMainStats', 'combinedMainStatDraft', 'resetCombinedMainStatDraft',
      'attributeLimits', 'combinedMainStatPreview', 'comboUnavailableReason'],
  })
}
const failures = []
async function check(name, run) {
  try { await run(); console.log('PASS', name) }
  catch (error) { failures.push(name); console.error('FAIL', name, error.stack) }
}
function conversion(mode) {
  return fixture(mode, [createEmptyBuffEffect({ id: 'ac', stat: 'dmgBonus', kind: 'convert', applyTarget: 'team',
    enabledDefault: true, convert: { from: 'anomalyControl', panelSource: 'external', ratioPercent: 100, initialBase: 0, cap: null } })])
}
const counts = { ...createEmptyAffixCounts(), atkFlat: 3 }
function rebuild(f, changes = {}, affixCounts = counts) {
  return computeExternalPanelFromTeamSlot({
    slot: f.teamSlots[0], agents: f.agents, wengines: [], driveDiscs: [],
    overrideAffix: { affixCounts, affixDriveDiscMainStats: { ...mains, ...changes } },
  })
}
async function sweep(vm, source, flatStat = 0) {
  vm.sectionMode = 'sweep'
  vm.sweepPanelSource = source
  Object.assign(vm.directAlloc, { flatStat, pen: 0, mastery: 0, critRate: 0, totalRolls: 0, atkPercent: 0, hpFlat: 0 })
  await nextTick()
  vm.startCalculation()
  await vm.runSweepRecompute()
  await nextTick()
  assert.ok(vm.selectedDirect)
}
function blocked(vm) {
  assert.equal(vm.combinedMainStatPreview, null)
  assert.ok(vm.comboUnavailableReason)
  assert.deepEqual(vm.buildCombinedMainStatRankings(), [])
  assert.equal(vm.mainStatDiffBuilder(), null)
}
await check('imported panel — no reverse calculation, explicit initial mode still works', async () => {
  const f = fixture('ordinary', [])
  const { vm, unmount } = await mount(f, { affixDerivedPanel: rebuild(f), affixCounts: counts })
  try {
    vm.sectionMode = 'allocation'
    await nextTick()
    blocked(vm)
    await sweep(vm, 'imported')
    assert.equal(vm.selectedDirect.grandTotal, 2727)
    blocked(vm)
    await sweep(vm, 'initial')
    vm.resetCombinedMainStatDraft()
    assert.equal(vm.combinedMainStatPreview.unchanged, true)
    assert.equal(vm.combinedMainStatPreview.baseDamage, vm.selectedDirect.grandTotal)
    vm.combinedMainStatDraft.slot4MainStat = 'critDmg'
    assert.equal(vm.combinedMainStatPreview.proposedDamage,
      damage(f, rebuild(f, { slot4MainStat: 'critDmg' }, createEmptyAffixCounts())))
    Object.assign(vm.mainCombo, {
      rankingSlot4Ids: ['critDmg'], rankingSlot5Ids: ['penRate'], rankingSlot6Ids: ['anomalyControl'],
    })
    vm.mainCombo.rankings = vm.buildCombinedMainStatRankings()
    assert.equal(vm.mainCombo.rankings.length, 1)
    assert.equal(vm.mainCombo.rankings[0].damageDelta, vm.combinedMainStatPreview.damageDelta)
    vm.mainCombo.showRankings = true
    await sweep(vm, 'imported')
    blocked(vm)
    assert.deepEqual(vm.combinedMainStatRankings, [])
  } finally { unmount() }
})
for (const mode of ['ordinary', 'extra-team', 'extra-slot']) {
  await check(mode + ' — rebuild from affixes, keep current sweep candidate', async () => {
    const f = conversion(mode)
    f.panels.owner = rebuild(f)
    assert.equal(f.panels.owner.anomalyControl, 122)
    const { vm, props, unmount } = await mount(f, { active: 'affixDerived', affixDerivedPanel: f.panels.owner, affixCounts: counts })
    try {
      vm.sectionMode = 'allocation'
      await nextTick()
      assert.equal(vm.combinedMainStatPreview.baseDamage, damage(f, f.panels.owner))
      vm.combinedMainStatDraft.slot4MainStat = 'critDmg'
      assert.equal(vm.combinedMainStatPreview.proposedDamage, damage(f, rebuild(f, { slot4MainStat: 'critDmg' })))
      vm.resetCombinedMainStatDraft()
      vm.combinedMainStatDraft.slot6MainStat = 'energyRegen'
      const changed = rebuild(f, { slot6MainStat: 'energyRegen' })
      assert.equal(changed.anomalyControl, 94)
      assert.equal(vm.combinedMainStatPreview.proposedDamage, damage(f, changed))
      vm.attributeLimits = [{ key: 'anomalyControl', mode: 'maintain', threshold: '' }]
      await nextTick()
      assert.match(vm.combinedMainStatPreview.note, /122 → 94（未达标）/)
      assert.equal(vm.combinedMainStatPreview.proposedDamage, damage(f, changed))
      assert.match(vm.mainStatDiffBuilder().find(item => item.key === 'slot6MainStat').rows.find(r => r.id === 'energyRegen').label, /未达标/)
      const rows = vm.buildCombinedMainStatRankings()
      assert.ok(rows.length > 0 && rows.every(row => row.slot6 === 'anomalyControl'))
      vm.attributeLimits = [{ key: 'anomalyControl', mode: 'min', threshold: 500 }]
      assert.deepEqual(vm.buildCombinedMainStatRankings(), [])
      assert.match(vm.mainCombo.rankingNote, /[1-9]\d* 个未达标组合、0 个无法验证/)
      vm.attributeLimits = [{ key: 'atk', eventId: 'unavailable', mode: 'maintain', threshold: '' }]
      assert.deepEqual(vm.buildCombinedMainStatRankings(), [])
      assert.match(vm.mainCombo.rankingNote, /0 个未达标组合、[1-9]\d* 个无法验证/)
      vm.attributeLimits = []
      await sweep(vm, 'imported', 1)
      assert.equal(vm.selectedDirect.affixCounts.atkFlat, 1)
      assert.equal(vm.combinedMainStatPreview.baseDamage, vm.selectedDirect.grandTotal)
      vm.combinedMainStatDraft.slot6MainStat = 'energyRegen'
      assert.equal(vm.combinedMainStatPreview.proposedDamage,
        damage(f, rebuild(f, { slot6MainStat: 'energyRegen' }, { ...counts, atkFlat: 4 })))
      const single = vm.mainStatDiffBuilder().find(item => item.key === 'slot6MainStat')
      assert.equal(single.rows.find(row => row.id === 'energyRegen').damageDelta, vm.combinedMainStatPreview.damageDelta)
      props.slotPanels.owner.active = 'imported'
      await nextTick()
      blocked(vm)
    } finally { unmount() }
  })
}
await check('incomplete or stale affix data cannot replace current gear', async () => {
  const f = fixture('ordinary', [])
  f.panels.owner = rebuild(f)
  const { vm, props, unmount } = await mount(f, { active: 'affixDerived', affixDerivedPanel: f.panels.owner })
  try {
    vm.sectionMode = 'allocation'
    await nextTick()
    blocked(vm)
    props.slotPanels.owner.affixCounts = { ...counts, atkFlat: 9 }
    await nextTick()
    blocked(vm)
    assert.match(vm.comboUnavailableReason, /攻击力按配装为 .+已保存为/)
    props.slotPanels.owner.affixCounts = counts
    props.slotPanels.owner.affixDriveDiscMainStats.slot5MainStat = ''
    await nextTick()
    blocked(vm)
    props.slotPanels.owner.affixDriveDiscMainStats.slot5MainStat = mains.slot5MainStat
    await nextTick()
    assert.ok(vm.combinedMainStatPreview)
  } finally { unmount() }
})
await check('two-piece change uses full configuration and matches a fresh event', async () => {
  const f = conversion('ordinary')
  f.panels.owner = rebuild(f)
  const disc = { id: 'two', name: 'two', twoPieceEffects: [],
    twoPieceMods: { ...createEmptyBuffStatModifiers(), anomalyControlPercent: 8 } }
  const { vm, props, unmount } = await mount(f, {
    active: 'affixDerived', affixDerivedPanel: f.panels.owner, affixCounts: counts,
  })
  try {
    props.driveDiscs = [disc]
    vm.sectionMode = 'allocation'
    await nextTick()
    vm.mainCombo.twoPieceId = disc.id
    const expected = damage(f, { ...f.panels.owner, anomalyControl: 129 })
    assert.notEqual(expected, vm.combinedMainStatPreview.baseDamage)
    assert.equal(vm.combinedMainStatPreview.proposedDamage, expected)
    Object.assign(vm.mainCombo, {
      rankingSlot4Ids: ['critRate'], rankingSlot5Ids: ['penRate'], rankingSlot6Ids: ['anomalyControl'],
      rankingTwoPieceId: disc.id,
    })
    assert.equal(vm.buildCombinedMainStatRankings()[0].damageDelta, vm.combinedMainStatPreview.damageDelta)
    props.teamSlots[0].twoPieceDriveDiscId = 'deleted'
    await nextTick()
    blocked(vm)
  } finally { unmount() }
})
await check('multi-flow selection resolves on demand and clears on flow switch', async () => {
  const f = fixture('ordinary', [])
  const { vm, props, unmount } = await mount(f, {})
  try {
    let resolved = 0
    props.optimizerFlows = ['A', 'B'].map(id => ({
      id, name: id, current: id === 'A', resolve() { resolved++; return { hits: f.hits } },
    }))
    await nextTick()
    assert.equal(vm.solverContext().rateFlows, undefined)
    assert.equal(resolved, 0)
    vm.extraFlowIds = ['B']
    await nextTick()
    assert.equal(vm.solverContext().ctx.hits.length, 2)
    vm.flowWeights.set('B', 0)
    assert.throws(() => vm.solverContext(), /权重/)
    props.flowGeneration = 5
    await nextTick()
    assert.deepEqual(vm.extraFlowIds, [])
    assert.equal(vm.flowWeights.size, 0)
    assert.equal(vm.solverContext().rateFlows, undefined)
  } finally { unmount() }
})
await check('joint inventory keeps attribute limits per agent and drops stale event targets on flow switch', async () => {
  const { vm, props, unmount } = await mount(fixture('ordinary', []), {})
  try {
    vm.attributeLimits = [{ key: 'atk', mode: 'min', threshold: 3000, eventId: 'row' }]
    props.editedSlotIndex = 1
    await nextTick()
    assert.deepEqual(vm.attributeLimits, [])
    vm.attributeLimits.push({ key: 'energyRegen', mode: 'maintain', threshold: '' })
    props.editedSlotIndex = 0
    await nextTick()
    assert.equal(vm.attributeLimits[0].threshold, 3000)
    props.editedSlotIndex = 1
    await nextTick()
    assert.equal(vm.attributeLimits[0].key, 'energyRegen')
    props.flowGeneration = 7
    await nextTick()
    assert.deepEqual(vm.attributeLimits, [])
    props.editedSlotIndex = 0
    await nextTick()
    assert.deepEqual(vm.attributeLimits, [])
  } finally { unmount() }
})
await check('配装分析保留扫掠直达，统一按钮按所选规则实际求解并隔离结果', async () => {
  const f = fixture('ordinary', [])
  f.panels.owner = rebuild(f)
  const { vm, props, unmount } = await mount(f, {
    active: 'affixDerived', affixDerivedPanel: f.panels.owner, affixCounts: counts,
  })
  try {
    assert.equal(vm.analysisTab, 'sweep')
    props.driveDiscs = ['d1', 'd2'].map(id => ({
      id, name: id, twoPieceMods: createEmptyBuffStatModifiers(), twoPieceEffects: [],
    }))
    vm.showAnalysisTab('solve')
    vm.affixAllocTotalRolls = 10
    await nextTick()
    assert.equal(vm.sectionMode, 'allocation')
    assert.equal(vm.solverTarget, 'theory')
    for (const game of [false, true]) {
      vm.gameRules = game
      assert.equal(vm.showAllocationResult, false)
      assert.equal(vm.solverIssue, '')
      await vm.startLoadoutSolve()
      assert.ok(vm.affixAllocResult, vm.affixAllocError)
      assert.equal(vm.affixAllocMode, game ? 'game' : 'default')
      assert.equal(vm.showAllocationResult, true)
      assert.equal(vm.affixAllocResult.panels.before.atk, f.panels.owner.atk)
      assert.ok(vm.affixAllocResult.panels.after.atk > 0)
    }
    vm.gameRules = false
    vm.rebuild = true
    assert.match(vm.ruleName, /游戏专用规则/)
    assert.equal(vm.solverIssue, '')
    await vm.startLoadoutSolve()
    assert.ok(vm.theoryResult, vm.theoryError)
    assert.equal(vm.theoryResult.panels.before.atk, f.panels.owner.atk)
    vm.solverTarget = 'inventory'
    for (const tab of ['benefits', 'trial', 'sweep', 'solve']) {
      vm.showAnalysisTab(tab)
      await nextTick()
      assert.equal(vm.analysisTab, tab)
    }
    assert.equal(vm.solverTarget, 'inventory')
    assert.equal(vm.affixAllocTotalRolls, 10)
  } finally { unmount() }
})
assert.deepEqual(failures, [])
