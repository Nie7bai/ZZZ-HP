import assert from 'node:assert/strict'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { fixedEffect, makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { collectAllBuffEffects, createEmptyMultiSlotBuffSelection } from '../src/utils/panelBuffCalc.ts'
import { chooseRecipient } from '../src/utils/singleBuffRecipient.ts'
import { getHitSkipReason, resolveFlow, resolveSkillPreviews } from '../src/utils/resolvedHit.ts'
import { effectRecipientNote, resolveRowBeneficiarySlots } from '../src/utils/flowBuffTable.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'

// 两个槽位使用相同角色和同一张基础面板。只改变 3 号指定的受益槽，隔离事件归属与存档问题。
const f = eventFixture({
  agents: [testAgent('owner'), testAgent('owner'), testAgent('support')],
  panels: { owner: makePanel({ atk: 1000 }), support: makePanel() },
  sourceSlot: 2, damageType: 'normal',
  effects: [createEmptyBuffEffect({ id: 'gift', stat: 'dmgBonus', value: 20, applyTarget: 'single', enabledDefault: true })],
})
const { teamSlots, skill } = f
const slots = [0, 1].map(index => ({
  prepared: [{ id: 'preview-' + index, skillId: skill.id, skillSource: skill.source }],
  flow: [{ id: 'hit-' + index, ownerAgentId: 'owner', skillId: skill.id, skillSource: skill.source,
    count: 1, staggerPhase: 'normal', critMode: 'expected' }],
}))
const input = { slots, teamSlots, findSkill: () => skill }
const { hits } = resolveFlow(input)
const previews = resolveSkillPreviews(input)
const effect = f.items[0].effect
const multi = createEmptyMultiSlotBuffSelection()
const runtime = (target, mainSlotIndex = 0) => {
  chooseRecipient(multi.team, effect, teamSlots, 2, target)
  return createBuffCalculationRuntime(eventRuntimeInput(f, {
    contextInput: { hits, mainSlotIndex, slotBuffSelections: multi },
  }))
}
const neutral = runtime(null)
const base = neutral.getHitNumbers(hits[0]).total
assert.ok(base > 0)
for (const set of [hits, previews]) {
  assert.equal(set.length, 2)
  const boosted = runtime(0).getHitNumbers(set[0]).total
  assert.ok(boosted > base)
  for (const target of [1, 0]) {
    for (const editor of [0, 1, 2]) {
      const r = runtime(target, editor)
      const actual = set.map(hit => r.getHitNumbers(hit).total)
      assert.deepEqual(actual, target === 1 ? [base, boosted] : [boosted, base], '同角色出手按实际槽位取增益')
      assert.deepEqual(set.map(hit => r.getHitDetail(hit).evaluation.total), actual)
      const visible = set.map(hit => !!r.getHitConfiguration(editor, hit)[effect.id])
      assert.deepEqual(visible, [target === 0, target === 1])
      const sameId = { ...set[1], id: set[0].id }
      assert.equal(r.getHitNumbers(sameId).total, actual[1], '事件缓存区分相同编号的不同归属槽位')
    }
  }
  assert.deepEqual([...resolveRowBeneficiarySlots({ hits: set, teamSlots }).values()], [[0], [1]])
}
console.log('流程、准备预览、配置、缓存和伤害详情按真实出手槽取增益')

const growth = {
  ...input,
  teamSlots: teamSlots.map((slot, i) => ({ ...slot, rank: i === 1 ? 5 : 0 })),
  findSkill: () => ({ ...skill, multiplierMode: 'growth', multiplierTalentLevelKey: 'basic',
    damagePercentage: 10000, damagePercentageGrowth: 100 }),
}
for (const set of [resolveFlow(growth).hits, resolveSkillPreviews(growth)]) {
  assert.deepEqual(set.map(h => h.skillTalentLevel), [12, 16], '影画上限必须取出手槽位')
}
const unresolved = { ...hits[0], actorSlots: undefined }
assert.equal(neutral.getHitNumbers(unresolved), null)
assert.match(getHitSkipReason(unresolved, f), /出手槽位/)
assert.equal(neutral.getHitNumbers({ ...hits[0], ownerAgentId: 'missing' }), null)

const anomalyInput = { ...input, findSkill: () => ({ ...skill, damageType: 'anomalyRelease' }) }
const defaultSelf = resolveFlow(anomalyInput).hits[1]
assert.deepEqual(resolveRowBeneficiarySlots({ hits: [defaultSelf], teamSlots }).get(defaultSelf.id), [1])
assert.equal(getHitSkipReason(defaultSelf, f), null)
for (const key of ['anomalyPowerAgentId', 'triggerAgentId']) {
  const explicit = resolveFlow({ ...anomalyInput, slots: [slots[0], {
    flow: [{ ...slots[1].flow[0], [key]: 'owner' }],
  }] }).hits[1]
  assert.match(getHitSkipReason(explicit, f), /多个槽位/)
  assert.equal(neutral.getHitNumbers(explicit), null)
  assert.deepEqual(resolveRowBeneficiarySlots({ hits: [explicit], teamSlots }).get(explicit.id), [1],
    '配置保留确定的出手槽位，不引入猜测的异常槽位')
}

// 强度和触发分别读取不同面板。切换角色后，使用这条攻击增益的乘区也必须随之变化。
const dual = eventFixture({
  damageType: 'anomalyRelease', sourceSlot: 1,
  agents: ['owner', 'power', 'trigger'].map(id => testAgent(id)),
  panels: Object.fromEntries(['owner', 'power', 'trigger'].map((id, i) =>
    [id, makePanel({ atk: 1000 * (i + 1), anomalyReleaseMult: 50 })])),
  effects: [createEmptyBuffEffect({ id: 'attack', stat: 'atk', value: 500, applyTarget: 'self' })],
})
const dualFlow = (power, trigger) => resolveFlow({
  teamSlots: dual.teamSlots, findSkill: () => dual.skill,
  slots: [{ flow: [{ ...slots[0].flow[0], anomalyPowerAgentId: power, triggerAgentId: trigger }] }],
}).hits[0]
const readAttack = dualFlow('power', 'trigger')
const ignoreAttack = dualFlow('trigger', 'power')
const dualRuntime = createBuffCalculationRuntime(eventRuntimeInput(dual))
const [buff] = collectAllBuffEffects({ ...dual.panelContext, mainSlotIndex: 1 })
for (const [hit, expected, used] of [[readAttack, [0, 1, 2], true], [ignoreAttack, [0, 2, 1], false]]) {
  assert.deepEqual(resolveRowBeneficiarySlots({ hits: [hit], teamSlots: dual.teamSlots }).get(hit.id), expected)
  const on = dualRuntime.getHitNumbers(hit).total
  const off = dualRuntime.getHitNumbers({ ...hit, buffOverride: { disabledEffectIds: [buff.effect.id] } }).total
  assert.ok(on > 0 && off > 0)
  assert.equal(on > off, used)
  const detail = dualRuntime.getHitDetail(hit).evaluation
  assert.equal(on, detail.total)
  assert.equal(detail.effectRecords.some(r => r.effectId === buff.effect.id && r.usedInputs.length), used)
}
const changed = { ...readAttack, anomalyPowerAgentId: 'trigger', triggerAgentId: 'power' }
assert.equal(dualRuntime.getHitNumbers(changed).total, dualRuntime.getHitNumbers(ignoreAttack).total)
assert.equal(dualRuntime.getHitNumbers({ ...readAttack, actorSlots: undefined }).total,
  dualRuntime.getHitNumbers(readAttack).total, '独立事件只有唯一角色引用时仍可定位')
console.log('影画、未绑定及失效引用、异常双角色与实际贡献一致')

// 两个流明槽共用基础面板。本人耀变按强度槽取受限面板，普通耀变仍按强度提供者取基础。
const radiance = eventFixture({
  agents: [testAgent('owner', { element: '流明' }), testAgent('owner', { element: '流明' }), testAgent('support')],
  panels: { owner: makePanel({ atk: 1000, mastery: 100, radianceMult: 100 }), support: makePanel({ atk: 1000, mastery: 100 }) },
  damageType: 'radiance', sourceSlot: 2,
  effects: ['resPen', 'mutationCoeff'].map(stat => fixedEffect(stat, stat, 20, { applyTarget: 'single' })),
})
const radianceInput = { slots, teamSlots: radiance.teamSlots, findSkill: () => radiance.skill }
const selfHits = resolveFlow(radianceInput).hits
const ordinaryHits = resolveFlow({ ...radianceInput, slots: slots.map(slot => ({
  flow: slot.flow.map(row => ({ ...row, anomalyPowerAgentId: 'support' })),
})) }).hits
const summaryFor = (r, hit, id) => r.getHitBuffPreview(0, hit).effectSummaries[id]
for (const [events, self] of [[selfHits, true], [resolveSkillPreviews(radianceInput), true], [ordinaryHits, false]]) {
  assert.equal(events.length, 2)
  for (const target of [1, 0]) {
    const selection = createEmptyMultiSlotBuffSelection()
    for (const item of radiance.items) chooseRecipient(selection.team, item.effect, radiance.teamSlots, 2, target)
    const r = createBuffCalculationRuntime(eventRuntimeInput(radiance, {
      contextInput: { hits: events, slotBuffSelections: selection, mainSlotIndex: 1 - target },
    }))
    const damage = events.map(hit => r.getHitNumbers(hit).total)
    assert.ok(damage[target] > damage[1 - target], '只有指定的流明槽获得增益')
    for (const [index, hit] of events.entries()) {
      const detail = r.getHitDetail(hit).evaluation
      assert.equal(detail.result.remielSelfRadianceActive, self)
      assert.equal(detail.total, damage[index])
      assert.equal(detail.mutationFinalPanel.mutationCoeff, index === target ? 20 : 0)
      const source = self ? 'remielSelfRadianceCalc' : 'mutationZone'
      const usedSlots = detail.damageInputUsages.filter(usage => usage.inputKey === source).map(usage => usage.slotIndex)
      assert.deepEqual([...new Set(usedSlots)], [index], '异化和本人耀变追踪都沿用本次事件的流明槽')
      if (!self) continue
      const pen = radiance.items.find(item => item.effect.stat === 'resPen').effect
      assert.equal(!!r.getHitConfiguration(0, hit)[pen.id], index === target)
      const applied = detail.effectRecords.filter(record => record.effectId === pen.id && record.usedInputs.length)
      assert.deepEqual([...new Set(applied.map(record => record.beneficiarySlot))], index === target ? [target] : [])
      assert.equal(detail.result.remielSelfResistanceMultiplier, index === target ? 1.2 : 1)
      if (index === target) {
        const disabled = summaryFor(r, { ...hit, buffOverride: { disabledEffectIds: [pen.id] } }, pen.id)
        assert.ok(disabled.candidates.some(record => record.status === 'source-excluded'))
        assert.equal(effectRecipientNote(disabled, 0), '已禁用')
      }
    }
  }
}

// 流明属性覆写按强度槽找下一位非流明队友。1 号后是火，2 号后是冰。
const override = eventFixture({
  agents: [testAgent('owner', { element: '火' }), testAgent('owner', { element: '火' }), testAgent('support', { element: '冰' })],
  damageType: 'anomalyRelease', effects: [], enemyInput: { elementResistance: { 火: 'normal', 冰: 'res40' } },
})
const overrideHits = resolveFlow({ slots, teamSlots: override.teamSlots, findSkill: () => override.skill }).hits
const overrideRuntime = createBuffCalculationRuntime(eventRuntimeInput(override, { contextInput: { hits: overrideHits } }))
assert.deepEqual(overrideHits.map(hit => overrideRuntime.getHitDetail({ ...hit, elementOverride: '流明' })
  .evaluation.result.resistanceMultiplier), [1, 0.6])
console.log('本人耀变、普通耀变、异化与流明属性覆写按已定位槽位计算')

// 逐槽追踪保留未指定的角色，未参与的视图不能掩盖真正的禁用原因。
const designated = eventFixture({
  damageType: 'anomalyRelease', agents: ['owner', 'power', 'trigger'].map(id => testAgent(id, { element: '电' })),
  panels: dual.panels, sourceSlot: 0,
  effects: [createEmptyBuffEffect({
    id: 'designated', stat: 'atk', value: 500, applyTarget: 'single', enabledDefault: true, elementFilter: ['电'],
  })],
})
const gift = designated.items[0].effect
const selected = createEmptyMultiSlotBuffSelection()
const giftRuntime = () => createBuffCalculationRuntime(eventRuntimeInput(designated, {
  contextInput: { hits: [readAttack], slotBuffSelections: selected },
}))
const disabledHit = { ...readAttack, buffOverride: { disabledEffectIds: [gift.id] } }
assert.equal(effectRecipientNote(summaryFor(giftRuntime(), disabledHit, gift.id), 0), '受益人不符')
chooseRecipient(selected.team, gift, designated.teamSlots, 0, 1)
const enabled = giftRuntime()
const disabled = summaryFor(enabled, disabledHit, gift.id)
assert.deepEqual(disabled.candidates.map(record => record.status).sort(), ['disabled', 'target-mismatch', 'target-mismatch'])
assert.equal(effectRecipientNote(disabled, 0), '已禁用')
assert.equal(enabled.getHitConfiguration(0, disabledHit)[gift.id].amount, 500)
assert.ok(enabled.getHitNumbers(readAttack).total > enabled.getHitNumbers(disabledHit).total)
assert.equal(effectRecipientNote(summaryFor(enabled, { ...readAttack, elementOverride: '冰' }, gift.id), 0), '未命中生效条件')
selected.team.enabledIds[gift.id] = false
assert.equal(effectRecipientNote(summaryFor(giftRuntime(), readAttack, gift.id), 0), '未启用')

console.log('异放与本人耀变的增益说明区分未指定、禁用、未启用和条件未命中')

// 引用失效后仍按这一行已知的参与槽筛选，不能退回全局并展示无关槽位的单人增益。
for (const [power, trigger, expectedSlots] of [['power', 'gone', [0, 1]], ['gone', 'trigger', [0, 2]]]) {
  const resolved = resolveFlow({
    teamSlots: designated.teamSlots, findSkill: () => designated.skill,
    slots: [{ flow: [{ ...slots[0].flow[0], anomalyPowerAgentId: power, triggerAgentId: trigger }] }],
  })
  assert.match(resolved.referenceProblem, /gone/)
  assert.deepEqual(resolved.hits, [])
  const [hit] = resolved.buffConfigurationHits
  assert.deepEqual(resolveRowBeneficiarySlots({ hits: [hit], teamSlots: designated.teamSlots }).get(hit.id), expectedSlots)
  for (const editor of [0, 1, 2]) {
    const preview = enabled.getHitBuffPreview(editor, hit)
    assert.equal(preview.configurationParameters[gift.id]?.amount, power === 'power' ? 500 : undefined)
    assert.equal(preview.effectAmounts, undefined)
    assert.equal(enabled.getHitDetail(hit), null)
  }
}
console.log('异常角色离队只保留已定位参与槽的增益参数，切换查看槽不会引入无关增益')
