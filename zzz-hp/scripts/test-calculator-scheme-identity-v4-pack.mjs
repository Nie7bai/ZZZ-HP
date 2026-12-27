import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { isLocalSchemeIdentityId } from '../src/utils/calculatorSchemeIdentityMigration.ts'
import {
  exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage,
} from '../src/utils/damageCalcHistory.ts'

const seedId = '12345678-1234-4234-8234-123456789abc'
const storage = createCalculatorStorage({
  factory: new IDBFactory(), databaseName: 'zzz-identity-v4-pack-check',
})
function scheme(name, id, marker = name) {
  return {
    id, name, folder: '', order: 0, savedAt: 10,
    teamSlots: [{ agentId: 'alice', rank: 0, wengineId: '', wengineRefine: 1,
      twoPieceDriveDiscId: '', fourPieceDriveDiscId: '' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel',
    customSkills: [],
    panelState: {enemyInput:{bossName:marker}}, slots: [{ flow: [] }],
  }
}
function pack(schemes, currentId = null) {
  return JSON.stringify({
    type: 'zzz-hp-schemes', version: 8, exportedAt: 1, dirs: {},
    schemes, currentId,
  })
}

const local = await storage.createSchemeV4({ entry: scheme('本机原件', ''), generateId: () => seedId })
const input = pack({ [seedId]: scheme('外来方案', seedId, 'remote') })
let merged = await importDamageCalcHistoryIntoStorage(input, { storage, mode: 'merge' })
assert.deepEqual(merged.errors, [])
assert.equal(merged.added, 1)
const first = await storage.readCatalogSnapshot()
const imported = first.schemeList.find((row) => row.name === '外来方案')
assert.ok(isLocalSchemeIdentityId(imported.id) && imported.id !== seedId)
assert.equal((await storage.readScheme(seedId)).entry.name, local.entry.name)
merged = await importDamageCalcHistoryIntoStorage(input, { storage, mode: 'merge' })
assert.equal(merged.added, 0)
assert.equal((await storage.readCatalogSnapshot()).schemeList.length, 2)

const preset = { version: 8,
  id: 'preset-id', name: '本机原件', folder: '',
  payload: scheme('本机原件', seedId, 'different-content'),
}
const { id: _id, name: _name, folder: _folder, order: _order, ...oldBody } = local.entry
await storage.selectSchemeV4({
  schemeId: seedId, expectedSchemeRevision: local.schemeRevision,
  expectedDraftRevision: 0,
})
await storage.saveWorkingDraftV4({draft:{...oldBody,loadedSchemeId:seedId,loadedSchemeRevision:local.schemeRevision},expectedDraftRevision:(await storage.readVersion()).draftRevision})
const beforePreset = await storage.readRestoreSnapshot()
const shared1 = await useSharedSchemeIntoStorage(preset, { storage })
storage.close()
const afterFirstPreset = await storage.readRestoreSnapshot()
assert.equal(afterFirstPreset.currentSchemeId, shared1.loadedId)
assert.equal(afterFirstPreset.draft, null)
assert.equal(afterFirstPreset.scheme.panelState.enemyInput.bossName, 'different-content')
assert.equal(afterFirstPreset.draftRevision, beforePreset.draftRevision + 1)
const shared2 = await useSharedSchemeIntoStorage(preset, { storage })
assert.equal((await storage.readRestoreSnapshot()).draftRevision, afterFirstPreset.draftRevision + 1)
const beforeFailure = await storage.readFullSnapshot()
await assert.rejects(useSharedSchemeIntoStorage(preset, { storage, expected: { draftRevision: beforePreset.draftRevision } }))
assert.deepEqual(await storage.readFullSnapshot(), beforeFailure)
const oldAdd = IDBObjectStore.prototype.add
try {
  IDBObjectStore.prototype.add = function (record, ...args) {
    if (this.name === 'draft' && record.part === 'meta') throw new DOMException('fixture workspace revision failure', 'QuotaExceededError')
    return oldAdd.call(this, record, ...args)
  }
  const differentPreset = { ...preset, id: 'another-preset', name: '异名', payload: scheme('异名', '', 'other-marker') }
  await assert.rejects(useSharedSchemeIntoStorage(differentPreset, { storage }))
} finally {
  IDBObjectStore.prototype.add = oldAdd
}
storage.close()
assert.deepEqual(await storage.readFullSnapshot(), beforeFailure)
assert.deepEqual(shared1.errors, [])
assert.ok(isLocalSchemeIdentityId(shared1.loadedId) && shared1.loadedId !== seedId)
assert.equal(shared2.loadedId, shared1.loadedId)
assert.equal(shared2.reusedExisting, true)
assert.equal((await storage.readScheme(seedId)).entry.name, '本机原件')

const replaced = await importDamageCalcHistoryIntoStorage(
  pack({ 's:/新库': scheme('新库', 's:/新库') }, 's:/新库'),
  { storage, mode: 'replace' },
)
assert.deepEqual(replaced.errors, [])
const result = await storage.readFullSnapshot()
assert.equal(Object.keys(result.store.schemes).length, 1)
assert.ok(isLocalSchemeIdentityId(result.currentSchemeId))
assert.equal(result.currentSchemeId, replaced.loadedId)
assert.equal(result.store.schemes[result.currentSchemeId].name, '新库')
assert.equal(result.draft, null)
const exported = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage }))
assert.deepEqual(Object.keys(exported.schemes), ['s:/新库'])
assert.equal(exported.currentId, 's:/新库')
// Workspace transitions must not depend on a successful automatic draft save.
const put = IDBObjectStore.prototype.put
try {
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name === 'draft') throw new DOMException('draft full', 'QuotaExceededError')
    return put.apply(this, args)
  }
  const created = await storage.createSchemeV4({
    entry: scheme('另存', ''), makeCurrent: true, expectedDraftRevision: result.draftRevision,
  })
  const edited = await storage.overwriteSchemeV4({
    schemeId: created.entry.id, entry: scheme('另存', created.entry.id, 'edited'), makeCurrent: true,
    expectedSchemeRevision: created.schemeRevision, expectedDraftRevision: created.draftRevision,
  })
  storage.close()
  const saved = await storage.readRestoreSnapshot()
  assert.equal(saved.draft, null)
  assert.equal(saved.scheme.panelState.enemyInput.bossName, 'edited')
  assert.equal(saved.draftRevision, edited.draftRevision)
  const used = await useSharedSchemeIntoStorage(preset, { storage })
  assert.deepEqual(used.errors, [])
  storage.close()
  const live = await storage.readRestoreSnapshot()
  assert.equal(live.draft, null)
  assert.equal(live.currentSchemeId, used.loadedId)
  assert.equal(live.scheme.panelState.enemyInput.bossName, 'different-content')
  assert.equal(live.draftRevision, edited.draftRevision + 1)
} finally {
  IDBObjectStore.prototype.put = put
}
for (const mode of ['merge', 'replace']) {
  const older = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'legacy-hierarchy-' + mode })
  const name = '旧包没有单独声明目录'
  const key = 's:/父/子/' + name
  const entry = scheme(name, key)
  delete entry.customSkills // v3 正文没有方案内定义
  entry.folder = '/父/子'
  entry.teamSlots = [null, ...entry.teamSlots]
  const source = JSON.stringify({
    type: 'zzz-hp-schemes', version: 3, dirs: {}, schemes: { [key]: entry }, currentId: key,
  })
  const importedLegacy = await importDamageCalcHistoryIntoStorage(source, { storage: older, mode })
  assert.match(importedLegacy.errors[0], /不兼容/)
  assert.equal(importedLegacy.added, 0)
  assert.deepEqual(Object.keys((await older.readFullSnapshot()).store.schemes), [])
  older.close()
}
console.log('v4 exchange path: merge/UUID collision, repeat, preset, legacy rejection, full replacement and export pass')
