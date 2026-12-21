import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BUFFS_JSON } from './_paths.mjs'
import { resolveEffectiveBaseMult } from '../src/utils/skillTalentLevels.ts'

// 期望值来自 Nanoka 3.5.3 的伤害行（Prop 1001）。按每个参数分别成长，再按原式组合。
const { skills } = JSON.parse(readFileSync(BUFFS_JSON, 'utf8'))
const cases = [
  ['sk-miyabi-nk-1091009-斩击', 'special', n => (15740 + 1440 * n) + (23600 + 2150 * n)],
  ['sk-miyabi-nk-1091011-追击', 'special', n => (19330 + 1760 * n) + (28990 + 2640 * n)],
  ['sk-miyabi-nk-1091015-main', 'chainUltimate', n => 2 * (18840 + 1720 * n) + (25120 + 2290 * n)],
  ['sk-hugo-nk-1291009-main', 'special', n => (1870 + 170 * n) + (35450 + 3230 * n)],
  ['sk-ellen-nk-1191027-对中体型敌人', 'basic', n => (6040 + 550 * n) * 3 + (1300 + 120 * n) * 3],
  ['sk-ellen-nk-1191027-对大体型敌人', 'basic', n => (6040 + 550 * n) * 3 + (1300 + 120 * n) * 6],
  ['sk-nicole-nk-1031001-一段', 'basic', n => (3890 + 360 * n) + (4940 + 450 * n) / 3 * 3],
]

for (const [id, key, expected] of cases) {
  const skill = skills.find(s => s.id === id)
  assert.equal(skill?.creationSource, 'nanoka', id)
  assert.equal(skill.multiplierMode, 'growth', id)
  assert.equal(skill.multiplierTalentLevelKey, key, id)
  assert.equal(skill.baseMult, expected(11) / 100, id)
  for (let level = 1; level <= 16; level++) {
    const actual = resolveEffectiveBaseMult(skill, { [key]: level }, level <= 12 ? 0 : 6)
    assert.equal(actual.baseMult, expected(level - 1) / 100, id + ' Lv.' + level)
  }
}
console.log('多组伤害倍率的加算、重复命中、体型差异及各等级成长通过')
