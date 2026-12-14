/**
 * 单元五专项：v4 方案身份写事务契约（真实 IndexedDB 事务）
 *
 * 覆盖：新建只 add / 位置核对；覆盖显式本机 ID + 正文版本；草稿只核对
 * draftRevision 与 UUID 来源；纯改名移动保留身份与草稿；v4 下旧入口显式拒绝。
 * 全部使用 fake-indexeddb 合成夹具，不读真实存档。
 */
import { IDBFactory } from 'fake-indexeddb'

const {
  createCalculatorStorage,
  CalculatorV4WriteRejectedError,
  StorageVersionConflictError,
} = await import('../src/utils/calculatorStorage.ts')
const { isLocalSchemeIdentityId } = await import('../src/utils/calculatorSchemeIdentityMigration.ts')
const { schemeKey } = await import('../src/utils/damageCalcHistory.ts')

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

const STORE_SCHEMA = {
  schemes: 'id', schemeList: 'id', schemeQuarantine: 'id', schemeQuarantineList: 'id',
  directories: 'path', draft: 'part', meta: 'key', customSkills: 'id', customGroups: 'id',
}

const UUID_SEED = '11111111-1111-4111-8111-111111111111'
const UUID_FRESH = '22222222-2222-4222-8222-222222222222'
const UUID_EXTRA = '33333333-3333-4333-8333-333333333333'

function entry({ name, folder = '', body = 'body', savedAt = 1000, order = 0 }) {
  return {
    id: schemeKey(folder, name),
    name,
    savedAt,
    teamSlots: [{ agentId: 'a', rank: 0, wengineId: 'w-a', wengineRefine: 1,
      twoPieceDriveDiscId: '', fourPieceDriveDiscId: '' }],
    activeSlot: 0,
    selectedBangbooId: 'none',
    bangbooRefine: 1,
    panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: { bossName: body } },
    slots: [{ prepared: [], flow: [{ id: 'f1' }] }],
    folder,
    order,
  }
}

function draft(loadedSchemeId, marker = 'draft') {
  return {
    savedAt: 1, loadedSchemeId, teamSlots: [], activeSlot: 0, selectedBangbooId: 'none',
    bangbooRefine: 1, panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: { bossName: marker } },
    slots: [{ prepared: [], flow: [{ id: marker }] }],
  }
}

let seq = 0
function databaseName(label) {
  seq += 1
  return `zzz-hp-v4-writes-${label}-${seq}`
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('aborted'))
  })
}

function openV3Database(factory, name) {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 3)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const [storeName, keyPath] of Object.entries(STORE_SCHEMA)) {
        db.createObjectStore(storeName, { keyPath })
      }
      request.transaction.objectStore('directories').put({ path: '', createdAt: 0, order: 0, revision: 1 })
      request.transaction.objectStore('directories').put({ path: '/d', createdAt: 0, order: 0, revision: 1 })
      request.transaction.objectStore('directories').put({ path: '/e', createdAt: 0, order: 0, revision: 1 })
      request.transaction.objectStore('directories').put({ path: '/r', createdAt: 0, order: 0, revision: 1 })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function openRaw(factory, name) {
  return await new Promise((resolve, reject) => {
    const request = factory.open(name, 4)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function rawGetAll(db, storeName) {
  const tx = db.transaction([storeName], 'readonly')
  return new Promise((resolve, reject) => {
    const request = tx.objectStore(storeName).getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function rawRun(db, storeNames, work) {
  const tx = db.transaction(storeNames, 'readwrite')
  await work(tx)
  await transactionDone(tx)
}

async function rejection(promise) {
  try { await promise; return null } catch (error) { return error }
}

function rejectedWith(error, reason) {
  return error instanceof CalculatorV4WriteRejectedError && error.reason === reason
}
async function openV4Pair(factory, name) {
  const v3 = await openV3Database(factory, name)
  v3.close()
  const a = createCalculatorStorage({ factory, databaseName: name, schemaVersion: 4 })
  const b = createCalculatorStorage({ factory, databaseName: name, schemaVersion: 4 })
  await a.readVersion()
  await b.readVersion()
  return { a, b, raw: await openRaw(factory, name) }
}

console.log('单元五：v4 方案身份写事务')

{
  const factory = new IDBFactory()
  const name = databaseName('create')
  const { a, b, raw } = await openV4Pair(factory, name)

  const first = await a.createSchemeV4({
    entry: entry({ name: '甲', folder: '/d', body: 'first' }),
    expectedFolderRevisions: [{ path: '/d', revision: 1 }],
    generateId: () => UUID_SEED,
  })
  check('新建分配注入的随机本机 UUID', first.entry.id === UUID_SEED)
  check('新建 ID 符合本机 UUID 规则', isLocalSchemeIdentityId(first.entry.id))
  check('新建正文 id 与主键一致', first.entry.id === (await rawGetAll(raw, 'schemes'))[0].entry.id)
  check('新建列表投影与正文同一事务生成',
    (await rawGetAll(raw, 'schemeList')).some((record) => record.id === UUID_SEED))

  const collisions = [UUID_SEED, UUID_FRESH]
  const imported = await b.createSchemeV4({
    entry: entry({ name: '导入乙', folder: '/d', body: 'imported' }),
    expectedFolderRevisions: [{ path: '/d', revision: first.folderRevisions['/d'] }],
    generateId: () => collisions.shift(),
  })
  check('主键冲突时重新分配，不覆盖已有方案', imported.entry.id === UUID_FRESH)
  check('导入来的路径 ID 未成为本机主键',
    imported.entry.id !== schemeKey('/d', '导入乙'))
  const afterInsert = await rawGetAll(raw, 'schemes')
  check('只 add 后方案总数为 2', afterInsert.length === 2)
  const seeded = afterInsert.find((record) => record.id === UUID_SEED)
  check('冲突重试未覆盖原方案正文',
    seeded?.entry.panelState?.enemyInput?.bossName === 'first')

  const conflict = await rejection(a.createSchemeV4({
    entry: entry({ name: '甲', folder: '/d' }),
    expectedFolderRevisions: [{ path: '/d', revision: imported.folderRevisions['/d'] }],
  }))
  check('同目录同名新建被显式拒绝', rejectedWith(conflict, 'location-conflict'),
    conflict?.reason ?? String(conflict))

  const missingFolder = await rejection(a.createSchemeV4({
    entry: entry({ name: '无目录', folder: '/missing' }),
  }))
  check('目标目录不存在时新建被拒绝',
    rejectedWith(missingFolder, 'target-folder-missing'), missingFolder?.reason ?? String(missingFolder))

  const staleFolder = await rejection(a.createSchemeV4({
    entry: entry({ name: '旧目录版本', folder: '/d' }),
    expectedFolderRevisions: [{ path: '/d', revision: 1 }],
  }))
  check('目标目录版本过期时新建被拒绝',
    staleFolder instanceof StorageVersionConflictError
      && staleFolder.conflicts.some((item) => item.scope === 'folder'),
    staleFolder?.name ?? String(staleFolder))
  check('被拒绝的新建未写入', (await rawGetAll(raw, 'schemes')).length === 2)

  const countBeforeRequestError = (await rawGetAll(raw, 'schemes')).length
  const brokenEntry = entry({ name: '坏克隆', folder: '/d' })
  brokenEntry.panelState = { ...brokenEntry.panelState, impossible: () => {} }
  const requestError = await rejection(a.createSchemeV4({
    entry: brokenEntry,
    expectedFolderRevisions: [{ path: '/d', revision: (await a.readCatalogSnapshot()).folderRevisions['/d'] }],
  }))
  check('事务内请求错误向调用方传播且不部分写入',
    requestError != null && !(requestError instanceof CalculatorV4WriteRejectedError)
      && (await rawGetAll(raw, 'schemes')).length === countBeforeRequestError,
    requestError?.name ?? String(requestError))

  a.close(); b.close(); raw.close()
}
{
  const factory = new IDBFactory()
  const name = databaseName('overwrite')
  const { a, b, raw } = await openV4Pair(factory, name)
  const created = await a.createSchemeV4({
    entry: entry({ name: '甲', folder: '/d', body: 'base' }),
    expectedFolderRevisions: [{ path: '/d', revision: 1 }],
    generateId: () => UUID_SEED,
  })
  const schemeId = created.entry.id

  const firstRead = await a.readScheme(schemeId)
  const overwrittenByB = await b.overwriteSchemeV4({
    schemeId,
    entry: entry({ name: '甲(旧页)', folder: '/d', body: 'from-B' }),
    expectedSchemeRevision: firstRead.revision,
    expectedFolderRevisions: [{ path: '/d', revision: created.folderRevisions['/d'] }],
  })
  check('B 覆盖成功并推进正文版本', overwrittenByB.schemeRevision === firstRead.revision + 1)

  const stale = await rejection(a.overwriteSchemeV4({
    schemeId,
    entry: entry({ name: '甲(旧页)', folder: '/d', body: 'from-A' }),
    expectedSchemeRevision: firstRead.revision,
  }))
  check('覆盖期间正文更新后旧版本被拦截',
    stale instanceof StorageVersionConflictError
      && stale.conflicts.some((item) => item.scope === 'scheme' && item.key === schemeId),
    stale?.name ?? String(stale))
  const afterStale = (await rawGetAll(raw, 'schemes')).find((record) => record.id === schemeId)
  check('过期覆盖不写且保留 B 的正文',
    afterStale?.entry.panelState?.enemyInput?.bossName === 'from-B')

  const renamedByOtherPage = {
    ...afterStale.entry,
    name: '甲-别页改名',
    folder: '/e',
    savedAt: 2000,
  }
  await rawRun(raw, ['schemes', 'schemeList'], async (tx) => {
    const revision = afterStale.revision
    tx.objectStore('schemes').put({ id: schemeId, revision, entry: renamedByOtherPage })
    tx.objectStore('schemeList').put({
      id: schemeId, name: renamedByOtherPage.name, folder: renamedByOtherPage.folder,
      order: 0, savedAt: 2000, teamSlots: [], stats: { charN: 0, skillN: 0 }, revision,
    })
  })
  const afterRename = await a.readScheme(schemeId)
  const overwriteKeepsPosition = await b.overwriteSchemeV4({
    schemeId,
    entry: entry({ name: '甲(旧名)', folder: '/d', body: 'after-rename' }),
    expectedSchemeRevision: afterRename.revision,
  })
  check('覆盖按现有位置落盘，不误认旧名占用者',
    overwriteKeepsPosition.entry.name === '甲-别页改名'
      && overwriteKeepsPosition.entry.folder === '/e'
      && overwriteKeepsPosition.entry.id === schemeId)

  const importedTarget = await rejection(a.overwriteSchemeV4({
    schemeId: schemeKey('/e', '甲-别页改名'),
    entry: entry({ name: '甲-别页改名', folder: '/e', body: 'path-key' }),
    expectedSchemeRevision: overwriteKeepsPosition.schemeRevision,
  }))
  check('覆盖拒绝把导入/路径 ID 当本机目标',
    rejectedWith(importedTarget, 'non-local-scheme-id'), importedTarget?.reason ?? String(importedTarget))

  const draftBefore = await a.readWorkingDraft()
  const draftMismatch = await rejection(a.overwriteSchemeV4({
    schemeId,
    entry: entry({ name: '甲', folder: '/e', body: 'draft-conflict' }),
    expectedSchemeRevision: overwriteKeepsPosition.schemeRevision,
    draft: draft(schemeId, 'draft-before'),
    expectedDraftRevision: draftBefore.revision + 5,
  }))
  check('同一次附带草稿时核对草稿版本',
    draftMismatch instanceof StorageVersionConflictError
      && draftMismatch.conflicts.some((item) => item.scope === 'draft'),
    draftMismatch?.name ?? String(draftMismatch))
  check('草稿版本冲突时正文也不写',
    (await a.readScheme(schemeId)).revision === overwriteKeepsPosition.schemeRevision)

  const withDraft = await a.overwriteSchemeV4({
    schemeId,
    entry: entry({ name: '甲', folder: '/e', body: 'with-draft' }),
    expectedSchemeRevision: overwriteKeepsPosition.schemeRevision,
    draft: draft(schemeId, 'draft-with-overwrite'),
    expectedDraftRevision: draftBefore.revision,
  })
  check('正文与草稿在同一事务提交',
    withDraft.draftRevision === draftBefore.revision + 1
      && (await a.readWorkingDraft()).draft?.loadedSchemeId === schemeId)

  await rawRun(raw, ['schemes', 'schemeList'], async (tx) => {
    tx.objectStore('schemes').delete(schemeId)
    tx.objectStore('schemeList').delete(schemeId)
  })
  const deleted = await rejection(a.overwriteSchemeV4({
    schemeId,
    entry: entry({ name: '甲', folder: '/e', body: 'after-delete' }),
    expectedSchemeRevision: withDraft.schemeRevision,
  }))
  check('目标已删除时覆盖被拒绝且不重定向',
    rejectedWith(deleted, 'scheme-missing'), deleted?.reason ?? String(deleted))

  const replacement = await a.createSchemeV4({
    entry: entry({ name: '甲-别页改名', folder: '/e', body: 'replacement' }),
    expectedFolderRevisions: [{ path: '/e', revision: (await a.readCatalogSnapshot()).folderRevisions['/e'] }],
    generateId: () => UUID_EXTRA,
  })
  const oldTargetAgain = await rejection(a.overwriteSchemeV4({
    schemeId,
    entry: entry({ name: '甲-别页改名', folder: '/e', body: 'old-command' }),
    expectedSchemeRevision: withDraft.schemeRevision,
  }))
  check('删除重建后旧覆盖命令仍找不到旧 ID',
    rejectedWith(oldTargetAgain, 'scheme-missing'))
  const replacementRecord = (await rawGetAll(raw, 'schemes')).find((record) => record.id === replacement.entry.id)
  check('同位置新方案保留自己的正文',
    replacementRecord?.entry.panelState?.enemyInput?.bossName === 'replacement')

  a.close(); b.close(); raw.close()
}
{
  const factory = new IDBFactory()
  const name = databaseName('draft')
  const { a, b, raw } = await openV4Pair(factory, name)
  const created = await a.createSchemeV4({
    entry: entry({ name: '甲', folder: '/d', body: 'base' }),
    expectedFolderRevisions: [{ path: '/d', revision: 1 }],
    generateId: () => UUID_SEED,
  })
  const schemeId = created.entry.id

  const firstDraft = await a.saveWorkingDraftV4({
    draft: draft(schemeId, 'auto-1'), expectedDraftRevision: 0,
  })
  check('自动草稿按 UUID 查来源并保留关联',
    firstDraft.loadedSchemeId === schemeId && firstDraft.sourceStatus === 'kept')
  check('草稿落盘推进 draftRevision', firstDraft.draftRevision === 1)

  await rawRun(raw, ['meta', 'customSkills'], async (tx) => {
    tx.objectStore('meta').put({ key: 'storeRevision', value: 500 })
    tx.objectStore('meta').put({ key: 'customCatalogRevision', value: 900 })
    tx.objectStore('customSkills').put({ id: 'skill-x', name: '无关自建招式' })
  })
  const afterUnrelated = await b.saveWorkingDraftV4({
    draft: draft(schemeId, 'auto-2'), expectedDraftRevision: 1,
  })
  check('无关自建库与整库版本更新不阻断草稿',
    afterUnrelated.draftRevision === 2 && afterUnrelated.sourceStatus === 'kept')

  const interleaved = await a.saveWorkingDraftV4({
    draft: draft(schemeId, 'auto-3'), expectedDraftRevision: 2,
  })
  const staleDraft = await rejection(b.saveWorkingDraftV4({
    draft: draft(schemeId, 'auto-stale'), expectedDraftRevision: 2,
  }))
  check('两连接交错时草稿版本冲突被拦截',
    staleDraft instanceof StorageVersionConflictError
      && staleDraft.conflicts.some((item) => item.scope === 'draft'),
    staleDraft?.name ?? String(staleDraft))
  check('后提交的草稿保留最新内容',
    interleaved.draftRevision === 3
      && (await a.readWorkingDraft()).draft?.panelState?.enemyInput?.bossName === 'auto-3')

  await rawRun(raw, ['schemes', 'schemeList'], async (tx) => {
    tx.objectStore('schemes').delete(schemeId)
    tx.objectStore('schemeList').delete(schemeId)
  })
  const replacement = await a.createSchemeV4({
    entry: entry({ name: '甲', folder: '/d', body: 'replacement' }),
    expectedFolderRevisions: [{ path: '/d', revision: (await a.readCatalogSnapshot()).folderRevisions['/d'] }],
    generateId: () => UUID_EXTRA,
  })
  const unlinked = await a.saveWorkingDraftV4({
    draft: draft(schemeId, 'keep-me'), expectedDraftRevision: 3,
  })
  const unlinkedRead = await a.readWorkingDraft()
  check('来源已删除时只解绑，不丢草稿',
    unlinked.sourceStatus === 'unlinked-missing'
      && unlinked.loadedSchemeId === ''
      && unlinkedRead.draft?.panelState?.enemyInput?.bossName === 'keep-me')
  check('不误绑同位置新建方案',
    unlinkedRead.draft?.loadedSchemeId === '' && replacement.entry.id !== schemeId)
  check('解绑只推进草稿版本，不写整库版本',
    unlinked.draftRevision === 4 && (await a.readVersion()).storeRevision === 501)

  const invalidSource = await a.saveWorkingDraftV4({
    draft: draft(schemeKey('/d', '甲'), 'path-source'), expectedDraftRevision: 4,
  })
  check('非 UUID 旧路径来源被解绑',
    invalidSource.sourceStatus === 'unlinked-invalid-id'
      && invalidSource.loadedSchemeId === ''
      && (await a.readWorkingDraft()).draft?.panelState?.enemyInput?.bossName === 'path-source')

  const keptAgain = await a.saveWorkingDraftV4({
    draft: draft(replacement.entry.id, 'valid-source'), expectedDraftRevision: 5,
  })
  check('存在的 UUID 来源保持关联',
    keptAgain.sourceStatus === 'kept' && keptAgain.loadedSchemeId === replacement.entry.id)

  a.close(); b.close(); raw.close()
}
{
  const factory = new IDBFactory()
  const name = databaseName('relocate')
  const { a, b, raw } = await openV4Pair(factory, name)
  const created = await a.createSchemeV4({
    entry: entry({ name: '旧名', folder: '/d', body: 'stable-body' }),
    expectedFolderRevisions: [{ path: '/d', revision: 1 }],
    generateId: () => UUID_SEED,
  })
  const schemeId = created.entry.id
  await a.saveWorkingDraftV4({ draft: draft(schemeId, 'rename-draft'), expectedDraftRevision: 0 })
  const before = await a.readCatalogSnapshot()

  const moved = await a.relocateSchemeV4({
    schemeId,
    from: { folder: '/d', name: '旧名' },
    to: { folder: '/e', name: '新名', order: 9 },
    expected: {
      schemeRevision: created.schemeRevision,
      sourceFolderRevision: before.folderRevisions['/d'],
      targetFolderRevision: before.folderRevisions['/e'],
    },
  })
  check('改名移动保留 UUID', moved.entry.id === schemeId)
  check('改名移动不推进正文版本', moved.schemeRevision === created.schemeRevision)
  check('改名移动更新位置与排序',
    moved.entry.folder === '/e' && moved.entry.name === '新名' && moved.entry.order === 9)
  check('改名移动保留正文',
    moved.entry.panelState?.enemyInput?.bossName === 'stable-body')
  check('改名移动保留草稿来源',
    (await a.readWorkingDraft()).draft?.loadedSchemeId === schemeId)

  const oldNameReused = await b.createSchemeV4({
    entry: entry({ name: '旧名', folder: '/d', body: 'new-at-old-name' }),
    expectedFolderRevisions: [{ path: '/d', revision: moved.folderRevisions['/d'] }],
    generateId: () => UUID_EXTRA,
  })
  check('改名后旧位置可由新方案复用且获得新 UUID', oldNameReused.entry.id === UUID_EXTRA)

  const sourceMismatch = await rejection(a.relocateSchemeV4({
    schemeId,
    from: { folder: '/d', name: '旧名' },
    to: { folder: '/r', name: '又一个' },
    expected: {
      schemeRevision: moved.schemeRevision,
      sourceFolderRevision: moved.folderRevisions['/d'],
      targetFolderRevision: 1,
    },
  }))
  check('命令冻结的来源位置已失效时拒绝',
    rejectedWith(sourceMismatch, 'source-location-mismatch'), sourceMismatch?.reason ?? String(sourceMismatch))

  const current = await a.readCatalogSnapshot()
  const oldTargetRevision = current.folderRevisions['/r']
  await rawRun(raw, ['directories'], async (tx) => {
    tx.objectStore('directories').delete('/r')
    tx.objectStore('directories').put({ path: '/r', createdAt: 0, order: 0, revision: oldTargetRevision + 7 })
  })
  const recreatedTarget = await rejection(a.relocateSchemeV4({
    schemeId,
    from: { folder: '/e', name: '新名' },
    to: { folder: '/r', name: '移动目标' },
    expected: {
      schemeRevision: moved.schemeRevision,
      sourceFolderRevision: current.folderRevisions['/e'],
      targetFolderRevision: oldTargetRevision,
    },
  }))
  check('删除重建的目录不能沿用旧命令的目标版本',
    recreatedTarget instanceof StorageVersionConflictError
      && recreatedTarget.conflicts.some((item) => item.scope === 'folder' && item.key === '/r'),
    recreatedTarget?.name ?? String(recreatedTarget))
  check('目录重建后方案仍在原位置',
    (await a.readScheme(schemeId)).entry.folder === '/e')

  await a.createSchemeV4({
    entry: entry({ name: '占位', folder: '/r', body: 'occupant' }),
    expectedFolderRevisions: [{ path: '/r', revision: (await a.readCatalogSnapshot()).folderRevisions['/r'] }],
    generateId: () => '44444444-4444-4444-8444-444444444444',
  })
  const occupied = await rejection(a.relocateSchemeV4({
    schemeId,
    from: { folder: '/e', name: '新名' },
    to: { folder: '/r', name: '占位' },
    expected: {
      schemeRevision: moved.schemeRevision,
      sourceFolderRevision: (await a.readCatalogSnapshot()).folderRevisions['/e'],
      targetFolderRevision: (await a.readCatalogSnapshot()).folderRevisions['/r'],
    },
  }))
  check('移动目标位置已被占用时拒绝',
    rejectedWith(occupied, 'location-conflict'), occupied?.reason ?? String(occupied))

  a.close(); b.close(); raw.close()
}
{
  const factory = new IDBFactory()
  const name = databaseName('legacy')
  const { a, raw } = await openV4Pair(factory, name)
  const created = await a.createSchemeV4({
    entry: entry({ name: '甲', folder: '/d', body: 'base' }),
    expectedFolderRevisions: [{ path: '/d', revision: 1 }],
    generateId: () => UUID_SEED,
  })
  const before = {
    schemes: (await rawGetAll(raw, 'schemes')).length,
    draftRevision: (await a.readWorkingDraft()).revision,
  }
  const legacySave = await rejection(a.saveScheme({
    entry: entry({ name: '甲', folder: '/d', body: 'legacy-upsert' }),
  }))
  check('v4 下 saveScheme 显式拒绝路径主键裸 upsert',
    rejectedWith(legacySave, 'legacy-entry-v4'), legacySave?.reason ?? String(legacySave))
  const legacyDraft = await rejection(a.saveWorkingDraft({ draft: draft(created.entry.id) }))
  check('v4 下旧草稿入口显式拒绝',
    rejectedWith(legacyDraft, 'legacy-entry-v4'), legacyDraft?.reason ?? String(legacyDraft))
  const legacyCommit = await rejection(a.commitChanges({
    changes: { schemes: { put: [entry({ name: '乙', folder: '/d' })] } },
  }))
  check('v4 下 commitChanges 显式拒绝',
    rejectedWith(legacyCommit, 'legacy-entry-v4'), legacyCommit?.reason ?? String(legacyCommit))
  check('被拒绝的旧入口没有写入',
    (await rawGetAll(raw, 'schemes')).length === before.schemes
      && (await a.readWorkingDraft()).revision === before.draftRevision)
  a.close(); raw.close()

  const v3Name = databaseName('v3-compat')
  const v3 = await openV3Database(factory, v3Name)
  v3.close()
  const compat = createCalculatorStorage({ factory, databaseName: v3Name })
  const v3Saved = await compat.saveScheme({
    entry: entry({ name: '旧版', folder: '/d', body: 'v3-still-works' }),
  })
  check('默认 v3 入口仍可保存（临时兼容）',
    v3Saved.entry.name === '旧版' && v3Saved.schemeRevision === 1)
  compat.close()
}

console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exitCode = 1
