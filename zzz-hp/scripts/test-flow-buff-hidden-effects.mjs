import assert from 'node:assert/strict'
import test from 'node:test'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { mindscapeWithEffects } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '@/utils/buffEffect'
import { resolveFlow } from '@/utils/resolvedHit'
import { createBuffCalculationRuntime } from '@/utils/skillFlowCalculation'
import { normalizeLegacyFlowSlots } from '@/utils/skillFlowVariants'
import {
  blockKeyOfCollected, collectAllBuffEffects, createEmptyMultiSlotBuffSelection,
  invalidateBuffCatalogCache, setBuffEffectEnabled,
} from '@/utils/panelBuffCalc'

const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const dialog = window.HTMLDialogElement.prototype
dialog.showModal ??= function () { this.open = true }
dialog.close ??= function () { this.open = false }

async function restoreOne(mode) {
  const pinia = createPinia()
  const store = useCalculatorBuffStore(pinia)
  const f = eventFixture({ effects: [] })
  const attack = (id, applyTarget, value) => createEmptyBuffEffect({
    id, applyTarget, stat: 'atk', kind: 'fixed', value, enabledDefault: true,
  })
  f.agents[1].mindscapeBuffs = mindscapeWithEffects([attack('teamA', 'team', 100), attack('selfB', 'self', 500)])
  invalidateBuffCatalogCache()
  const collect = mainSlotIndex => collectAllBuffEffects({ ...f.panelContext, mainSlotIndex })
  const all = collect(1)
  const [team, self] = all.map(item => item.effect.id)
  const block = blockKeyOfCollected(all[0])
  assert.equal(block, blockKeyOfCollected(all[1]))
  assert.deepEqual(collect(0).map(item => item.effect.id), [team])
  const selection = createEmptyMultiSlotBuffSelection()
  for (const { effect } of all) setBuffEffectEnabled(selection, 1, effect.id, effect.applyTarget, true)
  const row = { preparedId: 'p', ownerAgentId: 'owner', count: 1, staggerPhase: 'normal' }
  const unrelated = { disabledBlockIds: [block, 'agent-2-0-blk'], disabledEffectIds: ['other'],
    convertInputsByEffectId: { other: 24 }, stacksByEffectId: { other: 2 } }
  const slots = normalizeLegacyFlowSlots([{
    prepared: [{ id: 'p', skillId: f.skill.id, anomalyPowerAgentId: 'owner', triggerAgentId: 'owner' }],
    flow: [{ ...row, id: 'r', buffOverrides: unrelated }, { ...row, id: 'r2' }],
  }, { prepared: [], flow: [] }, { prepared: [], flow: [] }]).variants[0].slots
  store.customSkills = [f.skill]
  const resolve = slots => resolveFlow({ slots, teamSlots: f.teamSlots, findSkill: store.findSkill }).hits
  let hits = resolve(slots)
  const runtime = () => createBuffCalculationRuntime(eventRuntimeInput(f, {
    contextInput: { hits, slotBuffSelections: selection },
  }))
  let section, opened, view
  const mount = slots => mountCalculatorComponent('SkillFlowSection', {
    ref: v => { section = v }, slots, teamSlots: f.teamSlots, agents: f.agents, flowEditable: true,
    workspace: mode === 'arcade' ? { section: 'flow', flows: [], schemeId: 's', flowId: 'first', navigate() {} } : undefined,
    hits, buffEffects: collect(0), multiBuffSelection: selection,
    convertResolveInputs: (slot, override, key) => runtime().getHitBuffPreview(slot, hits.find(h => h.id === key), override),
    'onUpdate:slots': next => { view.state.slots = next }, onOpenFlowBuffs: key => { opened = key },
  }, pinia)
  const click = async node => { assert.ok(node); node.click(); await view.settle() }
  try {
    view = await mount(slots)
    if (mode === 'modal') {
      await click(view.one('button[title^="本行增益例外"]'))
      await click(document.querySelector('.bo-check'))
      await click(document.querySelector('.bo-close'))
    } else if (mode === 'table') {
      await click(view.one('.col-title-row--flow .chip--control'))
      await click(document.querySelector('.fbt-cell'))
      await click(document.querySelector('.fbt-close-btn'))
    } else {
      await click(view.one('button[title^="本行增益例外"]'))
      assert.equal(opened, 'r')
      const table = await mountCalculatorComponent('ArcadeFlowBuffTable', {
        board: section.flowBoard, members: f.agents, title: '流程增益', active: 0, startRow: opened, startEffect: team,
      })
      try { await click(table.one('.bt-node[data-row="0"][data-col="0"]')) } finally { table.unmount() }
    }
    const stored = JSON.parse(JSON.stringify(view.state.slots))
    view.unmount()
    hits = resolve(stored)
    view = await mount(stored)
    await click(view.all('input.flow-pick')[0])
    await click(view.all('input.flow-pick')[1])
    await click(view.one('.flow-group-create'))
    const select = view.one('[data-field=anomalyPowerAgentId]')
    select.value = 'power'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await view.settle()
    hits = resolve(view.state.slots)
    await view.setProps({ hits, buffEffects: all })
    const calc = runtime()
    assert.deepEqual(hits.map(hit => calc.getHitNumbers(hit).total), [954, 1182])
    const overrides = stored[0].flow[0].buffOverrides
    assert.deepEqual(overrides.disabledBlockIds, ['agent-2-0-blk'])
    assert.deepEqual(overrides.disabledEffectIds.sort(), ['other', self].sort())
    assert.equal(overrides.convertInputsByEffectId, undefined)
    assert.deepEqual(overrides.stacksByEffectId, unrelated.stacksByEffectId)
  } finally {
    view?.unmount()
    disposePinia(pinia)
  }
}

try {
  for (const mode of ['modal', 'table', 'arcade']) {
    await test('只恢复全队效果，重开并切换异常提供者后同块自身效果仍禁用 ' + mode, () => restoreOne(mode))
  }
} finally { await disposeStatsDomHarness() }
