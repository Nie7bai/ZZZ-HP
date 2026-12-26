/**
 * P4C2-B 页面接线回归：确认方案库三个入口都等待 IndexedDB 方案包 API，
 * 事务协调、冲突重试与失败保留都留在父页面。
 * 运行：npx vite-node scripts/test-damage-calc-pack-page-wiring.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { resolveObjectURL } from 'node:buffer'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { IDBFactory } from 'fake-indexeddb'
import { bindVueFunctions } from './_vueSetupHarness.mjs'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { requestResult } from '../src/utils/calculatorDirectory.ts'
import { CALCULATOR_STORAGE_SCHEMA, createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { CALCULATOR_LEGACY_STORAGE_KEYS, checkCalculatorStorage, downloadOriginalArchive } from '../src/utils/calculatorStorageMigration.ts'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const read = (rel) => fs.readFileSync(path.join(SCRIPT_DIR, '..', rel), 'utf8')
const section = read('src/components/calculator/DamageCalcHistorySection.vue')
const page = read('src/components/calculator/DamageCalcPage.vue')
const calculator = read('src/views/CharacterCalculatorView.vue')
const sectionScript = section.slice(0, section.indexOf('</script>'))

let failed = 0
let passed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

check('导出全部等待 IDB API', /await exportDamageCalcHistoryFromStorage\(/.test(section))
check(
  '导出所选等待 IDB API',
  /await exportDamageCalcHistoryFromStorage\([\s\S]{0,200}schemeIds: ids/.test(section),
)
check('合并/覆盖走父页面 async prop', /await props\.importSchemePack\(\{ json, mode, expected \}\)/.test(section))
check('共用方案走父页面 async prop', /await props\.useSharedSchemePreset\(preset\)/.test(section))
check('冲突再次提交走父页面', /await props\.retrySchemePack\(\)/.test(section))
check(
  'section 不再同步写旧键',
  !/\b(importDamageCalcHistory|exportDamageCalcHistory|listAllDamageCalcHistory|saveDamageCalcHistory)\(/.test(
    sectionScript,
  ),
)
check('导入有忙状态防重复', /if \(packBusy\.value\) return/.test(section) && /packBusy\.value = true/.test(section))

check('页面走 IndexedDB 覆盖/合并入口', /importDamageCalcHistoryIntoStorage\(/.test(page))
check('页面走共用方案 IndexedDB 入口', /useSharedSchemeIntoStorage\(/.test(page))
check('提交前暂停并等待保存队列', /pauseDraftWrites\(\)[\s\S]{0,120}await waitForDraftWrites\(\)/.test(page))
check(
  '携带页面所见版本',
  /pageSeenPackExpected\(\)/.test(page) && /expected\.draftRevision = savedDraftRevision/.test(page),
)
check(
  '冲突按提示版本重试',
  /packConflictExpected\(expected, error\)/.test(page) && /describePackConflict\(error, action\)/.test(page),
)
const recovery = page.slice(
  page.indexOf('async function restoreCommittedSchemePack('),
  page.indexOf('async function executeSchemePackAction('),
)
check('成功提交和恢复共用唯一读回入口', /return restoreCommittedSchemePack\(\)/.test(page))
check('恢复用严格目录读取而不是吞错', /catalogSnapshot\.value = await readCatalogSnapshot\(\)/.test(page))
check('查到没有草稿和当前方案才显示空白', /else if \(live\.currentSchemeId && live\.scheme\)/.test(recovery))
check('已提交后恢复失败不再提交且暂停旧草稿', /committedSchemePack\.value\) return/.test(page)
  && !/importDamageCalcHistoryIntoStorage\(|useSharedSchemeIntoStorage\(/.test(recovery)
  && /schemePackConflict\.value = \{ message, readOnly: true \}/.test(recovery))
check('再次提交与重试读取分开', /if \(committedSchemePack\.value\) return restoreCommittedSchemePack\(\)/.test(page)
  && /packConflict\.readOnly \? '重试读取' : '再次提交'/.test(section))
check('恢复只采用同一快照版本，不另写草稿', /acceptWorkspaceRevision\(live\.draftRevision\)/.test(recovery) && !/persistWorkingDraftNow\(/.test(recovery)
  && /await getDefaultCalculatorStorage\(\)\.readRestoreSnapshot\(\)/.test(recovery))
check('\u5de5\u4f5c\u533a\u5199\u5165\u7edf\u4e00\u91ca\u653e\u6302\u8d77', /finally \{\s+workspaceBusy = false\s+resumeDraftWrites\(\)/.test(page))
check(
  '共用方案不重复提交选中项',
  !/setCatalogCurrentSchemeId\(\{ currentSchemeId: shared\.loadedId/.test(page),
)
check(
  '接线 props 覆盖三个入口与冲突',
  ['import-scheme-pack', 'use-shared-scheme-preset', 'retry-scheme-pack', 'pack-conflict'].every(
    (name) => page.includes(`:${name}="`),
  ),
)
check('页面不再读旧键方案', !/findDamageCalcHistory|setLoadedSchemeId/.test(page))
check('新库失败或升级受阻时，父页面直接提供取回入口',
  /<button\s+v-if="localArchiveStatus === 'failed' \|\| localArchiveUpgradeBlocked"[^>]*@click="requestOriginalArchive"[^>]*>取回旧版原件/.test(calculator)
  && calculator.includes('await downloadOriginalArchive()'))

const previousFetch = globalThis.fetch
const previousReader = globalThis.FileReader
const previousFactory = globalThis.indexedDB
const previews = new Map()
const imported = []
let library, view, reader
function selectFile(name) {
  const input = document.querySelector('.scheme-file-input')
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name }] })
  input.dispatchEvent(new Event('change'))
  return reader
}
const preview = { errors: [], notices: [], expected: { storeRevision: 7 } }
try {
  const factory = new IDBFactory()
  globalThis.indexedDB = factory
  const { databaseName, version } = CALCULATOR_STORAGE_SCHEMA
  const newer = await requestResult(factory.open(databaseName, version + 1))
  newer.close()
  const openLegacy = factory.open('zzz-hp-calculator-storage', 7)
  const legacyRecord = { entry: { slots: [{ prepared: [{ memberAgents: undefined }] }] } }
  openLegacy.onupgradeneeded = () => openLegacy.result.createObjectStore('schemes').put(legacyRecord, 'old')
  const legacy = await requestResult(openLegacy)
  legacy.close()
  const originals = Object.fromEntries(Object.values(CALCULATOR_LEGACY_STORAGE_KEYS).map(key => [key, '{原文-' + key]))
  for (const [key, value] of Object.entries(originals)) localStorage.setItem(key, value)
  const storage = createCalculatorStorage({ factory })
  await assert.rejects(storage.readVersion(), /打开存档数据库失败/)
  assert.ok((await checkCalculatorStorage({ factory })).legacySource)
  storage.close()
  const originalArchiveError = { value: '' }
  const { requestOriginalArchive } = bindVueFunctions(new URL('../src/views/CharacterCalculatorView.vue', import.meta.url),
    ['requestOriginalArchive'], { downloadOriginalArchive, originalArchiveError, downloadingOriginalArchive: { value: false } })
  let download
  window.HTMLAnchorElement.prototype.click = function () { download = resolveObjectURL(this.href) }
  await requestOriginalArchive()
  assert.equal(originalArchiveError.value, '')
  const recovered = JSON.parse(await download.text())
  assert.deepEqual(recovered.localStorage, originals)
  assert.deepEqual(recovered.undefinedPaths, [
    ['database', 'stores', 'schemes', 'values', '0', 'entry', 'slots', '0', 'prepared', '0', 'memberAgents'],
  ])
  assert.deepEqual(recovered.database, { version: 7, stores: { schemes: {
    keys: ['old'], values: [{ entry: { slots: [{ prepared: [{ memberAgents: null }] }] } }],
  } } })
  check('新版库打开失败后，备用入口仍能原样下载五个旧键和旧库记录', recovered.type === 'zzz-hp-scheme-recovery')

  globalThis.fetch = async () => Response.json({ schemes: [] })
  globalThis.FileReader = class {
    static LOADING = 1
    readAsText(file) { reader = Object.assign(this, { readyState: 1, result: file.name }) }
    abort() { this.aborted = true }
    finish() { this.readyState = 2; return this.onload() }
  }
  let uses = 0
  const success = async () => ({ ok: true })
  view = await mountCalculatorComponent('DamageCalcHistorySection', {
    ref: value => { library = value },
    catalogSnapshot: null, agents: [], wengines: [], driveDiscs: [],
    refreshCatalog: success, saveScheme: success, overwriteScheme: success, clearLoaded: success,
    loadScheme: success, useSharedSchemePreset: () => { uses++; return success() }, retrySchemePack: success,
    previewImport(json) {
      const request = Promise.withResolvers()
      previews.set(json, request)
      return request.promise
    },
    importSchemePack: async request => { imported.push(request); return success() },
  })
  await library.openModal()
  await view.settle()
  const retrieve = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '取回旧版原件')
  check('目录快照缺失时仍可取回旧版原件', retrieve && !retrieve.disabled)
  download = undefined
  retrieve.click()
  for (let retry = 0; retry < 30 && !download; retry++) await view.settle()
  assert.deepEqual(JSON.parse(await download.text()), recovered)
  check('方案库与备用入口取回相同原件并提示下载', document.querySelector('.scheme-header-message')?.textContent.includes('下载'))
  const { useSharedScheme } = bindVueFunctions(new URL('../src/components/calculator/DamageCalcHistorySection.vue', import.meta.url),
    ['useSharedScheme'], { confirmAlways:library.confirmAlways, packBusy:{value:false}, formMessage:{value:''},
      props:view.state, applyPackOutcome:()=>{} })
  await useSharedScheme({name:'预设',payload:{}})
  await view.settle()
  check('取用预设前明确提示替换草稿', uses === 0 && document.querySelector('.scheme-confirm-msg')?.textContent.includes('草稿'))
  document.querySelector('.scheme-confirm-cancel')?.click()
  await view.settle()
  check('取消取用不提交', uses === 0)
  await useSharedScheme({name:'预设',payload:{}})
  await view.settle()
  document.querySelector('.scheme-confirm-ok')?.click()
  await view.settle()
  check('确认取用只提交一次', uses === 1)
  const reading = selectFile('读取中')
  library.closeModal()
  await library.openModal()
  void reading.finish()
  check('关闭重开后，旧读取回调不发起预览', reading.aborted && !previews.size)

  const pending = selectFile('预览中').finish()
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  check('关闭立即释放预览的忙状态', !library.saving)
  library.confirmAlways({ title: '其他操作', message: '保留这次确认' }, () => {})
  previews.get('预览中').resolve(preview)
  await pending
  await view.settle()
  check('按 Escape 后，迟到的预览不会替换新确认', !document.querySelector('.scheme-modal')
    && document.querySelector('.scheme-confirm-title')?.textContent === '其他操作' && !library.saving)
  document.querySelector('.scheme-confirm-cancel').click()
  await library.openModal()
  await view.settle()
  const old = selectFile('旧文件').finish()
  const current = selectFile('新文件').finish()
  previews.get('旧文件').reject(new Error('已失效'))
  await old
  await view.settle()
  check('重选后旧预览失败不显示错误，不释放新预览的忙状态', library.saving
    && !document.querySelector('.scheme-header-message') && !document.querySelector('.scheme-confirm-overlay'))
  previews.get('新文件').resolve(preview)
  await current
  await view.settle()
  check('仅最新预览能发起覆盖确认', !library.saving && !imported.length
    && document.querySelector('.scheme-confirm-msg')?.textContent.includes('新文件'))
  document.querySelector('.scheme-confirm-ok').click()
  await view.settle()
  check('明确确认后仅提交新文件及其预览版本', imported.length === 1
    && imported[0].json === '新文件' && imported[0].expected.storeRevision === 7)
  const waiting = selectFile('已关闭').finish()
  library.closeModal()
  await library.openModal()
  previews.get('已关闭').resolve(preview)
  await waiting
  await view.settle()
  check('关闭重开后旧预览不再弹出覆盖确认', !document.querySelector('.scheme-confirm-overlay') && !library.saving)
  const last = selectFile('卸载前')
  view.unmount()
  view = null
  void last.finish()
  check('卸载后不再读取文件或发起预览', last.aborted && !previews.has('卸载前'))
} finally {
  view?.unmount()
  globalThis.fetch = previousFetch
  if (previousReader) globalThis.FileReader = previousReader
  else delete globalThis.FileReader
  if (previousFactory) globalThis.indexedDB = previousFactory
  else delete globalThis.indexedDB
  await disposeStatsDomHarness()
}

async function playCommittedRecovery({ kind, retry, draftRevision, currentSchemeId, storeRevision = 3, count = 13, hasDraft = true, targetRevision = storeRevision, previousSchemeId = 's:/旧方案' }) {
  const calls = []
  const committedSchemePack = { value: { restoreTarget: true,
    outcome: { ok: true, kind, report: { committedDraftRevision: 4, committedStoreRevision: 3, loadedId: 's:/预设' } },
  } }
  const activeHistoryId = { value: previousSchemeId }
  const comparisonSession = { value: 0 }
  const { applyWorkingSelection } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
    ['applyWorkingSelection'], { comparisonSession, activeHistoryId, setEditorBasis: () => {} },
  )
  const { restoreCommittedSchemePack } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
    ['restoreCommittedSchemePack'],
    {
      committedSchemePack, committedSchemePackBusy: { value: false }, activeHistoryId, comparisonSession,
      historyMessage: { value: '' }, schemePackConflict: { value: null },
      acceptWorkspaceRevision: () => {},
      savedDraftRevision: 0, savedDraftStoreRevision: null, lastPersistedDraft: null, lastSavedPanelState: null,
      draftSaveConflict: { value: null }, draftSaveWarning: { value: '' },
      refreshCatalogSnapshot: async () => {},
      getDefaultCalculatorStorage: () => ({ readRestoreSnapshot: async () => ({
        currentSchemeId, storeRevision, draftRevision,
        scheme: currentSchemeId ? { name: '库内当前方案', loadedSchemeId: currentSchemeId } : null,
        schemeRevision: targetRevision,
        draft: hasDraft ? { loadedSchemeId: 's:/另一页的方案', count } : null,
      }) }),
      setEditorBasis: () => {},
      requireRestorableDraft: (draft) => draft,
      applyWorkingState: async (data, selection) => {
        applyWorkingSelection(selection)
        calls.push(data.count == null ? ['target', selection.id] : ['draft', data.count])
      },
      applyEmptySchemeState: async () => calls.push(['target', '']),
      captureWorkingDraft: () => ({ loadedSchemeId: activeHistoryId.value }),
      clearSchemePackState: () => {},
      resumeDraftWrites: () => {},
      persistWorkingDraftNow: async (...args) => {
        await Promise.resolve()
        calls.push(['persist', ...args])
      },
      describeStorageFailure: (error) => String(error),
    },
  )
  const result = await restoreCommittedSchemePack(retry)
  return { result, calls, comparisonSession: comparisonSession.value }
}
const restoredPreset = await playCommittedRecovery({ kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/预设' })
check('预设重读恢复事务已写入的草稿，绝不补写',
  restoredPreset.result.ok &&
    JSON.stringify(restoredPreset.calls) === JSON.stringify([['draft', 13]]),
  JSON.stringify(restoredPreset.calls))
const restoredOtherTab = await playCommittedRecovery({ kind: 'shared', retry: true, draftRevision: 5, currentSchemeId: 's:/预设' })
check('已有其他页新草稿，恢复同一快照的内容，不用新版号重存预设',
  restoredOtherTab.result.ok && JSON.stringify(restoredOtherTab.calls) === JSON.stringify([['draft', 13]])
    && restoredOtherTab.result.message.includes('较新草稿'))
check('恢复另一份实际打开的草稿时清除原方案对比',
  restoredOtherTab.result.ok && restoredOtherTab.comparisonSession === 1)
const restoredSame = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 5, currentSchemeId: 's:/预设', previousSchemeId: 's:/另一页的方案',
})
check('恢复同一方案正文时保留对比配置，留待有效输入检查',
  restoredSame.result.ok && restoredSame.comparisonSession === 0)
const changed = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/改名后', storeRevision: 4, count: 9,
})
check('当前项变化时只消费原子快照内实际存在的草稿',
  changed.result.ok && JSON.stringify(changed.calls) === JSON.stringify([['draft', 9]]) &&
    !changed.result.message?.includes('较新草稿'))
const reusedPath = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/预设', storeRevision: 5, count: 9,
})
check('重读时同 ID 不能替更早的预设目标证明身份',
  reusedPath.result.ok && JSON.stringify(reusedPath.calls) === JSON.stringify([['draft', 9]]))
const unrelatedDirectoryChange = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/预设', storeRevision: 5, targetRevision: 3,
})
check('无关目录变化不触发草稿补写',
  unrelatedDirectoryChange.result.ok &&
    JSON.stringify(unrelatedDirectoryChange.calls) === JSON.stringify([['draft', 13]]))
const changedWithNewDraft = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 5, currentSchemeId: null, storeRevision: 4,
})
check('目标与草稿同时变化，描述两个事实且不重复补存',
  changedWithNewDraft.result.ok && JSON.stringify(changedWithNewDraft.calls) === JSON.stringify([['draft', 13]]) &&
    changedWithNewDraft.result.message.includes('较新草稿') &&
    !changedWithNewDraft.result.message.includes('已保存在方案库'))
const noDraft = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: null, storeRevision: 4, hasDraft: false,
})
check('预设消失且没有草稿，提示没有可恢复的草稿，不重建预设',
  noDraft.result.ok && JSON.stringify(noDraft.calls) === JSON.stringify([['target', '']]) &&
    noDraft.result.message.includes('没有可恢复的草稿'))
const restoredFile = await playCommittedRecovery({ kind: 'import', retry: true, draftRevision: 4, currentSchemeId: 's:/预设', hasDraft: false })
check('普通文件重读不产生第二次写入',
  restoredFile.result.ok && JSON.stringify(restoredFile.calls) === JSON.stringify([['target', 's:/预设']]))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
