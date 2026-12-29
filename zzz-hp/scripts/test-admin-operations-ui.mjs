import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { routerKey } from 'vue-router'
import { useCalculatorBuffStore } from '../src/stores/calculatorBuffs.ts'

window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
const pinia = createPinia()
const store = useCalculatorBuffStore(pinia)
const originalFetch = globalThis.fetch
const calls = []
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
  field.value = value
  field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  await view.settle()
}

try {
  // 仅允许下列只读夹具。测试中的取消、返回、勾选和预览均不能产生写操作。
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init?.method || 'GET'])
    const ok = data => Response.json({ code: 200, data })
    if (String(url).endsWith('/api/affix-preset')) {
      return ok({
        scheme: '默认',
        schemes: [{ name: '默认', entryCount: 1, isDefault: true }, { name: '另一套', entryCount: 0 }],
        groups: [{ name: '分组甲', cap: 5, sortOrder: 1, excludedFromTotalRolls: false }],
        entries: [{ id: 'test', label: '测试词条', group: '分组甲', perRoll: 1, rollCost: 1,
          cap: 2, enabledByDefault: true, target: 'gain:critRate', sortOrder: 1 }],
      })
    }
    if (String(url).endsWith('/api/shared-schemes/v9/admin/originals')) {
      return ok({ sourceVersion:7, tables: { calculator_shared_scheme_v7: [{ id: 'legacy' }] }, revision: '', archived: false,
        preview: { imported: 1, recoveryCount: 0, unassigned: [], rejected: [], notices: [], conflict: '目标非空' } })
    }
    if (String(url).endsWith('/api/shared-schemes/v9/admin')) {
      return ok({ schemes: [
        { id: 'root', name: '根目录方案', enabled: true },
        { id: 'a', name: '常规', folder: '/队伍/深层', enabled: true },
        { id: 'b', name: '备用', folder: '/队伍/深层', enabled: false, description: '检索用' },
      ] })
    }
    if (String(url).endsWith('/api/admin/nanoka/preview')) {
      return ok({
        counts: { insert: 0, fill: 1, conflict: 1, equal: 0, exists: 0, stale: 0 },
        entries: [
          { kind: 'agent', action: 'fill', name: '角色甲', id: 'a', exists: true,
            fields: [{ key: 'attack', label: '基础攻击', current: null, nanoka: 45, status: 'fill' }] },
          { kind: 'agent', action: 'overwrite', name: '角色乙', id: 'b', exists: true,
            fields: [{ key: 'defence', label: '基础防御', current: 46, nanoka: 55, status: 'conflict' }] },
        ],
      })
    }
    throw new Error('未声明的请求 ' + url)
  }
  store.localArchiveStatus = 'ready'
  store.agents = [{ id: 'a', name: '角色甲' }]
  store.wengines = [{ id: 'a', name: '音擎甲' }]

  await mount('AdminAffixPresetPanel')
  await click('.preset-index nav button:nth-child(2)')
  await input('.group-cap-input', '4')
  await click('.group-cap-apply')
  const cap = '.preset-table--entries tbody td:nth-child(5) input'
  assert.equal(view.one(cap).value, '4')
  await input('.scheme-label select', '另一套')
  assert.equal(view.one('.scheme-label select').value, '默认')
  await click('.admin-prompt button', '取消')
  assert.equal(view.one(cap).value, '4')
  await click('.edit-btn')
  await click('.entry-conditions .buff-choice')
  assert.equal(view.all('dialog[open]').length, 2)
  view.one('.buff-picker-overlay').dispatchEvent(new Event('cancel', { cancelable: true }))
  await view.settle()
  assert.equal(view.all('dialog[open]').length, 1)
  await click('.preset-edit [aria-label="关闭"]')
  assert.equal(view.one(cap).value, '4')
  await click('.admin-heading button', '放弃改动')
  await click('.admin-prompt .danger-btn')
  assert.equal(view.one(cap).value, '2')

  await mount('AdminSharedSchemePanel')
  await click('button', '旧版原件与升级')
  assert.match(view.one('.shared-recovery').textContent, /目标非空/)
  assert.equal(view.all('.shared-recovery .primary-btn').length, 0)
  await click('.admin-work-dialog [aria-label="关闭"]')
  await click('.shared-folders [title="/队伍/深层"]')
  await click('.shared-filters button', '已停用')
  assert.equal(view.all('.shared-open').length, 1)
  await input('.shared-filters input', '检索用')
  await click('.shared-open')
  assert.equal(view.one('.scheme-info h3').textContent, '备用')
  await click('.scheme-info [aria-label="关闭"]')
  await click('.shared-breadcrumb button', '全部预设')
  assert.equal(view.one('.shared-filters input').value, '')
  assert.equal(view.one('.shared-name').textContent, '根目录方案')

  await mount('AdminDamageChainSection', { type: 'normal' })
  const node = () => view.one('.formula-card code').textContent
  const first = node()
  await click('.zone-input button')
  assert.notEqual(node(), first)
  await input('.zone-query input', 'attack')
  assert.ok(view.one('.zone-list nav button'))
  await click('.zone-detail .admin-actions button')
  assert.equal(node(), first)
  assert.equal(view.one('.zone-query input').value, 'attack')

  await mount('AdminBuffImportExportPanel')
  await click('.pick-item input')
  await click('.count-card:nth-child(2)')
  await click('.pick-item input')
  await input('.export-card select', 'all')
  assert.ok(view.one('.export-scope'))
  await input('.export-card select', 'picked')
  await click('.selection-count')
  assert.equal(view.all('.selection-line').length, 2)
  await click('[aria-label="移除 角色甲"]')
  assert.match(view.one('.selection-line').textContent, /音擎甲/)
  await click('.selection-dialog button', '完成')
  assert.equal(view.one('.pick-item input').checked, true)

  // 两次读取乱序完成，后选的文件及其预览必须一致。
  const fileInput = view.one('.import-card input[type=file]')
  function choose(name, text) {
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [Object.assign(new window.File([], name), { text })] })
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
  }
  let finish
  choose('old.json', () => new Promise(resolve => { finish = resolve }))
  choose('new.json', async () => '{"agents":[{"id":"a"}]}')
  await view.settle()
  finish('invalid')
  await view.settle()
  await click('.pair-switch button', '导入 · 已选文件')
  assert.ok(view.one('.data-split.second-pane'))
  assert.match(view.one('.file-choice').textContent, /new.json/)
  assert.match(view.one('.import-card .preview-list').textContent, /角色/)
  await click('.import-card button', '取消')
  assert.equal(view.one('.import-card .primary-btn').disabled, true)
  assert.equal(view.one('.pick-item input').checked, true)
  assert.deepEqual(calls.map(([, method]) => method), ['GET', 'GET', 'GET', 'GET'])

  await mount('AdminNanokaCollectPanel')
  await click('.admin-heading button', '候选 JSON')
  await input('.doc-textarea', '{}')
  await click('.collection-details button', '解析 JSON')
  const checks = () => view.all('.field-row input').map(field => field.checked)
  assert.deepEqual(checks(), [true, false])
  assert.ok(view.one('.data-split.second-pane'))
  await input('.review-tools select', '1')
  assert.equal(view.one('.located').dataset.reviewKey, '1')
  assert.deepEqual(checks(), [true, false])
  await click('.field-row.status-conflict input')
  await input('.review-tools select', '0')
  assert.deepEqual(checks(), [true, true])
  await click('.review-tools button', '清空勾选')
  assert.deepEqual(checks(), [false, false])
  assert.equal(calls.length, 5)
  assert.ok(calls.at(-1)[0].endsWith('/api/admin/nanoka/preview'))
  console.log('管理端词条草稿、嵌套弹窗、共用方案筛选、乘区返回、跨类清单、文件预览和候选定位通过')
} finally {
  globalThis.fetch = originalFetch
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
