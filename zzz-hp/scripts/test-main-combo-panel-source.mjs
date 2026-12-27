import assert from 'node:assert/strict'
import { AGENT_ELEMENTS } from '../src/constants/agentElements.ts'
import { checkResolvedFlow, resolveFlow } from '../src/utils/resolvedHit.ts'
import { nextTick } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel } from './_effectPipelineHarness.mjs'
import { loadVueSetupImports, mountVueSetup } from './_vueSetupHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { createEmptyAffixCounts, createEmptyAffixDriveDiscMainStats } from '../src/types/calculatorPanel.ts'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'

const url = new URL('../src/components/calculator/OptimalAffixAllocSection.vue', import.meta.url)
const imports = await loadVueSetupImports(url)
const mains = { slot4MainStat: 'critRate', slot5MainStat: 'penRate', slot6MainStat: 'anomalyControl' }
const owner = makePanel({ atk: 3000, critRate: 75, critDmg: 80, penRate: 24, anomalyControl: 122 })
const flow = [{ id: 'row', ownerAgentId: 'owner', skillId: 'event-skill', skillSource: 'custom', count: 1, staggerPhase: 'normal', critMode: 'expected' }]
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
async function mount(f, source, dependencies = imports) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
  await router.push('/?mode=sweep')
  return mountVueSetup(url, { imports: dependencies, plugins: [createPinia(), router],
    props: {
      agents: f.agents, teamSlots: f.teamSlots, wengines: [], driveDiscs: [], bangboos: [],
      selectedBangbooId: 'none', bangbooRefine: 1, activeSlotPanels: f.panels,
      slotPanels: { owner: { active: 'imported', importedPanel: f.panels.owner, affixDriveDiscMainStats: { ...mains }, ...source } },
      extraGains: f.extraGains, enemyInput: f.context.enemyInput, editedSlotIndex: 0, staggerPhase: 'normal',
      damageKind: 'direct', calcMode: 'panel', active: true, hits: f.hits, environmentBuffs: [],
      flowCalculationRuntime: createBuffCalculationRuntime(eventRuntimeInput(f)),
    },
    expose: ['analysisTab', 'showAnalysisTab', 'solverTarget', 'solveMode', 'captureComparisonAffixPreset', 'attributeLimits', 'allocationEntries', 'affixLibrarySession', 'ruleName',
      'startLoadoutSolve', 'affixAllocTotalRolls', 'affixAllocResult', 'showAllocationResult',
      'setAffixSearchCustom', 'affixSearchParams', 'affixAllocResultStale', 'abortAffixAllocation', 'setGameExtraCost', 'gameAffixSettings', 'setAffixBenefitStep',
      'affixAllocEval', 'sourceLabel', 'affixAllocLoading', 'solverIssue', 'theoryResult', 'theoryError', 'affixAllocError', 'solverContext', 'extraFlowIds', 'flowWeights', 'sectionMode', 'sweepPanelSource', 'directAlloc', 'startCalculation', 'runSweepRecompute',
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
await check('配装试算、单项差值与组合排行按招式元素分开，不改写实装五号盘', async () => {
  const f = fixture('ordinary', [])
  f.agents[0].element = '火'
  f.hits[0].elementOverride = '冰'
  f.teamSlots[0].discBuild = { individual: false, pieces: [], extraPairs: [], element: '火' }
  const selected = { ...mains, slot5MainStat: 'dmgBonus' }
  f.panels.owner = rebuild(f, selected)
  const { vm, unmount } = await mount(f, {
    active: 'affixDerived', affixDerivedPanel: f.panels.owner, affixCounts: counts, affixDriveDiscMainStats: selected,
  })
  try {
    vm.showAnalysisTab('trial')
    await nextTick()
    vm.resetCombinedMainStatDraft()
    assert.equal(vm.combinedMainStatDraft.slot5MainStat, '火')
    const base = vm.combinedMainStatPreview.baseDamage
    assert.ok(base > 0)
    vm.combinedMainStatDraft.slot5MainStat = '冰'
    const boosted = vm.combinedMainStatPreview.proposedDamage
    assert.ok(boosted > base)
    vm.combinedMainStatDraft.slot5MainStat = '电'
    assert.equal(vm.combinedMainStatPreview.proposedDamage, base)
    const fifth = vm.mainStatDiffBuilder().find(group => group.key === 'slot5MainStat')
    assert.match(fifth.currentLabel, /火增伤/)
    assert.ok(!fifth.rows.some(r => r.id === 'dmgBonus' || r.id === '火'))
    assert.equal(fifth.rows.find(r => r.id === '冰').damageDelta, boosted - base)
    Object.assign(vm.mainCombo, {
      rankingSlot4Ids: [mains.slot4MainStat], rankingSlot5Ids: [...AGENT_ELEMENTS], rankingSlot6Ids: [mains.slot6MainStat],
    })
    const ranking = vm.buildCombinedMainStatRankings()
    assert.deepEqual(ranking.map(row => row.slot5).sort(), AGENT_ELEMENTS.filter(e => e !== '火').sort())
    assert.equal(ranking[0].slot5, '冰')
    assert.equal(ranking[0].damageDelta, boosted - base)
    assert.ok(ranking.slice(1).every(r => r.damageDelta === 0))
    assert.equal(f.teamSlots[0].discBuild.element, '火')
    assert.equal(selected.slot5MainStat, 'dmgBonus')
  } finally { unmount() }
})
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
await check('4～6 号位全空时可直接求解、试换单个位置并重置，空位不自动填值', async () => {
  const f = fixture('ordinary', [])
  const empty = createEmptyAffixDriveDiscMainStats()
  f.panels.owner = rebuild(f, empty)
  const { vm, props, unmount } = await mount(f, {
    active: 'affixDerived', affixDerivedPanel: f.panels.owner, affixCounts: counts, affixDriveDiscMainStats: undefined,
  })
  try {
    props.driveDiscs = ['d1', 'd2'].map(id => ({
      id, name: id, twoPieceMods: createEmptyBuffStatModifiers(), twoPieceEffects: [],
    }))
    vm.showAnalysisTab('solve')
    vm.affixAllocTotalRolls = 8
    for (const mode of ['append', 'reallocate', 'rebuild']) {
      vm.solveMode = mode
      await nextTick()
      assert.equal(vm.solverIssue, '')
      await vm.startLoadoutSolve()
      if (mode === 'append') assert.ok(vm.affixAllocResult, vm.affixAllocError)
      else assert.ok(vm.theoryResult, vm.theoryError)
    }
    assert.deepEqual(vm.combinedMainStatDraft, empty)
    assert.equal(vm.combinedMainStatPreview.currentLabels.slot4, '未选择')
    vm.combinedMainStatDraft.slot5MainStat = 'penRate'
    assert.equal(vm.combinedMainStatPreview.unchanged, false)
    vm.resetCombinedMainStatDraft()
    assert.equal(vm.combinedMainStatPreview.unchanged, true)
    await sweep(vm, 'initial')
    assert.equal(vm.comboUnavailableReason, '')
    assert.deepEqual(vm.sweepMainStats, empty)
    assert.ok(vm.combinedMainStatPreview)
    assert.equal(props.slotPanels.owner.affixDriveDiscMainStats, undefined)
  } finally { unmount() }
})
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
await check('单流程拒绝部分缺失的招式，多流程按需解析并在切换后清空', async () => {
  const f = fixture('ordinary', [])
  const { vm, props, unmount } = await mount(f, {})
  try {
    let resolved = 0
    props.optimizerFlows = ['A', 'B'].map(id => ({
      id, name: id, current: id === 'A', resolve() { resolved++; return { hits: f.hits } },
    }))
    await nextTick()
    assert.equal(vm.solverContext().rateFlows, undefined)
    assert.equal(resolved, 1, '仅解析当前流程')
    const partialFlow = {
      teamSlots: f.teamSlots, findSkill: id => id === f.skill.id ? f.skill : null,
      slots: [{ prepared: [{ id: 'prepared', skillSource: f.skill.source, skillId: f.skill.id }, { id: 'lost', skillSource: 'preset', skillId: 'deleted' }],
        flow: [...flow, { ...flow[0], id: 'missing', skillId: 'deleted', skillSource: 'preset' }] }],
    }
    const partial = resolveFlow(partialFlow)
    assert.equal(partial.hits.length, 1)
    props.optimizerFlows = [{ id: 'A', name: 'A', current: true, resolve: () => ({
      hits: partial.hits, problem: checkResolvedFlow(partialFlow, partial),
    }) }, props.optimizerFlows[1]]
    await nextTick()
    for (const mode of ['append', 'reallocate', 'rebuild']) {
      vm.solveMode = mode
      assert.match(vm.solverIssue, /deleted/)
      assert.throws(() => vm.solverContext(), /deleted/)
      await vm.startLoadoutSolve()
      assert.ok(!vm.affixAllocResult && !vm.theoryResult)
    }
    props.optimizerFlows = props.optimizerFlows.map(flow => ({ ...flow, resolve: () => ({ hits: f.hits }) }))
    await nextTick()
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
    assert.equal(vm.showAllocationResult, false)
    assert.equal(vm.solverIssue, '')
    await vm.startLoadoutSolve()
    assert.ok(vm.affixAllocResult, vm.affixAllocError)
    assert.equal(vm.showAllocationResult, true)
    assert.ok(vm.allocationEntries.every(e => e.id.startsWith('substat:')))
    assert.equal(vm.affixAllocResult.panels.before.atk, f.panels.owner.atk)
    assert.ok(vm.affixAllocResult.panels.after.atk > 0)
    const previous = vm.affixAllocResult.totalDamage
    vm.solveMode = 'reallocate'
    assert.match(vm.ruleName, /重新分配/)
    await vm.startLoadoutSolve()
    assert.ok(vm.theoryResult, vm.theoryError)
    assert.equal(vm.theoryResult.panels.before.atk, f.panels.owner.atk)
    assert.equal(vm.affixAllocResult.totalDamage, previous)
    vm.solveMode = 'rebuild'
    assert.equal(vm.theoryResult, null)
    assert.match(vm.ruleName, /重建配装/)
    assert.equal(vm.solverIssue, '')
    await vm.startLoadoutSolve()
    assert.ok(vm.theoryResult, vm.theoryError)
    assert.equal(vm.theoryResult.panels.before.atk, f.panels.owner.atk)
    vm.setGameExtraCost(vm.gameAffixSettings.extraCost + 1)
    await nextTick()
    assert.equal(vm.theoryResult, null)
    assert.equal(vm.affixAllocResultStale, false)
    vm.attributeLimits = [{ key: 'atk', mode: 'min', threshold: 123 }]
    assert.equal(vm.captureComparisonAffixPreset('owner', 'append').attributeLimits.length, 1)
    assert.equal(vm.captureComparisonAffixPreset('other', 'append').attributeLimits.length, 0)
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
await check('高级设置传到追加和重建，单独修改套装参数不影响追加结果', async () => {
  const dependencies = { ...imports }
  const calls = []
  for (const [module, method] of [
    ['@/utils/affixOptimizer', 'solveOptimalAffixAllocationAsync'],
    ['@/utils/theoryLoadout', 'solveTheoryLoadout'],
  ]) {
    dependencies[module] = {
      ...imports[module],
      [method](input, options) {
        calls.push({ method, input })
        return imports[module][method](input, options)
      },
    }
  }
  const f = fixture('ordinary', [])
  f.panels.owner = rebuild(f)
  const { vm, props, unmount } = await mount(f, {
    active: 'affixDerived', affixDerivedPanel: f.panels.owner, affixCounts: counts,
  }, dependencies)
  props.driveDiscs = ['d1', 'd2'].map(id => ({
    id, name: id, twoPieceMods: createEmptyBuffStatModifiers(), twoPieceEffects: [],
  }))
  try {
    vm.showAnalysisTab('solve')
    vm.affixAllocTotalRolls = 10
    vm.setAffixSearchCustom({ initialCandidateFloor: 7, fitRounds: 1, polishPasses: 0, beamWidth: 3, setTop: 2, setRefits: 3, setRounds: 4 })
    await nextTick()
    assert.equal(vm.affixSearchParams.initialCandidateFloor, 7)
    for (const rebuildMode of [false, true]) {
      vm.solveMode = rebuildMode ? 'rebuild' : 'append'
      await vm.startLoadoutSolve()
      assert.ok(vm.affixAllocResult, vm.affixAllocError)
      const { method, input } = calls.at(-1)
      assert.equal(method, rebuildMode ? 'solveTheoryLoadout' : 'solveOptimalAffixAllocationAsync')
      assert.equal(input.beamWidth, 3)
      for (const [key, value] of Object.entries(vm.affixSearchParams)) {
        assert.equal(input[key], !rebuildMode && key.startsWith('set') ? undefined : value, key)
      }
      if (!rebuildMode) {
        assert.equal(vm.affixAllocResult.fitRounds, 1)
        assert.equal(vm.affixAllocResult.polishPasses, 0)
        vm.setAffixSearchCustom({ setTop: 4 })
        await nextTick()
        assert.equal(vm.affixAllocResultStale, false)
      } else {
        assert.equal(input.setTop, 4)
        assert.equal(input.setRefits, 3)
        assert.equal(input.setRounds, 4)
      }
    }
  } finally { unmount() }
})

async function withSolvedAppend(run) {
  const f = fixture('ordinary', [])
  f.panels.owner = rebuild(f)
  const { vm, unmount } = await mount(f, {
    active: 'affixDerived', affixDerivedPanel: f.panels.owner, affixCounts: counts,
  })
  try {
    vm.showAnalysisTab('solve')
    vm.affixAllocTotalRolls = 10
    await nextTick()
    await vm.startLoadoutSolve()
    await nextTick()
    assert.ok(vm.affixAllocResult?.totalDamage > 0, vm.affixAllocError)
    assert.equal(vm.affixAllocResultStale, false)
    await run(vm, vm.affixAllocResult)
  } finally { unmount() }
}

await check('修改自定义库使旧结果失效，停用全部副词条时仅允许冲突占满预算的重新分配', () =>
  withSolvedAppend(async (vm, result) => {
    const id = vm.allocationEntries.find(e => result.rollsByEntryId[e.id] > 0).id
    const initial = vm.affixLibrarySession.snapshot.value
    const base = initial.store.sets[0]
    function disable(ids) {
      const state = { ...base.state, enabledOverride: Object.fromEntries(ids.map(key => [key, false])) }
      const custom = { ...base, id: 'set:1', name: '测试', state }
      vm.affixLibrarySession.snapshot.value = { ...initial, store: { ...initial.store, activeId: custom.id, sets: [base, custom] } }
    }
    disable([id])
    assert.equal(vm.affixAllocResultStale, true)
    disable([])
    assert.equal(vm.affixAllocResultStale, false)
    disable(vm.allocationEntries.map(e => e.id))
    assert.equal(vm.affixAllocResultStale, true)
    assert.ok(vm.solverIssue)
    vm.solveMode = 'reallocate'
    vm.affixAllocTotalRolls = 2
    assert.match(vm.solverIssue, /副词条/)
    vm.affixAllocTotalRolls = 1
    await nextTick()
    assert.equal(vm.solverIssue, '')
    await vm.startLoadoutSolve()
    assert.equal(vm.theoryResult?.used, 1, vm.theoryError)
    assert.ok(Object.values(vm.theoryResult.rolls).every(n => n === 0))
    assert.ok(vm.theoryResult.total > 0)
    vm.setGameExtraCost(2)
    assert.match(vm.solverIssue, /预算不足/)
  }))

await check('B2 修改预算后中止，恢复预算仍可使用上次成功的追加结果', () =>
  withSolvedAppend(async (vm, result) => {
    vm.affixAllocTotalRolls++
    const pending = vm.startLoadoutSolve()
    assert.ok(vm.affixAllocLoading && vm.showAllocationResult)
    vm.abortAffixAllocation()
    await pending
    assert.equal(vm.affixAllocResultStale, true)
    vm.affixAllocTotalRolls--
    assert.equal(vm.showAllocationResult, true)
    assert.equal(vm.affixAllocResult, result)
    assert.equal(vm.affixAllocResultStale, false)
  }))

await check('B3 收益档位和柱图面板不改变已发布的追加结果，真实预算变动仍失效', () =>
  withSolvedAppend(async (vm) => {
    const panel = vm.affixAllocEval.external
    vm.showAnalysisTab('benefits')
    vm.setAffixBenefitStep(4)
    await nextTick()
    assert.equal(vm.affixAllocResultStale, false)
    vm.showAnalysisTab('sweep')
    vm.sweepPanelSource = 'initial'
    await nextTick()
    assert.deepEqual(vm.affixAllocEval.external, panel)
    vm.showAnalysisTab('solve')
    await nextTick()
    assert.equal(vm.affixAllocResultStale, false)
    vm.affixAllocTotalRolls++
    await nextTick()
    assert.equal(vm.affixAllocResultStale, true)
  }))

await check('B4 柱图顶部随实际面板来源切换，离开柱图恢复角色来源', () =>
  withSolvedAppend(async (vm) => {
    assert.equal(vm.sourceLabel, '汇总词条')
    vm.showAnalysisTab('sweep')
    vm.sweepPanelSource = 'initial'
    assert.equal(vm.sourceLabel, '初始面板')
    vm.sweepPanelSource = 'imported'
    assert.equal(vm.sourceLabel, '汇总词条')
    vm.sweepPanelSource = 'initial'
    vm.showAnalysisTab('trial')
    assert.equal(vm.sourceLabel, '汇总词条')
  }))

assert.deepEqual(failures, [])
