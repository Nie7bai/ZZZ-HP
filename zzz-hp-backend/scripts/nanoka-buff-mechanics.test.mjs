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
const moves = [skill('a', '普通攻击：飞星'), skill('b', '强化特殊技：圆舞', 'specialEnhanced')]
const read = (core, skills = moves) => mapped(parse({ core, skills }).core)
const ids = e => e.skillTargets?.map(t => t.skillId)
function replay(item) {
  const ready = item.effects.filter(k => k.layerC && k.recorded)
  for (const k of ready) {
    const merged = smartMergeParse({ rows: [{ key: k.id }], keywords: [{ ...k, key: k.id, rawText: k.sentence }] }).rows[0]
    assert.ok(!merged.blocked)
    const [saved] = normalizeEffectList([merged.effect])
    assert.deepEqual(structure(saved), structure(k.layerC))
    assert.equal(saved.singleGroup, k.layerC.singleGroup)
    assert.equal(saved.singleTeammateOnly, k.layerC.singleTeammateOnly)
  }
  return ready.map(k => k.layerC)
}

test('点名异常的增伤仅分配同元素项目，风无乱流，明确点名乱流时另算，不附加耀变', () => {
  for (const [label, element] of [['侵蚀', '以太'], ['风化', '风'], ['感电', '电'], ['强击', '物理']]) {
    const list = replay(parse({ core: '全队角色造成的【' + label + '】伤害提升17%，最多叠加3层。' }).core)
    const stats = ['attributeAnomalyDmgBonus', 'anomalyReleaseDmgBonus']
    if (element !== '风') stats.push('turbulenceDmgBonus')
    assert.deepEqual(list.map(e => e.stat), stats)
    for (const e of list) {
      assert.deepEqual(e.elementFilter, [element])
      assert.deepEqual([e.applyTarget, e.valuePerStack, e.maxStacks], ['team', 17, 3])
    }
  }
  assert.equal(read('全队角色造成的属性异常伤害提升17%。').length, 4)
  assert.deepEqual(read('施加[风化]效果时，自身造成的伤害提升17%。').map(e => e.stat), ['dmgBonus'])
  assert.deepEqual(read('触发[强击]时，自身暴击率提升17%。').map(e => e.stat), ['critRate'])
})

test('只在强击暴击、风化风抗的明确受益语境扩展，保留元素、攻击主语和职业', () => {
  const core = '当【强击】伤害触发暴击时，其暴击伤害额外提升38%。队伍中[异常]角色造成[风化]伤害时，无视目标20%风属性伤害抗性。'
  const result = replay(parse({ core }).core)
  assert.deepEqual(result.map(e => e.stat), ['attributeAnomalyCritDmg', 'anomalyReleaseCritDmg', 'turbulenceCritDmg', 'resPen'])
  assert.ok(result.slice(0, 3).every(e => e.elementFilter[0] === '物理'))
  const last = structure(result.at(-1))
  assert.deepEqual([last.damage, last.elements, last.profession], [['anomalyRelease', 'attributeAnomaly'], ['风'], '异常'])
  for (const prefix of ['全队造成[感电]伤害时', '全队触发[风化]时', '[风化]状态下']) {
    const [other] = read(prefix + '，无视目标20%风属性伤害抗性。')
    assert.deepEqual(structure(other).damage, [])
  }
})

test('自身和队友独立，称谓和职业跨状态共用，普通持盾人仍可选自己', () => {
  const raw = '测试员和入场角色的攻击力提升，提升效果等同于测试员初始攻击力的32%，最高不超过800点。'
  const duo = replay(parse({ core: raw }).core)
  assert.deepEqual(duo.map(e => [e.applyTarget, e.singleTeammateOnly, e.convert.ratioPercent]),
    [['self', undefined, 32], ['single', true, 32]])
  const core = '测试员将初始攻击力最高的[击破]队友视为[搭档]；测试员释放[强化特殊技]时，使[搭档]获得[明镜]状态，提升[搭档]300点攻击力和12%暴击伤害；测试员与[搭档]同时获得[星空]状态，造成的伤害提升25%。'
  const parsed = parse({ core, talent: '代理人[星空]状态的增益效果生效时，该代理人造成的伤害无视20%防御力。' })
  const list = [...replay(parsed.core), ...replay(parsed['talent-1'])]
  assert.deepEqual(list.map(e => e.applyTarget), ['single', 'single', 'self', 'single', 'self', 'single'])
  assert.ok(list.filter(e => e.applyTarget === 'single').every(e =>
    e.singleGroup === '搭档' && e.singleTeammateOnly && e.applyProfession === '击破'))
  assert.ok(list.filter(e => e.applyTarget === 'self').every(e => !e.applyProfession && !e.singleTeammateOnly))
  assert.equal(read('[明镜]存在期间，持有者的攻击力提升200点。')[0].singleTeammateOnly, undefined)
  assert.equal(read('测试员和全队角色的暴击率提升10%。').length, 1)
})

test('同名状态关联跨句的刷新、消耗和失效，多个时长不取末项', () => {
  const core = '全队角色获得[晨光]状态。[晨光]状态持续10秒。重复触发时刷新[晨光]的持续时间。消耗所有[晨光]。[晨光]状态结束时，回复5点能量。[晨曦]状态持续16秒。'
  const entry = text => parse({ core: text, talent: '[晨光]状态下，暴击率提升8%。' })['talent-1'].effects[0]
  const e = entry(core)
  assert.deepEqual([e.durationSeconds, e.layerC.applyTarget, e.layerC.enabledDefault], [10, 'team', false])
  assert.match(e.reviewReasons.join(), /刷新持续时间.*消耗所有.*结束/)
  assert.equal(entry(core + '[晨光]状态持续14秒。').durationSeconds, null)
})

test('决算分段按累计区间而非区间终点取层数，断档、合计冲突、否定和未知招式不产全局倍率', () => {
  const core = '[普通攻击：飞星]的终结一击命中敌人时，若敌人处于失衡状态，会对其触发[决算]效果，使得招式的终结一击伤害倍率提升420%，此外[决算]效果会根据触发时敌人剩余的失衡时间，使得该招式伤害倍率进一步提升：敌人失衡时间小于等于3秒的部分，每剩余1秒，招式伤害倍率提升100%，3秒到7秒的部分，每剩余1秒，招式伤害倍率提升50%，总共最多可以提升920%的招式伤害倍率。'
  const list = replay(parse({ core, skills: moves }).core)
  assert.deepEqual(list.map(e => [e.valuePerStack || e.value, e.maxStacks]), [[420, 1], [100, 3], [50, 4]])
  for (const e of list) assert.deepEqual([e.stat, e.applySituation, ids(e), e.enabledDefault], ['settlementDmgMult', 'stagger', ['a'], false])
  for (const broken of [core.replace('920%', '900%'), core.replace('3秒到', '4秒到'), core.replace('会对其', '不会对其'), core.replace('飞星', '未知')]) {
    assert.deepEqual(read(broken), [])
  }
  const [non] = read('[普通攻击：飞星]的终结一击命中非失衡状态下的敌人时也可触发[决算]效果，使得招式的终结一击伤害倍率固定提升200%。')
  assert.equal(non.applySituation, 'non_stagger')
})

test('紊乱和乱流基础倍率不进直伤，剩余时间必须有可整除上限，消耗者与受益人分开', () => {
  const core = '并使物理异常状态下的敌人被触发[紊乱]效果时，每有1秒物理异常状态剩余时间，[紊乱]效果的伤害倍率提升15%，最多提升{CAL:15*8,1,2}%。'
  const [e] = replay(parse({ core }).core)
  assert.deepEqual([e.stat, e.valuePerStack, e.maxStacks, e.applyTarget, e.elementFilter], ['disorderBaseMult', 15, 8, 'team', ['物理']])
  assert.deepEqual(read(core.replace('{CAL:15*8,1,2}', '127')), [])
  const [rate] = read('测试员下一次触发[乱流]时，会消耗3点[青色]使此时[乱流]的伤害倍率提升120%。')
  assert.deepEqual([rate.stat, rate.value, rate.applyTarget], ['turbulenceBaseMult', 120, 'self'])
})

test('紊乱易伤下限要求阈值、结果和作用范围三者一致', () => {
  const core = '全队角色造成[紊乱]伤害时，若目标未处于失衡状态，此次[紊乱]伤害额外计算30%的特殊失衡易伤倍率加成；若目标已处于失衡状态且此时失衡易伤倍率不高于{CAL:0.30+1,100,2}%，此次[紊乱]伤害的失衡易伤倍率视为130%。'
  const [floor] = read(core)
  assert.deepEqual([floor.stat, floor.value, floor.applyTarget], ['disorderStaggerFloor', 130, 'team'])
  assert.deepEqual(read(core.replace('为130%', '为160%')), [])
  assert.deepEqual(read(core.split('；')[1]), [])
})

test('有同名伤害才能关联额外一击，不能借队友、特殊变体或其他角色招式', () => {
  const core = '队伍中其他角色命中敌人时，会触发[风铃]效果，消耗8点[光点]，对目标造成等同于测试员270%攻击力的火属性伤害。'
  const s = skill('x', '风铃')
  assert.deepEqual(ids(read(core, [s])[0]), ['x'])
  for (const skills of [[], [s, { ...s, id: 'dup' }], [{ ...s, agentId: 'guest' }]]) assert.deepEqual(read(core, skills), [])
  assert.deepEqual(read(core.replace('触发[风铃]', '触发特殊的[风铃]'), [s]), [])
  assert.deepEqual(read(core.replace('测试员', '队友'), [s]), [])
})

test('招式别名、发射物、跨段倍率都限定到实际持有的招式', () => {
  const special = '强化特殊技为[晴空]，发动时造成伤害。'
  const talent = '且[晴空]必定暴击，[晴空]造成暴击时暴击伤害提升30%。'
  const a = parse({ special, talent, skills: moves })['talent-1']
  assert.deepEqual(replay(a).map(e => [e.stat, e.value, ids(e)]), [['critRate', 100, ['b']], ['critDmg', 30, ['b']]])
  const b = parse({ special: '发射冰锥，造成伤害。', talent: '[冰锥]造成的伤害提升30%。',
    skills: [...moves, skill('p', '强化特殊技：圆舞·额外冰锥', 'specialEnhanced')] })
  assert.deepEqual(ids(mapped(b['talent-1'])[0]), ['p'])
  const core = '[普通攻击：浮光]第一/二/三段的最后一击命中敌人时，额外造成80%/90%/100%攻击力的冰属性伤害。'
  const parts = [...'一二三'].map(x => skill(x, '普通攻击：浮光 第' + x + '段'))
  assert.deepEqual(read(core, parts).map(e => [ids(e)[0], e.value]), [['一', 80], ['二', 90], ['三', 100]])
  assert.deepEqual(read(core.replace('90%/', ''), parts), [])
})

test('蓄能时间和消耗步长跨句只绑定同一施放者、同一招式和同名弹体', () => {
  const core = '发动[强化特殊技：圆舞]时可以长按进行蓄能，最多持续1.2秒，测试员会额外发射飞弹攻击敌人。每蓄能0.3秒，测试员都会消耗1点[能量]追加发射一枚飞弹，每颗追加飞弹攻击造成测试员160%攻击力的物理伤害。'
  const [e] = read(core)
  assert.deepEqual([ids(e), e.valuePerStack, e.maxStacks], [['b'], 160, 4])
  assert.deepEqual(read(core.replace('追加飞弹', '追加光弹')), [])
  const energy = '发动[强化特殊技：圆舞]时，直到松开按键或累计消耗100点能量；[强化特殊技：圆舞]每消耗5点能量会使本次衔接的[普通攻击：飞星]造成的伤害提升6%。'
  const [next] = read(energy)
  assert.deepEqual([ids(next), next.valuePerStack, next.maxStacks], [['a'], 6, 20])
  assert.deepEqual(read(energy.replace('发动[强化特殊技：圆舞]', '发动[强化特殊技：其他]')), [])
})

test('毁伤触发与积攒量使用两种独立字段，补全伤害字样不改变受益对象', () => {
  const core = '全队代理人造成的[毁伤]伤害也可使目标积攒等同于该次实际伤害38%的[烬痕]。'
  const talent = '全队造成[毁伤]伤害和测试员使敌人积攒[烬痕]时，[烬痕]积攒量额外提升22%。'
  const p = parse({ core, talent })
  assert.deepEqual(replay(p.core).map(e => [e.stat, e.value, e.applyTarget]), [['custom:emberMarkRatio', 38, 'team']])
  assert.deepEqual(replay(p['talent-1']).map(e => [e.stat, e.value, e.applyTarget]),
    [['custom:emberMarkAccumulationBonus', 22, 'self'], ['custom:emberMarkAccumulationBonus', 22, 'teammates']])
})

test('跨招式同名状态改写只追加比例、上限和等级成长，缺少原始上限时不生成', () => {
  const special = '全队角色获得[月色]效果，期间防御力提升，测试员初始最大生命值大于10000点时，每多拥有1000点生命值获得{CAL:20+AvatarSkillLevel(1)*2,1,3}点防御，最高不超过{CAL:200+AvatarSkillLevel(1)*20,1,2}点。'
  const core = '若拥有[珠光]，则消耗1点[珠光]使[月色]状态下提供的防御力提升效果及其上限额外提升25%。'
  const p = parse({ core, special })
  const [amount] = replay(p.core)
  assert.deepEqual(amount.convert, { from: 'hp', panelSource: 'external', ratioPercent: 0.55, cap: 55, initialBase: 10000,
    ratioLevelSource: 'skillLevelSpecial', ratioPercentPerLevel: 0.05, capPerLevel: 5 })
  assert.equal(amount.enabledDefault, false)
  assert.equal(mapped(p['skill-special-0'])[0].convert.ratioPercent, 2.2)
  for (const invalid of [special + special, special.replace('月色', '月光'), special.split('，最高')[0]]) {
    assert.deepEqual(mapped(parse({ core, special: invalid }).core), [])
  }
})

test('并列无视抗性按招式和异常拆开，不让未确认的本体退化成全局穿透', () => {
  const core = '[强化特殊技：圆舞]、特殊的[光环]效果、[灼烧]伤害将无视目标25%火属性伤害抗性。'
  const skills = [...moves, skill('p', '光环-特殊')]
  const [direct, burn] = replay(parse({ core, skills }).core)
  assert.deepEqual(ids(direct), ['b', 'p'])
  assert.deepEqual(structure(burn).damage, ['attributeAnomaly'])
  assert.deepEqual(read(core, moves).map(e => structure(e).damage), [['attributeAnomaly']])
  assert.deepEqual(read(core.replace('火属性', '风属性'), skills), [])
  const other = read('测试员造成的属性异常伤害、[紊乱]伤害无视敌人15%全属性伤害抗性。')
  assert.deepEqual(other.map(e => structure(e).damage), [['anomalyRelease', 'attributeAnomaly', 'radiance', 'turbulence'], ['disorder']])
})

test('每枚伤害必须有一一对应的发射数量与伤害类型，忽略持有上限', () => {
  const core = '测试员在疾跑状态下时，会发射4个火花，每个火花造成测试员攻击力120%的伤害，且造成的伤害视为[连携技]伤害。'
  const [e] = read(core)
  assert.deepEqual([e.valuePerStack, e.maxStacks, e.skillTargets[0].skillType], [120, 4, 'chain'])
  assert.deepEqual(read(core.replace('发射4个', '最多持有4个')), [])
  assert.deepEqual(read(core.replace('每个火花', '每个光环')), [])
  assert.deepEqual(read(core.replace('测试员攻击力', '队友攻击力')), [])
})

test('异放的额外倍率限定同一消耗来源和事件，多个来源时均不代选', () => {
  const core = '发动[普通攻击：飞星]的终结一击命中处于冰属性异常状态的敌人时，触发1次[异放]效果，固定结算400%倍率的对应属性的属性异常伤害，招式发动时消耗1点[水滴]。'
  const talent = '消耗[水滴]造成的[异放]效果的倍率提升110%。'
  const skills = [...moves, { ...skill('x', '异放'), damageType: 'anomalyRelease' }]
  const run = text => replay(parse({ core: text, talent, skills })['talent-1'])
  const [extra] = run(core)
  assert.deepEqual([extra.stat, extra.value, ids(extra)], ['anomalyReleaseMult', 110, ['a', 'x']])
  assert.deepEqual(run(core.replace('水滴', '水珠')), [])
  assert.deepEqual(run(core + core.replace('普通攻击：飞星', '强化特殊技：圆舞')), [])
})

test('格挡反击只限定明确的两招反击段，缺一不当作全局增伤', () => {
  const core = '在[特殊技]或[强化特殊技]中，通过无敌效果成功格挡攻击时，后继反击造成的伤害提升30%。'
  const skills = [skill('x', '特殊技：碎石·格挡反击', 'special'), skill('y', '强化特殊技：开山·格挡反击', 'specialEnhanced')]
  assert.deepEqual(ids(read(core, skills)[0]), ['x', 'y'])
  assert.deepEqual(read(core, skills.slice(1)), [])
  assert.deepEqual(read('将消耗1枚[星核]，且[星核]造成的伤害额外提升50%。', []), [])
})

test('触发条件的紊乱不会污染独立招式穿透，非失衡并列情况不强制判为失衡', () => {
  const [hit] = read('队伍中任意角色触发[紊乱]效果时，测试员获得2点[水滴]，且在下一次[北风]期间，[普通攻击：飞星]将无视目标30%冰属性伤害抗性。')
  assert.deepEqual([ids(hit), structure(hit).damage], [['a'], []])
  const [strict] = read('测试员攻击命中处于失衡状态下的敌人时，自身造成的伤害提升18%。')
  const [either] = read('测试员攻击命中处于失衡状态或属性异常状态下的敌人时，自身造成的伤害提升18%。')
  assert.deepEqual([strict.applySituation, either.applySituation], ['stagger', 'global'])
  assert.equal(either.enabledDefault, false)
  const [ambiguous] = read('测试员攻击命中处于[红色]状态下的敌人，或队伍中任意角色对该敌人触发[强击]时，将会无视其18%防御力。')
  assert.equal(ambiguous.enabledDefault, false)
})
