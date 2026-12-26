import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'
import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'

// 旧存储桩：用于断言自建目录流程完全不读写 localStorage。
const legacyStore = new Map()
const legacyWrites = { set: 0, remove: 0 }
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key) => (legacyStore.has(key) ? legacyStore.get(key) : null),
    setItem: (key, value) => {
      legacyWrites.set += 1
      legacyStore.set(key, String(value))
    },
    removeItem: (key) => {
      legacyWrites.remove += 1
      legacyStore.delete(key)
    },
  },
})

// 默认存储从 globalThis.indexedDB 惰性取工厂，必须在任何读写前装好。
globalThis.indexedDB = new IDBFactory()

const { createPinia, setActivePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('../src/stores/calculatorBuffs.ts')
const {
  getDefaultCalculatorStorage,
  createCalculatorStorage,
  StorageVersionConflictError,
} = await import('../src/utils/calculatorStorage.ts')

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

function groupDoc(overrides = {}) {
  return { id: 'g1', name: '组1', note: '保留说明', agentId: '', source: 'custom', members: [], ...overrides }
}

function skillDoc(overrides = {}) {
  return {
    id: 'skill-a',
    name: '自建招式A',
    agentId: 'agent-1',
    damageType: 'normal',
    skillTypes: ['basic'],
    baseMult: 250,
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: null,
    multiplierCorrectionPercent: 25,
    isPolarDisorder: false,
    settlementMult: 1.5,
    ...overrides,
  }
}

async function withPutObserver(run) {
  const records = []
  const originalPut = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function put(value, key) {
    const resolvedKey =
      key !== undefined
        ? key
        : value && typeof value === 'object'
          ? (value.id ?? value.key ?? value.path ?? null)
          : null
    records.push({ store: this.name, key: resolvedKey })
    return originalPut.call(this, value, key)
  }
  try {
    await run(records)
  } finally {
    IDBObjectStore.prototype.put = originalPut
  }
  return records
}

async function withPutFault(storeName, run) {
  const originalPut = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function put(value, key) {
    if (this.name === storeName) throw new Error(`injected fault on ${storeName}`)
    return originalPut.call(this, value, key)
  }
  try {
    return await run()
  } finally {
    IDBObjectStore.prototype.put = originalPut
  }
}

const defaultStorage = getDefaultCalculatorStorage()
await seedCalculatorStorage(defaultStorage, {
  data: {
    store: { version: 4, dirs: {}, schemes: {} },
    customSkills: [],
    customGroups: [groupDoc()],
  },
})
setActivePinia(createPinia())
const store = useCalculatorBuffStore()
await store.reloadCustomSkillsFromStorage()
const legacyBaseline = { ...legacyWrites }

console.log('[1] 自建招式编辑不改动历史组')
for (const key of ['upsertCustomSkillGroupDoc','removeCustomSkillGroupDoc',
  'upsertCustomSkillWithGroupMembership','removeCustomSkillWithGroupMembership']) assert.equal(store[key], undefined)
const beforeGroups = (await defaultStorage.readCustomSkillsAndGroups()).customGroups
const writes = await withPutObserver(() => store.upsertCustomSkillDoc(skillDoc()))
assert.ok(writes.some(item => item.store === 'customSkills'))
assert.ok(!writes.some(item => item.store === 'customGroups'))
const savedSkill = store.findSkill('skill-a')
assert.equal(savedSkill.name, '自建招式A')
await store.upsertCustomSkillDoc({ ...savedSkill, name: '改名' })
assert.equal(store.findSkill('skill-a').baseMult, 250)
assert.equal(store.findSkill('skill-a').name, '改名')
await assert.rejects(store.upsertCustomSkillDoc(skillDoc({ ownerGroupId: 'g1' })), /私有/)
const baseline = await defaultStorage.readCustomSkillsAndGroups()
await assert.rejects(withPutFault('customSkills', () => store.upsertCustomSkillDoc(skillDoc())), /injected/)
assert.deepEqual(await defaultStorage.readCustomSkillsAndGroups(), baseline)
assert.equal(store.findSkill('skill-a').name, '改名')
await store.removeCustomSkillDoc('skill-a')
assert.deepEqual((await defaultStorage.readCustomSkillsAndGroups()).customGroups, beforeGroups)

console.log('[5] 自建目录操作不触碰旧存储')
{
  check('未写旧 localStorage 键', legacyWrites.set === legacyBaseline.set)
  check('未删旧 localStorage 键', legacyWrites.remove === legacyBaseline.remove)
}

console.log('[6] 两实例同版本拒绝陈旧提交')
{
  const factory = new IDBFactory()
  const databaseName = 'zzz-hp-test-custom-catalog-concurrency'
  const storageA = createCalculatorStorage({ factory, databaseName })
  const storageB = createCalculatorStorage({ factory, databaseName })
  await seedCalculatorStorage(storageA, {
    data: { store: { version: 4, dirs: {}, schemes: {} }, customGroups: [groupDoc()] },
  })
  const readA = await storageA.readCustomSkillsAndGroups()
  const readB = await storageB.readCustomSkillsAndGroups()
  check('两实例读到同一内部版本', readA.customCatalogRevision === readB.customCatalogRevision)
  await storageA.commitCustomCatalogV4({
    customSkills: { put: [{ id: 'skill-from-a', damageType: 'normal', name: '来自A' }] },
    expected: { customCatalogRevision: readA.customCatalogRevision },
  })
  let conflict = null
  try {
    await storageB.commitCustomCatalogV4({
      customGroups: { put: [{ id: 'g1', name: 'B改', note: '', source: 'custom', members: [] }] },
      expected: { customCatalogRevision: readB.customCatalogRevision },
    })
  } catch (err) {
    conflict = err
  }
  const finalCatalog = await storageA.readCustomSkillsAndGroups()
  check('陈旧提交被拒', conflict instanceof StorageVersionConflictError)
  check(
    '冲突作用域为共享的自建目录版本',
    conflict instanceof StorageVersionConflictError &&
      conflict.conflicts[0].scope === 'customCatalog' &&
      conflict.conflicts[0].actual === readA.customCatalogRevision + 1,
    conflict ? `actual=${conflict.conflicts[0]?.actual}` : '',
  )
  check(
    'A 已提交的增删保留',
    finalCatalog.customSkills.some((item) => item.id === 'skill-from-a'),
  )
  check(
    'B 的陈旧组编辑未落盘',
    finalCatalog.customGroups.find((item) => item.id === 'g1').name === '组1',
  )
  storageA.close()
  storageB.close()
}

// 提交后的读取失败不回退已提交的删除。
{
  const memberId = 'post-commit-read-fault'
  await store.upsertCustomSkillDoc(skillDoc({ id: memberId }))
  const previous = defaultStorage.readCustomSkillsAndGroups
  let reads = 0
  defaultStorage.readCustomSkillsAndGroups = async function () {
    if (++reads === 2) throw new DOMException('synthetic post-commit failure', 'NotAllowedError')
    return previous.call(this)
  }
  try {
    await store.removeCustomSkillDoc(memberId)
  } finally {
    defaultStorage.readCustomSkillsAndGroups = previous
  }
  const reopened = await defaultStorage.readCustomSkillsAndGroups()
  check('提交后重读失败仍同步删除', reads === 2 && !store.findSkill(memberId)
    && !reopened.customSkills.some(s => s.id === memberId))
}

console.log('[6] 同页两笔删除冲突')
{
  const skillG = skillDoc({ id: 'concurrent-g' })
  const skillH = skillDoc({ id: 'concurrent-h' })
  await store.upsertCustomSkillDoc(skillG)
  await store.upsertCustomSkillDoc(skillH)
  const before = await defaultStorage.readCustomSkillsAndGroups()
  const originalRead = defaultStorage.readCustomSkillsAndGroups
  const commitMethod = 'commitCustomCatalogV4'
  const originalCommit = defaultStorage[commitMethod]
  let releaseReads
  const readGate = new Promise((resolve) => { releaseReads = resolve })
  let initialReads = 0
  let readySnapshots = 0
  let gCommitStarted
  const gCommitGateReached = new Promise((resolve) => { gCommitStarted = resolve })
  let hCommitStarted
  const hCommitGateReached = new Promise((resolve) => { hCommitStarted = resolve })
  let releaseGCommit
  const gCommitGate = new Promise((resolve) => { releaseGCommit = resolve })
  let gCommitted
  const gCommittedReached = new Promise((resolve) => { gCommitted = resolve })
  const expectedByDelete = new Map()
  defaultStorage.readCustomSkillsAndGroups = async function () {
    const initialRead = ++initialReads <= 2
    const snapshot = await originalRead.call(this)
    if (initialRead) {
      if (++readySnapshots === 2) releaseReads()
      await readGate
    }
    return snapshot
  }
  defaultStorage[commitMethod] = async function (input) {
    const deletedId = (input.changes ?? input).customSkills?.delete?.[0]
    if (deletedId === skillG.id) {
      expectedByDelete.set(deletedId, input.expected.customCatalogRevision)
      gCommitStarted()
      await gCommitGate
      const result = await originalCommit.call(this, input)
      gCommitted()
      return result
    }
    if (deletedId === skillH.id) {
      expectedByDelete.set(deletedId, input.expected.customCatalogRevision)
      hCommitStarted()
      await gCommittedReached
      return originalCommit.call(this, input)
    }
    return originalCommit.call(this, input)
  }
  let hError = null
  let gateTimeout
  try {
    const gTask = store.removeCustomSkillDoc(skillG.id)
    const hTask = store.removeCustomSkillDoc(skillH.id).catch((error) => { hError = error })
    await Promise.race([
      Promise.all([gCommitGateReached, hCommitGateReached]),
      new Promise((_, reject) => {
        gateTimeout = setTimeout(() => reject(new Error('未进入两笔删除的事务闸门')), 5000)
      }),
    ])
    releaseGCommit()
    await gTask
    await hTask
  } finally {
    clearTimeout(gateTimeout)
    releaseReads()
    releaseGCommit()
    gCommitted()
    defaultStorage.readCustomSkillsAndGroups = originalRead
    defaultStorage[commitMethod] = originalCommit
  }
  const after = await defaultStorage.readCustomSkillsAndGroups()
  check('两笔删除携带同一预期目录版本', expectedByDelete.get(skillG.id) === before.customCatalogRevision
    && expectedByDelete.get(skillH.id) === before.customCatalogRevision)
  check('G 删除先提交并推进目录版本', after.customCatalogRevision === before.customCatalogRevision + 1,
    'revision=' + after.customCatalogRevision)
  check('H 因版本冲突失败', hError instanceof StorageVersionConflictError)
  check('仅 G 被删除', !after.customSkills.some(item => item.id === skillG.id)
    && after.customSkills.some(item => item.id === skillH.id))
  check('当前目录同步', !store.findSkill(skillG.id) && !!store.findSkill(skillH.id))
}

console.log('[7] 延迟旧快照不能覆盖已提交删除')
{
  const memberId = 'stale-read'
  await store.upsertCustomSkillDoc(skillDoc({ id: memberId }))
  const staleSnapshot = await defaultStorage.readCustomSkillsAndGroups()
  const originalRead = defaultStorage.readCustomSkillsAndGroups
  let reads = 0
  let releaseStale
  const staleGate = new Promise((resolve) => { releaseStale = resolve })
  let staleRequested
  const staleReadReached = new Promise((resolve) => { staleRequested = resolve })
  defaultStorage.readCustomSkillsAndGroups = async function () {
    reads += 1
    if (reads === 2) {
      staleRequested()
      await staleGate
      return staleSnapshot
    }
    return originalRead.call(this)
  }
  try {
    const removeTask = store.removeCustomSkillDoc(memberId)
    await staleReadReached
    await store.reloadCustomSkillsFromStorage()
    releaseStale()
    await removeTask
  } finally {
    releaseStale()
    defaultStorage.readCustomSkillsAndGroups = originalRead
  }
  check('删除已提交且旧快照延迟返回时仍保留删除结果', reads === 3
    && !store.findSkill(memberId))
}

console.log('')
console.log(`结果：${passed} 通过 / ${failed} 失败`)
process.exitCode = failed > 0 ? 1 : 0
