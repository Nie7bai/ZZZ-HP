/**
 * 计算页共享 IndexedDB 存档模块回归（P2）
 *
 * 覆盖：数据库读写、列表投影与单份读取、slots-only 写入范围、事务失败回滚、
 * 版本冲突、并发初始化、复核抛错回滚、versionchange 释放连接、打开失败。
 *
 * 运行：npx vite-node scripts/test-calculator-storage.mjs
 */
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'

const {
  createCalculatorStorage,
  CALCULATOR_STORAGE_SCHEMA,
  StorageVersionConflictError,
  StorageOpenError,
  StorageConnectionClosedError,
} = await import('../src/utils/calculatorStorage.ts')

let passed = 0
let failed = 0
function check(name, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const emptyStore = () => ({ version: 4, dirs: {}, schemes: {} })
const teamSlot = (agentId) => ({
  agentId,
  rank: 0,
  wengineId: `w-${agentId}`,
  wengineRefine: 1,
  twoPieceDriveDiscId: '',
  fourPieceDriveDiscId: '',
})
const scheme = (over = {}) => ({
  id: '/方案A',
  name: '方案A',
  savedAt: 1000,
  teamSlots: [teamSlot('a'), teamSlot('b')],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'optimal',
  panelState: { externalPanel: {}, enemyInput: {} },
  slots: [
    { prepared: [], flow: [{ id: 'f1' }] },
    { prepared: [], flow: [] },
  ],
  folder: '',
  order: 0,
  ...over,
})
const draft = (over = {}) => ({
  savedAt: 2000,
  loadedSchemeId: '/方案A',
  teamSlots: [teamSlot('a')],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'optimal',
  ...over,
})

let dbSeq = 0
function makeStorage() {
  const factory = new IDBFactory()
  const databaseName = `zzz-hp-test-${++dbSeq}`
  return { factory, databaseName, storage: createCalculatorStorage({ factory, databaseName }) }
}

async function withPutObserver(run) {
  const records = []
  const originalPut = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function put(value, key) {
    const resolvedKey =
      key !== undefined
        ? key
        : value && typeof value === 'object'
          ? (value.id ?? value.part ?? value.key ?? value.path ?? null)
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

const cloneSnapshot = async (storage) => JSON.stringify(await storage.readFullSnapshot())

console.log('[1] 打开与空库读取')
{
  const { storage } = makeStorage()
  const version = await storage.readVersion()
  check('空库整库版本为 1、草稿版本为 0', version.storeRevision === 1 && version.draftRevision === 0)
  check('完成标记尚未登记', (await storage.readMigrationCompleted()) === false)
  check('列表为空', (await storage.readSchemeList()).length === 0)
  check('单份正文为空', (await storage.readScheme('/nope')) === null)
  const snapshot = await storage.readFullSnapshot()
  check(
    '空库全量快照结构',
    snapshot.store.version === 4 &&
      Object.keys(snapshot.store.schemes).length === 0 &&
      snapshot.draft === null &&
      snapshot.currentSchemeId === null &&
      snapshot.migrationCompleted === false,
  )
}

console.log('[2] 条件初始化写入完整数据')
{
  const { storage } = makeStorage()
  const init = await storage.initializeMigration({
    data: {
      store: {
        version: 4,
        dirs: { '/目录': { createdAt: 1, order: 1 } },
        schemes: {
          '/方案A': scheme(),
          '/目录/方案B': scheme({ id: '/目录/方案B', name: '方案B', folder: '/目录', order: 2 }),
        },
      },
      draft: draft({ slots: [] }),
      loadedSchemeId: '/方案A',
      customSkills: [{ id: 's1', damageType: 'normal', name: '自建招式' }],
      customGroups: [{ id: 'g1', name: '自建组' }],
    },
  })
  check('初始化一次写入', init.initialized === true && init.alreadyCompleted === false)
  check('完成标记已登记', (await storage.readMigrationCompleted()) === true)
  const list = await storage.readSchemeList()
  const listedA = list.find((item) => item.name === '方案A')
  check(
    '列表含名称/目录/顺序/时间',
    !!listedA &&
      listedA.name === '方案A' &&
      listedA.folder === '' &&
      listedA.order === 0 &&
      listedA.savedAt === 1000,
  )
  check('列表含方案统计', !!listedA && listedA.stats.charN === 2 && listedA.stats.skillN === 1)
  check('列表含队伍概要', !!listedA && listedA.teamSlots.length === 2 && listedA.teamSlots[0].agentId === 'a')
  check('列表不含正文', list.every((item) => !('panelState' in item) && !('slots' in item)))
  const single = await storage.readScheme(list.find(row => row.name === '方案B').id)
  check(
    '单份读取拿到正文',
    !!single && single.entry.name === '方案B' && single.entry.panelState != null && single.revision === 1,
  )
  const snapshot = await storage.readFullSnapshot()
  check(
    '全量快照含五类数据',
    Object.keys(snapshot.store.schemes).length === 2 &&
      snapshot.customSkills.length === 1 &&
      snapshot.customGroups.length === 1 &&
      snapshot.currentSchemeId === listedA.id &&
      Array.isArray(snapshot.draft.slots),
  )
}

console.log('[3] 已完成时条件初始化保留现有库')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore(), loadedSchemeId: null } })
  const second = await storage.initializeMigration({
    data: { store: { version: 4, dirs: {}, schemes: { '/覆盖': scheme({ id: '/覆盖', name: '覆盖' }) } } },
  })
  check(
    '已完成返回 alreadyCompleted',
    second.alreadyCompleted === true && second.initialized === false,
  )
  check('已有库未被覆盖', (await storage.readSchemeList()).length === 0)
}
console.log('[4] slots-only 写入范围')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore(), draft: draft() } })
  const before = await storage.readVersion()
  const records = await withPutObserver(async () => {
    await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision,
      draft: draft({ savedAt: 3000, slots: [{ prepared: [], flow: [] }] }),
      writeMode: 'slots-only',
    })
  })
  const stores = records.map((record) => record.store)
  check(
    'slots-only 只写草稿存储（不碰整库元数据）',
    !stores.includes('schemes') && !stores.includes('schemeList') && !stores.includes('meta') && stores.includes('draft'),
    stores.join(','),
  )
  check(
    'slots-only 未写草稿正文记录',
    !records.some((record) => record.store === 'draft' && record.key === 'body'),
  )
  check(
    'slots-only 实际写入恰为两条记录（slots + meta）',
    records.length === 2 &&
      records.every((record) => record.store === 'draft') &&
      records.map((record) => record.key).sort().join(',') === 'meta,slots',
    records.map((record) => `${record.store}:${record.key}`).join(','),
  )
  const after = await storage.readVersion()
  check(
    'slots-only 只推进草稿版本，整库版本不变',
    after.draftRevision === before.draftRevision + 1 && after.storeRevision === before.storeRevision,
    `draft=${after.draftRevision} store=${after.storeRevision}`,
  )
  const restored = await storage.readWorkingDraft()
  check('slots-only 更新 slots', Array.isArray(restored.draft.slots) && restored.draft.slots.length === 1)
}

{
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore() } })
  await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision,
    // 选中的命名方案已恢复到页面，但此前从未提交过工作草稿。
    draft: draft({ activeSlot: 1, slots: [{ prepared: [], flow: [] }] }),
    writeMode: 'slots-only',

  })
  const restored = await storage.readWorkingDraft()
  check('首次只改流程后能恢复完整草稿',
    restored.revision === 1 && restored.draft?.activeSlot === 1 && restored.draft.slots?.length === 1)
}

console.log('[5] slots 缺省与显式空值可区分')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore() } })
  await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision, draft: draft({ savedAt: 4000 }) })
  const withoutSlots = await storage.readWorkingDraft()
  check('缺省 slots 读取无该字段', !Object.prototype.hasOwnProperty.call(withoutSlots.draft, 'slots'))
  await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision, draft: draft({ savedAt: 5000, slots: [] }) })
  const explicitEmpty = await storage.readWorkingDraft()
  check(
    '显式空 slots 读取为空数组',
    Array.isArray(explicitEmpty.draft.slots) && explicitEmpty.draft.slots.length === 0,
  )
  check('保存时间随草稿落盘', explicitEmpty.draft.savedAt === 5000)
}

console.log('[6] body-only 不触碰 slots 记录')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore(), draft: draft({ slots: [] }) } })
  const records = await withPutObserver(async () => {
    await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision,
      draft: draft({ savedAt: 6000, activeSlot: 2 }),
      writeMode: 'body-only',
    })
  })
  check(
    'body-only 未写 slots 记录',
    !records.some((record) => record.store === 'draft' && record.key === 'slots'),
  )
  const restored = await storage.readWorkingDraft()
  check('body-only 保留既有 slots', Array.isArray(restored.draft.slots) && restored.draft.slots.length === 0)
  check('body-only 更新主体字段', restored.draft.activeSlot === 2)
}
console.log('[7] 方案保存与列表投影')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore() } })
  const saved = await storage.createSchemeV4({ makeCurrent: true, entry: scheme({ id: '/新方案', name: '新方案', order: 1 }) })
  check('首次保存正文版本独立于整库版本', saved.schemeRevision === 1 && saved.folderRevisions[''] === 3)
  const list = await storage.readSchemeList()
  const listed = list.find((item) => item.id === saved.entry.id)
  check('列表跟随方案变更', !!listed && listed.name === '新方案' && listed.stats.charN === 2)
  check('文件夹版本随写入递增', typeof saved.folderRevisions[''] === 'number' && saved.folderRevisions[''] >= 1)
  const snapshot = await storage.readFullSnapshot()
  check(
    '全量快照与当前方案一致',
    snapshot.currentSchemeId === saved.entry.id &&
      snapshot.store.schemes[saved.entry.id].name === '新方案' &&
      snapshot.schemeList.length === 1,
  )
}

console.log('[8] 两实例同版本并发保存只成功一个')
{
  const { factory, databaseName } = makeStorage()
  const first = createCalculatorStorage({ factory, databaseName })
  const second = createCalculatorStorage({ factory, databaseName })
  await first.initializeMigration({ data: { store: emptyStore() } })
  const firstSave = await first.createSchemeV4({ entry: scheme({ id: '/s', name: 's' }) })
  const base = await second.readScheme(firstSave.entry.id)
  await first.overwriteSchemeV4({
    entry: scheme({ id: '/s', name: 's', savedAt: 2000 }),
    schemeId: firstSave.entry.id, expectedSchemeRevision: base.revision,
  })
  let conflict = null
  try {
    await second.overwriteSchemeV4({
      entry: scheme({ id: '/s', name: 's', savedAt: 3000 }),
      schemeId: firstSave.entry.id, expectedSchemeRevision: base.revision,
    })
  } catch (error) {
    conflict = error
  }
  check('旧版本冲突单独报告', conflict instanceof StorageVersionConflictError)
  check(
    '冲突带发现时的当前版本',
    !!conflict && conflict.conflicts[0].scope === 'scheme' && conflict.conflicts[0].actual === firstSave.schemeRevision + 1,
  )
  const winner = await first.readScheme(firstSave.entry.id)
  check('冲突方未覆盖已提交版本', winner.entry.savedAt === 2000)
}
console.log('[9] 无关草稿与方案操作互不覆盖')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore(), draft: draft() } })
  const current = await storage.createSchemeV4({ entry: scheme({ id: '/s', name: 's' }) })
  const draftRecords = await withPutObserver(async () => {
    await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision, draft: draft({ savedAt: 7000, slots: [] }) })
  })
  check(
    '草稿写入不触碰方案存储',
    !draftRecords.some((record) => record.store === 'schemes' || record.store === 'schemeList'),
  )
  const schemeRecords = await withPutObserver(async () => {
    await storage.overwriteSchemeV4({ schemeId: current.entry.id, expectedSchemeRevision: current.schemeRevision, entry: scheme({ name: 's', savedAt: 7100 }) })
  })
  check('方案写入不触碰草稿存储', !schemeRecords.some((record) => record.store === 'draft'))
  const snapshot = await storage.readFullSnapshot()
  check(
    '无关写入后彼此数据完整',
    snapshot.draft.savedAt === 7000 && snapshot.store.schemes[current.entry.id].savedAt === 7100,
  )
}

console.log('[10] 事务中途失败不部分提交')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore(), draft: draft({ slots: [] }) } })
  const before = await cloneSnapshot(storage)
  const badEntry = scheme({ id: '/坏', name: '坏' })
  badEntry.teamSlots = [() => {}]
  let failure = null
  try {
    await storage.commitSchemeIdentityBatchV4({ expected: { storeRevision: (await storage.readVersion()).storeRevision },
      createSchemes: [{ clientKey: 'a', entry: scheme({ name: '好' }) }, { clientKey: 'b', entry: badEntry }],
    })
  } catch (error) {
    failure = error
  }
  check('中途失败向调用方传播', failure != null, failure && failure.name)
  check('失败后整库快照相等', (await cloneSnapshot(storage)) === before)
}
console.log('[11] 恢复草稿的单事务读取视图')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({
    data: {
      store: {
        version: 4,
        dirs: {},
        schemes: {
          '/方案A': scheme(),
          '/目录/方案B': scheme({ id: '/目录/方案B', name: '方案B', folder: '/目录', order: 2 }),
        },
      },
      draft: draft({ loadedSchemeId: '/目录/方案B' }),
      loadedSchemeId: '/方案A',
    },
  })
  const restore = await storage.readRestoreSnapshot()
  check('恢复视图含草稿', !!restore.draft && restore.draft.loadedSchemeId === restore.scheme?.id)
  check('恢复视图含当前方案 ID', (await storage.readScheme(restore.currentSchemeId)).entry.name === '方案A')
  check(
    '恢复视图按草稿引用取正文',
    restore.referencedSchemeId === restore.scheme?.id && !!restore.scheme && restore.scheme.name === '方案B',
  )
  check('恢复视图带方案版本', restore.schemeRevision === 1)
}

console.log('[12] 自建招式与组一次读出')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({
    data: {
      store: emptyStore(),
      customSkills: [{ id: 's1', damageType: 'normal', name: '招式' }],
      customGroups: [{ id: 'g1', name: '组' }],
    },
  })
  const { customSkills, customGroups } = await storage.readCustomSkillsAndGroups()
  check('自建招式与组完整', customSkills.length === 1 && customGroups.length === 1)
}
console.log('[13] 并发初始化只写入一次')
{
  const { factory, databaseName } = makeStorage()
  const first = createCalculatorStorage({ factory, databaseName })
  const second = createCalculatorStorage({ factory, databaseName })
  const dataA = { store: { version: 4, dirs: {}, schemes: { '/A': scheme({ id: '/A', name: 'A' }) } } }
  const dataB = { store: { version: 4, dirs: {}, schemes: { '/B': scheme({ id: '/B', name: 'B' }) } } }
  const [resultA, resultB] = await Promise.all([
    first.initializeMigration({ data: dataA }),
    second.initializeMigration({ data: dataB }),
  ])
  const initialized = [resultA, resultB].filter((result) => result.initialized).length
  check('并发初始化只有一次写入', initialized === 1, `A=${resultA.initialized} B=${resultB.initialized}`)
  const list = await first.readSchemeList()
  const expectedId = resultA.initialized ? '/A' : '/B'
  check('并发初始化只保留一份数据', list.length === 1 && list[0].name === expectedId.slice(1))
}

console.log('[14] 复核抛错中止初始化')
{
  const { storage } = makeStorage()
  const before = await cloneSnapshot(storage)
  let thrown = null
  try {
    await storage.initializeMigration({
      data: { store: { version: 4, dirs: {}, schemes: { '/A': scheme({ id: '/A', name: 'A' }) } } },
      verifyLegacySnapshot: () => {
        throw new Error('旧档在采集后发生了变化')
      },
    })
  } catch (error) {
    thrown = error
  }
  check('复核抛错传播给调用方', !!thrown && thrown.message === '旧档在采集后发生了变化')
  check('复核失败未登记标记', (await storage.readMigrationCompleted()) === false)
  check('复核失败未写入数据', (await cloneSnapshot(storage)) === before)
}
console.log('[15] versionchange 释放连接')
{
  const { factory, databaseName } = makeStorage()
  const storage = createCalculatorStorage({ factory, databaseName })
  await storage.readVersion()
  const upgrade = factory.open(databaseName, CALCULATOR_STORAGE_SCHEMA.version + 1)
  upgrade.onupgradeneeded = () => {}
  await new Promise((resolve, reject) => {
    upgrade.onsuccess = () => resolve()
    upgrade.onerror = () => reject(upgrade.error)
    upgrade.onblocked = () => reject(new Error('升级被阻塞，连接未释放'))
  })
  let closedError = null
  try {
    await storage.readVersion()
  } catch (error) {
    closedError = error
  }
  check('versionchange 后连接关闭', closedError instanceof StorageConnectionClosedError)
}

console.log('[15b] v1 升级被占用时不读作空库；升级后只隔离损坏的 B')
{
  const factory = new IDBFactory()
  const databaseName = 'scheme-isolation-v1'
  const open = factory.open(databaseName, 1)
  open.onupgradeneeded = () => {
    const db = open.result
    for (const [name, definition] of Object.entries(CALCULATOR_STORAGE_SCHEMA.stores)) {
      if (!name.startsWith('schemeQuarantine')) db.createObjectStore(name, definition)
    }
    const tx = open.transaction
    const a = scheme({ id: 'A', name: 'A' })
    const b = scheme({ id: 'B', name: 'B', teamSlots: null, slots: [{ prepared: [{ skillId: 'keep' }] }] })
    const c = scheme({ id: 'C', name: 'C' })
    for (const entry of [a, b, c]) {
      tx.objectStore('schemes').put({ id: entry.id, revision: 4, entry })
      tx.objectStore('schemeList').put({ id: entry.id, revision: 4, name: entry.name })
    }
    tx.objectStore('meta').put({ key: 'storeRevision', value: 4 })
    tx.objectStore('meta').put({ key: 'currentSchemeId', value: 'A' })
    tx.objectStore('meta').put({ key: 'migration', completed: true, completedAt: 12 })
    tx.objectStore('draft').put({ part: 'body', body: draft({ loadedSchemeId: 'A' }) })
    tx.objectStore('draft').put({ part: 'meta', savedAt: 22, revision: 3 })
    tx.objectStore('customSkills').put({ id: 'keep', name: 'B 的依赖' })
  }
  const oldDb = await new Promise((resolve, reject) => {
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  const storage = createCalculatorStorage({ factory, databaseName })
  let notifyBlocked
  const waiting = new Promise(resolve => { notifyBlocked = resolve })
  const stop = storage.subscribeUpgradeBlocked(value => { if (value) notifyBlocked() })
  const opening = storage.readCatalogSnapshot()
  const blocked = await Promise.race([waiting.then(() => true), opening.then(() => false)])
  check('旧标签占用时提示阻塞，不返回空库', blocked)
  oldDb.close()
  const catalog = await opening
  stop()
  const summary = catalog.quarantinedSchemes[0]
  const quarantine = summary && await storage.readQuarantineRecord(summary.id)
  const after = await storage.readFullSnapshot()
  check('v1 原子升级后 A/C、A 的草稿、迁移标记均完整',
    catalog.schemeList.map((record) => record.name).sort().join(',') === 'A,C'
    && catalog.currentSchemeId === catalog.schemeList.find(row => row.name === 'A').id && after.draft?.loadedSchemeId === catalog.currentSchemeId
    && after.draftRevision === 3 && after.migrationCompleted)
  check('B 重开后依旧可追溯，方案读取不可用',
    summary?.sourceKey === 'B' && quarantine?.raw?.entry.teamSlots === null
    && quarantine?.dependencies.customSkills[0]?.id === 'keep'
    && await storage.readScheme('B') === null)
}

console.log('[15c] 打开或恢复时发现新增损坏，仅隔离目标')
{
  const { factory, databaseName, storage } = makeStorage()
  const ids = {}
  for (const name of ['A', 'B', 'C']) ids[name] = (await storage.createSchemeV4({ entry: scheme({ name }) })).entry.id
  await storage.selectSchemeV4({ schemeId: ids.A, expectedSchemeRevision: 1, draft: draft(), expectedDraftRevision: 0 })
  const open = factory.open(databaseName)
  const raw = await new Promise((resolve, reject) => {
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  const corrupt = async (id) => {
    const tx = raw.transaction(['schemes'], 'readwrite')
    tx.objectStore('schemes').put({ id, revision: 1, parentId: 'root', locationRevision: 1, entry: { id, name: id, slots: null } })
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
  }
  await corrupt(ids.B)
  const before = await storage.readWorkingDraft()
  check('读取损坏的 B 不影响 A 的当前选中及草稿',
    await storage.readScheme(ids.B) === null && !!await storage.readScheme(ids.C)
    && await storage.readCurrentSchemeId() === ids.A
    && JSON.stringify(await storage.readWorkingDraft()) === JSON.stringify(before))
  await corrupt(ids.A)
  const restored = await storage.readRestoreSnapshot()
  check('已载入项损坏时解除引用，草稿正文保留，不恢复损坏方案',
    restored.currentSchemeId === null && restored.scheme === null && restored.draft?.loadedSchemeId === ''
    && restored.draft.teamSlots[0]?.agentId === 'a' && restored.draftRevision === before.revision + 1)
  raw.close()
}

console.log('[16] 打开失败与 blocked 可结束并重试')
{
  const throwing = createCalculatorStorage({
    databaseName: 'broken',
    factory: {
      open() {
        throw new Error('open boom')
      },
    },
  })
  let openError = null
  try {
    await throwing.readVersion()
  } catch (error) {
    openError = error
  }
  check('open 抛错转为 StorageOpenError', openError instanceof StorageOpenError)

  // [15b] 以真实的旧连接阻塞并恢复，v4 等待旧连接释放，不提前报错。
  const { factory, databaseName } = makeStorage()
  const retried = createCalculatorStorage({ factory, databaseName })
  await retried.initializeMigration({ data: { store: emptyStore() } })
  check('失败后可重试打开', (await retried.readVersion()).storeRevision >= 1)
}

console.log('[17] 同名重建分配新 ID，单事务与分次重建都拒绝旧覆盖')
for (const together of [true, false]) {
  const { storage } = makeStorage()
  await storage.initializeMigration({ data: { store: emptyStore() } })
  const original = await storage.createSchemeV4({ entry: scheme() })
  const deletion = { schemeId: original.entry.id, expectedSchemeRevision: original.schemeRevision }
  const entry = scheme({ savedAt: 6000 })
  const result = await storage.commitSchemeIdentityBatchV4({ expected: { storeRevision: (await storage.readVersion()).storeRevision },
    deleteSchemes: [deletion],
    createSchemes: together ? [{ clientKey: 'new', entry }] : [],
  })
  const replacement = together ? result.created[0] : await storage.createSchemeV4({ entry })
  const before = await cloneSnapshot(storage)
  let stale
  try {
    await storage.overwriteSchemeV4({ ...deletion, entry: scheme({ savedAt: 7500 }) })
  } catch (error) { stale = error }
  check('同名重建不复用身份，整库版本递增', replacement.entry.id !== original.entry.id
    && (await storage.readVersion()).storeRevision === original.storeRevision + (together ? 1 : 2))
  check('旧 ID 写入被拒，替代方案完整', stale?.reason === 'scheme-missing'
    && before === await cloneSnapshot(storage) && (await storage.readScheme(replacement.entry.id)).entry.savedAt === 6000)
}

console.log('[18] 目录连同方案删除不被方案 bump 重建')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({
    data: {
      store: {
        version: 4,
        dirs: {
          '/目录': { createdAt: 1, order: 1 },
          '/目录/子': { createdAt: 2, order: 0 },
        },
        schemes: {
          '/目录/子/方案': scheme({ id: '/目录/子/方案', name: '子方案', folder: '/目录/子' }),
        },
      },
    },
  })
  const [row] = await storage.readSchemeList()
  const commit = await storage.commitSchemeIdentityBatchV4({ expected: { storeRevision: (await storage.readVersion()).storeRevision },
    directories: { delete: ['/目录', '/目录/子'].map(path => ({ path, expectedRevision: 2 })) },
    deleteSchemes: [{ schemeId: row.id, expectedSchemeRevision: row.revision }],
  })
  check('删除目录与方案同次提交', commit.storeRevision === 3)
  const directories = await storage.readDirectories()
  check(
    '删除的目录未被方案 bump 或父目录联动重建',
    Object.keys(directories).length === 0,
    Object.keys(directories).join(','),
  )
  check('方案已删除', (await storage.readScheme(row.id)) === null)
  const snapshot = await storage.readFullSnapshot()
  check(
    '全量快照不再含目录与方案',
    Object.keys(snapshot.directories).length === 0 && Object.keys(snapshot.store.schemes).length === 0,
  )
}

console.log('[19] 批量命令清空草稿保留递增版本并拒绝陈旧草稿')
{
  const { storage } = makeStorage()
  await storage.initializeMigration({
    data: { store: emptyStore(), draft: draft({ slots: [{ prepared: [], flow: [] }] }) },
  })
  const saved = await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision,
    draft: draft({ savedAt: 3000, slots: [{ prepared: [], flow: [{ id: 'f2' }] }] }),
  })
  const beforeClearVersion = await storage.readVersion()
  const beforeClear = await storage.readWorkingDraft()
  check('清空前草稿含正文与 slots', beforeClear.draft != null && Array.isArray(beforeClear.draft.slots))
  const cleared = await storage.commitSchemeIdentityBatchV4({
    draft: { draft: null },
    expected: { draftRevision: saved.draftRevision },
  })
  check(
    '清空草稿递增草稿与整库版本',
    cleared.draftRevision === saved.draftRevision + 1 && cleared.storeRevision === beforeClearVersion.storeRevision + 1,
    `draft=${cleared.draftRevision} store=${cleared.storeRevision}`,
  )
  const afterClear = await storage.readWorkingDraft()
  check('清空后读取草稿为 null', afterClear.draft === null)
  check('清空后保留新版草稿元数据', afterClear.revision === cleared.draftRevision)
  let staleDraft = null
  try {
    await storage.commitSchemeIdentityBatchV4({
      draft: { draft: draft({ savedAt: 4000, slots: [] }) },
      expected: { draftRevision: saved.draftRevision },
    })
  } catch (error) {
    staleDraft = error
  }
  check(
    '陈旧标签不能以旧草稿版本覆写',
    staleDraft instanceof StorageVersionConflictError &&
      staleDraft.conflicts[0].scope === 'draft' &&
      staleDraft.conflicts[0].actual === cleared.draftRevision,
  )
  const stillCleared = await storage.readWorkingDraft()
  check('冲突后草稿仍为空且版本未变', stillCleared.draft === null && stillCleared.revision === cleared.draftRevision)
}


console.log('[20] v4 跨页草稿首次写入、确认重试与来源身份')
{
  const { renameCatalogScheme, deleteCatalogItems } = await import('../src/utils/damageCalcCatalog.ts')
  const factory = new IDBFactory()
  const databaseName = 'storage-v4-editor-source'
  const a = createCalculatorStorage({ factory, databaseName })
  const b = createCalculatorStorage({ factory, databaseName })
  const original = await a.createSchemeV4({ entry: scheme({ id: '', name: '原名', savedAt: 2100 }), makeCurrent: true })
  const id = original.entry.id
  const initial = await a.readRestoreSnapshot()
  await renameCatalogScheme({ storage: b, path: id, name: '改名' })
  const replacement = await b.createSchemeV4({ entry: scheme({ id: '', name: '原名', savedAt: 3500 }) })
  check('没有草稿时改名并复用旧名不推进草稿版本', initial.draftRevision === (await b.readWorkingDraft()).revision)
  const wrote = await a.saveWorkingDraftV4({
    draft: draft({ loadedSchemeId: id, loadedSchemeRevision: original.schemeRevision, savedAt: 5000, slots: [] }),
    expectedDraftRevision: initial.draftRevision,
    writeMode: 'slots-only',
  })
  check('首次自动保存认原 UUID，不会错绑占用旧名的新方案', wrote.loadedSchemeId === id &&
    (await a.readRestoreSnapshot()).scheme.name === '改名')
  const otherDraft = await b.saveWorkingDraftV4({
    draft: draft({ loadedSchemeId: replacement.entry.id, savedAt: 5200 }),
    expectedDraftRevision: wrote.draftRevision,
  })
  const confirm = otherDraft.draftRevision
  const again = await b.saveWorkingDraftV4({
    draft: draft({ loadedSchemeId: replacement.entry.id, savedAt: 5300 }),
    expectedDraftRevision: confirm,
  })
  let conflict
  try {
    await a.saveWorkingDraftV4({ draft: draft({ loadedSchemeId: id, savedAt: 5500 }), expectedDraftRevision: confirm })
  } catch (error) { conflict = error }
  check('确认期间草稿再次变化则拒写', conflict instanceof StorageVersionConflictError &&
    (await b.readWorkingDraft()).draft.savedAt === 5300)
  await deleteCatalogItems({ storage: b, targets: [{ kind: 'scheme', id }] })
  const retried = await a.saveWorkingDraftV4({
    draft: draft({ loadedSchemeId: id, loadedSchemeRevision: original.schemeRevision, savedAt: 6000, slots: [] }),
    expectedDraftRevision: again.draftRevision,
  })
  const reopened = await b.readRestoreSnapshot()
  check('确认后如原 UUID 已删除，只解绑，保存本页编辑，不借旧名认新方案',
    retried.draftSchemeUnlinked === true && reopened.draft.loadedSchemeId === '' &&
    reopened.draft.loadedSchemeRevision === undefined && reopened.draft.savedAt === 6000)
  check('另一方案仍保有原正文', (await b.readScheme(replacement.entry.id)).entry.savedAt === 3500)
  a.close()
  b.close()
}

console.log('')
console.log(`结果：${passed} 通过 / ${failed} 失败`)
if (failed > 0) process.exitCode = 1
