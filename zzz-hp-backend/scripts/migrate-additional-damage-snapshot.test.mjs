import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  ADDITIONAL_DAMAGE_SKILL_MAPPINGS,
  STAGGER_FLOOR_EFFECT_ID,
  buildPreviouslyNamedAdditionalDamageSkillDefinition,
  convertCharacterMindscapeBuffs,
  migrateAdditionalDamageSnapshot,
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

test('只升级定义匹配的七个旧名称，发布快照可重复迁移', () => {
  const snapshotFile = new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url)
  const published = JSON.parse(readFileSync(snapshotFile, 'utf8'))
  const previous = ADDITIONAL_DAMAGE_SKILL_MAPPINGS.map(buildPreviouslyNamedAdditionalDamageSkillDefinition)
  const byId = new Map(previous.map((definition) => [definition.id, definition]))
  const input = { ...published, skills: published.skills.map((skill) => byId.get(skill.id) ?? skill) }
  const migrated = migrateAdditionalDamageSnapshot(input)

  assert.equal(migrated.report.changed, true)
  assert.deepEqual(migrated.report.skills.renamed, previous.map((skill) => skill.id))
  assert.deepEqual(migrated.snapshot, published)
  assert.equal(migrateAdditionalDamageSnapshot(migrated.snapshot).report.changed, false)

  previous[0].baseMult += 1
  assert.throws(() => migrateAdditionalDamageSnapshot(input), { code: 'TARGET_ID_TAKEN' })
})
