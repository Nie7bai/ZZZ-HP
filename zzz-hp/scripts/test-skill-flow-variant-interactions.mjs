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

const group = { id: 'group-g', source: 'custom', agentId: 'alice', name: '测试组 G', members: [] }
const groupH = { ...group, id: 'group-h', name: '测试组 H' }
const g = { id: 'prep-g', skillGroupId: group.id }
const h = { id: 'prep-h', skillGroupId: groupH.id }
const hitH = { id: 'hit-h', ownerAgentId: 'alice', preparedId: h.id, count: 1, staggerPhase: 'normal', critMode: 'expected' }

async function groupDeletion() {
  const storage = getDefaultCalculatorStorage()
  await storage.initializeMigration({ data: {
    store: { version: 4, dirs: {}, schemes: {} },
    customSkills: [], customGroups: [group, groupH],
  } })
  const pinia = createPinia()
  const catalog = useCalculatorBuffStore(pinia)
  await catalog.initializeLocalArchive()
  const remove = catalog.removeCustomSkillGroupDoc
  let pending
  let calls = 0
  catalog.removeCustomSkillGroupDoc = async id => {
    calls += 1
    await new Promise((resolve, reject) => { pending = { resolve, reject } })
    return remove(id)
  }
  const archive = draftArchive('编排 A')
  const view = await mountCalculatorComponent('SkillFlowSection', {
    flowGeneration: 1, flowArchive: archive, flowEditable: true,
    slots: [slot([g, h], [hitH]), slot([g]), slot()],
    teamSlots: [{ agentId: 'alice' }, { agentId: 'bob' }, { agentId: '' }],
    agents: [{ id: 'alice', name: '角色甲' }, { id: 'bob', name: '角色乙' }],
    usedPreparedIds: [new Set(), new Set(), new Set()],
    'onUpdate:slots': slots => { view.state.slots = slots },
  }, pinia, { 'flow-variants': ({ openFlow }) => node('button', { onClick: openFlow }, '切换流程') })
  const groupCard = id => view.all('.tab-prep .sf-card').find(el => el.textContent.includes(id)
    && [...el.querySelectorAll('button')].some(btn => btn.textContent.trim() === '加入'))
  const del = () => button(groupCard(group.name), 'button', '删除')
  try {
    await click(view, 'button', '准备阶段')
    for (const used of [[new Set([g.id]), new Set(), new Set()], [new Set(), new Set([g.id]), new Set()]]) {
      await view.setProps({ usedPreparedIds: used })
      del().click()
      await view.settle()
      assert.match(view.text(), /请先移除编排引用/)
      assert.equal(calls, 0)
    }
    await view.setProps({ usedPreparedIds: [new Set(), new Set(), new Set()] })
    del().click()
    await view.settle()
    assert.ok(document.querySelector('.scheme-confirm-ok'), document.body.textContent.slice(-310))
    await view.setProps({ usedPreparedIds: [new Set(), new Set([g.id]), new Set()] })
    await click(view, '.scheme-confirm-ok')
    assert.equal(calls, 0)
    await view.setProps({ usedPreparedIds: [new Set(), new Set(), new Set()] })
    del().click()
    await view.settle()
    await click(view, '.scheme-confirm-ok')
    assert.equal(calls, 1)
    assert.ok(del().disabled)
    assert.ok(button(groupCard(group.name), 'button', '加入').disabled)
    assert.ok(!button(groupCard(groupH.name), 'button', '加入').disabled)
    const staleLibraryAdd = button(groupCard(group.name), 'button', '加入')
    await click(view, 'button', '切换流程')
    const groupPrepCard = view.all('.sf-card').find(el => el.textContent.includes(group.name)
      && [...el.querySelectorAll('button')].some(btn => btn.textContent.trim() === '加入流程'))
    const stalePreparedAddFlow = button(groupPrepCard, 'button', '加入流程')
    assert.ok(stalePreparedAddFlow.disabled)
    await view.setProps({ flowGeneration: 2, slots: [slot([g, h], [{ ...hitH, count: 4 }]), slot([g]), slot()] })
    pending.resolve()
    for (let i = 0; i < 30 && catalog.findSkillGroup(group.id); i++) await view.settle()
    await view.settle()
    assert.equal(catalog.findSkillGroup(group.id), null)
    assert.equal(calls, 1)
    assert.deepEqual(view.state.slots.map(s => s.prepared.map(x => x.id)), [[h.id], [], []])
    assert.equal(view.state.slots[0].flow[0].count, 4)
    // 已删除组的旧准备项与旧编排行仍可见，但不能继续新增引用
    const preparedIdsBeforeStaleClick = view.state.slots[0].prepared.map(item => item.id)
    staleLibraryAdd.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    stalePreparedAddFlow.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await view.settle()
    assert.deepEqual(view.state.slots[0].prepared.map(item => item.id), preparedIdsBeforeStaleClick)
    assert.equal(view.state.slots[0].flow.length, 1)
    const missingSlots = [slot([g, h], [{ ...hitH, id: 'hit-missing', preparedId: g.id, count: 2 }]), slot(), slot()]
    await view.setProps({ slots: missingSlots })
    assert.match(view.text(), /技能组已删除/)
    const missingFlowCard = view.all('.sf-list--flow .sf-card').find(el => el.textContent.includes('技能组已删除'))
    assert.ok(missingFlowCard)
    const countInput = missingFlowCard.querySelector('input.sf-count')
    assert.ok(countInput)
    countInput.value = '3'
    countInput.dispatchEvent(new Event('input', { bubbles: true }))
    await view.settle()
    assert.equal(view.state.slots[0].flow[0].count, 3)
    const missingPrepCard = view.all('.sf-list .sf-card').find(el => el.textContent.includes('技能组已删除')
      && [...el.querySelectorAll('button')].some(btn => btn.textContent.trim() === '再加一条'))
    assert.ok(missingPrepCard)
    const missingAddFlow = button(missingPrepCard, 'button', '再加一条')
    assert.ok(missingAddFlow.disabled)
    missingAddFlow.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await view.settle()
    assert.equal(view.state.slots[0].prepared.length, 2)
    assert.equal(view.state.slots[0].flow.length, 1)
    button(missingFlowCard, 'button', '移除').click()
    await view.settle()
    assert.equal(view.state.slots[0].flow.length, 0)
    await click(view, 'button', '准备阶段')
    button(groupCard(groupH.name), 'button', '加入').click()
    await view.settle()
    assert.equal(view.state.slots[0].prepared.length, 3)
    const invalidPrepCard = view.all('.tab-prep .sf-card').find(el => el.textContent.includes('技能组已删除'))
    assert.ok(invalidPrepCard)
    button(invalidPrepCard, 'button', '移除').click()
    await view.settle()
    assert.deepEqual(view.state.slots[0].prepared.map(item => item.skillGroupId), [groupH.id, groupH.id])
    await catalog.upsertCustomSkillGroupDoc(group)
    await click(view, 'button', '准备阶段')
    await view.setProps({ slots: [slot([g, h]), slot(), slot()] })
    del().click()
    await view.settle()
    await click(view, '.scheme-confirm-ok')
    pending.reject(new Error('测试目录写入失败'))
    await view.settle()
    assert.match(view.text(), /测试目录写入失败/)
    assert.ok(catalog.findSkillGroup(group.id))
    assert.equal(view.state.slots[0].prepared[0].id, g.id)
    assert.ok(!del().disabled)
    del().click()
    await view.settle()
    await click(view, '.scheme-confirm-ok')
    const newSlots = [slot([g], [hitH]), slot(), slot()]
    await view.setProps({ flowArchive: draftArchive('另一份方案'), flowGeneration: 3, slots: newSlots })
    pending.resolve()
    for (let i = 0; i < 30 && catalog.findSkillGroup(group.id); i++) await view.settle()
    await view.settle()
    assert.equal(catalog.findSkillGroup(group.id), null)
    assert.deepEqual(view.state.slots, newSlots)
    assert.equal(calls, 3)
  } finally {
    pending?.resolve()
    view.unmount()
    disposePinia(pinia)
    storage.close()
  }
}

try {
  await menuAndRename()
  await groupDeletion()
  console.log('多流程真实组件：菜单、改名、删除中的交错操作通过')
} finally {
  await disposeStatsDomHarness()
}
