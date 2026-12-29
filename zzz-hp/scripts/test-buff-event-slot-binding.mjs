import assert from 'node:assert/strict'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { collectAllBuffEffects, createEmptyMultiSlotBuffSelection } from '../src/utils/panelBuffCalc.ts'
import { chooseRecipient } from '../src/utils/singleBuffRecipient.ts'
import { getHitSkipReason, resolveFlow, resolveSkillPreviews } from '../src/utils/resolvedHit.ts'
import { resolveRowBeneficiarySlots } from '../src/utils/flowBuffTable.ts'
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
