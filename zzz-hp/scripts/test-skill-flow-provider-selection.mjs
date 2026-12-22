import assert from 'node:assert/strict'
import test from 'node:test'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { mindscapeWithEffects } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '@/utils/buffEffect'
import { resolveFlow } from '@/utils/resolvedHit'
import { createBuffCalculationRuntime } from '@/utils/skillFlowCalculation'
import {
  blockKeyOfCollected, collectAllBuffEffects, createEmptyMultiSlotBuffSelection,
  invalidateBuffCatalogCache, resolveBuffSelectionForSlot, setBuffEffectEnabled, toTeammateView,
} from '@/utils/panelBuffCalc'
import { editFlowBuffRange } from '@/utils/flowBuffEditing'

const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const dialog = window.HTMLDialogElement.prototype
dialog.showModal ??= function () { this.open = true }
dialog.close ??= function () { this.open = false }

async function mountFlow(provider, effects, check) {
  const pinia = createPinia()
  const store = useCalculatorBuffStore(pinia)
  const f = eventFixture(provider ? { effects: [] } : {
    effects: [], damageType: 'normal', skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
  })
  f.agents[provider].mindscapeBuffs = mindscapeWithEffects(effects)
  invalidateBuffCatalogCache()
  const items = collectAllBuffEffects({ ...f.panelContext, mainSlotIndex: provider })
    .map(item => provider ? toTeammateView(item) : item)
  const selection = createEmptyMultiSlotBuffSelection()
  const ids = items.map(item => item.effect.id)
  setBuffEffectEnabled(selection, provider, ids[0], 'self', true)
  if (ids[1]) setBuffEffectEnabled(selection, provider, ids[1], 'self', false)
  const row = { preparedId: 'p', ownerAgentId: 'owner', count: 1, staggerPhase: 'normal', editorGroupId: 'g' }
  const slots = [{
    prepared: [{ id: 'p', skillId: f.skill.id, anomalyPowerAgentId: 'power', triggerAgentId: 'owner' }],
    flow: [{ ...row, id: 'r', buffOverrides: ids[1] ? { disabledBlockIds: [blockKeyOfCollected(items[0])] } : null },
      { ...row, id: 'r#0:y', anomalyPowerAgentId: 'owner' }],
  }, { prepared: [], flow: [] }, { prepared: [], flow: [] }]
  store.customSkills = [f.skill]
  const { hits } = resolveFlow({ slots, teamSlots: f.teamSlots, findSkill: store.findSkill })
  const runtime = () => createBuffCalculationRuntime(eventRuntimeInput(f, {
    contextInput: { hits, slotBuffSelections: selection, buffSelection: resolveBuffSelectionForSlot(selection, 0) },
  }))
  const initial = runtime()
  let section
  const view = await mountCalculatorComponent('SkillFlowSection', {
    ref: value => { section = value }, slots, teamSlots: f.teamSlots, agents: f.agents, flowEditable: true,
    hits, buffEffects: items, multiBuffSelection: selection,
    convertResolveInputs: (slot, override, key) => initial.getHitBuffPreview(slot, hits.find(h => h.id === key), override),
    'onUpdate:slots': next => { view.state.slots = next },
  }, pinia)
  async function toggle() {
    view.all('button[title^="本行增益例外"]')[0].click()
    await view.settle()
    const boxes = document.querySelectorAll('.bo-check')
    assert.equal(boxes.length, 1)
    boxes[0].click()
    await view.settle()
    document.querySelector('.bo-close').click()
    await view.settle()
    return view.state.slots[0].flow[0]
  }
  const damage = entry => runtime().getHitNumbers({ ...hits[0], buffOverride: entry.buffOverrides })?.total
  try { await check({ view, section, selection, ids, initial, hits, toggle, damage }) }
  finally { view.unmount(); disposePinia(pinia) }
}

try {
  await test('异放按提供者自身的勾选状态编辑，另一行不受影响', async () => {
    const effect = createEmptyBuffEffect({ id: 'powerAttack', applyTarget: 'self',
      stat: 'atk', kind: 'fixed', value: 500, enabledDefault: false })
    await mountFlow(1, [effect], async ({ view, section, ids: [id], initial, hits, toggle, damage }) => {
      assert.equal(initial.getHitNumbers(hits[0]).total, 1136)
      assert.equal(initial.getHitNumbers(hits[1]).total, 454)
      assert.equal(section.flowBoard.states['r|' + id], 'on')
      assert.equal(section.flowBoard.states['r#0:y|' + id], 'na')
      assert.equal(section.flowBoard.enabled.has(id), true)
      const table = await mountCalculatorComponent('ArcadeFlowBuffTable', { board: section.flowBoard,
        members: [{ name: 'owner' }, { name: 'power' }], title: '流程增益', active: 0, startRow: 'r', startEffect: id })
      try {
        table.one('.bt-node[data-row="0"][data-col="0"]').click()
        await view.settle()
        assert.equal(damage(view.state.slots[0].flow[0]), 909)
        assert.equal(view.state.slots[0].flow[1].buffOverrides, undefined)
      } finally { table.unmount() }
      assert.equal(damage(await toggle()), 1136)
    })
  })

  await test('旧块禁用只恢复选中的一项，全局重新启用同块其他项时保留行例外', async () => {
    const effects = ['atk', 'dmgBonus'].map(stat => createEmptyBuffEffect({
      id: stat, stat, applyTarget: 'self', kind: 'fixed', value: 100, enabledDefault: true,
    }))
    await mountFlow(0, effects, async ({ section, ids: [a,b], toggle, selection, damage }) => {
      const table = editFlowBuffRange(section.flowBoard, ['r'], a, 'on').get('r')
      const modal = await toggle()
      setBuffEffectEnabled(selection, 0, b, 'self', true)
      assert.equal(damage(table), 512)
      assert.equal(damage(modal), 512)
      assert.deepEqual(modal.buffOverrides.disabledEffectIds, [b])
    })
  })
} finally { await disposeStatsDomHarness() }
