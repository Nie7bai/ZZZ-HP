import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { buildSkillFlowPageSignature, resolveSkillFlowPanelSource } from '../src/utils/skillFlowPanelSource.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

globalThis.indexedDB = new IDBFactory()
globalThis.history = window.history
globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} }
const pinia = createPinia()
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
await router.push('/')
const f = eventFixture({ damageType: 'normal', effects: [], skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
const owner = f.teamSlots[0].agentId
let source, display, view, options, displays, reported
async function click(selector, label) {
  const el = label ? [...document.querySelectorAll(selector)].find(b => b.textContent.trim() === label)
    : document.querySelector(selector)
  assert.ok(el, label || selector)
  el.click()
  await view.settle()
}
async function solve() {
  await click('.solve-primary')
  const end = Date.now() + 30000
  while (!view.one('.overview') && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(view.one('.overview'), view.text().slice(-180))
  await view.settle()
}
const tab = label => click('.analysis-tabs button', label)
const stale = () => view.text().includes('此结果已过期')
try {
  const props = {
    agents: f.agents, teamSlots: f.teamSlots, wengines: [], driveDiscs: [], bangboos: [],
    selectedBangbooId: 'none', bangbooRefine: 1, activeSlotPanels: f.panels,
    slotPanels: { [owner]: { active: 'imported', importedPanel: f.panels[owner] } },
    extraGains: f.extraGains, enemyInput: f.context.enemyInput, editedSlotIndex: 0, staggerPhase: 'normal',
    damageKind: 'direct', active: true, hits: f.hits, environmentBuffs: [],
    'onUpdate:panelSourceOptions': value => { options = value; source = value.allocation },
    'onUpdate:displayPanelSources': value => { displays = value; display = value.allocation },
    'onUpdate:hitDamages': value => { reported = value },
  }
  view = await mountCalculatorComponent('OptimalAffixAllocSection', props, app => { app.use(pinia); app.use(router) })
  const signature = buildSkillFlowPageSignature({
    ...props, mainSlotIndex: 0, environmentBuffIds: [], agentElements: f.agents.map(agent => [agent.id, agent.element]),
  })
  const resolveSource = (mode, currentSignature = signature) =>
    resolveSkillFlowPanelSource({ mode, options, currentSignature })
  function expectUnavailable(mode, reason) {
    const selected = resolveSource(mode)
    assert.equal(selected.active, false)
    assert.equal(selected.mainExternal, null)
    assert.equal(selected.extraGains, null)
    assert.match(selected.reason, reason)
  }
  expectUnavailable('allocation', /尚未计算/)
  expectUnavailable('sweep', /尚未计算/)
  await tab('最优求解')
  assert.ok(view.one('.attribute-limits').compareDocumentPosition(view.one('.solver-settings')) & 4)
  assert.equal(view.one('.rule-strip'), null)
  const openLibrary = () => click('.library-bar button')
  const closeLibrary = () => click('.affix-library-modal .close-btn')
  await openLibrary()
  assert.equal(document.querySelector('.default-options input'), null)
  assert.equal(document.querySelector('.set-new-panel'), null)
  assert.deepEqual([...view.one('#analysis-library').options].map(o => o.text), ['游戏默认', '自定义'])
  await click('.libraries button', '自定义')
  assert.equal(view.one('#analysis-library').selectedOptions[0].textContent, '自定义')
  const tabs = [...document.querySelectorAll('.affix-library-modal nav button')].map(b => b.textContent)
  assert.deepEqual(tabs, ['副词条', '4号位', '5号位', '6号位', '4件套', '2件套'])
  assert.equal(document.querySelectorAll('.add-entry .attribute-trigger').length, 1)
  assert.equal(document.querySelector('.add-entry .attribute-trigger').value, 'panel:atkPercent')
  assert.match(document.querySelector('.add-entry .attribute-trigger').textContent, /局外.*攻击.*局外攻击力%/)
  async function submitEntry(label, value) {
    for (const [input, text] of [[document.querySelector('.add-entry input'), label],
      [document.querySelector('.add-entry input[type=number]'), String(value)]]) {
      input.value = text
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    }
    await click('.add-entry .primary')
  }
  const expectDuplicate = () => assert.match(document.querySelector('.add-entry [role=alert]')?.textContent ?? '', /重复/)
  await submitEntry('改名攻击', 3)
  expectDuplicate()
  assert.equal(document.querySelector('.custom-row'), null)
  const attack = '.default-options input[data-entry="substat:atkPercent"]'
  await click(attack)
  await submitEntry('停用后再试', 3)
  expectDuplicate()
  await click(attack)
  for (const group of tabs) {
    await click('.affix-library-modal nav button', group)
    await submitEntry('测试' + group, 3.5)
    assert.equal(document.querySelector('.custom-row b')?.textContent, '测试' + group)
    await submitEntry('改名', 3.5)
    expectDuplicate()
    assert.equal(document.querySelectorAll('.custom-row').length, 1)
    await click('.custom-row button', '编辑')
    await submitEntry('改名成功', 3.5)
    assert.equal(document.querySelector('.custom-row b').textContent, '改名成功')
    if (group === '副词条') {
      await click('.custom-row button', '编辑')
      await submitEntry('重复编辑', 3)
      expectDuplicate()
      assert.equal(document.querySelector('.custom-row b').textContent, '改名成功')
    }
  }
  await closeLibrary()
  await openLibrary()
  for (const group of tabs) {
    await click('.affix-library-modal nav button', group)
    assert.equal(document.querySelectorAll('.custom-row').length, 1)
    await click('.custom-row button', '删除')
    assert.equal(document.querySelectorAll('.custom-row').length, 0)
  }
  await closeLibrary()
  assert.ok(view.one('.library-bar'))
  const picker = view.one('#analysis-library')
  async function pick(id) {
    picker.value = id
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
    await view.settle()
    assert.equal(picker.value, id)
  }
  const customId = picker.value
  await solve()
  const original = view.one('.overview').textContent
  assert.ok(source && display)
  async function toggleDefault() {
    await openLibrary()
    const target = '.default-options input[data-entry="substat:hpFlat"]'
    const before = document.querySelector(target).checked
    await click(target)
    assert.equal(document.querySelector(target).checked, !before)
    assert.equal(document.querySelector('.default-options input[type=number]'), null)
    await closeLibrary()
  }
  await toggleDefault()
  assert.ok(stale())
  await pick('game')
  assert.ok(!stale())
  await pick(customId)
  assert.ok(stale())
  assert.equal(source, null)
  assert.equal(display, null)
  expectUnavailable('allocation', /结果已过期/)
  expectUnavailable('sweep', /尚未计算/)
  await toggleDefault()
  await click('.solve-primary')
  await click('.solve-actions button', '停止求解')
  assert.equal(view.one('.overview').textContent, original)
  await toggleDefault()
  assert.equal(view.one('.overview').textContent, original)
  assert.ok(stale())
  await solve()
  assert.ok(!stale() && source && display)
  assert.equal(resolveSource('allocation').reason, null)
  assert.match(resolveSource('allocation', 'changed').reason, /结果已过期/)
  const published = JSON.stringify([source, display])
  await tab('词条收益')
  await click('.benefit-step-row button', '+4 档')
  await tab('词条配比分析')
  await click('.kind-mode-row button', '初始面板')
  assert.match(view.one('.analysis-owner').textContent, /初始面板/)
  assert.equal(JSON.stringify([source, display]), published)
  await tab('最优求解')
  assert.match(view.one('.analysis-owner').textContent, /面板导入/)
  assert.ok(!stale())
  assert.equal(JSON.stringify([source, display]), published)
  const failures = []
  async function verifyBarAcrossTabs(panel, kind) {
    await tab('词条配比分析')
    await click('.kind-mode-row button', panel)
    await click('.kind-mode-row button', kind)
    const total = [...document.querySelectorAll('label.field')].find(el =>
      el.querySelector('span')?.textContent.trim() === '总词条数' && el.querySelector('input[type=number]'))
    const input = total.querySelector('input')
    input.value = '10'
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    await view.settle()
    await click('.calc-run-btn')
    for (let i = 0; i < 100 && !view.one('.bar-group'); i++) await new Promise(resolve => setTimeout(resolve, 20))
    const bars = () => [...document.querySelectorAll('.bar-group')]
    assert.ok(bars()[1], view.text().slice(-300))
    bars()[1].querySelector('.hit').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await view.settle()
    assert.equal(options.sweep.signature, signature)
    const snapshot = () => JSON.stringify([options.sweep, displays.sweep])
    const expected = snapshot()
    assert.equal(displays.sweep.signature, signature)
    assert.deepEqual(displays.sweep.mainExternal, options.sweep.mainExternal)
    let baseline
    for (const label of ['', '最优求解', '词条收益', '最优求解', '词条配比分析']) {
      if (label) await tab(label)
      if (label === '最优求解' && options.sweep) {
        await toggleDefault()
        assert.ok(stale())
        assert.equal(source, null)
        assert.equal(display, null)
        expectUnavailable('allocation', /结果已过期/)
        assert.equal(resolveSource('sweep').reason, null)
        assert.equal(snapshot(), expected)
        await click('.solve-primary')
        await click('.solve-actions button', '停止求解')
        assert.equal(snapshot(), expected)
        await toggleDefault()
        assert.ok(!stale())
      }
      assert.equal(JSON.stringify([source, display]), published)
      const selected = resolveSkillFlowPanelSource({ mode: 'sweep', options, currentSignature: signature })
      if (!selected.active || snapshot() !== expected) {
        failures.push([panel, kind, label])
        continue
      }
      const runtime = createBuffCalculationRuntime(eventRuntimeInput(f, {
        externalPanelPolicy: 'analysis', mainExternal: selected.mainExternal, sourceExtraGains: selected.extraGains,
      }))
      await view.setProps({ flowCalculationRuntime: runtime })
      for (let i = 0; i < 100 && reported?.[f.hits[0].id] !== runtime.getHitNumbers(f.hits[0]).total; i++) {
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const totals = f.hits.map(hit => {
        const damage = runtime.getHitNumbers(hit).total
        assert.ok(damage > 0)
        assert.equal(runtime.getHitDetail(hit).evaluation.total, damage)
        assert.equal(reported[hit.id], damage)
        return damage
      })
      baseline ??= totals
      assert.deepEqual(totals, baseline)
      if (!label || label === '词条配比分析') {
        assert.ok(bars()[1].classList.contains('selected'))
        bars()[1].dispatchEvent(new window.MouseEvent('mouseenter'))
        await view.settle()
        const sum = totals.reduce((a, b) => a + b, 0)
        assert.equal(view.one('.bar-tip__row strong').textContent, Math.round(sum).toLocaleString('en-US'))
      }
    }
    await click('.kind-mode-row button', kind === '异常' ? '直伤' : '异常')
    assert.equal(options.sweep, null)
    expectUnavailable('sweep', /结果已过期/)
    assert.equal(resolveSource('allocation').reason, null)
    assert.equal(displays.sweep, null)
    assert.equal(JSON.stringify([source, display]), published)
  }
  await verifyBarAcrossTabs('导入面板', '异常')
  await verifyBarAcrossTabs('初始面板', '直伤')
  assert.deepEqual(failures, [])
  console.log('PASS B1–B6 配装分析实际点击、规则修改、中止、柱图和流程面板联动')
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
