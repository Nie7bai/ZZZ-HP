import assert from 'node:assert/strict'
import { createDamageZoneRegistry, damageZoneRegistry } from '@shared/damageZoneRegistry.js'
import { evaluateZoneProducts } from '../src/zones/customZones.ts'
import { buildCustomModsByProvider } from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyBuffStatModifiers, mergeBuffStatModifiers } from '../src/utils/calculatorUi.ts'

const left = createEmptyBuffStatModifiers()
const right = createEmptyBuffStatModifiers()
assert.deepEqual(left.custom, {})
left.custom = { finalDamageRatio: 30 }
right.custom = { finalDamageRatio: -10, bad: NaN }
const merged = mergeBuffStatModifiers(left, right)
assert.equal(merged.custom.finalDamageRatio, 20)
assert.ok(!merged.custom.bad)
const stat = { key: 'custom:example', storageKey: 'example', label: '测试', unit: 'percent' }
const node = {
  key: 'sample',
  algorithm: 'percentSum',
  inputs: { base: { kind: 'stat', key: stat.key } },
  order: 250,
  appliesTo: ['normal'],
}
function evaluate(provider, values, byProvider, type = 'normal') {
  const registry = createDamageZoneRegistry({ stats: [stat], nodes: [{ ...node, providers: provider }] })
  return evaluateZoneProducts(type, values, byProvider, registry).reduce((p, n) => p * n.value, 1)
}
assert.equal(evaluate('all', { example: 20 }) * 1000, 1200)
assert.equal(evaluate('all', { example: 20 }, null, 'pierce') * 1000, 1000)
const sources = buildCustomModsByProvider({ bySlot: { 0: { example: 30 }, 1: { example: 20 } } }, 0, {
  example: 60,
})
assert.equal(evaluate('owner', {}, sources), 1.3)
assert.equal(evaluate('team', {}, sources), 1.5)
assert.equal(evaluate('all', {}, sources), 1.6)
for (const scope of ['owner', 'team', 'all']) {
  const one = buildCustomModsByProvider({ bySlot: { 1: { example: 30 } } }, 1, { example: 30 })
  assert.equal(Math.round(evaluate(scope, {}, one) * 100.4) * 3, 393)
}
const ref = (key) => ({ kind: 'node', key })
const chain = (key, next) => ({ ...node, key, inputs: { base: ref(next) } })
for (const [options, reason] of [
  [{ nodes: [chain('A', 'B'), chain('B', 'A')] }, /A → B → A/],
  [{ nodes: [chain('A', 'absent')] }, /absent/],
  [{ stats: [stat, stat] }, /重复.*example/],
  [{ nodes: [node] }, /缺失条目/],
  [{ nodes: [{ ...node, algorithm: 'no' }] }, /未知算法/],
  [{ stats: [stat], nodes: [{ ...node, appliesTo: ['normal', 'normal'] }] }, /重复乘区/],
  [{ formulas: [{ key: 'normal', finals: [] }] }, /重复/],
])
  assert.throws(() => createDamageZoneRegistry(options), reason)
assert.ok(Object.isFrozen(damageZoneRegistry.formulas.normal.finals))
assert.equal(Object.keys(damageZoneRegistry.formulas).length, 9)
assert.equal(evaluate('all', { unknown: 50 }), 1)
