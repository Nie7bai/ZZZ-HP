import { createDefaultExternalPanel } from '../src/types/calculatorPanel.ts'
import { computeDamageResult } from '../src/utils/damageCalc.ts'
const panel = {
  ...createDefaultExternalPanel(),
  atk: 100.4,
  critRate: 0,
  directDmgMult: 100,
  settlementDmgMult: 0,
  dmgBonus: 0,
}
const base = {
  eventDamageType: 'normal',
  finalPanel: panel,
  piercePower: 0,
  baseDamageSource: 'atk',
  isMbMainAgent: false,
  enemyInput: {
    defense: 0,
    resistanceType: 'normal',
    vulnerableMultiplier: 1,
    staggerMultiplier: 1,
    specialMultiplier: 1,
    level: 60,
  },
  combatVulnerable: 0,
  combatDirectVulnerable: 0,
  combatAnomalyVulnerable: 0,
  combatDmgReduction: 0,
  combatDirectDmgReduction: 0,
  combatAnomalyDmgReduction: 0,
  combatGlobalStaggerVulnerable: 0,
  combatStaggerVulnerable: 0,
  combatStaggerVulnerableOnly: 0,
  combatSpecial: 0,
  combatPierceDmgBonus: 0,
  staggerPhase: 'normal',
  ownerAgentLevel: 60,
}
import assert from 'node:assert/strict'
const result = computeDamageResult({ ...base, combatCustom: { finalDamageRatio: 30 } })
assert.equal(result.directDamageExpected, 131, '100.4 × 1.30 只在每击末尾取整')
assert.equal(result.zones['custom:finalDamage'].value, 1.3)
assert.equal(
  computeDamageResult({ ...base, combatCustom: { finalDamageRatio: -100 } }).directDamageExpected,
  0,
)
const ember = computeDamageResult({
  ...base,
  combatCustom: { emberMarkRatio: 60, emberMarkAccumulationBonus: 35 },
})
assert.equal(ember.zones['custom:emberMark'].value, 1.81)
assert.equal(ember.directDamageExpected, 182)
assert.equal(
  computeDamageResult({ ...base, combatCustom: { emberMarkAccumulationBonus: 35 } }).directDamageExpected,
  100,
)
assert.equal(
  computeDamageResult({
    ...base,
    finalPanel: { ...panel, atk: 1000 },
    combatFinalDmgBonus: 20,
    combatCustom: { finalDamageRatio: 10 },
  }).directDamageExpected,
  1320,
)

import { damageZoneRegistry } from '@shared/damageZoneRegistry.js'
import { effectsToFlatMods, flatModsToEffects } from '../src/utils/buffEffect.ts'
import { pickEventDamage } from '../src/utils/damageEvent.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
for (const { storageKey, key } of Object.values(damageZoneRegistry.stats).filter((s) => s.storageKey)) {
  const mods = createEmptyBuffStatModifiers()
  mods.custom[storageKey] = 20
  const effects = flatModsToEffects(mods, 'team')
  assert.deepEqual(
    effects.map((e) => e.stat),
    [key],
  )
  assert.equal(effectsToFlatMods(effects).custom[storageKey], 20)
}
assert.equal(result.directDamageExpected * 3, 393)
const crit = computeDamageResult({
  ...base,
  finalPanel: { ...panel, critRate: 50, critDmg: 100 },
  combatCustom: { finalDamageRatio: 30 },
})
assert.deepEqual(
  ['noCrit', 'expected', 'fullCrit'].map((k) => pickEventDamage(crit, 'normal', k)),
  [131, 196, 261],
)
assert.equal(ember.beforeEmber.expected, 100.4)
assert.equal(
  computeDamageResult({ ...base, combatCustom: { finalDamageRatio: 20, bangbooMightRatio: 10 } })
    .directDamageExpected,
  133,
)
assert.equal(
  computeDamageResult({
    ...base,
    chainDisabledStageIds: ['base'],
    customZoneFactors: [{ value: 42 }],
    chainStages: [],
  }).directDamageExpected,
  100,
)

import { createExtraBuffGain, normalizeExtraGains } from '../src/utils/extraBuffCalc.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
const cards = Object.values(damageZoneRegistry.stats)
  .filter((s) => s.storageKey)
  .map(({ key }, index) =>
    createExtraBuffGain({
      id: 'card-' + index,
      applySlot: 1,
      sourceSlot: 0,
      effects: [
        createEmptyBuffEffect({
          id: 'effect-' + index,
          stat: key,
          value: 20,
          conditions: { damageTypes: ['normal'] },
        }),
      ],
    }),
  )
const restored = normalizeExtraGains(JSON.parse(JSON.stringify(cards)))
assert.equal(restored.discardedCount, 0)
assert.deepEqual(JSON.parse(JSON.stringify(restored.gains)), JSON.parse(JSON.stringify(cards)))

import { buildDirectDamageExpectedProcessItems } from '../src/utils/directDamageDisplay.ts'
const split = computeDamageResult({ ...base, finalPanel: { ...panel, settlementDmgMult: 100 } })
assert.equal(split.directDamageExpected, 201)
const steps = buildDirectDamageExpectedProcessItems(split, String, String)
assert.ok(steps.some(line => line.includes('100.4 + 100.4') && line.includes('200.8')), steps)
assert.match(steps.at(-1), /201$/)
