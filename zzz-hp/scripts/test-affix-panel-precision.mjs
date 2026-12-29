import assert from 'node:assert/strict'
import { createDefaultExternalPanel, createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { createEmptyAgentBasePanel, createEmptyWengineAdvancedStats } from '../src/utils/calculatorUi.ts'
import { applyPanelDeltas } from '../src/utils/affixLibrary.ts'
import { buildAllocationRows } from '../src/utils/affixOptimizer.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { buildTheoryEquipment } from '../src/utils/theoryEquipment.ts'
import { loadoutProblem } from '../src/utils/theoryLoadout.ts'
import {
  applyAffixCountsOntoExternalPanel, computeExternalPanelFromAffixes, firstPanelDifference,
  restoreAffixPanelPrecision, roundPanelValue,
} from '../src/utils/affixPanelCalc.ts'
import { roundCalc } from '../src/utils/calcNumberFormat.ts'
import { restoreSlotConfiguration } from '../src/utils/restoreSlotConfiguration.ts'

// 挽昼、蜃炎梦火、星之碑 + 呼啸沙龙。复现 36 档重建结果 2873.384 被错误拦截。
const basePanel = { ...createEmptyAgentBasePanel(), def: 441, critRate: 33.8, critDmg: 50, anomalyControl: 78 }
const advancedStats = { ...createEmptyWengineAdvancedStats(), externalDefPercent: 48 }
const wengine = { id: 'Dragonfire_Mirage', baseAtk: 0, baseDef: 446, advancedStats }
const driveDiscs = [
  { id: 'Monument_of_the_Star', twoPieceMods: { externalDefPercent: 16 } },
  { id: 'SuitWutheringSalon', twoPieceMods: { dmgBonus: 10 } },
]
const driveDiscSelection = { fourPieceDriveDiscId: driveDiscs[0].id, twoPieceDriveDiscId: driveDiscs[1].id }
const mains = { slot4MainStat: 'externalDefPercent', slot5MainStat: 'dmgBonus', slot6MainStat: 'externalDefPercent' }
const ctx = { mainAgentElement: '火', agentBase: basePanel, wengineBaseAtk: 0, wengineBaseDef: 446, wengineAdvanced: advancedStats,
  driveDiscs, driveDiscMainStats: mains, driveDiscSelection }
const base = computeExternalPanelFromAffixes({ ...ctx, affixCounts: createEmptyAffixCounts() })
const counts = { ...createEmptyAffixCounts(), critRate: 25, defPercent: 9 }
const after = applyPanelDeltas(base, { critRate: 60, defPercent: 43.2 }, { def: 887 })
const computed = computeExternalPanelFromAffixes({ ...ctx, affixCounts: counts })
assert.equal(after.def, 2873.384)
assert.equal(after.critRate, 93.8)
assert.equal(firstPanelDifference(computed, after), undefined)
assert.deepEqual(applyAffixCountsOntoExternalPanel(base, counts, { hp: 0, atk: 0, def: 887 }), computed)
const rows = buildAllocationRows(createGameAffixLibraryEntries(), {
  'main:slot4:externalDefPercent': 1, 'main:slot5:dmgBonus': 1, 'main:slot6:externalDefPercent': 1,
  'substat:critRate': 25, 'substat:defPercent': 9,
})
const request = { ctx, rows, after, mode: 'rebuild' }
const patch = buildTheoryEquipment(request)
assert.equal(patch.gear.discBuild.element, '火')
assert.throws(() => buildTheoryEquipment({ ...request, ctx: { ...ctx, mainAgentElement: '' } }), /缺少增伤元素/)
assert.equal(patch.sources.affixDerivedPanel.def, 2873.384)
assert.deepEqual(patch.sources.affixCounts, counts)
assert.throws(() => buildTheoryEquipment({ ...request, after: { ...after, def: 2873.38 } }),
  /防御力.*2,873\.38.*2,873\.384/, '求解结果按四位精度校验')

const slot = { agentId: 'sunbringer', wengineId: wengine.id, ...driveDiscSelection }
const inputs = {
  agents: [{ id: slot.agentId, basePanel }], wengines: [wengine], driveDiscs, slot,
  overrideAffix: { affixCounts: counts, affixDriveDiscMainStats: mains },
}
const roundedPanel = Object.freeze({ ...computed, def: 2873.38 })
const restored = restoreAffixPanelPrecision(inputs, roundedPanel)
assert.deepEqual(restored, computed)
assert.equal(roundedPanel.def, 2873.38, '只恢复副本，原记录不变')
const inconsistent = { ...roundedPanel, critDmg: computed.critDmg + 0.0001 }
assert.equal(restoreAffixPanelPrecision(inputs, inconsistent), inconsistent, '另一项不符时不修正任何字段')
for (const selected of [
  { active:'affixDerived' }, { active:'imported' },
  { active:'imported', importedPanel:createDefaultExternalPanel() },
]) {
  const sources = { ...selected, affixDerivedPanel:inconsistent, ...inputs.overrideAffix }
  const notices = restoreSlotConfiguration([{ ...slot, panelSources:sources }], inputs)
  assert.match(notices.join(),/槽位 1.*不一致.*保留原值.*核对/)
  assert.equal(sources.affixDerivedPanel.critDmg,inconsistent.critDmg)
}
assert.equal(restoreAffixPanelPrecision({ ...inputs, wengines: [] }, roundedPanel), roundedPanel)
assert.equal(restoreAffixPanelPrecision({ ...inputs, driveDiscs: [] }, roundedPanel), roundedPanel)
assert.equal(restoreAffixPanelPrecision({ ...inputs, overrideAffix: undefined }, roundedPanel), roundedPanel)
for (const missing of ['none','driveDiscs','wengines','agents','counts']) {
  const catalog = { ...inputs }
  const sources = { active:'affixDerived', affixDerivedPanel:roundedPanel, ...inputs.overrideAffix }
  if (missing === 'counts') sources.affixCounts = {critRate:25}
  else if (missing !== 'none') catalog[missing] = []
  const notices = restoreSlotConfiguration([{ ...slot, panelSources:sources }], catalog)
  if (missing === 'none') {
    assert.deepEqual(notices,[])
    assert.equal(sources.affixDerivedPanel.def,computed.def)
  } else {
    assert.match(notices.join(),/槽位 1.*沿用原值.*未重算/)
    assert.equal(sources.affixDerivedPanel.def,roundedPanel.def)
  }
}
const partial = { ...inputs.overrideAffix, affixDriveDiscMainStats: { ...mains, slot5MainStat: '' } }
assert.equal(restoreAffixPanelPrecision({ ...inputs, overrideAffix: partial }, { ...roundedPanel, dmgBonus: 10 }).def, computed.def)
assert.equal(restoreAffixPanelPrecision({ ...inputs, overrideAffix: partial }, roundedPanel), roundedPanel, '空位不能补出面板里的增伤')
// 1.29496 直接保留两位为 1.29。先保留四位得到 1.295，再转两位会误判直接舍入值。
const boundary = { ...inputs, agents: [{ id: slot.agentId, basePanel: { ...basePanel, energyRegen: 1.29496 } }] }
const roundedBoundary = { ...roundedPanel, energyRegen: 1.29 }
assert.equal(restoreAffixPanelPrecision(boundary, roundedBoundary).energyRegen, 1.295)
const doubleRounded = { ...roundedPanel, energyRegen: 1.3 }
assert.equal(restoreAffixPanelPrecision(boundary, doubleRounded), doubleRounded)
const source = { ...inputs.overrideAffix, active: 'affixDerived', affixDerivedPanel: roundedPanel }
const panelContext = { ...inputs, teamSlots: [slot], mainSlotIndex: 0 }
assert.equal(loadoutProblem({ ...ctx, panelContext, mainBaseExternalPanel: roundedPanel }, source), '')
assert.match(loadoutProblem({ ...ctx, panelContext, mainBaseExternalPanel: inconsistent },
  { ...source, affixDerivedPanel: inconsistent }), /不一致/)

// 锋御基础锐爆只参与最终面板/展示，不写进局外推导基准；旧词条导入面板（0）不能被判定为不一致。
const fengyuBase = { ...basePanel, sharpenCritDmgBonus: 150 }
const fengyuInputs = { ...inputs, agents: [{ id: slot.agentId, basePanel: fengyuBase }] }
const fengyuComputed = computeExternalPanelFromAffixes({ ...ctx, agentBase: fengyuBase, affixCounts: counts })
assert.equal(fengyuComputed.sharpenCritDmgBonus, 0)
assert.equal(firstPanelDifference(fengyuComputed, computed), undefined)
assert.equal(loadoutProblem(
  { ...ctx, agentBase: fengyuBase, panelContext: { ...panelContext, agents: fengyuInputs.agents }, mainBaseExternalPanel: computed },
  { ...inputs.overrideAffix, active: 'affixDerived', affixDerivedPanel: computed },
), '', '锋御基础锐爆不触发当前配装与已保存面板不一致')

// 主属性与游戏截断保留原语义，不能把接近下一整数的异常掌控上舍。
assert.equal(applyPanelDeltas({ ...base, anomalyControl: 99.99996 }, { anomalyControl: 1 }, { anomalyControl: 0 }).anomalyControl, 99)
assert.equal(roundPanelValue(99.123456), roundCalc(99.123456))
assert.equal(applyPanelDeltas({ ...base, def: 10 }, { defPercent: 1.23456 }, { def: 100 }).def, 11.2346)
console.log('PASS 词条四位精度、重建防御、两位舍入面板恢复、真实差异拦截和异常掌控截断')
