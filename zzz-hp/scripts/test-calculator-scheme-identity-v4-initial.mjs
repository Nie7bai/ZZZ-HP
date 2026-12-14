import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { isLocalSchemeIdentityId } from '../src/utils/calculatorSchemeIdentityMigration.ts'
import {
  CALCULATOR_LEGACY_STORAGE_KEYS as keys, checkCalculatorStorage, confirmCalculatorStorageMigration,
} from '../src/utils/calculatorStorageMigration.ts'

const make = (databaseName) => createCalculatorStorage({ factory: new IDBFactory(), databaseName, schemaVersion: 4 })
const blank = make('zzz-identity-v4-initial-empty')
assert.equal((await checkCalculatorStorage({ storage: blank, getLegacyItem: () => null })).status, 'ready')
assert.equal((await checkCalculatorStorage({
  storage: blank, getLegacyItem: () => { throw new Error('initialized empty database must not reread legacy') },
})).status, 'ready')
assert.equal((await blank.readFullSnapshot()).schemeList.length, 0)

const mkEntry = (name) => ({
  id: 's:/' + name, name, savedAt: 3, folder: '', order: 0,
  activeSlot: 0, teamSlots: [{ agentId: 'alice', rank: 0, wengineId: '', wengineRefine: 1,
    twoPieceDriveDiscId: '', fourPieceDriveDiscId: '' }],
  selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel',
  panelState: {}, slots: [{ prepared: [], flow: [] }],
})
const a = mkEntry('A')
const c = mkEntry('C')
const broken = { id: 's:/B', name: 'B', marker: 'preserve damaged original' }
const legacy = {
  [keys.schemeStore]: JSON.stringify({ version: 4, dirs: {}, schemes: { [a.id]: a, [broken.id]: broken, [c.id]: c } }),
  [keys.loadedSchemeId]: a.id,
  [keys.workingDraft]: JSON.stringify({ ...c, loadedSchemeId: c.id, savedAt: 99 }),
  [keys.customSkills]: '[]',
  [keys.customSkillGroups]: '[]',
}
const pristine = structuredClone(legacy)
const storage = make('zzz-identity-v4-initial-legacy')
const options = { storage, getLegacyItem: (key) => legacy[key] ?? null }
assert.equal((await checkCalculatorStorage(options)).status, 'needs-confirmation')
assert.equal(await storage.readMigrationCompleted(), false)
assert.equal((await storage.readCatalogSnapshot()).schemeList.length, 0)
assert.equal((await confirmCalculatorStorageMigration(options)).migrated, true)
const snapshot = await storage.readFullSnapshot()
assert.deepEqual(snapshot.schemeList.map((row) => row.name).sort(), ['A', 'C'])
assert.ok(snapshot.schemeList.every((row) => isLocalSchemeIdentityId(row.id)))
assert.equal(snapshot.currentSchemeId, snapshot.schemeList.find((row) => row.name === 'A').id)
assert.equal(snapshot.draft.loadedSchemeId, snapshot.schemeList.find((row) => row.name === 'C').id)
assert.equal(snapshot.draft.savedAt, 99)
const catalog = await storage.readCatalogSnapshot()
const quarantine = catalog.quarantinedSchemes.find((row) => row.sourceKey === broken.id)
assert.ok(quarantine)
assert.deepEqual((await storage.readQuarantineRecord(quarantine.id)).raw, broken)
assert.deepEqual(legacy, pristine)
assert.equal((await confirmCalculatorStorageMigration({
  storage, getLegacyItem: () => { throw new Error('migration reran') },
})).alreadyCompleted, true)
// 未登记完成标记却已有 v4 写入：必须可见失败并保留原数据，不能清库或用旧键覆盖。
const conflictStorage = make('zzz-identity-v4-initial-conflict')
const { id: ignoredKeepId, ...keepEntry } = mkEntry('K')
const kept = await conflictStorage.createSchemeV4({ entry: { ...keepEntry, name: 'K' } })
let conflictError = null
try {
  await confirmCalculatorStorageMigration({
    storage: conflictStorage,
    getLegacyItem: (key) => legacy[key] ?? null,
  })
} catch (error) {
  conflictError = error
}
assert.equal(conflictError?.name, 'CalculatorV4InitializationConflictError')
assert.equal(conflictError?.reason, undefined)
assert.equal(await conflictStorage.readMigrationCompleted(), false)
const keptCatalog = await conflictStorage.readCatalogSnapshot()
assert.deepEqual(keptCatalog.schemeList.map((row) => row.id), [kept.entry.id])
assert.deepEqual(legacy, pristine)
console.log('v4 first initialization: blank store, legacy confirmation, separate current/draft, bad B, idempotence and existing-content refusal pass')
