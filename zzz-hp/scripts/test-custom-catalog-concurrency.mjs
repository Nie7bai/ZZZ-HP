import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'
/**
 * 自建招式/组目录事务与并发回归（P4A2 收尾）
 *
 * 用真实 Pinia + fake-indexeddb 覆盖：
 * - 组内创建招式与组成员引用一次提交；
 * - 删除成员级联删除招式定义，并保留组既有字段；
 * - 更新招式保留上一条已有字段；
 * - 提交中途注入失败后 IndexedDB 与目录原样；
 * - 两实例同版本拒绝陈旧提交（共享内部 revision）；
 * - 自建目录流程完全不触碰旧 localStorage 存储。
 *
 * 运行：npm run test:custom-catalog-concurrency
 */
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

console.log('[1] 组内创建招式与成员引用一次提交')
{
  const before = await defaultStorage.readVersion()
  const beforeCatalog = await defaultStorage.readCustomSkillsAndGroups()
  let observed = []
  await withPutObserver(async (records) => {
    await store.upsertCustomSkillWithGroupMembership(skillDoc(), 'g1')
    observed = records
  })
  const afterVersion = await defaultStorage.readVersion()
  const catalog = await defaultStorage.readCustomSkillsAndGroups()
  const group = catalog.customGroups.find((item) => item.id === 'g1')
  check(
    '一次提交同时写入招式与组',
    observed.some((item) => item.store === 'customSkills') &&
      observed.some((item) => item.store === 'customGroups'),
  )
  check('整库版本只推进一格', afterVersion.storeRevision === before.storeRevision + 1)
  check('自建目录版本只推进一格', catalog.customCatalogRevision === beforeCatalog.customCatalogRevision + 1)
  check('数据库含招式定义', catalog.customSkills.some((item) => item.id === 'skill-a'))
  check(
    '数据库组成员引用已写入',
    !!group && group.members.some((member) => member.skillId === 'skill-a'),
  )
  check('Pinia 招式已同步', store.customSkills.some((item) => item.id === 'skill-a'))
  check(
    'Pinia 组成员已同步',
    (store.skillGroups.find((item) => item.id === 'g1')?.members ?? []).some(
      (member) => member.skillId === 'skill-a',
    ),
  )
}

console.log('[2] 更新招式保留上一条已有字段')
{
  const partial = {
    id: 'skill-a',
    name: '自建招式A改',
    agentId: 'agent-1',
    damageType: 'normal',
    skillTypes: ['basic'],
    baseMult: 300,
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: null,
    multiplierCorrectionPercent: 25,
    isPolarDisorder: false,
  }
  await store.upsertCustomSkillDoc(partial)
  const catalog = await defaultStorage.readCustomSkillsAndGroups()
  const saved = catalog.customSkills.find((item) => item.id === 'skill-a')
  check('名称与倍率已更新', !!saved && saved.name === '自建招式A改' && saved.baseMult === 300)
  check('省略字段沿用已存值', !!saved && saved.settlementMult === 1.5, String(saved?.settlementMult))
  check(
    '组成员引用未因更新重复或丢失',
    catalog.customGroups
      .find((item) => item.id === 'g1')
      .members.filter((member) => member.skillId === 'skill-a').length === 1,
  )
}

console.log('[3] 删除组成员级联删除定义并保留组字段')
{
  const before = await defaultStorage.readVersion()
  await store.removeCustomSkillWithGroupMembership('skill-a', 'g1')
  const afterVersion = await defaultStorage.readVersion()
  const catalog = await defaultStorage.readCustomSkillsAndGroups()
  const group = catalog.customGroups.find((item) => item.id === 'g1')
  check('招式定义已删除', !catalog.customSkills.some((item) => item.id === 'skill-a'))
  check('组成员引用已移除', !!group && !group.members.some((member) => member.skillId === 'skill-a'))
  check('组名称与说明保留', !!group && group.name === '组1' && group.note === '保留说明')
  check('级联删除一次提交推进一格版本', afterVersion.storeRevision === before.storeRevision + 1)
  check('Pinia 招式同步删除', !store.customSkills.some((item) => item.id === 'skill-a'))
}

console.log('[4] 中途注入失败后 IndexedDB 与目录原样')
{
  const before = await defaultStorage.readCustomSkillsAndGroups()
  const beforeState = JSON.stringify({ skills: store.customSkills, groups: store.skillGroups })
  let caught = null
  try {
    await withPutFault('customGroups', () =>
      store.upsertCustomSkillWithGroupMembership(skillDoc({ id: 'skill-fail' }), 'g1'),
    )
  } catch (err) {
    caught = err
  }
  const after = await defaultStorage.readCustomSkillsAndGroups()
  const afterState = JSON.stringify({ skills: store.customSkills, groups: store.skillGroups })
  check('注入失败向上抛出', caught != null)
  check('IndexedDB 未写入半截招式', !after.customSkills.some((item) => item.id === 'skill-fail'))
  check('IndexedDB 目录版本未推进', after.customCatalogRevision === before.customCatalogRevision)
  check(
    'IndexedDB 组成员未新增',
    !after.customGroups
      .find((item) => item.id === 'g1')
      .members.some((member) => member.skillId === 'skill-fail'),
  )
  check('Pinia 目录保持原样', afterState === beforeState)
}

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

// 组删除已成功、仅提交后的重读失败：不能把错误当成删库失败。
{
  const groupId = 'post-commit-read-fault'
  const memberId = 'post-commit-private'
  await store.upsertCustomSkillGroupDoc(groupDoc({ id: groupId }))
  await store.upsertCustomSkillDoc(skillDoc({ id: memberId, ownerGroupId: groupId }))
  const previous = defaultStorage.readCustomSkillsAndGroups
  let reads = 0
  defaultStorage.readCustomSkillsAndGroups = async function () {
    if (++reads === 2) throw new DOMException('synthetic post-commit failure', 'NotAllowedError')
    return previous.call(this)
  }
  let removed
  try {
    removed = await store.removeCustomSkillGroupDoc(groupId)
  } finally {
    defaultStorage.readCustomSkillsAndGroups = previous
  }
  const reopened = await defaultStorage.readCustomSkillsAndGroups()
  check('删除已提交、目录重读失败时仍可确认组与私有招式已删除',
    reads === 2 && removed?.includes(memberId)
    && !store.findSkillGroup(groupId) && !store.findSkill(memberId)
    && !reopened.customGroups.some(g => g.id === groupId)
    && !reopened.customSkills.some(s => s.id === memberId))
}

console.log('[7] 同页两笔删组：先提交 G，后失败的 H 不阻断 G 目录')
{
  const groupG = groupDoc({ id: 'concurrent-g', name: '并发组G' })
  const groupH = groupDoc({ id: 'concurrent-h', name: '并发组H' })
  const privateSkillId = 'concurrent-g-private'
  await store.upsertCustomSkillGroupDoc(groupG)
  await store.upsertCustomSkillGroupDoc(groupH)
  await store.upsertCustomSkillWithGroupMembership(
    skillDoc({ id: privateSkillId, name: 'G私有', ownerGroupId: groupG.id, agentId: '' }),
    groupG.id,
  )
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
    const deletedId = (input.changes ?? input).customGroups?.delete?.[0]
    if (deletedId === groupG.id) {
      expectedByDelete.set(deletedId, input.expected.customCatalogRevision)
      gCommitStarted()
      await gCommitGate
      const result = await originalCommit.call(this, input)
      gCommitted()
      return result
    }
    if (deletedId === groupH.id) {
      expectedByDelete.set(deletedId, input.expected.customCatalogRevision)
      hCommitStarted()
      await gCommittedReached
      return originalCommit.call(this, input)
    }
    return originalCommit.call(this, input)
  }
  let gRemoved
  let hError = null
  let gateTimeout
  try {
    const gTask = store.removeCustomSkillGroupDoc(groupG.id)
    const hTask = store.removeCustomSkillGroupDoc(groupH.id).catch((error) => { hError = error })
    await Promise.race([
      Promise.all([gCommitGateReached, hCommitGateReached]),
      new Promise((_, reject) => {
        gateTimeout = setTimeout(() => reject(new Error('未进入两笔删除的事务闸门')), 5000)
      }),
    ])
    releaseGCommit()
    gRemoved = await gTask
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
  check('两笔删除携带同一预期目录版本', expectedByDelete.get(groupG.id) === before.customCatalogRevision
    && expectedByDelete.get(groupH.id) === before.customCatalogRevision)
  check('G 删除先提交并推进目录版本', after.customCatalogRevision === before.customCatalogRevision + 1,
    'revision=' + after.customCatalogRevision)
  check('H 因版本冲突失败', hError instanceof StorageVersionConflictError)
  check('库内已无 G 及其私有成员', !after.customGroups.some((item) => item.id === groupG.id)
    && !after.customSkills.some((item) => item.id === privateSkillId))
  check('库内保留 H', after.customGroups.some((item) => item.id === groupH.id))
  check('当前 Pinia 目录已同步 G 删除',
    !store.findSkillGroup(groupG.id) && !store.findSkill(privateSkillId) && store.findSkillGroup(groupH.id) != null)
  check('G 删除返回值包含私有成员', Array.isArray(gRemoved) && gRemoved.includes(privateSkillId))
}

console.log('[8] 成功删除后延迟返回的旧快照不覆盖新目录')
{
  const groupId = 'stale-read-group'
  const memberId = 'stale-read-private'
  await store.upsertCustomSkillGroupDoc(groupDoc({ id: groupId, name: '旧快照组' }))
  await store.upsertCustomSkillWithGroupMembership(
    skillDoc({ id: memberId, ownerGroupId: groupId, agentId: '' }),
    groupId,
  )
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
    const removeTask = store.removeCustomSkillGroupDoc(groupId)
    await staleReadReached
    await store.reloadCustomSkillsFromStorage()
    releaseStale()
    await removeTask
  } finally {
    releaseStale()
    defaultStorage.readCustomSkillsAndGroups = originalRead
  }
  check('删除已提交且旧快照延迟返回时仍保留删除结果', reads === 3
    && !store.findSkillGroup(groupId) && !store.findSkill(memberId))
}

// 同版本重开不能靠写入新组为原来没有归属依据的私有招式补证。
{
  const orphan = skillDoc({ id: 'dangling', baseMult: 999, ownerGroupId: 'gone' })
  await defaultStorage.commitCustomCatalogV4({ customSkills: { put: [orphan] } })
  const fresh = useCalculatorBuffStore(createPinia())
  await fresh.initializeLocalArchive()
  check('初始化仅可追溯孤立私有招式', !fresh.findSkill(orphan.id) && fresh.localArchiveConflict.includes(orphan.id))
  await fresh.upsertCustomSkillDoc(skillDoc({ id: 'normal-independent' }))
  check('保存健康定义后孤立私有招式仍不可用', !!fresh.findSkill('normal-independent') && !fresh.findSkill(orphan.id))
  await fresh.reloadCustomSkillsFromStorage()
  check('同页刷新仍不可用', !fresh.findSkill(orphan.id))
  let refused = false
  try { await fresh.upsertCustomSkillGroupDoc(groupDoc({ id: orphan.ownerGroupId })) }
  catch (error) { refused = String(error).includes(orphan.id) }
  check('重建同号组不能接管孤立招式', refused)
  const copy = useCalculatorBuffStore(createPinia())
  await copy.initializeLocalArchive()
  const saved = await defaultStorage.readCustomSkillsAndGroups()
  check('重新初始化后原文保留且不会激活', !copy.findSkill(orphan.id)
    && saved.customSkills.some(item => item.id === orphan.id && item.baseMult === 999)
    && !saved.customGroups.some(item => item.id === orphan.ownerGroupId))
}

console.log('')
console.log(`结果：${passed} 通过 / ${failed} 失败`)
process.exitCode = failed > 0 ? 1 : 0
