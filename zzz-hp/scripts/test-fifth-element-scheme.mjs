import { withFixtureCatalog } from './_seedCalculatorStorage.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { IDBFactory } from 'fake-indexeddb'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { bindVueFunctions } from './_vueSetupHarness.mjs'
import { BUFFS_JSON } from './_paths.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { testAgent } from './_effectPipelineHarness.mjs'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { buildTheoryEquipment } from '../src/utils/theoryEquipment.ts'
import { solveTheoryLoadout, theoryModeNames } from '../src/utils/theoryLoadout.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { buildOptimalEvalContext, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { resolveActivePanel, writePanelSource, writeAffixInputsIntoSource } from '../src/utils/agentPanelSources.ts'
import { restoreFifthElement } from '../src/utils/driveDiscBuild.ts'
import { restoreAffixPanelPrecision } from '../src/utils/affixPanelCalc.ts'
import { createEmptyAffixCounts, normalizeAffixDriveDiscMainStats, fillPanelStatsDefaults,
  resetSchemeExcludedPanelFields } from '../src/types/calculatorPanel.ts'
import { fillSkillTalentLevels, isDefaultSkillTalentLevels } from '../src/utils/skillTalentLevels.ts'
import { activeFlowVariant, normalizeSingleFlow } from '../src/utils/skillFlowVariants.ts'
import { createCalculatorStorage, CalculatorV4WriteRejectedError, StorageVersionConflictError } from '../src/utils/calculatorStorage.ts'
import { catalogNameConflictType, catalogExpectedFromSnapshot, createCatalogSchemeV4, readCatalogSnapshot } from '../src/utils/damageCalcCatalog.ts'

// 同一轮测试使用隔离的数据库与页面状态。用真实求解、应用、另存、编辑器确认、重读和正式逐击结算。
const factory = new IDBFactory()
globalThis.indexedDB = factory
globalThis.Document = window.Document
window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
const raw = JSON.parse(readFileSync(BUFFS_JSON, 'utf8'))
const agent = testAgent('owner', { ...raw.agents.find(a => a.id === 'sunbringer'), id: 'owner' })
const skill = { ...raw.skills.find(s => s.agentId === 'sunbringer' && s.name === '普通攻击：斩棘·一段'),
  agentId: 'owner', source: 'preset' }
const open = () => withFixtureCatalog(createCalculatorStorage({ factory, databaseName: 'test-fifth-element' }), skill)
let storage = open()
const discs = raw.driveDiscs.filter(d => ['星之碑', '啄木鸟电音'].includes(d.name))
const byName = name => discs.find(d => d.name === name).id
const elements = ['火', '冰', '电']
const prepared = [{ id: 'p', skillId: skill.id, skillSource: 'preset' }]
const flow = elements.map(elementOverride => ({
  id: elementOverride, ownerAgentId: 'owner', skillId: skill.id, skillSource: 'preset', elementOverride,
  count: 1, staggerPhase: 'stagger', critMode: 'expected',
}))
const initial = [{ prepared, flow }, { prepared: [], flow: [] }, { prepared: [], flow: [] }]
const f = eventFixture({ agents: [agent, testAgent('power')], damageType: skill.damageType, skillDefinition: skill,
  flow, prepared, effects: [createEmptyBuffEffect({ id: 'bonus', stat: 'dmgBonus', value: 15, enabledDefault: true })] })
const args = eventRuntimeInput(f, { contextInput: { driveDiscs: discs, isFengYu: true } })
const { contextInput } = args
const entries = createGameAffixLibraryEntries().filter(e => [
  'main:slot4:critDmg', 'main:slot5:dmgBonus', 'main:slot6:externalDefPercent', 'substat:critRate',
].includes(e.id))
const settings = { entries, extraCost: 1, searchPreset: 'fine', maxTotalRolls: 8,
  fourId: byName('星之碑'), twoId: byName('啄木鸟电音') }
const teamSlots = structuredClone(f.teamSlots)
const slotPanels = {get value() {return {owner:teamSlots[0].panelSources}}}
const { configuredTeamIssue } = await import('@shared/schemeValidation.js')
const ref = value => ({ value })
const flowArchive = ref(normalizeSingleFlow(initial.map(({flow}) => ({flow}))))
const flowPreparation = ref(initial.map(slot => slot.prepared))
const catalogSnapshot = ref(await readCatalogSnapshot(storage))
let savedId
const page = bindVueFunctions(new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
  ['prepareTheory', 'applyUnifiedImport', 'prepareSlotPanels', 'applyTeamSlots', 'cloneTeamSlots',
    'captureSchemeEntry', 'captureSchemeSlotPanels', 'cloneDraftAsPlainJson', 'refreshCatalogSnapshot'], {
    calculatorBuffStore: {customSkills:[]}, reviewGainTargets: panel => panel,
    teamSlots, slotPanels, configuredTeamIssue, showWorkspaceNotice: assert.fail, flowArchive, flowPreparation,
    agents: ref(f.agents), wengines: ref([]), driveDiscs: ref(discs),
    activeSlot: ref(0), activeAgent: ref(agent), selectedBangbooId: ref('none'), bangbooRefine: ref(1),
    activeHistoryId: ref(''), schemeList: ref([]), skillFlowPanelSource: ref('config'), panelCalcMode: ref('optimal'),
    catalogSnapshot, catalogNameConflictType, catalogExpectedFromSnapshot, historyMessage: ref(''),
    createCatalogSchemeV4: async input => {
      assert.equal(input.makeCurrent, false)
      const created = await createCatalogSchemeV4({ ...input, storage })
      savedId = created.entry.id
      return created
    },
    readCatalogSnapshot: () => readCatalogSnapshot(storage), CalculatorV4WriteRejectedError, StorageVersionConflictError,
    captureSchemePanelState: () => ({ enemyInput: contextInput.enemyInput, externalPanel: f.panels.owner }),
    captureSchemeEnvironmentState: () => ({}), staggerPhase: ref('stagger'), multiSlotBuffSelection: { team: { enabledIds: {}, stacksByEffectId: {} }, bySlot: {} },
    canEditWorkspace: () => true,
    panelCalcSectionRef: ref(null), buffPickerSlotOptions: ref([]), skillTalentLevelsByAgent: {}, nextTick,
    createEmptyAffixCounts, normalizeAffixDriveDiscMainStats, fillPanelStatsDefaults, resetSchemeExcludedPanelFields,
    restoreFifthElement, restoreAffixPanelPrecision, resolveActivePanel, writePanelSource, writeAffixInputsIntoSource,
    fillSkillTalentLevels, isDefaultSkillTalentLevels, theoryModeNames, buildTheoryEquipment, describeStorageFailure: String,
  })

function calculate(slots = initial) {
  const src = teamSlots[0].panelSources
  const { hits } = resolveFlow({ teamSlots, slots, findSkill: id => id === skill.id ? skill : null })
  assert.equal(hits.length, elements.length)
  const runtime = createBuffCalculationRuntime({ ...args, contextInput: {
    ...contextInput, teamSlots, hits, driveDiscMainStats: src.affixDriveDiscMainStats,
    activeSlotPanels: { ...f.panels, owner: resolveActivePanel(src) },
  } })
  return hits.map(hit => {
    const detail = runtime.getHitDetail(hit).evaluation
    assert.equal(runtime.getHitNumbers(hit).total, detail.total)
    assert.deepEqual(detail.dmgBonusSources.map(s => [s.kind, s.amount]),
      detail.eventElement === teamSlots[0].discBuild.element ? [['slot5', 30], ['agent', 15]] : [['agent', 15]])
    return { element: detail.eventElement, multiplier: detail.result.dmgMultiplier, perHit: detail.perHit, total: detail.total }
  })
}
async function reopen(id) {
  storage.close()
  storage = open()
  const { entry } = await storage.readScheme(id)
  const original = JSON.stringify(entry)
  const team = page.cloneTeamSlots(entry.teamSlots)
  const restored = page.prepareSlotPanels(entry.slotPanels, team)
  page.applyTeamSlots(team)
  teamSlots[0].panelSources = restored.owner
  assert.equal(JSON.stringify(entry), original)
  return entry
}
async function reconfirm(expected) {
  let confirmed = 0
  const view = await mountCalculatorComponent('UnifiedPresetPicker', {
    arcade: true, initialTab: 'panel', open: false, agents: f.agents, wengines: [], driveDiscs: discs,
    teamSlots, activeSlot: 0,
    onConfirm: value => {
      assert.equal(value.discBuild.element, expected)
      page.applyUnifiedImport(value)
      confirmed++
    },
  }, createPinia())
  try {
    await view.setProps({ open: true })
    await view.settle()
    const fifth = [...document.querySelectorAll('.slot-panel-entry label')]
      .find(label => label.textContent.includes('5 号盘主属性')).querySelector('select')
    assert.equal(fifth.value, expected)
    const button = [...document.querySelectorAll('button:enabled')].find(b => b.textContent.trim() === '确认修改')
    assert.ok(button)
    button.click()
    await view.settle()
    assert.equal(confirmed, 1)
  } finally { view.unmount() }
}

try {
  for (const expected of ['火', '冰']) {
    // 三击各一次先还原原故障，再把冰那一行提高到 10 次，验证异属性胜出时不会回填成本属性。
    const rows = flow.map(row => ({ ...row, count: expected === '冰' && row.elementOverride === '冰' ? 10 : 1 }))
    const slots = [{ prepared, flow: rows }, ...initial.slice(1)]
    const archive = normalizeSingleFlow(slots.map(({flow}) => ({flow})))
    const shared = slots.map(slot => slot.prepared)
    flowArchive.value = archive
    flowPreparation.value = shared
    const hits = resolveFlow({ teamSlots, slots, findSkill: () => skill }).hits
    const best = await solveTheoryLoadout({ ...settings, ctx: buildOptimalEvalContext({ ...contextInput, hits }) })
    assert.equal(best.ctx.driveDiscSelection.discBuild.element, expected)
    assert.equal(best.rolls['main:slot5:dmgBonus:' + expected], 1)
    assert.equal(best.rolls['main:slot5:dmgBonus'], undefined)
    const { counts, panelDeltas, valuePerCount, extraGains } = best.values
    const solved = evaluateAffixCounts(best.ctx, counts, panelDeltas, valuePerCount, extraGains)
    assert.equal(solved.grandTotal, best.total)
    const before = JSON.stringify({ teamSlots, slotPanels })
    const plan = page.prepareTheory({ ...best, mode: 'rebuild', index: 0, agentId: 'owner', after: best.panels.after })
    await plan.saveAs('五号盘' + expected)
    assert.equal(JSON.stringify({ teamSlots, slotPanels }), before, '另存不得改动当前配置')
    plan.apply()
    await nextTick()
    const applied = calculate(slots)
    assert.deepEqual(applied.map(row => row.element), elements)
    assert.deepEqual(applied.map(row => row.multiplier), elements.map(el => el === expected ? 1.45 : 1.15))
    assert.equal(applied.reduce((sum, row) => sum + row.total, 0), best.total)
    assert.deepEqual(applied.map(row => [row.element, row.perHit, row.total]),
      solved.eventLines.map(line => [line.eventId, line.perHit, line.total]))
    assert.ok(applied.every(row => row.perHit > 0))
    await reconfirm(expected)
    assert.deepEqual(calculate(slots), applied)
    const entry = await reopen(savedId)
    assert.equal(entry.teamSlots[0].discBuild.element, expected)
    assert.equal(entry.slotPanels.owner.affixDriveDiscMainStats.slot5MainStat, 'dmgBonus')
    const savedSlots = activeFlowVariant(entry.flowVariants).slots
    assert.deepEqual(calculate(savedSlots), applied)
    await reconfirm(expected)
    assert.deepEqual(calculate(savedSlots), applied)
    // 历史方案只有主属性，既可能没有 discBuild，也可能已有其他套装记录。
    const legacy = structuredClone(entry)
    if (expected === '火') delete legacy.teamSlots[0].discBuild
    else delete legacy.teamSlots[0].discBuild.element
    const old = await createCatalogSchemeV4({ storage, entry: { ...legacy, name: '旧档' + expected, id: '' } })
    const oldEntry = await reopen(old.entry.id)
    assert.equal(oldEntry.teamSlots[0].discBuild?.element, undefined, '禁止就地改写原件')
    assert.equal(teamSlots[0].discBuild.element, '火')
    const restored = calculate(savedSlots)
    assert.deepEqual(restored.map(row => row.multiplier), [1.45, 1.15, 1.15])
    await reconfirm('火')
    assert.deepEqual(calculate(savedSlots), restored)
    catalogSnapshot.value = await readCatalogSnapshot(storage)
    console.log('PASS 挽昼五号盘', expected, '求解、应用、另存、编辑与重载逐击一致', best.total, '旧档按本元素')
  }
} finally {
  storage.close()
  await disposeStatsDomHarness()
}
