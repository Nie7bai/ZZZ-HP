import test from 'node:test'
import assert from 'node:assert/strict'
import { simplifyText, extractAgentBuffItems, mapKeywordsToEffect } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { smartMergeParse, planBuffApply } from '../src/services/nanokaBuffService.js'
import { observe } from '../src/services/nanoka/nanokaBuffLearning.js'
import { sourceDocument } from '../src/services/nanoka/nanokaBuffSamples.js'
import { replay } from './nanoka-buff-replay.mjs'
import { auditConversions } from './nanoka-buff-convert-audit.mjs'

const parse = (text, options = {}) => simplifyText({ text, ...options }).effects
const usable = (text, options) => parse(text, options).flatMap((k) => k.layerC ?? [])
const tier = '当队伍中[击破]角色数量为3/1/2时，为全队角色提升等同于自身初始攻击力8%/2%/5%的防御力，提升上限不超过400点。'
const release = '命中处于火属性异常状态、电属性异常状态、风属性异常状态的目标时，触发一次[异放]：额外结算一次属性异常伤害，相对于原属性异常伤害的比例为每10点异常精通8%/3.2%/0.32%；当目标处于失衡状态下时，该伤害比例额外提升50%。'
const core = '攻击命中敌人时，为全队角色施加[明灯]效果。[明灯]效果会提供等同于自身的40%初始攻击力的攻击力加成，最多提升1200点。'
const extra = '若异常掌控大于100点，每超过1点异常掌控会使拥有[明灯]效果的角色的属性异常积蓄效率提升0.2%，最多提升20%，还会使其所有属性异常伤害和[紊乱]伤害提升0.2%，最多提升20%。'
const relative = '[额外能力]中属性异常伤害和[紊乱]伤害增益效果提升至原本的130%。'
const contextual = (text, corePassiveText, extraPassiveText) => usable(text, { emberMarkContext: { corePassiveText, extraPassiveText } })
const summary = (e) => [e.stat, e.convert?.from, e.convert?.panelSource, e.convert?.initialBase, e.convert?.ratioPercent, e.convert?.cap]

test('普通属性的取值层从原文确定，未明示时读局内并提示，不猜自行设置的默认值', () => {
  for (const [source, expected] of [['初始', 'external'], ['局外', 'external'], ['局内', 'final'], ['', 'final']]) {
    const [k] = parse('每100点' + source + '攻击力使暴击率提升1%，最多提升20%。')
    assert.deepEqual(summary(k.layerC), ['critRate', 'atk', expected, 0, 1, 20])
    assert.equal(k.layerC.convert.defaultBase, undefined)
    assert.equal(k.reviewReasons.some((reason) => reason.includes('默认读取局内')), !source)
  }
  const [condition] = usable('若初始攻击力大于500点时，每100点攻击力会使暴击率提升1%。')
  assert.equal(condition.convert.panelSource, 'external')
  assert.equal(condition.convert.initialBase, 0)
  const [explicit] = usable('若初始攻击力大于500点时，每100点局内攻击力使暴击率提升1%。')
  assert.equal(explicit.convert.panelSource, 'final')
  const [threshold] = usable('初始生命值超过1000点，每超过100点生命值，贯穿力提升2点。')
  assert.deepEqual(summary(threshold), ['pierce', 'hp', 'external', 1000, 2, null])
})

test('队伍人数和倍率按原顺序一对一配对，职业限定不等同于队友触发条件', () => {
  const values = usable(tier)
  assert.deepEqual(values.map((e) => [e.teamProfession, e.teamProfessionValues, e.convert.ratioPercent, e.convert.cap]), [
    ['击破', [null, null, 0], 8, 400], ['击破', [0, null, null], 2, 400], ['击破', [null, 0, null], 5, 400],
  ])
  assert.ok(values.every((e) => e.applyTarget === 'team' && e.stat === 'def' && !e.applyProfession))
  const [k] = parse(tier)
  assert.ok(k.slots.conditions.includes('队内击破恰好3人'))
  assert.equal(mapKeywordsToEffect({ ...k, slots: { ...k.slots, conditions: ['队内击破恰好1人', '队内击破恰好2人'] } }).ok, false)
  const [fixed] = usable('当队伍中[异常]角色数量为3时，[异化系数]额外提升10%。')
  assert.deepEqual(fixed.teamProfessionValues, [null, null, 10])
  assert.equal(fixed.applyTarget, 'team')
  for (const broken of [tier.replace('3/1/2', '3/1/1'), tier.replace('击破', '未知'),
    tier.replace('8%/2%/5%', '8%'), tier.replace('8%/2%/5%', '8%/2%'), tier.replace('400点', '400%'), tier.replace('400点', '若干点')]) {
    assert.deepEqual(usable(broken + '攻击力提升30点。').map((e) => e.stat), ['atk'], broken)
  }
  const [first, perLevel] = usable('全队[击破]角色攻击力提升80点，该效果随角色等级提升，每级增加12点，最多提升800点。')
  for (const effect of [first, perLevel]) assert.equal(effect.applyProfession, '击破')
  assert.equal(perLevel.convert.cap, 720)
})

test('两句的互补职业分支才共用步长，动态属性或排除职业须手动启用', () => {
  const text = '为全队角色提供增益效果：每拥有1%暴击率，非[强攻]角色造成对应属性伤害时，暴击伤害提升0.4%，最多提升40%；[强攻]角色造成对应属性伤害时，暴击率提升0.2%，最多提升20%。'
  const [negative, positive] = usable(text)
  assert.deepEqual(summary(negative), ['critDmg', 'critRate', 'final', 0, 40, 40])
  assert.deepEqual(summary(positive), ['critRate', 'critRate', 'final', 0, 20, 20])
  assert.equal(positive.applyProfession, '强攻')
  assert.ok(!negative.applyProfession && !negative.enabledDefault && !positive.enabledDefault)
  const unrelated = usable(text.replace('；[强攻]', '；[支援]'))
  assert.equal(unrelated.filter((e) => e.kind === 'convert').length, 1)
})

test('技能等级与角色等级使用各自的来源字段，未知乘数不能当固定增益', () => {
  assert.deepEqual(summary(usable('造成的伤害提升1.2%×普通攻击技能等级，最多提升12%。')[0]), ['dmgBonus', 'skillLevelBasic', 'final', 0, 120, 12])
  for (const [label, key] of [['特殊技', 'Special'], ['连携技', 'ChainUltimate'], ['终结技', 'ChainUltimate'], ['支援技', 'Assist'], ['闪避', 'Dodge']]) {
    assert.equal(usable('全队造成的伤害提升1.5%*' + label + '技能等级。')[0].convert.from, 'skillLevel' + key)
  }
  assert.equal(usable('全队造成的伤害提升1.5%*未知技能等级。').length, 0)
})

test('异放只用原文顺序、步长和共用元素倍率，等值元素合并，额外修正保留失衡条件', () => {
  const [value, factor] = usable(release)
  assert.deepEqual(summary(value), ['anomalyReleaseMult', 'mastery', 'final', 0, 40, null])
  assert.deepEqual(value.elementFilter, ['火', '电', '风'])
  assert.equal(factor.stat, 'anomalyReleaseMultFactor')
  assert.equal(factor.applySituation, 'stagger')
  const different = usable(release.replace('火属性', '以太').replace('8%', '27.5%').replace('异常精通', '初始异常掌控'))
  assert.deepEqual(summary(different[0]), ['anomalyReleaseMult', 'anomalyControl', 'external', 0, 171.875, null])
  assert.deepEqual(different[0].elementFilter, ['以太'])
  for (const broken of [release.replace('火属性', '电属性'), release.replace('8%/', ''), release.replace('每10', '每0'),
    release.replace('火属性', '光属性异常状态、火属性')]) {
    assert.equal(usable(broken).filter((e) => e.kind === 'convert' || e.stat === 'anomalyReleaseMultFactor').length, 0)
  }
})

test('命名伤害和倍率只关联本角色同名的唯一普通伤害招式', () => {
  const skill = { name: '试验冲击', agentId: 'owner', id: 'hit', damageType: 'normal', skillTypes: [] }
  const other = { ...skill, agentId: 'another', id: 'foreign' }
  for (const [text, stat] of [['若冲击力高于170点，每超过1点冲击力会使[试验冲击]的倍率额外提升5%，最多提升500%。', 'directDmgMult'],
    ['每10点异常精通，[试验冲击]效果造成的伤害提升1%，最多提升30%。', 'skillDmgBonus']]) {
    const run = (...skills) => parse(text, { skills, agentId: 'owner' })[0]
    const k = run(skill, other)
    assert.equal(k.layerC.stat, stat)
    assert.deepEqual(k.layerC.skillTargets, [{ kind: 'skill', skillId: 'hit' }])
    for (const missing of [run(other), run(skill, { ...skill, id: 'duplicate' })]) {
      assert.equal(missing.layerC, null)
      assert.equal(missing.anchors.pendingTargets.length, 1)
      assert.ok(missing.convert.convertRatio > 0)
    }
  }
})

test('普通暴击、强击与泛异常暴击不串项，异放指代只关联上一句', () => {
  const effects = usable('暴击率提升10%，敌人受到属性异常伤害时有概率触发暴击，基础暴击率为20%，每点异常精通会使该效果的暴击率额外提升0.1%。')
  assert.equal(effects[0].stat, 'critRate')
  assert.equal(usable('敌人受到属性异常伤害时有概率触发暴击，基础暴击率为20%，自身暴击率提升8%。').at(-1).stat, 'critRate')
  assert.equal(effects.filter((e) => e.kind === 'convert').length, 4)
  const physical = usable('对敌人造成的[强击]伤害有概率触发暴击，基础暴击率为40%，每点异常精通会使该效果的暴击率额外提升0.16%。')
  assert.equal(physical.length, 6)
  for (const kind of ['fixed', 'convert']) {
    assert.deepEqual(physical.filter(e => e.kind === kind).map(e => e.stat),
      ['attributeAnomalyCritRate', 'anomalyReleaseCritRate', 'turbulenceCritRate'])
  }
  assert.deepEqual(physical.at(-1).elementFilter, ['物理'])
  const context = '自身触发[异放]时有概率触发暴击：基础暴击率为25%，暴击伤害为25%；若初始异常掌控大于100点，每超过1点初始异常掌控会使该效果的暴击率额外提升0.5%。'
  assert.equal(usable(context).at(-1).stat, 'anomalyReleaseCritRate')
  assert.notEqual(usable(context.replace('；', '；自身攻击力提升20点。')).at(-1).stat, 'anomalyReleaseCritRate')
  assert.deepEqual(summary(usable('角色的[异化系数]为自身异常精通的0.02%。')[0]), ['mutationCoeff', 'mastery', 'final', 0, 2, null])
})

test('从同一次采集的被动原文解析状态受益者、转模和影画差额，缺少引用时不把百分比当固定项', () => {
  const result = extractAgentBuffItems({ detail: { name: '演示甲', passive: { level: [{ level: 1, desc: [core, extra] }] },
    talent: [{ desc: relative }] } })
  const [grant, passive, talent] = result.items
  assert.equal(grant.effects[0].layerC.applyTarget, 'team')
  for (const [block, amount] of [[passive, 20], [talent, 6]]) {
    assert.equal(block.effects.length, 5)
    assert.equal(new Set(block.effects.map((k) => k.id)).size, 5)
    for (const { layerC: e } of block.effects) {
      assert.equal(e.applyTarget, 'team')
      assert.equal(e.convert.initialBase, 100)
      assert.equal(e.convert.ratioPercent, amount)
      assert.equal(e.convert.cap, amount)
    }
  }
  assert.equal(contextual(relative, core).length, 0)
  assert.equal(contextual(relative, core, extra + extra).length, 0)
  assert.equal(contextual(relative, core + core, extra).some((e) => e.applyTarget === 'team'), false)
  assert.equal(contextual('[核心被动]攻击力提升效果额外提升19%，上限额外提升400点。', core).length, 0)
})

test('原效果带固定项和转模合计上限时，按增量折算一次，不把原值或总上限再加一遍', () => {
  const raw = '使全队角色造成的电属性伤害无视敌人6%防御力，初始能量自动回复大于1.4时，超过部分每超过0.1，额外无视敌人1%防御力，至多无视敌人25%防御力。'
  const text = '[核心被动]中无视敌人防御力效果提升至原本的140%，自身暴击率提升5%。'
  const [fixed, scaled, following] = contextual(text, raw)
  assert.equal(fixed.value, 2.4)
  assert.deepEqual(summary(scaled), ['reduceDefense', 'energyRegen', 'external', 140, 4, 7.6])
  assert.equal(following.value, 5)
  assert.deepEqual(scaled.elementFilter, ['电'])
  assert.deepEqual(contextual(text, raw + raw).map((e) => e.value), [5])
  assert.deepEqual(contextual(text, null).map((e) => e.value), [5])
})

test('新总上限减去唯一原始上限，状态不匹配、取值层不同、原文缺失时都不能计算', () => {
  const raw = '全队角色获得[焰光]效果。该效果提供初始攻击力18%的贯穿力提升，持续25秒。该效果提供的贯穿力最多不超过540点。'
  const text = '[核心被动：示例]提供的[焰光]将额外获得自身初始攻击力6%的提升，该效果提供的贯穿力最多提升至720点。'
  const [initial] = usable(raw)
  assert.equal(initial.convert.cap, 540)
  assert.equal(initial.applyTarget, 'team')
  const [increment] = contextual(text, raw)
  assert.deepEqual(summary(increment), ['pierce', 'atk', 'external', 0, 6, 180])
  assert.equal(increment.applyTarget, 'team')
  for (const wrong of [raw + raw, raw.replace('焰光', '另一个状态'), raw.replace('初始', '局内'), '', raw.replace('540', '800')]) {
    assert.equal(contextual(text, wrong).length, 0)
  }
})

test('学习证据与默认面板分开，分档和跨句转模不能被当成局部固定增益', () => {
  const relations = (raw) => observe(sourceDocument({ kind: 'agent', objectId: 'x', name: '演示甲', slot: 'core', raw }))
  assert.deepEqual(relations(tier), [])
  assert.deepEqual(relations(relative), [])
  const [observed] = relations('每100点攻击力，暴击率提升1%。')
  assert.equal(observed.observed.kind, 'convert')
  assert.equal(observed.observed['convert.panelSource'], null)
})

test('转模经二次解析和纯内存写入预览，人数档、独立的比例及受益限制均保留', () => {
  const rawText = tier + '全队[击破]角色攻击力提升80点，该效果随角色等级提升，每级增加12点，最多提升800点。'
  const keywords = parse(rawText).map((k) => ({ ...k, key: k.id, rawText: k.sentence }))
  const first = smartMergeParse({ rows: [], keywords })
  const again = smartMergeParse({ rows: first.rows, keywords })
  assert.equal(again.blocked, 0)
  assert.equal(again.conflicts.length, 0)
  const rows = again.rows.map((r, i) => ({ ...r, source: 'passive.core', slot: 'core', slotLabel: '核心',
    containerIndex: 0, rawText, keywordSlots: keywords[i].slots, convert: keywords[i].convert }))
  const preview = planBuffApply({ kind: 'agent', local: {}, rows, skills: [] })
  const effects = preview.groups[0].blocks.flatMap((b) => b.effects)
  assert.deepEqual(effects.slice(0, 3).map((e) => e.teamProfessionValues), [[null, null, 0], [0, null, null], [null, 0, null]])
  assert.deepEqual(effects.map((e) => e.convert?.ratioPercent), [8, 2, 5, undefined, 1200])
  assert.equal(effects.at(-1).applyProfession, '击破')
})

test('诊断只在同一快照内逐条配对，原本已严格命中的预测不能重复使用', () => {
  const note = '每100点攻击力使暴击率提升1%，最多提升10%。'
  const [e] = usable(note)
  const edited = { ...e, convert: { ...e.convert, defaultBase: 1000 } }
  const snapshot = { agents: [{ id: 'a', name: '甲', mindscapeBuffs: [{ effectBlocks: [
    { name: '核心被动', note, effects: [edited, e] }, { name: '额外能力', note, effects: [edited, edited] },
  ] }] }], skills: [], wengines: [] }
  const before = replay(snapshot, () => ({ effects: [] }))
  const after = replay(snapshot)
  const audit = auditConversions(before, after)
  assert.equal(audit.total, 4)
  assert.equal(audit.after['一致'], 2)
  assert.equal(audit.after['仅默认输入值'], undefined)
  assert.equal(audit.after['没有可配对的同属性转模'], 2)
  assert.equal(after.all.matched, 2)
  assert.throws(() => auditConversions({ ...before, snapshot: 'different' }, after), /快照/)
})
