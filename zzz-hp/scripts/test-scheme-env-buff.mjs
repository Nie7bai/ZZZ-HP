import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { applySchemeEnvironmentBuffChecks, captureSchemeEnvironmentBuffChecks } from '../src/utils/schemeEnvironmentBuff.ts'
import {
  collectAllBuffEffects, createEmptyMultiSlotBuffSelection, setBuffEffectEnabled, setBuffEffectStacks,
} from '../src/utils/panelBuffCalc.ts'
import { makePanelCtx, testAgent, testSlot } from './_effectPipelineHarness.mjs'
import { bindVueFunctions } from './_vueSetupHarness.mjs'

function environment(sourceKey = 'crisis-buff-10', sharedTarget = 'team', blockId = 'blk-a') {
  return {
    kind: 'crisis', name: '强攻型', sourceKey,
    effectBlocks: [{ id: blockId, name: '效果', effects: [
      { id: 'eff-1', stat: 'dmgBonus', value: 30, applyTarget: sharedTarget },
      { id: 'eff-2', stat: 'critRate', value: 10, applyTarget: 'self' },
      { id: 'eff-3', stat: 'atk', kind: 'stacked', valuePerStack: 100, applyTarget: 'self' },
    ] }],
  }
}

const catalog = [environment()]
const agents = ['甲', '乙'].map(id => testAgent(id))
const ctx = makePanelCtx({ agents, teamSlots: agents.map(a => testSlot(a.id)), environmentBuffs: catalog })
const [team, self, stack] = collectAllBuffEffects(ctx).map(item => item.effect)
const selection = createEmptyMultiSlotBuffSelection()
setBuffEffectEnabled(selection, 1, team.id, team.applyTarget, true, { manual: false })
setBuffEffectEnabled(selection, 1, self.id, self.applyTarget, true)
setBuffEffectEnabled(selection, 1, stack.id, stack.applyTarget, false)
setBuffEffectStacks(selection, 1, stack.id, stack.applyTarget, 0)
const expected = structuredClone(selection)
selection.team.enabledIds[self.id] = true
selection.bySlot[1].enabledIds[team.id] = true
selection.team.enabledIds['agent-0-other'] = true
const pageUrl = new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url)
const { captureSchemeEnvironmentState } = bindVueFunctions(pageUrl, ['captureSchemeEnvironmentState'], {
  envBuffMode: { value: 'crisis' }, envBuffVersion: { value: '1' }, envBuffPhaseId: { value: 'phase' },
  envBuffFrontierId: { value: '' }, envBuffNodeId: { value: '' },
  activeEnvironmentBuffs: { value: catalog }, multiSlotBuffSelection: selection, captureSchemeEnvironmentBuffChecks,
})
const checks = JSON.parse(JSON.stringify(captureSchemeEnvironmentState())).envBuffChecks
assert.deepEqual(checks.team[0].effects.map(effect => effect.id), [team.id])
assert.deepEqual(checks.bySlot[1][0].effects.map(effect => effect.id), [self.id, stack.id])
const restored = createEmptyMultiSlotBuffSelection()
assert.deepEqual(applySchemeEnvironmentBuffChecks(restored, checks, catalog), {
  applied: 3, missing: 0, cards: 2, missingCards: 0,
})
assert.deepEqual(restored, expected, '保留手动关闭、层数 0 和自动设置，忽略错误范围的残留')
for (const target of ['teammates', 'single', 'self']) {
  const current = [environment('crisis-buff-10', target)]
  const changed = createEmptyMultiSlotBuffSelection()
  const report = applySchemeEnvironmentBuffChecks(changed, checks, current)
  assert.equal(report.missing, 1)
  assert.deepEqual(changed.team.enabledIds, {})
  assert.deepEqual(changed.bySlot, expected.bySlot)
}

for (const current of [[], [environment('crisis-buff-99')], [environment('crisis-buff-10', 'team', 'other')]]) {
  const blank = createEmptyMultiSlotBuffSelection()
  const report = applySchemeEnvironmentBuffChecks(blank, checks, current)
  assert.equal(report.missing, 3)
  assert.equal(report.missingCards, current[0]?.sourceKey === catalog[0].sourceKey ? 0 : 2)
  assert.deepEqual(blank, createEmptyMultiSlotBuffSelection(), '同名同数值不能借用另一条效果的勾选')
}
assert.equal(applySchemeEnvironmentBuffChecks(restored, undefined, catalog).applied, 0)
assert.deepEqual(restored, expected)
const fields = [{ ...environment('deduction-field-版本::节点::房间::首领'), kind: 'deduction-field' }]
const field = collectAllBuffEffects({ ...ctx, environmentBuffs: fields })[0].effect
const on = createEmptyMultiSlotBuffSelection()
setBuffEffectEnabled(on, 0, field.id, field.applyTarget, true)
const again = createEmptyMultiSlotBuffSelection()
applySchemeEnvironmentBuffChecks(again, captureSchemeEnvironmentBuffChecks(on, fields), fields)
assert.deepEqual(again, on, '来源键含分隔符时完整恢复')
console.log('PASS 环境增益按实际来源和作用范围恢复，异号、同名与范围变化不混用')

const page = readFileSync(pageUrl, 'utf8')
const entryCapture = /function captureSchemeEntry\([\s\S]*?\n}\r?\n/.exec(page)?.[0]
const saveEntry = /async function saveHistoryEntry\([\s\S]*?\n}\r?\n/.exec(page)?.[0]
const overwriteEntry = /async function overwriteHistoryEntry\([\s\S]*?\n}\r?\n/.exec(page)?.[0]
assert.ok(entryCapture?.includes('...captureSchemeEnvironmentState(),') &&
  saveEntry?.includes('captureSchemeEntry(') && overwriteEntry?.includes('captureSchemeEntry('))
assert.match(page, /applySchemeEnvironmentBuffChecks\(\s*multiSlotBuffSelection,\s*entry\.envBuffChecks,\s*activeEnvironmentBuffs\.value/)
assert.ok(page.includes('const envModeCatalogLoaded =') && page.includes('envModeCatalogLoaded &&') &&
  page.includes('!envPhaseOptions.value.some((option) => option.id === entry.envBuffPhaseId)'))
assert.ok(page.includes('if (envSchemeNotice.value) return envSchemeNotice.value'))
