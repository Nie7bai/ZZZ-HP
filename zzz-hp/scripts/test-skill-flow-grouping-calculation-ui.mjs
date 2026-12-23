import assert from 'node:assert/strict'
import test from 'node:test'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { loadVueSetupImports, mountVueSetup } from './_vueSetupHarness.mjs'

const { createMemoryHistory, createRouter } = await import('vue-router')
const { nextTick, toRef } = await import('vue')
const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const { resolveFlow, flowReferenceProblem } = await import('@/utils/resolvedHit')
const { eventFixture, eventRuntimeInput } = await import('./_eventElementHarness.mjs')
const { createEmptyBuffEffect } = await import('@/utils/buffEffect')
const { createBuffCalculationRuntime } = await import('@/utils/skillFlowCalculation')
globalThis.history = window.history
const prototype = window.HTMLDialogElement.prototype
prototype.showModal ??= function () { this.open = true }
prototype.close ??= function () { this.open = false }
const pinia = createPinia()
const store = useCalculatorBuffStore(pinia)
const skill = { id: 's', agentId: 'owner', name: '起手', source: 'preset',
  damageType: 'normal', skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 100 }
store.presetSkills = [skill]
const workspace = { section: 'flow', flows: [], schemeId: 'scheme', flowId: 'first', navigate() {} }
const teamSlots = [{ agentId: 'owner' }, { agentId: '' }, { agentId: '' }]
const row = { id: 'r', preparedId: 'p', ownerAgentId: 'owner', count: 1, staggerPhase: 'normal', editorGroupId: 'g' }
function flowProps(flow, hitDamages) {
  const slots = [
    { prepared: [{ id: 'p', skillId: 's', skillSource: 'preset' }, { id: 'bad', skillId: 'lost', skillSource: 'preset' }], flow },
    { prepared: [], flow: [] }, { prepared: [], flow: [] },
  ]
  const options = { slots, teamSlots, findSkill: store.findSkill }
  const resolved = resolveFlow(options)
  return { slots, hits: resolved.hits, hitDamages, resolveFlowProblem: () => flowReferenceProblem(options, resolved) }
}

async function verifyPageResults(sectionName) {
  const url = name => new URL(`../src/components/calculator/${name}.vue`, import.meta.url)
  const imports = await loadVueSetupImports(url('DamageCalcPage'))
  for (const [module, name] of [['crisisAssault', 'fetchCrisisAssaultPhases'], ['defense', 'fetchDefenseSeasons'], ['deduction', 'fetchDeductionPhases']]) {
    const key = '@/api/' + module
    imports[key] = { ...imports[key], [name]: async () => [] }
  }
  const f = eventFixture({ damageType: 'normal', effects: [], skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
  const pagePinia = createPinia()
  const catalog = useCalculatorBuffStore(pagePinia)
  catalog.agents = f.agents
  catalog.customSkills = [f.skill]
  catalog.loaded = true
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
  await router.push('/?mode=sweep')
  const parent = mountVueSetup(url('DamageCalcPage'), {
    imports, plugins: [pagePinia], expose: ['teamSlots', 'slotPanels', 'schemeSlots', 'panelCalcMode', 'enemyInput', 'hits',
      'flowCalculationRuntime', 'hitDamages', 'hitCalcResults', 'updateFlowResults', 'resolveFlowCalculationDetail'],
  })
  const page = parent.vm
  let child, flowView
  try {
    await nextTick()
    page.panelCalcMode = sectionName === 'PanelCalcSection' ? 'panel' : 'optimal'
    page.enemyInput = f.context.enemyInput
    f.teamSlots.forEach((slot, index) => Object.assign(page.teamSlots[index], slot))
    for (const [id, panel] of Object.entries(f.panels)) page.slotPanels[id] = { active: 'imported', importedPanel: panel }
    // 像模板一样直接读父页面，避免测试工具的 setProps 把结果再次写进深层 reactive。
    flowView = await mountCalculatorComponent('SkillFlowSection', {
      workspace, agents: f.agents, teamSlots: page.teamSlots, flowEditable: true,
      slots: toRef(() => page.schemeSlots), hits: toRef(() => page.hits),
      hitDamages: toRef(() => page.hitDamages), hitCalcResults: toRef(() => page.hitCalcResults),
      resolveCalculationDetail: page.resolveFlowCalculationDetail,
    }, pagePinia)
    let batch, ordinary
    child = mountVueSetup(url(sectionName), {
      imports: await loadVueSetupImports(url(sectionName)), plugins: [pagePinia, router],
      props: {
        agents: f.agents, teamSlots: page.teamSlots, slotPanels: page.slotPanels, activeSlotPanels: f.panels,
        wengines: [], driveDiscs: [], bangboos: [], selectedBangbooId: 'none', bangbooRefine: 1,
        editedSlotIndex: 0, calcMode: 'panel', active: true, enemyInput: page.enemyInput,
        hits: toRef(() => page.hits), flowCalculationRuntime: toRef(() => page.flowCalculationRuntime),
        'onUpdate:hitDamages': value => { page.hitDamages = value },
        'onUpdate:hitCalcResults': value => { page.updateFlowResults(value); batch.resolve() },
      },
    })
    for (const id of ['ordinary', 'hasOwnProperty', '__proto__', 'constructor', '__v_raw']) {
      batch = Promise.withResolvers()
      page.schemeSlots = [{ prepared: [{ id: 'p', skillId: f.skill.id, skillSource: 'custom' }],
        flow: [{ ...row, id }, { ...row, id: 'other' }] }]
      await batch.promise
      await flowView.settle()
      const keys = [id, 'other']
      const observed = {
        total: flowView.one('.af-team-total strong').textContent,
        damages: keys.map(key => page.hitDamages[key]),
        results: keys.map(key => page.hitCalcResults[key]?.directDamageExpected),
        details: keys.map(key => page.resolveFlowCalculationDetail(key)?.evaluation.total),
      }
      if (id === 'ordinary') {
        assert.deepEqual(observed, { total: '932', damages: [466, 466], results: [466, 466], details: [466, 466] })
        ordinary = observed
      } else assert.deepEqual(observed, ordinary, id)
    }
    batch = Promise.withResolvers()
    const flow = page.schemeSlots[0].flow
    for (const entry of flow) delete entry.editorGroupId
    flow[0].staggerPhase = 'stagger'
    await batch.promise
    await flowView.settle()
    assert.equal(flowView.one('.af-team-total strong').textContent, '1,398')
    for (const [index, expected] of [932, 466].entries()) {
      flowView.all('.af-sequence .af-name')[index].click()
      await flowView.settle()
      assert.equal(flowView.one('.zone-summary-formula strong').textContent, String(expected))
      flowView.one('[aria-label="关闭详情"]').click()
      await flowView.settle()
    }
  } finally {
    flowView?.unmount()
    child?.unmount()
    parent.unmount()
    disposePinia(pagePinia)
  }
}
let view, section
try {
  for (const name of ['PanelCalcSection', 'OptimalAffixAllocSection']) {
    await test(name + ' 上报两张表，父页面重新计算后仍按原行号显示伤害和详情', { timeout: 30000 }, () => verifyPageResults(name))
  }
  view = await mountCalculatorComponent('SkillFlowSection', {
    ref: instance => { section = instance },
    workspace, teamSlots, agents: [{ id: 'owner', name: '甲' }], flowEditable: true,
    ...flowProps([row], { r: 0 }),
    'onUpdate:slots': slots => { view.state.slots = slots },
  }, pinia)
  const total = () => view.one('.af-team-total strong').textContent
  assert.equal(total(), '0')
  for (const [preparedId, reason] of [['bad', /lost/], ['absent', /准备项.*absent.*不存在/]]) {
    await view.setProps(flowProps([row, { ...row, id: 'broken', preparedId }], { r: 1234 }))
    assert.equal(total(), '—', '不能将健康行 1234 当作残缺流程总伤')
    assert.match(view.one('[role="alert"]').textContent, reason)
    await view.setProps({ workspace: { ...workspace, section: 'stat' } })
    assert.doesNotMatch(view.text(), /记录当前/)
    assert.match(view.text(), reason)
    await view.setProps({ workspace })
  }
  console.log('PASS K8 合法零伤，缺准备项或招式时流程与统计明确阻断')
  for (const mode of ['ordinary','extra-team']) {
    const f = eventFixture({ mode, damageType: 'normal', effects: [createEmptyBuffEffect({
      id: 'stack', stat: 'atk', kind: 'stacked', maxStacks: 5, defaultStacks: 1, valuePerStack: 50, enabledDefault: true,
    }), ...['single', 'range'].map(id => createEmptyBuffEffect({ id, stat: 'dmgBonus', value: 20, enabledDefault: true }))] })
    const effectId = f.items.find(item => item.effect.id.endsWith('stack')).effect.id
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(f))
    const convertResolveInputs = (slot, override, key) => runtime.getHitBuffPreview(slot,
      view.state.hits.find(hit => hit.id === key), override)
    await view.setProps({ workspace: undefined, buffEffects: f.items, convertResolveInputs, buffAnalysisRuntime: runtime,
      ...flowProps([{ ...row }, { ...row, id: 'r#0:s' }, { ...row, id: 'A3', editorGroupId: undefined }], { r: 10, 'r#0:s': 20, A3: 10 }) })
    const buttons = view.all('button[title^="本行增益例外"]')
    assert.equal(buttons.length, 3)
    buttons[0].click()
    await view.settle()
    const plus = [...document.querySelectorAll('.bo-effect-control button')].at(-1)
    assert.ok(plus && !plus.disabled)
    plus.click()
    await view.settle()
    const flow = view.state.slots[0].flow
    assert.equal(flow[0].buffOverrides.stacksByEffectId[effectId], 2)
    assert.equal(flow[1].buffOverrides, undefined)
    assert.equal(flow[2].buffOverrides, undefined)
    assert.equal(flow[0].editorGroupId, 'g')
    assert.equal(resolveFlow({ slots: view.state.slots, teamSlots, findSkill: store.findSkill }).hits[0].buffOverride.stacksByEffectId[effectId], 2)
    document.querySelector('.bo-close').click()
    await view.settle()
    const table = await mountCalculatorComponent('ArcadeFlowBuffTable', {
      board: section.flowBoard, members: [{ name: '甲' }], title: '出招', active: 0, startRow: 'r#0:s',
      startEffect: f.items.find(item => item.effect.id.endsWith('single')).effect.id,
    })
    try {
      const column = suffix => section.flowBoard.columns.findIndex(col => col.key.endsWith(suffix))
      const cell = (i, suffix) => table.one(`.bt-node[data-row="${i}"][data-col="${column(suffix)}"]`)
      const click = async node => {
        assert.ok(node && !node.disabled)
        node.click()
        await view.settle()
        await table.setProps({ board: section.flowBoard })
      }
      assert.equal(cell(1, 'single').classList.contains('current'), true)
      await click(cell(1, 'single'))
      assert.equal(cell(1, 'single').getAttribute('aria-pressed'), 'false')
      await click(table.one('.bt-tools .arc-primary'))
      await click(cell(2, 'range'))
      assert.equal(table.all('td.selected').length, 2)
      await click(table.all('.bt-actions button').find(button => button.textContent === '区间关闭'))
      const edited = view.state.slots[0].flow
      const disabled = id => section.flowBoard.columns[column(id)].key
      assert.deepEqual(edited.map(item => item.buffOverrides.disabledEffectIds),
        [[], [disabled('single'), disabled('range')], [disabled('range')]])
      assert.equal(edited[0].buffOverrides.stacksByEffectId[effectId], 2)
      assert.deepEqual(edited.map(item => item.editorGroupId), ['g', 'g', undefined])
      const hits = resolveFlow({ slots: view.state.slots, teamSlots, findSkill: store.findSkill }).hits
      assert.deepEqual(hits.map(hit => hit.buffOverride), edited.map(item => item.buffOverrides))
      assert.deepEqual([0,1,2].map(i => cell(i, 'range').getAttribute('aria-pressed')), ['true','false','false'])
    } finally {
      table.unmount()
    }
    console.log('PASS K7 行级弹窗、单格禁用、跨组区间写回和实际命中', mode)
  }
  const dual = { ...skill, id: 'dual', name: '异放', damageType: 'anomalyRelease' }
  store.presetSkills = [skill, dual]
  const agents = ['owner', 'power', 'trigger'].map(id => ({ id, name: id }))
  const defaults = { id: 'p', skillId: dual.id, skillSource: dual.source, alias: '甲出招', anomalyPowerAgentId: 'owner', triggerAgentId: 'owner' }
  const prepared = [defaults, { ...defaults, id: 'q', alias: '乙出招', triggerAgentId: 'power' }]
  const entries = [{ ...row, buffOverrides: { disabledEffectIds: ['untouched'] } },
    { ...row, id: 'r#0:s', preparedId: 'q' }, { ...row, id: 'W', editorGroupId: undefined }]
  const options = { slots: [{ prepared, flow: entries }, { prepared: [], flow: [] }, { prepared: [], flow: [] }],
    teamSlots: agents.map(agent => ({ agentId: agent.id })), findSkill: store.findSkill }
  await view.setProps({ workspace, agents, teamSlots: options.teamSlots, slots: options.slots, buffEffects: [],
    hits: resolveFlow(options).hits, hitDamages: { r: 0, 'r#0:s': 20, W: 10 }, resolveFlowProblem: () => '' })
  await view.settle()
  const names = view.all('.af-sequence .af-name')
  assert.deepEqual(names.map(element => element.querySelector('.sf-name').textContent.trim()), ['甲出招', '乙出招', '甲出招'])
  names[0].click()
  await view.settle()
  const selects = view.all('.af-mask[open] .agent-row select')
  assert.equal(selects.length, 2)
  async function setActor(index, value) {
    selects[index].value = value
    selects[index].dispatchEvent(new Event('change', { bubbles: true }))
    await view.settle()
  }
  const actualActors = () => resolveFlow({ ...options, slots: view.state.slots }).hits
    .map(hit => [hit.anomalyPowerAgentId, hit.triggerAgentId])
  assert.deepEqual(selects.map(select => select.value), ['', ''])
  await setActor(0, 'power')
  await setActor(1, 'trigger')
  assert.deepEqual(actualActors(), [['power','trigger'], ['owner','power'], ['owner','owner']])
  await setActor(0, '')
  await setActor(1, '')
  assert.deepEqual(actualActors(), [['owner','owner'], ['owner','power'], ['owner','owner']])
  assert.deepEqual(view.state.slots[0].flow[0], { ...row, buffOverrides: { disabledEffectIds: ['untouched'] } })
  assert.deepEqual(view.state.slots[0].prepared[0], { id: 'p', skillId: 'dual', skillSource: 'preset', alias: '甲出招',
    anomalyPowerAgentId: 'owner', triggerAgentId: 'owner' })
  console.log('PASS K2/K7 详情按行修改与清除代理人，准备别名、共享默认和例外独立')
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
