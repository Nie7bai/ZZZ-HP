// 仅测 1E 流程编排交互。真实尺寸、拖放及浮层定位另在浏览器验证。
import assert from 'node:assert/strict'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const prototype = window.HTMLDialogElement.prototype
prototype.showModal ??= function () { this.open = true }
prototype.close ??= function () { this.open = false }
const pinia = createPinia()
const store = useCalculatorBuffStore(pinia)
let view
async function click(selector, index = 0) {
  const item = view.all(selector)[index]
  assert.ok(item && !item.disabled, selector)
  item.click()
  await view.settle()
}
async function input(selector, value, event = 'input') {
  const field = view.one(selector)
  field.value = value
  field.dispatchEvent(new Event(event, { bubbles: true }))
  await view.settle()
}
async function cancel() {
  view.one('dialog[open]').dispatchEvent(new Event('cancel', { cancelable: true }))
  await view.settle()
  assert.equal(view.one('dialog[open]'), null)
}

try {
  const skill = { id: 's', agentId: 'a', name: '普通攻击：起手', source: 'preset',
    damageType: 'normal', skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 1 }
  store.presetSkills = [skill, { ...skill, id: 'second', name: '追击' }]
  const jumps = []
  view = await mountCalculatorComponent('SkillFlowSection', {
    workspace: { section: 'flow', flows: [], schemeId: 'scheme', flowId: 'first',
      navigate: to => jumps.push(to) },
    flowEditable: true, onOpenFlowBuffs: row => jumps.push(row),
    usedPreparedIds: [new Set(['p']), new Set(), new Set()],
    teamSlots: [{ agentId: 'a' }, { agentId: '' }, { agentId: '' }],
    agents: [{ id: 'a', name: '甲' }],
    slots: [
      { prepared: [{ id: 'p', skillId: 's' }], flow: [{ id: 'f', preparedId: 'p', count: 1, staggerPhase: 'normal' }] },
      { prepared: [], flow: [] }, { prepared: [], flow: [] },
    ],
    'onUpdate:slots': slots => { view.state.slots = slots },
  }, pinia)
  const prepared = view.one('.af-prepared')
  const slot = () => view.state.slots[0]
  const names = () => view.all('.af-sequence .af-name strong').map(el => el.textContent)
  assert.deepEqual(names(), ['起手'])
  assert.equal(view.all('.flow-grid > .flow-col').length, 2)
  assert.equal(view.one('.af-library'), null)
  await click('.af-sequence .af-step button', 1)
  assert.equal(slot().flow[0].count, 2)
  await input('.af-sequence .sf-count', '3', 'change')
  await click('.af-sequence .af-phase')
  assert.equal(slot().flow[0].count, 3)
  assert.equal(slot().flow[0].staggerPhase, 'stagger')
  await click('.af-sequence .af-name')
  assert.ok(view.one('.af-mask[open] .detail-element-select'))
  await cancel()

  view.one('.af-sequence .sf-list').scrollTop = 65
  await click('.flow-stage-tab')
  assert.equal(view.one('.af-prepared'), prepared, '阶段切换复用准备列表')
  assert.equal(view.one('.af-sequence'), null)
  await click('.af-prepared .danger')
  assert.match(view.one('.af-notice').textContent, /引用/)
  assert.equal(slot().prepared.length, 1)
  await click('.af-notice button')
  await click('.af-search .af-pill')
  await click('.af-filters button')
  assert.ok(view.one('.af-search .af-hot'))
  await click('.af-filters footer button')
  await click('.af-filters footer button', 1)
  assert.equal(view.one('.af-popup'), null)
  await input('.af-search input', '追击')
  assert.equal(view.all('.af-library .sf-card').length, 1)
  await click('.af-library .af-foot button')
  assert.equal(slot().prepared.length, 2)
  assert.equal(view.one('.af-library .af-foot button').disabled, true)

  for (const index of [0, 1]) {
    await click('.af-library .af-circle')
    await click('.af-popup button', index)
    await click('.af-mask .primary-btn')
    assert.ok(view.one('.af-mask[open] .foot-hint'), '校验失败保留弹窗')
    await cancel()
  }
  await click('.af-prepared .af-pill')
  assert.equal(view.one('.af-sequence .sf-list').scrollTop, 65)
  await click('.af-prepared .mini-btn', 1)
  assert.deepEqual(names(), ['起手', '追击'])
  await click('.af-sequence .af-index', 1)
  await input('.af-position input', '1')
  await click('.af-position button')
  assert.deepEqual(names(), ['追击', '起手'])
  await click('.af-sequence .af-pin')
  assert.equal(view.all('.sf-card--association-highlighted').length, 2)
  await click('.af-sequence .mini-btn[title]', 1)
  await click('.af-sequence .af-foot button')
  assert.deepEqual(jumps, ['f', 'stat'])
  await click('.af-source')
  await click('.af-popup button:last-child')
  assert.ok(view.one('.af-preview[open]'))
  await cancel()
  await view.setProps({ workspace: undefined })
  assert.equal(view.one('.arc-flow, .af-tools, .af-step, .af-emblem'), null, '不接管经典版')
  console.log('流程界面通过：分步双栏、筛选和准备、引用保护、次数和失衡、移动、弹窗、增益定位、经典版')
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
