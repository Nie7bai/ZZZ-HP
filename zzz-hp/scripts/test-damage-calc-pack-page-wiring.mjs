/**
 * P4C2-B 页面接线回归：确认方案库三个入口都等待 IndexedDB 方案包 API，
 * 父页面负责事务协调和已提交后的只读恢复。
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
check('提交后重读走父页面', /await props\.retrySchemePack\(\)/.test(section))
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
  /pageSeenPackExpected\(/.test(page) && /expected\.draftRevision = confirmedWorkspaceRevision\(\)/.test(page),
)
check(
  '取消冻结重提', !page.includes('packConflictExpected'),
)
const recovery = page.slice(
  page.indexOf('async function restoreCommittedSchemePack('),
  page.indexOf('async function executeSchemePackAction('),
)
check('成功提交和恢复共用唯一读回入口', /return restoreCommittedSchemePack\(\)/.test(page))
check('恢复用严格目录读取而不是吞错', /catalogSnapshot\.value = await readCatalogSnapshot\(\)/.test(page))
check('已提交后恢复失败不再提交且暂停旧草稿', /committedSchemePack\.value\) \{/.test(page)
  && !/importDamageCalcHistoryIntoStorage\(|useSharedSchemeIntoStorage\(/.test(recovery)
  && page.includes('packReadError.value = message'))
check('仅重试提交后读取', page.includes(':retry-scheme-pack="restoreCommittedSchemePack"'))
check('恢复只采用同一快照版本，不另写草稿', /await restoreSnapshot\(live\)/.test(recovery) && !/persistWorkingDraftNow\(/.test(recovery)
  && /await getDefaultCalculatorStorage\(\)\.readRestoreSnapshot\(\)/.test(recovery))
check('\u5de5\u4f5c\u533a\u5199\u5165\u7edf\u4e00\u91ca\u653e\u6302\u8d77', /finally \{\s+replacingWorkspace.value = false\s+workspaceBusy = false\s+resumeDraftWrites\(\)/.test(page))
check(
  '共用方案不重复提交选中项',
  !/setCatalogCurrentSchemeId\(\{ currentSchemeId: shared\.loadedId/.test(page),
)
check(
  '接线 props 覆盖三个入口与重读',
  ['import-scheme-pack', 'use-shared-scheme-preset', 'retry-scheme-pack', 'pack-read-error'].every(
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

async function playCommittedRecovery({ kind, retry, draftRevision, currentSchemeId, storeRevision = 3, count = 13, hasDraft = true, targetRevision = storeRevision, previousSchemeId = 's:/旧方案', loadedId = 's:/预设' }) {
  const calls = []
  const committedSchemePack = { value: { restoreTarget: true,
    outcome: { ok: true, kind, report: { committedDraftRevision: 4, committedStoreRevision: 3, loadedId } },
  } }
  const activeHistoryId = { value: previousSchemeId }
  const comparisonSession = { value: 0 }
  const { applyWorkingSelection } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
    ['applyWorkingSelection'], { comparisonSession, activeHistoryId, setEditorBasis: () => {} },
  )
  const { restoreCommittedSchemePack } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
    ['restoreCommittedSchemePack', 'restoreSnapshot', 'applyWorkspaceSnapshot'],
    {
      committedSchemePack, committedSchemePackBusy: { value: false }, activeHistoryId, comparisonSession,
      historyMessage: { value: '' }, packReadError: { value: null },
      acceptWorkspaceRevision: revision => calls.push(['revision', revision]), markFormalContent: () => {},
      emptyContent: '', formalContent: '',
      workspaceState: { value: 'ready' }, nextTick: async () => {}, applyWorkingSelection,
      draftSaveWarning: { value: '' }, recoveryNotice: { value: '' }, lastPersistedDraft: null,
      refreshCatalogSnapshot: async () => {},
      getDefaultCalculatorStorage: () => ({ readRestoreSnapshot: async () => ({
        currentSchemeId, storeRevision, draftRevision,
        scheme: currentSchemeId ? { name: '库内当前方案', loadedSchemeId: currentSchemeId } : null,
        schemeRevision: targetRevision,
        draft: hasDraft ? { loadedSchemeId: 's:/另一页的方案', count } : null,
      }) }),
      setEditorBasis: () => {},
      calculatorBuffStore: { skillTargetCatalogReady: true },
      ensureWorkspaceCatalog: async () => {},
      draftFromScheme: entry => entry,
      prepareWorkspaceState: entry => entry,
      prepareEmptySchemeState: () => ({}),
      applyWorkingState: async (data, selection) => {
        applyWorkingSelection(selection)
        calls.push(data.count == null ? ['target', selection.id] : ['draft', data.count])
      },
      applyEmptySchemeState: async () => calls.push(['target', '']),
      captureWorkingDraft: () => ({ loadedSchemeId: activeHistoryId.value, panelState: {} }),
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
const restoredPreset = await playCommittedRecovery({ kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/预设', hasDraft: false })
check('共用预设只读取已选正式方案，绝不补写',
  restoredPreset.result.ok &&
    JSON.stringify(restoredPreset.calls) === JSON.stringify([['target', 's:/预设'], ['revision', 4]]),
  JSON.stringify(restoredPreset.calls))
const restoredOtherTab = await playCommittedRecovery({ kind: 'shared', retry: true, draftRevision: 5, currentSchemeId: 's:/预设' })
check('提交后草稿已变化，不接收未知版本也不补写', !restoredOtherTab.result.ok && !restoredOtherTab.calls.length)
const noDraft = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: null, storeRevision: 4, hasDraft: false,
})
check('预设消失不能误清空工作区', !noDraft.result.ok && !noDraft.calls.length)
const restoredFile = await playCommittedRecovery({ kind: 'import', retry: true, draftRevision: 4, currentSchemeId: 's:/预设', hasDraft: false })
check('普通文件重读不产生第二次写入',
  restoredFile.result.ok && JSON.stringify(restoredFile.calls) === JSON.stringify([['target', 's:/预设'], ['revision', 4]]))
for (const previousSchemeId of ['', 's:/原方案']) {
  const blank = await playCommittedRecovery({ kind: 'import', retry: true, draftRevision: 4, currentSchemeId: null,
    loadedId: '', hasDraft: false, previousSchemeId })
  check('整包覆盖后没有选中项，切换为空白、重新试算且不补写草稿 ' + (previousSchemeId || '无来源'),
    blank.result.ok && blank.comparisonSession === 1 &&
    JSON.stringify(blank.calls) === JSON.stringify([['target', ''], ['revision', 4]]))
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
