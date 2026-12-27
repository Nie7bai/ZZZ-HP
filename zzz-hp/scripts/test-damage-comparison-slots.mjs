import assert from 'node:assert/strict'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { calculateFixedDamageComparisonRow } from '../src/utils/fixedDamageComparison.ts'
import { optimizeDamageComparisonRow } from '../src/utils/damageComparisonOptimization.ts'

const prepared = [{ id: 'shared', skillId: 'event-skill', skillSource: 'custom' }]
const flow = [{ id: 'strike', ownerAgentId: 'owner', skillId: 'event-skill', skillSource: 'custom', count: 1, critMode: 'expected', staggerPhase: 'stagger' }]
const row = { id: 'row', rank: 0, wengineId: 'none', refine: 1, flowId: 'a' }
const entry = { id: 'attack', target: 'panel:atkFlat', label: '攻击', group: '副词条',
  perRoll: 19, rollCost: 1, cap: 0, enabledByDefault: true }
const results = []
for (const mode of ['ordinary', 'extra']) {
  const owner = testAgent('owner')
  const power = testAgent('power')
  Object.assign(owner.basePanel, { anomalyControl: 100, energyRegen: 2 })
  Object.assign(power.basePanel, { anomalyControl: 150, energyRegen: 4 })
  const f = eventFixture({ mode, prepared, flow, agents: [owner, power],
    panels: { owner: makePanel({ anomalyControl: 100, energyRegen: 2 }), power: makePanel({ anomalyControl: 150, energyRegen: 4 }) },
    damageType: 'normal', skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
    effects: [
      createEmptyBuffEffect({ id: 'ac', stat: 'anomalyControlPercent', value: 20, applyTarget: 'self', enabledDefault: true }),
      createEmptyBuffEffect({ id: 'er', stat: 'energyRegen', value: 50, applyTarget: 'self', enabledDefault: true }),
      createEmptyBuffEffect({ id: 'cn', stat: 'dmgBonus', kind: 'convert', applyTarget: 'self', enabledDefault: true,
        convert: { from: 'anomalyControl', panelSource: 'final', ratioPercent: 100, initialBase: 0, cap: null } }),
    ],
  })
  const inputs = {
    context: eventRuntimeInput(f).contextInput,
    flows: [{ id: 'a', name: 'A', slots: [{ prepared, flow }, { prepared: [], flow: [] }] }],
    panelSources: Object.fromEntries(f.agents.map(({ id }) => [id, { active: 'imported', importedPanel: f.panels[id] }])),
    skills: { [f.skill.id]: f.skill },
  }
  const fixed = calculateFixedDamageComparisonRow(inputs, 1, row)
  const optimized = await optimizeDamageComparisonRow(inputs, 1, row, {
    startFrom: 'append', entries: [entry], budget: 1, rollLimits: [{ entryId: 'attack', mode: 'fixed', count: 1 }],
  }, { signal: new AbortController().signal })
  assert.equal(optimized.allocation.usedRolls, 1)
  for (const result of [fixed, optimized]) {
    const { finalPanel, total } = result.detail('strike').evaluation
    assert.equal(total, result.analysis.total)
    results.push([mode, finalPanel.anomalyControl, finalPanel.energyRegen, total])
  }
}
assert.deepEqual(results, ['ordinary', 'extra'].flatMap(mode => Array(2).fill([mode, 120, 3, 4100])),
  '只给未出手的队友追加固定攻击，不得借用队友的基础掌控或能量回复')
