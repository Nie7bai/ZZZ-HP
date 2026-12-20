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
const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: window.sessionStorage })
let view
async function mount(name, props = {}) {
  view?.unmount()
  view = await mountCalculatorComponent('../admin/calculator/' + name, props, {
    install(app) {
      app.use(pinia)
      app.provide(routerKey, {})
    },
  })
  await view.settle()
}
async function click(selector, label) {
  const target = view.all(selector).find(el => !label || el.textContent.trim() === label)
  assert.ok(target && !target.disabled, label || selector)
  target.click()
  await view.settle()
}
async function input(selector, value) {
  const field = view.one(selector)
  assert.ok(field, selector)
  field.value = value
  field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  await view.settle()
}
const block = (name, value) => createEmptyBuffEffectBlock({
  name, effects: [createEmptyBuffEffect({ stat: 'penRate', kind: 'fixed', value })],
})
const snapshot = {
  scheme: '默认', schemes: [{ name: '默认', entryCount: 1, isDefault: true }],
  groups: ['4号位', '5号位'].map((name, sortOrder) => ({ name, cap: 2, sortOrder, excludedFromTotalRolls: false })),
  entries: [{ id: 't', label: '词条', group: '5号位', perRoll: 1, rollCost: 1,
    cap: 2, enabledByDefault: true, target: 'gain:critRate', sortOrder: 1 }],
}
const requests = []
try {
  globalThis.fetch = async (url, init) => {
    requests.push(init?.method ?? 'GET')
    assert.ok(String(url).includes('/api/affix-preset'))
    return Response.json({ code: 200, data: snapshot })
  }

  // 旧资料可能重复使用相同的块 ID 和效果 ID，两套仍须各自编辑和保存。
  const setBlock = (name, value) => {
    const item = block(name, value)
    item.id = 'blk-legacy'
    item.effects[0].id = 'effect-legacy'
    return item
  }
  store.driveDiscs = ['甲', '乙'].map(name => ({
    name, id: name, twoPieceNote: '', fourPieceNote: '', twoPieceEffectBlocks: [setBlock('2件套', 10)],
    fourPieceBuffs: packFromBlocks([setBlock('4件套', 20)]),
  }))
  const saved = []
  store.upsertDriveDisc = async doc => { saved.push(doc) }
  await mount('AdminDriveDiscBuffPanel')
  const amount = '.buff-detail .buff-amount input'
  const two = '.buff-entries section:first-child .buff-leaf'
  const four = '.buff-entries section:nth-child(2) .buff-leaf'
  assert.equal(view.all('.buff-directory').length, 1)
  assert.equal(view.all('.effect-row').length, 1)
  assert.deepEqual(view.all('.buff-group-title strong').map(e => e.textContent), ['2 件套', '4 件套'])
  assert.match(view.one('.buff-locked').textContent, /自身/)
  await input(amount, '11')
  await click(four)
  assert.equal(view.all('.buff-leaf[aria-current=true]').length, 1)
  assert.equal(view.one(four).getAttribute('aria-current'), 'true')
  assert.equal(view.one(amount).value, '20')
  assert.equal(view.one('.buff-locked'), null)
  assert.ok(view.one('.value-col option[value="teammates"]'))
  await input(amount, '23')
  assert.equal(view.all('.buff-section-dirty').length, 2)
  await click(two)
  assert.match(view.one('.buff-locked').textContent, /自身/)
  assert.equal(view.one(amount).value, '11')
  await click('.admin-sections button', '套装资料与注释')
  await input('.disc-info textarea', '两件备注')
  await click('.disc-info .primary-btn')
  assert.equal(view.one('.disc-info').open, false)
  await click('.admin-owner')
  await click('.os-item:nth-child(2)')
  await click('.draft-guard button', '取消')
  assert.equal(view.one(amount).value, '11')
  await click('.admin-owner')
  await click('.os-item:nth-child(2)')
  await click('.draft-guard button', '保存并继续')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].twoPieceNote, '两件备注')
  assert.equal(saved[0].twoPieceEffects[0].value, 11)
  assert.equal(saved[0].fourPieceBuffs.effectBlocks[0].effects[0].value, 23)
  assert.equal(saved[0].twoPieceEffectBlocks[0].id, 'blk-legacy')
  assert.equal(saved[0].fourPieceBuffs.effectBlocks[0].id, 'blk-legacy')
  assert.equal(view.one('.admin-owner strong').textContent, '乙')
  assert.equal(view.one(amount).value, '10')
  assert.equal(view.all('.buff-section-dirty').length, 0)
  await click('[aria-label="新增4 件套效果块"]')
  assert.equal(view.all('.buff-entries section').length, 3)
  assert.equal(view.one('.buff-locked'), null)
  assert.equal(view.one('.buff-detail .buff-category').textContent, '4 件套')
  await click('[aria-label="新增2 件套效果块"]')
  assert.equal(view.all('.buff-entries section').length, 4)
  assert.match(view.one('.buff-locked').textContent, /自身/)
  await click('.buff-detail .buff-heading button')
  await click('dialog[open] .danger-btn', '删除块')
  await click('dialog[open] .danger-btn', '确认删除')
  assert.equal(view.all('.buff-entries section').length, 3)
  assert.equal(view.one(amount).value, '10')
  await click(four)
  assert.equal(view.one(amount).value, '20')

  await click('.admin-owner')
  await click('.os-create')
  await click('.draft-guard button', '放弃改动')
  await click('.disc-info .primary-btn')
  assert.equal(view.all('.buff-empty-section').length, 2)
  await click('[aria-label="新增4 件套效果块"]')
  assert.equal(view.one('.buff-detail h2').textContent, '4 件套')
  assert.equal(view.one('.buff-locked'), null)
  await input(amount, '18')
  await click('.buff-empty-section')
  assert.match(view.one('.buff-detail h3').textContent, /2 件套/)
  await click('.buff-empty .primary-btn')
  assert.match(view.one('.buff-locked').textContent, /自身/)
  await click(four)
  assert.equal(view.one(amount).value, '18')
  assert.equal(saved.length, 1)

  store.wengines = ['甲', '乙'].map((name, index) => ({
    id: name, name, baseAtk: 1, fixedBuffs: packFromBlocks([]),
    refinementBuffs: [1, 2, 3, 4, 5].map(rank => packFromBlocks([block('精' + rank, rank + index * 10)])),
  }))
  await mount('AdminWengineBuffPanel')
  await click('.admin-ranks button', '精2')
  await click('.admin-owner')
  await click('.os-item:nth-child(2)')
  const rankField = '.admin-buff-body .buff-catalog:nth-child(2) .buff-amount input'
  assert.equal(view.one(rankField).value, '12')
  await click('.copy-refinement')
  await click('.admin-prompt button', '取消')
  assert.equal(view.one(rankField).value, '12')
  await click('.copy-refinement')
  await click('.admin-prompt button', '确认替换')
  assert.equal(view.one(rankField).value, '11')
  assert.equal(view.one('.admin-ranks .modified').textContent, '精2')
  assert.match(view.one('.admin-buff-body .buff-catalog:nth-child(2) .buff-detail .buff-heading h2').textContent, /精2/)
  await click('.admin-owner')
  await click('.os-create')
  await click('.draft-guard button', '放弃改动')
  assert.equal(view.one('.admin-sections [aria-pressed=true]').textContent, '基础资料')

  // 三条同名同值，合并 / 拆开第二、三条后不应跳回第一条。
  const group = createEmptyBuffEffectBlock({
    name: '被动', effects: [12, 12, 12, 7].map(value => createEmptyBuffEffect({ stat: 'penRate', kind: 'fixed', value })),
  })
  await mount('AdminBuffEffectEditor', { modelValue: [group], singleDetail: true })
  await click('.buff-leaf:nth-child(2)')
  await click('.buff-detail .buff-foot .secondary-btn')
  const rows = view.all('.buff-merge-list input')
  assert.equal(rows[1].checked, true)
  assert.equal(rows[3].disabled, true)
  await click('.buff-merge-list label:nth-child(3) input')
  await click('dialog[open] .primary-btn')
  assert.equal(view.all('.buff-leaf').length, 3)
  assert.equal(view.one('.buff-leaf:nth-child(2)').getAttribute('aria-current'), 'true')
  await click('.effect-actions button', '拆开')
  assert.equal(view.all('.buff-leaf').length, 4)
  assert.equal(view.one('.buff-leaf:nth-child(2)').getAttribute('aria-current'), 'true')

  await mount('AdminAffixPresetPanel')
  await input('.preset-group-select', '4号位')
  await input('.preset-group-select', '5号位')
  await click('.preset-heading .primary-btn')
  assert.equal(view.one('.preset-edit select').value, '5号位')
  await input('.preset-edit select', '4号位')
  await click('.preset-edit [aria-label="关闭"]')
  await input('.preset-group-select', 'manage')
  await input('.preset-group-select', '5号位')
  await click('.preset-heading .primary-btn')
  assert.equal(view.one('.preset-edit select').value, '4号位', '手选分组保留')
  await click('.preset-edit [aria-label="关闭"]')
  await input('.group-cap-input', '4')
  await click('.group-cap-apply')
  assert.ok(window.sessionStorage.length > 0)
  await click('.admin-heading button', '重新读取')
  await click('.admin-prompt button', '放弃改动')
  assert.equal(view.one('.save-state').textContent, '无改动')
  assert.equal(window.sessionStorage.length, 0)
  assert.deepEqual(requests, ['GET', 'GET'])
  console.log('驱动盘单目录和分套编辑、未保存保护、音擎档位与复制确认、同名效果合并拆开定位、词条跟组及放弃暂存通过')
} finally {
  view?.unmount()
  disposePinia(pinia)
  globalThis.fetch = originalFetch
  if (previousStorage) Object.defineProperty(globalThis, 'sessionStorage', previousStorage)
  else delete globalThis.sessionStorage
  await disposeStatsDomHarness()
}
