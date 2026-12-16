import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture } from './_eventElementHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

globalThis.indexedDB = new IDBFactory()
globalThis.history = window.history
globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} }
const pinia = createPinia()
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
await router.push('/')
const f = eventFixture({ damageType: 'normal', effects: [] })
const owner = f.teamSlots[0].agentId
let source, display, view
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
  view = await mountCalculatorComponent('OptimalAffixAllocSection', {
    agents: f.agents, teamSlots: f.teamSlots, wengines: [], driveDiscs: [], bangboos: [],
    selectedBangbooId: 'none', bangbooRefine: 1, activeSlotPanels: f.panels,
    slotPanels: { [owner]: { active: 'imported', importedPanel: f.panels[owner] } },
    extraGains: f.extraGains, enemyInput: f.context.enemyInput, editedSlotIndex: 0, staggerPhase: 'normal',
    damageKind: 'direct', active: true, hits: f.hits, environmentBuffs: [],
    'onUpdate:panelSourceOptions': value => { source = value.allocation },
    'onUpdate:displayPanelSources': value => { display = value.allocation },
  }, app => { app.use(pinia); app.use(router) })
  await tab('最优求解')
  await click('.rule-strip input')
  await solve()
  const original = view.one('.overview').textContent
  assert.ok(source && display)
  await click('.rule-strip button', '编辑游戏规则')
  const cost = document.querySelector('.game-rules-modal .x-field input')
  cost.value = '7'
  cost.dispatchEvent(new window.Event('change', { bubbles: true }))
  await click('.game-rules-modal .close-btn')
  assert.ok(stale())
  assert.equal(source, null)
  assert.equal(display, null)
  await click('.rule-strip input')
  await click('.solve-primary')
  await click('.solve-actions button', '停止求解')
  assert.equal(view.one('.overview'), null)
  await click('.rule-strip input')
  assert.equal(view.one('.overview').textContent, original)
  assert.ok(stale())
  await solve()
  assert.ok(!stale() && source && display)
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
  console.log('PASS B1–B4 配装分析实际点击、规则修改、中止、柱图和流程面板联动')
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
