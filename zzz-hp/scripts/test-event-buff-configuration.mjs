import assert from 'node:assert/strict'
import test from 'node:test'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '@/utils/buffEffect'
import {
  collectAllBuffEffects, createEmptyMultiSlotBuffSelection, setBuffEffectEnabled, setBuffEffectStacks,
} from '@/utils/panelBuffCalc'
import { resolveFlow } from '@/utils/resolvedHit'
import { createBuffCalculationRuntime } from '@/utils/skillFlowCalculation'
import { ref, toRef } from 'vue'

const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const dialog = window.HTMLDialogElement.prototype
dialog.showModal ??= function () { this.open = true }
dialog.close ??= function () { this.open = false }

async function withReleaseFlow({ environmentSlot, fieldStacks, thirdMember = false }, verify) {
  const field = environmentSlot != null || fieldStacks != null
  const effect = createEmptyBuffEffect(field
    ? { id: 'field', applyTarget: 'self', stat: 'atk', value: 500, enabledDefault: false,
      ...fieldStacks && { kind: 'stacked', applySituation: 'non_stagger', valuePerStack: 100, maxStacks: 5 } }
    : { id: 'teamAttack', applyTarget: 'teammates', stat: 'atk', kind: 'stacked',
      maxStacks: 5, defaultStacks: 1, valuePerStack: 100 })
  const f = eventFixture({
    effects: field ? [] : [effect],
    agents: ['owner', 'power', ...(thirdMember ? ['other'] : [])].map(id => testAgent(id)),
    panels: { owner: makePanel({ atk: 1000, anomalyReleaseMult: 50 }), power: makePanel({ atk: 2000 }),
      ...thirdMember && { other: makePanel() } },
  })
  const environmentBuffs = field ? [{ kind: 'crisis', id: 'field', name: '场地', sourceKey: 'crisis-buff-field',
    effectBlocks: [{ id: 'attack', name: '自身攻击', effects: [effect] }] }] : []
  const items = collectAllBuffEffects({ ...f.panelContext, environmentBuffs, mainSlotIndex: field ? 0 : 1 })
  const id = items[0].effect.id
  const selection = createEmptyMultiSlotBuffSelection()
  if (field) {
    assert.equal(items[0].providerSlot, null)
    for (const slot of [0, 1]) {
      setBuffEffectEnabled(selection, slot, id, 'self', fieldStacks != null || slot === environmentSlot)
      if (fieldStacks) setBuffEffectStacks(selection, slot, id, 'self', fieldStacks[slot])
    }
  } else {
    setBuffEffectEnabled(selection, 0, id, 'teammates', true)
    setBuffEffectStacks(selection, 0, id, 'teammates', 3)
  }
  const pinia = createPinia()
  const store = useCalculatorBuffStore(pinia)
  store.customSkills = [f.skill]
  const prepared = [{ id: 'p', skillId: f.skill.id, skillSource: 'custom',
    anomalyPowerAgentId: 'power', triggerAgentId: 'owner' }]
  const flow = ['first', 'repeat'].map(id => ({
    id, skillId: f.skill.id, skillSource: 'custom', anomalyPowerAgentId: 'power', triggerAgentId: 'owner', ownerAgentId: 'owner', count: 1, staggerPhase: 'stagger',
  }))
  const slots = ref([{ prepared, flow }, { prepared: [], flow: [] }, { prepared: [], flow: [] }])
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(f, {
    contextInput: { environmentBuffs, slotBuffSelections: selection },
  }))
  let section, view, table
  const rows = () => slots.value[0].flow
  const hits = () => resolveFlow({ slots: slots.value, teamSlots: f.teamSlots, findSkill: store.findSkill }).hits
  function results() {
    return hits().map(hit => {
      const detail = runtime.getHitDetail(hit).evaluation
      const total = runtime.getHitNumbers(hit).total
      assert.equal(detail.total, total)
      return [detail.producerFinalPanel.atk, total]
    })
  }
  try {
    view = await mountCalculatorComponent('SkillFlowSection', {
      ref: value => { section = value }, slots, teamSlots: f.teamSlots, agents: f.agents, flowEditable: true,
      hits: toRef(hits), buffAnalysisRuntime: runtime, buffEffects: items, multiBuffSelection: selection,
      convertResolveInputs: (slot, override, key) => runtime.getHitBuffPreview(slot, hits().find(hit => hit.id === key), override),
      'onUpdate:slots': next => { slots.value = next },
    }, pinia)
    table = await mountCalculatorComponent('ArcadeFlowBuffTable', {
      board: toRef(() => section.flowBoard), members: f.agents, title: '流程增益', active: 0,
      startRow: 'first', startEffect: id,
    })
    async function click(button) {
      assert.ok(button && !button.disabled)
      button.click()
      await view.settle()
    }
    async function selectRange(first, last) {
      await click(table.all('.bt-scroll tbody th button')[first])
      await click(table.one('.bt-tools .arc-primary'))
      await click(table.one(`.bt-node[data-row="${last}"]`))
    }
    async function applyNumber(value) {
      if (value != null) {
        const input = table.one('.bt-settings input')
        input.value = String(value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await view.settle()
      }
      await click(table.one('.bt-settings .arc-layer-foot .arc-primary'))
    }
    await verify({ view, table, click, rows, results, id, hits, runtime, selectRange, applyNumber })
  } finally {
    table?.unmount()
    view?.unmount()
    disposePinia(pinia)
  }
}

try {
  await test('仅出招者开启环境自身攻击时，不给异放的强度提供者加攻击', () =>
    withReleaseFlow({ environmentSlot: 0 }, ({ results, runtime }) => {
      assert.equal(runtime.getGlobalPanelStages(0).finalBreakdown.finalPanel.atk, 1500)
      assert.deepEqual(results(), [[2000, 1818], [2000, 1818]])
    }))

  await test('仅强度提供者开启环境自身攻击时，流程表可关，行级弹窗可恢复', () =>
    withReleaseFlow({ environmentSlot: 1 }, async ({ view, table, click, rows, results, id, hits, runtime }) => {
      assert.deepEqual(results(), [[2500, 2272], [2500, 2272]])
      const disabled = { ...hits()[0], buffOverride: { disabledEffectIds: [id] } }
      assert.equal(runtime.getHitNumbers(disabled).total, 1818)
      const cell = table.one('.bt-node[data-row="0"]')
      assert.equal(cell.getAttribute('aria-pressed'), 'true', cell.getAttribute('aria-label'))
      await click(cell)
      assert.deepEqual(rows()[0].buffOverrides.disabledEffectIds, [id])
      assert.deepEqual(results(), [[2000, 1818], [2500, 2272]])
      assert.equal(runtime.getGlobalPanelStages(1).finalBreakdown.finalPanel.atk, 2500)
      await click(view.one('button[title^="本行增益例外"]'))
      await click(document.querySelector('.bo-check'))
      assert.deepEqual(results(), [[2500, 2272], [2500, 2272]])
      await click(document.querySelector('.bo-check'))
      await click(document.querySelector('.bo-close'))
      assert.deepEqual(results(), [[2000, 1818], [2500, 2272]])
      await click(view.one('.col-title-row--flow .chip--control'))
      await click(view.one('.fbt-cell.is-off'))
      assert.deepEqual(results(), [[2500, 2272], [2500, 2272]])
      assert.equal(rows()[1].buffOverrides, undefined)
    }))

  for (const thirdMember of [false, true]) {
    await test((thirdMember ? '三人' : '两人') + '异放继承队友攻击三层，未改确认不写行例外', () =>
      withReleaseFlow({ thirdMember }, async ({ view, table, click, rows, results, id, hits, runtime, applyNumber }) => {
        const expected = [[2300, 2091], [2300, 2091]]
        assert.deepEqual(results(), expected)
        await click(view.one('button[title^="本行增益例外"]'))
        const modal = document.querySelector('.bo-effect-control input')?.value
        await click(document.querySelector('.bo-close'))
        await click(table.one('.bt-tools .arc-primary'))
        await click(table.one('.bt-actions .arc-primary'))
        const range = table.one('.bt-settings input')?.value
        await applyNumber()
        assert.deepEqual({ modal, range, overrides: rows().map(row => row.buffOverrides), results: results() },
          { modal: '3', range: '3', overrides: [undefined, undefined], results: expected })
        await click(table.one('.bt-tools .arc-primary'))
        await click(table.one('.bt-actions .arc-primary'))
        await applyNumber(0)
        assert.equal(rows()[0].buffOverrides.stacksByEffectId[id], 0)
        assert.deepEqual(results(), [[2000, 1818], expected[1]])
        const preview = runtime.getHitBuffPreview(0, hits()[0])
        assert.equal(preview.configurationParameters[id].stacks, 0)
        assert.deepEqual(preview.effectSummaries[id].recipients.map(r => [r.slotIndex, r.status, r.amount]), [[1, 'zero', 0]])
        await click(view.one('button[title^="本行增益例外"]'))
        assert.match(document.querySelector('.bo-effect-note').textContent, /贡献为零/)
        await click(document.querySelector('.bo-inherit'))
        assert.deepEqual(results(), expected)
      }))
  }

  await test('同一出招的受益槽层数不同，实际贡献和未命中都不代替共同层数', () =>
    withReleaseFlow({ fieldStacks: [1, 3] }, async ({ view, table, rows, click, id, hits, runtime, selectRange }) => {
      const preview = runtime.getHitBuffPreview(0, hits()[0])
      assert.deepEqual([0, 1].map(slot => preview.configurationBySlot[slot][id].stacks), [1, 3])
      assert.equal(preview.configurationParameters[id], undefined)
      assert.equal(preview.effectAmounts[id], 0)
      await click(view.one('button[title^="本行增益例外"]'))
      assert.match(document.querySelector('.bo-effect-control').textContent, /参数未确定/)
      await click(document.querySelector('.bo-close'))
      await selectRange(0, 1)
      assert.equal(table.one('.bt-actions .arc-primary').disabled, true)
      assert.match(table.one('.bt-bounds').textContent, /参数未确定/)
      assert.deepEqual(rows().map(row => row.buffOverrides), [undefined, undefined])

      rows()[0].staggerPhase = 'normal'
      await view.settle()
      const hit = hits()[0]
      const active = runtime.getHitBuffPreview(0, hit)
      assert.deepEqual([0, 1].map(slot => active.configurationBySlot[slot][id].stacks), [1, 3])
      assert.equal(active.effectAmounts[id], 300)
      assert.deepEqual(active.effectSummaries[id].recipients.map(item => item.slotIndex), [1])
      assert.equal(active.configurationParameters[id], runtime.getHitConfiguration(0, hit)[id],
        '实际贡献来自强度槽，不能把它的层数当作所有受益槽的共同配置')
      await click(view.one('button[title^="本行增益例外"]'))
      assert.match(document.querySelector('.bo-effect-control').textContent, /参数未确定/)
      await click(document.querySelector('.bo-close'))
    }))

  await test('跨组区间有不同层数时不预填，取消和未改确认不写，明确设零后可恢复继承', () =>
    withReleaseFlow({ thirdMember: true }, async ({ view, table, rows, id, click, results, selectRange, applyNumber }) => {
      const expected = [[2300, 2091], [2300, 2091], [2100, 1909]]
      for (const row of rows()) row.editorGroupId = 'pair'
      rows().push({ ...rows()[0], id: 'last', editorGroupId: undefined, buffOverrides: { stacksByEffectId: { [id]: 1 } } })
      await view.settle()
      const initial = JSON.stringify(rows())
      assert.deepEqual(results(), expected)
      await selectRange(1, 2)
      await click(table.one('.bt-actions .arc-primary'))
      const input = table.one('.bt-settings input')
      assert.equal(input.value, '')
      input.value = '2'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await view.settle()
      await click(table.one('.bt-settings .arc-layer-foot button'))
      assert.equal(JSON.stringify(rows()), initial)
      await click(table.one('.bt-actions .arc-primary'))
      await applyNumber()
      assert.equal(JSON.stringify(rows()), initial)
      await selectRange(1, 2)
      await click(table.one('.bt-actions .arc-primary'))
      await applyNumber(0)
      assert.deepEqual(rows().map(row => row.buffOverrides?.stacksByEffectId?.[id]), [undefined, 0, 0])
      const edited = [expected[0], [2000, 1818], [2000, 1818]]
      assert.deepEqual(results(), edited)
      await click(view.one('.flow-group-dissolve'))
      assert.ok(rows().every(row => !row.editorGroupId))
      await click(view.all('.sf-agent-tabs button')[2])
      assert.deepEqual(results(), edited)
      await click(view.all('.sf-agent-tabs button')[0])
      await selectRange(1, 2)
      await click(table.all('.bt-actions button').find(button => button.textContent === '恢复继承'))
      assert.deepEqual(results(), [expected[0], expected[0], expected[0]])
    }))

  await test('区间调层仅改变开启的出招，保留禁用行和不适用行的开关与层数', () =>
    withReleaseFlow({ thirdMember: true }, async ({ view, table, rows, id, click, results, hits, runtime, selectRange, applyNumber }) => {
      rows()[0].buffOverrides = { stacksByEffectId: { [id]: 1 } }
      rows()[1].buffOverrides = { disabledEffectIds: [id], stacksByEffectId: { [id]: 2 } }
      rows().push({ ...rows()[0], id: 'ownerOnly', anomalyPowerAgentId: 'owner', buffOverrides: { stacksByEffectId: { [id]: 4 } } })
      await view.settle()
      const unchanged = JSON.stringify(rows().slice(1))
      assert.deepEqual(results(), [[2100, 1909], [2000, 1818], [1000, 909]])
      assert.deepEqual(table.all('.bt-node').map(cell => cell.classList[1]), ['on', 'off', 'na'])
      await selectRange(0, 2)
      assert.match(table.one('.bt-bounds').textContent, /可调层 1 步/)
      await click(table.one('.bt-actions .arc-primary'))
      assert.equal(table.one('.bt-settings input').value, '1')
      await applyNumber(3)
      assert.equal(rows()[0].buffOverrides.stacksByEffectId[id], 3)
      assert.equal(JSON.stringify(rows().slice(1)), unchanged)
      assert.deepEqual(results(), [[2300, 2091], [2000, 1818], [1000, 909]])
      const disabled = runtime.getHitBuffPreview(0, hits()[1])
      assert.equal(disabled.configurationParameters[id].stacks, 2)
      assert.equal(disabled.effectAmounts[id], 0)
      assert.equal(disabled.effectSummaries[id].recipients.length, 0)
    }))
} finally { await disposeStatsDomHarness() }
