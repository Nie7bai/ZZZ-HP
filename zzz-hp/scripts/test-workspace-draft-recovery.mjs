// 走真实页面 setup、方案事务与草稿分区。面板只提供快照并注入一次恢复中断。
import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { createPinia, disposePinia } from 'pinia'
import { nextTick } from 'vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { getDefaultCalculatorStorage } from '@/utils/calculatorStorage'
import { deleteCatalogItems } from '@/utils/damageCalcCatalog'
import { draftFromScheme } from '@/types/damageCalcHistory'
import { mountVueSetup, loadVueSetupImports } from './_vueSetupHarness.mjs'
import { seedCalculatorStorage, withFixtureCatalog } from './_seedCalculatorStorage.mjs'

globalThis.window = new EventTarget()
globalThis.document = new EventTarget()
const storage = getDefaultCalculatorStorage()
const url = new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url)
const imports = await loadVueSetupImports(url)
for (const [key, method] of [['crisisAssault', 'fetchCrisisAssaultPhases'], ['defense', 'fetchDefenseSeasons'], ['deduction', 'fetchDeductionPhases']]) {
  const api = '@/api/' + key
  imports[api] = { ...imports[api], [method]: async () => [] }
}
const failures = []
async function verify(label, fault, test) {
  const pinia = createPinia()
  const store = useCalculatorBuffStore(pinia)
  store.loaded = true
  store.skillTargetCatalogReady = true
  globalThis.indexedDB = new IDBFactory()
  withFixtureCatalog(storage)
  const entry = {
    name: '原方案', folder: '', order: 0, savedAt: 1, activeSlot: 0, selectedBangbooId: 'none',
    teamSlots: [{ agentId: 'a' }, { agentId: '' }, { agentId: '' }],
    bangbooRefine: 2, panelCalcMode: 'optimal', slots: [{ flow: [] }, { flow: [] }, { flow: [] }],
    panelState: { externalPanel: {}, extraGains: [], enemyInput: { level: 65 } },
  }
  const seed = await seedCalculatorStorage(storage, {data: {store: {schemes: {A: entry}}, loadedSchemeId: 'A'}})
  const id = seed.created[0].entry.id
  if (fault === 'body' || fault === 'healthy') {
    await storage.saveWorkingDraftV4({
      draft: { ...draftFromScheme(seed.created[0].entry, 1), bangbooRefine: 4 },
      expectedDraftRevision: seed.draftRevision,
    })
  }
  const original = await storage.readRestoreSnapshot()
  const get = IDBObjectStore.prototype.get
  const keys = IDBObjectStore.prototype.getAllKeys
  let page
  let panel = { ...entry.panelState, enemyInput: { level: 60 } }
  let failPanel = fault === 'panel'
  try {
    if (fault === 'body' || fault === 'metadata') {
      IDBObjectStore.prototype.get = function(key) {
        if (this.name === 'draft' && key === (fault === 'body' ? 'body' : 'meta')) throw Error('故障注入 ' + key)
        return get.call(this, key)
      }
    }
    if (fault === 'once') {
      IDBObjectStore.prototype.getAllKeys = function(...args) {
        if (this.name === 'draft') {
          IDBObjectStore.prototype.getAllKeys = keys
          throw Error('首次读失败')
        }
        return keys.apply(this, args)
      }
    }
    page = mountVueSetup(url, { plugins: [pinia], imports, expose: [
      'restoreWorkingState', 'panelCalcSectionRef', 'activeHistoryId', 'loadHistoryEntry', 'saveHistoryEntry',
      'overwriteHistoryEntry', 'draftSaveWarning', 'catalogSnapshot', 'refreshCatalogSnapshot', 'captureWorkingDraft',
      'persistWorkingDraftNow', 'hasUnsavedChanges', 'resetPageSchemeConfig', 'discardWorkspaceChanges', 'renameFlow',
      'notifyWorkspaceLeave', 'onCatalogItemsDeleted', 'recoveryNotice', 'bangbooRefine', 'envBuffMode', 'envBuffVersion',
      'envBuffPhaseId', 'envBuffFrontierId', 'envBuffNodeId', 'comparisonSession',
    ] })
    const vm = page.vm
    vm.panelCalcSectionRef = {
      getSnapshot: () => panel, beginRestore() {}, endRestore() {},
      loadSnapshot(value) {
        if (failPanel) { failPanel = false; throw Error('面板中断') }
        panel = value
      },
    }
    await nextTick()
    await vm.restoreWorkingState()
    IDBObjectStore.prototype.get = get
    IDBObjectStore.prototype.getAllKeys = keys
    if (fault && fault !== 'healthy') assert.ok(vm.draftSaveWarning, '未触发预期的启动故障')
    await vm.refreshCatalogSnapshot()
    const save = () => vm.saveHistoryEntry({ name: '保存编辑', folder: '', expected: {},
      expectedFolderRevision: vm.catalogSnapshot.folderRevisions[''] })
    await test({ vm, id, save, original })
    console.log('PASS', label)
  } catch (error) {
    failures.push(label)
    console.error('FAIL', label, error.message)
  } finally {
    IDBObjectStore.prototype.get = get
    IDBObjectStore.prototype.getAllKeys = keys
    page?.unmount()
    disposePinia(pinia)
    storage.close()
  }
}

await verify('正常恢复草稿保留未保存差异，未编辑时不再写回', 'healthy', async ({ vm, id, original }) => {
  assert.deepEqual([vm.activeHistoryId, vm.bangbooRefine, vm.hasUnsavedChanges], [id, 4, true])
  await nextTick()
  await vm.persistWorkingDraftNow()
  assert.deepEqual(await storage.readRestoreSnapshot(), original)
})

await verify('P1 恢复中断不能覆盖正式 65，重试成功才能更新', 'panel', async ({ vm, id, original }) => {
  const claimed = vm.activeHistoryId
  await vm.persistWorkingDraftNow()
  assert.deepEqual(await storage.readRestoreSnapshot(), original)
  const overwrite = await vm.overwriteHistoryEntry(id)
  const record = await storage.readScheme(id)
  assert.deepEqual([claimed, overwrite.ok, record.revision, record.entry.panelState.enemyInput.level], ['', false, 1, 65])
  await vm.restoreWorkingState()
  assert.deepEqual([vm.activeHistoryId, vm.captureWorkingDraft().panelState.enemyInput.level], [id, 65])
  assert.equal((await vm.overwriteHistoryEntry(id)).ok, true)
})

for (const action of ['另存', '加载', '清空']) {
  await verify('P2 首次读取失败且只有版本记录，允许' + action, 'once', async ({ vm, id, save, original }) => {
    assert.ok(original.draftRevision > 0 && !original.draft)
    vm.bangbooRefine = 5
    await nextTick()
    const result = await (action === '另存' ? save() : action === '加载' ? vm.loadHistoryEntry(id) : vm.resetPageSchemeConfig())
    assert.ok(result.ok, result.message)
    const live = await storage.readRestoreSnapshot()
    assert.equal(live.draft, null)
    assert.equal(live.currentSchemeId || '', vm.activeHistoryId)
    assert.equal(live.scheme?.bangbooRefine, action === '另存' ? 5 : action === '加载' ? 2 : undefined)
  })
}

for (const fault of ['body', 'metadata']) {
  await verify('P2 未读 ' + fault + ' 仅另存独立副本，不清除原记录', fault, async ({ vm, id, save, original }) => {
    vm.bangbooRefine = 3
    await nextTick()
    await vm.persistWorkingDraftNow()
    assert.deepEqual(await storage.readRestoreSnapshot(), original)
    const result = await save()
    assert.ok(result.ok, result.message)
    assert.match(result.message, /副本/)
    const copy = (await storage.readCatalogSnapshot()).schemeList.find(item => item.name === '保存编辑')
    assert.equal((await storage.readScheme(copy.id)).entry.bangbooRefine, 3)
    assert.equal((await vm.overwriteHistoryEntry(id)).ok, false)
    const live = await storage.readRestoreSnapshot()
    assert.deepEqual({ ...live, storeRevision: original.storeRevision }, original)
    assert.equal(vm.activeHistoryId, '')
  })
}

for (const failWrite of [false, true]) {
  await verify('P3 删除未编辑的当前方案后 ' + (failWrite ? '暂存失败并重试' : '离开与重开'), '', async ({ vm, id }) => {
    assert.equal((await storage.readRestoreSnapshot()).draft, null)
    const remove = await deleteCatalogItems({ storage, targets: [{ kind: 'scheme', id }] })
    const save = storage.saveWorkingDraftV4
    try {
      if (failWrite) storage.saveWorkingDraftV4 = async () => { throw Error('quota') }
      vm.onCatalogItemsDeleted(remove.deletedSchemeIds, remove.draftUnlink)
      vm.notifyWorkspaceLeave()
      const notice = imports['@/utils/calculatorWorkspaceLock'].workspaceNotice
      const before = notice.value
      await vm.persistWorkingDraftNow()
      vm.notifyWorkspaceLeave()
      assert.match(notice.value, failWrite ? /暂存失败/ : /已暂存/)
      assert.match(before, /待暂存/)
    } finally { storage.saveWorkingDraftV4 = save }
    await vm.persistWorkingDraftNow()
    storage.close()
    const live = await storage.readRestoreSnapshot()
    assert.equal(live.currentSchemeId, null)
    assert.equal(live.draft?.panelState.enemyInput.level, 65)
    assert.equal(live.draft?.loadedSchemeId, '')
    await vm.restoreWorkingState()
    assert.deepEqual([vm.activeHistoryId, vm.hasUnsavedChanges, vm.bangbooRefine], ['', true, 2])
  })
}

await verify('P4 放弃、清空与加载缺省环境共用空白值', '', async ({ vm, id }) => {
  await vm.resetPageSchemeConfig()
  for (const reset of [vm.discardWorkspaceChanges, vm.resetPageSchemeConfig, () => vm.loadHistoryEntry(id)]) {
    vm.envBuffMode = 'crisis'
    await nextTick()
    Object.assign(vm, {envBuffVersion: 'v', envBuffPhaseId: 'p', envBuffFrontierId: 'f', envBuffNodeId: 'n'})
    await nextTick()
    assert.equal(vm.hasUnsavedChanges, true)
    assert.ok((await reset()).ok)
    assert.deepEqual([vm.envBuffMode, vm.envBuffVersion, vm.envBuffPhaseId, vm.envBuffFrontierId, vm.envBuffNodeId,
      vm.hasUnsavedChanges], ['none', '', '', '', '', false])
  }
})

await verify('P4 无来源的编辑清空或放弃后也要重置试算会话', '', async ({ vm }) => {
  assert.ok((await vm.resetPageSchemeConfig()).ok)
  for (const reset of [vm.resetPageSchemeConfig, vm.discardWorkspaceChanges]) {
    const session = vm.comparisonSession
    vm.bangbooRefine = 5
    await nextTick()
    assert.ok((await reset()).ok)
    assert.equal(vm.comparisonSession, session + 1)
    assert.equal(vm.bangbooRefine, 1)
  }
})

await verify('P4 正式方案明确指定的环境仍随方案恢复', '', async ({ vm, save }) => {
  vm.envBuffMode = 'crisis'
  await nextTick()
  vm.envBuffPhaseId = '期数'
  assert.ok((await save()).ok)
  const id = vm.activeHistoryId
  await vm.resetPageSchemeConfig()
  assert.ok((await vm.loadHistoryEntry(id)).ok)
  assert.deepEqual([vm.envBuffMode, vm.envBuffPhaseId, vm.hasUnsavedChanges], ['crisis', '期数', false])
})

await verify('P5 已解绑草稿修改主体再改流程，保留真实解绑原因', '', async ({ vm, id }) => {
  vm.bangbooRefine = 3
  await vm.persistWorkingDraftNow()
  const removed = await deleteCatalogItems({storage, targets: [{ kind: 'scheme', id }]})
  vm.onCatalogItemsDeleted(removed.deletedSchemeIds, removed.draftUnlink)
  vm.bangbooRefine = 4
  await vm.persistWorkingDraftNow()
  assert.equal((await storage.readRestoreSnapshot()).detached, true)
  vm.renameFlow(vm.captureWorkingDraft().flowVariants.activeId, '独立流程')
  await vm.persistWorkingDraftNow()
  storage.close()
  const live = await storage.readRestoreSnapshot()
  assert.deepEqual([live.detached, live.draft.loadedSchemeId, live.draft.bangbooRefine], [true, '', 4])
})

await verify('P5 新草稿只改流程，重开不误报已解绑', '', async ({ vm }) => {
  await vm.resetPageSchemeConfig()
  vm.bangbooRefine = 2
  await vm.persistWorkingDraftNow()
  vm.renameFlow(vm.captureWorkingDraft().flowVariants.activeId, '新流程名')
  await vm.persistWorkingDraftNow()
  storage.close()
  const live = await storage.readRestoreSnapshot()
  await vm.restoreWorkingState()
  assert.deepEqual([!!live.detached, vm.recoveryNotice, vm.captureWorkingDraft().flowVariants.variants[0].name],
    [false, '已恢复上次未保存的编辑', '新流程名'])
})

assert.deepEqual(failures, [])
