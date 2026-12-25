import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { effectsToFlatMods, normalizeSelfTeamBuffs } from '../src/services/calculatorBuffService.js'

const data = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
const sharpen = { damageTypes: ['sharpen'] }

test('星之碑仅把火属性锐化无视防御留在事件，保留常驻暴击和两件套防御', () => {
  const star = data.driveDiscs.find(d => d.id === 'Monument_of_the_Star')
  assert.equal(star.twoPieceMods.externalDefPercent, 16)
  const raw = star.fourPieceBuffs
  for (const pack of [raw, normalizeSelfTeamBuffs(raw), normalizeSelfTeamBuffs({ effects: raw.effects })]) {
    assert.equal(pack.selfMods.critRate, 12)
    assert.equal(pack.selfMods.reduceDefense, 0)
    for (const list of [pack.effects, pack.effectBlocks.flatMap(block => block.effects)]) {
      const effect = list.find(e => e.stat === 'reduceDefense')
      assert.equal(effect.id, 'eff-mwxprhf3-2ium4b')
      assert.equal(effect.value, 20)
      assert.equal(effect.applyTarget, 'self')
      assert.equal(effect.applyProfession, '锋御')
      assert.deepEqual(effect.elementFilter, ['火'])
      assert.deepEqual(effect.conditions, sharpen)
    }
  }
})

test('角色、音擎和驱动盘的每档锐化增伤条件一致，原数值及元素限制不变', () => {
  const packs = [
    [data.driveDiscs.find(d => d.id === 'Bloodwing_Nocturne').fourPieceBuffs, 'team', 8, 'all'],
    [data.agents.find(a => a.id === 'avatar_female_size02_robin_en').mindscapeBuffs[6], 'team', 15, 'all'],
  ]
  for (const [id, element] of [['Scarlet-Craving', '电'], ['Dragonfire_Mirage', '火']]) {
    const weapon = data.wengines.find(w => w.id === id)
    for (const [index, value] of [10, 11.5, 13, 14.5, 16].entries()) {
      packs.push([weapon.refinementBuffs[index], 'self', value, [element]])
    }
  }
  for (const [raw, target, value, element] of packs) {
    for (const pack of [raw, normalizeSelfTeamBuffs(raw)]) {
      assert.equal(pack[target + 'Mods'].sharpenDmgBonus, 0)
      for (const list of [pack.effects, pack.effectBlocks.flatMap(b => b.effects)]) {
        const effects = list.filter(e => e.stat === 'sharpenDmgBonus')
        assert.equal(effects.length, 1)
        assert.equal(effects[0].applyTarget, target)
        assert.equal(effects[0].value, value)
        assert.deepEqual(effects[0].elementFilter, element)
        assert.deepEqual(effects[0].conditions, sharpen)
      }
    }
  }
  assert.equal(packs[0][0].selfMods.critDmg, 30)
})

test('旧版扁平、手动指定普通直伤及错误多选均不能绕过锐化限制', () => {
  const legacy = { applyTarget: 'team', kind: 'fixed', stat: 'sharpenDmgBonus', value: 8 }
  assert.equal(effectsToFlatMods([legacy], 'team').sharpenDmgBonus, 0)
  const flat = normalizeSelfTeamBuffs({ teamMods: { sharpenDmgBonus: 8, critRate: 5 } })
  assert.equal(flat.teamMods.critRate, 5)
  for (const pack of [flat, ...[undefined, ['normal'], ['normal', 'sharpen']].map(damageTypes =>
    normalizeSelfTeamBuffs({ effects: [{ ...legacy, conditions: { damageTypes } }] }))]) {
    const effect = pack.effects.find(e => e.stat === legacy.stat)
    assert.deepEqual(effect.conditions, sharpen)
    assert.equal(effect.value, 8)
    assert.equal(pack.teamMods.sharpenDmgBonus, 0)
    assert.deepEqual(normalizeSelfTeamBuffs(pack).effects.find(e => e.stat === legacy.stat).conditions, sharpen)
  }
})
