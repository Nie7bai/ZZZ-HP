/**
 * 招式库旧倍率行的判定与折算：对齐 offline-conversion v2 的口径。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  isLegacySkillRow,
  rowToConversionDocument,
} from './migrate-legacy-skill-rows.mjs'
import { resolveSkillConversion } from './skill-multiplier-offline-conversion.mjs'

const legacyRow = (overrides = {}) => ({
  id: 'sk-legacy',
  damage_type: 'direct',
  skill_types: '["basic"]',
  base_mult: 145,
  base_mult_factor: null,
  intrinsic_multipliers: null,
  multiplier_mode: null,
  multiplier_talent_level_key: null,
  multiplier_correction_percent: null,
  is_polar_disorder: null,
  damage_percentage: null,
  damage_percentage_growth: null,
  mult_source: null,
  radiance_talent_key: null,
  ...overrides,
})

test('缺现行列的物理行判为旧格式', () => {
  assert.equal(isLegacySkillRow(legacyRow()), true)
  assert.equal(
    isLegacySkillRow(
      legacyRow({
        multiplier_mode: 'fixed',
        multiplier_correction_percent: 100,
        is_polar_disorder: 0,
      }),
    ),
    false,
  )
})

test('base_mult_factor 非默认值也算旧格式', () => {
  const row = legacyRow({
    multiplier_mode: 'fixed',
    multiplier_correction_percent: 100,
    is_polar_disorder: 0,
    base_mult_factor: 150,
  })
  assert.equal(isLegacySkillRow(row), true)
})

test('普通旧行折算成 fixed + 100% 修正', () => {
  const row = legacyRow()
  const result = resolveSkillConversion(rowToConversionDocument(row))
  assert.equal(result.status, 'accepted')
  assert.equal(result.skill.multiplierMode, 'fixed')
  assert.equal(result.skill.baseMult, 145)
  assert.equal(result.skill.multiplierCorrectionPercent, 100)
  assert.equal(result.skill.isPolarDisorder, false)
  assert.equal('baseMultFactor' in result.skill, false)
})

test('旧 fixed/零倍率折算成事件取值', () => {
  const row = legacyRow({ base_mult: 0, multiplier_mode: 'fixed' })
  const result = resolveSkillConversion(rowToConversionDocument(row))
  assert.equal(result.status, 'accepted')
  assert.equal(result.skill.multiplierMode, 'event')
  assert.equal(result.skill.baseMult, 0)
})

test('旧固有值只剩决算字段', () => {
  const row = legacyRow({
    intrinsic_multipliers: '{"directDmgMult":120,"settlementDmgMult":15}',
  })
  const result = resolveSkillConversion(rowToConversionDocument(row))
  assert.equal(result.status, 'accepted')
  assert.deepEqual(result.skill.intrinsicMultipliers, { settlementDmgMult: 15 })
})
