// 1E 配装的页签、条件弹窗和结果导航。不提交求解、应用配装或断言伤害值。
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture } from './_eventElementHarness.mjs'
import { createDefaultAffixDriveDiscMainStats } from '../src/types/calculatorPanel.ts'
import { visibleAttributeWarnings } from '../src/components/calculator/attributeNotices.ts'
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
  slotPanels: { [owner]: { active: 'imported', importedPanel: fixture.panels[owner],
    affixDriveDiscMainStats: createDefaultAffixDriveDiscMainStats() } },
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
let view, gearSection
const labels = (selector) => view.all(selector).map((el) => el.textContent.trim())
async function click(selector, text = '') {
  const el = view.all(selector).find((item) => item.textContent.includes(text))
  assert.ok(el && !el.disabled, selector + ' ' + text)
  el.click()
  await view.settle()
}
async function edit(selector, value) {
  const el = view.one(selector)
  assert.ok(el && !el.disabled, selector)
  el.value = value
  el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  if (el.matches('[aria-label="词条档数"]')) el.dispatchEvent(new window.Event('change', { bubbles: true }))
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
      ref: (section) => { gearSection = section },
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
  const waitFor = async (predicate) => {
    for (let i = 0; i < 200 && !predicate(); i++) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const hasStepButton = (text) =>
    view.all('.benefit-step-row button').some((el) => el.textContent.includes(text))
  const hasCurveMaxOption = (text) =>
    view.all('.curve-toolbar button').some((el) => el.textContent.trim() === text)
  const currentMode = () => view.all('.benefit-mode-switch button').find(el => el.textContent.trim() === '当前词条收益')
  const checkNewOnly = () => {
    assert.equal(currentMode().disabled, true)
    assert.equal(currentMode().getAttribute('aria-pressed'), 'false')
    assert.equal(view.one('[aria-label="收益口径"] [aria-pressed="true"]').textContent.trim(), '新增词条收益')
    assert.match(view.one('.benefit-source-hint').textContent, /词条明细/)
  }
  await waitFor(() => view.one('.benefit-table'))
  assert.ok(view.one('.benefit-table'))
  checkNewOnly()
  assert.ok(hasStepButton('+4 档'))
  assert.ok(hasStepButton('收益曲线'))
  assert.ok(!hasStepButton('当前词条单独收益'))
  await click('.benefit-mode-switch button', '收益曲线')
  await waitFor(() => view.one('.curve-toolbar'))
  assert.ok(view.one('.curve-toolbar'))
  assert.ok(view.one('.curve-groups'))
  assert.ok(!hasStepButton('+4 档'))
  assert.ok(hasCurveMaxOption('20'))
  const both = { ...props.slotPanels[owner], affixDerivedPanel: fixture.panels[owner], affixCounts: { atkPercent: 1 } }
  await view.setProps({ slotPanels: { [owner]: { ...both, active: 'affixDerived' } } })
  assert.equal(currentMode().disabled, false)
  assert.equal(view.one('.benefit-source-hint'), null)
  await click('.benefit-mode-switch button', '当前词条收益')
  assert.equal(view.one('.benefit-table'), null)
  await click('.benefit-mode-switch button', '收益表')
  assert.ok(view.one('.benefit-table'))
  assert.ok(hasStepButton('当前词条单独收益'))
  assert.ok(hasStepButton('当前词条总收益'))
  assert.ok(!hasStepButton('+4 档'))
  await waitFor(() => view.one('.current-total-line')?.textContent.includes('1 档副词条'))
  assert.match(view.one('.current-total-line').textContent, /1 档副词条.*增加前/)
  await click('.benefit-mode-switch button', '收益曲线')
  await waitFor(() => (view.one('.curve-toolbar .hint')?.textContent || '').includes('每类词条'))
  assert.ok((view.one('.curve-toolbar .hint')?.textContent || '').includes('每类词条'))
  assert.ok(!hasStepButton('当前词条单独收益'))
  assert.ok(!hasCurveMaxOption('20'))
  await view.setProps({ slotPanels: { [owner]: both } })
  checkNewOnly()
  await waitFor(() => hasCurveMaxOption('20'))
  assert.ok(hasCurveMaxOption('20'))
  await view.setProps({ slotPanels: props.slotPanels })
  await click('.benefit-mode-switch button', '收益表')
  await waitFor(() => view.one('.benefit-table'))
  assert.ok(view.one('.benefit-table'))
  assert.ok(hasStepButton('+4 档'))
  const select = view.one('.ag-context-tools select')
  select.value = '1'
  select.dispatchEvent(new window.Event('change'))
  assert.equal(selected, '1')
  await click(tabs, '最优求解')
  const report = view.one('.ag-report')
  await click('.ag-help')
  const modeRows = view.all('.mode-help tbody tr').map(row => Array.from(row.cells, cell => cell.textContent))
  const comparison = name => modeRows.find(([label]) => label === name)?.slice(1)
  assert.deepEqual(comparison('输入的词条数'), ['新增预算', '总预算', '总预算'])
  assert.deepEqual(comparison('主副冲突占用'), ['不扣预算', '原主属性 每处扣 1 条', '重选后 每处扣 1 条'])
  assert.deepEqual(comparison('词条数量约束'), ['该词条的新增档数', '该词条的总档数', '该词条的总档数'])
  assert.ok(comparison('面板属性约束').every(value => value.includes('局外面板')))
  assert.match(view.one('.mode-help').textContent, /30 − 2 × 1 = 28 条/)
  assert.match(view.one('.mode-help').textContent, /重新分配和重建共用数量约束，追加单独设置/)
  await cancel('求解方式说明')
  await click('.ag-fields .ag-disclose', '参与流程')
  await click('dialog[open] input[type="checkbox"]')
  await cancel('参与流程')
  const done = 'dialog[aria-label="求解约束"] .arc-layer-foot .ag-primary'
  const saved = () => gearSection.captureComparisonAffixPreset(owner, 'append')
  const reportBadge = () => report.querySelector('.ag-limit-badge')?.textContent
  assert.equal(reportBadge(), undefined)
  await click('.ag-fields .ag-disclose', '求解约束')
  await click('.ag-limit-add')
  assert.equal(reportBadge(), undefined, '空白草稿不显示生效')
  assert.ok(view.one(done).disabled)
  assert.equal(view.one('[aria-label="属性限值"]').getAttribute('aria-invalid'), 'true')
  assert.equal(saved().attributeLimits.length, 0)
  await edit('[aria-label="限制方式"]', 'max')
  assert.ok(view.one(done).disabled)
  await edit('[aria-label="属性限值"]', '0')
  assert.equal(saved().attributeLimits[0].threshold, 0)
  assert.equal(reportBadge(), '1 项约束生效')
  assert.equal(view.one('.ag-disclose .ag-limit-badge').textContent, '生效中')
  assert.ok(!view.one(done).disabled)
  await edit('[aria-label="属性限值"]', '')
  await click('.ag-limit-tabs button', '词条数量')
  assert.ok(view.one(done).disabled, '换页不能绕过空值检查')
  await click('.ag-limit-add')
  assert.equal(view.one('[aria-label="词条档数"]').value, '')
  assert.equal(saved().rollLimits.length, 0)
  assert.match(view.one('.ag-completion-issue').textContent, /属性限值和词条档数/)
  await click('.ag-limit-tabs button', '面板属性')
  assert.equal(view.one('[aria-label="属性限值"]').value, '')
  await cancel('求解约束')
  assert.equal(saved().attributeLimits[0].threshold, 0, '关闭时保留上次有效值')
  assert.equal(saved().rollLimits.length, 0)
  await click('.ag-fields .ag-disclose', '求解约束')
  assert.ok(!view.one(done).disabled)
  assert.equal(view.one('[aria-label="属性限值"]').value, '0')
  await click('.ag-limit-row .ghost-btn')
  await click('.ag-limit-add')
  await click('dialog[open] .arc-dismiss')
  assert.equal(saved().attributeLimits.length, 0)
  assert.equal(reportBadge(), undefined)
  await click('.ag-fields .ag-disclose', '求解约束')
  await click('dialog[open] button', '添加限制')
  assert.equal(view.one('dialog[open] [aria-label="比较范围"]'), null)
  assert.ok(view.one('[aria-label="属性约束说明"]'))
  await edit('.ag-limit-row [aria-label="属性"]', 'critRate')
  await edit('.ag-limit-row input', '65')
  await click('.ag-limit-tabs button', '词条数量')
  await click('.ag-limit-add')
  assert.ok(view.one(done).disabled)
  assert.equal(saved().rollLimits.length, 0)
  await edit('[aria-label="副词条"]', 'substat:critRate')
  const countInput = view.one('[aria-label="词条档数"]')
  countInput.value = '3'
  countInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  await view.settle()
  assert.ok(!view.one(done).disabled)
  assert.equal(saved().rollLimits.length, 0, '多位数尚未输完，不把首位当作已确认值')
  await edit('[aria-label="词条档数"]', '31')
  assert.match(view.one('.ag-completion-issue').textContent, /上限/)
  assert.ok(view.one(done).disabled)
  assert.equal(saved().rollLimits.length, 0, '超出游戏上限不能写进共享条件')
  await edit('[aria-label="词条档数"]', '2')
  assert.match(view.one('.ag-roll-status').textContent, /至少占用 2 档/)
  assert.equal(reportBadge(), '2 项约束生效', '汇总面板与当前模式的词条限制')
  assert.ok(!view.one('.solve-primary').disabled)
  const lastRoll = '.ag-roll-row:last-child '
  const lastMode = lastRoll + '[aria-label="数量限制方式"]'
  const lastCount = lastRoll + '[aria-label="词条档数"]'
  const invalidCounts = () => view.all('.ag-roll-row input[aria-invalid="true"]').length
  await click('.ag-limit-add')
  await edit(lastRoll + '[aria-label="副词条"]', 'substat:critDmg')
  await edit(lastMode, 'min')
  await edit(lastCount, '29')
  assert.ok(view.one(done).disabled)
  assert.equal(invalidCounts(), 2)
  assert.match(view.one('.ag-completion-issue').textContent, /31 档.*预算.*30 档/)
  assert.equal(saved().rollLimits.length, 1)
  await edit(lastCount, '28')
  assert.ok(!view.one(done).disabled)
  assert.equal(invalidCounts(), 0)
  assert.equal(saved().rollLimits.length, 2)
  await edit(lastRoll + '[aria-label="副词条"]', 'substat:critRate')
  assert.match(view.one('.ag-completion-issue').textContent, /冲突/)
  assert.equal(invalidCounts(), 2)
  assert.equal(saved().rollLimits[1].entryId, 'substat:critDmg')
  await click('.ag-limit-tabs button', '面板属性')
  assert.ok(view.one(done).disabled)
  await click('.ag-limit-tabs button', '词条数量')
  assert.equal(invalidCounts(), 2)
  await click(lastRoll + '.ghost-btn')
  assert.ok(!view.one(done).disabled)
  await edit('[aria-label="词条档数"]', '1.5')
  assert.ok(view.one(done).disabled)
  await cancel('求解约束')
  assert.equal(gearSection.captureComparisonAffixPreset(owner, 'append').rollLimits[0].count, 2)
  assert.equal(gearSection.captureComparisonAffixPreset(owner, 'reallocate').rollLimits.length, 0)
  const changeBudget = async value => {
    const field = view.one('.ag-fields .alloc-fields input[type="number"]')
    field.value = String(value)
    field.dispatchEvent(new window.Event('change', { bubbles: true }))
    await view.settle()
  }
  await changeBudget(1)
  assert.ok(view.one('.solve-primary').disabled)
  assert.equal(reportBadge(), undefined, '预算冲突时不显示生效')
  assert.equal(view.one('.ag-disclose .ag-limit-badge'), null)
  assert.equal(saved().rollLimits[0].count, 2, '后来缩减预算不清空有效设置')
  await changeBudget(30)
  assert.ok(!view.one('.solve-primary').disabled)
  assert.equal(reportBadge(), '2 项约束生效')
  const unpaid = gearSection.comparisonSearchEditor.rollEditorFor(owner, 'reallocate', 2)
  assert.equal(unpaid.available, 0)
  assert.match(unpaid.budgetIssue, /主属性冲突占用 3 档/)
  assert.equal(gearSection.comparisonSearchEditor.rollEditorFor(owner, 'reallocate', 10).available, 7)
  assert.equal(gearSection.comparisonSearchEditor.rollEditorFor(owner, 'rebuild', 10).available, 10)

  // 同时挂载统计和配装，刻意让对比角色与正在编辑的角色不同。
  const gear = view
  view = await mountCalculatorComponent('FixedDamageComparison', {
    arcade: true, open: true, session: 1, suspended: false, activeSlot: 1, activeFlow: '0',
    roles: fixture.agents.map(({ id, name }, slot) => ({ id, name, slot, rank: 0, refine: 1, wengineId: 'none' })),
    wengines: [], flows, capture: assert.fail, fingerprint: () => '',
    affixPreset: gearSection.captureComparisonAffixPreset,
    searchEditor: gearSection.comparisonSearchEditor,
  }, plugin)
  try {
    await click('.comparison-affix-options input[type="checkbox"]')
    const trialBadge = () => view.one('.comparison-head .ag-limit-badge')?.textContent
    assert.equal(trialBadge(), undefined, '统计使用本次对比角色的条件')
    await click('.arc-solver-btn')
    assert.ok(view.one('[aria-label="求解设置说明"]'))
    assert.ok(view.one('[aria-label="候选词条筛选说明"]'))
    assert.equal(view.one('.mode-guidance, .arc-search-fields details'), null)
    assert.match(view.one('.ag-disclose').textContent, /不限/)
    await click('.ag-disclose', '求解约束')
    assert.equal(view.all('dialog[open]').length, 2)
    await click('.ag-limit-heading button', '添加限制')
    assert.equal(view.one('[aria-label="比较范围"]'), null)
    assert.ok(view.one(done).disabled)
    await edit('.ag-limit-row [aria-label="限制方式"]', 'maintain')
    assert.equal(view.one('.ag-limit-row input').disabled, true)
    assert.ok(!view.one(done).disabled)
    view.one('dialog[aria-label="求解约束"]').dispatchEvent(new window.Event('cancel', { cancelable: true }))
    await view.settle()
    assert.match(view.one('.ag-disclose').textContent, /1 项/)
    assert.equal(view.one('.ag-disclose .ag-limit-badge').textContent, '待应用')
    await cancel('求解设置')
    assert.equal(trialBadge(), '1 项约束待应用', '总预算未填时不误报已生效')
    await edit('.comparison-affix-options input[type="number"]', '36')
    assert.equal(trialBadge(), '1 项约束生效')
    await edit('.comparison-controls > label select', '0')
    await click('.arc-solver-btn')
    await click('.ag-disclose', '求解约束')
    assert.equal(view.one('.ag-limit-row [aria-label="属性"]').value, 'critRate')
    assert.equal(view.one('.ag-limit-row input').value, '65')
    await click('.ag-limit-row button', '移除')
    await click('.ag-limit-tabs button', '词条数量')
    assert.equal(view.all('.ag-roll-row').length, 0)
    await click('.ag-limit-add')
    await edit('[aria-label="副词条"]', 'substat:pen')
    await edit('[aria-label="数量限制方式"]', 'max')
    await edit('[aria-label="词条档数"]', '0')
    assert.ok(!view.one(done).disabled)
    assert.deepEqual(gearSection.captureComparisonAffixPreset(owner, 'rebuild').rollLimits,
      [{ entryId: 'substat:pen', mode: 'max', count: 0 }])
    await click('.arc-layer-foot button', '完成')
    assert.match(view.one('.ag-disclose').textContent, /数量 1/)
    await cancel('求解设置')
    assert.equal(trialBadge(), '1 项约束生效', '限制至多 0 档也是有效约束')
    assert.equal(reportBadge(), '1 项约束生效', '配装只剩追加模式的数量限制')
    await edit('.comparison-affix-options > label select', 'append')
    assert.equal(trialBadge(), undefined)
    assert.match(view.one('.comparison-affix-options .notice').textContent, /调整词条数量/)
    assert.match(view.one('.arc-solver-btn').textContent, /调整约束/)
    await click('.arc-solver-btn')
    await click('.ag-disclose', '求解约束')
    await click('.ag-limit-tabs button', '词条数量')
    assert.equal(view.one('[aria-label="词条档数"]').value, '2')
    assert.match(view.one('.ag-completion-issue').textContent, /预算/)
    assert.ok(view.one(done).disabled, '切换到更小的试算预算时保留约束并提示')
    assert.equal(invalidCounts(), 1)
    await edit(lastMode, 'max')
    assert.ok(!view.one(done).disabled, '至多 2 档允许使用 1 档预算')
    assert.equal(saved().rollLimits[0].mode, 'max')
    await edit(lastMode, 'min')
    assert.ok(view.one(done).disabled)
    assert.equal(saved().rollLimits[0].mode, 'max', '超预算的下限不会写回配装')
    await edit('[aria-label="词条档数"]', '')
    assert.ok(view.one(done).disabled)
    assert.equal(saved().rollLimits[0].count, 2)
    await click('.ag-roll-row .ghost-btn')
    assert.ok(!view.one(done).disabled)
    assert.match(view.one('.ag-limit-empty').textContent, /词条数量/)
    assert.match(view.one('.arc-solver-btn').textContent, /求解设置/)
    assert.equal(trialBadge(), undefined)
    assert.equal(reportBadge(), undefined, '统计中移除最后一条限制也会更新配装提醒')
    assert.ok(gear.all('.ag-fields .ag-disclose').some((button) => /求解约束\s*不限/.test(button.textContent)))
    assert.equal(gearSection.captureComparisonAffixPreset(fixture.agents[1].id, 'append').attributeLimits.length, 1)
  } finally {
    view.unmount()
    view = gear
  }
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
  await view.setProps({ flowGeneration: 1 })
  assert.equal(gearSection.captureComparisonAffixPreset(owner, 'rebuild').rollLimits.length, 0)
  assert.equal(gearSection.captureComparisonAffixPreset(fixture.agents[1].id, 'append').attributeLimits.length, 0)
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

  localStorage.setItem('zzz-hp-flow-analysis-ui', JSON.stringify({ benefitMode: 'current' }))
  view = await mountCalculatorComponent('OptimalAffixAllocSection', props, plugin)
  assert.deepEqual(labels(tabs), ['词条收益', '配装试算', '最优求解', '词条配比分析'])
  checkNewOnly()
  await view.setProps({ slotPanels: { [owner]: { ...both, importedPanel: undefined } } })
  assert.equal(currentMode().disabled, false, '选中的直接面板缺失，实际使用词条面板')
  await click('.benefit-mode-switch button', '当前词条收益')
  await view.setProps({ slotPanels: { [owner]: { ...props.slotPanels[owner], active: 'affixDerived' } } })
  checkNewOnly()
  await view.setProps({ slotPanels: {} })
  checkNewOnly()
  await view.setProps({ slotPanels: props.slotPanels })
  await click(tabs, '最优求解')
  assert.ok(view.one('.solver-settings') && view.one('details.attribute-limits'))
  await click('.attribute-limits button', '添加限制')
  assert.ok(view.one('.attribute-limits [aria-label="比较范围"]'))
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
  view.unmount()

  const missing = { key: 'impact', unknown: true }
  const drop = { key: 'anomalyControl', before: 120, after: 100 }
  const partial = { key: 'energyRegen', before: 0, unknown: true }
  assert.deepEqual(visibleAttributeWarnings([missing, drop, partial]), [drop, partial])
  assert.deepEqual(visibleAttributeWarnings([drop], [{ key: drop.key }]), [])
  assert.deepEqual(visibleAttributeWarnings([drop], [{ key: drop.key, eventId: '1' }]), [drop])

  const defense = { id: 'def', label: '局外防御力%', group: '副词条', target: 'panel:defPercent', perRoll: 4.8 }
  const flat = { id: 'pen', label: '固定穿透', group: '副词条', target: 'panel:pen', perRoll: 9 }
  const single = { entry: defense, rolls: 1, totalValue: 4.8 }
  view = await mountCalculatorComponent('GearAllocationTable', { rows: [single], used: 1, addedBudget: 1 })
  assert.match(view.one('.ag-result-title').textContent, /新增词条分配.*1 \/ 1/)
  assert.deepEqual(labels('tbody td'), ['4.8%', '1', '+4.8%'])
  assert.equal(view.one('.ag-track'), null)
  await view.setProps({ rows: [single, { entry: flat, rolls: 2, totalValue: 18 }], used: 3, addedBudget: 3 })
  assert.equal(view.all('.ag-track').length, 2)
  assert.equal(labels('tbody td').at(-1), '+18')
  assert.equal(view.one('.roll-budget'), null)
  view.unmount()

  const stat = { ...defense, rollCost: 1 }
  const subs = { entry: stat, rolls: 34, totalValue: 163.2 }
  view = await mountCalculatorComponent('GearAllocationTable', {
    rows: [subs], used: 36, totalBudget: 36, costPerConflict: 1,
  })
  assert.match(view.one('.ag-result-title').textContent, /总预算\s*36 档/)
  assert.match(view.one('.budget-items').textContent, /副词条已分配\s*34 档.*主副冲突占用\s*2 档.*2 处 × 1 档/)
  assert.equal(view.one('.budget-items .unused'), null)
  // 重建时主属性行不算副词条，没花完的预算不能计入冲突。
  const main = { ...single, entry: { ...defense, id: 'slot6', group: '6号位', rollCost: 3 } }
  await view.setProps({ rows: [main, subs], costPerConflict: 2, totalBudget: 40 })
  assert.match(view.one('.budget-items').textContent, /34 档.*2 档.*1 处 × 2 档.*剩余\s*4 档/)
  await view.setProps({ rows: [subs], costPerConflict: 0, used: 34 })
  assert.equal(view.one('.budget-items .conflict'), null)
  assert.match(view.one('.budget-items .unused').textContent, /6 档/)
  await view.setProps({ rows: [], costPerConflict: 1, used: 2, totalBudget: 2 })
  assert.match(view.one('.budget-items').textContent, /已分配\s*0 档.*主副冲突占用\s*2 档/)
  assert.equal(view.one('.hint'), null)
  view.unmount()

  view = await mountCalculatorComponent('LoadoutChanges', {
    embedded: true,
    fields: [{ key: 'atk', label: '攻击力' }, { key: 'def', label: '防御力' },
      { key: 'critRate', label: '暴击率%' }, { key: 'impact', label: '冲击力' }],
    before: { def: 2000, critRate: 10 },
    after: { def: 2010, critRate: 12, impact: null },
  })
  assert.deepEqual(labels('tbody th'), ['防御力', '暴击率'])
  assert.deepEqual(labels('tbody td'), ['2,000', '2,010', '+10', '10%', '12%', '+2%'])
  assert.equal(view.one('.attribute-checks'), null)
  await view.setProps({
    before: { atk: 942, critRate: 10 },
    after: { atk: 942, critRate: 12 },
    comparison: { rows: [
      { key: 'atk', mode: 'min', target: 900, before: 942, after: 942, gap: 0 },
      { key: 'critRate', mode: 'max', target: 15, before: 10, after: 12, gap: 0 },
      { key: 'critRate', mode: 'maintain', target: 10, before: 10, after: 12, gap: 0 },
    ] },
    warnings: [missing],
  })
  assert.deepEqual(labels('tbody th'), ['暴击率'])
  const checks = labels('.check-row')
  assert.match(checks[0], /攻击力 ≥ 900.*实际 942.*达标/)
  assert.match(checks[1], /暴击率 ≤ 15%.*实际 12%.*达标/)
  assert.match(checks[2], /不低于原值 10%.*实际 12%.*达标/)
  await view.setProps({ embedded: false })
  assert.equal(view.one('.attribute-checks'), null)
  view.unmount()

  const entries = [defense, { ...flat, group: '其他' }]
  const table = {
    baselineDamage: 100,
    evaluatedCount: 2,
    rows: entries.map((entry, index) => ({
      ...entry, entryId: entry.id, damageDelta: index + 1, percentDelta: index + 1,
    })),
  }
  const widths = JSON.stringify({ entry: 180, perRoll: 100, damageDelta: 120, percentDelta: 100, weight: 150 })
  localStorage.setItem('zzz-hp-affix-benefit-col-widths', widths)
  view = await mountCalculatorComponent('AffixBenefitTable', {
    arcade: true, flowName: '流程一', table, library: entries, groups: entries.map(({ group }) => ({ name: group })),
  })
  assert.equal(view.one('.benefit-table').style.width, '')
  assert.match(view.one('.baseline-line').textContent, /流程一.*基准总伤/)
  assert.deepEqual(labels('.weight-text'), ['1.000', '0.500'])
  assert.equal(view.one('.benefit-row:last-child .ag-track i').style.width, '50%')
  await click('.filter-bar button', '其他')
  assert.deepEqual(labels('.weight-text'), ['1.000'])
  assert.ok(view.one('.ag-track.is-best'))
  await click('.filter-bar button', '副词条')
  assert.ok(view.one('.ag-no-rows'))
  await click('.ag-actions button', '清除筛选')
  assert.equal(view.all('.benefit-row').length, 2)
  await view.setProps({
    mode: 'current',
    table: {
      ...table,
      currentTotal: { rolls: 5, mainStatCount: 3, damageDelta: 1234, percentDelta: 12.34 },
      rows: table.rows.map((row, index) => ({
        ...row, currentRolls: index === 0 ? 5 : 0,
        currentDamageDelta: index === 0 ? 1234 : 0,
        currentPercentDelta: index === 0 ? 12.34 : 0,
        currentWeight: index === 0 ? 1 : 0,
        currentTotalDamageDelta: index === 0 ? 2345 : 0,
        currentTotalPercentDelta: index === 0 ? 23.45 : 0,
        currentTotalWeight: index === 0 ? 1 : 0,
      })),
    },
  })
  assert.match(view.one('.current-total-line').textContent, /全部当前词条合计.*1,234.*12\.34%.*5 档副词条 \+ 3 项主属性/)
  assert.match(view.one('.benefit-table thead').textContent, /当前这一档的伤害增量/)
  assert.match(view.one('.benefit-row td').textContent, /当前第 5 档/)
  assert.match(labels('.benefit-row td')[2], /1,234/)
  await view.setProps({ currentMetric: 'total' })
  assert.match(view.one('.benefit-table thead').textContent, /当前词条总伤害增量/)
  assert.match(view.one('.benefit-row td').textContent, /当前共 5 档/)
  assert.match(labels('.benefit-row td')[2], /2,345/)
  assert.equal(localStorage.getItem('zzz-hp-affix-benefit-col-widths'), widths)
  localStorage.removeItem('zzz-hp-affix-benefit-col-widths')
  console.log('1E 配装 UI 通过 · 页签、覆盖层、经典版、属性提示、分配单位、权重筛选和列宽隔离')
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
