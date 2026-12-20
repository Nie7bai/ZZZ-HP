import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { planAgentSkillImport } from '../src/services/nanoka/nanokaSkillMapper.js'

// 独立核定的 57 段。只锁定这些段，不限制后续版本新增角色或段数。
const physicalSegments = {
  soldier11: ['1041001-一段', '1041003-二段', '1041005-三段', '1041007-四段', '1041012-main'],
  alexandrina: ['1211011-main'],
  evelyn: ['1321013-main'],
  anton: ['1111001-一段', '1111002-二段', '1111003-三段', '1111004-四段', '1111012-main', '1111014-main', '1111018-main'],
  anby: ['1011008-main', '1011001-一段', '1011002-二段', '1011003-三段'],
  xigelide: ['1591013-main'],
  seed: ['1461012-main', '1461001-一段', '1461002-二段'],
  trigger: ['1361011-main', '1361001-一段', '1361002-二段', '1361003-三段'],
  miyabi: ['1091013-main', '1091001-一段', '1091002-二段'],
  benbigger: ['1121001-一段', '1121002-二段', '1121003-三段', '1121012-main', '1121005-主动攻击', '1121006-格挡反击'],
  yanagi: ['1221013-main'],
  grace: ['1181007-main'],
  jufufu: ['1391008-main'],
  harumasa: ['1201011-main'],
  koleda: ['1101201-main'],
  manato: ['1441016-main'],
  ellen: ['1191001-一段', '1191002-二段', '1191003-三段', '1191013-main'],
  soukaku: ['1131001-一段', '1131002-二段', '1131003-三段', '1131015-main'],
  lycaon: ['1141018-main'],
  lighter: ['1161016-main'],
  vivian: ['1331011-main'],
  seth: ['1271011-main'],
  hugo: ['1291011-main'],
  lucy: ['1151014-main'],
  qingyi: ['1251012-main'],
  zhao: ['1341001-一段'],
}

test('预设库的 26 名角色、57 个物理段保留原 ID 与归属，混合攻击后续段仍为本属性', () => {
  const { skills } = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
  const byId = new Map(skills.map(s => [s.id, s]))
  const checked = new Set()
  for (const [agent, segments] of Object.entries(physicalSegments)) for (const segment of segments) {
    const id = 'sk-' + agent + '-nk-' + segment
    const skill = byId.get(id)
    assert.equal(skill?.agentId, agent, id)
    assert.equal(skill.element, '物理', id)
    checked.add(id)
  }
  assert.equal(Object.keys(physicalSegments).length, 26)
  assert.equal(checked.size, 57)
  for (const [agent, name, count, element] of [
    ['anby', '伏特速攻', 1, '电'], ['seed', '霜蕊轮舞', 2, '电'], ['trigger', '冷膛射击', 1, '电'],
    ['miyabi', '风花', 3, '冰'], ['zhao', '凛冽裁决', 4, '冰'],
  ]) {
    const remaining = skills.filter(s => s.agentId === agent && s.name.startsWith('普通攻击：' + name + '·') && !checked.has(s.id))
    assert.equal(remaining.length, count)
    assert.ok(remaining.every(s => s.element === element))
  }
})

function plan(desc, labels = [''], index, agentElement = '电', existingSkills = []) {
  const name = '普通攻击：测试'
  const param = labels.map((label, i) => ({
    name: label + '伤害倍率', param: { [101 + i]: { damage_percentage: 2000, damage_percentage_growth: 100 } },
  }))
  return planAgentSkillImport({
    agent: { id: 'sample', element: agentElement }, existingSkills,
    detail: {
      skill: { basic: { description: [{ name, desc }, { name, param }] } },
      // 同号但不同名的技能条目不能用来推断当前段。
      skill_list: { 101: { name: '特殊技：另一招', element_type: 201 }, 999: { name, element_type: index } },
    },
  })
}
const four = ['一段', '二段', '三段', '四段']
const elements = result => result.create.map(s => s.element)
test('采集整招以原文及同名条目为准，无说明跟随角色，索引独自出现不改属性', () => {
  assert.deepEqual(elements(plan('造成<color=#fff>物理伤害</color>。', undefined, 200)), ['物理'])
  assert.deepEqual(elements(plan('造成大量物理属性伤害', undefined, '200')), ['物理'])
  assert.deepEqual(elements(plan('造成燎源属性伤害', undefined, 201, '火')), ['火'])
  assert.deepEqual(elements(plan('向前突刺', undefined, 200, '风')), ['风'])
  assert.deepEqual(elements(plan('物理伤害提升10%', undefined, 200, '冰')), ['冰'])
})
test('采集按原文段号区分属性，顺序改变仍按段号，烈霜按冰结算', () => {
  const result = plan('前三段造成物理伤害，第四段造成电属性伤害。', [...four].reverse(), 200)
  assert.deepEqual(elements(result), ['电', '物理', '物理', '物理'])
  assert.deepEqual(result.elementReviews, [])
  assert.deepEqual(elements(plan('前两段造成物理伤害，第三第四段造成电属性伤害。', four)), ['物理', '物理', '电', '电'])
  assert.deepEqual(elements(plan('前两段造成物理伤害，后三段造成烈霜伤害。', [...four, '五段'], undefined, '冰')),
    ['物理', '物理', '冰', '冰', '冰'])
  assert.deepEqual(elements(plan('第一段造成物理伤害，后四段造成冰属性伤害。', [...four, '五段'], 202, '冰')),
    ['物理', '冰', '冰', '冰', '冰'])
})
test('混合不明、段号缺失、冲突或缺少同名佐证均列出待核对，保留角色属性', () => {
  for (const [text, labels, index] of [
    ['造成物理伤害和电属性伤害', four, 200],
    ['前三段造成物理伤害，第四段造成电属性伤害', ['一段', '三段', '四段'], 200],
    ['造成物理伤害', [''], 203], ['造成物理伤害', [''], undefined],
    ['造成电属性伤害', [''], 200],
  ]) {
    const result = plan(text, labels, index)
    assert.deepEqual(elements(result), labels.map(() => '电'))
    assert.deepEqual(result.elementReviews.map(item => item.name), result.create.map(s => s.name))
    assert.ok(result.elementReviews.every(item => item.reason))
  }
})
test('普通采集不反复冲掉修正值，库值冲突即使倍率相同也提示，采集保护仍有效', () => {
  const args = ['造成物理伤害', [''], 200, '电']
  const [original] = plan(...args).create
  assert.equal(plan(...args, [original]).elementReviews.length, 0)
  const existing = { ...original, element: '冰' }
  const repeat = plan(...args, [existing])
  assert.equal(repeat.skipSame.length, 1)
  assert.equal(repeat.elementReviews[0].existing, '冰')
  assert.equal(plan(...args, [{ ...existing, baseMult: 1 }]).overwrite[0].doc.element, '冰')
  const protectedPlan = plan(...args, [{ ...existing, nanokaProtected: true }])
  assert.equal(protectedPlan.existingManual.length, 1)
  assert.equal(protectedPlan.overwrite.length + protectedPlan.create.length, 0)
})
