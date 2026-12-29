import assert from 'node:assert/strict'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import {
  collectAllBuffEffects, collectConvertSourceMarksForSlot, collectConvertSupportSlots,
  collectPanelBuffMods, createEmptyMultiSlotBuffSelection, resolveLoadoutSelection,
} from '../src/utils/panelBuffCalc.ts'
import { buildFlowBuffTableColumns, enabledFlowEffectsBySlot } from '../src/utils/flowBuffTable.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { chooseRecipient } from '../src/utils/singleBuffRecipient.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { extraCard, fixedEffect, makePanel, makePanelCtx, mindscapeWithEffects, testAgent, testSlot } from './_effectPipelineHarness.mjs'

// 2 号提供可指定队友的转模。目录、手动选择、行开关和实际贡献分别验证。
const agents = ['owner', 'power', 'other'].map(id => testAgent(id))
const panels = { owner: makePanel({ atk: 1000 }), power: makePanel({ atk: 2000 }), other: makePanel({ atk: 3000 }) }
const f = eventFixture({
  damageType: 'normal', sourceSlot: 1, agents, panels,
  effects: [createEmptyBuffEffect({
    id: 'designated', kind: 'convert', stat: 'dmgBonus', applyTarget: 'single', singleTeammateOnly: true,
    convert: { from: 'atk', panelSource: 'external', ratioPercent: 1, initialBase: 0, cap: null },
  })],
})
const multi = createEmptyMultiSlotBuffSelection()
const ctx = { ...f.panelContext, slotBuffSelections: multi }
const items = collectAllBuffEffects(ctx)
const effect = items[0].effect
const id = effect.id
const choose = slot => chooseRecipient(multi.team, effect, ctx.teamSlots, 1, slot)
const slotLabels = agents.map(agent => agent.name)
function view(slot) {
  return {
    ...ctx, mainSlotIndex: slot, buffSelection: resolveLoadoutSelection(ctx, slot, items),
    panelSourceValuesBySlot: new Map([[1, { external: panels.power }]]),
  }
}
function checkRecipient(expected) {
  const [column] = buildFlowBuffTableColumns({ items, slotLabels, teamSlots: ctx.teamSlots, recipientSelection: multi.team })
  assert.deepEqual(column.beneficiarySlots, expected == null ? [] : [expected])
  const enabled = enabledFlowEffectsBySlot(items, ctx)
  const slots = [0, 1, 2]
  const recipients = column.beneficiarySlots
  assert.deepEqual({
    panel: slots.map(s => collectPanelBuffMods(view(s)).dmgBonus),
    flow: slots.filter(s => enabled.get(s).has(id)),
    supports: slots.filter(s => collectConvertSupportSlots(view(s)).length),
    marks: slots.filter(s => collectConvertSourceMarksForSlot(view(s), 1).length),
  }, { panel: slots.map(s => s === expected ? 20 : 0), flow: recipients, supports: recipients, marks: recipients })
}
checkRecipient(null)
choose(0)
checkRecipient(0)
const runtime = () => createBuffCalculationRuntime(eventRuntimeInput(f, { contextInput: { slotBuffSelections: multi } }))
const selected = runtime()
const hit = f.hits[0]
const off = { ...hit, buffOverride: { disabledEffectIds: [id] } }
const boosted = selected.getHitNumbers(hit).total
const base = selected.getHitNumbers(off).total
assert.ok(boosted > base && base > 0)
assert.equal(selected.getHitDetail(hit).evaluation.total, boosted)
assert.equal(selected.getHitDetail(off).evaluation.total, base)
assert.equal(selected.getHitConfiguration(0, off)[id].amount, 20, '行禁用后配置值仍可见')
choose(2)
checkRecipient(2)
const other = runtime()
assert.equal(other.getHitNumbers(hit).total, base)
assert.equal(other.getHitDetail(hit).evaluation.total, base)
const records = other.getHitDetail(hit).evaluation.effectRecords.filter(record =>
  record.effectId === id && record.beneficiarySlot === 0)
assert.ok(records.length && records.every(record => record.status === 'target-mismatch' && !record.usedInputs.length))
assert.equal(other.getHitConfiguration(0, hit)[id], undefined)
assert.equal(selected.getHitNumbers(hit).total, boosted, '已捕获的配置不随新选择改变')
ctx.teamSlots[2].agentId = 'replacement'
checkRecipient(null)
assert.equal(collectAllBuffEffects(ctx).length, 1, '失效后选择器仍能重新指定对象')
assert.equal(collectConvertSourceMarksForSlot(view(0), 1, { requireEnabled: false }).length, 1)
console.log('单人转模的目录、选择、依赖、流程、配置与实际伤害一致')

// 一个提供者同时给自己、队友和全队加成。另有独立卡片读 3 号攻击、只给 1 号。
const provider = testAgent('provider', { mindscapeBuffs: mindscapeWithEffects([
  fixedEffect('self', 'atk', 10), fixedEffect('team', 'atk', 100, { applyTarget: 'team' }),
  fixedEffect('others', 'atk', 20, { applyTarget: 'teammates' }),
]) })
const mixed = makePanelCtx({
  agents: [agents[0], provider, agents[2]],
  teamSlots: [testSlot('owner'), testSlot('provider'), testSlot('other')],
  extraGains: [extraCard('cross', { kind: 'convert', stat: 'atk', convert: effect.convert },
    { sourceSlot: 2, applySlot: 0 })],
})
const bySlot = slot => collectAllBuffEffects({ ...mixed, mainSlotIndex: slot })
const attack = (slot, atk = 3000) => collectPanelBuffMods({
  ...mixed, mainSlotIndex: slot, panelSourceValuesBySlot: new Map([[2, { external: { atk } }]]),
}).atk
const shared = slot => bySlot(slot).find(item => item.effect.applyTarget === 'team')
assert.equal(shared(0).effect, shared(1).effect)
assert.equal(shared(0).group, '队友')
assert.equal(shared(1).group, '全队（含自身）')
assert.deepEqual([0, 1, 2].map(slot => attack(slot)), [150, 110, 120])
assert.equal(attack(0, 1000), 130, '缓存命中后仍从 3 号实时取值')
mixed.teamSlots[1].agentId = ''
assert.deepEqual([attack(0), attack(2)], [30, 0])
mixed.teamSlots[1].agentId = provider.id
assert.deepEqual([attack(0), attack(2)], [150, 120])
console.log('自身、队友、全队与额外卡片共享槽位索引，换人和实时转模互不污染')
