import assert from 'node:assert/strict'
import test from 'node:test'
import { extractAgentBuffItems, extractWengineBuffItems, simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { normalizeEffectList } from '../src/services/calculatorBuffService.js'
import { smartMergeParse } from '../src/services/nanokaBuffService.js'
import { structure } from './nanoka-buff-replay.mjs'

const agent = { id: 'local', name: '测试员', element: '电' }
const skill = (id, suffix, element, overrides = {}) => ({
  id, name: '普通攻击：星河·' + suffix, agentId: agent.id, damageType: 'normal',
  skillTypes: ['basic'], creationSource: 'nanoka', element, ...overrides,
})
const parts = [
  skill('p1', '一段伤害倍率（物理）', '物理'), skill('e1', '一段伤害倍率（以太）', '以太'),
  skill('p2', '二段伤害倍率（物理）', '物理'), skill('e2', '二段伤害倍率（以太）', '以太'),
]
function collect(core, skills = parts, desc = '', talent = '') {
  const detail = {
    name: agent.name, passive: { level: [{ level: 1, desc: [core, ''] }] },
    talent: [{ desc: talent }], skill: { basic: { description: [{ name: '普通攻击：星河', desc }] } },
  }
  return Object.fromEntries(extractAgentBuffItems({ detail, agent, nanokaId: '100', skills }).items.map(i => [i.slot, i]))
}
function mapped(item) {
  return item.effects.filter(k => k.recorded && k.layerC).map(k => {
    const { rows } = smartMergeParse({ rows: [{ key: k.id }], keywords: [{ ...k, key: k.id, rawText: k.sentence }] })
    assert.ok(!rows[0].blocked)
    const [normalized] = normalizeEffectList([rows[0].effect])
    assert.deepEqual(structure(normalized), structure(k.layerC))
    return k.layerC
  })
}
const read = (...args) => mapped(collect(...args).core)
const ids = e => e.skillTargets.map(t => t.skillId ?? t.skillType)
const mode = '测试员在[空明模式]下，消耗[灵珠]进行攻击时，招式造成的伤害提升20%'
const description = '[空明模式]\n造成物理伤害；若拥有[灵珠]，则会消耗1枚[灵珠]，造成大量以太伤害。'

test('同名同段两种倍率按元素取交集，整招仍覆盖各段，不从角色本元素推断', () => {
  const other = skill('foreign', '二段伤害倍率（以太）', '以太', { agentId: 'other' })
  const [ether] = read('[普通攻击：星河]造成的以太伤害提升10%。', [...parts, other])
  assert.deepEqual(ids(ether), ['e1', 'e2'])
  assert.deepEqual(ether.elementFilter, ['以太'])
  const [physical] = read('[普通攻击：星河]无视目标25%物理伤害抗性。')
  assert.deepEqual(ids(physical), ['p1', 'p2'])
  assert.equal(physical.stat, 'resPen')
  const [whole] = read('[普通攻击：星河]造成的伤害提升10%。')
  assert.deepEqual(ids(whole), ['p1', 'e1', 'p2', 'e2'])
  assert.equal(whole.elementFilter, 'all')
})

test('无标签的不同元素连续段用招式库分段，不能用技能标题中的元素替代正文', () => {
  const stages = [skill('a', '一段', '物理'), skill('b', '二段', '物理'), skill('c', '三段', '冰')]
  const [last] = read('[普通攻击：星河]造成的烈霜属性伤害提升30%。', stages)
  assert.deepEqual(ids(last), ['c'])
  assert.deepEqual(last.elementFilter, ['冰'])
  const [all] = read('[普通攻击：火属性伤害]造成的伤害提升10%。', [skill('move', '', '冰', { name: '普通攻击：火属性伤害' })])
  assert.equal(all.elementFilter, 'all')
})

test('消耗资源只定位对应模式和分段，后项沿用，不添加原文没有的元素过滤', () => {
  const effects = read(mode + '，攻击处于失衡状态下的敌人时，该增益效果额外提升20%。', parts, description)
  assert.equal(effects.length, 2)
  for (const e of effects) {
    assert.deepEqual(ids(e), ['e1', 'e2'])
    assert.equal(e.elementFilter, 'all')
    assert.equal(e.enabledDefault, false)
  }
  assert.notEqual(effects[0].applySituation, effects[1].applySituation)
})

test('消耗、模式、倍率标注或招式数据不确定时保留待核对，不放宽为整招或全局', () => {
  for (const [skills, desc] of [
    [parts, description.replace('消耗', '获得')],
    [parts, description.replace('空明', '其他')],
    [parts, description + '消耗1枚[灵珠]，造成物理伤害。'],
    [parts, description.replace('造成大量以太伤害', '进入强化状态')],
    [parts.filter(s => s.element === '物理'), description],
    [[...parts, skill('unmarked', '三段', '以太')], description],
    [[...parts, skill('duplicate', '一段伤害倍率（以太）', '以太')], description],
    [[{ ...parts[0], element: '冰' }, ...parts.slice(1)], description],
    [[skill('all', '', '以太', { name: '普通攻击：星河' })], description],
  ]) {
    const item = collect(mode, skills, desc).core
    assert.equal(item.effects[0].anchors.ok, false)
    assert.equal(item.effects[0].recorded, false)
    assert.equal(mapped(item).length, 0)
  }
})

test('点名的强化版只取增强段及其协同，并列终结技保留，缺段不得退到普通版', () => {
  const text = '强化版[普通攻击：星河]和[终结技]造成的以太伤害提升40%。'
  const normal = skill('a', '一段蓄力攻击', '以太')
  const enhanced = skill('b', '强化蓄力攻击', '以太')
  const joint = skill('c', '强化蓄力攻击伤害倍率（协同）', '以太')
  const [e] = read(text, [normal, enhanced, joint])
  assert.deepEqual(ids(e), ['b', 'c', 'ultimate'])
  assert.deepEqual(read(text, [normal]), [])
})

test('同名触发只限定当前招式，跨段引用沿用，持续加成不沿用，缺一类待核对', () => {
  const core = '测试员在[普通攻击]或[冲刺攻击]中触发[星河]时，招式造成的伤害提升70%。'
  const talent = '触发[星河]时，消耗1层充能，使当前招式无视目标25%火属性伤害抗性。'
  const basic = skill('one', '一段', '火')
  const dash = skill('two', '', '火', { name: '冲刺攻击：星河', skillTypes: ['dodge', 'dash'] })
  const skills = [basic, dash, skill('three', '一段', '物理', { name: '普通攻击：星河之外·一段' })]
  const group = collect(core, skills, '', talent)
  for (const item of [group.core, group['talent-1']]) assert.deepEqual(ids(mapped(item)[0]), ['one', 'two'])
  assert.deepEqual(read(core, [basic]), [])
  assert.deepEqual(ids(read('触发[星河]时，[普通攻击]造成的伤害提升10%，持续10秒。', skills)[0]), ['basic'])
})

test('同状态的本人攻击和全队强击拆成不相交的两条，状态不一致不套用', () => {
  const text = '测试员攻击命中处于[标记]状态下的敌人，或队伍中任意角色对处于[标记]状态下的敌人触发[强击]时，将会无视其15%防御力。'
  const [direct, assault] = read(text)
  assert.equal(direct.applyTarget, 'self')
  assert.deepEqual(structure(direct).damage, ['normal', 'pierce', 'sharpen'])
  assert.equal(assault.applyTarget, 'team')
  assert.deepEqual(assault.elementFilter, ['物理'])
  assert.deepEqual(structure(assault).damage, ['anomalyRelease', 'attributeAnomaly', 'turbulence'])
  assert.equal(read(text.replace('[标记]', '[其他]')).length, 1)
})

test('攻击与异放排除紊乱，属性异常类保留耀变，属性异常状态不等同于伤害范围', () => {
  const [attack] = read('测试员攻击和触发[异放]时无视目标16%防御力。')
  assert.deepEqual(structure(attack).damage, ['anomalyRelease', 'normal', 'pierce', 'sharpen'])
  const [anomaly] = read('队伍中[异常]角色对[标记]效果下的敌人造成属性异常伤害时，无视目标15%的防御力。')
  assert.equal(anomaly.applyProfession, '异常')
  assert.deepEqual(structure(anomaly).damage, ['anomalyRelease', 'attributeAnomaly', 'radiance', 'turbulence'])
  const [status] = read('敌人处于属性异常状态时，无视目标15%防御力。')
  assert.deepEqual(structure(status).damage, [])
})

test('元素别名、流明和锐化伤害分别落到元素与伤害类型，触发元素不变成受益限制', () => {
  for (const [label, element] of [['烈霜', '冰'], ['燎源', '火'], ['凛刃', '物理'], ['玄墨', '以太'], ['流明', '流明']]) {
    const [e] = read('自身造成的' + label + '属性伤害提升10%。')
    assert.deepEqual(e.elementFilter, [element])
  }
  const [multi] = read('自身造成的烈霜、冰和玄墨属性伤害提升10%。')
  assert.deepEqual(multi.elementFilter, ['冰', '以太'])
  const [trigger] = read('[普通攻击]造成火属性伤害时自身暴击率提升25%，持续5秒。')
  assert.equal(trigger.stat, 'critRate')
  assert.equal(trigger.elementFilter, 'all')
  assert.deepEqual(structure(trigger).skills, [])
  const { items } = extractWengineBuffItems({ detail: { name: '样例', talents: {
    1: { desc: '装备者发动[强化特殊技]时，造成的电属性锐化伤害提升10%，持续40秒。' },
  } } })
  const [sharp] = mapped(items[0])
  assert.equal(sharp.stat, 'sharpenDmgBonus')
  assert.deepEqual(sharp.conditions.damageTypes, ['sharpen'])
  assert.deepEqual(sharp.elementFilter, ['电'])
  assert.deepEqual(structure(sharp).skills, [])
})

test('伤害与失衡值共用百分比或分别赋值，层数只给伤害，缺数值不猜', () => {
  const paired = tail => mapped(simplifyText({ text: '攻击命中敌人时，[普通攻击]造成的伤害和失衡值' + tail + '，最多叠加5层，持续8秒。' }))
  for (const value of ['提升6%', '分别提升6%和9%']) {
    const [e] = paired(value)
    assert.equal(e.stat, 'skillDmgBonus')
    assert.deepEqual(ids(e), ['basic'])
    assert.deepEqual(structure(e).value, [6, 5])
  }
  assert.deepEqual(paired('分别提升6%'), [])
  assert.deepEqual(paired('提升6%和9%'), [])
})

const weapon = text => mapped(simplifyText({ text, selfNames: ['装备者'] }))
test('装备者的受益资格与受击敌人的属性异常状态不能扩大到全队或限制伤害元素', () => {
  const effects = weapon('火属性的装备者发动[连携技]时获得增益效果：对处于属性异常状态下的敌人造成的伤害提升20%，触发的所有属性异常伤害和[紊乱]伤害提升10%。')
  assert.equal(effects.length, 6)
  for (const effect of effects) {
    assert.equal(effect.applyTarget, 'self')
    assert.equal(effect.elementFilter, 'all')
  }
  assert.equal(weapon('装备者攻击处于属性异常状态下的敌人时，造成的伤害提升11%。')[0].applyTarget, 'self')
  const [atk, hit] = weapon('当场上存在处于属性异常状态下的敌人时，装备者的攻击力提升10%，对目标造成的伤害额外提升15%。')
  assert.equal(atk.stat, 'inCombatAtkPercent')
  assert.equal(hit.applyTarget, 'self')
  const team = weapon('装备者触发[异化]反应时，自身获得属性异常伤害提升20%的效果，并为全队角色施加造成的伤害提升30%效果。')
  assert.deepEqual(team.filter(e => e.applyTarget === 'team').map(e => e.stat), ['dmgBonus'])
})

test('临时面板增益取局内，初始和不带触发的常驻增益保留局外', () => {
  assert.equal(weapon('装备者发动[连携技]时，全队角色攻击力提升8%，持续10秒。')[0].stat, 'inCombatAtkPercent')
  assert.equal(weapon('装备者的初始攻击力提升10%。')[0].stat, 'externalAtkPercent')
  assert.equal(weapon('装备者的攻击力提升10%。')[0].stat, 'externalAtkPercent')
})
