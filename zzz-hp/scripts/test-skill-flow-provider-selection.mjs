import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { loadVueSetupImports, mountVueSetup } from './_vueSetupHarness.mjs'
import { nextTick, toRef, watch } from 'vue'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { mindscapeWithEffects } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '@/utils/buffEffect'
import { buildEffectRows } from '@/utils/buffEffectRows'
import { chooseRecipient } from '@/utils/singleBuffRecipient'
import { createEmptyAffixCounts } from '@/types/calculatorPanel'
import { buildOptimalEvalContext, evaluateAffixCounts } from '@/utils/optimalAffixAlloc'
import { getDefaultCalculatorStorage } from '@/utils/calculatorStorage'
import { hitEvalCacheDebugStats } from '@/utils/hitEvalCache'
import { resolveFlow } from '@/utils/resolvedHit'
import { createBuffCalculationRuntime } from '@/utils/skillFlowCalculation'
import {
  blockKeyOfCollected, collectAllBuffEffects, createEmptyMultiSlotBuffSelection,
  collectPanelBuffMods, invalidateBuffCatalogCache, resolveBuffSelectionForSlot,
  resolvePanelBuffSelectionForSlot, setBuffEffectEnabled, setBuffEffectStacks, toTeammateView,
} from '@/utils/panelBuffCalc'
import { enabledFlowEffectsBySlot } from '@/utils/flowBuffTable'
import { editFlowBuffRange } from '@/utils/flowBuffEditing'

const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const dialog = window.HTMLDialogElement.prototype
dialog.showModal ??= function () { this.open = true }
dialog.close ??= function () { this.open = false }

async function mountFlow(provider, effects, check, { normal = !provider, saved, mode = 'ordinary' } = {}) {
  const pinia = createPinia()
  const store = useCalculatorBuffStore(pinia)
  const f = eventFixture({
    mode, sourceSlot: provider, effects: mode === 'ordinary' ? [] : effects,
    ...(normal && { damageType: 'normal', skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } }),
  })
  if (mode === 'ordinary') f.agents[provider].mindscapeBuffs = mindscapeWithEffects(effects)
  invalidateBuffCatalogCache()
  const items = collectAllBuffEffects({ ...f.panelContext, mainSlotIndex: normal ? 0 : provider })
    .map(item => provider ? toTeammateView(item) : item)
  const selection = saved ? JSON.parse(saved) : createEmptyMultiSlotBuffSelection()
  const ids = items.map(item => item.effect.id)
  if (!saved && mode === 'ordinary') {
    setBuffEffectEnabled(selection, provider, ids[0], 'self', true)
    if (ids[1]) setBuffEffectEnabled(selection, provider, ids[1], 'self', false)
  }
  const row = { skillId: f.skill.id, skillSource: 'custom', ownerAgentId: 'owner', count: 1, staggerPhase: 'normal', editorGroupId: 'g' }
  const slots = [{
    prepared: [],
    flow: [{ ...row, id: 'r', anomalyPowerAgentId: 'power', triggerAgentId: 'owner', buffOverrides: ids[1] ? { disabledEffectIds: [...ids] } : null },
      { ...row, id: 'r#0:y', anomalyPowerAgentId: 'owner' }],
  }, { prepared: [], flow: [] }, { prepared: [], flow: [] }]
  store.customSkills = [f.skill]
  const { hits } = resolveFlow({ slots, teamSlots: f.teamSlots, findSkill: store.findSkill })
  const runtime = () => createBuffCalculationRuntime(eventRuntimeInput(f, {
    contextInput: { hits, slotBuffSelections: selection, buffSelection: resolveBuffSelectionForSlot(selection, 0, items) },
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
  const currentHits = () => resolveFlow({ slots: view.state.slots, teamSlots: f.teamSlots, findSkill: store.findSkill }).hits
  try { await check({ view, section, selection, ids, initial, hits, toggle, damage, currentHits, pinia, items }) }
  finally { view.unmount(); disposePinia(pinia) }
}

async function pickerFor({ items, selection, view }, viewSlotIndex) {
  return mountCalculatorComponent('BuffEffectPickerModal', {
    embedded: true, effects: items, multiSelection: selection, viewSlotIndex,
    teamSlots: view.state.teamSlots, agents: view.state.agents,
  })
}

async function checkRowToggles({ view, section, ids: [id], currentHits, initial, toggle }) {
  function checkDamage(first) {
    const hits = currentHits()
    assert.deepEqual(hits.map(hit => initial.getHitNumbers(hit).total), [first, 699])
    assert.deepEqual(hits.map(hit => initial.getHitDetail(hit).evaluation.total), [first, 699])
    assert.equal(initial.getGlobalPanelStages(0).finalBreakdown.finalPanel.atk, 1500)
    assert.equal(view.state.slots[0].flow[1].buffOverrides, undefined)
  }
  checkDamage(699)
  await toggle()
  checkDamage(466)
  await toggle()
  checkDamage(699)
  view.one('.col-title-row--flow .chip--control').click()
  await view.settle()
  for (const damage of [466, 699]) {
    const cell = view.one('.fbt-cell')
    assert.equal(cell.disabled, false)
    cell.click()
    await view.settle()
    checkDamage(damage)
  }
  view.one('.fbt-close-btn').click()
  await view.settle()
  const table = await mountCalculatorComponent('ArcadeFlowBuffTable', {
    board: section.flowBoard, members: [{ name: 'owner' }, { name: 'power' }],
    title: '流程增益', active: 0, startRow: 'r', startEffect: id,
  })
  try {
    for (const damage of [466, 699]) {
      table.one('.bt-node[data-row="0"][data-col="0"]').click()
      await view.settle()
      await table.setProps({ board: section.flowBoard })
      checkDamage(damage)
    }
  } finally { table.unmount() }
}

function selectionResult(f, selection, provider) {
  const id = f.items[0].effect.id
  const ctx = { ...f.panelContext, slotBuffSelections: selection }
  const buffSelection = resolvePanelBuffSelectionForSlot(ctx, 0)
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(f, {
    contextInput: { slotBuffSelections: selection, buffSelection },
  }))
  return {
    available: enabledFlowEffectsBySlot(f.items, ctx).get(0).has(id),
    manual: Boolean(resolvePanelBuffSelectionForSlot(ctx, provider).manualTouchedIds?.[id]),
    stacks: runtime.getConfigurationInputs(0, 'global').configurationParameters[id].stacks,
    directAttack: collectPanelBuffMods({ ...ctx, buffSelection }).atk,
    globalAttack: runtime.getGlobalPanelStages(0).finalBreakdown.finalPanel.atk,
    damage: runtime.getHitNumbers(f.hits[0]).total,
    detail: runtime.getHitDetail(f.hits[0]).evaluation.total,
  }
}

try {
  await test('乙的自身增益改为全队后，重开甲的流程仍能逐行关闭和恢复', async () => {
    const effect = createEmptyBuffEffect({ id: 'attack', stat: 'atk', value: 500, applyTarget: 'self', enabledDefault: true })
    let saved
    await mountFlow(1, [effect], async flow => {
      const picker = await pickerFor(flow, 1)
      const [id] = flow.ids
      try {
        picker.one('.bc-toggle').click()
        await picker.settle()
        assert.equal(flow.selection.bySlot[1].enabledIds[id], false)
        saved = JSON.stringify(flow.selection)
      } finally { picker.unmount() }
      const editor = await mountCalculatorComponent('../admin/calculator/AdminBuffEffectRow', {
        row: buildEffectRows([effect])[0], agentId: 'power',
      }, flow.pinia)
      try {
        const target = editor.one('option[value="team"]').parentElement
        target.value = 'team'
        target.dispatchEvent(new Event('change', { bubbles: true }))
        await editor.settle()
        assert.equal(effect.applyTarget, 'team')
      } finally { editor.unmount() }
    })
    const selection = JSON.parse(saved)
    const [oldId] = Object.keys(selection.bySlot[1].enabledIds)
    await mountFlow(1, [effect], async flow => {
      const [id] = flow.ids
      assert.notEqual(id, oldId)
      const picker = await pickerFor(flow, 0)
      try {
        assert.equal(picker.one('.bc-toggle').getAttribute('aria-checked'), 'true')
        await checkRowToggles(flow)
        assert.deepEqual(flow.selection, selection)
        setBuffEffectEnabled(flow.view.state.multiBuffSelection, 1, oldId, 'self', true)
        picker.one('.bc-toggle').click()
        await picker.settle()
        assert.equal(flow.selection.team.enabledIds[id], false)
        assert.equal(flow.selection.bySlot[1].enabledIds[oldId], true)
        assert.equal(flow.section.flowBoard.states['r|' + id], 'na')
        assert.equal(editFlowBuffRange(flow.section.flowBoard, ['r'], id, 'on').size, 0)
        assert.equal(flow.damage(flow.view.state.slots[0].flow[0]), 466)
      } finally { picker.unmount() }
    }, { normal: true, saved: JSON.stringify(selection) })
  })

  await test('乙提供的全队额外 Buff 直接参与，行级例外不改全局选择', async () => {
    const effect = createEmptyBuffEffect({ id: 'extraAttack', stat: 'atk', value: 500 })
    await mountFlow(1, [effect], async flow => {
      await checkRowToggles(flow)
      assert.deepEqual(flow.selection, createEmptyMultiSlotBuffSelection())
    }, { normal: true, mode: 'extra-team' })
  })

  for (const bangbooCase of [false, true]) await test(bangbooCase
    ? '更换邦布和精炼后，旧邦布的行级禁用不串给新效果'
    : '计算页重开草稿后直接使用当前全队增益，行级例外与详情可往返', async () => {
    globalThis.indexedDB = new IDBFactory()
    const storage = getDefaultCalculatorStorage()
    const f = eventFixture({
      effects: [createEmptyBuffEffect({ id: 'attack', stat: 'atk', value: 500, applyTarget: 'team' })],
      sourceSlot: 1, damageType: 'normal', skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
    })
    const id = f.items[0].effect.id
    const selection = createEmptyMultiSlotBuffSelection()
    setBuffEffectEnabled(selection, 1, id, 'self', false)
    setBuffEffectEnabled(selection, 0, id, 'team', true)
    const draft = {
      customSkills:[f.skill], loadedSchemeId: '', savedAt: 1, teamSlots: f.teamSlots, activeSlot: 0,
      selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'optimal', multiSlotBuffSelection: selection,
      slotPanels: Object.fromEntries(Object.entries(f.panels).map(([key, panel]) => [key, { active: 'imported', importedPanel: panel }])),
      panelState: {enemyInput: f.context.enemyInput}, preparation: [[]],
      slots: [{
        flow: ['first', 'next'].map(id => ({ id, ownerAgentId: 'owner', skillId: f.skill.id, skillSource: 'custom', count: 1, staggerPhase: 'normal' })) }],
    }
    if (bangbooCase) {
      draft.selectedBangbooId = 'one'
    }
    await storage.saveWorkingDraftV4({ draft, expectedDraftRevision: 0 })
    storage.close()
    const url = new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url)
    const imports = await loadVueSetupImports(url)
    for (const [api, name] of [['crisisAssault', 'fetchCrisisAssaultPhases'], ['defense', 'fetchDefenseSeasons'], ['deduction', 'fetchDeductionPhases']]) {
      const key = '@/api/' + api
      imports[key] = { ...imports[key], [name]: async () => [] }
    }
    const pinia = createPinia()
    const catalog = useCalculatorBuffStore(pinia)
    catalog.agents = f.agents
    catalog.skillTargetCatalogReady = true
    if (bangbooCase) {
      const attack = id => createEmptyBuffEffect({ id, stat: 'atk', value: 100, applyTarget: 'team', enabledDefault: true })
      catalog.bangboos = ['one', 'two'].map(id => ({ id, name: id, effects: [attack(id)],
        refinementEffects: [[], [attack(id + '-second')]] }))
    }
    catalog.loaded = true
    try {
      for (const [before, after] of bangbooCase ? [[699, 699]] : [[699, 466], [466, 699]]) {
        const parent = mountVueSetup(url, {
          imports, plugins: [pinia], expose: ['hits', 'teamSlots', 'schemeSlots', 'enemyInput', 'comparisonRestoring',
            'panelCalcSectionRef', 'draftReadFailed', 'draftSaveWarning', 'waitForDraftWrites', 'multiSlotBuffSelection', 'buffEnabledCount',
            'collectedEffectsForFlowTable', 'buffConvertResolveInputsForSlot', 'configurationCalculationRuntime',
            'flowCalculationRuntime', 'resolveFlowCalculationDetail', 'selectedBangbooId', 'bangbooRefine'],
        })
        const page = parent.vm
        let panel
        page.panelCalcSectionRef = {
          beginRestore() {}, endRestore() {},
          loadSnapshot(snapshot) { panel = snapshot },
          getExternalPanelSnapshot: () => panel?.externalPanel ?? {},
        }
        let view
        try {
          await new Promise(resolve => {
            const stop = watch(() => page.draftReadFailed || (page.hits.length && !page.comparisonRestoring), ready => {
              if (ready) { stop(); resolve() }
            })
          })
          await nextTick()
          assert.equal(page.draftReadFailed, false, page.draftSaveWarning)
          assert.equal(page.enemyInput.level, f.context.enemyInput.level)
          view = await mountCalculatorComponent('SkillFlowSection', {
            agents: f.agents, teamSlots: page.teamSlots, slots: toRef(() => page.schemeSlots),
            hits: toRef(() => page.hits), buffEffects: toRef(() => page.collectedEffectsForFlowTable),
            multiBuffSelection: page.multiSlotBuffSelection, convertResolveInputs: page.buffConvertResolveInputsForSlot,
            flowEditable: true, 'onUpdate:slots': slots => { page.schemeSlots = slots },
          }, pinia)
          function check(first) {
            assert.equal(page.buffEnabledCount, 1)
            assert.deepEqual(page.multiSlotBuffSelection, selection)
            const config = page.configurationCalculationRuntime
            assert.deepEqual([0, 1].map(index => config.getGlobalPanelStages(index).finalBreakdown.finalPanel.atk), [1500, 2500])
            assert.deepEqual(page.hits.map(hit => page.flowCalculationRuntime.getHitNumbers(hit).total), [first, 699])
            assert.deepEqual(page.hits.map(hit => page.resolveFlowCalculationDetail(hit.id).evaluation.total), [first, 699])
            const { misses } = hitEvalCacheDebugStats()
            const preview = page.buffConvertResolveInputsForSlot(0, undefined, 'first')
            assert.equal(preview.effectAmounts[id], first === 699 ? 500 : 0)
            assert.equal(hitEvalCacheDebugStats().misses, misses)
          }
          if (bangbooCase) {
            view.one('.col-title-row--flow .chip--control').click()
            await view.settle()
            const [firstBangboo] = page.collectedEffectsForFlowTable.filter(e => blockKeyOfCollected(e) === 'bangboo')
            const index = page.collectedEffectsForFlowTable.indexOf(firstBangboo)
            view.all('.fbt-cell')[index].click()
            await view.settle()
            const edited = page.schemeSlots[0].flow[0]
            assert.deepEqual(edited.buffOverrides.disabledEffectIds, [firstBangboo.effect.id])
            assert.equal(page.flowCalculationRuntime.getHitNumbers(page.hits[0]).total, 699)
            assert.ok(page.flowCalculationRuntime.getHitNumbers(page.hits[1]).total > 699)
            page.selectedBangbooId = 'two'
            page.bangbooRefine = 2
            await view.settle()
            const other = page.collectedEffectsForFlowTable.filter(e => blockKeyOfCollected(e) === 'bangboo')
            assert.equal(other.length, 2)
            for (const item of other) assert.ok(!edited.buffOverrides.disabledEffectIds.includes(item.effect.id), item.effect.id)
            assert.equal(page.flowCalculationRuntime.getHitNumbers(page.hits[0]).total,
              page.flowCalculationRuntime.getHitNumbers(page.hits[1]).total)
            assert.ok(page.flowCalculationRuntime.getHitNumbers(page.hits[1]).total > 699)
            continue
          }
          check(before)
          view.one('.col-title-row--flow .chip--control').click()
          await view.settle()
          view.one('.fbt-cell').click()
          await view.settle()
          check(after)
        } finally {
          view?.unmount()
          parent.unmount()
          await page.waitForDraftWrites()
          storage.close()
        }
      }
    } finally { disposePinia(pinia) }
  })

  for (const [target, current, old, manual = false] of [
    ['team', false, true, true], ['team', true, true], ['team', undefined, false],
    ['self', false, true], ['self', true, false, true], ['self', undefined, false],
    ['teammates', true, false], ['single', true, false],
  ]) {
    await test(`${target} 当前开关 ${current ?? '缺省'}，旧开关 ${old} 与旧层数、手动标记不参与`, () => {
      const provider = target === 'teammates' ? 1 : 0
      const f = eventFixture({
        effects: [createEmptyBuffEffect({
          id: 'stackAttack', applyTarget: target, enabledDefault: true,
          stat: 'atk', kind: 'stacked', maxStacks: 5, defaultStacks: 2, valuePerStack: 100,
        })],
        sourceSlot: provider, damageType: 'normal', skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
      })
      const { effect } = f.items[0]
      const clean = createEmptyMultiSlotBuffSelection()
      if (target === 'single') chooseRecipient(clean.team, effect, f.teamSlots, provider, 0)
      if (current != null) {
        setBuffEffectEnabled(clean, provider, effect.id, target, current, { manual })
        setBuffEffectStacks(clean, provider, effect.id, target, 3)
      }
      const restored = structuredClone(clean)
      const oldTarget = target === 'self' ? 'team' : 'self'
      setBuffEffectEnabled(restored, provider, effect.id, oldTarget, old, { manual: !manual })
      setBuffEffectStacks(restored, provider, effect.id, oldTarget, 5)
      const baseline = selectionResult(f, clean, provider)
      const [directAttack, damage] = current === false ? [0, 932] : current == null ? [200, 1118] : [300, 1211]
      assert.deepEqual(baseline, {
        available: current ?? true, manual, stacks: current == null ? 2 : 3,
        directAttack, globalAttack: 1000 + directAttack, damage, detail: damage,
      })
      assert.deepEqual(selectionResult(f, restored, provider), baseline)
    })
  }

  await test('异放强度提供者修改自身层数后，连续词条试算不复用上次结果', () => {
    const effect = createEmptyBuffEffect({ id: 'powerStack', applyTarget: 'self', stat: 'atk',
      kind: 'stacked', valuePerStack: 100, maxStacks: 5 })
    const f = eventFixture({ effects: [effect], sourceSlot: 1 })
    const [item] = collectAllBuffEffects({ ...f.panelContext, mainSlotIndex: 1 })
    const selection = createEmptyMultiSlotBuffSelection()
    setBuffEffectEnabled(selection, 1, item.effect.id, 'self', true)
    for (const stacks of [5, 0, 5]) {
      setBuffEffectStacks(selection, 1, item.effect.id, 'self', stacks)
      const input = eventRuntimeInput(f, { contextInput: { slotBuffSelections: selection } })
      const runtime = createBuffCalculationRuntime(input)
      const context = buildOptimalEvalContext(input.contextInput)
      const expected = stacks ? 2272 : 1818
      assert.equal(runtime.getHitNumbers(f.hits[0]).total, expected)
      assert.equal(evaluateAffixCounts(context, createEmptyAffixCounts()).eventLines[0].total, expected)
    }
  })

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

  await test('多条禁用只恢复选中的一项，全局重新启用同块其他项时保留行例外', async () => {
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
