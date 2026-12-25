import assert from 'node:assert/strict'
import test from 'node:test'
import {
  defaultDirectSkillType,
  isDirectSkillType,
  isSkillDamageType,
  resolveSkillDamageFormula,
  supportsSkillGrowth,
} from '../src/shared/skillDefinition.js'

const expected = {
  normal: { baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'direct' },
  pierce: { baseDamageSource: 'pierce', isMbMainAgent: true, useSharpenFormula: false, damageKind: 'direct' },
  sharpen: { baseDamageSource: 'def', isMbMainAgent: false, useSharpenFormula: true, damageKind: 'direct' },
  attributeAnomaly: { baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' },
  disorder: { baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' },
  turbulence: { baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' },
  anomalyRelease: { baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' },
  radiance: { baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' },
  additionalDamage: { baseDamageSource: 'atk', isMbMainAgent: false, useSharpenFormula: false, damageKind: 'anomaly' },
}

test('九种叶子公式映射封闭且完整', () => {
  assert.deepEqual(Object.keys(expected).sort(), [
    'additionalDamage', 'anomalyRelease', 'attributeAnomaly', 'disorder',
    'normal', 'pierce', 'radiance', 'sharpen', 'turbulence',
  ])
  for (const [type, formula] of Object.entries(expected)) {
    assert.equal(isSkillDamageType(type), true, type)
    assert.deepEqual(resolveSkillDamageFormula(type), formula, type)
  }
})

test('直伤判定只包含 normal/pierce/sharpen', () => {
  const direct = ['normal', 'pierce', 'sharpen']
  for (const type of direct) assert.equal(isDirectSkillType(type), true, type)
  for (const type of ['direct', 'attributeAnomaly', 'disorder', 'turbulence', 'anomalyRelease', 'radiance', 'additionalDamage']) {
    assert.equal(isDirectSkillType(type), false, type)
  }
})

test('成长集合允许 normal/pierce 替代 direct', () => {
  for (const type of ['normal', 'pierce', 'sharpen', 'disorder', 'turbulence', 'anomalyRelease', 'radiance']) {
    assert.equal(supportsSkillGrowth(type), true, type)
  }
  for (const type of ['direct', 'attributeAnomaly', 'additionalDamage', '', null, undefined]) {
    assert.equal(supportsSkillGrowth(type), false, String(type))
  }
})

test('非法类型一律抛错并保留原值', () => {
  const invalid = {
    direct: /direct/,
    missing: /undefined/,
    nullValue: /null/,
    unknown: /unknownType/,
    empty: /无效/,
    number: /42/,
  }
  for (const [label, value] of Object.entries({
    direct: 'direct', missing: undefined, nullValue: null, unknown: 'unknownType', empty: '', number: 42,
  })) {
    assert.equal(isSkillDamageType(value), false, label)
    assert.throws(() => resolveSkillDamageFormula(value), invalid[label], label)
  }
  assert.throws(() => resolveSkillDamageFormula({ bad: true }), /bad/)
})

test('职业预填仅命破/锋御直伤，显式类型由调用者优先', () => {
  assert.equal(defaultDirectSkillType('命破'), 'pierce')
  assert.equal(defaultDirectSkillType('锋御'), 'sharpen')
  for (const profession of ['强攻', '异常', '支援', '防护', '', null, undefined]) {
    assert.equal(defaultDirectSkillType(profession), 'normal', String(profession))
  }
})