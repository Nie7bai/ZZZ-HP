import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { alignRanks, sourceDocument, snapshotBlocks } from '../src/services/nanoka/nanokaBuffSamples.js'
import { buildLearningIndex, scanSnapshot, suggest, observe, activeFeedback } from '../src/services/nanoka/nanokaBuffLearning.js'
import { evaluateLearning } from './nanoka-buff-learning-report.mjs'
import { simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { requireAdmin } from '../src/middleware/requireAdmin.js'
import router from '../src/routes/nanokaBuffRoutes.js'

const doc = (name, raw, slot = 'core', kind = 'agent') => sourceDocument({ kind, objectId: name, name, slot, raw })
const scan = scanSnapshot({ agents: [], wengines: [], skills: [] })
const observeText = (raw) => observe(doc('目标甲', raw))
const source = (name, raw, fields, effect, slot) => ({
  id: name + raw, action: 'correct', doc: doc(name, raw, slot), child: 'base', focus: 'after',
  start: 0, end: raw.length, fields, before: [{ id: 'base', stat: 'critDmg' }],
  after: [{ id: 'after', ...effect }], reason: '独立核实',
})
const proposed = (index, current, base = []) =>
  Object.fromEntries(suggest(index, current, base).differences.map((d) => [d.field, d.proposed]))

test('原文坐标经过全角、数字、旧关键字行、名字和重复句归一仍可回查', () => {
  const raw = '原文：目标11 的暴击率提升 １２．５％，持续 12 秒。\n[关键字] 旧值=99\n暴击率提升12.5%。'
  const input = doc('目标11', raw)
  assert.equal(input.fragments.length, 2)
  const numbers = input.fragments.flatMap((f) => f.numbers)
  assert.deepEqual(numbers.map((n) => n.role), ['name', 'amount', 'duration', 'amount'])
  assert.equal(raw.slice(numbers[1].start, numbers[1].end), '１２．５％')
  assert.ok(observe(input).every((p) => p.text === raw.slice(p.start, p.end)))
})

test('换名、换数值后只提已核实字段；单例可检索、同对象各槽、复制与撤销不重复计票', () => {
  const alias = (name, n, slot) => source(name, name + '的暴击几率上升' + n + '%', ['stat', 'value'],
    { stat: 'critRate', value: n }, slot)
  const a = alias('甲', 10), b = alias('乙', 20)
  const current = doc('丙', '丙的暴击几率上升31%')
  const single = buildLearningIndex(scan, [a, alias('甲', 15, 'extra'), alias('副本', 10)])
  assert.ok(suggest(single, current).examples.length)
  assert.deepEqual(proposed(single, current), {})
  const index = buildLearningIndex(scan, [a, b])
  const before = simplifyText({ text: current.raw })
  assert.deepEqual(proposed(index, current), { stat: 'critRate', value: 31 })
  assert.deepEqual(simplifyText({ text: current.raw }), before)
  assert.deepEqual(proposed(index, { ...current, kind: 'wengine' }), {})
  assert.deepEqual(proposed(index, doc('丙', '丙的暴击几率提高至20%')), {})
  assert.deepEqual(proposed(buildLearningIndex(scan, [a, b, { action: 'revoke', target: a.id }]), current), {})
  assert.equal(suggest(index, current, [], 'agent/甲').differences.length, 0)
})

test('冲突并列显示，受益者不按多数自动决定；同一片段新证据仅取代确认过的字段', () => {
  const raw = '全队暴击率提升10%'
  const a = source('甲', raw, ['stat', 'applyTarget'], { stat: 'critRate', applyTarget: 'team' })
  const b = source('乙', '全队暴击率提升20%', ['applyTarget'], { applyTarget: 'self' })
  const index = buildLearningIndex(scan, [a, b])
  const [choice] = suggest(index, doc('丙', '全队暴击率提升25%')).differences
  assert.equal(choice.state, '证据冲突')
  assert.equal(choice.proposed, null)
  assert.equal(choice.alternatives.length, 2)
  const replace = { ...a, fields: ['applyTarget'], id: 'later' }
  const active = activeFeedback([a, replace, { action: 'revoke', target: 'later' }])
  assert.deepEqual(active[0].fields, ['stat'])
  assert.equal(activeFeedback([a, source('甲', '全队暴击率提升30%', ['stat'], { stat: 'critRate' })]).length, 1)
})

test('共值与分别配对、满层与每层、时间和招式作用域不串用', () => {
  const shared = observeText('全队角色异常掌控和异常精通提升10点，持续10秒，20秒内最多触发一次。')
  assert.deepEqual(shared.map((p) => [p.layout, p.value, p.observed.kind]), [['shared', 10, 'fixed'], ['shared', 10, 'fixed']])
  assert.deepEqual(observeText('异常掌控和异常精通分别提升10点和20点').map((p) => p.value), [10, 20])
  assert.deepEqual(observeText('装备者造成1500%攻击力的物理伤害'), [])
  assert.equal(observeText('每次释放[普通攻击]时，全队造成的伤害提升7%，自身的异常掌控提升6点，至多叠加3层')[0].observed.maxStacks, 3)
  const full = (name, n) => ({ ...source(name, '拥有2层效果时，装备者的异常精通额外提升' + n + '点',
    ['kind', 'activation'], { kind: 'fixed' }), activation: 'full' })
  const index = buildLearningIndex(scan, [full('甲', 50), full('乙', 60)])
  assert.deepEqual(proposed(index, doc('丙', '拥有3层效果时，装备者的异常精通额外提升80点')),
    { kind: 'fixed', activation: 'full' })
  assert.deepEqual(proposed(index, doc('丙', '每层装备者的异常精通额外提升80点')), {})
  assert.ok(observeText('当[强击]伤害暴击时，暴击伤害提升10%')[0].issues.length)
})

test('无视和降低不混用，失衡易伤检查完整句的生效阶段，普通倍率不推广', () => {
  const points = observeText('使敌人的全属性伤害抗性降低18%，且自身无视目标20%冰属性伤害抗性。使目标的防御力降低7%。')
  assert.deepEqual(points.map((p) => [p.estimated, p.value]), [['resPen', 18], ['resPen', 20], ['reduceDefense', 7]])
  assert.notDeepEqual(points[0].structure, points[1].structure)
  assert.deepEqual(observeText('造成伤害的倍率提升10%'), [])
  const phrase = (name, n) => source(name, '攻击命中敌人时，目标的失衡易伤倍率提升' + n + '%',
    ['stat'], { stat: 'staggerVulnerable' })
  const index = buildLearningIndex(scan, [phrase('甲', 10), phrase('乙', 20)])
  const text = '攻击命中敌人时，目标的失衡易伤倍率提升35%'
  assert.equal(proposed(index, doc('丙', text)).stat, 'staggerVulnerable')
  assert.deepEqual(proposed(index, doc('丙', text + '，持续5秒，在目标未进入失衡状态时亦可生效。')), {})
  assert.deepEqual(proposed(index, doc('丙', '处于失衡状态下时，目标的失衡易伤倍率提升35%')), {})
})

test('带伤害类型限制的人工录入仅作检索，不把有限制样本外推成通用属性', () => {
  const vote = (name, n) => source(name, '暴击伤害提升' + n + '%', ['stat'],
    { stat: 'critDmg', conditions: { damageTypes: ['disorder'] } })
  const index = buildLearningIndex(scan, [vote('甲', 10), vote('乙', 20)])
  assert.equal(index.feedback[0].status, '待核')
  assert.equal(index.rules.size, 0)
  assert.equal(suggest(index, doc('丙', '暴击伤害提升30%')).examples.length, 2)
})

test('转模从当前门槛和步长计算，未核实字段不外推', () => {
  const text = (base, step, gain) => '若初始攻击力高于' + base + '点，每超过' + step + '点攻击力，暴击伤害额外提升' + gain + '%'
  const caseOf = (name, base) => source(name, text(base, 100, 5),
    ['convert.initialBase', 'convert.ratioPercent'], { convert: { initialBase: base, ratioPercent: 5 } })
  const index = buildLearningIndex(scan, [caseOf('甲', 2000), caseOf('乙', 2800)])
  assert.deepEqual(proposed(index, doc('丙', text(1500, 50, 2))), { 'convert.initialBase': 1500, 'convert.ratioPercent': 4 })
  assert.deepEqual(proposed(index, doc('丙', text(1500, 50, 2).replaceAll('攻击力', '防御力'))), {})
  assert.deepEqual(proposed(index, doc('丙', text(1500, 50, 2).replace('暴击伤害', '暴击率'))),
    { 'convert.initialBase': 1500, 'convert.ratioPercent': 4 })
  assert.deepEqual(proposed(index, doc('丙', text(1500, 50, 2).replace('2%', '2点'))), {})
  assert.deepEqual(proposed(index, doc('丙', text(1500, 50, 2).replace('初始', '最终'))), {})
})

test('五档对齐核对结构与列，行序无关，缺句、同值与字段误录转待核', () => {
  const ranks = Array.from({ length: 5 }, (_, i) => [{
    doc: doc('武器', '暴击率提升' + (10 + i) + '%，暴击伤害提升' + (20 + i) + '%'),
    effects: [{ stat: 'critRate', value: 10 + i }, { stat: 'critDmg', value: 20 + i }],
  }])
  for (const i of [1, 3]) ranks[i][0].effects.reverse()
  const check = () => alignRanks(ranks, ranks[0][0], { stat: 'critRate' })
  assert.deepEqual(check().values, [10, 11, 12, 13, 14])
  ranks[2][0].effects.find((e) => e.stat === 'critRate').stat = 'atk'
  assert.match(check().reason, /结构/)
  ranks[2] = []
  assert.match(check().reason, /缺句/)
  const same = Array(5).fill([{ doc: doc('甲', '暴击率提升10%，暴击伤害提升10%'), effects: [{ stat: 'critRate', value: 10 }] }])
  assert.match(alignRanks(same, same[0][0], same[0][0].effects[0]).reason, /多列/)
})

test('旧预测及空块无正负票，离线回放只提供建议且按组排除', () => {
  const effects = [{ stat: 'critRate', kind: 'fixed', value: 10, applyTarget: 'self', origin: 'nanoka:1' }]
  const snapshot = { agents: [{ id: 'a', name: '甲', mindscapeBuffs: [{ effectBlocks: [
    { name: '核心', note: '暴击率提升10%', effects }, { name: '其他', note: '防御力提高5%', effects: [] },
  ] }] }], wengines: [], skills: [] }
  assert.equal(snapshotBlocks(snapshot).grouping.groups, 0)
  assert.equal(buildLearningIndex(scanSnapshot(snapshot)).rules.size, 0)
  const history = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url)))
  const report = evaluateLearning(history)
  assert.deepEqual(report.baseline.all.errors, [])
  assert.deepEqual(report.simulation.all.errors, [])
  assert.deepEqual(report.suggestionsOnly.all, report.baseline.all)
  assert.deepEqual(report.simulation.delta.lost, [])
  assert.equal(report.automatic, false)
})

test('快照归纳的回能门槛和比例用于新原文，数值不能照抄历史录入', () => {
  const history = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url)))
  const index = buildLearningIndex(scanSnapshot(history))
  const text = '当演示的初始能量自动回复大于等于1.7点时，超过的部分每拥有0.2点初始能量自动回复，异常掌控额外提升3点。'
  const input = doc('演示', text)
  const result = suggest(index, input)
  assert.deepEqual(proposed(index, input), { 'convert.initialBase': 170, 'convert.ratioPercent': 15 })
  assert.deepEqual(result.numbers.map((n) => n.role), ['threshold', 'step', 'amount'])
  assert(result.differences.every((d) => d.sources >= 2 && d.verified === 0 && d.state === '待人工核对'))
})

test('全部学习操作复用管理员鉴权，不挂接正式写入路由', () => {
  const layers = router.stack.filter((r) => r.route.path.startsWith('/learning/'))
  assert.equal(layers.length, 10)
  for (const item of layers) assert.equal(item.route.stack[0].handle, requireAdmin)
})
