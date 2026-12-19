// 只检查编队与导入的 UI 交互。实际几何位置、焦点和滚动在浏览器中验收。
import assert from 'node:assert/strict'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const { testAgent, testSlot } = await import('./_effectPipelineHarness.mjs')
const { createPinia } = await import('pinia')
const prototype = window.HTMLDialogElement.prototype
prototype.showModal ??= function () { this.open = true }
prototype.close ??= function () { this.open = false }

const agents = [testAgent('一号'), testAgent('二号')]
const slots = [testSlot('一号'), testSlot('二号'), testSlot('')]
const edits = []
const selections = []
const pets = []
const levels = []
let view
async function click(selector) {
  const button = document.querySelector(selector)
  assert.ok(button, selector)
  button.click()
  await view.settle()
}

try {
  const switcherActions = []
  view = await mountCalculatorComponent('TeamSlotSwitcher', {
    agents, teamSlots: slots, activeIndex: 0, wengines: [], driveDiscs: [],
    onSelect: index => switcherActions.push(['select', index]),
    onImport: index => switcherActions.push(['import', index]),
  })
  await click('.slot-wrap:nth-child(2) .slot-avatar')
  await click('.slot-wrap:nth-child(2) .slot-select')
  await view.setProps({ activeIndex: 1 })
  assert.equal(view.one('.slot-wrap:nth-child(2) [role="tab"]').getAttribute('aria-selected'), 'true')
  assert.equal(view.one('[role=tablist]').getAttribute('aria-label'), '角色切换')
  for (const tab of view.all('[role=tab]')) assert.doesNotMatch(tab.textContent, /编辑中|选中/)
  await click('.slot-wrap:nth-child(2) .slot-avatar-import')
  assert.equal(view.one('.slot-wrap:nth-child(3) .slot-avatar-import'), null)
  await click('.slot-wrap:nth-child(3) .slot-select')
  assert.deepEqual(switcherActions, [['import', 1], ['select', 1], ['import', 1], ['select', 2]])
  console.log('PASS 顶部头像直达对应角色导入，点名称或空槽只切换槽位')
  view.unmount()

  view = await mountCalculatorComponent('ArcadeTeam', {
    agents, slots, active: 1, wengines: [], discs: [], sources: [], previews: [],
    bangboos: [{ id: 'a', name: '测试邦布' }], bangbooId: 'none', refine: 2,
    onSelect: i => selections.push(i),
    onEdit: (...args) => edits.push(args),
    onBangboo: id => pets.push(id),
    'onUpdate:refine': n => levels.push(n),
  }, createPinia())
  const card = view.one('.lineup-card')
  assert.equal(view.all('.lineup-card').length, 3)
  assert.equal(view.all('.lineup-vacant').length, 1)
  assert.equal(view.one('.lineup-badge').textContent, '选中')
  assert.equal(view.one('.lineup-vacant small').textContent, '未选择角色')
  await view.setProps({ active: 2 })
  assert.equal(view.one('.lineup-vacant small').textContent, '已选中此槽位')
  await view.setProps({ active: 1 })
  await click('.lineup-portrait')
  await click('.lineup-card:nth-child(2) .lineup-engine button')
  await click('.lineup-card:first-child .lineup-discs button:nth-child(2)')
  await click('.lineup-card:last-child .arc-primary')
  assert.deepEqual(edits, [[1, 'wengine', undefined], [0, 'disc', 'two'], [2, 'agent', undefined]])

  const stars = view.one('.bangboo-stars')
  assert.equal(stars.querySelectorAll('button:disabled').length, 5)
  await click('.bangboo-choices button')
  await view.setProps({ bangbooId: 'a' })
  await click('.bangboo-stars button:nth-of-type(4)')
  await click('.bangboo-current')
  await click('.bangboo-grid button:last-child')
  await click('.arc-layer-foot .arc-primary')
  await view.setProps({ bangbooId: 'none' })
  assert.equal(stars, view.one('.bangboo-stars'))
  assert.deepEqual(pets, ['a', 'none'])
  assert.deepEqual(levels, [4])
  assert.deepEqual(selections, [0], '邦布不切换编辑角色')
  console.log('PASS 并排三槽、装备直达、邦布与精炼独立于编辑槽位')

  await click('.lineup-tools .arc-btn')
  await click('.lineup-scope button:last-child')
  assert.equal(view.all('.lineup-panels thead th').length, 4)
  await click('.arc-dismiss')
  await click('.lineup-actions button:first-of-type')
  assert.equal(view.all('.lineup-panels thead th').length, 3)
  await click('.arc-layer-foot .arc-primary')
  assert.deepEqual(edits.at(-1), [0, 'panel'])
  assert.equal(view.one('dialog'), null)
  assert.equal(card, view.one('.lineup-card'))
  console.log('PASS 全队与个人面板覆盖显示，进入导入前关闭预览')

  view.unmount()
  view = await mountCalculatorComponent('UnifiedPresetPicker', {
    agents, teamSlots: slots, activeSlot: 1, wengines: [], driveDiscs: [],
    arcade: true, open: false, initialTab: 'disc', initialSet: 'two',
  }, createPinia())
  await view.setProps({ open: true })
  assert.ok(document.querySelector('dialog.arc-preset[open]'))
  assert.match(document.querySelector('.disc-target [aria-pressed="true"]').textContent, /2 件套/)
  await view.setProps({ open: false })
  await view.setProps({ open: true, initialTab: 'agent' })
  assert.match(document.querySelector('.tab-btn.active').textContent, /角色/)
  await view.setProps({ open: false })
  await view.setProps({ open: true, arcade: false, initialTab: 'disc' })
  assert.ok(document.querySelector('.unified-overlay .unified-modal'))
  assert.match(document.querySelector('.tab-btn.active').textContent, /角色/)
  assert.equal(document.querySelector('dialog.arc-preset'), null)
  console.log('PASS 导入直达两件套，普通入口和经典版仍默认打开角色')
} finally {
  view?.unmount()
  await disposeStatsDomHarness()
}
