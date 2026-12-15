import { buildEventZoneDisplay } from '../src/utils/eventDamageSourceTips.ts'
import assert from 'node:assert/strict'
import { buildZoneInputs, evaluateZoneProducts } from '../src/zones/customZones.ts'
import { createDamageZoneRegistry, damageZoneRegistry } from '@shared/damageZoneRegistry.js'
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
      effects: [
        effect,
        createEmptyBuffEffect({
          id: 'ember', stat: 'custom:emberMarkRatio', value: 81, applyTarget: 'team', enabledDefault: true,
        }),
      ],
      panels: { owner: panel, power: makePanel({ ...panel }) },
      skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
    })
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture))
    const rowValues = fixture.hits.map((hit, index) => {
      const n = runtime.getHitNumbers(hit)
      assert.ok(n?.perHit > 0, damageType)
      assert.equal(n.result.zones['custom:finalDamage'].value, index === 0 ? 1 : 1.2)
      const detail = runtime.getHitDetail(hit)
      assert.equal(n.perHit, detail.evaluation.perHit)
      const rows = buildEventZoneDisplay(detail)
      const before = rows.find(row => row.label === '实际期望伤害')
      const after = rows.find(row => row.label === '期望伤害')
      const formula = (damageType === 'additionalDamage' ? before : after).groups.flatMap(group => group.items)
      if (damageType === 'additionalDamage' || ['normal', 'pierce', 'sharpen'].includes(damageType)) {
        assert.ok(formula.some(line => line.endsWith('期望伤害 ' + n.perHit.toLocaleString('en-US'))), formula.join(' '))
        assert.ok(formula.some(line => line.includes(n.result.beforeEmber.expected.toLocaleString('en-US', { maximumFractionDigits: 4 }))), formula.join(' '))
      }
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

// 同一事件实际收集的增益，既用于原乘区，也能被新登记的节点读取。
const registry = createDamageZoneRegistry({
  nodes: ['owner', 'team', 'all'].map(providers => ({
    key: providers, providers, order: 250, algorithm: 'percentSum', appliesTo: ['normal'],
    inputs: { base: { kind: 'stat', key: 'finalDmgBonus' } },
  })),
})
for (const mode of ['ordinary', 'extra-team']) {
  for (const sourceSlot of [0, 1]) {
    const fixture = eventFixture({
      mode, sourceSlot, damageType: 'normal',
      skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
      effects: [createEmptyBuffEffect({
        id: 'fixed', stat: 'finalDmgBonus', value: 20, applyTarget: 'team', enabledDefault: true,
      })],
    })
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture))
    for (const [index, hit] of fixture.hits.entries()) {
      const { breakdown, result } = runtime.getHitDetail(hit).evaluation
      const inputs = buildZoneInputs(breakdown, 0, registry)
      const factors = evaluateZoneProducts('normal', {}, inputs, registry)
      const expected = index === 0 ? 1 : 1.2
      assert.equal(result.finalDmgMultiplier, expected)
      assert.deepEqual(factors.slice(-3).map(f => f.value),
        [sourceSlot === 0 ? expected : 1, expected, expected], mode + ' source ' + sourceSlot)
    }
  }
}
