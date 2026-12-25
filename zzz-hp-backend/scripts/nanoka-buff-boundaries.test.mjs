import assert from 'node:assert/strict'
import test from 'node:test'
import { extractAgentBuffItems, simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { smartMergeParse } from '../src/services/nanokaBuffService.js'
import { normalizeEffectList } from '../src/services/calculatorBuffService.js'

const agent = { id: 'local', name: '测试员', profession: '强攻' }
function source(text, slot = 'core') {
  const desc = slot === 'extra' ? ['', text] : [text, '']
  const detail = { name: agent.name, passive: { level: [{ level: 1, desc }] } }
  return extractAgentBuffItems({ detail, nanokaId: '1', agent }).items.find(i => i.slot === slot)
}
const mapped = item => item.effects.filter(k => k.recorded && k.layerC).map(k => k.layerC)
const read = text => mapped(source(text))
function preview(k) {
  const [row] = smartMergeParse({ rows: [{ key: k.id }], keywords: [{ ...k, key: k.id, rawText: k.sentence }] }).rows
  assert.ok(!row.blocked)
  return normalizeEffectList([row.effect])[0]
}

test('区分伤害抗性和异常积蓄抗性，同句不重复计算也不吞掉真实穿透', () => {
  for (const text of [
    '目标的全属性异常积蓄抗性降低20%。',
    '无视目标10%的以太异常积蓄抗性。',
    '[回旋]造成的属性异常积蓄抗性降低效果额外提升7%。',
    '会使敌人的风属性异常积蓄抗性降低7%，则敌人的相应属性异常积蓄抗性也会降低7%。',
  ]) {
    const item = source(text)
    assert.deepEqual(mapped(item), [])
    assert.ok(item.sentences[0].waste.some(w => w.reason.includes('积蓄抗性')))
    assert.equal(item.rawText, text)
    assert.deepEqual(mapped(simplifyText({ text })), [])
  }
  for (const text of [
    '目标的电属性伤害抗性降低8.5%，电属性异常积蓄抗性降低8.5%，持续8秒。',
    '目标的电属性伤害抗性和异常积蓄抗性降低8.5%。',
    '目标的电属性异常积蓄抗性降低15%，电属性伤害抗性降低8.5%。',
  ]) {
    assert.deepEqual(read(text).map(e => [e.stat, e.value]), [['resPen', 8.5]])
  }
})

test('积蓄效率的来源比例与上限不能变成来源面板，保留并列伤害和后续有效数值', () => {
  const text = '对敌人累积冰异常积蓄值时，会基于测试员暴击率的100%提升冰异常积蓄效率，最多提升80%；自身暴击率提升12%。'
  const item = source(text)
  assert.equal(item.sentences[0].keywords.length, 0)
  assert.ok(item.sentences[0].waste.some(w => w.reason.includes('积蓄效率')))
  assert.deepEqual(mapped(item).map(e => [e.stat, e.value]), [['critRate', 12]])
  assert.deepEqual(read('基于自身20%攻击力提升异常积蓄效率，最多提升50%。'), [])
  assert.deepEqual(read('[强化特殊技]造成的伤害和累积的属性异常积蓄值提升16%。').map(e => [e.stat, e.value]), [['skillDmgBonus', 16]])
})

test('敌方输出降低、增益延时均不能成为自身加成，保留真正的减项、增益和异常延时', () => {
  assert.deepEqual(read('成功格挡敌人的攻击时，攻击者造成的伤害降低30%，持续15秒。'), [])
  assert.deepEqual(read('使敌人造成的伤害减少15%。'), [])
  assert.equal(read('使敌人受到的伤害降低20%。')[0].value, -20)
  assert.equal(read('自身造成的伤害降低10%。')[0].value, -10)
  const item = source('[壁障]失效时，[核心被动：守卫]提供的异常精通提升效果额外维持10秒；自身攻击力提升效果额外持续5秒。')
  assert.deepEqual(mapped(item), [])
  assert.ok(item.sentences.every(s => s.waste.some(w => w.reason.includes('时长'))))
  assert.equal(read('自身异常精通提升10点，持续5秒。')[0].value, 10)
  assert.equal(read('全队角色施加的[风化]效果延长5秒。')[0].stat, 'anomalyDuration')
})

test('前场角色是单角色增益，只有明确本人在后场时才排除本人', () => {
  const [k] = source('测试员位于后场时，前场角色的能量自动回复效率提升10%。').effects
  for (const e of [k.layerC, preview(k)]) {
    assert.deepEqual([e.stat, e.applyTarget, e.singleTeammateOnly, e.value], ['energyRegen', 'single', true, 10])
  }
  const [generic] = read('前场的代理人暴击率提升10%。')
  assert.deepEqual([generic.applyTarget, generic.singleTeammateOnly], ['single', undefined])
  assert.equal(read('前场角色攻击命中目标时，自身暴击率提升5%。')[0].applyTarget, 'self')
  assert.equal(read('其他角色位于后场时，前场角色攻击力提升80点。')[0].singleTeammateOnly, undefined)
})

test('跨次结算保留具体计量依据，不把上一击或上次累积值当常驻收益', () => {
  const text = '该次[普通攻击：回响]不造成实际伤害，但会直接为目标附加[余温]，附加量等同于此次[终结技：爆发]为目标积攒的[余温]量的65%，随后消除目标所有[余温]。'
  const item = source(text)
  assert.deepEqual(mapped(item), [])
  assert.ok(item.waste.some(w => /终结技：爆发.*余温.*65%/.test(w.reason)))
  assert.equal(item.rawText, text)
  const bounce = '[反射]触发时，会记录本次伤害，并向周围敌人弹射最多3次，每次弹射时，造成较前一次伤害衰减50%的[紊乱]伤害。'
  const rebounds = source(bounce)
  assert.deepEqual(mapped(rebounds), [])
  assert.ok(rebounds.waste.some(w => /50%.*25%.*12\.5%/.test(w.reason)))
  for (const bad of [bounce.replace('50%', '150%'), bounce.replace('前一次', '初次'), bounce.replace('每次弹射', '每次攻击')]) {
    assert.ok(!source(bad).waste.some(w => w.reason.includes('12.5%')))
  }
})

test('按上次剩余时间折算仅绑定同一状态和再次施加动作，步长与上限不能重复出条', () => {
  const text = '当测试员对处于[风化]状态的敌人再次施加[风化]时，会根据上一次[风化]的剩余持续时间提升此次[风化]的伤害，每2秒剩余持续时间会使伤害提升3%，最多提升12%。'
  const item = source(text)
  assert.equal(item.effects.length, 1)
  const [e] = mapped(item)
  assert.deepEqual([e.stat, e.valuePerStack, e.maxStacks, e.elementFilter, e.enabledDefault], ['attributeAnomalyDmgBonus', 3, 4, ['风'], false])
  assert.ok(item.effects[0].reviewReasons.some(r => /每2秒.*8秒/.test(r)))
  for (const bad of [text.replace('施加[风化]', '施加[侵蚀]'), text.replace('每2秒', '每0秒'),
    text.replace('12%', '13%'), text.replace('再次施加', '无法再次施加'), text.replace('测试员', '队友')]) {
    assert.deepEqual(read(bad), [])
  }
})

test('队伍职业解锁门槛覆盖分号前的多句和多项，分号后立即截止', () => {
  for (const sep of ['；', ';']) {
    const text = '队伍中存在[击破]角色或[支援]角色时触发：\n自身攻击力提升10点，暴击率提升5%。自身防御力提升30点\n全队[强攻]角色暴击伤害提升15%' + sep + '自身攻击力提升50点。'
    const item = source(text, 'extra')
    const list = item.effects.map(preview)
    assert.equal(list.length, 5)
    for (const e of list.slice(0, 4)) assert.deepEqual(e.teammateProfessions, ['击破', '支援'])
    assert.deepEqual([list[3].applyProfession, list[3].applyTarget], ['强攻', 'team'])
    assert.equal(list[4].teammateProfessions, undefined)
    const direct = simplifyText({ origin: 'nanoka:1:passive:extra', text })
    assert.deepEqual(mapped(direct).map(e => e.teammateProfessions), list.map(e => e.teammateProfessions))
    assert.equal(mapped(source(text))[2].teammateProfessions, undefined)
    const brackets = text.replace('[击破]', '【击破】').replace('时触发：', '时触发 :')
    assert.deepEqual(mapped(source(brackets, 'extra')).map(e => e.teammateProfessions), list.map(e => e.teammateProfessions))
  }
})

test('分号切断队伍门槛，不切断同名状态的持有人，下一段独立读取新门槛', () => {
  const text = '队伍中存在[支援]角色时触发：全队角色获得[星光]状态，[星光]状态下，暴击率提升8%；[星光]状态下，暴击伤害提升12%；队伍中存在[击破]角色时触发：自身防御力提升12点。'
  const list = mapped(source(text, 'extra'))
  assert.deepEqual(list.map(e => e.teammateProfessions), [['支援'], undefined, ['击破']])
  assert.deepEqual(list.map(e => e.applyTarget), ['team', 'team', 'self'])
  assert.equal(mapped(source('队伍中存在[支援]角色时触发：；自身攻击力提升20点。', 'extra'))[0].teammateProfessions, undefined)
})

test('混合阵营或独立职业要求不截取、合并为宽松的任选项，普通触发不跨句', () => {
  const text = '队伍中存在[支援]角色或与自身阵营相同的角色时触发：自身防御力提升10点。全队角色暴击率提升12%；自身攻击力提升20点。'
  const item = source(text, 'extra')
  for (const k of item.effects.slice(0, 2)) {
    assert.equal(k.layerC.teammateProfessions, undefined)
    assert.ok(k.slots.conditions.includes('无法提取'))
    assert.ok(k.reviewReasons.some(s => s.includes('阵营')))
  }
  assert.ok(!item.effects[2].reviewReasons.some(s => s.includes('阵营')))
  const double = source('队伍中存在[支援]角色时触发：自身防御力提升10点。若队伍中存在[击破]角色时，自身攻击力提升30点。', 'extra')
  assert.deepEqual(double.effects[1].slots.teammateProfessions, ['无法提取'])
  const regular = source('队伍中存在[防护]角色时，自身攻击力提升10点。暴击率提升12%。', 'extra')
  assert.equal(mapped(regular)[1].teammateProfessions, undefined)
})

test('含公式的原文重新分句时保持分号边界，不能把额外能力门槛带到其他增益', () => {
  const text = '队伍中存在[支援]角色时触发：获得[充能]状态。自身暴击率提升10%；自身暴击伤害提升12%，最多提升{CAL:3*8,1,2}%。'
  const list = mapped(source(text, 'extra'))
  assert.deepEqual(list.map(e => e.teammateProfessions), [['支援'], undefined])
})

test('同一子句内配对有效属性，区分共用值、分别赋值和独立动作', () => {
  const stats = text => read(text).map(e => [e.stat, e.value])
  assert.deepEqual(stats('目标的电属性伤害抗性降低8.5%并使其异常积蓄抗性降低5%。'), [['resPen', 8.5]])
  assert.deepEqual(stats('目标的冰属性异常积蓄抗性和电属性伤害抗性分别降低10%和15%。'), [['resPen', 15]])
  assert.deepEqual(stats('全队角色暴击率和异常积蓄效率提升10%。'), [['critRate', 10]])
  assert.deepEqual(stats('全队角色暴击率提升10%和异常积蓄效率提升15%。'), [['critRate', 10]])
  assert.equal(read('全队角色异常积蓄效率提升15%和暴击率提升10%。')[0].applyTarget, 'team')
  assert.equal(read('全队角色异常积蓄效率提升15%和自身暴击率提升10%。')[0].applyTarget, 'self')
  assert.deepEqual(stats('全队角色暴击率与属性异常积蓄效率分别提升10%/15%。'), [['critRate', 10]])
  assert.deepEqual(stats('目标的电属性伤害抗性和异常积蓄抗性分别降低15%。'), [])
  assert.deepEqual(stats('无视目标20%电属性伤害抗性和10%电属性异常积蓄抗性。'), [['resPen', 20]])
})

test('保留并列抗性削弱的时长，其他增益的延时不能覆盖上一条', () => {
  const [e] = source('目标的电属性伤害抗性降低8.5%，电属性异常积蓄抗性降低8.5%，持续8秒。').effects
  assert.equal(e.slots.duration, '8 秒')
  assert.equal(source('自身暴击伤害提升10%，其攻击力提升效果额外持续10秒。').effects[0].slots.duration, '无')
  const raw = '[普通攻击：春]或[强化特殊技：夏]命中敌人时，会使自身的属性异常积蓄效率提升35%，造成的失衡值提升20%，使全队造成的伤害提升25%，持续30秒。'
  const [team] = source(raw).effects.filter(k => k.layerC)
  assert.deepEqual([team.slots.duration, team.slots.target, team.slots.value, team.skillLimits], ['30 秒', '全队', 25, []])
  assert.ok(team.slots.conditions.includes('无法提取'))
})
