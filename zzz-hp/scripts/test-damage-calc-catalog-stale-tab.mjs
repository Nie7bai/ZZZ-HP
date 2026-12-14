/**
 * 陈旧标签整理写入的并发保护回归（P4B4）
 *
 * 覆盖：旧标签（界面展示版本陈旧）删除 / 目录树 / 粘贴时，必须带上界面展示的 expected，
 * 被数据层以版本冲突拒绝，且被拒后整库与当前项完全不变；刷新目录后按最新展示版本可正常操作。
 *
 * 运行：node node_modules/vite-node/vite-node scripts/test-damage-calc-catalog-stale-tab.mjs
 */
import { IDBFactory } from 'fake-indexeddb'
import { bindVueFunctions } from './_vueSetupHarness.mjs'

globalThis.indexedDB = new IDBFactory()

const {
  createCalculatorStorage,
  StorageVersionConflictError,
} = await import('../src/utils/calculatorStorage.ts')
const {
  readCatalogSnapshot,
  readCatalogScheme,
  catalogExpectedFromSnapshot,
  saveCatalogScheme,
  deleteCatalogItems,
  deleteCatalogFolder,
  pasteCatalogItems,
  renameCatalogScheme,
} = await import('../src/utils/damageCalcCatalog.ts')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function teamSlot(agentId) {
  return {
    agentId,
    rank: 0,
    wengineId: `w-${agentId}`,
    wengineRefine: 1,
    twoPieceDriveDiscId: '',
    fourPieceDriveDiscId: '',
  }
}
function scheme(id, folder, order, over = {}) {
  const name = id.slice(id.lastIndexOf('/') + 1)
  return {
    id,
    name,
    savedAt: 1000 + order,
    teamSlots: [teamSlot('a'), teamSlot('b')],
    activeSlot: 0,
    selectedBangbooId: 'none',
    bangbooRefine: 1,
    panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: {} },
    slots: [{ prepared: [{ id: 'p1', skillId: 'skill-a', skillSource: 'custom' }], flow: [{ id: 'f1' }] }],
    folder,
    order,
    ...over,
  }
}

const seedStore = {
  version: 4,
  dirs: {
    '/组A': { createdAt: 10, order: 0 },
    '/组B': { createdAt: 20, order: 1 },
  },
  schemes: {
    's:/根方案': scheme('s:/根方案', '', 0),
    's:/组A/方案一': scheme('s:/组A/方案一', '/组A', 0),
    's:/组A/方案二': scheme('s:/组A/方案二', '/组A', 1),
  },
}

let dbSeq = 0
async function makeMigratedStorage() {
  const factory = new IDBFactory()
  const databaseName = `zzz-hp-catalog-stale-test-${++dbSeq}`
  const storage = createCalculatorStorage({ factory, databaseName })
  await storage.initializeMigration({
    data: { store: seedStore, loadedSchemeId: 's:/组A/方案一' },
  })
  return { factory, databaseName, storage }
}

const snapshotJson = async (storage) => JSON.stringify(await storage.readFullSnapshot())
console.log('[1] 旧标签删除已被其他标签页更新的方案')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const schemeId = 's:/组A/方案一'
  // 旧标签界面展示的版本（另一个标签页还没写入）
  const staleSnapshot = await readCatalogSnapshot(storage)
  await saveCatalogScheme({
    storage: otherTab,
    entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'other-tab' }),
  })
  const before = await snapshotJson(storage)
  let conflict = null
  try {
    await deleteCatalogItems({
      storage,
      paths: [schemeId],
      expected: catalogExpectedFromSnapshot(staleSnapshot, { schemeIds: [schemeId] }),
    })
  } catch (caught) {
    conflict = caught
  }
  check('旧标签删除被版本冲突拒绝', conflict instanceof StorageVersionConflictError)
  const schemeConflict = conflict?.conflicts?.find(
    (item) => item.scope === 'scheme' && item.key === schemeId,
  )
  check(
    '冲突指向该方案的显示版本与实际版本',
    !!schemeConflict && schemeConflict.actual > schemeConflict.expected,
  )
  check('被拒后整库与当前项无任何变化', (await snapshotJson(storage)) === before)
  const body = await readCatalogScheme(schemeId, storage)
  check('另一标签页刚改的正文仍在', body?.entry.selectedBangbooId === 'other-tab')
}

console.log('[2] 刷新目录后按最新展示版本重新删除')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const schemeId = 's:/组A/方案一'
  await saveCatalogScheme({
    storage: otherTab,
    entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'other-tab' }),
  })
  // 点「刷新目录」后父组件拿到的最新快照
  const refreshed = await readCatalogSnapshot(storage)
  const result = await deleteCatalogItems({
    storage,
    paths: [schemeId],
    expected: catalogExpectedFromSnapshot(refreshed, { schemeIds: [schemeId] }),
  })
  check('按最新展示版本删除成功', result.changed)
  check('方案已删除', (await readCatalogScheme(schemeId, storage)) === null)
}

console.log('[3] 旧标签的整库版本让粘贴被拒')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const staleSnapshot = await readCatalogSnapshot(storage)
  await saveCatalogScheme({ storage: otherTab, entry: scheme('s:/组B/新方案', '/组B', 0) })
  const before = await snapshotJson(storage)
  let conflict = null
  try {
    await pasteCatalogItems({
      storage,
      op: 'copy',
      paths: ['s:/组A/方案一'],
      targetFolder: '/组B',
      expected: catalogExpectedFromSnapshot(staleSnapshot, { includeStoreRevision: true }),
    })
  } catch (caught) {
    conflict = caught
  }
  check(
    '陈旧粘贴被整库版本冲突拒绝',
    conflict instanceof StorageVersionConflictError &&
      conflict.conflicts.some((item) => item.scope === 'store'),
  )
  check('被拒后数据无变化', (await snapshotJson(storage)) === before)
}

console.log('[4] 旧标签的整库版本让目录删除被拒')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const staleSnapshot = await readCatalogSnapshot(storage)
  await saveCatalogScheme({ storage: otherTab, entry: scheme('s:/组A/方案三', '/组A', 2) })
  const before = await snapshotJson(storage)
  let conflict = null
  try {
    await deleteCatalogFolder({
      storage,
      path: '/组A',
      expected: catalogExpectedFromSnapshot(staleSnapshot, { includeStoreRevision: true }),
    })
  } catch (caught) {
    conflict = caught
  }
  check('陈旧目录删除被整库版本冲突拒绝', conflict instanceof StorageVersionConflictError)
  check('被拒后目录与方案均无变化', (await snapshotJson(storage)) === before)
  const snapshot = await readCatalogSnapshot(storage)
  check('目录与原方案仍在', !!snapshot.directories['/组A'] && snapshot.schemeList.length === 4)
}

console.log('[5] 不带 expected 的旧计划仍直接写入（保护只来自界面展示版本）')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const schemeId = 's:/组A/方案一'
  await saveCatalogScheme({
    storage: otherTab,
    entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'other-tab' }),
  })
  const result = await deleteCatalogItems({ storage, paths: [schemeId] })
  check(
    '不带 expected 时删除直接生效',
    result.changed && (await readCatalogScheme(schemeId, storage)) === null,
  )
}

console.log('[6] 本页可信目录变更同步引用版本，无草稿正文也能跟随')
{
  const { storage } = await makeMigratedStorage()
  const before = await readCatalogSnapshot(storage)
  const oldId = 's:/组A/方案一'
  const newId = 's:/组A/已改名'
  const activeHistoryId = { value: oldId }
  const staleHistoryId = { value: oldId }
  const draft = await storage.readWorkingDraft()
  let scheduled = 0
  const bind = (activeHistoryId, savedDraftStoreRevision, activeStorage = storage) => bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url), ['onSchemeLibraryReferencesChanged'],
    {
      activeHistoryId, savedDraftStoreRevision, savedDraftRevision: draft.revision,
      getDefaultCalculatorStorage: () => activeStorage,
      lastPersistedDraft: { loadedSchemeId: activeHistoryId.value },
      cancelPendingDraftSaves: () => {}, clearDraftSaveTimer: () => {},
      schedulePersistWorkingDraft: () => { scheduled++ },
    },
  ).onSchemeLibraryReferencesChanged
  const own = bind(activeHistoryId, before.storeRevision)
  const stale = bind(staleHistoryId, before.storeRevision - 1)
  const renamed = await renameCatalogScheme({ storage, path: oldId, name: '已改名' })
  check('目录事务返回可信的前、后版本', renamed.previousStoreRevision === before.storeRevision &&
    renamed.storeRevision === before.storeRevision + 1)
  const report = (handle, result) => handle(result.draftSchemeReferenceChanges, result.previousStoreRevision,
    result.storeRevision, result.draftSchemeReferenceChange)
  report(own, renamed)
  report(stale, renamed)
  check('仅本页确认的是同一次目录变更时跟随改名', activeHistoryId.value === newId && staleHistoryId.value === oldId)
  const next = await renameCatalogScheme({ storage, path: newId, name: '再次改名' })
  report(own, next)
  check('已跟随的页面可继续按实际事务版本接收下一次改名', activeHistoryId.value === 's:/组A/再次改名' && scheduled === 2)
  const stableId = '11111111-1111-4111-8111-111111111111'
  const stableActive = { value: stableId }
  const v4 = bind(stableActive, -1, { usesSchemeIdentityV4: true })
  v4({}, before.storeRevision, before.storeRevision + 1)
  check('v4 不因无关目录版本变动打断自动保存', stableActive.value === stableId && scheduled === 2)
  v4({ [stableId]: null }, before.storeRevision, before.storeRevision + 1, {
    from: stableId, to: null, previousDraftRevision: draft.revision, draftRevision: draft.revision + 1,
  })
  check('v4 删除本页来源时不依赖旧整库版本解绑', stableActive.value === '' && scheduled === 3)
  storage.close()
}

console.log('[7] 冲突重试保留同一次确认里已核对的另一版本')
{
  const draftSaveConflict = { value: null }
  const draftSaveWarning = { value: '' }
  const { reportDraftWriteFailure } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url), ['reportDraftWriteFailure'],
    { draftSaveConflict, draftSaveWarning, StorageVersionConflictError },
  )
  const store = { scope: 'store', key: '', expected: 1, actual: 3 }
  const draft = { scope: 'draft', key: '', expected: 1, actual: 2 }
  reportDraftWriteFailure(new StorageVersionConflictError([store, draft]))
  reportDraftWriteFailure(new StorageVersionConflictError([{ ...draft, expected: 2, actual: 3 }]), true)
  check('只有草稿再变时，下一次确认仍同时带上已核对的目录版本', draftSaveConflict.value.length === 2 &&
    draftSaveConflict.value.find(item => item.scope === 'store').actual === 3 &&
    draftSaveConflict.value.find(item => item.scope === 'draft').actual === 3 &&
    draftSaveWarning.value.includes('再次变化'))
  reportDraftWriteFailure(new StorageVersionConflictError([{ ...store, expected: 3, actual: 4 }]), true)
  check('只有目录再变时不丢失用户刚看到的草稿版本', draftSaveConflict.value.length === 2 &&
    draftSaveConflict.value.find(item => item.scope === 'store').actual === 4 &&
    draftSaveConflict.value.find(item => item.scope === 'draft').actual === 3)
}

console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exitCode = 1
