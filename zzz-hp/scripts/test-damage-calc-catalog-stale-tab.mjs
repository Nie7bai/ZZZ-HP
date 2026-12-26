import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'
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
  createCatalogSchemeV4, overwriteCatalogSchemeV4,
  deleteCatalogItems,
  deleteCatalogFolder,
  pasteCatalogItems,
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
    customSkills: [
      { id: 'skill-a', source: 'custom', name: '招式', damageType: 'normal', agentId: 'a', skillTypes: ['basic'], baseMult: 100, multiplierMode: 'fixed' },
    ],
    panelState: { externalPanel: {}, enemyInput: {} },
    slots: [{ flow: [{ id: 'f1', skillId: 'skill-a', skillSource: 'custom', count: 1 }] }],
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
  await seedCalculatorStorage(storage, {
    data: { store: seedStore, loadedSchemeId: 's:/组A/方案一' },
  })
  return { factory, databaseName, storage }
}

const snapshotJson = async (storage) => JSON.stringify(await storage.readFullSnapshot())
console.log('[1] 旧标签删除已被其他标签页更新的方案')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const schemeId = await storage.readCurrentSchemeId()
  // 旧标签界面展示的版本（另一个标签页还没写入）
  const staleSnapshot = await readCatalogSnapshot(storage)
  await overwriteCatalogSchemeV4({
    storage: otherTab, schemeId, expectedSchemeRevision: 1,
    entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'other-tab' }),
  })
  const before = await snapshotJson(storage)
  let conflict = null
  try {
    await deleteCatalogItems({
      storage,
      targets: [{ kind: 'scheme', id: schemeId }],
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
  const schemeId = await storage.readCurrentSchemeId()
  await overwriteCatalogSchemeV4({
    storage: otherTab, schemeId, expectedSchemeRevision: 1,
    entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'other-tab' }),
  })
  // 点「刷新目录」后父组件拿到的最新快照
  const refreshed = await readCatalogSnapshot(storage)
  const result = await deleteCatalogItems({
    storage,
    targets: [{ kind: 'scheme', id: schemeId }],
    expected: catalogExpectedFromSnapshot(refreshed, { schemeIds: [schemeId] }),
  })
  check('按最新展示版本删除成功', result.changed)
  check('方案已删除', (await readCatalogScheme(schemeId, storage)) === null)
}

console.log('[3] 旧标签的目录版本让粘贴被拒')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const staleSnapshot = await readCatalogSnapshot(storage)
  await createCatalogSchemeV4({ storage: otherTab, entry: scheme('s:/组B/新方案', '/组B', 0) })
  const before = await snapshotJson(storage)
  let conflict = null
  try {
    await pasteCatalogItems({
      storage,
      op: 'copy',
      targets: [{ kind: 'scheme', id: staleSnapshot.currentSchemeId }],
      targetFolder: '/组B',
      expected: catalogExpectedFromSnapshot(staleSnapshot, { folderPaths: ['/组A', '/组B'] }),
    })
  } catch (caught) {
    conflict = caught
  }
  check(
    '陈旧粘贴被目录版本冲突拒绝',
    conflict instanceof StorageVersionConflictError &&
      conflict.conflicts.some((item) => item.scope === 'folder'),
  )
  check('被拒后数据无变化', (await snapshotJson(storage)) === before)
}

console.log('[4] 旧标签的目录版本让目录删除被拒')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const staleSnapshot = await readCatalogSnapshot(storage)
  await createCatalogSchemeV4({ storage: otherTab, entry: scheme('s:/组A/方案三', '/组A', 2) })
  const before = await snapshotJson(storage)
  let conflict = null
  try {
    await deleteCatalogFolder({
      storage,
      path: '/组A',
      expected: catalogExpectedFromSnapshot(staleSnapshot, { folderPaths: ['/组A', '/组B'] }),
    })
  } catch (caught) {
    conflict = caught
  }
  check('陈旧目录删除被目录版本冲突拒绝', conflict instanceof StorageVersionConflictError)
  check('被拒后目录与方案均无变化', (await snapshotJson(storage)) === before)
  const snapshot = await readCatalogSnapshot(storage)
  check('目录与原方案仍在', !!snapshot.directories['/组A'] && snapshot.schemeList.length === 4)
}

console.log('[5] 不带 expected 的旧计划仍直接写入（保护只来自界面展示版本）')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const schemeId = await storage.readCurrentSchemeId()
  await overwriteCatalogSchemeV4({
    storage: otherTab, schemeId, expectedSchemeRevision: 1,
    entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'other-tab' }),
  })
  const result = await deleteCatalogItems({ storage, targets: [{ kind: 'scheme', id: schemeId }] })
  check(
    '不带 expected 时删除直接生效',
    result.changed && (await readCatalogScheme(schemeId, storage)) === null,
  )
}

console.log('[6] 仅命中实际 ID 的删除会解绑，无关目录与方案不刷新草稿依据')
{
  const id = '11111111-1111-4111-8111-111111111111'
  const activeHistoryId = { value: id }
  const scheduled = []
  const persisted = { loadedSchemeId: id, loadedSchemeRevision: 2 }
  const { onCatalogItemsDeleted } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url), ['onCatalogItemsDeleted'],
    {
      activeHistoryId, savedDraftRevision: 4, lastPersistedDraft: persisted,
      setEditorBasis: (...args) => scheduled.push(args),
      cancelPendingDraftSaves: () => {}, clearDraftSaveTimer: () => {},
      schedulePersistWorkingDraft: () => scheduled.push('persist'),
    },
  )
  onCatalogItemsDeleted(['/11111111-1111-4111-8111-111111111111', 'unrelated'])
  check('同名字的无关目录和其他方案不能解绑；不调度草稿写入', activeHistoryId.value === id && scheduled.length === 0)
  onCatalogItemsDeleted([id], { schemeId: id, previousDraftRevision: 4, draftRevision: 5 })
  check('本页来源真实被删只解绑并清加载版本', activeHistoryId.value === '' &&
    JSON.stringify(scheduled) === JSON.stringify([['', null], 'persist']))
}

console.log('[7] 当前日常草稿仅保护草稿版本，明确重试遇到新冲突须再确认')
{
  const draftSaveConflict = { value: null }
  const draftSaveWarning = { value: '' }
  const { reportDraftWriteFailure } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url), ['reportDraftWriteFailure'],
    { draftSaveConflict, draftSaveWarning, StorageVersionConflictError },
  )
  const draft = { scope: 'draft', key: '', expected: 1, actual: 2 }
  reportDraftWriteFailure(new StorageVersionConflictError([draft]))
  reportDraftWriteFailure(new StorageVersionConflictError([{ ...draft, actual: 3 }]))
  check('普通自动保存不借用新版号', draftSaveConflict.value[0].actual === 2)
  reportDraftWriteFailure(new StorageVersionConflictError([{ ...draft, expected: 2, actual: 3 }]), true)
  check('确认失败会显示新草稿版本并提示重新确认', draftSaveConflict.value[0].actual === 3 &&
    draftSaveWarning.value.includes('再次变化'))
}

console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exitCode = 1
