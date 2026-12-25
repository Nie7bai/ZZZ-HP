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
const storage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: window.sessionStorage })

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
  const el = view.all(selector).find(item => !text || item.textContent.trim() === text)
  assert.ok(el && !el.disabled, text || selector)
  el.click()
  await view.settle()
}
async function edit(selector, value) {
  const el = view.one(selector)
  assert.ok(el, selector)
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await view.settle()
}
async function shortcut(selector) {
  const key = new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
  view.one(selector).dispatchEvent(key)
  assert.ok(key.defaultPrevented)
  await view.settle()
}

const block = name => createEmptyBuffEffectBlock({ name, effects: [createEmptyBuffEffect({ value: 10 })] })
const success = data => Response.json({ code: 200, data })
const writes = []
try {
  store.driveDiscs = [{
    id: 'disc', name: '套装', twoPieceNote: '', fourPieceNote: '',
    twoPieceEffectBlocks: [block('甲'), block('乙')], fourPieceBuffs: packFromBlocks([]),
  }]
  let rejectSave = false
  globalThis.fetch = async (url, init) => {
    writes.push([url, init.method, JSON.parse(init.body)])
    return rejectSave ? Response.json({ code: 400, message: '写入失败' }) : success(JSON.parse(init.body))
  }
  await mount('AdminDriveDiscBuffPanel')
  await click('.buff-detail .buff-heading button', '编辑块')
  await edit('.buff-edit-dialog[open] input', '甲改')
  await shortcut('.buff-edit-dialog[open] input')
  assert.equal(writes.length, 0, '弹窗内快捷键不能保存旧内容')
  await click('.buff-edit-dialog[open] .primary-btn')
  assert.equal(view.all('.buff-group-title .buff-section-dirty').length, 1)
  assert.equal(view.one('.buff-group-title .buff-section-dirty').parentElement.querySelector('strong').textContent, '甲改')
  await shortcut('.buff-amount input')
  assert.equal(writes[0][0], '/api/calculator-buffs/drive-discs')
  assert.equal(writes[0][2].twoPieceEffectBlocks[0].name, '甲改')
  assert.equal(view.all('.buff-section-dirty').length, 0)
  await click('.buff-detail .buff-heading button', '编辑块')
  await click('dialog[open] .danger-btn', '删除块')
  await click('dialog[open] .danger-btn', '确认删除')
  assert.equal(view.all('.buff-group-title .buff-section-dirty').length, 0)
  assert.equal(view.all('.buff-section-actions .buff-section-dirty').length, 1)

  await click('.admin-sections button', '套装资料与注释')
  await edit('#admin-drive-disc-basic input', 'Disc')
  await click('.disc-info .primary-btn')
  await click('.submit-btn')
  await click('.admin-prompt button', '取消')
  assert.equal(writes.length, 1)
  rejectSave = true
  await click('.submit-btn')
  await click('.admin-prompt button', '确认更改并保存')
  assert.deepEqual(store.driveDiscs.map(item => item.id), ['disc'])
  assert.ok(view.one('.submit-btn.modified'))
  rejectSave = false
  await click('.submit-btn')
  await click('.admin-prompt button', '确认更改并保存')
  assert.deepEqual(writes.slice(1).map(([url, method]) => [url, method]), [
    ['/api/calculator-buffs/drive-discs/disc', 'PUT'],
    ['/api/calculator-buffs/drive-discs/disc', 'PUT'],
  ])
  assert.deepEqual(store.driveDiscs.map(item => item.id), ['Disc'])
  assert.equal(view.all('.buff-section-dirty').length, 0)

  // 保存并继续期间又有编辑时，不能自动切到另一只邦布。
  store.bangboos = ['one', 'two'].map(id => ({ id, name: id, fixedMods: {}, refinementMods: [] }))
  let respond
  globalThis.fetch = async (url, init) => {
    writes.push([url, init.method, JSON.parse(init.body)])
    return new Promise(resolve => { respond = () => resolve(success(JSON.parse(init.body))) })
  }
  await mount('AdminBangbooBuffPanel')
  await click('.admin-sections button', '基础资料')
  const name = '.admin-doc .field-row .field:nth-child(2) input'
  await edit(name, 'A')
  await click('.admin-owner')
  await click('.os-item:nth-child(2)')
  await click('.draft-guard button', '保存并继续')
  assert.equal(writes.at(-1)[2].name, 'A')
  await edit(name, 'B')
  respond()
  await view.settle()
  assert.equal(view.one(name).value, 'B')
  assert.ok(view.one('.submit-btn.modified'))
  assert.equal(store.bangboos[0].name, 'A')
  await click('.submit-btn')
  assert.equal(writes.at(-1)[2].name, 'B')
  respond()
  await view.settle()
  assert.equal(view.one('.submit-btn.modified'), null)
  assert.equal(store.bangboos[0].name, 'B')

  globalThis.fetch = async () => success({
    scheme: '默认', schemes: [{ name: '默认', entryCount: 0, isDefault: true }], entries: [],
    groups: [{ name: '4号位', cap: 1, sortOrder: 0, excludedFromTotalRolls: false }],
  })
  await mount('AdminAffixPresetPanel')
  const cap = '.preset-table--groups tbody tr:first-child td:nth-child(2) input'
  await edit(cap, '2')
  await edit(cap, '3')
  await mount('AdminAffixPresetPanel')
  assert.equal(view.one(cap).value, '3')
  await edit(cap, '1')
  assert.equal(window.sessionStorage.length, 0)
  console.log('通过：增益弹窗快捷键、块标记、改 ID 取消和失败重试、邦布保存时再编辑、重复编辑草稿恢复')
} finally {
  view?.unmount()
  disposePinia(pinia)
  globalThis.fetch = originalFetch
  if (storage) Object.defineProperty(globalThis, 'sessionStorage', storage)
  else delete globalThis.sessionStorage
  await disposeStatsDomHarness()
}
