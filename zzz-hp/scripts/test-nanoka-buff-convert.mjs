import assert from 'node:assert/strict'
import { simplifyText } from '../../zzz-hp-backend/src/services/nanoka/nanokaBuffExtractor.js'
import { effectMatchesTeamProfessionGate, normalizeBuffEffect, resolveConvertValueDetail } from '../src/utils/buffEffect.ts'
import { createNanokaBuffDraft, nanokaDraftApplyRows } from '../src/utils/nanokaBuffDraft.ts'

// 实际走草稿、规范化与计算函数，所有内容均只存在内存。
function preview(text, emberMarkContext = {}) {
  const { effects } = simplifyText({ text, origin: 'test', emberMarkContext })
  const rows = effects.map((k) => ({
    ...k, key: k.id, itemSlot: 'core', itemSlotLabel: '核心被动', source: 'passive.core', containerIndex: 0,
    title: '核心被动', rawText: text, gain: k.layerC && normalizeBuffEffect(k.layerC), included: true, dirty: {},
  }))
  const draft = createNanokaBuffDraft('agent', rows)
  return nanokaDraftApplyRows('agent', draft, rows).map((row) => row.effect)
}

const tiered = preview('当队伍中[击破]角色数量为3/1/2时，为全队角色提升等同于自身初始攻击力8%/2%/5%的防御力，提升上限不超过400点。')
const panels = { external: { atk: 2000 }, final: { atk: 2500 } }
function total(count, panel = panels) {
  return tiered.filter((e) => effectMatchesTeamProfessionGate(e, count))
    .reduce((sum, e) => sum + resolveConvertValueDetail(e, {}, null, panel).amount, 0)
}
assert.equal(tiered.length, 3)
assert.deepEqual([0, 1, 2, 3].map((count) => total(count)), [0, 40, 100, 160])
assert.equal(total(3, { external: { atk: 9000 } }), 400)

const [team] = preview('攻击命中敌人时，为全队角色施加[明灯]效果。[明灯]效果会提供等同于自身的40%初始攻击力的攻击力加成，最多提升1200点。')
assert.equal(team.applyTarget, 'team')
assert.equal(team.convert.defaultBase, null)
assert.equal(resolveConvertValueDetail(team, {}, null, panels).amount, 800)
const [implicit] = preview('攻击命中敌人时，为全队角色施加[明灯]效果。[明灯]效果会提供等同于自身的40%攻击力的攻击力加成，最多提升1200点。')
assert.equal(resolveConvertValueDetail(implicit, {}, null, panels).amount, 1000)
const manual = { ...team, convert: { ...team.convert, panelSource: 'manual' } }
assert.equal(resolveConvertValueDetail(manual, {}, null, panels).amount, 0)
assert.equal(resolveConvertValueDetail(manual, {}, 2500, panels).amount, 1000)
assert.equal(resolveConvertValueDetail(manual, {}, 3600, panels).amount, 1200)
const [skill] = preview('全队角色造成的伤害提升1.5%*特殊技技能等级。')
assert.equal(resolveConvertValueDetail(skill, {}, null, panels, { special: 8, basic: 1 }).amount, 12)

const [release, factor] = preview('命中处于火属性异常状态、电属性异常状态、风属性异常状态的目标时，触发一次[异放]：额外结算一次属性异常伤害，相对于原属性异常伤害的比例为每10点异常精通8%/3.2%/0.32%；当目标处于失衡状态下时，该伤害比例额外提升50%。')
assert.equal(release.stat, 'anomalyReleaseMult')
assert.deepEqual([...release.elementFilter].sort(), ['火', '电', '风'].sort())
assert.equal(resolveConvertValueDetail(release, {}, null, { final: { mastery: 100 } }).amount, 40)
assert.equal(factor.stat, 'anomalyReleaseMultFactor')
assert.equal(factor.applySituation, 'stagger')
assert.equal(factor.value, 50)

const corePassiveText = '每100点初始攻击力使暴击率提升2%，最多提升20%。'
const [original] = preview(corePassiveText)
const [extra] = preview('[核心被动：示例]提高暴击率的效果提升至原本的125%。', { corePassiveText })
for (const [atk, expected] of [[0, 0], [400, 10], [1000, 25], [4000, 25]]) {
  const amount = (e) => resolveConvertValueDetail(e, {}, null, { external: { atk } }).amount
  assert.equal(amount(original) + amount(extra), expected)
}
console.log('转模草稿的面板、人数档、技能等级、异放、引用增量及封顶计算通过')
