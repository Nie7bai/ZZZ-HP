import { schemeKey } from '../src/utils/damageCalcHistory.ts'
import { IDBFactory } from 'fake-indexeddb'
const {
  addSchemeRecordIfAbsent,
  createLocalSchemeIdentityId,
  insertNewSchemeWithIdentity,
  isLocalSchemeIdentityId,
} = await import('../src/utils/calculatorSchemeIdentityMigration.ts')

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

const teamSlot = (agentId) => ({
  agentId,
  rank: 0,
  wengineId: `w-${agentId}`,
  wengineRefine: 1,
  twoPieceDriveDiscId: '',
  fourPieceDriveDiscId: '',
})

function entry({ name, folder = '', body, savedAt = 1000, order = 0, origin, sharedPresetId }) {
  return {
    id: schemeKey(folder, name),
    name,
    savedAt,
    teamSlots: [teamSlot('a')],
    activeSlot: 0,
    selectedBangbooId: 'none',
    bangbooRefine: 1,
    panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: { bossName: body } },
    slots: [{ prepared: [], flow: [{ id: 'f1' }] }],
    folder,
    order,
    ...(origin ? { origin } : {}),
    ...(sharedPresetId ? { sharedPresetId } : {}),
  }
}

const STORE_SCHEMA = {
  schemes: 'id',
  schemeList: 'id',
  schemeQuarantine: 'id',
  schemeQuarantineList: 'id',
  directories: 'path',
  draft: 'part',
  meta: 'key',
  customSkills: 'id',
  customGroups: 'id',
}

let dbSeq = 0
function openV3Database(factory) {
  const name = `zzz-hp-scheme-identity-storage-${++dbSeq}`
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 3)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const [storeName, keyPath] of Object.entries(STORE_SCHEMA)) {
        db.createObjectStore(storeName, { keyPath })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('aborted'))
  })
}

async function seedStores(db, seeds) {
  const tx = db.transaction(Object.keys(seeds), 'readwrite')
  for (const [storeName, records] of Object.entries(seeds)) {
    for (const record of records) tx.objectStore(storeName).put(record)
  }
  await transactionDone(tx)
}

function readAll(db, storeName) {
  const tx = db.transaction([storeName], 'readonly')
  return new Promise((resolve, reject) => {
    const request = tx.objectStore(storeName).getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
console.log('[1] 本机随机 ID')
{
  const ids = Array.from({ length: 200 }, () => createLocalSchemeIdentityId())
  check('随机 ID 全部符合 UUID v4 形状', ids.every(isLocalSchemeIdentityId), `sample=${ids[0]}`)
  check('随机 ID 200 个互不重复', new Set(ids).size === ids.length)
  check('随机 ID 不由目录名生成', !ids.some((id) => id.includes('方案') || id.includes('s:') || id.includes('/')))
}
console.log('\n[5] 按主键只新增：冲突返回 exists 或重新分配 ID，绝不覆盖')
{
  const factory = new IDBFactory()
  const db = await openV3Database(factory)
  const original = { id: 's:/既有', revision: 1, entry: entry({ name: '既有', body: 'original' }) }
  await seedStores(db, { schemes: [original] })

  const tx = db.transaction(['schemes'], 'readwrite')
  const done = transactionDone(tx)
  const store = tx.objectStore('schemes')
  const collide = await addSchemeRecordIfAbsent(store, {
    id: 's:/既有',
    revision: 9,
    entry: entry({ name: '既有', body: 'overwrite-attempt' }),
  })
  await done
  check('同主键 add 返回 exists', collide === 'exists')
  const afterCollide = (await readAll(db, 'schemes')).find((record) => record.id === 's:/既有')
  check('既有记录未被覆盖', afterCollide.entry.panelState.enemyInput.bossName === 'original'
    && afterCollide.revision === 1)

  const existingId = '11111111-1111-4111-8111-111111111111'
  const freshId = '22222222-2222-4222-8222-222222222222'
  await seedStores(db, { schemes: [{ id: existingId, revision: 1, entry: entry({ name: '占位', body: 'occupied' }) }] })
  const sequence = [existingId, existingId, freshId]
  const tx2 = db.transaction(['schemes'], 'readwrite')
  const done2 = transactionDone(tx2)
  const created = await insertNewSchemeWithIdentity(
    tx2.objectStore('schemes'),
    entry({ name: '新建', body: 'new-body' }),
    { generateId: () => sequence.shift() },
  )
  await done2
  check('冲突后重新分配 ID 再新增', created.id === freshId && created.entry.id === freshId,
    `id=${created.id}`)
  const stored = (await readAll(db, 'schemes')).find((record) => record.id === existingId)
  check('冲突重试不覆盖占位记录', stored.entry.panelState.enemyInput.bossName === 'occupied')

  const tx3 = db.transaction(['schemes'], 'readwrite')
  const done3 = transactionDone(tx3)
  let exhausted = null
  try {
    await insertNewSchemeWithIdentity(
      tx3.objectStore('schemes'),
      entry({ name: '永不成功', body: 'never' }),
      { generateId: () => existingId, maxAttempts: 2 },
    )
  } catch (error) {
    exhausted = error
  }
  await done3
  check('连续冲突达到上限后报错且不写入', /主键冲突/.test(exhausted?.message)
    && !(await readAll(db, 'schemes')).some((record) => record.entry.name === '永不成功'))
  db.close()
}
console.log(`\n结果：${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
