import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeSelfTeamBuffs } from '../src/services/calculatorBuffService.js'
import { prepareCurrentSkillTargetDocument } from '../src/utils/calculatorSkillConditionValidation.js'

const buffs = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
const agents = {
  '丽娜': [6],
  '蕾米埃尔': [2],
  '「11号」': [0, 6],
  '伊德海莉': [1],
  '奥菲丝&「鬼火」': [1],
  '比利': [4],
  '爱芮': [2, 6],
  '希格莉德': [0, 2],
  '简': [2],
  '安比': [2],
  '柏妮思': [4],
  '普罗米娅': [6],
  '薇薇安': [1],
  '知更鸟': [2],
  '克拉蕾': [1, 4],
  '卡芙卡': [6],
  '席德': [0, 1],
  '苍角': [6],
  '朱鸢': [0, 2, 4],
  '莱特': [1],
  '诺姆': [6],
  '耀嘉音': [6],
  '艾莲': [0],
  '派派': [2],
  '星见雅': [4],
}
const weapons = ['旋钻机-赤轴', '拘缚者', '嚣枪喧焰', '千面日陨', '飞鸟星梦', '壳中之灵', '机巧心种', '焰心桂冠', '牺牲洁纯', '怒目金刚', '残心青囊']

const skillById = new Map(buffs.skills.map((s) => [s.id, s]))

function checkPack(pack, label, owner) {
  const prepared = prepareCurrentSkillTargetDocument(pack, label)
  assert.ok(prepared.effects.length, label)
  assert.deepEqual(prepared.effectBlocks.flatMap((b) => b.effects), prepared.effects, label)
  const normalized = normalizeSelfTeamBuffs(prepared)
  const legacy = normalizeSelfTeamBuffs({ effects: prepared.effects })
  assert.deepEqual(normalized.effects, legacy.effects, label)
  assert.deepEqual(normalizeSelfTeamBuffs(normalized), normalized, label)
  for (const key of ['selfMods', 'teamMods']) {
    assert.deepEqual({ impactPercent: 0, ...pack[key] }, normalized[key], label)
  }
  const ids = new Set()
  for (const effect of normalized.effects) {
    assert.ok(effect.id && !ids.has(effect.id), label)
    ids.add(effect.id)
    for (const t of effect.skillTargets ?? []) {
      if (t.kind !== 'skill') continue
      const skill = skillById.get(t.skillId)
      assert.ok(skill, label + ' ' + t.skillId)
      if (owner) assert.equal(skill.agentId, owner.id, label + ' ' + skill.name)
    }
  }
  return normalized.effects
}

test('核心被动与影画的招式归属、条件、兼容列表和扁平数值一致', () => {
  for (const [name, ranks] of Object.entries(agents)) {
    const owner = buffs.agents.find((a) => a.name === name)
    assert.ok(owner, name)
    for (const rank of ranks) checkPack(owner.mindscapeBuffs[rank], name + ' / ' + rank, owner)
  }
})

// 不同精炼档位可用不同的 ID 和数值，同组效果的关联和受益范围必须保持一致。
function conditions(effects) {
  const groups = new Map()
  return effects.map(({ id, origin, note, value, valuePerStack, groupId, ...rest }) => {
    if (groupId && !groups.has(groupId)) groups.set(groupId, groups.size)
    return { ...rest, group: groups.get(groupId) }
  })
}

test('音擎各精炼档的属性、分组、适用对象和招式条件一致', () => {
  for (const name of weapons) {
    const weapon = buffs.wengines.find((w) => w.name === name)
    assert.equal(weapon?.refinementBuffs.length, 5, name)
    let first
    for (const [i, pack] of weapon.refinementBuffs.entries()) {
      const label = name + ' / ' + (i + 1)
      const actual = conditions(checkPack(pack, label))
      if (i === 0) first = actual
      else assert.deepEqual(actual, first, label)
    }
  }
})
