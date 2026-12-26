import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const { createPinia, disposePinia } = await import('pinia')
const { h: node } = await import('vue')
const { useCalculatorBuffStore } = await import('../src/stores/calculatorBuffs.ts')
const { getDefaultCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
globalThis.indexedDB = new IDBFactory()

function button(host, selector, label) {
  const scope = selector.startsWith('.variant-menu') ? document : host
  const result = [...scope.querySelectorAll(selector)].find(el => el.textContent.trim() === label)
  assert.ok(result, `找不到 ${label}: ${selector}`)
  return result
}

async function click(view, selector, label) {
  const el = label ? button(view.host, selector, label)
    : selector === '.scheme-confirm-ok' ? document.querySelector(selector) : view.one(selector)
  assert.ok(el, `找不到 ${selector}`)
  el.click()
  await view.settle()
  return el
}

const slot = (prepared = [], flow = []) => ({ prepared, flow })
const draftArchive = (name, id = 'initial', extra = true) => ({
  activeId: id,
  variants: [
    { id, name, kind: 'editable', slots: [] },
    ...(extra ? [{ id: 'extra', name: '第二套', kind: 'editable', slots: [] }] : []),
  ],
})

async function menuAndRename() {
  const emit = []
  const view = await mountCalculatorComponent('SkillFlowVariantControls', {
    archive: draftArchive('乙'), busy: false, viewing: true,
    onRename: (...args) => emit.push(['rename', ...args]),
    onRemove: (...args) => emit.push(['remove', ...args]),
  })
  const menu = '.variant-bar button[aria-haspopup=menu]:not(.variant-tab)'
  const rightClick = async () => {
    button(view.host, '.variant-tab', '第二套').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    await view.settle()
  }
  const input = async value => {
    const field = view.one('.variant-form input')
    assert.ok(field)
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await view.settle()
  }
  try {
    await click(view, menu)
    await click(view, '.variant-menu button', '重命名')
    await input('乙未提交')
    const form = view.one('.variant-form')
    await view.setProps({ archive: draftArchive('甲') })
    assert.equal(view.one('.variant-form'), null)
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    assert.deepEqual(emit, [])
    await click(view, menu)
    assert.ok(document.querySelector('.variant-menu'))
    await view.setProps({ archive: draftArchive('甲') })
    assert.equal(document.querySelector('.variant-menu'), null)
    await click(view, menu)
    await click(view, '.variant-menu button', '删除流程')
    const confirm = button(view.host, '.variant-menu button', '删除')
    await view.setProps({ archive: draftArchive('丙', 'different') })
    assert.equal(document.querySelector('.variant-menu'), null)
    confirm.click()
    assert.deepEqual(emit, [])
    await rightClick()
    await click(view, '.variant-menu button', '重命名')
    await input('第二套新名')
    view.one('.variant-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await view.settle()
    assert.deepEqual(emit, [['rename', 'extra', '第二套新名']])
    assert.equal(view.one('.variant-tab[aria-pressed=true]').textContent.trim(), '丙')
    await rightClick()
    await click(view, '.variant-menu button', '删除流程')
    await click(view, '.variant-menu button', '取消')
    assert.equal(emit.length, 1)
    await rightClick()
    await click(view, '.variant-menu button', '删除流程')
    await click(view, '.variant-menu button', '删除')
    assert.deepEqual(emit[1], ['remove', 'extra'])
    await view.setProps({ archive: draftArchive('单套', 'initial', false) })
    await click(view, menu)
    assert.ok(button(view.host, '.variant-menu button', '删除流程').disabled)
  } finally {
    view.unmount()
  }
}

async function retiredGroupSafety() {
  const storage = getDefaultCalculatorStorage()
  const group = { id: 'group-g', source: 'custom', agentId: 'alice', name: '测试组 G', members: [] }
  await seedCalculatorStorage(storage, { data: {
    store: { version: 4, dirs: {}, schemes: {} }, customSkills: [], customGroups: [group],
  } })
  const pinia = createPinia()
  const catalog = useCalculatorBuffStore(pinia)
  await catalog.initializeLocalArchive()
  const skill = { id: 's', name: '普通招式', agentId: 'alice', source: 'preset', damageType: 'normal',
    skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 100 }
  catalog.presetSkills = [skill, { ...skill, id: 'private', name: '私有招式', ownerGroupId: group.id }]
  const prep = { id: 'p', skillId: skill.id, skillSource:skill.source }
  const hit = { id: 'r', skillId: 's', skillSource: 'preset', count: 1, ownerAgentId: 'alice', staggerPhase: 'normal', editorGroupId: 'g' }
  let calls = 0
  catalog.removeCustomSkillGroupDoc = async () => { calls++ }
  const view = await mountCalculatorComponent('SkillFlowSection', {
    flowGeneration: 1, flowArchive: draftArchive('甲'), flowEditable: true,
    slots: [slot([prep], [hit]), slot(), slot()],
    teamSlots: [{ agentId: 'alice' }, { agentId: 'bob' }, { agentId: '' }],
    agents: [{ id: 'alice', name: '角色甲' }, { id: 'bob', name: '角色乙' }],
    'onUpdate:slots': slots => { view.state.slots = slots },
  }, pinia, { 'flow-variants': ({ openFlow }) => node('button', { onClick: openFlow }, '切换流程') })
  try {
    await click(view, '.flow-group-dissolve')
    await click(view, '.sf-list--flow .mini-btn.danger')
    await click(view, 'button', '准备阶段')
    assert.doesNotMatch(view.text(), /测试组 G|私有招式|新建技能组/)
    assert.match(view.text(), /普通招式/)
    await click(view, '.af-prepared .sf-card .danger')
    assert.equal(view.state.slots[0].prepared.length, 0)
    await click(view, '.add-prepared-btn')
    assert.equal(view.state.slots[0].prepared.length, 1)
    await click(view, 'button', '切换流程')
    await click(view, 'button', '加入流程')
    const stale = button(view.host, 'button', '再加一条')
    const next = [slot([{ ...prep, id: 'other' }], [{ ...hit, editorGroupId: undefined, count: 4 }]), slot(), slot()]
    await view.setProps({ flowGeneration: 2, slots: next })
    stale.click()
    await view.settle()
    assert.equal(view.state.slots[0].flow.length, 1)
    assert.equal(view.state.slots[0].flow[0].count, 4)
    assert.equal(calls, 0)
    assert.ok(catalog.findSkillGroup(group.id))
    assert.equal(catalog.findSkill('private'),null)
    assert.equal(catalog.findSkillRecord('private').ownerGroupId, group.id)
    assert.ok(!catalog.skillsForAgent('alice').some(item => item.id === 'private'))
    assert.ok(!catalog.skillsSelectableForGroup('alice').some(item => item.id === 'private'))
    assert.equal((await storage.readCustomSkillsAndGroups()).customGroups[0].id, group.id)
  } finally {
    view.unmount()
    disposePinia(pinia)
    storage.close()
  }
}

try {
  await menuAndRename()
  await retiredGroupSafety()
  console.log('多流程真实组件：菜单、改名、删除、组库保护与跨流程引用通过')
} finally {
  await disposeStatsDomHarness()
}
