import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './_paths.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { buildOptimalEvalContext, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import {
  buildDefaultBuffSelection, collectAllBuffEffects, createEmptyMultiSlotBuffSelection,
  mergeDefaultBuffSelectionIntoMulti,
} from '../src/utils/panelBuffCalc.ts'

const { driveDiscs } = JSON.parse(readFileSync(join(REPO_ROOT, 'zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json'), 'utf8'))
function checkPair(skillType, pairId, position, enabled = true) {
  const fixture = eventFixture({ damageType: 'normal', effects: [],
    skillDefinition: { multiplierMode: 'fixed', baseMult: 100, skillTypes: [skillType].flat() } })
  const slot = {
    ...fixture.teamSlots[0], usesImportedPanel: false,
    fourPieceDriveDiscId: position === 'four' ? pairId : 'none',
    twoPieceDriveDiscId: position === 'first' ? pairId : 'SuitSoulRock',
    discBuild: { individual: false, extraPairs: position === 'second' ? [pairId] : [], pieces: [] },
  }
  const contextInput = { ...eventRuntimeInput(fixture).contextInput, driveDiscs, teamSlots: [slot, fixture.teamSlots[1]] }
  contextInput.activeSlotPanels = { ...contextInput.activeSlotPanels,
    owner: computeExternalPanelFromTeamSlot({ ...contextInput, slot }) }
  const effects = collectAllBuffEffects(contextInput)
  const defaults = buildDefaultBuffSelection(effects)
  for (const { sourceKey, effect } of effects) {
    if (sourceKey.endsWith('-4set') || !enabled) defaults.enabledIds[effect.id] = false
  }
  const selections = createEmptyMultiSlotBuffSelection()
  mergeDefaultBuffSelectionIntoMulti(selections, 0, effects, defaults)
  contextInput.slotBuffSelections = selections
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, { contextInput }))
  const [hit] = fixture.hits
  const details = runtime.getHitDetail(hit).evaluation
  const total = evaluateAffixCounts(buildOptimalEvalContext(contextInput), createEmptyAffixCounts()).grandTotal
  assert.equal(runtime.getHitNumbers(hit).total, details.total)
  assert.equal(total, 2 * details.total)
  return [details.finalPanel.dmgBonus, total]
}

for (const position of ['second', 'first', 'four']) {
  assert.deepEqual(checkPair('basic', 'SuitDawnsBloom', position), [15, 4964], position)
  assert.deepEqual(checkPair('basic', 'SuitDawnsBloom', position, false), [0, 4316])
  assert.deepEqual(checkPair('basic', 'SuitShadow', position), [0, 4316])
  for (const type of ['dash', 'followUp']) assert.deepEqual(checkPair(type, 'SuitShadow', position), [15, 4964])
  assert.deepEqual(checkPair(['dash', 'followUp'], 'SuitShadow', position), [15, 4964], position)
  assert.deepEqual(checkPair(['dash', 'followUp'], 'SuitShadow', position, false), [0, 4316])
}
