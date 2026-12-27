import { fixtureSlot, withFixtureCatalog } from './_seedCalculatorStorage.mjs'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'

const factory = new IDBFactory()
const databaseName = 'zzz-identity-v4-boundaries'
const storage = withFixtureCatalog(createCalculatorStorage({ factory, databaseName }))
const entry = {
  id: '', folder: '', name: 'Root', order: 0, savedAt: 10,
  teamSlots: [], activeSlot: 0, selectedBangbooId: 'none',
  bangbooRefine: 1, panelCalcMode: 'optimal',
  customSkills: [],
  panelState: { externalPanel: {}, enemyInput: {} },
  slots: [{ flow: [] }],
}
const made = await storage.createSchemeV4({ entry })
const rootVersion = (await storage.readCatalogSnapshot()).folderRevisions['']
assert.ok(rootVersion > 0, 'fixture uses a real nonzero root revision')
let firstError
try {
  const moved = await storage.relocateSchemeV4({
    schemeId: made.entry.id,
    from: { folder: '', name: 'Root' },
    to: { folder: '', name: 'Root renamed' },
    expected: {
      basis: await storage.readCatalogSnapshot(),
      schemeRevision: made.schemeRevision,
      sourceFolderRevision: rootVersion,
      targetFolderRevision: rootVersion,
    },
  })
  assert.equal(moved.entry.id, made.entry.id)
  assert.equal(moved.entry.name, 'Root renamed')
  console.log('PASS: root rename respects actual root revision')
} catch (error) {
  firstError = error
}
const originalDraft = {
  ...entry, loadedSchemeId: made.entry.id, savedAt: 10,
  customSkills: [],
  panelState: { externalPanel: {}, enemyInput: { bossName: 'original draft body' } },
}
const saved = await storage.saveWorkingDraftV4({ draft: originalDraft, expectedDraftRevision: 0 })
const raw = await new Promise((ok, fail) => {
  const request = factory.open(databaseName)
  request.onsuccess = () => ok(request.result)
  request.onerror = () => fail(request.error)
})
await new Promise((ok, fail) => {
  const tx = raw.transaction(['schemes', 'schemeList'], 'readwrite')
  tx.objectStore('schemes').delete(made.entry.id)
  tx.objectStore('schemeList').delete(made.entry.id)
  tx.oncomplete = ok
  tx.onerror = () => fail(tx.error)
})
raw.close()
const result = await storage.saveWorkingDraftV4({
  draft: {
    ...originalDraft, panelState: { externalPanel: {}, enemyInput: { bossName: 'do not write body' } },
    slots: [fixtureSlot('updated-flow')],
  },
  expectedDraftRevision: saved.draftRevision,
  writeMode: 'slots-only',
})
const reloaded = (await storage.readWorkingDraft()).draft
assert.equal(result.sourceStatus, 'unlinked-missing')
assert.equal(reloaded.loadedSchemeId, '', 'deleted source must be unlinked on disk')
assert.equal(reloaded.panelState.enemyInput.bossName, 'original draft body')
assert.equal(reloaded.slots[0].flow[0].id, 'updated-flow')
console.log('PASS: slots-only save unlinks a missing source without overwriting body fields')
if (firstError) throw firstError
