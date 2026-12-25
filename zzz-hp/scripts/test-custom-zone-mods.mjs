import assert from 'node:assert/strict'
import { createDamageZoneRegistry, damageZoneRegistry } from '@shared/damageZoneRegistry.js'
import { collectZoneContributions, buildZoneInputs, evaluateZoneProducts } from '../src/zones/customZones.ts'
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
const scoped = createDamageZoneRegistry({ stats: [stat], nodes: [{ ...node, providers: 'team' }] })
function fromSlots(entries, slot, example) {
  return buildZoneInputs({
    sources: entries.map(([index, value]) => ({ key: 'agent-' + index + '-buff', mods: { custom: { example: value } } })),
    combatMods: { custom: { example } },
  }, slot, scoped)
}
const sources = fromSlots([[0, 30], [1, 20]], 0, 60)
assert.equal(evaluate('owner', {}, sources), 1.3)
assert.equal(evaluate('team', {}, sources), 1.5)
assert.equal(evaluate('all', {}, sources), 1.6)
for (const scope of ['owner', 'team', 'all']) {
  const one = fromSlots([[1, 30]], 1, 30)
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

const reuse = createDamageZoneRegistry({
  nodes: ['all', 'team', 'owner'].map(providers => ({
    ...node, key: providers, providers, inputs: { base: { kind: 'stat', key: 'finalDmgBonus' } },
  })),
})
const breakdown = {
  totalMods: { finalDmgBonus: 20 }, combatMods: { finalDmgBonus: 20, custom: { finalDamageRatio: 10 } },
  sources: [
    { key: 'agent-0-buff', mods: { finalDmgBonus: 5 } },
    { key: 'agent-1-buff', mods: { finalDmgBonus: 10 } },
    { key: 'env', mods: { finalDmgBonus: 5 } },
  ],
}
const bySource = buildZoneInputs(breakdown, 0, reuse)
const products = evaluateZoneProducts('normal', {}, bySource, reuse)
assert.deepEqual(products.slice(-3).map(f => f.value), [1.2, 1.15, 1.05])
assert.equal(products.find(f => f.key === 'custom:finalDamage').value, 1.1)

import { formatCustomZoneFormula } from '../src/zones/display.ts'
for (const [limit, value, raw, bounded] of [
  [{ cap: 1.1 }, 50, 1.5, 1.1],
  [{ floor: 0.8 }, -40, 0.6, 0.8],
]) {
  const registry = createDamageZoneRegistry({ stats: [stat], nodes: [{ ...node, ...limit }] })
  const zone = evaluateZoneProducts('normal', { example: value }, null, registry).at(-1)
  assert.equal(zone.value, bounded)
  assert.ok(formatCustomZoneFormula(zone).endsWith('= ' + raw + '，限幅后 ' + bounded))
}
assert.throws(() => createDamageZoneRegistry({ nodes: [chain('bad', 'custom:finalDamage')] }), /bad.*custom:finalDamage/)
assert.throws(() => createDamageZoneRegistry({
  nodes: [{ ...node, inputs: { base: { kind: 'stat', key: 'atk' } } }],
}), /sample.*atk/)

const applied = { stat: 'finalDmgBonus', viewKey: 'hit', amount: 10, status: 'applied' }
const scopedRecords = collectZoneContributions([
  { ...applied, sourceKey: 'agent-0-core', effectId: 'A' },
  { ...applied, sourceKey: 'agent-0-core', effectId: 'B' },
  { ...applied, sourceKey: 'extra-card', sourceSlot: 1, effectId: 'C' },
  { ...applied, sourceKey: 'bangboo', sourceSlot: 0, effectId: 'D' },
  { ...applied, sourceKey: 'agent-0-core', effectId: 'A', viewKey: 'producer' },
  { ...applied, sourceKey: 'agent-0-core', effectId: 'E', status: 'disabled' },
], 'hit', 0, reuse)
assert.deepEqual(scopedRecords.owner.map(r => r.effectId), ['A', 'B'])
assert.deepEqual(scopedRecords.team.map(r => r.effectId), ['A', 'B', 'C'])
assert.deepEqual(scopedRecords.all.map(r => r.effectId), ['A', 'B', 'C', 'D'])
