// 1E 配装的页签、条件弹窗和结果导航。不提交求解、应用配装或断言伤害值。
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture } from './_eventElementHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

globalThis.indexedDB = new IDBFactory()
globalThis.history = window.history
const prototype = window.HTMLDialogElement.prototype
prototype.showModal ??= function () {
  this.open = true
}
prototype.close ??= function () {
  this.open = false
}
let resize
globalThis.ResizeObserver = class {
  constructor(callback) {
    this.callback = callback
  }
  observe(el) {
    if (el.classList?.contains('ag-outcome')) {
      resize = (width) => this.callback([{ contentRect: { width } }])
    }
  }
  unobserve() {}
  disconnect() {}
}
const pinia = createPinia()
const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/', component: { render: () => null } }],
})
await router.push('/')
const fixture = eventFixture({ damageType: 'normal', effects: [] })
const owner = fixture.teamSlots[0].agentId
const props = {
  agents: fixture.agents,
  teamSlots: fixture.teamSlots,
  wengines: [],
  driveDiscs: [],
  bangboos: [],
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  activeSlotPanels: fixture.panels,
  slotPanels: { [owner]: { active: 'imported', importedPanel: fixture.panels[owner] } },
  extraGains: fixture.extraGains,
  enemyInput: fixture.context.enemyInput,
  editedSlotIndex: 0,
  staggerPhase: 'normal',
  damageKind: 'direct',
  active: true,
  hits: fixture.hits,
  environmentBuffs: [],
}
const flows = ['流程一', '流程二'].map((name, index) => ({ id: String(index), name }))
let selected, section
const workspace = {
  flows,
  flowId: '0',
  section: 'gear',
  switching: false,
  selectFlow: (id) => {
    selected = id
  },
  navigate: (id) => {
    section = id
  },
}
const plugin = (app) => {
  app.use(pinia)
  app.use(router)
}
let view
const labels = (selector) => view.all(selector).map((el) => el.textContent.trim())
async function click(selector, text = '') {
  const el = view.all(selector).find((item) => item.textContent.includes(text))
  assert.ok(el && !el.disabled, selector + ' ' + text)
  el.click()
  await view.settle()
}
async function cancel(title) {
  const el = view.one('dialog[open]')
  assert.equal(el?.getAttribute('aria-label'), title)
  el.dispatchEvent(new window.Event('cancel', { cancelable: true }))
  await view.settle()
  assert.equal(view.one('dialog[open]'), null)
}
const tabs = '.analysis-tabs button'
try {
  view = await mountCalculatorComponent(
    'OptimalAffixAllocSection',
    {
      ...props,
      workspace,
      inventoryBridge: { token: 'test' },
      optimizerFlows: flows.map((flow, i) => ({
        ...flow,
        current: !i,
        resolve: () => ({ hits: fixture.hits, problem: '' }),
      })),
    },
    plugin,
  )
  assert.deepEqual(labels(tabs), ['词条收益', '最优求解', '词条配比', '配装试算'])
  assert.ok(view.one('.ag-benefits'))
  const select = view.one('.ag-context-tools select')
  select.value = '1'
  select.dispatchEvent(new window.Event('change'))
  assert.equal(selected, '1')
  await click(tabs, '最优求解')
  const report = view.one('.ag-report')
  await click('.ag-help')
  await cancel('求解方式说明')
  await click('.ag-fields .ag-disclose', '参与流程')
  await click('dialog[open] input[type="checkbox"]')
  await cancel('参与流程')
  await click('.ag-fields .ag-disclose', '属性约束')
  await click('dialog[open] button', '添加限制')
  assert.ok(view.one('dialog[open] [aria-label="属性限值"]'))
  await cancel('属性约束')
  await click('.ag-fields button', '高级设置')
  await cancel('搜索高级设置')
  assert.equal(view.one('.ag-report'), report)
  await click('.ag-switch button', '库存求解')
  assert.match(view.one('.inventory .ag-head + .ag-fields').textContent, /2 条流程/)
  await click('.inventory .ag-switch button', '理论求解')
  await click(tabs, '词条配比')
  await click('.kind-mode-row button', '直伤')
  await click('.ag-fields .ag-disclose', '固定词条')
  await cancel('固定词条')
  await click(tabs, '配装试算')
  assert.ok(view.one('.ag-report'))
  await view.setProps({ hits: [] })
  await click('.ag-empty button')
  assert.equal(section, 'flow')
  view.unmount()

  // 窄屏切换库存与理论后，后台保留的库存组件不得留下不可见的模态框。
  const originalMedia = window.matchMedia
  window.matchMedia = () => ({ matches: true })
  view = await mountCalculatorComponent(
    'OptimalAffixAllocSection',
    {
      ...props,
      workspace,
      inventoryBridge: { token: 'test' },
    },
    plugin,
  )
  await click(tabs, '最优求解')
  await click('.ag-mobile button')
  for (const label of ['库存求解', '理论求解']) {
    await click('dialog[open] .ag-switch button', label)
    assert.equal(view.all('dialog[open]').length, 1)
    assert.equal(view.one('dialog[open] [aria-pressed=true]').textContent.trim(), label)
  }
  await cancel('求解条件')
  window.matchMedia = originalMedia
  view.unmount()

  view = await mountCalculatorComponent('OptimalAffixAllocSection', props, plugin)
  assert.deepEqual(labels(tabs), ['词条收益', '配装试算', '最优求解', '词条配比分析'])
  await click(tabs, '最优求解')
  assert.ok(view.one('.solver-settings') && view.one('details.attribute-limits'))
  assert.equal(view.one('.ag-split'), null)
  view.unmount()

  view = await mountCalculatorComponent(
    'GearOutcome',
    {
      arcade: true,
      baseline: 1,
      damage: 1,
      changes: true,
    },
    undefined,
    { default: () => '分配表', changes: () => '属性表', search: () => '过程' },
  )
  await click('.ag-subtabs button', '属性变化')
  assert.equal(view.one('.ag-outcome-body').textContent, '属性表')
  resize(990)
  await view.settle()
  assert.match(view.one('.ag-parallel').textContent, /分配表.*属性表/)
  assert.equal(view.one('.ag-outcome-body .overview'), null)
  await click('.ag-subtabs button', '搜索详情')
  assert.equal(view.one('.ag-outcome-body').textContent, '过程')
  console.log('1E 配装 UI 通过 · 页签顺序、切换流程、覆盖层、库存切换、空流程、经典版和宽屏对照')
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
