import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { routerKey } from 'vue-router'
import { useCalculatorBuffStore } from '../src/stores/calculatorBuffs.ts'
import { createEmptyBuffEffect, createEmptyBuffEffectBlock, packFromBlocks } from '../src/utils/buffEffect.ts'

window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
const pinia = createPinia()
const store = useCalculatorBuffStore(pinia)
const originalFetch = globalThis.fetch
const writes = []
const version = '2026-12-20T01:00:00.000Z'
let view
async function mount(name) {
  view?.unmount()
  view = await mountCalculatorComponent('../admin/calculator/' + name, {}, {
    install(app) {
      app.use(pinia)
      app.provide(routerKey, {})
    },
  })
  await view.settle()
}
async function click(selector, text) {
  const button = view.all(selector).find(el => !text || el.textContent.trim() === text)
  assert.ok(button && !button.disabled, text || selector)
  button.click()
  await view.settle()
}
async function edit(selector, value) {
  const input = view.one(selector)
  assert.ok(input, selector)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await view.settle()
}
const id = '#admin-agent-basic input'
const name = '#admin-agent-basic label:nth-child(2) input'
try {
  globalThis.fetch = async (url, init) => {
    const doc = JSON.parse(init.body)
    writes.push([url, init.method, doc.baseUpdatedAt])
    return Response.json({ code: 200, data: { ...doc, updatedAt: version } })
  }
  await store.upsertAgent({ id: 'abc', name: '甲' })
  await store.upsertAgent({ id: 'def', name: '乙' })
  writes.length = 0
  await mount('AdminAgentBuffPanel')
  await click('.admin-sections button', '基础资料')
  await edit(id, 'ABC')
  await click('.submit-btn')
  assert.equal(writes.length, 0)
  await click('.admin-prompt button', '确认更改并保存')
  assert.deepEqual(writes, [['/api/calculator-buffs/agents/abc', 'PUT', version]])
  assert.deepEqual(store.agents.map(agent => agent.id).sort(), ['ABC', 'def'])

  let finish
  store.deleteAgent = async old => {
    await new Promise(resolve => { finish = resolve })
    store.agents = store.agents.filter(agent => agent.id !== old)
  }
  await click('.admin-actions .danger-btn', '删除')
  await click('.buff-confirm button', '确认删除')
  assert.ok(view.one('.admin-actions .danger-btn').disabled)
  await click('.admin-owner')
  assert.equal(view.all('.os-item').length, 1)
  await click('.os-item')
  await edit(name, '删除期间的新输入')
  finish()
  await view.settle()
  assert.equal(view.one(id).value, 'def')
  assert.equal(view.one(name).value, '删除期间的新输入')
  assert.ok(view.one('.submit-btn.modified'))
  await click('.submit-btn')

  store.loadAll = async () => {
    await new Promise(resolve => { finish = resolve })
    store.agents = store.agents.map(agent => ({ ...agent, name: '新数据' }))
  }
  await click('.admin-actions button', '刷新数据')
  assert.ok(view.one('.submit-btn').disabled)
  await edit(name, '刷新期间的新输入')
  finish()
  await view.settle()
  assert.equal(view.one(name).value, '刷新期间的新输入')
  assert.ok(view.one('.submit-btn.modified'))
  assert.match(view.one('.admin-feedback').textContent, /保留/)
  await click('.submit-btn')
  writes.length = 0

  await click('.admin-owner')
  await click('.os-create')
  await edit(id, 'DEF')
  await edit(name, '丙')
  assert.match(view.one('.admin-feedback').textContent, /占用/)
  assert.ok(view.one('.submit-btn').disabled)
  view.one(id).dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))
  await view.settle()
  assert.equal(writes.length, 0)
  await edit(id, 'ghi')
  await click('.submit-btn')
  assert.deepEqual(writes, [['/api/calculator-buffs/agents', 'POST', undefined]])

  const effect = createEmptyBuffEffect({ value: 10, note: '相同说明' })
  const block = createEmptyBuffEffectBlock({ name: '甲', note: '相同说明', effects: [effect] })
  store.driveDiscs = [{
    id: 'disc', name: '套装', twoPieceNote: '', fourPieceNote: '',
    twoPieceEffectBlocks: [block], fourPieceBuffs: packFromBlocks([]),
  }]
  await mount('AdminDriveDiscBuffPanel')
  assert.match(view.one('.buff-description p').textContent, /相同说明/)
  assert.equal(view.one('.buff-row-note'), null)
  await click('.buff-detail .buff-heading button', '编辑块')
  await edit('.buff-edit-dialog[open] textarea', '修改块说明')
  await click('.buff-edit-dialog[open] .primary-btn')
  assert.match(view.one('.buff-row-note').textContent, /相同说明/)
  console.log('通过：角色改名、新建判重、延迟删除和刷新、套装备注去重及保留')
} finally {
  view?.unmount()
  disposePinia(pinia)
  globalThis.fetch = originalFetch
  await disposeStatsDomHarness()
}
