import assert from 'node:assert/strict'
import test from 'node:test'

import {
  STAGGER_FLOOR_EFFECT_ID,
  convertCharacterMindscapeBuffs,
} from './migrate-additional-damage-snapshot.mjs'

function staggerFloorMindscapeBuffs(value, damageTypes = ['disorder']) {
  const effect = {
    id: STAGGER_FLOOR_EFFECT_ID,
    kind: 'fixed',
    stat: 'disorderStaggerFloor',
    value,
    conditions: { damageTypes },
    applyTarget: 'team',
    enabledDefault: true,
  }
  return [{ effectBlocks: [{ effects: [effect] }], effects: [structuredClone(effect)] }]
}

test('保留现用库的 140% 失衡易伤下限，仅追加附加伤害类型', () => {
  const original = staggerFloorMindscapeBuffs(140)
  const converted = convertCharacterMindscapeBuffs(original)

  assert.equal(converted.changed, true)
  assert.deepEqual(converted.mindscapeBuffs, staggerFloorMindscapeBuffs(140, ['disorder', 'additionalDamage']))
  assert.deepEqual(original, staggerFloorMindscapeBuffs(140))
  assert.equal(convertCharacterMindscapeBuffs(converted.mindscapeBuffs).changed, false)
})

test('拒绝无效的失衡易伤下限值', () => {
  assert.throws(
    () => convertCharacterMindscapeBuffs(staggerFloorMindscapeBuffs(null)),
    { code: 'STAGGER_FLOOR_MISMATCH' },
  )
})
