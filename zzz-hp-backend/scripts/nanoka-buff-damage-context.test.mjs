import assert from 'node:assert/strict'
import test from 'node:test'
import { extractAgentBuffItems } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { smartMergeParse } from '../src/services/nanokaBuffService.js'
import { normalizeEffectList } from '../src/services/calculatorBuffService.js'
import { structure } from './nanoka-buff-replay.mjs'

const skill = (id, name, type = 'basic') => ({
  id, name, agentId: 'local', skillTypes: [type], damageType: 'normal', creationSource: 'nanoka',
})
const agent = { id: 'local', name: '测试员', profession: '强攻' }
function parse({ core = '', extra = '', talent = '', special = '', skills = [] }) {
  const detail = {
    name: agent.name, passive: { level: [{ level: 1, desc: [core, extra] }] },
    talent: [{ desc: talent }],
    skill: { special: { description: [{ name: '强化特殊技：圆舞', desc: special }] } },
  }
  const { items } = extractAgentBuffItems({ detail, nanokaId: '100', agent, skills })
  return Object.fromEntries(items.map(i => [i.slot, i]))
}
const mapped = item => item.effects.filter(k => k.layerC && k.recorded).map(k => k.layerC)

const wind = skill('a', '普通攻击：飞光')
const star = skill('b', '星环')
const fin = skill('f', '终结技：流星', 'ultimate')
const round = skill('r', '强化特殊技：圆舞', 'specialEnhanced')
const moves = [wind, star, fin, round]
const read = (core, skills = moves) => mapped(parse({ core, skills }).core)
const targets = e => e.skillTargets?.map(t => t.skillId || t.skillType)
function roundTrip(k) {
  const got = smartMergeParse({
    rows: [{ key: k.id }], keywords: [{ ...k, key: k.id, rawText: k.sentence }],
  }).rows[0].effect
  const [saved] = normalizeEffectList([got])
  assert.deepEqual(structure(saved), structure(k.layerC))
  assert.equal(saved.singleGroup, k.layerC.singleGroup)
}

test('单角色增益识别完成，采集和编辑只保留范围，同句的敌人减防独立判定', () => {
  const core = '为全队提供10点的护盾[朝露]。[朝露]存在期间，持有者的攻击力提升100点，暴击率提升10%。持有者附近的敌人防御力降低15%。'
  const item = parse({ core }).core
  assert.deepEqual(mapped(item).map(e => [e.stat, e.applyTarget, e.singleGroup]), [
    ['atk', 'single', '朝露'], ['critRate', 'single', '朝露'], ['reduceDefense', 'team', undefined],
  ])
  for (const k of item.effects.filter(k => k.layerC?.applyTarget === 'single')) {
    assert.equal(k.slots.target, '单角色增益')
    assert.ok(k.mapping.ok && k.anchors.ok && !k.blocked)
    assert.equal(k.layerC.singleRecipients, undefined)
    roundTrip(k)
  }
  assert.equal(read('当前操作中的代理人的攻击力提升100点。')[0].applyTarget, 'single')
  assert.equal(read('下一位入场角色的暴击率提升15%。')[0].applyTarget, 'single')
  assert.equal(read('下一位入场角色为[强攻]时，自身暴击率提升10%。')[0].applyTarget, 'self')
})

test('省略助词、入场交接和持有者增幅只归到一人，明确的自身、全队不串用', () => {
  for (const raw of ['护盾持有者攻击力提升100点。', '为当前操作中的角色提供100点攻击力。',
    '使下一名入场角色的攻击力提升20点。', '通过[快速支援]入场的角色攻击力提升20点。',
    '下一位入场的角色造成的伤害提升10%。']) assert.equal(read(raw)[0].applyTarget, 'single', raw)
  const transfer = '队伍中其他角色通过[连携技]入场时，该增益效果将传递给对应的角色，并刷新其持续时间。'
  assert.deepEqual(read('自身攻击力提升20点。' + transfer).map(e => e.applyTarget), ['single'])
  assert.deepEqual(read('全队攻击力提升20点。' + transfer).map(e => e.applyTarget), ['team'])
  assert.deepEqual(read('自身攻击力提升20点。' + transfer.replace('将传递', '不会传递')).map(e => e.applyTarget), ['self'])
  const core = '[晨星]存在期间，持有者的攻击力提升1000点。'
  const talent = '[核心被动：熹微]中，[晨星]存在期间，自身暴击率提升10%，持有者的攻击力提升效果提升至原本的150%。'
  const revised = text => mapped(parse({ core: text, talent })['talent-1'])
  const effects = revised(core)
  assert.deepEqual(effects.map(e => [e.value, e.applyTarget, e.singleGroup]), [[10, 'self', undefined], [500, 'single', '晨星']])
  assert.equal(revised(core + core).length, 1)
  assert.equal(revised(core.replace('晨星', '夕照')).length, 1)
})

test('条件翻倍仅在两档上限一致时追加默认关闭的增量，层数翻倍不套用', () => {
  const core = '测试员发动[回旋]时，自身攻击力提升，提升数值等同于测试员15%初始攻击力，最高不超过400点，持续18秒，发动[回旋]并消耗[星]时，该增益效果翻倍，最高不超过800点。'
  const result = parse({ core }).core
  assert.deepEqual(mapped(result).map(e => [e.enabledDefault, e.convert.cap]), [[true, 400], [false, 400]])
  assert.match(mapped(result)[1].note, /翻倍/)
  assert.ok(result.sentences[0].waste.every(w => w.text !== '该增益效果翻倍'))
  result.effects.forEach(roundTrip)
  assert.equal(read(core.replace('800点', '700点')).length, 1)
  assert.equal(read(core.replace('该增益效果', '施加的层数')).length, 1)
})

test('下一位获得的同名状态跨句、跨影画共享标识，不预选队员', () => {
  const core = '通过[快速支援]或[连携技]入场的下一位代理人将会获得[光彩]效果。该效果提供测试员初始攻击力18%的贯穿力提升，持续25秒。该效果提供的贯穿力最多不超过540点。'
  const talent = '[核心被动：测试]提供的[光彩]将额外获得测试员初始攻击力6%的提升，该效果提供的贯穿力最多提升至720点。'
  const items = parse({ core, talent })
  for (const item of [items.core, items['talent-1']]) {
    const [effect] = mapped(item)
    assert.deepEqual([effect.applyTarget, effect.singleGroup], ['single', '光彩'])
    roundTrip(item.effects[0])
  }
})

test('攻击主语、职业和失衡条件独立，触发招式不自动成为受益招式', () => {
  const [team] = read('全队造成[风化]伤害时，无视目标20%风属性伤害抗性。')
  assert.deepEqual([team.stat, team.applyTarget], ['resPen', 'team'])
  const [job] = read('队伍中[异常]角色造成[风化]伤害时，无视目标20%风属性伤害抗性。')
  assert.deepEqual([job.applyTarget, structure(job).profession], ['team', '异常'])
  const [hit] = read('[普通攻击：飞光]命中处于失衡状态下的敌人时，招式造成的伤害提升30%。')
  assert.deepEqual([hit.applyTarget, structure(hit).situation, targets(hit)], ['self', 'stagger', ['a']])
  const [debuff] = read('[普通攻击：飞光]命中敌人时，敌人防御力降低15%。')
  assert.deepEqual([debuff.applyTarget, targets(debuff)], ['team', undefined])
  assert.deepEqual(targets(read('发动[终结技]，[普通攻击：飞光]造成的伤害提升10%。')[0]), ['a'])
  assert.deepEqual(targets(read('「测试员」[普通攻击：飞光]，[终结技]造成的伤害提升10%。')[0]).sort(), ['a', 'ultimate'])
  assert.equal(targets(read('[普通攻击：飞光]命中时，自身造成的伤害提升13%。')[0]), undefined)
})

test('招式类型与本角色具名招式混排，缺项时整组保留待核对', () => {
  const core = '[普通攻击：飞光]、[星环]和[终结技]的暴击率提升25%。'
  assert.deepEqual(targets(read(core)[0]).sort(), ['a', 'b', 'ultimate'])
  const item = parse({ core, skills: [wind, { ...star, agentId: 'other' }] }).core
  assert.equal(mapped(item).length, 0)
  assert.ok(item.effects[0].anchors.pendingTargets.length)
})

test('跨来源回查具名攻击和命中事件，两处触发冲突时不能擅自扩大范围', () => {
  const core = '[普通攻击：飞光]或[终结技：流星]的终结一击命中敌人时，若敌人处于失衡状态，会对其触发[天光]效果。'
  const talent = '触发[天光]效果时招式的暴击率额外提升12%，暴击伤害额外提升30%。'
  const results = extra => mapped(parse({ core, extra, talent, skills: moves })['talent-1'])
  assert.deepEqual(results('').map(targets), [['a', 'f'], ['a', 'f']])
  assert.deepEqual(results('[强化特殊技：圆舞]命中敌人时，会对其触发[天光]效果。'), [])
  const attack = parse({ core: '发动[星河攻击]时，招式造成的伤害提升24%。',
    special: '对前方敌人发动[星河攻击]。', skills: moves })
  assert.deepEqual(targets(mapped(attack.core)[0]), ['r'])
})

test('命中特定段的额外伤害、必暴、暴伤都仅限该段', () => {
  const core = '在[普通攻击：追击]中发动终结一击命中敌人时，额外造成自身500%攻击力的伤害，本次攻击必定触发暴击，且暴击伤害提升60%。'
  const segments = [skill('multi', '普通攻击：追击·连续攻击'), skill('hit', '普通攻击：追击·终结一击')]
  assert.deepEqual(read(core, segments).map(e => [e.stat, e.value, targets(e)]), [
    ['directDmgMult', 500, ['hit']], ['critRate', 100, ['hit']], ['critDmg', 60, ['hit']],
  ])
  assert.deepEqual(read(core, segments.slice(0, 1)), [])
  const other = skill('extra', '普通攻击：追击·蓄力重击')
  const [split] = read('测试员在[普通攻击：追击]中发动蓄力重击，或消耗[水珠]发动[终结技：流星]时，招式的暴击伤害提升80%。', [...segments, other, fin])
  assert.deepEqual(targets(split).sort(), ['extra', 'f'])
})

test('直接增加倍率、相对原倍率和额外一击分开，排除基础伤害、周期伤害和无归属伤害', () => {
  for (const [text, stat, value] of [
    ['的伤害倍率提升至原本的125%', 'directDmgMultFactor', 25],
    ['的伤害倍率提升25%', 'directDmgMult', 25],
    ['命中时，额外造成1500%攻击力的物理伤害', 'directDmgMult', 1500],
  ]) {
    const item = parse({ core: '[普通攻击：飞光]' + text + '。', skills: moves }).core
    const [e] = mapped(item)
    assert.deepEqual([e.stat, e.value, targets(e)], [stat, value, ['a']])
    roundTrip(item.effects[0])
  }
  const [pierce] = read('[普通攻击：飞光]命中时，额外附加自身贯穿力1600%的伤害。', [{ ...wind, damageType: 'pierce' }])
  assert.deepEqual([pierce.value, targets(pierce)], [1600, ['a']])
  for (const text of ['额外造成1500%攻击力的物理伤害。', '[普通攻击：飞光]命中时，每秒额外造成1500%攻击力的伤害。',
    '[普通攻击：飞光]命中时，造成1500%攻击力的伤害。']) assert.deepEqual(read(text), [])
})

test('按每次消耗或每道攻击拆层，仅使用同名同单位的明确次数', () => {
  const first = '发动[普通攻击：飞光]时，'
  const launch = first + '额外发射3道激光，每道激光造成165%攻击力的伤害。'
  const spent = first + '至多消耗3层[灵力]，每消耗1层[灵力]，额外造成165%攻击力的伤害。'
  for (const raw of [launch, spent]) {
    const [effect] = read(raw)
    assert.deepEqual([effect.stat, effect.valuePerStack, effect.maxStacks, targets(effect)], ['directDmgMult', 165, 3, ['a']])
  }
  assert.deepEqual(read(launch.replace('每道激光', '每道冰锥')), [])
  assert.deepEqual(read(spent.replace('1层[灵力]', '1层[印记]')), [])
})

const release = (name, baseMult = 350) => ({ ...skill(name, name), damageType: 'anomalyRelease', baseMult })
test('固定异放按本招与唯一事件关联，不用相同数字猜招式', () => {
  const special = '重击命中处于火属性异常状态的敌人时，触发1次[异放]效果，固定结算350%倍率的对应属性的属性异常伤害。'
  const result = (skills, text = special) => mapped(parse({ special: text, skills: [round, ...skills] })['skill-special-0'])
  const [e] = result([release('异放')])
  assert.deepEqual([e.stat, e.value, targets(e)], ['anomalyReleaseMult', 350, ['r', '异放']])
  assert.deepEqual(result([release('无关招式-异放')]), [])
  assert.deepEqual(result([release('异放'), { ...release('异放'), id: 'another' }]), [])
  assert.deepEqual(result([release('异放')], special.replace('[异放]', '特殊的[异放]')), [])
})

test('并列异放用同句顺序、事件名和数值交叉验证，任一不符就不拆', () => {
  const core = '[小风]和[大风]会在消散时触发一次爆炸，该次爆炸命中处于风属性异常状态下的敌人时，都会对目标造成一次[异放]伤害：额外结算一次属性异常伤害，固定结算145%和255%倍率的风属性异常伤害。'
  const skills = [skill('s', '小风'), skill('l', '大风'), release('小风-异放', 145), release('大风-异放', 255)]
  assert.deepEqual(read(core, skills).map(e => [e.value, targets(e)]), [[145, ['s', '小风-异放']], [255, ['l', '大风-异放']]])
  assert.deepEqual(read(core.replace('145%', '150%'), skills), [])
  assert.deepEqual(read(core, skills.slice(0, 3)), [])
})
