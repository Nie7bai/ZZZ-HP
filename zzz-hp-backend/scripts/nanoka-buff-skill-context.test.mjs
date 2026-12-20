import assert from 'node:assert/strict'
import test from 'node:test'
import { extractAgentBuffItems, prepareAgentSources, simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { smartMergeParse } from '../src/services/nanokaBuffService.js'
import { readFixture } from './fixtures/nanoka/index.mjs'

const prose = (name, desc, potential = []) => ({ name, desc, potential })
const special = (text, potential) => prose('强化特殊技：试验', text, potential)
const table = (param, potential = []) => ({ name: '强化特殊技:试验', param, potential })
const rate = (desc, extra = {}) => ({ name: '暴击率提升', desc, ...extra })

function extract({ basic = '', entries = [], core = '', extra = '', talent = '', name = '未命名' }) {
  const detail = {
    name, passive: { level: [{ level: 1, desc: [core, extra] }] }, talent: [{ desc: talent }],
    skill: { basic: { description: [prose('普通攻击：试验', basic)] }, special: { description: entries } },
  }
  const before = JSON.stringify(detail)
  const result = extractAgentBuffItems({ detail, nanokaId: 'demo' })
  assert.equal(JSON.stringify(detail), before)
  return result.items
}

test('特殊技在后，普攻在前。只继承同名状态的对象和时长，保留原句与出处', () => {
  const basic = '[鸣响]状态下，暴击伤害提升25%。'
  for (const name of ['甲乙', '代号44']) {
    const [use, grant] = extract({ name, basic, entries: [special('发动后，全队角色获得[鸣响]状态，持续8秒。')] })
    assert.equal(use.rawText, basic)
    assert.equal(grant.effects.length, 0)
    const [effect] = use.effects
    assert.equal(effect.layerC.applyTarget, 'team')
    assert.equal(effect.durationSeconds, 8)
    assert.equal(effect.layerC.enabledDefault, false)
    assert.deepEqual(effect.anchors.skillTargets, [])
    assert.equal(use.sentences[0].stateReferences[0].grant.slot, grant.slot)
    assert.equal(use.sentences[0].stateReferences[0].grant.raw, grant.sentences[0].rawSentence)
    assert.equal(use.containerIndex, 0)
  }
})

test('同名状态可在核心、额外、招式和影画间引用，局部明示目标与时长优先', () => {
  const [core, extra, talent] = extract({
    core: '全队角色获得[波纹]状态，持续10秒。',
    extra: '[波纹]状态下的角色暴击率提升5%。',
    talent: '处于[波纹]时，自身暴击率提升7%，持续3秒。',
  })
  assert.equal(core.effects.length, 0)
  assert.equal(extra.effects[0].layerC.applyTarget, 'team')
  assert.equal(talent.containerIndex, 1)
  assert.equal(talent.effects[0].layerC.applyTarget, 'self')
  assert.equal(talent.effects[0].durationSeconds, 3)
})

test('同名冲突、匿名、影画反向和潜能异档不跨块借值', () => {
  const desc = '全队角色获得[波纹]状态，持续8秒。'
  const basic = '[波纹]状态下，暴击率提升10%。'
  for (const options of [
    { entries: [special(desc), prose('特殊技：二', '自身进入[波纹]状态，持续3秒。')] },
    { talent: desc }, { entries: [special(desc, [1001])] },
    { entries: [special(desc)], basic: '该状态下，暴击率提升10%。' },
    { entries: [special('自身无法获得[波纹]状态，持续9秒。')] },
  ]) {
    const item = extract({ basic, ...options }).find(i => i.skillDesc?.category === 'basic')
    const ref = item.sentences[0].stateReferences[0]
    assert.notEqual(ref.resolution, 'linked')
    assert.equal(ref.grant, null)
    assert.equal(item.effects[0].durationSeconds, null)
    assert.equal(item.effects[0].slots.target, '无法提取')
    assert.equal(item.effects[0].slots.enabledDefault, '关闭')
  }
})

test('跨块状态授予与转模保留真实来源，不把触发招式当受益招式', () => {
  const [use] = extract({
    core: '[星辉]效果会提供等同于自身的40%初始攻击力的攻击力加成，最多提升1200点。',
    entries: [special('为全队角色施加[星辉]效果，持续10秒。')],
  })
  const [effect] = use.effects
  assert.equal(effect.layerC.applyTarget, 'team')
  assert.equal(effect.layerC.convert.panelSource, 'external')
  assert.equal(effect.layerC.convert.ratioPercent, 40)
  assert.equal(effect.layerC.convert.cap, 1200)
  assert.deepEqual(effect.anchors.skillTargets, [])
})

test('另一招式提供层数、持续时间和受益方。多个矛盾上限不得取一个凑数', () => {
  const basic = '每层[信标]使暴击率提升2%。'
  const grant = special('全队角色获得1层[信标]，最多叠加3层，持续10秒。')
  const [item] = extract({ basic, entries: [grant] })
  const [effect] = item.effects
  assert.equal(effect.layerC.kind, 'stacked')
  assert.equal(effect.layerC.maxStacks, 3)
  assert.equal(effect.layerC.valuePerStack, 2)
  assert.equal(effect.layerC.applyTarget, 'team')
  assert.equal(effect.layerC.enabledDefault, false)
  assert.equal(effect.durationSeconds, 10)
  const [conflict] = extract({ basic, entries: [grant, prose('特殊技：副', '[信标]最多叠加6层。')] })
  assert.equal(conflict.effects[0].stackMax, null)
  assert.equal(conflict.effects[0].slots.stacks, '无法提取')
})

test('招式参数按类别、标题和潜能配对，先参数后文案也能用，原文不变', () => {
  const text = '全队角色暴击率提升，持续10秒。'
  const items = extract({ basic: text, entries: [
    table([rate('10%')]), special(text, [2, 1]), table([rate('16%')], [1, 2]), special(text),
  ] })
  assert.equal(items[0].effects[0].layerC, null)
  assert.deepEqual(items.slice(1).map(i => i.effects[0].layerC.value), [16, 10])
  for (const item of items.slice(1)) {
    assert.equal(item.rawText, text)
    assert.equal(item.sentences[0].rawSentence, text.slice(0, -1))
    assert.equal(item.effects[0].layerC.enabledDefault, false)
    assert.match(item.effects[0].reviewReasons[0], /招式参数/)
    assert.equal(item.effects[0].durationSeconds, 10)
  }
})

test('同一句的参数证据和默认开关只影响实际填值的效果', () => {
  const [item] = extract({ entries: [
    special('自身暴击率提升，自身攻击力提升100点。'), table([rate('12%')]),
  ] })
  const [filled, literal] = item.effects
  assert.equal(filled.layerC.enabledDefault, false)
  assert.match(filled.reviewReasons[0], /招式参数/)
  assert.equal(literal.layerC.value, 100)
  assert.equal(literal.layerC.enabledDefault, true)
  assert.deepEqual(literal.reviewReasons, [])
  const [scaled] = extract({ entries: [
    special('全队攻击力提升，提升效果等同于自身30%初始攻击力，最多提升900点。'), table([prose('攻击力提升值', '10点')]),
  ] })
  assert.equal(scaled.effects.length, 1)
  assert.equal(scaled.effects[0].layerC.convert.ratioPercent, 30)
  assert.deepEqual(scaled.waste, [])
})

test('名称近似的倍率、失衡、耗能和点数不填入百分比。显式原文不被替换', () => {
  for (const params of [
    [rate('12点')], [rate('20%'), rate('30%')], [rate('每秒消耗10点')],
    [prose('伤害倍率', '800%'), prose('失衡倍率', '10%'), prose('能量消耗', '60点')],
    [prose('暴击率降低', '10%')], [rate('{CAL:AvatarSkillLevel(2)*AvatarSkillLevel(2),1,2}%')],
    [rate('{CAL:invalid(),1,2}%')], [rate('0%')],
  ]) {
    const [use] = extract({ entries: [special('自身暴击率提升，持续7秒。'), table(params)] })
    assert.ok(use.effects.every(e => !e.layerC))
  }
  const [explicit] = extract({ entries: [special('自身暴击率提升17%。'), table([rate('30%')])] })
  assert.equal(explicit.effects[0].layerC.value, 17)
})

test('Skill 和 Prop 必须精确相同，按百分比单位还原初始及成长，等级不取固定满级', () => {
  const ref = '{Skill:23, Prop:4001}'
  const entry = special('全队角色暴击率提升' + ref + '%。')
  const param = rate(ref, { param: { 23: { main: 1500, growth: 100, format: '%' } } })
  const [item] = extract({ entries: [entry, table([param])] })
  assert.equal(item.rawText, entry.desc)
  assert.equal(item.effects.length, 2)
  const [fixed, coefficient] = item.effects.map(k => k.layerC)
  assert.equal(fixed.value, 14)
  assert.equal(coefficient.convert.from, 'skillLevelSpecial')
  assert.equal(coefficient.convert.ratioPercent, 100)
  for (const desc of ['{Skill:24, Prop:4001}', '{Skill:23, Prop:4002}']) {
    const [other] = extract({ entries: [entry, table([{ ...param, desc }])] })
    assert.ok(other.effects.every(e => !e.layerC))
    assert.ok(other.waste.some(w => w.reason.includes('无法唯一核定')))
  }
})

test('参数独立存在时可读，不直接生成增益，不把异放倍率识别为属性增益', () => {
  const [orphan] = extract({ entries: [table([rate('10%')])] })
  assert.match(orphan.rawText, /暴击率提升 10%/)
  assert.equal(orphan.effects.length, 0)
  assert.match(orphan.waste[0].reason, /只有参数表/)
  const { items } = extractAgentBuffItems({ detail: readFixture('char', '1641') })
  const raw = items.filter(i => i.rawText.includes('{CAL:'))
  assert.ok(raw.length)
  for (const i of raw) assert.ok(i.effects.every(e => e.slots.value !== 225 && e.slots.value !== 300))
})

test('初始属性超额转模从招式等级分别读取每档增量和上限，重解析后仍保留成长', () => {
  const text = '全队角色获得增益效果，期间防御力提升，自身初始最大生命值大于16000点时，每多拥有1000点生命值获得点防御，最高不超过点。'
  const amount = '{CAL:47+3*(AvatarSkillLevel(2)-1),1,2}'
  const cap = '{CAL:470+30*(AvatarSkillLevel(2)-1),1,2}'
  const params = [prose('防御力提升值', amount + '点'), prose('防御力提升上限', cap + '点')]
  const embedded = text.replace('获得点防御', '获得' + amount + '点防御').replace('不超过点', '不超过' + cap + '点')
  for (const entries of [[special(text), table(params)], [special(embedded)]]) {
    const [item] = extract({ entries })
    assert.equal(item.effects.length, 1)
    const [k] = item.effects
    assert.equal(k.layerC.applyTarget, 'team')
    assert.deepEqual(k.layerC.convert, {
      from: 'hp', panelSource: 'external', initialBase: 16000, ratioPercent: 4.7, cap: 470,
      ratioLevelSource: 'skillLevelSpecial', ratioPercentPerLevel: 0.3, capPerLevel: 30,
    })
    const merged = smartMergeParse({ rows: [{ key: 'x' }], keywords: [{ ...k, key: 'x' }] })
    assert.deepEqual(merged.rows[0].effect.convert, k.layerC.convert)
  }
  for (const p of [[], params.slice(0, 1), [params[0], params[0], params[1]]]) {
    const [item] = extract({ entries: [special(text), table(p)] })
    assert.equal(item.effects.length, 0)
    assert.match(item.waste[0].reason, /上限/)
  }
  const [other] = extract({ entries: [special('初始攻击力大于1000点时，每多拥有100点攻击力获得点异常精通，最高不超过点。'),
    table([prose('异常精通增加值', '12点'), prose('异常精通上限', '120点')])] })
  assert.deepEqual(other.effects[0].layerC.convert, {
    from: 'atk', panelSource: 'external', initialBase: 1000, ratioPercent: 12, cap: 120,
  })
})

test('单块和全部化简均可根据原文重建，触发时间与刷新不误作增益', () => {
  const items = extract({
    basic: '处于[星]状态时，攻击力提升25点。',
    entries: [special('进入[星]状态，持续10秒。自身暴击率提升，持续5秒。命中时，若目标在0.5秒内被击败且持续时间不为0，则延长3秒[星]持续时间。'), table([rate('12%')])],
  })
  const fresh = prepareAgentSources(JSON.parse(JSON.stringify(items)))
  for (const [index, source] of fresh.entries()) {
    const next = simplifyText({ text: source.rawText, sourceContext: source.sourceContext })
    assert.deepEqual(next.effects.map(e => e.slots), items[index].effects.map(e => e.slots))
    assert.equal(next.effects.length, 1)
  }
  assert.ok(items[1].waste.some(w => w.reason.includes('延长或刷新')))
})
