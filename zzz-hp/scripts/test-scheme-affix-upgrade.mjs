import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { bindVueFunctions } from './_vueSetupHarness.mjs'
import { restoreFifthElement } from '../src/utils/driveDiscBuild.ts'
import { fillPanelStatsDefaults, normalizeAffixDriveDiscMainStats, resetSchemeExcludedPanelFields, createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { createEmptyAgentBasePanel, createEmptyWengineAdvancedStats } from '../src/utils/calculatorUi.ts'
import { computeExternalPanelFromTeamSlot, restoreAffixPanelPrecision } from '../src/utils/affixPanelCalc.ts'
import { loadoutProblem } from '../src/utils/theoryLoadout.ts'
import { writeAffixInputsIntoSource } from '../src/utils/agentPanelSources.ts'
import { buildTheoryEquipment } from '../src/utils/theoryEquipment.ts'
import { buildAllocationRows } from '../src/utils/affixOptimizer.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { createCalculatorStorage, StorageVersionConflictError } from '../src/utils/calculatorStorage.ts'
import { exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'

const factory = new IDBFactory()
const open = (databaseName = 'affix-upgrade') => createCalculatorStorage({ factory, databaseName })
let db = open()
const basePanel = { ...createEmptyAgentBasePanel(), hp: 6200, atk: 745, def: 441, critRate: 33.8, critDmg: 50, anomalyControl: 152 }
const advancedStats = { ...createEmptyWengineAdvancedStats(), externalDefPercent: 48, impactPercent: null, anomalyControlPercent: 8 }
const catalog = {
  agents: ['a', 'b'].map(id => ({ id, name: id, element: '火', basePanel })),
  wengines: [{ id: 'engine', baseAtk: 0, baseDef: 446, advancedStats }],
  driveDiscs: [{ id: 'set', twoPieceMods: { externalDefPercent: 16 } }],
}
const slot = { agentId: 'a', rank: 0, wengineId: 'engine', wengineRefine: 1, fourPieceDriveDiscId: 'set', twoPieceDriveDiscId: 'none' }
const mains = { slot4MainStat: 'externalDefPercent', slot5MainStat: 'dmgBonus', slot6MainStat: 'anomalyControl' }
const counts = { ...createEmptyAffixCounts(), defPercent: 9 }
const inputs = { ...catalog, slot, overrideAffix: { affixCounts: counts, affixDriveDiscMainStats: mains } }
const panel = computeExternalPanelFromTeamSlot(inputs)
const old = { ...panel, def: Number(panel.def.toFixed(2)), impact: 0, anomalyControl: 209.76 }
const source = { ...inputs.overrideAffix, active: 'affixDerived', affixDerivedPanel: old,
  importedPanel: { ...panel, atk: 8765 }, importedConvertBaked: { atk: 123 } }
const ctx = { mainAgentElement: '火', agentBase: basePanel, wengineBaseAtk: 0, wengineBaseDef: 446, wengineAdvanced: advancedStats,
  driveDiscs: catalog.driveDiscs, driveDiscMainStats: mains, driveDiscSelection: slot,
  panelContext: { ...catalog, teamSlots: [slot], mainSlotIndex: 0 } }
const problem = s => loadoutProblem({ ...ctx, mainBaseExternalPanel: restoreAffixPanelPrecision(inputs, s.affixDerivedPanel) }, s)
assert.match(problem(source), /不一致/)
const append = s => buildTheoryEquipment({ ctx, mode: 'append',
  rows: buildAllocationRows(createGameAffixLibraryEntries(), { 'substat:pen': 1 }),
  after: { ...s.affixDerivedPanel, pen: s.affixDerivedPanel.pen + 9 } }, s)
assert.throws(() => append(source), /无法完整还原/)
const scheme = name => ({ id: '', name, folder: '', order: 1, savedAt: 1, teamSlots: [slot, { ...slot, agentId: 'b' }],
  slotPanels: { a: source, b: { ...source, active: 'imported' } }, activeSlot: 0, selectedBangbooId: 'none',
  bangbooRefine: 1, panelCalcMode: 'panel', panelState: { externalPanel: old, enemyInput: {} },
  slots: [{ prepared: [], flow: [] }, { prepared: [], flow: [] }] })
const a = await db.createSchemeV4({ entry: scheme('防御/暴击'), makeCurrent: true })
const b = await db.createSchemeV4({ entry: scheme('B'), makeCurrent: false })
const original = await db.readFullSnapshot()
const { previewAffixUpgrades, saveAffixUpgrades } = await import('../src/utils/schemeAffixUpgrade.ts')
const preview = () => previewAffixUpgrades(db, catalog)
const first = await preview()
assert.equal(first.candidates.length, 2)
const ids = [a.entry.id, b.entry.id]
assert.deepEqual(await db.readFullSnapshot(), original, '预览不修改原件和草稿')
const peer = open()
await peer.overwriteSchemeV4({ schemeId: b.entry.id, expectedSchemeRevision: b.schemeRevision,
  entry: { ...b.entry, panelState: { ...b.entry.panelState, enemyInput: { enemyLevel: 70 } } } })
await assert.rejects(saveAffixUpgrades(db, first, ids), StorageVersionConflictError)
assert.equal((await db.readSchemeList()).length, 2)
const fresh = await preview()
const before = await db.readFullSnapshot()
const add = IDBObjectStore.prototype.add
let inserts = 0
try {
  IDBObjectStore.prototype.add = function (...args) {
    if (this.name === 'schemes' && ++inserts === 2) throw Error('第二条写入失败')
    return add.apply(this, args)
  }
  await assert.rejects(saveAffixUpgrades(db, fresh, ids))
  assert.equal(inserts, 2)
} finally {
  IDBObjectStore.prototype.add = add
}
assert.deepEqual(await db.readFullSnapshot(), before, '批量写入失败整批回滚')
const result = await saveAffixUpgrades(db, fresh, ids)
assert.equal(result.created.length, 2)
db.close()
db = open()
const stored = await db.readFullSnapshot()
assert.deepEqual(stored.draft, original.draft)
assert.equal(stored.currentSchemeId, original.currentSchemeId)
for (const id of ids) assert.deepEqual(stored.store.schemes[id], before.store.schemes[id])
const copy = stored.store.schemes[result.created.find(x => x.clientKey === a.entry.id).entry.id]
assert.equal(copy.panelState.externalPanel.anomalyControl, 209)
assert.equal(copy.panelState.externalPanel.impact, null)
assert.deepEqual(copy.panelState.externalPanel, panel)
assert.equal(copy.teamSlots[0].discBuild.element, '火')
assert.deepEqual(copy.slotPanels.a.importedPanel, source.importedPanel)
assert.deepEqual(copy.slotPanels.a.importedConvertBaked, source.importedConvertBaked)
assert.deepEqual(copy.slotPanels.b, before.store.schemes[a.entry.id].slotPanels.b)
assert.deepEqual(copy.slots, before.store.schemes[a.entry.id].slots)
assert.equal(problem(copy.slotPanels.a), '')
assert.equal(append(copy.slotPanels.a).sources.affixCounts.pen, 1)
assert.equal((await preview()).candidates.length, 0, '不重复生成')
const exported = await exportDamageCalcHistoryFromStorage([], { storage: db })
const other = open('import')
await importDamageCalcHistoryIntoStorage(exported, { storage: other })
const roundtrip = Object.values((await other.readFullSnapshot()).store.schemes).find(entry => entry.name === copy.name)
assert.equal(problem(roundtrip.slotPanels.a), '')
assert.deepEqual(roundtrip.slotPanels.a.affixDerivedPanel, panel)
const check = async (change, expected) => {
  const test = open('case-' + expected)
  const entry = structuredClone(scheme('case'))
  change(entry, entry.slotPanels.a, entry.teamSlots[0])
  await test.createSchemeV4({ entry })
  const plan = await previewAffixUpgrades(test, catalog)
  if (expected === 'review') assert.equal(plan.candidates[0].review, true)
  else if (expected === 'element') assert.equal(plan.candidates[0].entry.teamSlots[0].discBuild.element, '冰')
  else if (expected === 'empty') assert.equal(plan.candidates[0].entry.slotPanels.a.affixDriveDiscMainStats.slot5MainStat, '')
  else if (expected === 'blank') assert.equal(plan.candidates[0].entry.slotPanels.a.affixCounts.pen, 0)
  else assert.equal(plan.candidates.length, 0, expected)
  test.close()
}
await check((_, s) => { s.active = 'imported' }, '手填面板')
await check((_, s) => { delete s.affixCounts.pen }, '副词条不全')
await check((_, s) => { s.affixCounts.pen = -1 }, '非法负值')
await check((_, s) => { s.affixCounts.pen = '坏值' }, '非空非法值')
await check((_, s) => { s.affixCounts.pen = ''; s.affixDerivedPanel = panel }, 'blank')
assert.equal(writeAffixInputsIntoSource(source, { affixCounts: { ...counts, defFlat: '' } }).affixCounts.defFlat, 0)
await check((_, s) => { s.affixDriveDiscMainStats.slot5MainStat = 'critDmg' }, '主属性非法')
await check((_, s) => { delete s.affixDriveDiscMainStats }, 'empty')
await check((_, s) => { s.affixDerivedPanel.hp += 1200 }, 'review')
await check((_, s, t) => { t.wengineId = 'deleted' }, '音擎不存在')
await check((_, s, t) => { t.fourPieceDriveDiscId = 'deleted' }, '套装不存在')
await check((_, s, t) => { t.discBuild = { individual: false, element: '冰', pieces: [], extraPairs: [] } }, 'element')
const mixed = { ...scheme('混合旧配装'), id: 's:/混合旧配装', panelCalcMode: 'affix', teamSlots: [slot],
  anomalySlotPanels: { a: old }, slotPanels: { a: { ...inputs.overrideAffix, active: 'affixDerived' } } }
const prior = open('mixed-original')
await prior.createSchemeV4({ entry: mixed })
const file = open('mixed-import')
await importDamageCalcHistoryIntoStorage(JSON.stringify({ type: 'zzz-hp-schemes', version: 4, dirs: {},
  schemes: { [mixed.id]: mixed } }), { storage: file, mode: 'merge' })
const previewStored = await previewAffixUpgrades(prior, catalog)
const previewFile = await previewAffixUpgrades(file, catalog)
assert.equal(previewFile.candidates.length, 1)
assert.equal(previewStored.candidates.length, 1, JSON.stringify(previewStored.skipped))
assert.deepEqual(previewStored.candidates[0].entry.slotPanels, previewFile.candidates[0].entry.slotPanels)
assert.ok(!previewStored.candidates[0].entry.anomalySlotPanels)
assert.ok(Object.values((await prior.readFullSnapshot()).store.schemes)[0].anomalySlotPanels)
prior.close()
file.close()
peer.close()
db.close()
other.close()
console.log('通过旧配装转换、应用、跨页冲突、整批回滚、重开与方案包往返')

const partial = structuredClone(mixed)
partial.anomalySlotPanels.a.pen = 27
delete partial.slotPanels.a.affixCounts.pen
for (const mode of ['merge', 'replace']) {
  const storage = open('partial-' + mode)
  await importDamageCalcHistoryIntoStorage(JSON.stringify({ type: 'zzz-hp-schemes', version: 4, dirs: {},
    schemes: { [partial.id]: partial } }), { storage, mode })
  storage.close()
  const restored = open('partial-' + mode)
  const preview = await previewAffixUpgrades(restored, catalog)
  assert.equal(preview.candidates.length, 0, '缺少穿透词条不能按 0 档重算')
  assert.match(preview.skipped[0].reason, /副词条不完整/)
  assert.equal(Object.values((await restored.readFullSnapshot()).store.schemes)[0].slotPanels.a.affixDerivedPanel.pen, 27)
  const loaded = Object.values((await restored.readFullSnapshot()).store.schemes)[0]
  const slotPanels = {}
  const { applySlotPanels } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url), ['applySlotPanels'],
    { slotPanels, teamSlots: loaded.teamSlots, fillPanelStatsDefaults, normalizeAffixDriveDiscMainStats,
      resetSchemeExcludedPanelFields, createEmptyAffixCounts, restoreFifthElement, restoreAffixPanelPrecision,
      agents: { value: catalog.agents }, wengines: { value: catalog.wengines }, driveDiscs: { value: catalog.driveDiscs } },
  )
  applySlotPanels(loaded.slotPanels)
  assert.equal(Object.hasOwn(slotPanels.a.affixCounts, 'pen'), false, '页面恢复时不能把未知穿透档数变成 0')
  await importDamageCalcHistoryIntoStorage(JSON.stringify({ type: 'zzz-hp-schemes', version: 4,
    schemes: { [loaded.id]: { ...loaded, slotPanels } } }), { storage: restored, mode: 'replace' })
  assert.equal((await previewAffixUpgrades(restored, catalog)).candidates.length, 0)
  restored.close()
}
