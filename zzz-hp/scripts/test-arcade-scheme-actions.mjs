// vite-node --config scripts/_skillFlowInteractionsViteConfig.mjs scripts/test-arcade-scheme-actions.mjs
// 用同名、不同目录的两张卡片验证顶栏与库内入口。存储事务由 v4 系列用例覆盖。
import assert from 'node:assert/strict'
import { createPinia, disposePinia } from 'pinia'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const pinia = createPinia()
const previousFetch = globalThis.fetch
const calls = []
const card = (id, folder) => ({
  id, folder, name: '同名方案', order: 1, savedAt: Date.now(), teamSlots: [], stats: { skillN: 0 },
})
const snapshot = {
  schemeList: [card('current', '队伍甲'), card('other', '')],
  schemeRevisions: { current: 5, other: 2 },
  folderRevisions: { '': 3, 队伍甲: 7 },
  directories: { 队伍甲: { order: 1 } },
  quarantinedSchemes: [],
}
const success = async () => ({ ok: true })
let library
let view
async function click(selector) {
  const button = document.querySelector(selector)
  assert.ok(button, selector)
  button.click()
  await view.settle()
}

try {
  globalThis.fetch = async () => Response.json({ schemes: [] })
  view = await mountCalculatorComponent('DamageCalcHistorySection', {
    ref: value => { library = value },
    arcade: true, activeEntryId: 'current', catalogSnapshot: snapshot,
    agents: [], wengines: [], driveDiscs: [],
    refreshCatalog: async () => {},
    saveScheme: async ({ name }) => { calls.push(['create', name]); return success() },
    overwriteScheme: async (id, revision, expected) => {
      calls.push([id, revision, expected.schemeRevisions[0].folder])
      return success()
    },
    clearLoaded: async () => { calls.push(['clear']); return success() },
    previewImport: async () => { throw new Error('街机版快捷操作不应启动导入') },
    loadScheme: success, importSchemePack: success, useSharedSchemePreset: success, retrySchemePack: success,
  }, pinia)

  assert.match(library.quickSaveTitle, /队伍甲/)
  await library.saveActiveScheme()
  await view.settle()
  assert.equal(document.querySelector('.scheme-modal'), null)
  assert.equal(document.activeElement, document.querySelector('.scheme-confirm-cancel'))
  assert.match(document.querySelector('.scheme-confirm-msg').textContent, /队伍甲/)
  await click('.scheme-confirm-cancel')
  assert.deepEqual(calls, [])
  await library.saveActiveScheme()
  await view.settle()
  // 确认期间刷新快照，仍须传入最初看到的版本。
  await view.setProps({ catalogSnapshot: { ...snapshot, schemeRevisions: { current: 6, other: 2 } } })
  await click('.scheme-confirm-ok')
  assert.deepEqual(calls.pop(), ['current', 5, '队伍甲'])
  assert.ok(document.querySelector('.arc-scheme-notice'))

  await library.openModal()
  await view.settle()
  assert.equal(document.querySelector('.scheme-loaded'), null)
  await click('.scheme-update')
  await click('.scheme-confirm-ok')
  assert.deepEqual(calls.pop(), ['current', 6, '队伍甲'])
  await click('.scheme-lock input')
  await click('.scheme-update')
  assert.deepEqual(calls.pop(), ['current', 6, '队伍甲'])
  await click('.scheme-card .card-save')
  assert.deepEqual(calls.pop(), ['other', 2, ''])
  await click('.scheme-loaded-indicator .loaded-clear')
  assert.match(document.querySelector('.scheme-confirm-msg').textContent, /方案库/)
  await click('.scheme-confirm-cancel')
  assert.deepEqual(calls, [])

  // 顶栏直存遇到冲突时，要能在库内继续重新读取和重试。
  library.closeModal()
  const conflict = { id: 'current', name: '同名方案', message: '版本冲突' }
  await view.setProps({
    overwriteScheme: async () => {
      await view.setProps({ saveConflict: conflict })
      return { ok: false, message: conflict.message }
    },
  })
  await library.saveActiveScheme()
  await view.settle()
  assert.match(document.querySelector('.scheme-conflict-banner').textContent, /重新读取.*重试保存/)
  await view.setProps({ saveConflict: null })
  library.closeModal()
  await view.setProps({ activeEntryId: 'missing' })
  await library.saveActiveScheme()
  await view.settle()
  assert.match(document.querySelector('.scheme-header-message').textContent, /不可用/)
  assert.deepEqual(calls, [])
  library.closeModal()
  await view.setProps({ activeEntryId: '' })
  await library.saveActiveScheme()
  assert.deepEqual(calls, [['create', '新建方案']])
  assert.equal(document.querySelector('.scheme-update').disabled, true)
  await view.setProps({ arcade: false })
  assert.equal(document.querySelector('.scheme-update'), null)
  assert.equal(view.one('.loaded-clear').textContent.trim(), '清空当前配置')
  console.log('PASS 顶栏新建与更新、同名跨目录、版本冻结、卡片覆盖、确认开关、失效引用及经典版')
} finally {
  globalThis.fetch = previousFetch
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
