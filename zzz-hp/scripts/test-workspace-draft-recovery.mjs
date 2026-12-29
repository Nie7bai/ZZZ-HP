import { createEmptyExternalPanel, createEmptyAffixCounts, createEmptyAffixDriveDiscMainStats } from '../src/types/calculatorPanel.ts'
import { computeExternalPanelFromTeamSlot } from '@/utils/affixPanelCalc'
import { testAgent, testSlot } from './_effectPipelineHarness.mjs'
import { convertV8SchemePack } from '@shared/schemeV8Conversion.js'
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
async function verify(label, fault, test, options = {}) {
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
  const schemes = await options.schemes?.({ entry }) ?? { A: entry }
  const seed = await seedCalculatorStorage(storage, {data: { store: { schemes }, loadedSchemeId: options.selected ?? 'A' }})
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
    options.beforeMount?.(store)
    const dependencies = { ...imports }
    for (const [api, method, request] of [
      ['crisisAssault', 'fetchCrisisAssaultPhases', options.fetchPhases],
      ['defense', 'fetchDefenseSeasons', options.fetchDefense],
      ['deduction', 'fetchDeductionPhases', options.fetchDeduction],
      ['bossInfo', 'lookupBossInfo', options.lookupBossInfo],
    ]) {
      const key = '@/api/' + api
      if (request) dependencies[key] = { ...imports[key], [method]: request }
    }
    page = mountVueSetup(url, { plugins: [pinia], imports: dependencies, expose: [
      'previewImport', 'importSchemePack', 'retryPersistWorkingDraft', 'enemyInput', 'crisisPhases', 'currentDefenseSeasons',
      'multiSlotBuffSelection', 'mainSlotBuffSelection', 'buffPickerViewSlotIndex', 'buildBuffCollectContext', 'loadEnvironmentBuffCatalogs', 'buffPickerOpen',
      'restoreWorkingState', 'panelCalcSectionRef', 'activeHistoryId', 'loadHistoryEntry', 'saveHistoryEntry',
      'overwriteHistoryEntry', 'draftSaveWarning', 'catalogSnapshot', 'refreshCatalogSnapshot', 'captureWorkingDraft',
      'persistWorkingDraftNow', 'hasUnsavedChanges', 'resetPageSchemeConfig', 'discardWorkspaceChanges', 'renameFlow',
      'notifyWorkspaceLeave', 'onCatalogItemsDeleted', 'recoveryNotice', 'bangbooRefine', 'envBuffMode', 'envBuffVersion',
      'envBuffPhaseId', 'envBuffFrontierId', 'envBuffNodeId', 'comparisonSession',
      'historySectionRef', 'extraGains', 'schemeSlots', 'slotPanels', 'applyUnifiedImport',
      'teamSlots', 'clearSlot', 'envSchemeNotice', 'envBuffFilterHint', 'battleContext', 'restoreCommittedSchemePack',
      'activeSlot', 'resolveImportPreview', 'configurationCalculationRuntime', 'setSlotPanelActiveSource', 'activeSlotPanels', 'flowSwitchNotice',
    ] })
    const vm = page.vm
    vm.panelCalcSectionRef = {
      getExternalPanelSnapshot: () => panel.externalPanel ?? {}, beginRestore() {}, endRestore() {},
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
    await test({ vm, id, save, original, store, seed })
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


const conflictingSkill = { id: 'incoming-skill', source: 'custom', damageType: 'normal', name: '自建', baseMult: 100,
  multiplierMode: 'fixed', skillTypes: ['basic'] }
function catalogChanged({ entry }) {
  return { A: { ...entry, customSkills: [conflictingSkill] }, B: { ...entry, name: '健康方案' } }
}
function addPreset(store) {
  store.presetSkills = [{ ...conflictingSkill, source: 'preset', name: '同号官方' }]
  withFixtureCatalog(storage, store.presetSkills[0])
}

await verify('R1 打开前发现官方重号仍能改选健康方案', '', async ({ vm, seed, original }) => {
  const healthy = seed.created[1].entry.id
  assert.match(vm.draftSaveWarning, /冲突/)
  assert.equal(vm.activeHistoryId, '')
  await vm.restoreWorkingState()
  assert.deepEqual(await storage.readRestoreSnapshot(), original)
  const load = await vm.loadHistoryEntry(healthy)
  assert.ok(load.ok, load.message)
  assert.equal(vm.activeHistoryId, healthy)
  assert.equal(vm.draftSaveWarning, '')
}, { schemes: catalogChanged, beforeMount: addPreset })

await verify('R1、R7 仅正式来源冲突仍可恢复无冲突草稿，禁止误更新原件', '', async ({ vm, id, store, original, save }) => {
  const draft = { ...draftFromScheme(original.scheme, 1), customSkills: [], bangbooRefine: 5 }
  await storage.saveWorkingDraftV4({ draft, expectedDraftRevision: original.draftRevision })
  const before = await storage.readRestoreSnapshot()
  addPreset(store)
  await vm.restoreWorkingState()
  assert.equal(vm.bangbooRefine, 5)
  assert.equal(vm.activeHistoryId, '')
  assert.deepEqual(vm.captureWorkingDraft().customSkills, [])
  assert.match(vm.recoveryNotice, /来源.*冲突.*另存/)
  assert.equal(vm.draftSaveWarning, '')
  await vm.persistWorkingDraftNow()
  assert.deepEqual(await storage.readRestoreSnapshot(), before)
  const result = await save()
  assert.ok(result.ok,result.message)
  assert.notEqual(vm.activeHistoryId,id)
  assert.deepEqual((await storage.readScheme(id)).entry,original.scheme)
}, { schemes: catalogChanged })

await verify('R1 手动加载失效目标前保留原选中和已落盘的编辑', '', async ({ vm, seed, id }) => {
  const healthy = seed.created[1].entry.id
  vm.bangbooRefine = 5
  await vm.persistWorkingDraftNow()
  const before = await storage.readRestoreSnapshot()
  assert.equal(before.currentSchemeId, healthy)
  assert.equal(before.draft.bangbooRefine, 5)
  const result = await vm.loadHistoryEntry(id)
  assert.equal(result.ok, false)
  assert.match(result.message, /冲突/)
  assert.deepEqual(await storage.readRestoreSnapshot(), before)
  assert.equal(vm.activeHistoryId, healthy)
  assert.equal(vm.bangbooRefine, 5)
}, { schemes: catalogChanged, beforeMount: addPreset, selected: 'B' })

await verify('R1 目录暂时不可用，重试重新获取目录再恢复', '', async ({ vm, id, store }) => {
  assert.match(vm.draftSaveWarning, /目录/)
  let refreshes = 0
  store.refreshPresetSkills = async () => {
    refreshes++
    store.skillTargetCatalogReady = true
  }
  await vm.retryPersistWorkingDraft()
  assert.equal(refreshes, 1)
  assert.equal(vm.activeHistoryId, id)
  assert.equal(vm.draftSaveWarning, '')
}, { beforeMount(store) { store.skillTargetCatalogReady = false } })

// 先挂外层，不能绕开 initializeLocalArchive。模拟已取得独占权限和已加载的公共资料。
async function checkArchiveStartup() {
  const viewUrl = new URL('../src/views/CharacterCalculatorView.vue', import.meta.url)
  const viewImports = await loadVueSetupImports(viewUrl)
  const { ref } = await import('vue')
  const lock = { owned: ref(true), async release() { lock.owned.value = false } }
  const routeName = viewImports['@/utils/calculatorWorkspaceLock'].damageRoute
  viewImports['vue-router'] = { useRoute: () => ({ name: routeName, query: {}, meta: {} }), useRouter: () => ({}) }
  viewImports['@/stores/theme'] = { useThemeStore: () => ({ mode: ref('light') }) }
  viewImports['@/utils/calculatorWorkspaceLock'] = { ...viewImports['@/utils/calculatorWorkspaceLock'], calculatorLease: lock }
  document.body = { style: {} }
  const pinia = createPinia()
  const store = useCalculatorBuffStore(pinia)
  store.loaded = true
  store.skillTargetCatalogReady = true
  globalThis.indexedDB = new IDBFactory()
  const get = IDBObjectStore.prototype.get
  let page, reads = 0
  try {
    await storage.readCatalogSnapshot()
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === 'draft' && key === 'meta') { reads++; throw Error('持续故障') }
      return get.call(this, key)
    }
    page = mountVueSetup(viewUrl, { plugins: [pinia], imports: viewImports, expose: ['workspaceMounted', 'opening'] })
    await page.vm.opening
    assert.deepEqual([page.vm.workspaceMounted, lock.owned.value, reads], [true, true, 0])
    console.log('PASS R2 草稿元数据读取持续失败时外层仍能进入计算页')
  } catch (error) {
    failures.push('R2 外层初始化')
    console.error('FAIL R2', error.message)
  } finally {
    IDBObjectStore.prototype.get = get
    page?.unmount()
    disposePinia(pinia)
    storage.close()
  }
}
await checkArchiveStartup()

for (const revision of [undefined, 42, 1]) {
  await verify('R3 删除来源后处理同一份草稿的版本回执 ' + revision, '', async ({ vm, id, original, save }) => {
    await storage.saveWorkingDraftV4({
      draft: { ...draftFromScheme(original.scheme, revision), bangbooRefine: 4 },
      expectedDraftRevision: original.draftRevision,
    })
    await vm.restoreWorkingState()
    assert.equal(vm.activeHistoryId, revision === 1 ? id : '')
    const removed = await deleteCatalogItems({storage, targets: [{kind:'scheme', id}]})
    assert.ok(removed.draftUnlink)
    vm.onCatalogItemsDeleted(removed.deletedSchemeIds, removed.draftUnlink)
    await vm.refreshCatalogSnapshot()
    vm.bangbooRefine = 5
    await vm.persistWorkingDraftNow()
    const live = await storage.readRestoreSnapshot()
    assert.deepEqual([live.draft.bangbooRefine, live.draft.loadedSchemeId, live.detached], [5, '', true])
    assert.ok((await save()).ok)
    assert.ok((await vm.resetPageSchemeConfig()).ok)
  })
}

await verify('R3 未读草稿的来源被删除，已确认的清空可继续', 'body', async ({ vm, id }) => {
  const removed = await deleteCatalogItems({ storage, targets: [{kind:'scheme', id}] })
  vm.onCatalogItemsDeleted(removed.deletedSchemeIds, removed.draftUnlink)
  assert.ok((await vm.resetPageSchemeConfig()).ok)
  assert.equal((await storage.readRestoreSnapshot()).draft, null)
})

await verify('R3 旧版本删除回执不能授权覆盖后来写入的草稿', 'healthy', async ({ vm, id, original }) => {
  const removed = await deleteCatalogItems({storage, targets: [{kind:'scheme', id}]})
  const newer = await storage.saveWorkingDraftV4({
    expectedDraftRevision: removed.draftUnlink.draftRevision,
    draft: { ...original.draft, loadedSchemeId: '', bangbooRefine: 3 },
  })
  vm.onCatalogItemsDeleted(removed.deletedSchemeIds, removed.draftUnlink)
  vm.onCatalogItemsDeleted(removed.deletedSchemeIds, removed.draftUnlink)
  vm.bangbooRefine = 5
  await vm.persistWorkingDraftNow()
  const live = await storage.readRestoreSnapshot()
  assert.equal(live.draftRevision, newer.draftRevision)
  assert.equal(live.draft.bangbooRefine, 3)
  assert.match(vm.draftSaveWarning, /版本/)
})

for (const count of [1, 2, 3]) {
  await verify('R4 合并后从三人队切到 ' + count + ' 槽，更新与重开不能带入旧队友', '', async ({ vm, original }) => {
    const { SCHEME_PACK_VERSION } = await import('@shared/schemeValidation.js')
    const row = { ...original.scheme, id: 's:/B', name: 'B',
      teamSlots: [{agentId:'D'}, {agentId:''}, {agentId:''}].slice(0,count) }
    const json = JSON.stringify({type:'zzz-hp-schemes',version:SCHEME_PACK_VERSION,dirs:{},exportedAt:1,schemes:{[row.id]:row}})
    const preview = await vm.previewImport(json, 'merge')
    const report = await vm.importSchemePack({json,mode:'merge',expected:preview.expected})
    assert.ok(report.ok, report.message)
    const id = vm.catalogSnapshot.schemeList.find(e => e.name === 'B').id
    const agents = data => data.teamSlots.map(t => t.agentId)
    assert.deepEqual(agents(vm.captureWorkingDraft()), ['a','b','c'])
    assert.ok((await vm.loadHistoryEntry(id)).ok)
    const pageTeam = agents(vm.captureWorkingDraft())
    assert.ok((await vm.overwriteHistoryEntry(id)).ok)
    storage.close()
    const live = await storage.readRestoreSnapshot()
    assert.deepEqual([pageTeam, agents(live.scheme)], [['D','',''],['D','','']])
  }, { schemes: ({ entry }) => ({ A: { ...entry, teamSlots: ['a','b','c'].map(agentId => ({agentId})) } }) })
}

for (const action of ['清空', '切换', '先返回再切换']) {
  const request = Promise.withResolvers()
  let requested = ''
  await verify('R5 场地查询与工作区' + action, '', async ({ vm, seed }) => {
    const { createEmptyBuffEffect } = await import('@/utils/buffEffect')
    const { setBuffEffectEnabled, collectAllBuffEffects } = await import('@/utils/panelBuffCalc')
    const effect = createEmptyBuffEffect({ id:'field',stat:'dmgBonus',value:5,applyTarget:'team',scope:'general',enabledDefault:false })
    vm.crisisPhases = [{ id:'p',version:'2.0',phase:'1',buffs:[],enemies:[{bossName:'A怪',
      fieldBuff:{effectBlocks:[{id:'blk',name:'场地增益',effects:[effect]}]} }] }]
    vm.envBuffMode = 'crisis'
    await nextTick()
    vm.envBuffPhaseId = 'p'
    await nextTick()
    const index = vm.buffPickerViewSlotIndex
    const item = collectAllBuffEffects(vm.buildBuffCollectContext(index)).find(i => i.sourceKey === 'boss-field-A怪')
    setBuffEffectEnabled(vm.multiSlotBuffSelection, index, item.effect.id, item.effect.applyTarget, true)
    await nextTick()
    assert.equal(requested, 'A怪')
    const reply = async () => {
      request.resolve({boss_name:'A怪', defense:2999})
      await nextTick()
      await nextTick()
    }
    if (action === '先返回再切换') {
      await reply()
      assert.equal(vm.enemyInput.defense, 2999)
    }
    const result = action === '清空' ? await vm.resetPageSchemeConfig() : await vm.loadHistoryEntry(seed.created[1].entry.id)
    assert.ok(result.ok, result.message)
    if (action !== '清空') assert.equal(vm.enemyInput.defense, 1111)
    const enemy = structuredClone(vm.captureWorkingDraft().panelState.enemyInput)
    if (action !== '先返回再切换') await reply()
    await vm.persistWorkingDraftNow()
    const live = await storage.readRestoreSnapshot()
    assert.deepEqual(vm.captureWorkingDraft().panelState.enemyInput, enemy)
    assert.equal(live.draft, null)
    assert.equal(vm.hasUnsavedChanges, false)
  }, {
    schemes: ({ entry }) => ({ A:entry, B:{ ...entry,name:'B',panelState:{...entry.panelState,enemyInput:{level:60,defense:1111,bossName:'B怪'}} } }),
    lookupBossInfo(name) { requested = name; return request.promise },
  })
}

for (const cause of ['删除无草稿来源', '旧版无版本', '版本不符']) {
  await verify('R6 ' + cause + '，改主体再改流程后仍有解绑提示', '', async ({ vm, id, original }) => {
    if (cause === '删除无草稿来源') {
      const removed = await deleteCatalogItems({storage, targets:[{kind:'scheme', id}]})
      vm.onCatalogItemsDeleted(removed.deletedSchemeIds, removed.draftUnlink)
    } else {
      await storage.saveWorkingDraftV4({
        draft:{...draftFromScheme(original.scheme, cause === '版本不符' ? 42 : undefined),bangbooRefine:4},
        expectedDraftRevision:original.draftRevision,
      })
      await vm.restoreWorkingState()
      assert.match(vm.recoveryNotice,/来源已删除或版本不符/)
    }
    vm.bangbooRefine = 5
    await vm.persistWorkingDraftNow()
    vm.renameFlow(vm.captureWorkingDraft().flowVariants.activeId,'独立新流程')
    await vm.persistWorkingDraftNow()
    storage.close()
    await vm.restoreWorkingState()
    const live = await storage.readRestoreSnapshot()
    assert.deepEqual([live.detached,live.draft.loadedSchemeId,vm.bangbooRefine],[true,'',5])
    assert.match(vm.recoveryNotice,/已解除关联.*独立编辑/)
  })
}

await verify('R6 版本不符时先只改流程，重开后仍是独立编辑且不重写正文', '', async ({vm, original}) => {
  await storage.saveWorkingDraftV4({
    draft: { ...draftFromScheme(original.scheme, 42), bangbooRefine: 4 },
    expectedDraftRevision: original.draftRevision,
  })
  await vm.restoreWorkingState()
  const put = IDBObjectStore.prototype.put
  let bodyWrites = 0
  try {
    IDBObjectStore.prototype.put = function(value, ...rest) {
      if (this.name === 'draft' && value.part === 'body') bodyWrites++
      return put.call(this, value, ...rest)
    }
    vm.renameFlow(vm.captureWorkingDraft().flowVariants.activeId, '解绑后只改流程')
    await vm.persistWorkingDraftNow()
  } finally {
    IDBObjectStore.prototype.put = put
  }
  storage.close()
  await vm.restoreWorkingState()
  const live = await storage.readRestoreSnapshot()
  assert.deepEqual([bodyWrites, live.detached, live.draft.loadedSchemeId, live.draft.loadedSchemeRevision], [0, true, '', undefined])
  assert.equal(live.draft.flowVariants.variants[0].name, '解绑后只改流程')
  assert.match(vm.recoveryNotice, /已解除关联.*独立编辑/)
})

for (const single of [true,false]) {
  await verify('R7 改回原值后重开不提示未保存 ' + (single ? 'slots' : 'flowVariants'), '', async ({ vm, save }) => {
    assert.ok((await save()).ok)
    const formal = await storage.readScheme(vm.activeHistoryId)
    const entry = { ...formal.entry, name:'对照', id:'x' }
    if (single) {
      entry.slots = entry.flowVariants.variants[0].slots
      delete entry.flowVariants
    }
    const result = await storage.createSchemeV4({entry,makeCurrent:false})
    await vm.refreshCatalogSnapshot()
    assert.ok((await vm.loadHistoryEntry(result.entry.id)).ok)
    const original = vm.bangbooRefine
    vm.bangbooRefine = 4
    await vm.persistWorkingDraftNow()
    assert.equal(vm.hasUnsavedChanges, true)
    vm.bangbooRefine = original
    await vm.persistWorkingDraftNow()
    assert.equal(vm.hasUnsavedChanges, false)
    storage.close()
    await vm.restoreWorkingState()
    assert.deepEqual([vm.bangbooRefine,vm.hasUnsavedChanges,vm.recoveryNotice], [original,false,''])
    vm.renameFlow(vm.captureWorkingDraft().flowVariants.activeId, '确实改名')
    await vm.persistWorkingDraftNow()
    await vm.restoreWorkingState()
    assert.equal(vm.hasUnsavedChanges,true)
  })
}


// 启动和重读时的复合故障，使用随 Pinia 目录就绪状态变化的真实目录绑定。
await verify('R1、R2 原稿未读且招式目录离线，联网后能保留编辑另存', 'body', async ({ vm, store, original, save }) => {
  store.refreshPresetSkills = async () => { store.skillTargetCatalogReady = true }
  vm.bangbooRefine = 5
  const copy = await save()
  assert.ok(copy.ok, copy.message)
  const after = await storage.readRestoreSnapshot()
  assert.equal(after.currentSchemeId, original.currentSchemeId)
  assert.deepEqual(after.draft, original.draft)
  const entry = vm.catalogSnapshot.schemeList.find(e => e.name === '保存编辑')
  assert.equal((await storage.readScheme(entry.id)).entry.bangbooRefine, 5)
}, {
  beforeMount(store) {
    store.skillTargetCatalogReady = false
    storage.attachSkillCatalog(() => ({ready:store.skillTargetCatalogReady, presetSkills:store.presetSkills}))
  },
})

for (const slots of [undefined, {}, [null], [{}, {}, {}, {}], [{agentId:'a'},{},{agentId:'a'}]]) {
  await verify('R4 缺失和非法队伍不能借当前队友或按空队恢复 ' + JSON.stringify(slots), '', async ({ vm, original, id }) => {
    const broken = { ...draftFromScheme(original.scheme, 1), bangbooRefine: 5, teamSlots: slots }
    // 模拟库中已损坏的原件，不能依靠生产写入接口接受损坏输入。
    const put = IDBObjectStore.prototype.put
    try {
      IDBObjectStore.prototype.put = function(value, ...rest) {
        if (this.name === 'draft' && value.part === 'body') value.body.teamSlots = slots
        return put.call(this, value, ...rest)
      }
      await storage.saveWorkingDraftV4({ draft: { ...broken, teamSlots: original.scheme.teamSlots },
        expectedDraftRevision: original.draftRevision })
    } finally {
      IDBObjectStore.prototype.put = put
    }
    const stored = slots === undefined ? await storage.readWorkingDraft() : null
    await vm.restoreWorkingState()
    assert.match(vm.draftSaveWarning,/队伍|槽位/)
    assert.equal(vm.bangbooRefine, 2)
    assert.equal((await vm.overwriteHistoryEntry(id)).ok, false)
    await vm.persistWorkingDraftNow()
    if (stored) {
      assert.deepEqual(await storage.readWorkingDraft(),stored)
    } else {
      assert.equal(vm.activeHistoryId,'')
      const damaged=(await storage.readCatalogSnapshot()).quarantinedSchemes.find(x=>x.sourceKey==='工作草稿')
      assert.ok(damaged)
      const record=await storage.readQuarantineRecord(damaged.id)
      assert.deepEqual(record.raw.find(x=>x.part==='body').body.teamSlots,slots)
      assert.equal((await storage.readWorkingDraft()).draft,null)
      assert.deepEqual((await storage.readScheme(id)).entry,original.scheme)
    }
  })
}

const defense = { seasonId:'season', phase:'01',version:'2.0',frontiers:[{id:'current',title:'第五防线',rooms:[]}] }
for (const order of ['恢复前', '恢复后']) {
  await verify('R5 防卫目录在' + order + '到达，不能改选已下架的防线', '', async ({vm,seed}) => {
    if (order==='恢复前') vm.currentDefenseSeasons = [defense]
    const result = await vm.loadHistoryEntry(seed.created[1].entry.id)
    assert.ok(result.ok,result.message)
    const before = vm.captureWorkingDraft()
    if (order==='恢复后') vm.currentDefenseSeasons = [defense]
    await nextTick()
    await vm.persistWorkingDraftNow()
    assert.equal(vm.envBuffFrontierId,'unavailable')
    assert.deepEqual(vm.captureWorkingDraft().multiSlotBuffSelection,before.multiSlotBuffSelection)
    assert.equal((await storage.readRestoreSnapshot()).draft,null)
  }, {schemes:({entry})=>({A:entry,B:{...entry,name:'B',envBuffMode:'defense',envBuffPhaseId:'season',
    envBuffFrontierId:'unavailable'}})})
}

for (const change of ['其他增益','取消房间']) {
  const second = Promise.withResolvers()
  const calls = []
  await verify('R5 第二间查询中更改' + change, '', async ({vm}) => {
    const {createEmptyBuffEffect} = await import('@/utils/buffEffect')
    const {setBuffEffectEnabled,collectAllBuffEffects} = await import('@/utils/panelBuffCalc')
    const rooms=['A','B'].map((name,i)=>({
      id:name,label:name,battleRooms:[{waves:[{enemies:[{name,isBoss:true}]}]}],
      roomBuff:{recordId:800+i,name,effectBlocks:[{id:'blk'+name,name,effects:[
        createEmptyBuffEffect({ id:name,stat:'dmgBonus',value:5,applyTarget:'team',scope:'general',enabledDefault:false })
      ]}]},
    }))
    vm.currentDefenseSeasons=[{...defense,frontiers:[{...defense.frontiers[0],rooms}]}]
    vm.envBuffMode='defense'
    await nextTick()
    vm.envBuffPhaseId='season'
    await nextTick()
    const i=vm.buffPickerViewSlotIndex
    const items=collectAllBuffEffects(vm.buildBuffCollectContext(i)).filter(item=>item.sourceKey.includes('defense'))
    assert.equal(items.length,2)
    const enable=(item,value)=>setBuffEffectEnabled(vm.multiSlotBuffSelection,i,item.effect.id,item.effect.applyTarget,value)
    enable(items[0],true)
    await nextTick()
    await nextTick()
    enable(items[1],true)
    await nextTick()
    assert.deepEqual(calls,['A','B'])
    if (change==='其他增益') vm.multiSlotBuffSelection.team.stacksByEffectId.unrelated=2
    else enable(items[1],false)
    await nextTick()
    second.resolve({boss_name:'B',defense:2999})
    await nextTick()
    await nextTick()
    assert.equal(vm.enemyInput.defense,change==='其他增益'?2999:1111)
  }, {lookupBossInfo(name) {
    calls.push(name)
    return name==='B'?second.promise:Promise.resolve({boss_name:'A',defense:1111})
  }})
}

for (const source of ['原方案','清空']) {
  await verify('R7 ' + source + '直接改回并重开，不预先另存规范化', '', async ({vm}) => {
    if(source==='清空') assert.ok((await vm.resetPageSchemeConfig()).ok)
    const before = vm.bangbooRefine
    vm.bangbooRefine=4
    await vm.persistWorkingDraftNow()
    vm.bangbooRefine=before
    await vm.persistWorkingDraftNow()
    assert.equal(vm.hasUnsavedChanges,false)
    await vm.restoreWorkingState()
    assert.deepEqual([vm.hasUnsavedChanges, vm.recoveryNotice],[false,''])
  })
}

await verify('R7 旧面板缺少新属性时按页面恢复值比较，改回原配置不误报', '', async ({ vm, original }) => {
  const before = JSON.stringify(original.scheme)
  const level = vm.captureWorkingDraft().panelState.enemyInput.level
  const refine = vm.bangbooRefine
  vm.bangbooRefine = 5
  await vm.persistWorkingDraftNow()
  await vm.restoreWorkingState()
  assert.equal(vm.hasUnsavedChanges, true, '改动须在重开后仍可见')
  vm.bangbooRefine = refine
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges, false)
  await vm.restoreWorkingState()
  assert.equal(vm.captureWorkingDraft().panelState.enemyInput.level, level)
  assert.equal(vm.hasUnsavedChanges, false)
  assert.equal(JSON.stringify((await storage.readRestoreSnapshot()).scheme), before)
}, { schemes: ({entry}) => ({A: {
  ...entry,
  panelState: { ...entry.panelState, extraMods: {}, affixCounts: {} },
  teamSlots: [{agentId:'a',panelSources:{active:'affixDerived',affixDerivedPanel: { ...createEmptyExternalPanel(), atk:2400}}}],
}}) })

for (const [label, change] of Object.entries({
  '第四个空槽': { teamSlots: Array.from({ length: 4 }, () => ({ agentId: '' })) },
  '越界查看槽': { activeSlot: 3 },
  '小数查看槽': { activeSlot: 1.5 },
  '负数查看槽': { activeSlot: -1 },
})) {
  await verify('R4 拒绝' + label + '，覆盖前后正文、草稿和版本不变', 'healthy', async ({id, original}) => {
    await assert.rejects(storage.overwriteSchemeV4({
      schemeId: id, entry: { ...original.scheme, ...change }, expectedSchemeRevision: original.schemeRevision,
      makeCurrent: true, expectedDraftRevision: original.draftRevision,
    }), /槽位/)
    assert.deepEqual(await storage.readRestoreSnapshot(), original)
  })
}

await verify('R4 草稿正文也在写入前拒绝错误队伍和查看槽', 'healthy', async ({original}) => {
  for (const change of [{ activeSlot: 3 }, { teamSlots: [{}, {}, {}, {}] }]) {
    await assert.rejects(storage.saveWorkingDraftV4({
      draft: { ...original.draft, ...change }, expectedDraftRevision: original.draftRevision,
    }), /槽位/)
    assert.deepEqual(await storage.readRestoreSnapshot(), original)
  }
})

const withRoom = { ...defense, frontiers: [{ ...defense.frontiers[0], rooms: [{
  id: 'new', label: '第一间', battleRooms: [], roomBuff: {recordId: 181, name: '未选择', effectBlocks: [{
    id: 'b', name: '新场地', effects: [{id:'effect',stat:'dmgBonus',kind:'fixed',value:10,
      applyTarget:'team',scope:'general',enabledDefault:true}],
  }]},
}] }] }
for (const order of ['恢复前','恢复后']) {
  await verify('R5 有效防线目录在' + order + '到达不修改勾选、不新建草稿', '', async ({vm,seed}) => {
    if (order === '恢复前') vm.currentDefenseSeasons = [withRoom]
    const result = await vm.loadHistoryEntry(seed.created[1].entry.id)
    assert.ok(result.ok,result.message)
    const original = await storage.readRestoreSnapshot()
    if (order === '恢复后') vm.currentDefenseSeasons = [withRoom]
    await nextTick()
    const { collectAllBuffEffects } = await import('@/utils/panelBuffCalc')
    const { isEffectEnabled } = await import('@/utils/buffEffect')
    const effects = collectAllBuffEffects(vm.buildBuffCollectContext(0)).filter(row => row.sourceKey.includes('defense'))
    assert.equal(effects.length,1,'确保目录中的效果真实存在')
    await vm.persistWorkingDraftNow()
    assert.equal(isEffectEnabled(effects[0].effect, vm.multiSlotBuffSelection.team),false)
    assert.equal(vm.hasUnsavedChanges,false)
    assert.deepEqual(await storage.readRestoreSnapshot(),original)
  }, {schemes: ({entry}) => ({A: entry, B:{ ...entry,name:'B',envBuffMode:'defense',
    envBuffPhaseId:'season',envBuffFrontierId:'current' }})})
}
{
  const response=Promise.withResolvers()
  let calls=0
  await verify('R5 启动与打开选择器并发载入环境目录只请求一次', '', async ({vm})=>{
    vm.buffPickerOpen=true
    await nextTick()
    response.resolve([])
    await vm.loadEnvironmentBuffCatalogs()
    assert.equal(calls,1)
  }, { fetchPhases: () => {calls++; return response.promise} })
}

for (const source of ['下架准备项','缺省属性额外增益']) {
  await verify('R7 改回后重开与页面一致 ' + source, '', async ({vm, original})=>{
    const entry = original.scheme
    if (source === '下架准备项') {
      assert.equal(entry.preparation[0].length,1)
      assert.deepEqual(vm.captureWorkingDraft().preparation[0],[])
    } else {
      assert.equal(vm.captureWorkingDraft().panelState.extraGains[0].effects[0].applyTarget,'team')
    }
    vm.bangbooRefine=4
    await vm.persistWorkingDraftNow()
    vm.bangbooRefine=2
    await vm.persistWorkingDraftNow()
    assert.equal(vm.hasUnsavedChanges,false)
    await vm.restoreWorkingState()
    assert.deepEqual([vm.hasUnsavedChanges,vm.recoveryNotice],[false,''])
    assert.deepEqual((await storage.readRestoreSnapshot()).scheme,entry)
  },{schemes:({entry})=>({A: source==='下架准备项'
    ? {...entry, preparation:[[{id:'p', skillId:'fixture-skill',skillSource:'preset'}],[],[]]}
    : {...entry, panelState:{ ...entry.panelState,extraGains:[{id:'g',name:'增益',applySlot:'team',sourceSlot:0,
        effects:[{id:'e',kind:'fixed',stat:'dmgBonus',value:5}]}] }}
  })})
}

for (const source of ['未填写敌人等级', '首次生成效果编号']) {
  await verify('R7 ' + source + '重开以相同面板值比较，不改正式原件', '', async ({vm, original})=>{
    const snapshot=vm.captureWorkingDraft()
    if (source==='未填写敌人等级') assert.equal(snapshot.panelState.enemyInput.level,60)
    else assert.ok(snapshot.panelState.extraGains[0].effects[0].id)
    vm.bangbooRefine=5
    await vm.persistWorkingDraftNow()
    await vm.restoreWorkingState()
    assert.ok(vm.hasUnsavedChanges)
    vm.bangbooRefine=2
    await vm.persistWorkingDraftNow()
    await vm.restoreWorkingState()
    assert.deepEqual(vm.captureWorkingDraft().panelState, snapshot.panelState)
    assert.deepEqual([vm.hasUnsavedChanges,vm.recoveryNotice],[false,''])
    assert.deepEqual((await storage.readRestoreSnapshot()).scheme,original.scheme)
  }, { schemes:({entry})=>({ A:{ ...entry, panelState: {
    ...entry.panelState,
    ...(source==='未填写敌人等级' ? { enemyInput:{level:0} }
      : { extraGains: [{id:'g',name:'增益',applySlot:'team',sourceSlot:0,
          effects:[{kind:'fixed',stat:'dmgBonus',value:5}]}] }),
  }}}) })
}

await verify('N3 读取失败后用编辑器新增增益，重读必须先确认', 'once', async ({vm, original}) => {
  const editorUrl = new URL('../src/components/calculator/ExtraBuffGainEditor.vue', import.meta.url)
  let confirm
  vm.historySectionRef = { confirmAlways: (_, action) => { confirm = action } }
  const editor = mountVueSetup(editorUrl, {
    imports: await loadVueSetupImports(editorUrl),
    props: { modelValue: vm.extraGains, 'onUpdate:modelValue': value => { vm.extraGains = value } },
    expose: ['addGain'],
  })
  try {
    editor.vm.addGain()
    await nextTick()
    assert.equal(vm.extraGains.length, 1)
    const dirty = vm.hasUnsavedChanges
    await vm.retryPersistWorkingDraft()
    assert.deepEqual([dirty, typeof confirm, vm.extraGains.length], [true, 'function', 1])
    assert.equal(vm.captureWorkingDraft().panelState.extraGains.length, 1)
    assert.deepEqual(await storage.readRestoreSnapshot(), original)
    await confirm()
    assert.deepEqual([vm.extraGains.length, vm.hasUnsavedChanges], [0, false])
  } finally { editor.unmount() }
})

await verify('N4 重开时已知草稿版本落后，卡片覆盖也核对原版本', 'healthy', async ({vm, id, original, save}) => {
  await storage.overwriteSchemeV4({
    schemeId: id, expectedSchemeRevision: 1, entry: { ...original.scheme, bangbooRefine: 5 }, makeCurrent: false,
  })
  storage.close()
  await vm.restoreWorkingState()
  await vm.refreshCatalogSnapshot()
  const { catalogExpectedFromSnapshot } = await import('@/utils/damageCalcCatalog')
  const expected = catalogExpectedFromSnapshot(vm.catalogSnapshot, { schemeIds: [id], folderPaths: [''] })
  const revision = vm.catalogSnapshot.schemeRevisions[id]
  assert.deepEqual([vm.activeHistoryId, vm.bangbooRefine, revision], ['', 4, 2])
  assert.equal((await vm.overwriteHistoryEntry(id, revision, expected)).ok, false)
  const live = await storage.readRestoreSnapshot()
  assert.deepEqual([live.schemeRevision, live.scheme.bangbooRefine, live.draft.bangbooRefine], [2, 5, 4])
  assert.ok((await save()).ok)
  assert.notEqual(vm.activeHistoryId, id)
})

await verify('N6 含数字和同值字符串编号的队伍不能替换本机方案', 'healthy', async ({vm, original}) => {
  const { SCHEME_PACK_VERSION } = await import('@shared/schemeValidation.js')
  const row = { ...original.scheme, id:'s:/B', name:'B', activeSlot:1,
    teamSlots:[{agentId:'1001',panelSources:{active:'imported',importedPanel: { ...createEmptyExternalPanel(), atk:2411}}}, {agentId:1001}] }
  const json = JSON.stringify({ type:'zzz-hp-schemes', version:SCHEME_PACK_VERSION, dirs:{}, exportedAt:1,
    schemes:{[row.id]:row}, loadedSchemeId:row.id })
  const preview = await vm.previewImport(json, 'replace')
  const result = await vm.importSchemePack({json, mode:'replace', expected:preview.expected})
  assert.equal(result.ok, false)
  assert.deepEqual(await storage.readRestoreSnapshot(), original)
  await assert.rejects(storage.saveWorkingDraftV4({
    draft: {...original.draft, teamSlots:row.teamSlots}, expectedDraftRevision:original.draftRevision,
  }), /角色编号/)
  assert.deepEqual(await storage.readRestoreSnapshot(), original)
})

await verify('N7 正式覆盖缺面板须整笔拒绝，原件和草稿可重开', 'healthy', async ({id, original}) => {
  const { panelState: _omitted, ...entry } = original.scheme
  await assert.rejects(storage.overwriteSchemeV4({
    schemeId:id, entry, expectedSchemeRevision:1, makeCurrent:true, expectedDraftRevision:original.draftRevision,
  }), /面板/)
  storage.close()
  assert.deepEqual(await storage.readRestoreSnapshot(), original)
})

await verify('N8 只读不到来源时保留已核实的编辑，恢复成独立副本', 'healthy', async ({vm, id, original, save}) => {
  assert.deepEqual([vm.activeHistoryId, vm.bangbooRefine, vm.draftSaveWarning], ['', 4, ''])
  assert.match(vm.recoveryNotice, /来源.*另存/)
  await vm.persistWorkingDraftNow()
  assert.deepEqual(await storage.readRestoreSnapshot(), original)
  assert.ok((await save()).ok)
  assert.notEqual(vm.activeHistoryId, id)
  assert.deepEqual((await storage.readScheme(id)).entry, original.scheme)
}, { beforeMount() {
  const get = IDBObjectStore.prototype.get
  IDBObjectStore.prototype.get = function(key) {
    if (this.name === 'schemes') throw Error('仅阻断来源读取')
    return get.call(this, key)
  }
} })

await verify('N9 删除内容等于初始空白的已保存方案，重开保留解除关联事实', '', async ({vm, save}) => {
  await vm.resetPageSchemeConfig()
  assert.ok((await save()).ok)
  const removed = await deleteCatalogItems({storage, targets:[{kind:'scheme',id:vm.activeHistoryId}]})
  vm.onCatalogItemsDeleted(removed.deletedSchemeIds, removed.draftUnlink)
  await vm.persistWorkingDraftNow()
  storage.close()
  await vm.restoreWorkingState()
  const live = await storage.readRestoreSnapshot()
  assert.deepEqual([live.detached,live.draft?.loadedSchemeId,vm.hasUnsavedChanges],[true,'',false])
  assert.match(vm.recoveryNotice, /独立编辑/)
})

await verify('N10 来源无法应用后只改流程，重开不猜测原方案已删除', '', async ({vm, original, store, id}) => {
  await storage.saveWorkingDraftV4({
    draft:{...draftFromScheme(original.scheme,1), customSkills:[], bangbooRefine:5},
    expectedDraftRevision:original.draftRevision,
  })
  addPreset(store)
  await vm.restoreWorkingState()
  assert.match(vm.recoveryNotice, /冲突/)
  vm.renameFlow(vm.captureWorkingDraft().flowVariants.activeId, '改流程')
  await vm.persistWorkingDraftNow()
  storage.close()
  await vm.restoreWorkingState()
  assert.match(vm.recoveryNotice, /独立编辑/)
  assert.doesNotMatch(vm.recoveryNotice, /已删除|版本不符/)
  assert.equal((await storage.readScheme(id)).revision, 1)
}, { schemes:catalogChanged })

const {defaultAgentBuffDocs} = await import('@/data/calculatorBuffDefaults')
const pair = defaultAgentBuffDocs.slice(0,2)
{
  const agents = [testAgent('a')]
  const wengines = [{id:'w',name:'新音擎',rarity:'A',baseAtk:500,refinementBuffs:[]}]
  const slot = testSlot('a')
  const affix = { affixCounts:{...createEmptyAffixCounts(),atkFlat:8}, affixDriveDiscMainStats:createEmptyAffixDriveDiscMainStats() }
  const oldPanel = computeExternalPanelFromTeamSlot({slot, agents, wengines, driveDiscs:[], overrideAffix:affix})
  assert.equal(oldPanel.atk,2468)
  await verify('v8 直录换音擎后重开，直接切回词条与预览一致，保留原件', '', async ({vm,id}) => {
    assert.equal(vm.activeSlotPanels.a.atk,2500)
    assert.match(vm.flowSwitchNotice,/槽位 1.*词条.*重算/)
    vm.setSlotPanelActiveSource(0,'affixDerived')
    await nextTick()
    assert.equal(vm.activeSlotPanels.a.atk,2968)
    assert.equal(vm.teamSlots[0].panelSources.importedPanel.atk,2500)
    await vm.persistWorkingDraftNow()
    storage.close()
    await vm.restoreWorkingState()
    assert.equal(vm.activeSlotPanels.a.atk,2968)
    assert.equal((await storage.readScheme(id)).entry.teamSlots[0].panelSources.affixDerivedPanel.atk,2468)
  }, {
    beforeMount(store) { store.agents = agents; store.wengines = wengines },
    schemes:async ({entry})=>{
      const A = { ...entry, id:'A', customSkills:[], teamSlots:[{...slot,wengineId:'w'}],
        slotPanels:{a:{active:'imported',importedPanel:{...createEmptyExternalPanel(),atk:2500},
          ...affix,affixDerivedPanel:oldPanel}} }
      return (await convertV8SchemePack({type:'zzz-hp-schemes',version:8,schemes:{A}})).pack.schemes
    },
  })
}
await verify('N11 切换受益角色再切回，不补写未勾选的环境增益', '', async ({vm,seed}) => {
  vm.currentDefenseSeasons = [withRoom]
  assert.ok((await vm.loadHistoryEntry(seed.created[1].entry.id)).ok)
  const before = vm.captureWorkingDraft().multiSlotBuffSelection
  vm.buffPickerViewSlotIndex = 1
  await nextTick()
  vm.buffPickerViewSlotIndex = 0
  await nextTick()
  await vm.persistWorkingDraftNow()
  assert.deepEqual(vm.captureWorkingDraft().multiSlotBuffSelection, before)
  assert.equal((await storage.readRestoreSnapshot()).draft, null)
}, {
  beforeMount(store) { store.agents = pair },
  schemes: ({entry}) => ({A:entry, B:{...entry, name:'B',teamSlots:pair.map(({id})=>({agentId:id})),
    envBuffMode:'defense',envBuffPhaseId:'season',envBuffFrontierId:'current'}}),
})

await verify('N11 环境勾选快照是唯一来源时，恢复和改回后的比较结果一致', '', async ({vm}) => {
  const { collectAllBuffEffects } = await import('@/utils/panelBuffCalc')
  const { SCHEME_PACK_VERSION } = await import('@shared/schemeValidation.js')
  vm.currentDefenseSeasons = [withRoom]
  vm.envBuffMode = 'defense'
  await nextTick()
  vm.envBuffFrontierId = 'current'
  await nextTick()
  const field = collectAllBuffEffects(vm.buildBuffCollectContext(0)).find(item=>item.sourceKey.startsWith('defense-'))
  const check = {sourceKey:field.sourceKey,effects:[{id:field.effect.id, enabled:true, manual:true}]}
  // 导入前页面不在该防线，恢复必须使用目标方案的目录。
  vm.envBuffMode = 'none'
  await nextTick()
  const row = {name:'B',id:'s:/B',folder:'',order:0,savedAt:1,customSkills:[],teamSlots:[{agentId:'a'}],
    selectedBangbooId:'none',bangbooRefine:2,slots:[],panelState:{},envBuffMode:'defense',
    envBuffPhaseId:'season',envBuffFrontierId:'current',envBuffChecks:{team:[check],bySlot:{}}}
  const json = JSON.stringify({type:'zzz-hp-schemes', version:SCHEME_PACK_VERSION, exportedAt:1, dirs:{}, schemes:{[row.id]:row}})
  const preview = await vm.previewImport(json,'merge')
  const result = await vm.importSchemePack({json,mode:'merge',expected:preview.expected})
  assert.ok(result.ok,result.message)
  assert.ok((await vm.loadHistoryEntry(vm.catalogSnapshot.schemeList.find(item=>item.name==='B').id)).ok)
  assert.equal(vm.envBuffFrontierId, 'current')
  assert.equal(vm.multiSlotBuffSelection.team.enabledIds[field.effect.id], true)
  for (const refine of [4,2]) {
    vm.bangbooRefine = refine
    await vm.persistWorkingDraftNow()
    storage.close()
    await vm.restoreWorkingState()
    assert.equal(vm.multiSlotBuffSelection.team.enabledIds[field.effect.id], true)
    assert.equal(vm.hasUnsavedChanges, refine !== 2, '环境勾选恢复后精炼为 ' + refine)
  }
})

await verify('N11 原值再次确认面板导入，忽略时间但仍识别攻击力变化', '', async ({vm,save}) => {
  const panel = atk => ({ ...vm.teamSlots[0], targetSlot: 0, panelSources:
    imports['@/utils/agentPanelSources'].writePanelSource(undefined, 'imported', { atk }, { importedAt: Date.now() }) })
  vm.applyUnifiedImport(panel(2480))
  await nextTick()
  assert.ok((await save()).ok)
  const first = vm.slotPanels.a.provenance.importedAt
  await new Promise(resolve => setTimeout(resolve, 5))
  vm.applyUnifiedImport(panel(2480))
  await nextTick()
  assert.ok(vm.slotPanels.a.provenance.importedAt > first)
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges,false)
  assert.equal((await storage.readRestoreSnapshot()).draft,null)
  vm.applyUnifiedImport(panel(2481))
  await nextTick()
  assert.equal(vm.hasUnsavedChanges,true)
})

await verify('N11 短流程新增再移除唯一一行，重开识别为空流程', '', async ({vm}) => {
  const slots = vm.schemeSlots
  slots[0].flow.push({id:'row',skillId:'test',skillSource:'preset',ownerAgentId:'a',count:1})
  vm.schemeSlots = slots
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges,true)
  vm.schemeSlots = vm.schemeSlots.map(slot=>({...slot,flow:[]}))
  await vm.persistWorkingDraftNow()
  storage.close()
  await vm.restoreWorkingState()
  assert.equal(vm.hasUnsavedChanges,false)
  assert.equal(vm.recoveryNotice,'')
}, { schemes:({entry})=>({ A:{...entry,slots:[]} }) })

await verify('N11 缺省效果编号按实际保留卡片比较，空白字符不产生假修改', '', async ({vm})=>{
  vm.bangbooRefine=4
  await vm.persistWorkingDraftNow()
  vm.bangbooRefine=2
  await vm.persistWorkingDraftNow()
  await vm.restoreWorkingState()
  assert.equal(vm.extraGains[0].id, 'g')
  assert.equal(vm.hasUnsavedChanges, false)
}, {schemes:({entry})=>({A:{...entry,panelState:{...entry.panelState, extraGains:[
  {id:' g ', sourceSlot:0,applySlot:'team',effects:[{kind:'fixed',stat:'dmgBonus',value:5}]},
]}}})})

await verify('N11 不借被剔除的同号卡片忽略显式效果编号的修改', '', async ({vm})=>{
  assert.equal(vm.extraGains[0].effects[0].id,'explicit')
  vm.extraGains[0].effects[0].id='edited'
  await vm.persistWorkingDraftNow()
  await vm.restoreWorkingState()
  assert.equal(vm.extraGains[0].effects[0].id,'edited')
  assert.equal(vm.hasUnsavedChanges,true)
}, {schemes:({entry})=>({A:{...entry,panelState:{...entry.panelState,extraGains:[
  {id:'g',sourceSlot:9,applySlot:'team',effects:[{kind:'fixed',stat:'dmgBonus',value:5}]},
  {id:'g',sourceSlot:0,applySlot:'team',effects:[{kind:'fixed',stat:'dmgBonus',id:'explicit',value:5}]},
]}}})})

// 一份只带环境勾选快照的合法方案。对照勾选与求值，不能只断言页面完成加载。
const { collectAllBuffEffects } = await import('@/utils/panelBuffCalc')
const { isEffectEnabled } = await import('@/utils/buffEffect')
const roomBuff = withRoom.frontiers[0].rooms[0].roomBuff
function environmentEntry(entry, mode, sourceKey) {
  const check = { sourceKey, effects: [{ id: sourceKey + '::b::team::effect', enabled: true, manual: true }] }
  return { ...entry, envBuffMode: mode, envBuffPhaseId: 'season',
    envBuffFrontierId: mode === 'defense' ? 'current' : '', envBuffNodeId: mode === 'deduction' ? 'test' : '',
    envBuffChecks: { team: [check], bySlot: {} } }
}
const defenseEntry = entry => environmentEntry(entry, 'defense', 'defense-buff-181')
function assertEnvironmentEnabled(vm, key) {
  const hit = collectAllBuffEffects(vm.buildBuffCollectContext(0)).find(item => item.sourceKey === key)
  assert.ok(hit, '真实场地目录中应有该效果')
  assert.equal(isEffectEnabled(hit.effect, vm.multiSlotBuffSelection.team), true, '勾选必须参与本次求值')
  assert.equal(vm.envSchemeNotice, '')
}
for (const [mode, key, api, response] of [
  ['defense', 'defense-buff-181', 'fetchDefense', withRoom],
  ['crisis', 'crisis-buff-181', 'fetchPhases', { id:'season', phase:'01', version:'2.0',
    buffs: [{...roomBuff, lines:[]}], enemies:[] }],
  ['deduction', 'deduction-buff-season-test-0', 'fetchDeduction', { periodId:'season', phase:'01',
    nodes: [{type:2, nodeId:'test', name:'节点', buffs:[{ title:'临界', effect_blocks:roomBuff.effectBlocks }], layers:[]}] }],
]) {
  let calls = 0
  const catalog = Promise.withResolvers()
  await verify('R1 冷启动等待当前场地目录 ' + mode, '', async ({vm, original}) => {
    await catalog.promise
    await nextTick()
    assertEnvironmentEnabled(vm, key)
    assert.equal(calls, 1)
    await vm.persistWorkingDraftNow()
    assert.equal(vm.hasUnsavedChanges, false)
    assert.deepEqual(await storage.readRestoreSnapshot(), original)
  }, {
    schemes: ({entry}) => ({ A: environmentEntry(entry, mode, key) }),
    [api](variant) {
      if (variant === 'old') return Promise.resolve([])
      calls++
      setTimeout(() => catalog.resolve([response]), 30)
      return catalog.promise
    },
  })
}

const unrelatedCrisis = Promise.withResolvers()
await verify('R1 仅等待有关目录，手动加载后放弃修改仍使用同一份勾选', '', async ({vm,seed}) => {
  const id = seed.created[1].entry.id
  const loaded = await Promise.race([
    vm.loadHistoryEntry(id),
    new Promise(resolve => {
      const timer = setTimeout(() => resolve({ok:false,message:'加载防卫方案被危局请求阻塞'}), 3000)
      unrelatedCrisis.promise.then(() => clearTimeout(timer))
    }),
  ]).finally(() => unrelatedCrisis.resolve([]))
  assert.ok(loaded.ok, loaded.message)
  assertEnvironmentEnabled(vm, 'defense-buff-181')
  vm.enemyInput.level++
  await vm.persistWorkingDraftNow()
  assert.ok((await vm.discardWorkspaceChanges()).ok)
  assertEnvironmentEnabled(vm, 'defense-buff-181')
  assert.equal(vm.hasUnsavedChanges, false)
}, {
  schemes: ({entry}) => ({ A:entry, B: defenseEntry({...entry, name:'B'}) }),
  fetchPhases: () => unrelatedCrisis.promise,
  fetchDefense: async variant => variant === 'new' ? [withRoom] : [],
})

{
  let online = false
  await verify('R1 目标目录故障不能提交无增益的切换，保留旧编辑后可重试', 'healthy', async ({vm,seed,original}) => {
    const id = seed.created[1].entry.id
    const outcome = await vm.loadHistoryEntry(id)
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /防卫|环境/)
    assert.deepEqual(await storage.readRestoreSnapshot(), original)
    assert.equal(vm.bangbooRefine, 4)
    online = true
    assert.ok((await vm.loadHistoryEntry(id)).ok)
    assertEnvironmentEnabled(vm, 'defense-buff-181')
  }, {
    schemes: ({entry}) => ({ A:entry, B: defenseEntry({...entry, name:'B'}) }),
    fetchDefense: async variant => {
      if (!online) throw Error('网络中断')
      return variant === 'new' ? [withRoom] : []
    },
  })
}
await verify('R1 目录确实没有该房间时保留选择范围并提示缺失', '', async ({vm}) => {
  assert.equal(vm.envBuffFrontierId, 'current')
  assert.match(vm.envSchemeNotice, /1 条效果.*找不到/)
  assert.equal(vm.envBuffFilterHint, vm.envSchemeNotice)
  assert.equal(vm.battleContext.warning, vm.envSchemeNotice)
  assert.equal(vm.hasUnsavedChanges, false)
}, { schemes: ({entry}) => ({ A: defenseEntry(entry) }), fetchDefense: async () => [defense] })

await verify('R1 目录加载完成且记录的期数已下架时才提示期数缺失', '', async ({vm}) => {
  assert.match(vm.envBuffFilterHint, /期数已不可用/)
  assert.equal(vm.battleContext.warning, vm.envBuffFilterHint)
  assert.equal(vm.hasUnsavedChanges, false)
}, { schemes: ({entry}) => ({ A: defenseEntry(entry) }), fetchDefense: async () => [] })

const {createDefaultSkillTalentLevels} = await import('@/utils/skillTalentLevels')
function twoAgents(entry, rank = 0) {
  return { ...entry, teamSlots: pair.map(({id},i) => ({
    agentId:id, rank, skillTalentLevels:{...createDefaultSkillTalentLevels(rank),basic:6+i},
  })) }
}
for (const action of ['改影画','移除角色','重新导入面板']) {
  await verify('R2 ' + action + '不能重置队友的手填等级', '', async ({vm,id}) => {
    const basic = i => vm.captureWorkingDraft().teamSlots[i].skillTalentLevels.basic
    assert.equal(basic(1), 7)
    if (action === '移除角色') vm.clearSlot(0)
    else if (action === '改影画') vm.teamSlots[0].rank = 3
    else vm.applyUnifiedImport({...vm.captureWorkingDraft().teamSlots[0], rank:3, targetSlot:0, panelSources:{active:'imported', importedPanel: { ...createEmptyExternalPanel(), atk:2400}}, skillTalentLevels:{...createDefaultSkillTalentLevels(3), basic:9}})
    await nextTick()
    assert.equal(basic(1), 7)
    if (action !== '移除角色') assert.equal(basic(0), action === '改影画' ? createDefaultSkillTalentLevels(3).basic : 9)
    await vm.persistWorkingDraftNow()
    storage.close()
    await vm.restoreWorkingState()
    assert.equal(basic(1), 7)
    assert.equal((await storage.readScheme(id)).entry.teamSlots[1].skillTalentLevels.basic, 7)
  }, { beforeMount(store) { store.agents=pair }, schemes:({entry})=>({A:twoAgents(entry)}) })
}

const editRoleUrl = new URL('../src/components/calculator/UnifiedPresetPicker.vue',import.meta.url)
const roleImports = await loadVueSetupImports(editRoleUrl)
await verify('R2 仅打开非零影画角色的编辑框不能覆盖技能等级，手动变更影画才重置', '', async ({vm}) => {
  const editor = mountVueSetup(editRoleUrl, {
    props:{open:false,teamSlots:vm.teamSlots,activeSlot:1,agents:defaultAgentBuffDocs.slice(0,3),wengines:[],driveDiscs:[],
      },
    imports:{...roleImports,'@/composables/useArcadeDialog':{useArcadeDialog:()=>({})}},
    expose:['selected','draftSkillTalentLevels','pickAgent'],
  })
  try {
    editor.props.open=true
    await nextTick()
    assert.equal(editor.vm.selected.rank, 1)
    assert.equal(editor.vm.draftSkillTalentLevels.basic, 7)
    editor.vm.selected.rank=3
    await nextTick()
    assert.equal(editor.vm.draftSkillTalentLevels.basic, createDefaultSkillTalentLevels(3).basic)
    editor.vm.pickAgent(defaultAgentBuffDocs[2].id)
    await nextTick()
    assert.equal(editor.vm.draftSkillTalentLevels.basic, 14, '换人不改影画和已有等级')
    editor.props.open=false
    await nextTick()
    editor.props.open=true
    await nextTick()
    assert.equal(editor.vm.draftSkillTalentLevels.basic, 7)
  } finally { editor.unmount() }
}, {beforeMount(store){store.agents=pair},schemes:({entry})=>({A:twoAgents(entry,1)})})

for (const mode of ['默认关闭','层数与职业条件']) {
  const field = structuredClone(withRoom)
  const effects = field.frontiers[0].rooms[0].roomBuff.effectBlocks[0].effects
  if (mode !== '默认关闭') {
    effects[0] = {...effects[0],kind:'stacked',valuePerStack:5,maxStacks:5,defaultStacks:2}
    effects.push({...effects[0], id:'conditional', teamProfession:pair[0].profession || '强攻',applyTarget:'self'})
  }
  await verify('R3 未勾选环境效果的' + mode + '不能让改回原值的方案误报未保存', '', async ({vm,seed}) => {
    vm.currentDefenseSeasons=[field]
    assert.ok((await vm.loadHistoryEntry(seed.created[1].entry.id)).ok)
    await nextTick()
    const before=vm.captureWorkingDraft()
    assert.equal(collectAllBuffEffects(vm.buildBuffCollectContext(0)).filter(x => x.sourceKey==='defense-buff-181').length,effects.length)
    assert.equal(vm.hasUnsavedChanges, false)
    for (const rank of [1,0]) {
      vm.teamSlots[0].rank=rank
      await nextTick()
      await vm.persistWorkingDraftNow()
      if (rank) assert.equal(vm.hasUnsavedChanges,true)
    }
    assert.deepEqual(vm.captureWorkingDraft().multiSlotBuffSelection,before.multiSlotBuffSelection)
    assert.equal(vm.hasUnsavedChanges,false)
    // 中间编辑已暂存，恢复时不能再出现中途的影画或多余的环境选择。
    const current = await storage.readRestoreSnapshot()
    assert.equal(current.draft?.teamSlots[0].rank, 0)
    assert.deepEqual(current.draft.multiSlotBuffSelection, before.multiSlotBuffSelection)
    storage.close()
    await vm.restoreWorkingState()
    assert.equal(vm.hasUnsavedChanges,false)
  }, {
    beforeMount(store) { store.agents=pair },
    schemes:({entry})=>({A:entry,B:{...twoAgents(entry),name:'B',
      teamSlots:pair.map(a=>({agentId:a.id,rank:0,skillTalentLevels:createDefaultSkillTalentLevels(0)})),
      envBuffMode:'defense',envBuffPhaseId:'season',envBuffFrontierId:'current'}}),
  })
}

await verify('R1 按槽位恢复草稿，正式基准也必须等待目录，重开不能把手动关闭改回开启', 'healthy', async ({vm})=>{
  const eid = 'defense-buff-181::b::self::effect'
  const selection = vm.multiSlotBuffSelection.bySlot[0]
  assert.equal(selection?.enabledIds[eid],true)
  assert.equal(selection.manualTouchedIds[eid],true)
  vm.bangbooRefine=2
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges,false)
  selection.enabledIds[eid]=false
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges,true)
  storage.close()
  await vm.restoreWorkingState()
  assert.equal(vm.multiSlotBuffSelection.bySlot[0].enabledIds[eid],false)
  assert.equal(vm.hasUnsavedChanges,true)
  assert.ok((await vm.discardWorkspaceChanges()).ok)
  assert.equal(vm.multiSlotBuffSelection.bySlot[0].enabledIds[eid],true)
}, {
  schemes:({entry})=>{
    const saved=defenseEntry(entry)
    const [card]=saved.envBuffChecks.team
    card.effects[0].id='defense-buff-181::b::self::effect'
    saved.envBuffChecks={team:[],bySlot:{0:[card]}}
    return {A:saved}
  },
  fetchDefense:async variant=>{
    if (variant==='old') return []
    const field=structuredClone(withRoom)
    field.frontiers[0].rooms[0].roomBuff.effectBlocks[0].effects[0].applyTarget='self'
    await new Promise(resolve=>setTimeout(resolve,35))
    return [field]
  },
})

await verify('R3 已选场地同块有未满足的职业条件时，不补写关闭，手动层数继续保留', '', async ({vm})=>{
  const key='defense-buff-181::b::team::effect'
  const effects = collectAllBuffEffects(vm.buildBuffCollectContext(0)).filter(x=>x.sourceKey==='defense-buff-181')
  assert.equal(effects.length, 2)
  const before=vm.captureWorkingDraft().multiSlotBuffSelection
  assert.equal(before.team.enabledIds[key],true)
  assert.equal(before.team.stacksByEffectId[key],3)
  for (const n of [1,0]) {
    vm.teamSlots[0].rank=n
    await nextTick()
  }
  await vm.persistWorkingDraftNow()
  assert.deepEqual(vm.captureWorkingDraft().multiSlotBuffSelection, before)
  assert.equal(vm.hasUnsavedChanges,false)
  assert.equal((await storage.readRestoreSnapshot()).draft,null)
  vm.multiSlotBuffSelection.team.stacksByEffectId[key]=4
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges,true)
  storage.close()
  await vm.restoreWorkingState()
  assert.equal(vm.multiSlotBuffSelection.team.stacksByEffectId[key],4)
  assert.equal(vm.hasUnsavedChanges,true)
}, {
  beforeMount(store){store.agents=pair},
  schemes: ({entry})=>{
    const e=defenseEntry(twoAgents(entry))
    e.teamSlots[0].skillTalentLevels=createDefaultSkillTalentLevels(0)
    e.envBuffChecks.team[0].effects[0].stacks=3
    return {A:e}
  },
  fetchDefense:async variant=>{
    if (variant==='old') return []
    const field=structuredClone(withRoom)
    const effects=field.frontiers[0].rooms[0].roomBuff.effectBlocks[0].effects
    const effect=effects[0]
    effects[0]={...effect,kind:'stacked',valuePerStack:5,maxStacks:5,defaultStacks:2}
    effects.push({...effect,id:'conditional',teamProfession:'强攻',teamProfessionValues:[null,null,10],applyTarget:'self'})
    return [field]
  },
})

{
  let online = false
  await verify('R1 覆盖包写入后遇到场地读取失败，重试只恢复已提交内容', 'healthy', async ({vm,original}) => {
    const { SCHEME_PACK_VERSION } = await import('@shared/schemeValidation.js')
    const row = defenseEntry({...original.scheme, id:'s:/B', name:'B'})
    const json = JSON.stringify({type:'zzz-hp-schemes', version:SCHEME_PACK_VERSION, exportedAt:1, dirs:{},
      schemes:{[row.id]:row}, loadedSchemeId:row.id})
    const preview = await vm.previewImport(json, 'replace')
    const result = await vm.importSchemePack({json,mode:'replace',expected:preview.expected})
    assert.equal(result.ok,false)
    assert.match(result.message,/存档已更新.*环境目录.*重试/)
    const written = await storage.readRestoreSnapshot()
    assert.equal(written.scheme.name,'B')
    assert.deepEqual(written.scheme.envBuffChecks,row.envBuffChecks)
    await vm.persistWorkingDraftNow()
    assert.deepEqual(await storage.readRestoreSnapshot(),written)
    online = true
    const retry = await vm.restoreCommittedSchemePack()
    assert.ok(retry.ok,retry.message)
    assertEnvironmentEnabled(vm,'defense-buff-181')
    await vm.persistWorkingDraftNow()
    assert.deepEqual(await storage.readRestoreSnapshot(),written)
  }, {
    fetchDefense:async variant=>{
      if (!online) throw Error('暂时离线')
      return variant === 'new' ? [withRoom] : []
    },
  })
}

// 存量方案可以省略默认值。影画往返时既不得补写原有默认值，也不得留下中途才出现的增益。
for (const edit of ['切回原影画','手动禁用并设为零层']) {
  const buff = { ...roomBuff.effectBlocks[0].effects[0], applyTarget:'self', kind:'stacked',
    maxStacks:5, defaultStacks:2, valuePerStack:5 }
  const roles = [
    {...pair[0], profession:'强攻', mindscapeBuffs:[
      {effectBlocks:[{id:'initial', name:'初始', effects:[buff,
        {...buff,id:'conditional',teamProfession:'强攻',teamProfessionValues:[5,5,5]}]}]},
      {effectBlocks:[{id:'first',name:'一影',effects:[{...buff,applyTarget:'team'}]}]},
    ]},
    {...pair[1], mindscapeBuffs:[{effectBlocks:[{id:'ally',name:'队友',effects:[{...buff,applyTarget:'team'}]}]}]},
  ]
  await verify('R3 真实角色默认增益与新增影画效果 ' + edit, '', async ({vm})=>{
    const { setBuffEffectEnabled, setBuffEffectStacks } = await import('@/utils/panelBuffCalc')
    const entries = () => collectAllBuffEffects(vm.buildBuffCollectContext(0))
    const initial = entries().find(item=>item.blockId==='initial' && !item.effect.teamProfession).effect
    const auto = entries().find(item=>item.effect.teamProfession).effect
    const manual = edit!=='切回原影画'
    const start = vm.captureWorkingDraft().multiSlotBuffSelection
    assert.ok(isEffectEnabled(initial,vm.mainSlotBuffSelection))
    assert.ok(isEffectEnabled(auto,vm.mainSlotBuffSelection))
    if (manual) {
      setBuffEffectEnabled(vm.multiSlotBuffSelection,0,initial.id,'self',false)
      setBuffEffectStacks(vm.multiSlotBuffSelection,0,initial.id,'self',0)
    }
    vm.teamSlots[0].rank=1
    await nextTick()
    const first=entries().find(item=>item.blockId==='first').effect
    assert.ok(isEffectEnabled(first,vm.mainSlotBuffSelection))
    vm.teamSlots[0].rank=0
    await nextTick()
    assert.ok(!entries().some(item=>item.blockId==='first'))
    await vm.persistWorkingDraftNow()
    if (!manual) {
      assert.deepEqual(vm.captureWorkingDraft().multiSlotBuffSelection,start)
      assert.equal((await storage.readRestoreSnapshot()).draft,null)
    }
    assert.equal(vm.hasUnsavedChanges,manual)
    storage.close()
    await vm.restoreWorkingState()
    assert.equal(vm.hasUnsavedChanges,manual)
    assert.equal(isEffectEnabled(initial,vm.mainSlotBuffSelection),!manual)
    assert.ok(isEffectEnabled(auto,vm.mainSlotBuffSelection))
    if (manual) assert.equal(vm.mainSlotBuffSelection.stacksByEffectId[initial.id],0)
  }, {
    beforeMount(store){store.agents=roles},
    schemes:({entry})=>{
      const e=twoAgents(entry)
      e.teamSlots[0].skillTalentLevels=createDefaultSkillTalentLevels(0)
      return {A:e}
    },
  })
}

await verify('R2 / R3 未单列技能等级的角色随影画取上限，改回时不新建等级记录', '', async ({vm})=>{
  const {fillSkillTalentLevels} = await import('@/utils/skillTalentLevels')
  const state=()=>vm.captureWorkingDraft().teamSlots.map(slot=>slot.skillTalentLevels)
  const before=state()
  assert.equal(before[0],undefined)
  assert.equal(before[1].basic,7)
  for (const rank of [3,0]) {
    vm.teamSlots[0].rank=rank
    await nextTick()
    assert.equal(fillSkillTalentLevels(state()[0],vm.teamSlots[0].rank).basic,rank===3?14:12)
    assert.equal(state()[1].basic,7)
    await vm.persistWorkingDraftNow()
  }
  assert.deepEqual(state(),before)
  assert.equal(vm.hasUnsavedChanges,false)
  storage.close()
  await vm.restoreWorkingState()
  assert.deepEqual(state(),before)
  assert.equal(vm.hasUnsavedChanges,false)
}, {
  beforeMount(store){store.agents=pair},
  schemes:({entry})=>{
    const e=twoAgents(entry)
    delete e.teamSlots[0].skillTalentLevels
    return {A:e}
  },
})

for (const failed of ['new', 'old']) {
  let refresh = false
  let recovered = false
  await verify('F1 重试目录时只替换成功部分，继续计算 ' + failed, '', async ({ vm }) => {
    const before = vm.captureWorkingDraft().multiSlotBuffSelection
    assertEnvironmentEnabled(vm, 'defense-buff-181')
    refresh = true
    await vm.loadEnvironmentBuffCatalogs()
    assert.match(vm.battleContext.error, /503/)
    assert.ok(vm.battleContext.defense.some(s => s.seasonId === 'other-v2'))
    assertEnvironmentEnabled(vm, 'defense-buff-181')
    assert.deepEqual(vm.captureWorkingDraft().multiSlotBuffSelection, before)
    assert.equal(vm.hasUnsavedChanges, false)
    recovered = true
    await vm.loadEnvironmentBuffCatalogs()
    assert.equal(vm.battleContext.error, '')
    assert.deepEqual(vm.battleContext.defense.map(s => s.seasonId), ['other-v2'], '成功的空目录必须生效')
  }, {
    beforeMount(store) { store.agents = pair },
    schemes: ({ entry }) => ({ A: defenseEntry(twoAgents(entry)) }),
    fetchDefense: async variant => {
      if (variant !== failed) return [{ ...defense, seasonId: refresh ? 'other-v2' : 'other-v1' }]
      if (recovered) return []
      if (refresh) throw Error('503')
      return [withRoom]
    },
  })
}

await verify('槽位保留最新配置，离队者到另一槽取该槽的值，清槽并重开无残留', '', async ({vm,save}) => {
  const [a,b,c]=defaultAgentBuffDocs.map(item=>item.id)
  function replace(index,agentId) {
    vm.activeSlot=index
    vm.applyUnifiedImport({...vm.teamSlots[index], agentId, targetSlot:index})
  }
  replace(0,c)
  assert.equal(vm.slotPanels[a],undefined)
  assert.equal(vm.slotPanels[c].affixCounts.critRate,8)
  replace(1,a)
  assert.equal(vm.slotPanels[a].affixCounts.critRate,4)
  assert.equal(vm.slotPanels[b],undefined)
  assert.equal(vm.teamSlots[1].skillTalentLevels.basic,7)
  assert.equal(vm.teamSlots[0].skillTalentLevels.basic,6)
  assert.ok((await save()).ok)
  storage.close()
  await vm.restoreWorkingState()
  assert.equal(vm.teamSlots[1].panelSources.affixCounts.critRate,4)
  assert.equal(vm.teamSlots[0].panelSources.affixCounts.critRate,8)
  vm.clearSlot(1)
  await nextTick()
  assert.equal(vm.teamSlots[1].skillTalentLevels,undefined)
  assert.equal(vm.teamSlots[1].panelSources,undefined)
  assert.equal(vm.slotPanels[a],undefined)
  await vm.persistWorkingDraftNow()
  storage.close()
  await vm.restoreWorkingState()
  assert.equal(vm.teamSlots[1].agentId,'')
  assert.equal(vm.teamSlots[1].skillTalentLevels,undefined)
  assert.equal(vm.teamSlots[1].panelSources,undefined)
  assert.equal(vm.teamSlots[0].panelSources.affixCounts.critRate,8)
}, {
  beforeMount(store) { store.agents = defaultAgentBuffDocs.slice(0,3) },
  schemes: ({entry})=>{
    const A = twoAgents(entry,1)
    A.teamSlots.forEach((slot,i)=>{slot.panelSources={
      active:'imported',importedPanel: { ...createEmptyExternalPanel(), atk:2500},affixCounts:{critRate:i===0?8:4},
    }})
    return {A}
  },
})

await verify('F2 再点已选角色不能清掉影画和手填等级', '', async ({ vm }) => {
  const editor = mountVueSetup(editRoleUrl, {
    props: { open: false, teamSlots: vm.teamSlots, activeSlot: 1, agents: pair, wengines: [], driveDiscs: [] },
    imports: { ...roleImports, '@/composables/useArcadeDialog': { useArcadeDialog: () => ({}) } },
    expose: ['selected', 'draftSkillTalentLevels', 'pickAgent'],
  })
  try {
    editor.props.open = true
    await nextTick()
    editor.vm.draftSkillTalentLevels.special = 8
    editor.vm.pickAgent(pair[1].id)
    await nextTick()
    assert.deepEqual([editor.vm.selected.rank, editor.vm.draftSkillTalentLevels.basic,
      editor.vm.draftSkillTalentLevels.special], [1, 7, 8])
    editor.vm.pickAgent(pair[0].id)
    await nextTick()
    assert.equal(editor.vm.selected.agentId, pair[1].id)
    assert.deepEqual([editor.vm.selected.rank, editor.vm.draftSkillTalentLevels.basic], [1, 7])
  } finally { editor.unmount() }
}, { beforeMount(store) { store.agents = pair }, schemes: ({ entry }) => ({ A: twoAgents(entry, 1) }) })

for (const mode of ['affix', 'panel']) {
  const convert = { ...roomBuff.effectBlocks[0].effects[0], id: 'scale', kind: 'convert', applyTarget: 'self',
    convert: { from: 'skillLevelSpecial', panelSource: 'final', ratioPercent: 150, initialBase: 0 } }
  const roles = [{ ...pair[0], mindscapeBuffs: [{ effectBlocks: [{ id: 'growth', name: '技能增伤', effects: [convert] }] }] }, pair[1]]
  await verify('F3 ' + mode + ' 编辑中的等级同时送到面板、普通与额外增益，确认前不污染工作区', '', async ({ vm }) => {
    const input = { agents: roles, teamSlots: vm.teamSlots, wengines: [], driveDiscs: [] }
    const editor = mountVueSetup(editRoleUrl, {
      props: { ...input, open: false, activeSlot: 0, resolvePanelPreview: vm.resolveImportPreview,
        onConfirm: payload => vm.applyUnifiedImport(payload) },
      imports: { ...roleImports, '@/composables/useArcadeDialog': { useArcadeDialog: () => ({}) } },
      expose: ['draftSkillTalentLevels', 'liveFinalPanel', 'buffAdvancedOpen', 'advancedConfigurationParameters', 'confirm', 'draftAffixCounts', 'entryMode', 'draftExternalPanel'],
    })
    try {
      editor.props.open = true
      await nextTick()
      editor.vm.entryMode = mode
      for (const k in editor.vm.draftAffixCounts) editor.vm.draftAffixCounts[k] = 0
      for (const k in editor.vm.draftExternalPanel) editor.vm.draftExternalPanel[k] = 0
      Object.assign(editor.vm.draftExternalPanel, { hp: 20000, atk: 2000, def: 1000 })
      await nextTick()
      const before = editor.vm.liveFinalPanel.dmgBonus
      editor.vm.draftSkillTalentLevels.special = 7
      await nextTick()
      const edited = editor.vm.liveFinalPanel.dmgBonus
      editor.vm.buffAdvancedOpen = true
      const params = Object.values(editor.vm.advancedConfigurationParameters)
      assert.deepEqual(params.map(v => [v.convertBase?.value, v.amount]), [[7, 10.5], [7, 14]])
      assert.equal(before - edited, 17.5, '普通增益 7.5、额外 Buff 10 个百分点')
      assert.equal(vm.captureWorkingDraft().teamSlots[0].skillTalentLevels.special, 12)
      editor.vm.confirm()
      await nextTick()
      assert.equal(vm.captureWorkingDraft().teamSlots[0].skillTalentLevels.special, 7)
      assert.equal(vm.configurationCalculationRuntime.getGlobalPanelStages(0).finalBreakdown.finalPanel.dmgBonus, edited)
    } finally { editor.unmount() }
  }, {
    beforeMount(store) { store.agents = roles },
    schemes: ({ entry }) => {
      const e = twoAgents(entry)
      e.panelState.extraGains = [{ id: 'gain', name: '额外技能增伤', applySlot: 0, sourceSlot: 0,
        effects: [{ ...convert, id: 'extra-level', convert: { ...convert.convert, ratioPercent: 200 } }] }]
      return { A: e }
    },
  })
}

await verify('F4 原样确认不补写缺省等级，主动改低仍可暂存和恢复', '', async ({ vm }) => {
  const values = () => vm.captureWorkingDraft().teamSlots.map(slot=>slot.skillTalentLevels)
  const payload = { ...vm.teamSlots[0], targetSlot: 0, skillTalentLevels: undefined }
  assert.equal(values()[0], undefined)
  vm.applyUnifiedImport(payload)
  await nextTick()
  assert.equal(values()[0], undefined)
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges, false)
  assert.equal((await storage.readRestoreSnapshot()).draft, null)
  vm.applyUnifiedImport({ ...payload, skillTalentLevels: { ...createDefaultSkillTalentLevels(1), special: 7 } })
  await nextTick()
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges, true)
  storage.close()
  await vm.restoreWorkingState()
  assert.equal(values()[0].special, 7)
  assert.equal(values()[1].basic, 7)
  vm.applyUnifiedImport(payload)
  await nextTick()
  await vm.persistWorkingDraftNow()
  assert.equal(vm.hasUnsavedChanges, false, '改回原等级时不应有未保存提示')
  // 已有草稿须覆盖中间值。重开不能恢复改低时的等级，也不能改变队友。
  storage.close()
  await vm.restoreWorkingState()
  assert.equal(values()[0]?.special ?? createDefaultSkillTalentLevels(1).special, 12)
  assert.equal(values()[1].basic, 7)
  assert.equal(vm.hasUnsavedChanges, false)
}, {
  beforeMount(store) { store.agents = pair },
  schemes: ({ entry }) => {
    const e = twoAgents(entry, 1)
    delete e.teamSlots[0].skillTalentLevels
    const { writePanelSource, writeAffixInputsIntoSource } = imports['@/utils/agentPanelSources']
    e.teamSlots[0].panelSources = writeAffixInputsIntoSource(
      writePanelSource(undefined, 'imported', { atk: 2400 }, { importedAt: 1, source: 'manual' }),
      { affixDriveDiscMainStats: {} },
    )
    return { A: e }
  },
})

for (const target of ['team', 'self']) {
  const roles = [{ ...pair[0], profession: '支援' }, { ...pair[1], profession: '强攻' }]
  await verify('F5 场地人数条件满足再撤销不留下自动关停记录 ' + target, '', async ({ vm }) => {
    const selection = () => vm.captureWorkingDraft().multiSlotBuffSelection
    const before = selection()
    const id = 'defense-buff-181::b::' + target + '::conditional'
    const current = () => target === 'self' ? selection().bySlot[0] : selection().team
    assert.equal(current()?.enabledIds[id], undefined)
    const teamSlots = vm.teamSlots.map((slot, index) => index === 1 ? { ...slot, agentId: roles[1].id } : slot)
    const importedPanel = { ...createEmptyExternalPanel(), atk: 2000, dmgBonus: 10 }
    const preview = vm.resolveImportPreview({ teamSlots, slotIndex: 1, externalPanel: importedPanel,
      skillTalentLevels: createDefaultSkillTalentLevels(), driveDiscMainStats: {} })
    assert.deepEqual(selection(), before, '试选队友不能提前修改场地选择')
    vm.activeSlot = 1
    vm.applyUnifiedImport({ ...teamSlots[1], targetSlot: 1, panelSources: { active:'imported', importedPanel, importedConvertBaked:{} },
      skillTalentLevels: createDefaultSkillTalentLevels() })
    await nextTick()
    assert.equal(current().enabledIds[id], true)
    const actual = vm.configurationCalculationRuntime.getGlobalPanelStages(1).finalBreakdown.finalPanel.dmgBonus
    assert.equal(actual, 50, '两条原有增伤合计 20%，新职业档 +30%')
    assert.equal(preview.finalPanel.dmgBonus, actual, '试选与确认后的场地职业档应一致')
    if (target === 'self') {
      assert.equal(selection().bySlot[1]?.enabledIds[id], true)
      assert.equal(selection().bySlot[2]?.enabledIds[id], undefined)
    }
    vm.clearSlot(1)
    await nextTick()
    assert.deepEqual(selection(), before)
    await vm.persistWorkingDraftNow()
    assert.equal(vm.hasUnsavedChanges, false)
    assert.equal((await storage.readRestoreSnapshot()).draft, null)
    const { setBuffEffectEnabled, setBuffEffectStacks } = await import('@/utils/panelBuffCalc')
    setBuffEffectEnabled(vm.multiSlotBuffSelection, 0, id, target, false)
    setBuffEffectStacks(vm.multiSlotBuffSelection, 0, id, target, 0)
    vm.teamSlots[1].agentId = roles[1].id
    await nextTick()
    assert.equal(current().enabledIds[id], false)
    assert.equal(current().stacksByEffectId[id], 0)
    assert.equal(current().manualTouchedIds[id], true)
  }, {
    beforeMount(store) { store.agents = roles },
    schemes: ({ entry }) => ({ A: defenseEntry({ ...entry, teamSlots: [{ agentId: roles[0].id }] }) }),
    fetchDefense: async variant => {
      if (variant === 'old') return []
      const field = structuredClone(withRoom)
      const effects = field.frontiers[0].rooms[0].roomBuff.effectBlocks[0].effects
      effects.push({ ...effects[0], id: 'conditional', applyTarget: target, teamProfession: '强攻',
        teamProfessionValues: [30, null, null], kind: 'stacked', valuePerStack: 30, stackable: true, maxStacks: 3 })
      return [field]
    },
  })
}

const pickerUrl = new URL('../src/components/calculator/EnemyBossPickerModal.vue',import.meta.url)
const pickerImports = await loadVueSetupImports(pickerUrl)
for (const method of ['applyCatalogItem','applyRecord']) {
  const response = Promise.withResolvers()
  const key = '@/api/bossInfo'
  const received = []
  const picker = mountVueSetup(pickerUrl,{
    props:{open:true,currentInput:{level:60},onApply:value=>received.push(value)},
    imports:{...pickerImports,[key]:{...pickerImports[key],lookupBossInfo:()=>response.promise,fetchBossInfoList:async()=>({items:[],total:0})}},
    expose:[method,'close'],
  })
  const label = 'R5 关闭并重新打开选择器后不接收旧的 ' + method
  try {
    const pending = picker.vm[method]({boss_name:'失效怪物'})
    picker.vm.close()
    picker.props.open=false
    await nextTick()
    picker.props.open=true
    await nextTick()
    response.resolve({boss_name:'失效怪物',defense:2999})
    await pending
    assert.equal(received.length,0)
    console.log('PASS',label)
  } catch(error) {
    failures.push(label)
    console.error('FAIL',label,error.message)
  } finally {picker.unmount()}
}

assert.deepEqual(failures, [])
