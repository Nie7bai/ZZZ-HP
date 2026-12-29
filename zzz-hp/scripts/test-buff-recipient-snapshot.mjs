import assert from 'node:assert/strict'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import {
  bindPanelBuffSelections, collectAllBuffEffects, collectEventCandidateEffects, collectPanelBuffMods,
  createEmptyMultiSlotBuffSelection, invalidateBuffCatalogCache, resolveLoadoutSelection, resolvePanelBuffSelectionForSlot,
} from '../src/utils/panelBuffCalc.ts'
import { chooseRecipient, recipientKey } from '../src/utils/singleBuffRecipient.ts'
import { buildEventPanelContext, buildOptimalEvalContext, optimalHitDependsOnMainAffixPanel, withAffixLibraryExtraGains } from '../src/utils/optimalAffixAlloc.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { extraCard, makePanelCtx, mindscapeWithEffects, testAgent, testSlot } from './_effectPipelineHarness.mjs'

// 两把音擎用同号效果。换装备不能串用人选，换回时仍读取原装备自己的选择。
const agents = ['first', 'second', 'provider', 'replacement'].map(id => testAgent(id))
const teamSlots = agents.slice(0, 3).map(agent => testSlot(agent.id))
const multi = createEmptyMultiSlotBuffSelection()
const wengines = ['one', 'two'].map(id => ({
  id, name: id, profession: agents[2].profession, refinementBuffs: [],
  fixedBuffs: mindscapeWithEffects([createEmptyBuffEffect({
    id: 'shared', stat: 'atk', value: 100, applyTarget: 'single', enabledDefault: true,
  })])[0],
}))
teamSlots[2].wengineId = 'one'
const context = makePanelCtx({ agents, teamSlots, wengines, slotBuffSelections: multi })
const [item] = collectAllBuffEffects(context)
const pick = slot => chooseRecipient(multi.team, item.effect, teamSlots, 2, slot)
pick(0)
const key = recipientKey(item.effect)
let reads = 0
multi.team.singleRecipients[key] = new Proxy(multi.team.singleRecipients[key], {
  get(target, prop) {
    if (prop === 'providerId') reads++
    return target[prop]
  },
})
const bound = bindPanelBuffSelections(context)
const at = (ctx, slot) => ({
  ...ctx, mainSlotIndex: slot, buffSelection: resolvePanelBuffSelectionForSlot(ctx, slot),
})
const candidates = ctx => [0, 1, 2].map(slot => collectEventCandidateEffects(at(ctx, slot)).items.length)
const afterBind = reads
assert.deepEqual(candidates(bound), [1, 0, 0])
assert.deepEqual(candidates({ ...bound, rowBuffOverride: { disabledEffectIds: [item.effect.id] } }), [0, 0, 0])
assert.ok(afterBind > 0 && reads === afterBind, '目标身份只在绑定时验证，逐行筛选不再读取原始人选')
assert.deepEqual([0, 1, 2].map(slot => collectPanelBuffMods(at(bound, slot)).atk), [100, 0, 0])
teamSlots[0].agentId = 'replacement'
assert.deepEqual(candidates(bound), [0, 0, 0])
teamSlots[0].agentId = 'first'
teamSlots[2].wengineId = 'two'
assert.deepEqual(candidates(bound), [0, 0, 0])
teamSlots[2].wengineId = 'one'
assert.deepEqual(candidates(bound), [1, 0, 0])
pick(1)
const rebound = bindPanelBuffSelections(context)
assert.deepEqual(candidates(rebound), [0, 1, 0])
assert.deepEqual(candidates(bound), [1, 0, 0], '旧快照仍按旧选择计算')
const edited = { ...bound, buffSelection: resolveLoadoutSelection(context, 0, [item]) }
assert.equal(collectEventCandidateEffects(edited).items.length, 0, '显式传入新选择时旧绑定失效')
pick(null)
assert.deepEqual(candidates(bindPanelBuffSelections(context)), [0, 0, 0])
pick(2)
const self = bindPanelBuffSelections(context)
assert.deepEqual(candidates(self), [0, 0, 1])
wengines[0].fixedBuffs.effectBlocks[0].effects[0].singleTeammateOnly = true
invalidateBuffCatalogCache()
assert.deepEqual(candidates(self), [0, 0, 0], '同号效果重载成仅限队友后必须重新校验')
console.log('单人绑定随配置快照复用，行禁用、原地换人、换装与改选互相隔离')

// 候选词条追加到页级卡片后，事件配置和转模依赖都应复用最终目录的受益槽。
const fixture = eventFixture({
  damageType: 'normal', sourceSlot: 1,
  effects: [createEmptyBuffEffect({
    id: 'single-convert', stat: 'dmgBonus', kind: 'convert', applyTarget: 'single', enabledDefault: true,
    convert: { from: 'atk', panelSource: 'external', ratioPercent: 10, initialBase: 0, cap: null },
  })],
})
const gift = fixture.items[0].effect
const selected = createEmptyMultiSlotBuffSelection()
chooseRecipient(selected.team, gift, fixture.teamSlots, 1, 0)
const base = buildOptimalEvalContext(eventRuntimeInput(fixture, { contextInput: {
  mainSlotIndex: 1, slotBuffSelections: selected, extraGains: [extraCard('page', { value: 5 })],
} }).contextInput)
const added = extraCard('affix-gain:trial', { stat: 'critDmg', value: 10 })
const choice = base.panelContext.slotBuffSelections.team.singleRecipients[recipientKey(gift)]
const providerId = choice.providerId
let identityReads = 0
Object.defineProperty(choice, 'providerId', { enumerable: true, get() { identityReads++; return providerId } })
const merged = withAffixLibraryExtraGains(base, [added])
const afterMerge = identityReads
for (const hit of fixture.hits) {
  for (const slot of [0, 1]) {
    const event = buildEventPanelContext(merged, null, hit, slot, true)
    const effects = collectEventCandidateEffects(event).items
    assert.equal(effects.some(item => item.effect.id === gift.id), slot === 0)
    assert.equal(effects.some(item => item.blockId === 'page'), slot === 0)
    assert.equal(effects.some(item => item.blockId === added.id), slot === 1)
  }
  assert.equal(optimalHitDependsOnMainAffixPanel(merged, hit), true)
}
assert.equal(identityReads, afterMerge, '合并完成后，逐行配置和转模依赖不得再验证人选')
assert.equal(merged.panelContext.extraGains, merged.extraGains)
assert.equal(withAffixLibraryExtraGains(base, []), base)
assert.equal(added.applySlot, 0)
assert.equal(base.panelContext.extraGains.length, 1)
const override = buildEventPanelContext(merged, null, fixture.hits[0], 0, true)
override.buffSelection = { ...override.buffSelection, singleRecipients: {} }
assert.equal(collectEventCandidateEffects(override).items.some(item => item.effect.id === gift.id), false)
console.log('追加词条按最终目录绑定，保留手工目标、原始快照与临时覆盖')
