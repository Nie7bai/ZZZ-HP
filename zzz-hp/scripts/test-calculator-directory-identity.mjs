import { bindVueFunctions } from './_vueSetupHarness.mjs'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import {
  createCalculatorStorage,
  StorageVersionConflictError,
  CalculatorV4WriteRejectedError,
} from '../src/utils/calculatorStorage.ts'
import {
  renameCatalogFolder,
  moveCatalogFolder,
  overwriteCatalogSchemeV4,
  pasteCatalogItems,
  catalogExpectedFromSnapshot,
  createCatalogFolder,
  createCatalogSchemeV4,
  deleteCatalogItems,
  moveCatalogScheme,
  renameCatalogScheme,
} from '../src/utils/damageCalcCatalog.ts'

const factory = new IDBFactory()
const entry = (name, folder = '', marker = 2) => ({
  id: '',
  name,
  folder,
  order: 0,
  savedAt: 1000,
  teamSlots: [
    {
      agentId: 'a',
      rank: 0,
      wengineId: '',
      wengineRefine: 1,
      twoPieceDriveDiscId: '',
      fourPieceDriveDiscId: '',
    },
  ],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'optimal',
  panelState: { externalPanel: {}, enemyInput: { level: marker } },
  slots: [{ prepared: [], flow: [{ id: 'hit' }] }],
})
const target = (id) => ({ kind: 'scheme', id })
function pair(databaseName) {
  const open = () => createCalculatorStorage({ factory, databaseName })
  return { a: open(), b: open(), open }
}
async function populate(a) {
  for (const path of ['/柳', '/柳/极性紊乱', '/柳/空目录', '/目标', '/其他']) {
    await createCatalogFolder({ storage: a, path })
  }
  const body = entry('甲', '/柳/极性紊乱')
  return (
    await createCatalogSchemeV4({
      storage: a,
      entry: body,
      makeCurrent: true,
      draft: { ...body, loadedSchemeId: '' },
      expectedDraftRevision: 0,
    })
  ).entry.id
}
for (const operation of ['改名', '改回', '移走', '覆盖', '重建']) {
  const { a, b, open } = pair('K1-' + operation)
  const id = await populate(a)
  const snap = await a.readCatalogSnapshot()
  const expected = catalogExpectedFromSnapshot(snap, { schemeIds: [id], folderPaths: ['/柳/极性紊乱'] })
  const targets = [target(id)]
  const args = { storage: b, path: id }
  if (operation === '覆盖')
    await b.overwriteSchemeV4({
      schemeId: id,
      expectedSchemeRevision: 1,
      entry: entry('甲', '/柳/极性紊乱', 7),
    })
  else if (operation === '移走') await moveCatalogScheme({ ...args, targetFolder: '/其他' })
  else if (operation === '重建') {
    await deleteCatalogItems({ storage: b, targets })
    await createCatalogSchemeV4({ storage: b, entry: entry('甲', '/柳/极性紊乱') })
  } else {
    await renameCatalogScheme({ ...args, name: '乙' })
    if (operation === '改回') await renameCatalogScheme({ ...args, name: '甲' })
  }
  const before = await b.readFullSnapshot()
  await assert.rejects(
    deleteCatalogItems({ storage: a, targets, expected }),
    undefined,
    'K1 旧确认误删：' + operation,
  )
  a.close()
  b.close()
  const reopened = open()
  assert.deepEqual(await reopened.readFullSnapshot(), before)
  reopened.close()
  console.log('PASS K1', operation)
}

const dir = (snap, path) => ({ kind: 'folder', id: snap.folderNodes[path].id, path })
async function raw(a, action) {
  const db = await new Promise((resolve, reject) => {
    const req = factory.open(a)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction([...db.objectStoreNames], action ? 'readwrite' : 'readonly')
      const result = {}
      for (const name of db.objectStoreNames) {
        const store = tx.objectStore(name)
        store.getAll().onsuccess = (e) => {
          result[name] = e.target.result
          action?.(store, result[name])
        }
      }
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
{
  const name = 'K2',
    { a, b, open } = pair(name)
  const id = await populate(a)
  const snapshot = await a.readCatalogSnapshot()
  const before = await raw(name)
  const expected = catalogExpectedFromSnapshot(snapshot)
  await renameCatalogFolder({ storage: b, path: '/柳', name: '月城柳' })
  await moveCatalogFolder({ storage: b, path: '/月城柳', targetFolder: '/目标' })
  const moved = await raw(name)
  for (const key of ['schemes', 'schemeList', 'draft']) assert.deepEqual(moved[key], before[key])
  for (const path of ['/柳/空目录', '/柳/极性紊乱']) {
    const node = snapshot.folderNodes[path]
    assert.deepEqual(
      moved.directories.find((d) => d.id === node.id),
      node,
    )
  }
  const input = { storage: a, schemeId: id, expectedSchemeRevision: 1, entry: entry('甲', '', 7) }
  await assert.rejects(overwriteCatalogSchemeV4({ ...input, expected }))
  await overwriteCatalogSchemeV4(input)
  a.close()
  b.close()
  const reopened = open()
  const saved = await reopened.readScheme(id)
  assert.equal(saved.entry.folder, '/目标/月城柳/极性紊乱')
  assert.equal(saved.entry.panelState.enemyInput.level, 7)
  assert.equal((await raw(name)).schemes[0].locationRevision, before.schemes[0].locationRevision)
  reopened.close()
  console.log('PASS K2/K14')
}
for (const change of ['移动', '重建', '加成员', '无关']) {
  for (const operation of ['创建', '剪切', '复制', '移动']) {
    const name = 'K3' + change + operation,
      { a, b } = pair(name)
    const id = await populate(a)
    const snapshot = await a.readCatalogSnapshot()
    const expected = catalogExpectedFromSnapshot(snapshot)
    const path = '/目标'
    if (change === '移动') await moveCatalogFolder({ storage: b, path, targetFolder: '/其他' })
    if (change === '重建') {
      await deleteCatalogItems({ storage: b, targets: [dir(snapshot, path)] })
      await createCatalogFolder({ storage: b, path })
    }
    if (change === '加成员') await createCatalogSchemeV4({ storage: b, entry: entry('乙', path) })
    if (change === '无关') await createCatalogSchemeV4({ storage: b, entry: entry('乙', '/其他') })
    const act = () =>
      operation === '创建'
        ? createCatalogSchemeV4({ storage: a, entry: entry('丙', path), expected })
        : operation === '移动'
          ? moveCatalogScheme({ storage: a, path: id, targetFolder: path, expected })
          : pasteCatalogItems({
              storage: a,
              op: operation === '剪切' ? 'cut' : 'copy',
              targets: [target(id)],
              targetFolder: path,
              expected,
            })
    if (change === '无关') await act()
    else {
      const before = await raw(name)
      await assert.rejects(act())
      await a.readCatalogSnapshot()
      await assert.rejects(act())
      assert.deepEqual(await raw(name), before)
    }
    a.close()
    b.close()
  }
}
console.log('PASS K3')
{
  const name = 'K4',
    { a, b } = pair(name)
  const id = await populate(a)
  const snap = await a.readCatalogSnapshot()
  const expected = catalogExpectedFromSnapshot(snap)
  await b.overwriteSchemeV4({ schemeId: id, entry: entry('甲', '', 7), expectedSchemeRevision: 1 })
  await assert.rejects(
    pasteCatalogItems({ storage: a, op: 'copy', targets: [target(id)], targetFolder: '/目标', expected }),
  )
  await renameCatalogScheme({ storage: a, path: id, name: '乙', expected })
  assert.equal((await a.readScheme(id)).entry.panelState.enemyInput.level, 7)
  a.close()
  b.close()
}
{
  const name = 'K11',
    { a, open } = pair(name)
  const id = await populate(a)
  const snap = await a.readCatalogSnapshot()
  const targets = [dir(snap, '/柳'), dir(snap, '/柳/空目录'), target(id), target(id)]
  const result = await pasteCatalogItems({
    storage: a,
    op: 'copy',
    targets,
    targetFolder: '/柳/极性紊乱',
    expected: catalogExpectedFromSnapshot(snap),
  })
  assert.equal(result.count, 1)
  a.close()
  const reopened = open()
  const after = await reopened.readCatalogSnapshot()
  assert.equal(after.schemeList.length, 2)
  assert.equal(Object.keys(after.directories).length, 8)
  const copy = after.schemeList.find((row) => row.id !== id)
  assert.equal(copy.folder, '/柳/极性紊乱/柳/极性紊乱')
  assert.equal((await reopened.readScheme(copy.id)).entry.panelState.enemyInput.level, 2)
  assert.ok(after.directories['/柳/极性紊乱/柳/空目录'])
  const before = await raw(name)
  assert.equal(
    (await pasteCatalogItems({ storage: reopened, targets, op: 'cut', targetFolder: '' })).movedCount,
    0,
  )
  assert.deepEqual(await raw(name), before)
  reopened.close()
  console.log('PASS K4/K6/K11')
}
for (const change of ['新增', '移出', '改名', '覆盖']) {
  const name = 'K12' + change,
    { a, b } = pair(name)
  const id = await populate(a)
  const other = (await createCatalogSchemeV4({ storage: a, entry: entry('丙') })).entry.id
  const snap = await a.readCatalogSnapshot()
  const expected = catalogExpectedFromSnapshot(snap)
  const targets = [dir(snap, '/柳'), target(other)]
  if (change === '新增') await createCatalogSchemeV4({ storage: b, entry: entry('丁', '/柳/极性紊乱') })
  if (change === '移出') await moveCatalogScheme({ storage: b, path: id, targetFolder: '/其他' })
  if (change === '改名') await renameCatalogScheme({ storage: b, path: id, name: '乙' })
  if (change === '覆盖')
    await b.overwriteSchemeV4({ schemeId: id, entry: entry('甲', '', 7), expectedSchemeRevision: 1 })
  const before = await raw(name)
  await assert.rejects(deleteCatalogItems({ storage: a, expected, targets }))
  await assert.rejects(
    pasteCatalogItems({ storage: a, op: 'copy', targets, targetFolder: '/目标', expected }),
  )
  const cut = () => pasteCatalogItems({ storage: a, op: 'cut', targets, targetFolder: '/目标', expected })
  if (change === '覆盖') {
    assert.equal((await cut()).movedCount, 2)
    assert.equal((await a.readScheme(id)).entry.panelState.enemyInput.level, 7)
  } else {
    await assert.rejects(cut())
    assert.deepEqual(await raw(name), before)
  }
  a.close()
  b.close()
}
console.log('PASS K5/K12')
for (const damage of ['scheme', 'folder', 'cycle', 'self']) {
  const name = 'K15' + damage,
    { a, open } = pair(name)
  const id = await populate(a)
  const healthy = (await createCatalogSchemeV4({ storage: a, entry: entry('乙', '/其他') })).entry.id
  const snapshot = await a.readCatalogSnapshot()
  await raw(name, (store, rows) => {
    if (damage === 'scheme' && store.name === 'schemes')
      store.put({ ...rows.find((x) => x.id === id), parentId: 'missing' })
    if (damage !== 'scheme' && store.name === 'directories') {
      const node = snapshot.folderNodes[damage === 'cycle' ? '/柳' : '/柳/极性紊乱']
      store.put({
        ...node,
        parentId: damage === 'folder' ? 'missing' : snapshot.folderNodes['/柳/极性紊乱'].id,
      })
    }
  })
  const before = await raw(name)
  const snap = await a.readCatalogSnapshot()
  assert.equal(snap.issues.length, damage === 'cycle' ? 4 : damage === 'scheme' ? 1 : 2)
  assert.deepEqual(
    snap.schemeList.map((r) => r.id),
    [healthy],
  )
  await assert.rejects(a.readScheme(id), new RegExp(id))
  await assert.rejects(deleteCatalogItems({ storage: a, targets: [target(healthy), target(id)] }))
  assert.deepEqual(await raw(name), before)
  const evidence = await a.readDirectoryEvidence('scheme', id)
  await a.overwriteSchemeV4({ schemeId: healthy, expectedSchemeRevision: 1, entry: entry('乙', '', 7) })
  a.close()
  const re = open()
  assert.deepEqual(await re.readDirectoryEvidence('scheme', id), evidence)
  assert.equal((await re.readScheme(healthy)).entry.panelState.enemyInput.level, 7)
  re.close()
}
console.log('PASS K15')

{
  const name = 'K4-旧入口',
    { a, b } = pair(name)
  const id = await populate(a)
  const basis = await a.readCatalogSnapshot()
  const from = { folder: '/柳/极性紊乱', name: '甲' }
  const to = { folder: '/目标', name: '乙' }
  const expected = {
    basis,
    schemeRevision: 1,
    sourceFolderRevision: basis.folderRevisions[from.folder],
    targetFolderRevision: basis.folderRevisions[to.folder],
  }
  await b.overwriteSchemeV4({ schemeId: id, entry: entry('甲', '', 7), expectedSchemeRevision: 1 })
  const moved = await a.relocateSchemeV4({ schemeId: id, from, to, expected })
  assert.equal(moved.schemeRevision, 2)
  assert.equal(moved.entry.panelState.enemyInput.level, 7)
  const before = await raw(name)
  await assert.rejects(a.commitSchemeIdentityBatchV4({ deleteSchemes: [{ schemeId: id }] }), /依据/)
  assert.deepEqual(await raw(name), before)
  a.close()
  b.close()
}
{
  const name = 'K7',
    { a, b } = pair(name)
  const id = await populate(a)
  await createCatalogFolder({ storage: a, path: '/' + id })
  await createCatalogFolder({ storage: a, path: '/柳/极性紊乱/甲' })
  const basis = await a.readCatalogSnapshot()
  const expected = catalogExpectedFromSnapshot(basis)
  const race = await Promise.allSettled(
    [a, b].map((storage) => createCatalogSchemeV4({ storage, entry: entry('柳'), expected })),
  )
  assert.equal(race.filter((item) => item.status === 'fulfilled').length, 1)
  await deleteCatalogItems({ storage: a, targets: [target(id)], expected })
  const after = await b.readCatalogSnapshot()
  assert.equal(after.folderNodes['/' + id].id, basis.folderNodes['/' + id].id)
  assert.equal(after.folderNodes['/柳/极性紊乱/甲'].id, basis.folderNodes['/柳/极性紊乱/甲'].id)
  assert.equal(after.currentSchemeId, null)
  assert.equal((await b.readWorkingDraft()).draft.loadedSchemeId, '')
  a.close()
  b.close()
  console.log('PASS K7 竞争、同名、来源解绑')
}
for (const version of [1, 2, 3, 4]) {
  const name = 'K8-物理' + version
  const id = version === 4 ? '55555555-5555-4555-8555-555555555555' : 's:/父/子/甲'
  const body = { ...entry('甲', '/父/子'), id }
  const { buildSchemeListEntry } = await import('../src/utils/calculatorStorage.ts')
  const db = await new Promise((resolve, reject) => {
    const req = factory.open(name, version)
    req.onupgradeneeded = () => {
      const create = (store, keyPath) => req.result.createObjectStore(store, { keyPath })
      const bodies = create('schemes', 'id')
      const list = create('schemeList', 'id')
      for (const row of [
        body,
        ...['A', 'B', 'C', 'D'].map((name, index) => ({
          ...body,
          name,
          id: version === 4 ? '44444444-4444-4444-8444-44444444444' + index : 's:/父/子/' + name,
        })),
      ]) {
        bodies.add({ id: row.id, revision: 6, entry: row })
        list.add(buildSchemeListEntry(row, 6))
      }
      const dirs = create('directories', 'path')
      dirs.put({ path: '/空', createdAt: 12, order: 1, revision: 3 })
      const meta = create('meta', 'key')
      meta.add({ key: 'storeRevision', value: 12 })
      meta.add({ key: 'currentSchemeId', value: id })
      if (version === 4) meta.add({ key: 'schemeIdentity', version: 1 })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  db.close()
  const { a, open } = pair(name)
  const snap = await a.readCatalogSnapshot()
  assert.equal(snap.storeRevision, 13)
  assert.equal(snap.folderNodes['/空'].createdAt, 12)
  assert.ok(snap.folderNodes['/父'])
  assert.equal(snap.currentSchemeId, snap.schemeList.find((row) => row.name === '甲').id)
  const order = snap.schemeList
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((row) => row.name)
  assert.deepEqual(order, ['A', 'B', 'C', 'D', '甲'])
  if (version === 4) assert.equal(snap.currentSchemeId, id)
  const restored = await a.readScheme(snap.currentSchemeId)
  assert.equal(restored.entry.folder, body.folder)
  assert.equal(restored.revision, 6)
  a.close()
  const re = open()
  assert.deepEqual(await re.readCatalogSnapshot(), snap)
  re.close()
  console.log('PASS K8', version, snap.currentSchemeId)
}

{
  const name = 'K14-页面重试'
  const { a, b } = pair(name)
  const id = await populate(a)
  const schemeSaveConflict = { value: null }
  const catalogSnapshot = { value: await a.readCatalogSnapshot() }
  const historyMessage = { value: '' }
  const { applySchemeConflict, reloadSchemeSaveConflict, retrySchemeSaveConflict } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
    ['applySchemeConflict', 'reloadSchemeSaveConflict', 'retrySchemeSaveConflict'],
    {
      schemeSaveConflict,
      catalogSnapshot,
      historyMessage,
      StorageVersionConflictError,
      CalculatorV4WriteRejectedError,
      catalogExpectedFromSnapshot,
      refreshCatalogSnapshot: async () => {
        catalogSnapshot.value = await a.readCatalogSnapshot()
      },
      captureWorkingDraft: () => null,
      cloneDraftAsPlainJson: structuredClone,
      savedDraftRevision: 1,
      overwriteCatalogSchemeV4: (input) => overwriteCatalogSchemeV4({ ...input, storage: a }),
    },
  )
  const body = entry('甲', '', 7)
  const expected = catalogExpectedFromSnapshot(catalogSnapshot.value)
  await renameCatalogScheme({ storage: b, path: id, name: '乙' })
  const err = await overwriteCatalogSchemeV4({
    storage: a,
    schemeId: id,
    entry: body,
    expected,
    expectedSchemeRevision: 1,
  }).catch((e) => e)
  assert.ok(err instanceof StorageVersionConflictError)
  applySchemeConflict(id, '甲', 1, body, err)
  assert.equal((await retrySchemeSaveConflict()).ok, false)
  await reloadSchemeSaveConflict()
  assert.match(schemeSaveConflict.value.view.message, /极性紊乱\/乙/)
  await renameCatalogScheme({ storage: b, path: id, name: '丙' })
  const before = await raw(name)
  assert.equal((await retrySchemeSaveConflict()).ok, false)
  assert.deepEqual(await raw(name), before)
  await reloadSchemeSaveConflict()
  assert.equal((await retrySchemeSaveConflict()).ok, true)
  const saved = await b.readScheme(id)
  assert.equal(saved.entry.name, '丙')
  assert.equal(saved.entry.panelState.enemyInput.level, 7)
  a.close()
  b.close()
  console.log('PASS K14 页面覆盖重试需重新确认，不能丢失位置依据')
}
