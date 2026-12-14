import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { isLocalSchemeIdentityId } from '../src/utils/calculatorSchemeIdentityMigration.ts'
import {
  exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage,
} from '../src/utils/damageCalcHistory.ts'

const seedId = '12345678-1234-4234-8234-123456789abc'
const storage = createCalculatorStorage({
  factory: new IDBFactory(), databaseName: 'zzz-identity-v4-pack-check', schemaVersion: 4,
})
function scheme(name, id, marker = name) {
  return {
    id, name, folder: '', order: 0, savedAt: 10,
    teamSlots: [{ agentId: 'alice', rank: 0, wengineId: '', wengineRefine: 1,
      twoPieceDriveDiscId: '', fourPieceDriveDiscId: '' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel',
    panelState: {}, slots: [{ prepared: [], flow: [{ id: marker }] }],
  }
}
function pack(schemes, currentId = null) {
  return JSON.stringify({
    type: 'zzz-hp-schemes', version: 4, exportedAt: 1, dirs: {},
    schemes, currentId, customSkills: [], skillGroups: [],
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

const preset = {
  id: 'preset-id', name: '本机原件', folder: '',
  payload: scheme('本机原件', seedId, 'different-content'),
  dependencies: { customSkills: [], skillGroups: [] },
}
const { id: _id, name: _name, folder: _folder, order: _order, ...oldBody } = local.entry
await storage.selectSchemeV4({
  schemeId: seedId, expectedSchemeRevision: local.schemeRevision,
  draft: { ...oldBody, loadedSchemeId: seedId }, expectedDraftRevision: 0,
})
const beforePreset = await storage.readRestoreSnapshot()
const shared1 = await useSharedSchemeIntoStorage(preset, { storage })
storage.close()
const afterFirstPreset = await storage.readRestoreSnapshot()
assert.equal(afterFirstPreset.currentSchemeId, shared1.loadedId)
assert.equal(afterFirstPreset.draft.loadedSchemeId, shared1.loadedId)
assert.equal(afterFirstPreset.draft.loadedSchemeRevision, afterFirstPreset.schemeRevision)
assert.equal(afterFirstPreset.draft.slots[0].flow[0].id, 'different-content')
assert.deepEqual(afterFirstPreset.draft.teamSlots, afterFirstPreset.scheme.teamSlots)
assert.deepEqual(afterFirstPreset.draft.panelState, afterFirstPreset.scheme.panelState)
assert.equal(afterFirstPreset.draftRevision, beforePreset.draftRevision + 1)
const shared2 = await useSharedSchemeIntoStorage(preset, { storage })
assert.equal((await storage.readRestoreSnapshot()).draftRevision, afterFirstPreset.draftRevision + 1)
const beforeFailure = await storage.readFullSnapshot()
await assert.rejects(useSharedSchemeIntoStorage(preset, { storage, expected: { draftRevision: beforePreset.draftRevision } }))
assert.deepEqual(await storage.readFullSnapshot(), beforeFailure)
const oldPut = IDBObjectStore.prototype.put
try {
  IDBObjectStore.prototype.put = function (record, ...args) {
    if (this.name === 'draft' && record.part === 'meta') throw new DOMException('fixture draft quota failure', 'QuotaExceededError')
    return oldPut.call(this, record, ...args)
  }
  const differentPreset = { ...preset, id: 'another-preset', name: '异名', payload: scheme('异名', '', 'other-marker') }
  await assert.rejects(useSharedSchemeIntoStorage(differentPreset, { storage }))
} finally {
  IDBObjectStore.prototype.put = oldPut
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
const exported = JSON.parse(await exportDamageCalcHistoryFromStorage([], { storage }))
assert.deepEqual(Object.keys(exported.schemes), ['s:/新库'])
assert.equal(exported.currentId, 's:/新库')
for (const mode of ['merge', 'replace']) {
  const older = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'legacy-hierarchy-' + mode, schemaVersion: 4 })
  const name = '旧包没有单独声明目录'
  const key = 's:/父/子/' + name
  const entry = scheme(name, key)
  entry.folder = '/父/子'
  entry.teamSlots = [null, ...entry.teamSlots]
  const source = JSON.stringify({
    type: 'zzz-hp-schemes', version: 3, dirs: {}, schemes: { [key]: entry }, currentId: key,
  })
  const importedLegacy = await importDamageCalcHistoryIntoStorage(source, { storage: older, mode })
  assert.deepEqual(importedLegacy.errors, [])
  assert.equal(importedLegacy.added, 1)
  older.close()
  const result = await older.readFullSnapshot()
  assert.ok(result.store.dirs['/父'])
  assert.ok(result.store.dirs['/父/子'])
  const [restored] = Object.values(result.store.schemes)
  assert.equal(restored.teamSlots[0].agentId, '')
  assert.equal(restored.teamSlots[1].agentId, 'alice')
  assert.equal(restored.folder, '/父/子')
  const modernInvalid = JSON.stringify({ type: 'zzz-hp-schemes', version: 5, dirs: {}, schemes: { [key]: entry } })
  assert.equal((await importDamageCalcHistoryIntoStorage(modernInvalid, { storage: older, mode: 'replace' })).quarantinedCount, 1)
  assert.equal(Object.values((await older.readFullSnapshot()).store.schemes)[0].id, restored.id)
  older.close()
}
console.log('v4 exchange path: merge/UUID collision, repeat, preset, legacy implicit directories and empty slots, full replacement and export pass')
