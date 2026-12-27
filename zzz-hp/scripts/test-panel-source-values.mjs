import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { loadVueSetupImports, mountVueSetup } from './_vueSetupHarness.mjs'
import { createEmptyAffixCounts, createEmptyExternalPanelDraft, resolveExternalPanelDraft, fillPanelStatsDefaults } from '../src/types/calculatorPanel.ts'
import { AGENT_BASE_PANEL_FIELDS, resourceRecoveryRows, normalizeAgentBasePanel, normalizeWengineAdvancedStats, createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { computeExternalPanelFromAffixes } from '../src/utils/affixPanelCalc.ts'
import { applyPanelDeltas } from '../src/utils/affixLibrary.ts'
import { applyBuffModsToPanel, panelToConvertAttrValues } from '../src/utils/panelBuffCalc.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { computePanelStages } from '../src/utils/panelBuffCalc.ts'
import { createEmptyBuffEffect, resolveConvertValueDetail } from '../src/utils/buffEffect.ts'
const base = normalizeAgentBasePanel({ impact: 120, anomalyControl: 94, energyRegen: 0 })
const calc = (agentBase, advanced, discs = []) => computeExternalPanelFromAffixes({
  agentBase, wengineBaseAtk: 0, wengineAdvanced: normalizeWengineAdvancedStats(advanced),
  driveDiscs: discs, affixCounts: createEmptyAffixCounts(),
  driveDiscSelection: { fourPieceDriveDiscId: 'none', twoPieceDriveDiscId: discs[0]?.id ?? 'none' },
  driveDiscMainStats: { slot4MainStat: 'critRate', slot5MainStat: 'penRate', slot6MainStat: 'impact' },
})
const specialBase = normalizeAgentBasePanel({ ...base, rpRegen: 200, epRegen: 150 })
assert.equal(normalizeAgentBasePanel({}).rpRegen, null)
assert.equal(normalizeAgentBasePanel({ epRegen: 0 }).epRegen, 0)
const specialExternal = calc(specialBase, { energyRegen: 60, impactPercent: 0 })
const specialFinal = applyBuffModsToPanel(specialExternal, { ...createEmptyBuffStatModifiers(), energyRegen: 20 }, { baseEnergyRegen: 0 })
assert.equal(specialFinal.energyRegen, 0)
assert.deepEqual(resourceRecoveryRows(specialBase).map(r => r.value), [200, 150])
assert.deepEqual(resourceRecoveryRows(normalizeAgentBasePanel({ rpRegen: 0 })).map(r => r.value), [0, '未知'])
assert.deepEqual(AGENT_BASE_PANEL_FIELDS.filter(f => ['rpRegen', 'epRegen'].includes(f.key)).map(f => f.key), ['rpRegen', 'epRegen'])
assert.equal(calc({ ...specialBase, energyRegen: 120 }, { impactPercent: 0, energyRegen: 60 }).energyRegen, 192)
assert.deepEqual([specialBase.rpRegen, specialBase.epRegen], [200, 150])
assert.deepEqual(specialExternal, calc(base, { energyRegen: 60, impactPercent: 0 }))
assert.ok(!('rpRegen' in panelToConvertAttrValues(specialFinal)))
assert.ok(!('epRegen' in panelToConvertAttrValues(specialFinal)))
const panel = calc(base, { impactPercent: 0 })
assert.equal(panel.impact, 141.6)
assert.equal(panel.energyRegen, 0)
const disc = { id: 'disc', twoPieceMods: { ...createEmptyBuffStatModifiers(), impactPercent: 6 } }
const equipped = calc(base, { impactPercent: 10 }, [disc])
assert.equal(equipped.impact, 160.8)
assert.ok(Math.abs(applyPanelDeltas(panel, { impact: 6 }, base).impact - 148.8) < 1e-9)
const final = applyBuffModsToPanel(equipped, { ...createEmptyBuffStatModifiers(), impactPercent: 5 }, { baseImpact: 120 })
assert.equal(final.impact, 166.8)
const convert = { kind: 'convert', convert: { from: 'impact', ratioPercent: 600, initialBase: 120 } }
const result = (p, override) => resolveConvertValueDetail(convert, panelToConvertAttrValues(p), override)
assert.equal(result(final).amount, 280.8)
const missing = calc(normalizeAgentBasePanel({}), { impactPercent: 0 })
assert.equal(missing.impact, null)
assert.equal(missing.energyRegen, null)
assert.equal(missing.anomalyControl, null)
assert.equal(calc(base, {}).impact, null)
assert.equal(calc({ ...base, impact: 0 }, { impactPercent: 0 }).impact, 0)
const bonus = { ...createEmptyBuffStatModifiers(), energyRegen: 20, anomalyControlPercent: 10, impactPercent: 8 }
const measured = { ...panel, energyRegen: 120 }
const unavailable = applyBuffModsToPanel(measured, bonus)
for (const key of ['energyRegen', 'anomalyControl', 'impact']) assert.equal(unavailable[key], null)
assert.equal(applyBuffModsToPanel(measured, bonus, { baseEnergyRegen: 0 }).energyRegen, 120)
assert.equal(applyBuffModsToPanel(measured, bonus, { baseEnergyRegen: 120 }).energyRegen, 144)
assert.equal(applyBuffModsToPanel(measured, bonus, { baseAnomalyControl: 94 }).anomalyControl, 103)
assert.equal(normalizeAgentBasePanel({ energyRegen: 1.2 }).energyRegen, 1.2)
const draft = { ...createEmptyExternalPanelDraft(), atk: 2345 }
const blank = fillPanelStatsDefaults(JSON.parse(JSON.stringify(resolveExternalPanelDraft(draft, base))))
for (const key of ['impact', 'energyRegen', 'anomalyControl']) {
  assert.equal(blank[key], null)
  assert.equal(resolveExternalPanelDraft({ ...draft, [key]: 0 }, base)[key], 0)
}
convert.convert.initialBase = -10
assert.equal(result(blank).source, 'unknown')
assert.equal(result(blank).base, null)
assert.equal(result(blank).amount, 0)
assert.equal(result(blank, 0).amount, 0)
assert.equal(result({ ...blank, impact: 0 }).amount, 60)
console.log('PASS panel values, missing sources, conversions and explicit zero')

for (const mode of ['ordinary', 'extra-team', 'extra-slot']) {
  const build = (effect) => {
    const fixture = eventFixture({ mode, damageType: 'normal', effects: [
      createEmptyBuffEffect({ id: 'boost', stat: 'impactPercent', value: 10, enabledDefault: true, applyTarget: 'team' }),
      createEmptyBuffEffect({ id: 'convert', stat: 'atk', enabledDefault: true, applyTarget: 'team', ...effect }),
    ], skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
    flow: [{ id: 'row', ownerAgentId: 'owner', skillId: 'event-skill', skillSource: 'custom', anomalyPowerAgentId: 'power', triggerAgentId: 'owner', count: 1, staggerPhase: 'normal', critMode: 'expected' }] })
    fixture.agents[0].basePanel.impact = 120
    fixture.panels.owner.impact = 150
    fixture.panelContext.attrValues = { impact: 150 }
    const stages = computePanelStages(fixture.panels.owner, fixture.panelContext)
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture))
    const hit = fixture.hits[0]
    const damage = runtime.getHitNumbers(hit).total
    const detail = runtime.getHitDetail(hit).evaluation
    assert.equal(detail.total, damage)
    assert.equal(detail.finalPanel.impact, stages.finalBreakdown.finalPanel.impact)
    assert.equal(detail.finalPanel.atk, stages.finalBreakdown.finalPanel.atk)
    return { panel: stages.finalBreakdown.finalPanel, damage }
  }
  const automatic = build({ kind: 'convert', convert: { from: 'impact', panelSource: 'final', initialBase: 120, ratioPercent: 600 } })
  const fixed = build({ kind: 'fixed', value: 252 })
  assert.equal(automatic.panel.impact, 162, mode)
  assert.equal(automatic.panel.atk, 1252, mode)
  assert.ok(automatic.damage > 0)
  assert.equal(automatic.damage, fixed.damage, mode)
  console.log('PASS impact buff and event conversion', mode)
}

{
  const url = new URL('../src/components/admin/calculator/AdminAgentBuffPanel.vue', import.meta.url)
  const imports = await loadVueSetupImports(url)
  const pinia = createPinia()
  const store = imports['@/stores/calculatorBuffs'].useCalculatorBuffStore(pinia)
  const basePanel = normalizeAgentBasePanel({ impact: 93, anomalyControl: 92, energyRegen: 0, rpRegen: 200, epRegen: 0 })
  store.agents = [{ id: 'yixuan', name: '仪玄', basePanel, supportNeeds: [], mindscapeBuffs: {} }]
  const panel = mountVueSetup(url, { imports, plugins: [pinia], expose: ['form'] })
  assert.equal(panel.vm.form.id, 'yixuan', '列表已加载时，首个角色必须同步载入表单')
  assert.deepEqual(panel.vm.form.basePanel, basePanel)
  panel.vm.form.basePanel.rpRegen = 100
  assert.equal(panel.vm.form.basePanel.energyRegen, 0)
  assert.equal(store.agents[0].basePanel.rpRegen, 200)
  panel.unmount()
}
