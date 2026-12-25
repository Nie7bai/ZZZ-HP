import assert from 'node:assert/strict'
import test from 'node:test'
import { extractAgentBuffItems, prepareAgentSources, simplifyText, resolveStatField } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { smartMergeParse } from '../src/services/nanokaBuffService.js'
import { compareAgent, summarize } from './nanoka-agent-coverage.mjs'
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
const special = text => parse({ special: text })['skill-special-0']

test('明确受益的整招涵盖原始分段，排除触发招式、其他角色和同前缀变体', () => {
  const core = '发动[特殊技]后，[普通攻击：旋风]造成的伤害提升10%，最多叠加3层。'
  const segments = [skill('one', '普通攻击：旋风·一段'), skill('two', '普通攻击：旋风·二段')]
  const skills = [...segments, { ...segments[0], agentId: 'other', id: 'unrelated' }]
  const [result] = mapped(parse({ core, skills }).core)
  assert.equal(result.stat, 'skillDmgBonus')
  assert.deepEqual(result.skillTargets.map(t => t.skillId), ['one', 'two'])
  assert.deepEqual([result.valuePerStack, result.maxStacks], [10, 3])
  for (const other of [skill('variant', '普通攻击：旋风·极'), { ...skills[0], id: 'duplicate' }]) {
    const item = parse({ core, skills: [...skills, other] }).core
    assert.equal(mapped(item).length, 0)
    assert.ok(item.effects[0].anchors.pendingTargets[0].candidateSkillIds.includes(other.id))
  }
  const [plain] = mapped(parse({ core: '[特殊技]命中时，自身造成的伤害提升13%。' }).core)
  assert.equal(plain.stat, 'dmgBonus')
  assert.equal(plain.skillTargets, undefined)
})

test('招式与数值顺序对应，必暴只折算明确的受益招式', () => {
  const core = '[连携技]/[终结技]造成的伤害分别提升10%/25%。[强化特殊技]命中时必定暴击。'
  const effects = mapped(parse({ core }).core)
  assert.deepEqual(effects.map(k => [k.stat, k.value, k.skillTargets[0].skillType]),
    [['skillDmgBonus', 10, 'chain'], ['skillDmgBonus', 25, 'ultimate'], ['critRate', 100, 'specialEnhanced']])
  assert.equal(effects[2].enabledDefault, false)
  for (const raw of ['本次攻击必定触发暴击。', '[普通攻击]不会必定暴击。', '[连携技]/[终结技]造成的伤害提升5%/6%/7%。']) {
    assert.equal(mapped(parse({ core: raw }).core).length, 0)
  }
})

test('冒号引出的具名授予传递给后续招式，最终伤害和普通增伤分开，固定冲击力不能转成百分比', () => {
  const core = '全队角色获得[春风]效果：暴击伤害提升12%；[春风]状态下，角色的[连携技]/[终结技]造成的最终伤害提升8%/15%；自身冲击力提升30点。'
  const effects = mapped(parse({ core }).core)
  assert.deepEqual(effects.map(e => [e.stat, e.applyTarget, e.value]),
    [['critDmg', 'team', 12], ['finalDmgBonus', 'team', 8], ['finalDmgBonus', 'team', 15]])
})

test('CAL 的显示倍率只乘一次，不能把回复量或无效倍率读作增益', () => {
  for (const expression of ['0.08+AvatarSkillLevel(1)*0.01,100,2', '8+AvatarSkillLevel(1),1,2']) {
    const raw = '全队角色造成的伤害提升{CAL:' + expression + '}%。'
    const item = special(raw)
    const [base, per] = mapped(item)
    assert.equal(item.rawText, raw)
    assert.equal(base.value, 8)
    assert.equal(per.convert.ratioPercent, 100)
    assert.equal(per.convert.from, 'skillLevelSpecial')
    assert.equal(base.enabledDefault, false)
  }
  for (const invalid of ['暴击率提升{CAL:2,5,2}%', '防御力提升{CAL:0.5,100,2}点', '每秒回复生命值的{CAL:0.1,100,2}%']) {
    assert.deepEqual(mapped(special(invalid)), [])
  }
})

test('逐级比例加逐级固定点数共用一个总上限，重解析及编辑合并后仍可按等级结算', () => {
  const raw = '友方单位的攻击力提升，提升数值等同于自身{CAL:13+AvatarSkillLevel(1)*0.8,1,2}%初始攻击力+{CAL:40+AvatarSkillLevel(1)*4,1,2}点，最高不超过600点。'
  const item = special(raw)
  const [source] = prepareAgentSources([item])
  const replay = simplifyText({ sourceContext: source.sourceContext, text: item.rawText, agentId: agent.id })
  for (const res of [item, replay]) {
    const [fixed, per, share] = mapped(res)
    assert.deepEqual(mapped(res).map(e => [e.stat, e.applyTarget, e.enabledDefault]), Array(3).fill(['atk', 'team', false]))
    assert.equal(per.convert.from, 'skillLevelSpecial')
    const c = share.convert
    assert.equal(c.panelSource, 'external')
    assert.equal(c.ratioLevelSource, 'skillLevelSpecial')
    assert.equal(c.capPerLevel, -4)
    for (const level of [1, 6, 12, 16]) {
      const base = fixed.value + level * per.convert.ratioPercent / 100
      const cap = c.cap + (level - 1) * c.capPerLevel
      const ratio = c.ratioPercent + (level - 1) * c.ratioPercentPerLevel
      for (const atk of [0, 1500, 5000]) {
        const actual = base + Math.min(cap, atk * ratio / 100)
        assert.ok(Math.abs(actual - Math.min(600, 40 + 4 * level + atk * (13 + level * 0.8) / 100)) < 1e-7)
      }
    }
    const merged = smartMergeParse({ rows: [{ key: 'x' }], keywords: [{ ...res.effects[2], key: 'x' }] })
    assert.deepEqual(merged.rows[0].effect.convert, c)
  }
  for (const bad of [raw.replace('600点', '80点'), raw.replace('自身', '敌方'), raw.replace('13+', '13/0+'), raw.replace('13+AvatarSkillLevel(1)', '13+AvatarSkillLevel(3)')]) {
    assert.deepEqual(mapped(special(bad)), [])
  }
})

test('状态固定值和每档成长使用满额点交叉核定，矛盾时保留原文', () => {
  const raw = '为全队角色施加[星辉]状态；[星辉]状态下，防御力提升10点，自身每拥有100点初始攻击力，可使防御力额外提升{CAL:2+AvatarSkillLevel(1)*0.5,1,2}点，[星辉]状态最多可提升{CAL:50+AvatarSkillLevel(1)*10,1,2}点防御力，当自身的初始攻击力达到2000点时，上述增益效果达到最大值。'
  const [base, derived] = mapped(special(raw))
  assert.equal(base.value, 10)
  assert.equal(derived.applyTarget, 'team')
  assert.deepEqual(derived.convert, { from: 'atk', panelSource: 'external', initialBase: 0,
    ratioPercent: 2.5, cap: 50, ratioLevelSource: 'skillLevelSpecial', ratioPercentPerLevel: 0.5, capPerLevel: 10 })
  const bad = special(raw.replace('2000点', '2500点'))
  assert.deepEqual(mapped(bad), [])
  assert.ok(bad.waste.some(w => w.reason.includes('满额点')))
})

test('百分点转模认超出部分和常量公式；来源、步长和封顶点须一致', () => {
  const core = '初始暴击率超过50%时，超出部分每1个百分点使全队角色攻击力额外提升20点，额外提升的攻击力不超过{CAL:(100-50)*20,1,2}点。'
  const [bonus] = mapped(parse({ core }).core)
  assert.deepEqual(bonus.convert, { from: 'critRate', panelSource: 'external', initialBase: 50, ratioPercent: 2000, cap: 1000 })
  const hp = '初始生命值高于11500时，每超过400点生命值，可使自身暴击率提升2%，当初始最大生命达到19500时效果达最大可提升40%。'
  assert.equal(mapped(parse({ core: hp }).core)[0].convert.cap, 40)
  assert.equal(mapped(parse({ core: hp.replace('40%', '42%') }).core).length, 0)
})

test('异常持续时间按元素和秒数映射，不能把普通状态或延长至某值直接相加', () => {
  for (const [name, element] of [['灼烧', '火'], ['霜寒', '冰'], ['畏缩', '物理']]) {
    const core = '施加[' + name + ']效果时，该效果的持续时间提升2.5秒。'
    const [bonus] = mapped(parse({ core }).core)
    assert.deepEqual([bonus.stat, bonus.value, bonus.elementFilter, bonus.applyTarget], ['anomalyDuration', 2.5, [element], 'team'])
  }
  for (const core of ['护盾持续时间提升3秒', '[感电]效果的持续时间提升至10秒', '施加[未知]效果时，该效果的持续时间增加3秒']) {
    assert.ok(mapped(parse({ core }).core).every(e => e.stat !== 'anomalyDuration'))
  }
  assert.equal(resolveStatField({ stat: '暴击率', action: '提升', unit: '秒' }), '')
  assert.equal(resolveStatField({ stat: '异常持续时间', action: '提升', unit: '%' }), '')
})

test('异常种类按受益对象选取，不让触发词覆盖它，明确并列的伤害分别保留', () => {
  const [anomaly] = mapped(parse({ core: '触发[紊乱]时，全队角色造成的属性异常伤害提升18%。' }).core)
  assert.equal(anomaly.stat, 'attributeAnomalyDmgBonus')
  const hit = mapped(parse({ core: '全队角色造成的[侵蚀]伤害和[侵蚀]状态被结算的[紊乱]伤害提升12%。' }).core)
  assert.deepEqual(hit.map(e => [e.stat, e.elementFilter]), [
    ['attributeAnomalyDmgBonus', ['以太']], ['anomalyReleaseDmgBonus', ['以太']],
    ['turbulenceDmgBonus', ['以太']], ['disorderDmgBonus', ['以太']],
  ])
  const both = mapped(parse({ core: '自身造成的[风化]和[乱流]伤害提升15%。' }).core)
  assert.deepEqual(both.map(e => e.stat), ['attributeAnomalyDmgBonus', 'anomalyReleaseDmgBonus', 'turbulenceDmgBonus'])
  assert.deepEqual(both.map(e => e.elementFilter), [['风'], ['风'], 'all'])
})

test('固定异放倍率和相对原异常比例分开计算，元素或项数冲突时不猜', () => {
  const raw = '命中处于火属性异常状态、冰属性异常状态的敌人时，触发一次[异放]效果：按照固定倍率额外结算一次对应属性的属性异常伤害，倍率为每10点初始异常掌控4%/5.4%，当目标处于失衡状态下时，该伤害倍率额外提升50%。'
  const effects = mapped(parse({ core: raw }).core)
  assert.deepEqual(effects.slice(0, 2).map(e => [e.elementFilter, e.convert.ratioPercent, e.enabledDefault]), [[['火'], 40, false], [['冰'], 54, false]])
  assert.equal(effects[2].stat, 'anomalyReleaseMultFactor')
  assert.equal(effects[2].applySituation, 'stagger')
  for (const core of [raw.replace('4%/', '4%/3%/'), raw.replace('冰属性', '火属性'), raw.replace('固定倍率', '不明倍率')]) {
    assert.ok(mapped(parse({ core }).core).every(e => !e.stat.startsWith('anomalyReleaseMult')))
  }
})

test('被动每层改写只补差额，引用同名状态并从整段回查上限', () => {
  const core = '施加1层[软化]，每层[软化]使目标的失衡易伤倍率提升4%，最多叠加10层。'
  for (const tail of ['提升至6%', '提升效果提升至原本的150%']) {
    const talent = '[核心被动：骤雨]中，每层[软化]提供的失衡易伤倍率' + tail
    const [gain] = mapped(parse({ core, talent })['talent-1'])
    assert.deepEqual([gain.stat, gain.valuePerStack, gain.maxStacks, gain.enabledDefault], ['staggerVulnerable', 2, 10, false])
    assert.deepEqual(mapped(parse({ core: core + core, talent })['talent-1']), [])
    assert.deepEqual(mapped(parse({ core, talent: talent.replace('软化', '其他') })['talent-1']), [])
  }
  const special = '目标每拥有一层[核心被动：骤雨]中的[软化]，招式对其造成的伤害提升3%。'
  const skills = [skill('x', '强化特殊技：圆舞', 'specialEnhanced')]
  const [hit] = mapped(parse({ core, special, skills })['skill-special-0'])
  assert.deepEqual([hit.valuePerStack, hit.maxStacks, hit.skillTargets[0].skillId], [3, 10, 'x'])
})

test('消耗型层数需要明确的授予上限，资源、伤害倍率和失衡上限不能伪装成属性', () => {
  const talent = '命中后获得1层充能（上限3层）；[终结技]命中敌人时，消耗所有充能，每层充能使当前招式造成的伤害提升15%。'
  const [bonus] = mapped(parse({ talent })['talent-1'])
  assert.deepEqual([bonus.stat, bonus.valuePerStack, bonus.maxStacks], ['skillDmgBonus', 15, 3])
  for (const core of [talent.replace('（上限3层）', ''), '[能量]的伤害倍率提升，提升效果等同于自身攻击力的100%。',
    '造成的失衡值提升5%，最多额外提升40%。', '生命值最多降低至1。', '额外造成等同于测试员320%攻击力的伤害。',
    '[核心被动]提供的全队攻击力加成额外提升20%。', '风属性直接攻击伤害和触发[标记]属性的直接攻击伤害额外提升20%。']) {
    assert.deepEqual(mapped(parse({ core }).core), [])
  }
})

test('在战斗中触发的临时面板增益附复核标记，显式初始面板保持局外', () => {
  const core = '处于[共鸣]状态时，全队最大生命值提升10%，持续10秒。'
  const [hit] = mapped(parse({ core }).core)
  assert.deepEqual([hit.stat, hit.enabledDefault], ['inCombatHpPercent', false])
  assert.equal(mapped(parse({ core: '全队初始攻击力提升10%。' }).core)[0].stat, 'externalAtkPercent')
})

test('队伍人数与点数匹配，不能在不等长、职业未知或单位冲突时只拿末档', () => {
  const core = '队伍中存在其他1/2名[击破]角色时，自身的攻击力提升300/900点。'
  const good = mapped(parse({ core }).core)
  assert.deepEqual(good.map(e => [e.value, e.teamProfession, e.teamProfessionValues]),
    [[300, '击破', [300, null, null]], [900, '击破', [null, 900, null]]])
  for (const bad of [core.replace('300/', '300/600/'), core.replace('击破', '未定'), core.replace('300/', '300%/')]) {
    assert.deepEqual(mapped(parse({ core: bad }).core), [])
  }
})

test('同一预测不能抵多条历史效果，严格匹配优先，不能跨来源抵扣', () => {
  const gain = { stat: 'atk', kind: 'fixed', value: 30, applyTarget: 'self' }
  const block = { doc: { slot: 'core' }, id: 'core', effects: [{ ...gain, value: 20 }, gain, gain] }
  const candidate = { shape: structure(gain), missing: [] }
  const rows = compareAgent([block], [{ slot: 'core', effects: [candidate] }, { slot: 'extra', effects: [candidate] }])
  assert.deepEqual(rows.map(r => r.reason), ['stat', 'exact', 'stat'])
  assert.equal(summarize(rows).sameStat, 1)
})
