// 预设与实际结算同跑。只装待查的影画档，避免其他档同名效果抵消回归。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BUFFS_JSON } from './_paths.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { buildOptimalEvalContext, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { normalizeSelfTeamBuffs } from '../src/utils/calculatorUi.ts'

const { agents, skills, wengines } = JSON.parse(readFileSync(BUFFS_JSON, 'utf8'))
const actor = name => agents.find(a => a.name === name)
const weapon = name => wengines.find(w => w.name === name)
function skillOf(name, part) {
  const matches = skills.filter(s => s.agentId === actor(name).id && s.name.endsWith(part))
  assert.equal(matches.length, 1, name + ' ' + part)
  return matches[0]
}

function sample(name, rank, { team = false, element, profession, kind, types, part } = {}) {
  const source = team ? 1 : 0
  const w = weapon(name)
  const a = actor(name)
  const skill = part && skillOf(name, part)
  profession ??= team ? '强攻' : (a ?? w).profession
  element ??= skill?.element || (team ? '火' : a?.element || '火')
  const damageType = kind ?? skill?.damageType ?? 'normal'
  const skillId = skill?.id ?? 'test'
  const skillSource = skill ? 'preset' : 'custom'
  const f = eventFixture({
    agents: [testAgent('owner', { profession, element }), testAgent('power', {
      profession: (a ?? w).profession, element: a?.element ?? '火',
    })],
    damageType, effects: [],
    prepared: [{ id: 'prepared', skillId, skillSource, anomalyPowerAgentId: 'owner', triggerAgentId: 'owner' }],
    skillDefinition: {
      ...skill, id: skillId, source: skillSource, agentId: 'owner', element, damageType,
      skillTypes: types ?? skill?.skillTypes ?? ['basic'],
      multiplierMode: ['normal', 'pierce', 'sharpen'].includes(damageType) ? 'fixed' : 'event',
      baseMult: 100,
    },
    panels: { owner: makePanel({
      critRate: 15, def: 1000, atk: 2400, attributeAnomalyMult: 300, anomalyReleaseMult: 300,
      disorderBaseMult: 300, turbulenceBaseMult: 300, radianceMult: 300,
    }), power: makePanel() },
  })
  if (w) {
    Object.assign(f.teamSlots[source], { wengineId: w.id, wengineRefine: rank })
  } else {
    f.teamSlots[source].rank = rank
    f.agents[source].mindscapeBuffs = a.mindscapeBuffs.map((p, i) => normalizeSelfTeamBuffs(i === rank ? p : {}))
  }
  const args = eventRuntimeInput(f, { contextInput: {
    wengines: w ? [w] : [], isFengYu: profession === '锋御', isMb: profession === '命破',
    enemyInput: { ...f.context.enemyInput, defense: 1000 },
  } })
  const rt = createBuffCalculationRuntime(args)
  const hit = f.hits[0]
  function evaluate(overrides = {}) {
    const event = { ...hit, ...overrides }
    const d = rt.getHitDetail(event)?.evaluation
    assert.ok(d, name + rank + (part ?? damageType))
    assert.equal(d.perHit, rt.getHitNumbers(event).perHit)
    return d
  }
  return { args, hit, evaluate }
}

const hit = (name, rank, options) => sample(name, rank, options).evaluate()
const panel = (name, rank, part) => hit(name, rank, { part }).finalPanel

// 用独立期望值覆盖错填的精炼档及其相邻档。同一击的增伤、暴击、穿透分开断言。
for (const r of [1, 2, 3, 4, 5]) {
  const i = r - 1
  const drill = [50, 57.5, 65, 72.5, 80][i]
  for (const type of ['basic', 'dash', 'ultimate']) {
    const t = sample('旋钻机-赤轴', r, { element: '电', types: [type] })
    assert.equal(t.evaluate().finalPanel.dmgBonus, type === 'ultimate' ? 0 : drill, '旋钻机-赤轴精' + r)
    assert.equal(t.evaluate({ elementOverride: '物理' }).finalPanel.dmgBonus, 0)
    assert.equal(hit('拘缚者', r, { types: [type] }).finalPanel.dmgBonus, type === 'basic' ? [30, 37.5, 45, 52.5, 60][i] : 0)
  }
  const gun = hit('嚣枪喧焰', r, { element: '物理' })
  assert.equal(gun.finalPanel.reduceDefense, [30, 34.4, 39, 43.4, 48][i])
  assert.equal(hit('千面日陨', r, { element: '物理' }).finalPanel.reduceDefense, [25, 28.75, 32.5, 36.25, 40][i])
  assert.equal(hit('飞鸟星梦', r, { element: '电' }).finalPanel.mastery, 100 + 6 * [20, 23, 26, 29, 32][i])
  const shell = hit('壳中之灵', r, { element: '以太', kind: 'anomalyRelease' }).finalPanel
  for (const key of ['attributeAnomaly', 'turbulence', 'anomalyRelease', 'radiance', 'disorder']) {
    assert.equal(shell[key + 'DmgBonus'], [10, 11.5, 13, 14.5, 16][i], key)
  }
}

const crown = sample('焰心桂冠', 5, { team: true })
for (const elementOverride of ['火', '冰', '电']) {
  const p = crown.evaluate({ elementOverride }).finalPanel
  assert.equal(p.critDmg, elementOverride === '电' ? 50 : 98)
  assert.equal(p.dmgBonus, 0)
}
const seed = hit('机巧心种', 4, { element: '电' })
assert.equal(seed.finalPanel.dmgBonus, 37)
assert.equal(seed.result.effectiveDefense, 710)
assert.equal(hit('机巧心种', 4, { types: ['specialEnhanced'] }).result.effectiveDefense, 1000)
const purity = hit('牺牲洁纯', 5, { element: '电' }).finalPanel
assert.equal(purity.critDmg, 146)
assert.equal(purity.dmgBonus, 32)
const fury = sample('怒目金刚', 2, { kind: 'pierce' })
assert.equal(fury.evaluate().result.pierceDmgMultiplier, 1.207)
assert.equal(fury.evaluate().finalPanel.turbulenceDmgBonus, 0)
assert.equal(fury.evaluate({ elementOverride: '冰' }).result.pierceDmgMultiplier, 1)
const pouch = hit('残心青囊', 5, { element: '电', types: ['dash'] }).finalPanel
assert.equal(pouch.critRate, 47)
assert.equal(pouch.dmgBonus, 64)

// 受益者职业和事件类型必须同时匹配，不能借提供者的职业放行。
const anomalyKinds = ['attributeAnomaly', 'anomalyRelease', 'turbulence', 'radiance']
for (const kind of [...anomalyKinds, 'normal', 'disorder']) {
  const element = kind === 'radiance' ? '流明' : kind === 'turbulence' ? '风' : '电'
  for (const profession of ['强攻', '异常']) {
    const d = hit('蕾米埃尔', 2, { team: true, kind, element, profession })
    assert.equal(d.result.effectiveDefense, profession === '异常' && anomalyKinds.includes(kind) ? 850 : 1000,
      profession + kind)
  }
  const promeia = hit('普罗米娅', 6, { kind, element })
  assert.equal(promeia.finalPanel.resPen, kind === 'normal' ? 0 : 15)
  if (kind !== 'normal') {
    const vivian = hit('薇薇安', 1, { team: true, kind, element })
    assert.equal(vivian.finalPanel[kind + 'DmgBonus'], 16)
  }
}
const rina = sample('丽娜', 6, { team: true })
for (const elementOverride of ['以太', '电', '火', '以太']) {
  assert.equal(rina.evaluate({ elementOverride }).finalPanel.dmgBonus, elementOverride === '电' ? 15 : 0)
}
assert.equal(hit('知更鸟', 2, { team: true, types: ['ultimate'] }).finalPanel.resPen, 15)
const ice = sample('伊德海莉', 1, { part: '碎惘沉击·一段' })
assert.equal(ice.evaluate().finalPanel.resPen, 20)
assert.equal(ice.evaluate({ elementOverride: '物理' }).finalPanel.resPen, 0)
const orphieSample = sample('奥菲丝&「鬼火」', 1, { part:'燥焰迸射' })
const orphie = orphieSample.evaluate().finalPanel
const sameIdCustom = { ...orphieSample.hit.skill, source: 'custom' }
assert.equal(orphieSample.evaluate({ skill:sameIdCustom }).finalPanel.resPen, 0)
assert.equal(orphieSample.evaluate().finalPanel.resPen, 15)
assert.equal(orphie.resPen, 15)
assert.equal(orphie.dmgBonus, 20)
assert.equal(panel('奥菲丝&「鬼火」', 1, '小心脚下').resPen, 0)
const billy = panel('比利', 4, '清场时间')
assert.equal(billy.critRate, 47)
assert.equal(billy.dmgBonus, 0)
// 保留的数据快照：爱芮 2 影 8% 无视防御覆盖直伤与异放，16% 只覆盖异放
assert.equal(hit('爱芮', 2).result.effectiveDefense, 920)
assert.equal(hit('爱芮', 2, { kind: 'anomalyRelease' }).result.effectiveDefense, 760)
assert.equal(hit('爱芮', 2, { kind: 'disorder' }).result.effectiveDefense, 1000)
// 在「啮咬」生效时，简本人的直伤与全队强击各享受一次无视防御。
assert.equal(hit('简', 2, { part: '跳步刃舞·一段' }).result.effectiveDefense, 850)
for (const team of [false, true]) {
  assert.equal(hit('简', 2, { team, kind: 'attributeAnomaly', element: '物理' }).result.effectiveDefense, 850)
  assert.equal(hit('简', 2, { team, kind: 'attributeAnomaly', element: '火' }).result.effectiveDefense, 1000)
  assert.equal(hit('简', 2, { team, kind: 'disorder', element: '物理' }).result.effectiveDefense, 1000)
}
assert.equal(hit('简', 2, { team: true, element: '物理' }).result.effectiveDefense, 1000)
const anby = sample('安比', 2, { part: '普通攻击：落雷' })
assert.equal(anby.evaluate({ staggerPhase: 'normal' }).finalPanel.dmgBonus, 0)
assert.equal(anby.evaluate({ staggerPhase: 'stagger' }).finalPanel.dmgBonus, 30)
assert.equal(panel('柏妮思', 4, '灼热熟成法·蓄力').critRate, 15)
assert.equal(panel('柏妮思', 4, '双份·持续喷射').critRate, 45)
for (const part of ['热身火花·一段', '冲刺攻击：炽火']) {
  assert.equal(panel('「11号」', 0, part).dmgBonus, 0)
  assert.equal(panel('「11号」', 6, part).resPen, 0)
}
for (const part of ['火力镇压·一段', '冲刺攻击：火力镇压']) {
  assert.equal(panel('「11号」', 0, part).dmgBonus, 102.5)
  assert.equal(panel('「11号」', 6, part).resPen, 25)
}

// 使用实际招式 ID，避免只核对标签或只检查待补标志被清除。
for (const [name, rank, part, field, value] of [
  ['爱芮', 6, '强化蓄力攻击伤害倍率（协同）', 'dmgBonus', 40],
  ['爱芮', 6, '绝对音准·一段蓄力攻击', 'dmgBonus', 0],
  ['爱芮', 6, '元气百分百', 'dmgBonus', 40],
  ['克拉蕾', 4, '锻星·三段连续斩击', 'dmgBonus', 20],
  ['克拉蕾', 4, '锻星·三段下砸', 'dmgBonus', 20],
  ['克拉蕾', 4, '锻星·二段', 'dmgBonus', 0],
  ['卡芙卡', 6, '宣叙·末轮', 'reduceDefense', 30],
  ['卡芙卡', 6, '宣叙·掣电·精通附加伤害', 'reduceDefense', 30],
  ['席德', 0, '落华·崩坠一式', 'dmgBonus', 55],
  ['席德', 0, '落华·崩坠二式', 'resPen', 25],
  ['席德', 1, '落华·崩坠二式', 'critDmg', 80],
  ['席德', 1, '落华·重戮', 'critDmg', 50],
  ['苍角', 6, '打年糕（霜染刃旗）·一段', 'dmgBonus', 45],
  ['苍角', 6, '对半分（霜染刃旗）', 'dmgBonus', 45],
  ['苍角', 6, '打年糕·一段', 'dmgBonus', 0],
  ['朱鸢', 0, '请勿抵抗·一段伤害倍率（以太）', 'dmgBonus', 80],
  ['朱鸢', 0, '请勿抵抗·一段伤害倍率（物理）', 'dmgBonus', 0],
  ['朱鸢', 2, '请勿抵抗·二段伤害倍率（以太）', 'dmgBonus', 50],
  ['朱鸢', 4, '火力压制·伤害倍率（以太）', 'resPen', 25],
  ['朱鸢', 4, '火力压制·伤害倍率（物理）', 'resPen', 0],
  ['莱特', 1, '五段强力终结伤害倍率（士气喷发状态）', 'dmgBonus', 30],
  ['诺姆', 6, '嗯呢弹幕·高爆弹头', 'dmgBonus', 30],
  ['诺姆', 6, '嗯呢弹幕·破甲弹头', 'dmgBonus', 0],
  ['耀嘉音', 6, '《随想曲》·一段', 'critRate', 15],
  ['耀嘉音', 6, '《随想曲》·三段最大', 'critRate', 95],
  ['耀嘉音', 6, '和弦·追加音簇', 'critRate', 95],
  ['艾莲', 0, '快速剪击', 'critDmg', 98],
  ['艾莲', 0, '回旋斩击', 'critDmg', 98],
  ['艾莲', 0, '蓄力剪击', 'critDmg', 198],
  ['希格莉德', 0, '敛枪式 第一段', 'dmgBonus', 20],
  ['派派', 2, '有亿点重·一级蓄力', 'dmgBonus', 40],
  ['派派', 2, '非常重', 'dmgBonus', 40],
  ['派派', 2, '引擎转·每圈', 'dmgBonus', 0],
  ['星见雅', 4, '霜灼·破', 'dmgBonus', 30],
]) {
  assert.equal(panel(name, rank, part)[field], value, name + rank + ' ' + part + ' ' + field)
}
assert.equal(hit('耀嘉音', 6, { part: '和弦·追加震音' }).result.directDmgMultZone, 2)
assert.equal(hit('克拉蕾', 1, { part: '斩金断铁·毁伤' }).result.directDmgMultZone, 1.3)

// 希格莉德的终结技也属于出枪式。交替结算，普通前三段和冲刺不应享受穿透率。
const sig = ['凛冽枪尖·一段', '凛冽枪尖·四段', '敛枪式 第一段', '逐风', '霜天', '乱琼', '回马枪']
const first = sample('希格莉德', 2, { part: sig[0] })
const hits = sig.map((part, index) => {
  const s = skillOf('希格莉德', part)
  const row = { ...first.hit, id: String(index), skill: { ...first.hit.skill, id: s.id, skillTypes: s.skillTypes, element: s.element } }
  assert.equal(first.evaluate(row).finalPanel.penRate, [0, 24, 24, 0, 24, 24, 24][index], part)
  return row
})
const ctx = buildOptimalEvalContext({ ...first.args.contextInput, hits })
const result = evaluateAffixCounts(ctx, createEmptyAffixCounts())
assert.deepEqual(result.eventLines.map(line => line.effectiveDefense), [1000, 760, 760, 1000, 760, 760, 760])

console.log('PASS 音擎精炼、影画和核心被动的受益范围、实际乘区、逐击与求解')
