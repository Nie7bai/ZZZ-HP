import assert from 'node:assert/strict'
import { damageZoneRegistry } from '@shared/damageZoneRegistry.js'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import {
  evaluateAffixCounts,
  evaluateAffixCountsForSweep,
  clearAffixEvalCache,
} from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'

for (const damageType of Object.keys(damageZoneRegistry.formulas)) {
  const values = []
  for (const mode of ['ordinary', 'extra-team']) {
    const effect = createEmptyBuffEffect({
      id: 'fixed',
      stat: 'custom:finalDamageRatio',
      value: 20,
      applyTarget: 'team',
      enabledDefault: true,
    })
    const panel = makePanel({
      atk: 2000,
      hp: 10000,
      def: 1000,
      mastery: 300,
      directDmgMult: 100,
      attributeAnomalyMult: 100,
      anomalyReleaseMult: 100,
      radianceMult: 100,
      turbulenceBaseMult: 100,
      disorderBaseMult: 100,
    })
    const fixture = eventFixture({
      mode,
      damageType,
      agents: [
        testAgent('owner', { element: damageType === 'radiance' ? '流明' : '风' }),
        testAgent('power', { element: '电' }),
      ],
      effects: [effect],
      panels: { owner: panel, power: makePanel({ ...panel }) },
      skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
    })
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture))
    const rowValues = fixture.hits.map((hit, index) => {
      const n = runtime.getHitNumbers(hit)
      assert.ok(n?.perHit > 0, damageType)
      assert.equal(n.result.zones['custom:finalDamage'].value, index === 0 ? 1 : 1.2)
      assert.equal(n.perHit, runtime.getHitDetail(hit).evaluation.perHit)
      assert.equal(n.perHit, runtime.getHitNumbers(hit).perHit)
      return n.perHit
    })
    assert.equal(rowValues.length, 2)
    assert.ok(rowValues[1] > rowValues[0])
    const total = rowValues.reduce((x, y) => x + y, 0)
    console.log(damageType, mode, rowValues, total)
    const counts = createEmptyAffixCounts()
    clearAffixEvalCache()
    for (const evaluate of [evaluateAffixCountsForSweep, evaluateAffixCounts]) {
      assert.equal(evaluate(fixture.context, counts).grandTotal, total)
    }
    clearAffixEvalCache()
    for (const evaluate of [evaluateAffixCounts, evaluateAffixCountsForSweep]) {
      assert.equal(evaluate(fixture.context, counts).grandTotal, total)
    }
    values.push(rowValues)
  }
  assert.deepEqual(values[0], values[1])
}
