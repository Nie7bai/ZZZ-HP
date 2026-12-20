import test from 'node:test'
import assert from 'node:assert/strict'
import { readStackInfo, simplifyText, UNABLE } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { observe } from '../src/services/nanoka/nanokaBuffLearning.js'
import { sourceDocument } from '../src/services/nanoka/nanokaBuffSamples.js'
import { smartMergeParse, planBuffApply } from '../src/services/nanokaBuffService.js'

const parse = (text) => simplifyText({ text }).effects
const values = (text) => parse(text).map((k) => {
  assert.ok(k.layerC, k.sentence + ' ' + k.mapping.reason)
  return k.layerC
})
const relations = (raw) => observe(sourceDocument({ kind: 'agent', objectId: 'other', name: '演示', slot: 'core', raw }))
const summary = (text) => values(text).map((e) => e.kind === 'convert'
  ? [e.stat, e.applyTarget, e.convert.from, e.convert.initialBase, e.convert.ratioPercent, e.convert.cap]
  : [e.stat, e.applyTarget, e.kind, e.value])
const energy = '当初始能量自动回复大于等于1.8点时，超过的部分每拥有0.1点初始能量自动回复，'

test('同一超额区间连续作用于两个不同单位的目标，具名上限允许换序', () => {
  for (const tail of ['异常掌控最多提升25点，造成的伤害最多提升20%', '造成的伤害最多提升20%，异常掌控最多提升25点']) {
    assert.deepEqual(summary(energy + '异常掌控额外提升2.5点，造成的伤害提升2%，' + tail), [
      ['anomalyControl', 'self', 'energyRegen', 180, 25, 25],
      ['dmgBonus', 'self', 'energyRegen', 180, 20, 20],
    ])
  }
  assert.deepEqual(summary(energy + '造成的伤害提升0.3%，最多提升35%，异常掌控提升0.5点，最多提升84点'), [
    ['dmgBonus', 'self', 'energyRegen', 180, 3, 35],
    ['anomalyControl', 'self', 'energyRegen', 180, 5, 84],
  ])
})

test('省略来源时只扣明确超出部分，普通触发门槛不参与折算', () => {
  for (const head of ['初始攻击力超过2000点的部分，每100点', '初始攻击力超过2000点的部分每100点',
    '若初始攻击力超过2000点，超过部分每100点', '若初始攻击力高于2000点，每超出100点初始攻击力']) {
    assert.deepEqual(summary(head + '使全队暴击率提升2%，最多提升20%'), [
      ['critRate', 'team', 'atk', 2000, 2, 20],
    ], head)
  }
  assert.deepEqual(summary('初始攻击力大于2000点时，每100点初始攻击力使暴击率提升1%'), [
    ['critRate', 'self', 'atk', 0, 1, null],
  ])
  assert.deepEqual(summary('当初始攻击力超过2000点时，超过部分的20%转化为防御力，最多提升900点'), [
    ['def', 'self', 'atk', 2000, 20, 900],
  ])
})

test('并列属性按数值位置、单位和上限属性配对，顺序不决定上限归属', () => {
  const text = '基于自身初始穿透率每1%，全队角色攻击力和防御力分别提升8点和6.5点，至多提升468点防御力和576点攻击力'
  assert.deepEqual(summary(text), [
    ['atk', 'team', 'penRate', 0, 800, 576],
    ['def', 'team', 'penRate', 0, 650, 468],
  ])
  assert.deepEqual(summary('每100点初始攻击力使全队暴击率和暴击伤害分别提升1%和2%，最多分别提升10%和20%'), [
    ['critRate', 'team', 'atk', 0, 1, 10],
    ['critDmg', 'team', 'atk', 0, 2, 20],
  ])
})

test('重复的提升动词允许受益者变化，新条件、固定加成和新来源另算', () => {
  assert.deepEqual(summary('初始异常掌控大于150点，每超过1点初始异常掌控会提升自身1.5点异常精通，提升0.35%全队造成的[异放]伤害'), [
    ['mastery', 'self', 'anomalyControl', 150, 150, null],
    ['anomalyReleaseDmgBonus', 'team', 'anomalyControl', 150, 35, null],
  ])
  assert.deepEqual(summary('每100点初始生命值，攻击力提升1点，同时暴击率提升2%，进入战场时，防御力提升8点，每20点异常掌控使暴击伤害提升5%'), [
    ['atk', 'self', 'hp', 0, 1, null], ['critRate', 'self', 'hp', 0, 2, null],
    ['def', 'self', 'fixed', 8], ['critDmg', 'self', 'anomalyControl', 0, 25, null],
  ])
})

test('上限归属不明确或出现冲突时不取第一个数字，后面的独立效果正常保留', () => {
  for (const tail of ['最多提升30%', '最多分别提升10%和20%和30%', '暴击率最多提升10%，暴击率最多提升20%']) {
    const result = parse('每100点初始攻击力使全队暴击率和暴击伤害分别提升1%和2%，' + tail + '，异常精通提升18点。')
    assert.equal(result.length, 3)
    assert.ok(result.slice(0, 2).every((k) => k.blocked && k.layerC === null && k.convert.convertCap === UNABLE), tail)
    assert.equal(result[2].layerC.value, 18)
  }
})

test('直接引用面板比例时，来源百分数、目标百分点和固定点数分别换算', () => {
  for (const source of ['自身30%初始攻击力', '自身初始攻击力的30%', '自身初始攻击力30%']) {
    const [e] = values('全队防御力提升，提升数值等同于' + source + '，最高不超过900点。')
    assert.equal(e.stat, 'def')
    assert.equal(e.applyTarget, 'team')
    assert.deepEqual([e.convert.from, e.convert.panelSource, e.convert.ratioPercent, e.convert.cap], ['atk', 'external', 30, 900])
  }
  assert.deepEqual(summary('根据自身初始最大生命值的2%提升自身攻击力'), [['atk', 'self', 'hp', 0, 2, null]])
  assert.deepEqual(summary('初始攻击力的20%转化为防御力'), [['def', 'self', 'atk', 0, 20, null]])
  assert.deepEqual(summary('为全队角色提供等同于自身的40%初始攻击力的攻击力加成，最多提升1200点'), [
    ['atk', 'team', 'atk', 0, 40, 1200],
  ])
  assert.deepEqual(summary('根据自身初始攻击力的0.03%提升自身的暴击伤害，最多提升105%'), [
    ['critDmg', 'self', 'atk', 0, 3, 105],
  ])
})

test('固定值与比例部分分成两项，合计封顶只扣一次固定值', () => {
  assert.deepEqual(summary('友方单位的攻击力提升，提升数值等同于自身22.6%初始攻击力+88点，最高不超过600点'), [
    ['atk', 'team', 'fixed', 88], ['atk', 'team', 'atk', 0, 22.6, 512],
  ])
  assert.deepEqual(summary('全队穿透率提升，提升效果等同于自身25%穿透率+12%，最高提升30%'), [
    ['penRate', 'team', 'fixed', 12], ['penRate', 'team', 'penRate', 0, 25, 18],
  ])
  const [, bad] = parse('攻击力提升，提升数值等同于自身20%初始攻击力+100点，最高不超过80点')
  assert.equal(bad.convert.convertCap, UNABLE)
  assert.equal(bad.layerC, null)
})

test('逐级增加与固定值共享范围，满额是总和，不能推测角色满级或手动输入值', () => {
  const [fixed, growing] = parse('在场时，全队攻击力提升120点，该效果随角色等级提升，每级增加12点，最多提升840点')
  assert.deepEqual(fixed.slots.conditions, growing.slots.conditions)
  assert.equal(growing.layerC.applyTarget, 'team')
  const c = growing.layerC.convert
  assert.deepEqual([c.from, c.ratioPercent, c.cap, c.defaultBase], ['level', 1200, 720, undefined])
})

test('不把护盾、一次攻击的倍率、消耗或分档序列当成从面板连续换算', () => {
  for (const text of ['为全队提供等同于自身初始最大生命值的20%的护盾', '对敌人造成等同于自身350%攻击力的火属性伤害',
    '根据已损失生命值的2%提升攻击力', '为全队角色提升等同于自身初始攻击力6%/12%/40%的攻击力',
    '消耗所有充能，每层充能使本次攻击额外造成20%攻击力的伤害']) {
    assert.ok(!parse(text).some((k) => k.layerC?.kind === 'convert'), text)
  }
})

test('同名层数可从前句、后置说明、中文数字取得，时长和每次获取限制独立', () => {
  for (const limit of ['最多拥有三层', '至多可叠加3层', '层数上限为3层', '最多可被叠加3层']) {
    const [effect] = parse('全队角色获得一层[余光]，' + limit + '，持续15秒。每有一层[余光]效果，暴击率提升1.5%。')
    assert.equal(effect.durationSeconds, 15)
    const k = effect.layerC
    assert.deepEqual([k.applyTarget, k.kind, k.valuePerStack, k.maxStacks], ['team', 'stacked', 1.5, 3])
  }
  const [after] = values('获得1层[晨星]，使暴击伤害提升32%，持续25秒；[晨星]最多叠加2层，且每种招式类型最多提供1层。')
  assert.deepEqual([after.valuePerStack, after.maxStacks], [32, 2])
  const [rate] = parse('装备者攻击力提升30点，持续8秒，3秒内最多获得1层，最多叠加4层，每0.5秒最多叠加1层。')
  assert.equal(rate.layerC.maxStacks, 4)
  assert.equal(rate.durationSeconds, 8)
  assert.ok(rate.reviewReasons.some((s) => s.includes('频率')))
  for (const cue of ['每0.5秒最多叠加1层', '每种招式最多提供1层', '同一招式内最多叠加1层', '每层效果单独结算持续时间', '叠加至10层时']) {
    assert.equal(readStackInfo(cue).mentioned, false, cue)
  }
})

test('两个命名状态各自绑定上限和时长，下一次触发不继承上一条叠层', () => {
  const text = '获得1层[光]，最多叠加2层，持续8秒，获得1层[星光]，最多叠加5层，持续12秒。每层[星光]使攻击力提升10点，每层[光]使防御力提升20点，进入战场时，暴击率提升3%。'
  const list = parse(text)
  assert.deepEqual(list.map((k) => [k.layerC.stat, k.stackMax, k.durationSeconds]), [
    ['atk', 5, 12], ['def', 2, 8], ['critRate', null, null],
  ])
  assert.equal(list[2].layerC.kind, 'fixed')
})

test('每层效果并列，叠满奖励单独生效，既不继承层数也不继承时长', () => {
  for (const gate of ['叠满后，', '拥有3层[余光]时，', '拥有3层该效果时，', '满层时', '[余光]叠加至层数上限后，']) {
    const list = parse('全队角色获得1层[余光]，最多叠加3层，持续10秒。每拥有一层[余光]，暴击率提升3%，暴击伤害提升5%，' +
      gate + '装备者异常精通提升40点。')
    assert.deepEqual(list.map((k) => [k.layerC.kind, k.layerC.applyTarget, k.stackMax, k.durationSeconds]), [
      ['stacked', 'team', 3, 10], ['stacked', 'team', 3, 10], ['fixed', 'self', null, null],
    ], gate)
    assert.ok(list[2].reviewReasons.some((s) => s.includes('满层')), gate)
  }
})

test('按增益上限反算层数要求整数与同单位；周期增量不把秒数带进效果', () => {
  const [cap] = parse('目标每拥有一层[迟滞]，本次攻击的穿透率提升4%，最多提升20%。')
  assert.deepEqual([cap.layerC.valuePerStack, cap.layerC.maxStacks], [4, 5])
  assert.ok(cap.reviewReasons.some((s) => s.includes('推算')))
  const [base, increment] = parse('全队角色造成的伤害提升10%，持续3秒；效果持续期间，每0.5秒该增益效果额外提升1.7%，最多额外提升10.2%。')
  assert.equal(base.layerC.value, 10)
  assert.deepEqual([increment.layerC.applyTarget, increment.layerC.valuePerStack, increment.layerC.maxStacks], ['team', 1.7, 6])
  assert.ok(increment.reviewReasons.some((s) => s.includes('时间')))
})

test('缺失、同名冲突、错名和非整数层数阻断对应项，保留独立效果与人工修正入口', () => {
  for (const phrase of [
    '每层[星]使暴击率提升4%', '每层[星]使暴击率提升4%，[星光]最多叠加5层',
    '获得1层[星光]，最多叠加3层。每层[星]使暴击率提升4%',
    '获得1层[星]，最多叠加3层。每层[星]使暴击率提升4%，最多叠加5层',
    '每层[星]使暴击率提升4%，最多提升19%', '每层[星]使暴击率提升4%，最多提升20点',
    '每层暴击率提升4%，最多叠加2层，最多叠加3层',
  ]) {
    const [k, other] = parse(phrase + '。防御力提升30点。')
    assert.equal(k.blocked, true, phrase)
    assert.equal(k.layerC, null, phrase)
    assert.equal(k.slots.stacks, UNABLE)
    assert.equal(other.layerC.value, 30)
    const keyword = { ...k, key: 'a', rawText: k.sentence }
    const result = smartMergeParse({ rows: [], keywords: [keyword] })
    assert.equal(result.blocked, 1)
    keyword.slots.stacks = '最多 5 层'
    keyword.stackMax = 5
    const [edited] = smartMergeParse({ rows: [], keywords: [keyword] }).rows
    assert.equal(edited.effect.kind, 'stacked')
    assert.equal(edited.effect.maxStacks, 5)
  }
})

test('同一项转模并参与叠层不能静默只算一层，其他转模不受干扰', () => {
  for (const phrase of ['每层[气息]使每100点初始攻击力转化为2点防御力，最多叠加3层',
    '每100点攻击力使暴击率提升2%，最多叠加3层']) {
    const [both, single] = parse(phrase + '。每10点初始异常精通使自身攻击力提升3点。')
    assert.equal(both.layerC, null)
    assert.ok(both.reviewReasons.some((s) => s.includes('转模和叠层')))
    assert.equal(single.layerC.convert.ratioPercent, 30)
  }
})

test('学习观察保留原文坐标，区分共用步长的后项，不给歧义和一段多目标投票', () => {
  const text = energy + '造成的伤害提升0.3%，最多提升35%，异常掌控提升0.5点，最多提升84点。'
  const last = relations(text).find((point) => point.label === '异常掌控')
  assert.equal(last.observed.kind, 'convert')
  assert.equal(last.observed['convert.cap'], 84)
  assert.equal(last.structure[4], 'shared-step')
  assert.equal(text.slice(last.start, last.end), '异常掌控提升0.5点')
  assert.equal(relations('每100点初始攻击力使暴击率和暴击伤害分别提升1%和2%。').length, 0)
  const [stack] = relations('获得1层[甲]，最多叠加4层。每拥有1层[甲]，暴击率提升3%。')
  assert.equal(stack.observed.kind, 'stacked')
  assert.equal(stack.observed.maxStacks, 4)
  const [uncertain] = relations('每层[甲]使暴击率提升3%，最多提升10%。')
  assert.ok(uncertain.issues.length > 0)
})

test('原文经编辑器二次解析和纯内存写入预览仍保留独立目标与各自上限', () => {
  const rawText = energy + '异常掌控额外提升2.5点，造成的伤害提升2%，异常掌控最多提升25点，造成的伤害最多提升20%。' +
    '获得1层[微光]，最多叠加3层。每层[微光]使暴击率提升4%。'
  const keywords = parse(rawText).map((k) => ({ ...k, key: k.id, rawText: k.sentence }))
  const first = smartMergeParse({ rows: [], keywords })
  const again = smartMergeParse({ rows: first.rows, keywords })
  assert.equal(again.blocked, 0)
  assert.equal(again.conflicts.length, 0)
  const rows = again.rows.map((r, i) => ({ ...r, source: 'passive.core', slot: 'core', slotLabel: '核心',
    containerIndex: 0, rawText, keywordSlots: keywords[i].slots, convert: keywords[i].convert }))
  const preview = planBuffApply({ kind: 'agent', local: {}, rows, skills: [] })
  const effects = preview.groups[0].blocks.flatMap((b) => b.effects)
  assert.deepEqual(effects.map((k) => [k.stat, k.kind, k.convert?.cap ?? k.maxStacks]), [
    ['anomalyControl', 'convert', 25], ['dmgBonus', 'convert', 20], ['critRate', 'stacked', 3],
  ])
})

test('同一分句多次出现提升动词，最多计入的来源值按各自比例计算', () => {
  assert.deepEqual(summary('初始攻击力每100点会使全队暴击率提升2%并使暴击伤害提高4%，最多计入1500点攻击力。'), [
    ['critRate', 'team', 'atk', 0, 2, 30], ['critDmg', 'team', 'atk', 0, 4, 60],
  ])
  assert.deepEqual(summary('每100点初始生命值会使暴击率提升2%并使暴击伤害提升4%，暴击伤害和暴击率最多分别提升40%和20%。'), [
    ['critRate', 'self', 'hp', 0, 2, 20], ['critDmg', 'self', 'hp', 0, 4, 40],
  ])
})

test('前置固定加成、不同状态或独立受益者不能误用每层系数', () => {
  const [fixed, stack] = values('攻击力提升10点，每层[甲]使暴击率提升5%，最多叠加3层。')
  assert.equal(fixed.kind, 'fixed')
  assert.equal(stack.maxStacks, 3)
  const [missing, correct] = parse('每层[甲]使暴击率提升5%，每层[乙]使暴击伤害提升8%，最多叠加3层。')
  assert.equal(missing.layerC, null)
  assert.equal(correct.layerC.maxStacks, 3)
  const pair = values('获得一层[甲]，最多叠加3层，持续10秒。每层[甲]使自身攻击力提升10点，全队暴击率提升5%。')
  assert.deepEqual(pair.map((e) => e.kind), ['stacked', 'fixed'])
  const [different] = parse('获得1层[甲]，最多叠加3层，每层[乙]使暴击率提升5%。')
  assert.equal(different.layerC, null)
})

test('分档、非面板比例和每两层触发一次的原文都不能退化为固定值或按每层计算', () => {
  for (const phrase of ['每拥有两层[云]，防御力提高2点，最多叠加8层', '每2层[云]使防御力提高2点，最多叠加8层',
    '根据已损失生命值的2%提升攻击力', '为全队提升等同于自身初始攻击力6%/12%/40%的攻击力，提升上限不超过1600点']) {
    const b = simplifyText({ text: phrase + '。自身异常精通提升20点。' })
    assert.deepEqual(b.effects.filter((k) => k.layerC).map((k) => k.layerC.stat), ['mastery'], phrase)
    assert.ok(b.waste.length || b.effects.some((k) => k.blocked))
  }
})
