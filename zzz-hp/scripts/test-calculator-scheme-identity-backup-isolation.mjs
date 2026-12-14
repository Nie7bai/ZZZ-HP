import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import {
  readCalculatorV3Backup, verifyCalculatorV3BackupRestore,
} from '../src/utils/calculatorSchemeIdentityBackup.ts'

const factory = new IDBFactory()
const sourceName = 'zzz-hp-scheme-identity-backup-source-test'
const occupiedName = 'zzz-hp-scheme-identity-backup-existing-test'
const oldName = 'zzz-hp-scheme-identity-backup-older-test'
const unrelatedName = 'zzz-hp-calculator-storage'
const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

function seed(name, version, value) {
  const request = factory.open(name, version)
  request.onupgradeneeded = () => {
    request.result.createObjectStore('meta', { keyPath: 'key' })
      .add({ key: 'sentinel', value })
  }
  return done(request).then((db) => db.close())
}

async function check(name, version, value) {
  const request = factory.open(name)
  request.onupgradeneeded = () => request.transaction.abort()
  const database = await done(request)
  try {
    assert.equal(database.version, version)
    assert.deepEqual(await done(database.transaction('meta').objectStore('meta').get('sentinel')),
      { key: 'sentinel', value })
  } finally {
    database.close()
  }
}

await seed(sourceName, 3, 'source')
await seed(occupiedName, 3, 'occupied')
await seed(oldName, 2, 'old')
await seed(unrelatedName, 3, 'unrelated')
const source = await done(factory.open(sourceName, 3))
const backup = await readCalculatorV3Backup(source)
source.close()

for (const databaseName of [sourceName, occupiedName, oldName, unrelatedName]) {
  await assert.rejects(verifyCalculatorV3BackupRestore(backup, { factory, databaseName }))
}
await check(sourceName, 3, 'source')
await check(occupiedName, 3, 'occupied')
await check(oldName, 2, 'old')
await check(unrelatedName, 3, 'unrelated')
console.log('backup isolation: 4 refused targets, all existing databases unchanged')
