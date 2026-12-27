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
async function escapeKey() {
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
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
  const props = {
    workspace: { section: 'flow', flows: [], schemeId: 'scheme', flowId: 'first',
      navigate: to => jumps.push(to) },
    flowEditable: true, onOpenFlowBuffs: row => jumps.push(row),
    teamSlots: [{ agentId: 'a' }, { agentId: '' }, { agentId: '' }],
    agents: [{ id: 'a', name: '甲' }],
    slots: [
      { prepared: [{ id: 'p', skillSource: 'preset', skillId: 's' }], flow: [{ id: 'f', skillId: 's', skillSource: 'preset', ownerAgentId: 'a', count: 1, staggerPhase: 'normal' }] },
      { prepared: [], flow: [] }, { prepared: [], flow: [] },
    ],
    'onUpdate:slots': slots => { view.state.slots = slots },
  }
  const mount = () => mountCalculatorComponent('SkillFlowSection', props, pinia)
  view = await mount()
  const prepared = view.one('.af-prepared')
  const slot = () => view.state.slots[0]
  const names = () => view.all('.af-sequence .af-name strong').map(el => el.textContent)
  assert.deepEqual(names(), ['起手'])
  assert.equal(view.one('.af-prepared .af-name small').textContent, '普通攻击')
  assert.equal(view.one('.af-sequence .af-name small'), null, '编排列表不重复显示类型')
  const selected = () => view.one('.af-density button[aria-pressed="true"]').textContent
  const compactKey = 'zzz-hp-1e-flow-rows-compact'
  const focusKey = 'zzz-hp-1e-flow-rows-focus'
  const left = view.one('.af-prepared .sf-list')
  const right = view.one('.af-sequence .sf-list')
  left.scrollTop = 97
  right.scrollTop = 68
  assert.equal(selected(), '16')
  await click('.af-density button', 0)
  assert.equal(localStorage.getItem(compactKey), '12')
  assert.equal(localStorage.getItem(focusKey), null)
  await click('.af-focus-toggle')
  assert.ok(view.one('#skill-flow.af-focus'))
  assert.equal(selected(), '20')
  await click('.af-density button', 1)
  assert.equal(localStorage.getItem(focusKey), '16')
  await click('.af-sequence .af-name')
  await escapeKey()
  assert.ok(view.one('#skill-flow.af-focus'), '弹窗先处理 Esc')
  await cancel()
  await click('.af-sequence .af-circle')
  const pressEsc = () => new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  view.one('.af-sequence .af-popup').dispatchEvent(pressEsc())
  await view.settle()
  assert.ok(view.one('#skill-flow.af-focus'), '第一次 Esc 收起菜单')
  assert.equal(view.one('.af-popup'), null)
  view.one('.af-sequence .af-circle').dispatchEvent(pressEsc())
  await view.settle()
  assert.equal(view.one('#skill-flow.af-focus'), null, '焦点回到按钮后可以继续按 Esc')
  assert.equal(selected(), '12')
  await click('.af-focus-toggle')
  assert.equal(selected(), '16')
  assert.equal(view.one('.af-prepared .sf-list'), left)
  assert.equal(view.one('.af-sequence .sf-list'), right)
  assert.equal(left.scrollTop, 97)
  assert.equal(right.scrollTop, 68)
  const workspace = view.state.workspace
  await view.setProps({ workspace: { ...workspace, section: 'stat' } })
  assert.equal(view.one('.af-focus'), null, '离开流程时恢复全局导航')
  await view.setProps({ workspace })
  assert.equal(selected(), '12')
  assert.equal(view.all('.flow-grid > .flow-col').length, 2)
  assert.equal(view.one('.af-library'), null)
  await click('.af-sequence .af-step button', 1)
  assert.equal(slot().flow[0].count, 2)
  await input('.af-sequence .sf-count', '3', 'change')
  await click('.af-sequence .af-phase')
  assert.equal(slot().flow[0].count, 3)
  assert.equal(slot().flow[0].staggerPhase, 'stagger')
  // 只验证已提供的结果如何显示，不调用伤害计算。
  const hit = { id: 'f', skill, count: 3, ownerAgentId: 'a', damageKind: 'direct', directSubKind: 'normal' }
  await view.setProps({ hits: [hit], hitDamages: { f: 36900, p: 400 } })
  const rowDamage = () => view.one('.af-row-damage span')?.textContent
  assert.equal(rowDamage(), '36,900')
  assert.equal(view.one('.af-team-total strong').textContent, '36,900', '不把准备区预览计入全队总伤')
  await click('.af-sequence .af-circle')
  await click('.af-damage-mode')
  assert.equal(rowDamage(), undefined)
  await click('.af-damage-mode')
  assert.equal(rowDamage(), '12,300')
  assert.equal(view.one('.af-damage-label').textContent, '单次伤害')
  assert.equal(view.one('.af-team-total strong').textContent, '36,900')
  await click('.af-damage-mode')
  assert.equal(rowDamage(), '36,900')
  assert.equal(view.one('.af-popup label:nth-of-type(2) input').checked, true)
  await click('.af-sequence .af-circle')
  await view.setProps({ hitDamages: {}, hits: [] })
  assert.equal(rowDamage(), '—')
  await click('.af-sequence .af-name')
  assert.ok(view.one('.af-mask[open] .detail-element-select'))
  await cancel()

  view.one('.af-sequence .sf-list').scrollTop = 65
  await click('.flow-stage-tab')
  assert.equal(view.one('.af-prepared'), prepared, '阶段切换复用准备列表')
  assert.equal(view.one('.af-sequence'), null)
  await click('.af-prepared .danger')
  assert.equal(slot().prepared.length, 0)
  assert.equal(slot().flow.length, 1)
  assert.match(view.one('.af-prepared').textContent, /直接插入预设/)
  await click('.add-prepared-btn')
  assert.equal(view.one('.add-prepared-btn').textContent.trim(), '已准备')
  assert.equal(view.one('.add-prepared-btn').disabled, true)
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

  await click('.af-library .af-circle')
  assert.deepEqual(view.all('.af-popup button').map(button => button.textContent.trim()), ['新建招式'], '计算页仅保留普通招式创建')
  await click('.af-popup button')
  await click('.af-mask .primary-btn')
  assert.ok(view.one('.af-mask[open] .foot-hint'), '校验失败保留弹窗')
  await cancel()
  await click('.af-prepared .af-pill')
  assert.equal(view.one('.af-sequence .sf-list').scrollTop, 65)
  await click('.af-prepared .mini-btn', 1)
  assert.deepEqual(names(), ['起手', '追击'])
  await click('.af-sequence .af-index', 1)
  await input('.af-position input', '1')
  await click('.af-position button')
  assert.deepEqual(names(), ['追击', '起手'])
  await click('.af-sequence .af-pin')

  const originalIds = slot().flow.map(entry => entry.id)
  const blank = '.af-sequence .af-blank'
  await click('.af-add-blank')
  await click('.af-add-blank')
  assert.equal(view.all(blank).length, 2)
  assert.equal(view.one(blank).draggable, true)
  await click('.af-blank-note')
  await input('.af-blank input', '下一轮')
  view.one('.af-blank input').dispatchEvent(new Event('blur'))
  await view.settle()
  assert.equal(view.one('.af-blank-note').textContent, '下一轮')
  await click('.af-blank .af-index')
  await input('.af-position input', '2')
  await click('.af-position button')
  assert.equal(view.all('.af-sequence .sf-card')[1].dataset.row, 'blank')
  assert.deepEqual(slot().flow.map(entry => entry.id), originalIds, '拖放空白行不写出招数组')
  assert.deepEqual(view.all('[data-row="flow"] .af-index').map(el => el.textContent.trim()), ['01', '02'])
  await click('.af-blank .danger', 1)
  assert.equal(view.all(blank).length, 1)
  await click('.af-sequence .af-circle')
  await click('.af-damage-mode')
  await click('.af-damage-mode')
  await click('.af-sequence .af-circle')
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
  view.unmount()
  view = await mount()
  assert.equal(selected(), '12', '刷新后恢复原页行数')
  assert.equal(view.one('.af-damage-label').textContent, '单次伤害', '同一浏览器记住行伤害模式')
  await click('.af-focus-toggle')
  assert.equal(selected(), '16', '刷新后恢复专注行数')
  view.unmount()
  localStorage.setItem(compactKey, '0')
  view = await mount()
  assert.equal(selected(), '16', '无效行数回到默认')
  store.presetSkillGroups = [{ agentId: 'a', id: 'broken', name: '缺失组', source: 'preset',
    members: [{ skillId: 'lost', count: 1, order: 0, includeInFlow: true }] }]
  store.presetSkills = [{ ...skill, damageType: 'anomalyRelease' }]
  await view.settle()
  assert.match(view.one('.flow-presets').textContent, /缺失组.*第 1 个成员.*lost/)
  assert.ok(view.one('.flow-preset-insert').disabled)
  store.presetSkillGroupsError = '连接中断'
  await view.settle()
  assert.match(view.one('.flow-presets').textContent, /预设读取失败.*连接中断/)
  assert.doesNotMatch(view.one('.flow-presets').textContent, /暂无/)
  await click('.af-prepared .af-name')
  assert.equal(view.one('.agent-row select'), null)
  assert.match(view.text(), /单次预览.*非失衡.*不计入总伤/)
  await cancel()
  await click('.flow-stage-tab')
  await click('.af-library .af-name')
  assert.equal(view.one('.agent-row select'), null)
  await cancel()
  await click('.af-prepared .af-foot button')
  assert.match(view.one('.scheme-confirm-msg').textContent, /当前角色所有流程.*不受影响/)
  await click('.scheme-confirm-ok')
  await click('.af-prepared .af-pill')
  await click('.af-sequence .af-name')
  assert.deepEqual(view.all('.agent-row select').map(select => select.options[0].textContent), ['默认（甲）','默认（甲）'])
  console.log('流程界面通过：行伤害三档、全队总伤、空白行与备注、独立行高与记忆、切换与 Esc、筛选和准备、独立移除准备、次数和失衡、移动、弹窗、增益定位、经典版')
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
