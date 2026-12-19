/**
 * 单元八专项：v4 本机目录、批量整理与草稿关联（真实 IndexedDB 事务）
 *
 * 全部 fake-indexeddb 合成夹具，不读真实存档。覆盖：新建目录、方案复制/
 * 删除、目录树改名/移动、排序、批量剪切粘贴、删除当前项清默认并解绑草稿、
 * 过期目录版本整次拒绝。
 */
import { IDBFactory } from 'fake-indexeddb'

const { createCalculatorStorage, StorageVersionConflictError } = await import('../src/utils/calculatorStorage.ts')
const {
  createCatalogSchemeV4, createCatalogFolder, copyCatalogScheme, deleteCatalogItems,
  renameCatalogFolder, moveCatalogFolder, reorderCatalogScheme, pasteCatalogItems,
  readCatalogSnapshot, renameCatalogScheme, moveCatalogScheme, catalogExpectedFromSnapshot,
} = await import('../src/utils/damageCalcCatalog.ts')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}
const STORE_SCHEMA = {
  schemes: 'id', schemeList: 'id', schemeQuarantine: 'id', schemeQuarantineList: 'id',
  directories: 'path', draft: 'part', meta: 'key', customSkills: 'id', customGroups: 'id',
}
function entry(name, folder = '', body = 'body') {
  return { id: '', name, folder, savedAt: 1000, order: 0,
    teamSlots: [{ agentId: 'a', rank: 0, wengineId: 'w-a', wengineRefine: 1,
      twoPieceDriveDiscId: '', fourPieceDriveDiscId: '' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: { bossName: body } },
    slots: [{ prepared: [], flow: [{ id: 'f1' }] }] }
}
function draft(loadedSchemeId, marker) {
  return { savedAt: 1, loadedSchemeId, teamSlots: [], activeSlot: 0, selectedBangbooId: 'none',
    bangbooRefine: 1, panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: { bossName: marker } },
    slots: [{ prepared: [], flow: [{ id: marker }] }] }
}
function openV3(factory, name) {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 3)
    request.onupgradeneeded = () => {
      for (const [store, key] of Object.entries(STORE_SCHEMA)) {
        request.result.createObjectStore(store, { keyPath: key })
      }
      const tx = request.transaction.objectStore('directories')
      tx.put({ path: '', createdAt: 0, order: 0, revision: 1 })
      tx.put({ path: '/A', createdAt: 0, order: 0, revision: 1 })
      tx.put({ path: '/B', createdAt: 0, order: 1, revision: 1 })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function rejection(promise) {
  try { await promise; return null } catch (error) { return error }
}

const factory = new IDBFactory()
const name = 'zzz-hp-v4-catalog-' + Date.now()
const seed = await openV3(factory, name)
seed.close()
const storage = createCalculatorStorage({ factory, databaseName: name })
await storage.readVersion()

const a = await createCatalogSchemeV4({ storage, entry: entry('方案甲', '/A', 'body-a'), makeCurrent: true })
const b = await createCatalogSchemeV4({ storage, entry: entry('方案乙', '/B', 'body-b') })
const idA = a.entry.id
const idB = b.entry.id
check('夹具方案使用 UUID 而非路径键', idA.length === 36 && idB.length === 36 && idA !== idB)

const createdFolder = await createCatalogFolder({ storage, path: '/C' })
let snapshot = await readCatalogSnapshot(storage)
check('新建目录原子提交并出现在快照', createdFolder.changed && !!snapshot.directories['/C'])

const copied = await copyCatalogScheme({ storage, path: idA })
snapshot = await readCatalogSnapshot(storage)
const copyEntry = snapshot.schemeList.find((item) => item.folder === '/A' && item.id !== idA)
check('复制方案分配新 UUID 且自动去重名称', copied.changed && !!copyEntry
  && copyEntry.id !== idA && copyEntry.name === '方案甲-复制', copyEntry?.name)
const copyBody = copyEntry ? await storage.readScheme(copyEntry.id) : null
check('复制保留正文', copyBody?.entry.panelState?.enemyInput?.bossName === 'body-a')

const revisionBeforeRename = snapshot.schemeRevisions[idA]
const renamed = await renameCatalogFolder({ storage, path: '/A', name: 'A2' })
snapshot = await readCatalogSnapshot(storage)
const renamedEntry = snapshot.schemeList.find((item) => item.id === idA)
check('目录改名保留方案 UUID、正文版本并更新位置', renamed.changed && renamedEntry?.folder === '/A2'
  && snapshot.schemeRevisions[idA] === revisionBeforeRename, JSON.stringify(renamedEntry?.folder))

const movedFolder = await moveCatalogFolder({ storage, path: '/A2', targetFolder: '/B' })
snapshot = await readCatalogSnapshot(storage)
const movedEntry = snapshot.schemeList.find((item) => item.id === idA)
check('目录移动保留方案 UUID 并更新子树路径', movedFolder.changed && movedEntry?.folder === '/B/A2'
  && !snapshot.directories['/A2'] && !!snapshot.directories['/B/A2'])

const neighbor = await createCatalogSchemeV4({
  storage, entry: { ...entry('方案丙', '/B', 'body-c'), order: 1 },
})
const reordered = await reorderCatalogScheme({ storage, path: idB, direction: 1 })
snapshot = await readCatalogSnapshot(storage)
const inB = snapshot.schemeList.filter((item) => item.folder === '/B').sort((x, y) => x.order - y.order)
check('方案排序只改位置不换 UUID', reordered.changed && inB.length === 2
  && inB[0]?.id === neighbor.entry.id && inB[1]?.id === idB
  && snapshot.schemeRevisions[idB] === b.schemeRevision
  && snapshot.schemeRevisions[neighbor.entry.id] === neighbor.schemeRevision)

const beforePaste = await readCatalogSnapshot(storage)
const cut = await pasteCatalogItems({ storage, op: 'cut', targets: [{ kind: 'scheme', id: idA }], targetFolder: '/C' })
snapshot = await readCatalogSnapshot(storage)
const cutEntry = snapshot.schemeList.find((item) => item.id === idA)
check('批量剪切粘贴保留 UUID 并移动位置', cut.changed && cutEntry?.folder === '/C'
  && beforePaste.schemeRevisions[idA] === snapshot.schemeRevisions[idA])

const savedDraft = await storage.saveWorkingDraftV4({
  draft: draft(idA, 'draft-body-kept'),
  expectedDraftRevision: (await storage.readWorkingDraft()).revision,
})
const deleted = await deleteCatalogItems({ storage, targets: [{ kind: 'scheme', id: idA }] })
const restoreAfterDelete = await storage.readRestoreSnapshot()
const afterDelete = await readCatalogSnapshot(storage)
check('删除方案同时清除目录条目和对应版本', !afterDelete.schemeList.some(item => item.id === idA)
  && !Object.hasOwn(afterDelete.schemeRevisions, idA))
check('删除当前方案在同一事务清空默认项', deleted.changed && restoreAfterDelete.currentSchemeId === null)
check('删除当前方案只解绑草稿并保留正文', restoreAfterDelete.draft?.loadedSchemeId === ''
  && restoreAfterDelete.draft?.panelState?.enemyInput?.bossName === 'draft-body-kept'
  && restoreAfterDelete.draftRevision > savedDraft.draftRevision
  && deleted.draftUnlink?.schemeId === idA
  && deleted.draftUnlink?.previousDraftRevision === savedDraft.draftRevision
  && deleted.draftUnlink?.draftRevision === restoreAfterDelete.draftRevision)

const staleFolder = await rejection(renameCatalogFolder({
  storage, path: '/C', name: 'C2',
  expected: { folderRevisions: [{ path: '/C', revision: 0 }] },
}))
snapshot = await readCatalogSnapshot(storage)
check('过期目录版本整次拒绝且保留原名', staleFolder instanceof StorageVersionConflictError
  && !!snapshot.directories['/C'] && !snapshot.directories['/C2'])


const staleId = '12345678-1234-4234-8234-123456789abc'
const uuidFolder = '/' + staleId
await createCatalogFolder({ storage, path: uuidFolder })
const stale = await createCatalogSchemeV4({ storage, entry: entry('被删除的方案', '/B'), generateId: () => staleId })
const bystander = await createCatalogSchemeV4({ storage, entry: entry('同名目录中的无关方案', uuidFolder, 'must-survive') })
const observed = await readCatalogSnapshot(storage)
const oldVersions = {
  schemeRevisions: [{ id: staleId, revision: stale.schemeRevision }],
  folderRevisions: [{ path: '/B', revision: observed.folderRevisions['/B'] }],
}
const target = { kind: 'scheme', id: staleId }
const otherTab = createCalculatorStorage({ factory, databaseName: name })
await deleteCatalogItems({ storage: otherTab, targets: [target] })
const beforeStaleBatch = await otherTab.readFullSnapshot()
for (const command of [
  () => deleteCatalogItems({ storage, targets: [target, { kind: 'folder', path: '/C' }], expected: oldVersions }),
  () => deleteCatalogItems({ storage, targets: [{ kind: 'scheme', id: staleId }], expected: oldVersions }),
  () => pasteCatalogItems({ storage, op: 'copy', targets: [target], targetFolder: '/C', expected: oldVersions }),
  () => pasteCatalogItems({ storage, op: 'cut', targets: [target], targetFolder: '/C', expected: oldVersions }),
]) {
  const err = await rejection(command())
  check('过期方案命令明确拒绝，绝不解析为 UUID 同名目录', err?.reason === 'scheme-missing')
}
otherTab.close()
const reopened = createCalculatorStorage({ factory, databaseName: name })
check('批处理异常后重开，目录、方案、正文、草稿和版本完全保持', JSON.stringify(await reopened.readFullSnapshot()) === JSON.stringify(beforeStaleBatch))
check('显式选择 UUID 同名目录仍可删除', (await deleteCatalogItems({
  storage: reopened, targets: [{ kind: 'folder', path: uuidFolder }],
})).changed && await reopened.readScheme(bystander.entry.id) === null)

for (const mode of ['remove', 'rename', 'recreate']) {
  const path = '/stale-new-' + mode
  await createCatalogFolder({ storage, path })
  const observedRevision = (await readCatalogSnapshot(storage)).folderRevisions[path]
  if (mode === 'rename') await renameCatalogFolder({ storage: reopened, path, name: 'renamed' })
  else await deleteCatalogItems({ storage: reopened, targets: [{ kind: 'folder', path }] })
  if (mode === 'recreate') await createCatalogFolder({ storage: reopened, path })
  const before = await reopened.readFullSnapshot()
  const err = await rejection(createCatalogSchemeV4({
    storage, entry: entry('旧目录依据的新建', path), makeCurrent: true,
    expectedFolderRevisions: [{ path, revision: observedRevision }],
  }))
  check('目标目录 ' + mode + ' 后禁止陈旧保存', err instanceof StorageVersionConflictError || err?.reason === 'target-folder-missing')
  check('陈旧保存不改当前项、草稿、目录或方案', JSON.stringify(await reopened.readFullSnapshot()) === JSON.stringify(before))
  if (mode === 'recreate') {
    const latest = (await readCatalogSnapshot(storage)).folderRevisions[path]
    const good = await createCatalogSchemeV4({
      storage, entry: entry('明确刷新后的新建', path),
      expectedFolderRevisions: [{ path, revision: latest }],
    })
    check('重新核对目录后只成功一次', !!(await reopened.readScheme(good.entry.id)))
  }
}
const first = await createCatalogSchemeV4({ storage, entry: entry('原名') })
const id = first.entry.id
const frozen = catalogExpectedFromSnapshot(await storage.readCatalogSnapshot(), {
  schemeIds: [id], folderPaths: [''],
})
await renameCatalogScheme({ storage: reopened, path: id, name: '另一页的新名称' })
const staleRename = await rejection(renameCatalogScheme({ storage, path: id, name: '旧页覆盖', expected: frozen }))
check('旧标签改名被拒，另一页名称不丢失', staleRename instanceof StorageVersionConflictError
  && (await reopened.readScheme(id)).entry.name === '另一页的新名称')
await createCatalogFolder({ storage, path: '/移入' })
const targetSeen = catalogExpectedFromSnapshot(await storage.readCatalogSnapshot(), {
  schemeIds: [id], folderPaths: ['', '/移入'],
})
await deleteCatalogItems({ storage: reopened, targets: [{ kind: 'folder', path: '/移入' }] })
await createCatalogFolder({ storage: reopened, path: '/移入' })
const staleMove = await rejection(moveCatalogScheme({ storage, path: id, targetFolder: '/移入', expected: targetSeen }))
check('单方案移动拒绝已重建的目标', staleMove instanceof StorageVersionConflictError
  && (await reopened.readScheme(id)).entry.folder === '')

const beforeMove = catalogExpectedFromSnapshot(await storage.readCatalogSnapshot(), {
  schemeIds: [id], folderPaths: [''],
})
await moveCatalogScheme({ storage: reopened, path: id, targetFolder: '/移入' })
const staleSource = await rejection(renameCatalogScheme({ storage, path: id, name: '跨目录覆盖', expected: beforeMove }))
check('另一页已移走方案，旧页不能在新目录改名', !!staleSource
  && (await storage.readScheme(id)).entry.name === '另一页的新名称')
const staleDelete = await rejection(deleteCatalogItems({
  storage, targets: [{ kind: 'scheme', id }], expected: beforeMove,
}))
check('另一页已移走方案，旧页不能删除新位置的方案', !!staleDelete && !!(await storage.readScheme(id)))
for (const path of ['/上层', '/上层/内层', '/上层/内层/子项', '/子项']) await createCatalogFolder({ storage, path })
const leaf = await createCatalogSchemeV4({ storage, entry: entry('随目录', '/上层/内层/子项') })
const single = await createCatalogSchemeV4({ storage, entry: entry('单独移动', '/上层/内层') })
const targets = [{ kind: 'scheme', id: single.entry.id }, { kind: 'folder', path: '/上层/内层/子项' }]
const blocked = await rejection(pasteCatalogItems({ storage, targets, op: 'cut', targetFolder: '/上层/内层/子项' }))
check('目标在所剪目录内时不部分提交', !!blocked && (await storage.readScheme(single.entry.id)).entry.folder === '/上层/内层')
const mixed = await pasteCatalogItems({ storage, targets, op: 'cut', targetFolder: '' })
check('批量移动回报实际移动的顶层项数', mixed.movedCount === 2)
const afterMove = await reopened.readCatalogSnapshot()
check('目录与方案混合剪切到根目录全部完成，重名避让', !afterMove.directories['/上层/内层/子项']
  && !!afterMove.directories['/子项'] && !!afterMove.directories['/子项-移动2']
  && (await reopened.readScheme(leaf.entry.id)).entry.folder === '/子项-移动2'
  && (await reopened.readScheme(single.entry.id)).entry.folder === '')
reopened.close()

console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed) process.exit(1)
