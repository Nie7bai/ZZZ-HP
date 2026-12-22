// 仅用于按夹具中的目录和名称定位迁移结果，读写仍核对本机 UUID。
function localEntry(snapshot, path) {
  return Object.values(snapshot.store.schemes).find(row => 's:' + row.folder + '/' + row.name === path)
}
async function migratedId(storage, path) {
  const row = localEntry(await storage.readFullSnapshot(), path)
  if (!row || row.id === path) throw Error('缺失本机身份 ' + path)
  return row.id
}

/**
 * P3 迁移编排回归：P2 完成标记 + 五个旧浏览器键的一次性确认迁移。
 *
 * 使用 fake-indexeddb 与内存 Storage getter，不触碰真实浏览器存储、不启服务。
 * 运行：npx vite-node scripts/test-calculator-storage-migration.mjs
 */
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'

const { createCalculatorStorage, StorageOpenError } = await import(
  '../src/utils/calculatorStorage.ts'
)
const {
  CALCULATOR_LEGACY_STORAGE_KEYS,
  LegacyStorageChangedError,
  LegacyStorageReadError,
  checkCalculatorStorage,
  confirmCalculatorStorageMigration,
} = await import('../src/utils/calculatorStorageMigration.ts')
const { LegacyStorageDecodeError } = await import('../src/utils/legacyStorageDecode.ts')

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

const KEYS = CALCULATOR_LEGACY_STORAGE_KEYS
const historyKey = KEYS.schemeStore
const loadedKey = KEYS.loadedSchemeId
const draftKey = KEYS.workingDraft
const skillsKey = KEYS.customSkills
const groupsKey = KEYS.customSkillGroups

const teamSlot = (agentId) => ({
  agentId,
  rank: 0,
  wengineId: `w-${agentId}`,
  wengineRefine: 1,
  twoPieceDriveDiscId: '',
  fourPieceDriveDiscId: '',
})
const schemeFixture = (over = {}) => ({
  id: '/方案A',
  name: '方案A',
  savedAt: 1000,
  teamSlots: [teamSlot('a')],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'optimal',
  panelState: { externalPanel: {}, enemyInput: {} },
  slots: [{ prepared: [], flow: [{ id: 'f1' }] }],
  folder: '',
  order: 0,
  ...over,
})
const draftFixture = (over = {}) => ({
  savedAt: 2000,
  loadedSchemeId: '/方案A',
  teamSlots: [teamSlot('a')],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'optimal',
  ...over,
})
const legacySkillFixture = (over = {}) => ({
  id: 'dev-6_2010',
  name: '异放-小旋风',
  agentId: 'velina',
  source: 'custom',
  damageType: 'anomalyRelease',
  skillTypes: [],
  buffAnchorId: 'velina-special-ms4tnsha',
  baseMult: 145,
  multSource: null,
  element: '风',
  ownerGroupId: null,
  note: '',
  ...over,
})
const legacyGroupFixture = (over = {}) => ({
  id: 'sg-custom-a-1',
  name: '组A',
  agentId: 'a',
  source: 'custom',
  members: [
    { skillId: 's1', order: 1, count: 2 },
    { skillId: 's2', order: 0 },
  ],
  ...over,
})
const historyRaw = (schemes, dirs = {}) => JSON.stringify({ version: 4, dirs, schemes })

function createLegacyMemory(initial = {}) {
  const values = new Map(Object.entries(initial))
  const metrics = { reads: 0, writes: 0 }
  return {
    values,
    metrics,
    raw(key) {
      return values.has(key) ? values.get(key) : null
    },
    getLegacyItem(key) {
      metrics.reads += 1
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      metrics.writes += 1
      values.set(key, value)
    },
    removeItem(key) {
      metrics.writes += 1
      values.delete(key)
    },
    snapshot() {
      return Object.fromEntries(values)
    },
    snapshotJson() {
      return JSON.stringify(Object.fromEntries(values))
    },
  }
}

let dbSeq = 0
function makeStorage() {
  const factory = new IDBFactory()
  const databaseName = `zzz-hp-migration-test-${++dbSeq}`
  return { factory, databaseName, storage: createCalculatorStorage({ factory, databaseName }) }
}

const fullSnapshotJson = async (storage) => JSON.stringify(await storage.readFullSnapshot())

console.log('[1] 有旧档时先要求确认，确认前不写库也不写旧键')
{
  const { storage } = makeStorage()
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ '/方案A': schemeFixture() }),
    [loadedKey]: '/方案A',
    [draftKey]: JSON.stringify(draftFixture()),
    [skillsKey]: JSON.stringify([legacySkillFixture()]),
    [groupsKey]: JSON.stringify([legacyGroupFixture()]),
  })
  const originalLegacy = memory.snapshotJson()
  const before = await fullSnapshotJson(storage)

  const result = await checkCalculatorStorage({ storage, getLegacyItem: memory.getLegacyItem })
  check('状态为需要确认', result.status === 'needs-confirmation', result.status)
  check(
    '列出五个有值的旧键',
    result.legacyKeysWithValues.length === 5,
    result.legacyKeysWithValues.join(','),
  )
  check('确认前完成标记未登记', (await storage.readMigrationCompleted()) === false)
  check('确认前 IndexedDB 内容未变', (await fullSnapshotJson(storage)) === before)
  check(
    '确认前不写旧键',
    memory.metrics.writes === 0 && memory.snapshotJson() === originalLegacy,
  )

  const confirmed = await confirmCalculatorStorageMigration({
    storage,
    getLegacyItem: memory.getLegacyItem,
  })
  check(
    '确认后完成迁移',
    confirmed.status === 'ready' && confirmed.migrated === true && confirmed.alreadyCompleted === false,
  )
  check('确认后完成标记已登记', (await storage.readMigrationCompleted()) === true)
  const snapshot = await storage.readFullSnapshot()
  check(
    '方案、目录、当前方案、草稿、自建数据都已迁入',
    snapshot.migrationCompleted === true &&
      localEntry(snapshot, 's:/方案A')?.name === '方案A' &&
      snapshot.currentSchemeId === await migratedId(storage, 's:/方案A') &&
      snapshot.draft?.loadedSchemeId === await migratedId(storage, 's:/方案A') &&
      snapshot.customSkills.length === 1 &&
      snapshot.customGroups.length === 1,
  )
  check('旧键内容保持原样', memory.snapshotJson() === originalLegacy)
}

console.log('[2] 五个旧键全缺失时直接初始化空库')
{
  const { storage } = makeStorage()
  const memory = createLegacyMemory()
  const result = await checkCalculatorStorage({ storage, getLegacyItem: memory.getLegacyItem })
  check('空档直接 ready', result.status === 'ready', result.status)
  check('空库已完成标记登记', (await storage.readMigrationCompleted()) === true)
  const snapshot = await storage.readFullSnapshot()
  check(
    '空库无方案、无草稿、无自建数据',
    snapshot.migrationCompleted === true &&
      Object.keys(snapshot.store.schemes).length === 0 &&
      snapshot.draft === null &&
      snapshot.customSkills.length === 0 &&
      snapshot.customGroups.length === 0,
  )
  check('空档初始化不写旧键', memory.metrics.writes === 0)
}

console.log('[3] 坏草稿保留原值并定位到来源，修复后可重试')
{
  const { storage } = makeStorage()
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ '/方案A': schemeFixture() }),
    [loadedKey]: '/方案A',
    [draftKey]: '{"broken',
  })
  const originalDraft = memory.raw(draftKey)
  const before = await fullSnapshotJson(storage)

  const checked = await checkCalculatorStorage({ storage, getLegacyItem: memory.getLegacyItem })
  check('坏草稿在检查阶段只要求确认', checked.status === 'needs-confirmation')
  let decodeError = null
  try {
    await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  } catch (error) {
    decodeError = error
  }
  check(
    '确认时抛出可定位的草稿解码错误',
    decodeError instanceof LegacyStorageDecodeError &&
      decodeError.source === 'draft' &&
      decodeError.sourceKey === draftKey,
    decodeError && `${decodeError.name}/${decodeError.source ?? ''}`,
  )
  check('解码失败未登记完成标记', (await storage.readMigrationCompleted()) === false)
  check('解码失败完整回滚', (await fullSnapshotJson(storage)) === before)
  check('解码失败保留旧草稿原值', memory.raw(draftKey) === originalDraft)

  memory.setItem(draftKey, JSON.stringify(draftFixture()))
  const retried = await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  check('修复后重试成功', retried.status === 'ready' && retried.migrated === true)
  check('重试只生成一套记录', (await storage.readSchemeList()).length === 1)
  check('重试后草稿可读', (await storage.readWorkingDraft()).draft?.loadedSchemeId === await migratedId(storage, 's:/方案A'))
}

console.log('[3a] 方案容器不可被静默视为空库')
for (const [label, raw] of [
  ['缺失 schemes', '{"version":4,"dirs":{}}'],
  ['schemes 为 null', '{"version":4,"dirs":{},"schemes":null}'],
]) {
  const { storage } = makeStorage()
  const memory = createLegacyMemory({
    [historyKey]: raw,
    [draftKey]: JSON.stringify(draftFixture()),
    [skillsKey]: JSON.stringify([legacySkillFixture()]),
  })
  const before = await fullSnapshotJson(storage)
  const oldKeys = memory.snapshotJson()
  const options = { storage, getLegacyItem: memory.getLegacyItem }
  check(`${label}：检查仍要求确认`, (await checkCalculatorStorage(options)).status === 'needs-confirmation')
  let decodeError = null
  try {
    await confirmCalculatorStorageMigration(options)
  } catch (error) {
    decodeError = error
  }
  check(
    `${label}：报错定位到旧方案键和 schemes 容器`,
    decodeError instanceof LegacyStorageDecodeError &&
      decodeError.sourceKey === historyKey &&
      decodeError.issues.some((issue) => issue.message === 'schemes'),
  )
  check(`${label}：不登记完成、不迁入其他键`,
    !(await storage.readMigrationCompleted()) && (await fullSnapshotJson(storage)) === before)
  check(`${label}：旧键原样保留`, memory.snapshotJson() === oldKeys && memory.metrics.writes === 0)
}

for (const [label, raw] of [
  ['显式空方案容器', historyRaw({})],
  ['旧版空方案数组', '[]'],
  ['旧版非空方案数组', JSON.stringify([schemeFixture()])],
]) {
  const { storage } = makeStorage()
  const memory = createLegacyMemory({ [historyKey]: raw })
  const options = { storage, getLegacyItem: memory.getLegacyItem }
  const result = await confirmCalculatorStorageMigration(options)
  check(`${label}：仍可迁移且保留旧值`,
    result.migrated && (await storage.readMigrationCompleted()) &&
      (await storage.readSchemeList()).length === (label === '旧版非空方案数组' ? 1 : 0) &&
      memory.raw(historyKey) === raw && memory.metrics.writes === 0)
}

console.log('[4] 检查时缺失的键在确认前新增也会被读取')
{
  const { storage } = makeStorage()
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ '/方案A': schemeFixture() }),
  })
  const checked = await checkCalculatorStorage({ storage, getLegacyItem: memory.getLegacyItem })
  check(
    '检查只看到方案键',
    checked.status === 'needs-confirmation' &&
      checked.legacyKeysWithValues.length === 1 &&
      checked.legacyKeysWithValues[0] === historyKey,
  )
  memory.setItem(draftKey, JSON.stringify(draftFixture()))
  const confirmed = await confirmCalculatorStorageMigration({
    storage,
    getLegacyItem: memory.getLegacyItem,
  })
  check('确认重新读取后迁移成功', confirmed.status === 'ready' && confirmed.migrated === true)
  check('确认前新增的草稿被迁入', (await storage.readWorkingDraft()).draft?.loadedSchemeId === await migratedId(storage, 's:/方案A'))
}

console.log('[5] 确认期间缺失键变为存在时中止并完整回滚，重试迁入最新值')
{
  const { storage } = makeStorage()
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ '/方案A': schemeFixture() }),
    [loadedKey]: '/方案A',
  })
  const originalHistory = memory.raw(historyKey)
  let reads = 0
  let addedDraft = false
  const getLegacyItem = (key) => {
    reads += 1
    // 确认读取 5 次后，复核第一次读取时插入原本缺失的草稿键，模拟旧版页写回。
    if (!addedDraft && reads === 6) {
      addedDraft = true
      memory.setItem(draftKey, JSON.stringify(draftFixture({ loadedSchemeId: '/方案A' })))
    }
    return memory.raw(key)
  }
  const before = await fullSnapshotJson(storage)
  let changedError = null
  try {
    await confirmCalculatorStorageMigration({ storage, getLegacyItem })
  } catch (error) {
    changedError = error
  }
  check(
    'mid-flight 新增键抛出可区分异常',
    changedError instanceof LegacyStorageChangedError &&
      changedError.changedKeys.includes(draftKey),
    changedError && changedError.changedKeys.join(','),
  )
  check('mid-flight 变化后未登记标记', (await storage.readMigrationCompleted()) === false)
  check('mid-flight 变化后整库回滚', (await fullSnapshotJson(storage)) === before)
  check('mid-flight 变化保留旧方案原值', memory.raw(historyKey) === originalHistory)
  check('mid-flight 变化后的新草稿保留', memory.raw(draftKey) !== null)

  const retried = await confirmCalculatorStorageMigration({ storage, getLegacyItem })
  check('重试成功并迁入最新草稿', retried.migrated === true)
  check('重试后草稿最新值已迁入', (await storage.readWorkingDraft()).draft?.loadedSchemeId === await migratedId(storage, 's:/方案A'))
}

console.log('[6] 两个实例同时确认只迁移一次')
{
  const { factory, databaseName } = makeStorage()
  const first = createCalculatorStorage({ factory, databaseName })
  const second = createCalculatorStorage({ factory, databaseName })
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ '/方案A': schemeFixture() }),
    [loadedKey]: '/方案A',
  })
  const [resultA, resultB] = await Promise.all([
    confirmCalculatorStorageMigration({ storage: first, getLegacyItem: memory.getLegacyItem }),
    confirmCalculatorStorageMigration({ storage: second, getLegacyItem: memory.getLegacyItem }),
  ])
  const migratedCount = [resultA, resultB].filter((result) => result.migrated).length
  check(
    '两个实例都回到 ready',
    resultA.status === 'ready' && resultB.status === 'ready',
    `${resultA.status}/${resultB.status}`,
  )
  check('只有一个实例实际迁移', migratedCount === 1, `migrated=${migratedCount}`)
  check('完成标记只登记一次', (await first.readMigrationCompleted()) === true)
  check('两个实例看到同一份数据', (await second.readSchemeList()).length === 1)
  check('旧键未被改写', memory.raw(historyKey) === historyRaw({ '/方案A': schemeFixture() }))
}

console.log('[7] 迁移完成后旧 getter 即使抛错也不再被调用')
{
  const { storage } = makeStorage()
  const memory = createLegacyMemory()
  await checkCalculatorStorage({ storage, getLegacyItem: memory.getLegacyItem })
  check('前置空库迁移完成', (await storage.readMigrationCompleted()) === true)
  let getterCalls = 0
  const throwingGetter = () => {
    getterCalls += 1
    const error = new Error('storage access denied')
    error.name = 'SecurityError'
    throw error
  }
  const checked = await checkCalculatorStorage({ storage, getLegacyItem: throwingGetter })
  const confirmed = await confirmCalculatorStorageMigration({ storage, getLegacyItem: throwingGetter })
  check('完成后检查直接 ready', checked.status === 'ready' && getterCalls === 0)
  check(
    '完成后确认直接 ready 且不重复迁移',
    confirmed.status === 'ready' && confirmed.migrated === false && confirmed.alreadyCompleted === true && getterCalls === 0,
  )
}

console.log('[8] IDB 打开失败时旧键 getter 未被调用')
{
  let getterCalls = 0
  const storage = createCalculatorStorage({
    databaseName: 'broken-migration-db',
    factory: {
      open() {
        throw new Error('open boom')
      },
    },
  })
  const getLegacyItem = () => {
    getterCalls += 1
    return null
  }
  let checkError = null
  try {
    await checkCalculatorStorage({ storage, getLegacyItem })
  } catch (error) {
    checkError = error
  }
  check('检查阶段打开失败为 StorageOpenError', checkError instanceof StorageOpenError)
  let confirmError = null
  try {
    await confirmCalculatorStorageMigration({ storage, getLegacyItem })
  } catch (error) {
    confirmError = error
  }
  check('确认阶段打开失败为 StorageOpenError', confirmError instanceof StorageOpenError)
  check('打开失败不调用旧键 getter', getterCalls === 0, `calls=${getterCalls}`)
}

console.log('[9] importedConvertBaked 一次性转换后读回保持')
{
  const { storage } = makeStorage()
  const baked = { atk: 120, critRate: 7.5 }
  const bakedScheme = schemeFixture({
    id: '/baked',
    name: 'baked',
    slotPanels: {
      a: {
        active: 'imported',
        importedPanel: { atk: 3000 },
        importedConvertBaked: baked,
      },
    },
  })
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ '/baked': bakedScheme }),
  })
  const checked = await checkCalculatorStorage({ storage, getLegacyItem: memory.getLegacyItem })
  const confirmed = await confirmCalculatorStorageMigration({
    storage,
    getLegacyItem: memory.getLegacyItem,
  })
  check('带 baked 字段的旧方案完成确认迁移', checked.status === 'needs-confirmation' && confirmed.migrated === true)
  const read = await storage.readScheme(await migratedId(storage, 's:/baked'))
  check(
    '读回保留 importedConvertBaked 数值',
    read?.entry.slotPanels?.a?.importedConvertBaked?.atk === 120 &&
      read.entry.slotPanels.a.importedConvertBaked.critRate === 7.5,
    JSON.stringify(read?.entry.slotPanels?.a?.importedConvertBaked),
  )
  check('读回仍保留面板来源', read?.entry.slotPanels?.a?.importedPanel?.atk === 3000)
  let callsAfterMigration = 0
  const throwingGetter = () => {
    callsAfterMigration += 1
    throw new Error('should not be called')
  }
  const again = await confirmCalculatorStorageMigration({ storage, getLegacyItem: throwingGetter })
  const reread = await storage.readScheme(await migratedId(storage, 's:/baked'))
  check('二次启动不重复转换', again.alreadyCompleted === true && callsAfterMigration === 0)
  check(
    '二次读回 baked 数值不变',
    reread?.entry.slotPanels?.a?.importedConvertBaked?.atk === 120 &&
      reread.entry.slotPanels.a.importedConvertBaked.critRate === 7.5,
  )
}

console.log('[10] 已存在的空字符串旧键触发确认并在解码时定位失败')
{
  const { storage } = makeStorage()
  const memory = createLegacyMemory({ [historyKey]: '' })
  const checked = await checkCalculatorStorage({ storage, getLegacyItem: memory.getLegacyItem })
  check(
    '空字符串视为有值并要求确认',
    checked.status === 'needs-confirmation' &&
      checked.legacyKeysWithValues.includes(historyKey),
  )
  let decodeError = null
  try {
    await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  } catch (error) {
    decodeError = error
  }
  check(
    '空字符串解码错误定位到方案来源',
    decodeError instanceof LegacyStorageDecodeError &&
      decodeError.source === 'schemes' &&
      decodeError.sourceKey === historyKey,
  )
  check('空字符串未被改写', memory.raw(historyKey) === '')
  check('空字符串失败未登记完成标记', (await storage.readMigrationCompleted()) === false)
}

console.log('[11] SecurityError 读取失败包含键名与储存原因')
{
  const { storage } = makeStorage()
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ '/方案A': schemeFixture() }),
  })
  const getLegacyItem = (key) => {
    if (key === draftKey) {
      const error = new Error('storage access denied')
      error.name = 'SecurityError'
      throw error
    }
    return memory.raw(key)
  }
  let readError = null
  try {
    await checkCalculatorStorage({ storage, getLegacyItem })
  } catch (error) {
    readError = error
  }
  check(
    '读取异常包装为带键名的 LegacyStorageReadError',
    readError instanceof LegacyStorageReadError && readError.key === draftKey,
    readError && `${readError.name}/${readError.key ?? ''}`,
  )
  check(
    '错误信息包含 SecurityError 原因',
    !!readError && readError.message.includes('SecurityError') && readError.message.includes('storage access denied'),
    readError && readError.message,
  )
  check('读取失败未登记完成标记', (await storage.readMigrationCompleted()) === false)
}

console.log('[12] 迁移后草稿 slots 缺省与显式空值仍可区分')
{
  const absentStorage = makeStorage().storage
  const absentMemory = createLegacyMemory({
    [historyKey]: historyRaw({ '/方案A': schemeFixture() }),
    [loadedKey]: '/方案A',
    [draftKey]: JSON.stringify(draftFixture()),
  })
  await confirmCalculatorStorageMigration({
    storage: absentStorage,
    getLegacyItem: absentMemory.getLegacyItem,
  })
  const absentDraft = (await absentStorage.readWorkingDraft()).draft
  check(
    '缺省 slots 的旧草稿迁入后不带自有 slots 属性',
    absentDraft != null && !Object.prototype.hasOwnProperty.call(absentDraft, 'slots'),
    absentDraft && Object.keys(absentDraft).join(','),
  )

  const emptyStorage = makeStorage().storage
  const emptyMemory = createLegacyMemory({
    [historyKey]: historyRaw({ '/方案A': schemeFixture() }),
    [loadedKey]: '/方案A',
    [draftKey]: JSON.stringify(draftFixture({ slots: [] })),
  })
  await confirmCalculatorStorageMigration({
    storage: emptyStorage,
    getLegacyItem: emptyMemory.getLegacyItem,
  })
  const emptyDraft = (await emptyStorage.readWorkingDraft()).draft
  check(
    '显式空 slots 的旧草稿迁入后保留空数组',
    emptyDraft != null &&
      Array.isArray(emptyDraft.slots) &&
      emptyDraft.slots.length === 0 &&
      Object.prototype.hasOwnProperty.call(emptyDraft, 'slots'),
  )
}
console.log('')
console.log('[13] 首次迁移的旧库只坏 B：正常项与隔离记录一起提交')
{
  const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'legacy-mixed-quarantine' })
  const a = schemeFixture({ id: 's:/A', name: 'A' })
  const b = { ...schemeFixture({ id: 's:/B', name: 'B' }), teamSlots: null,
    slots: [{ prepared: [{ skillId: 'dev-6_2010' }], flow: [] }] }
  const c = schemeFixture({ id: 's:/C', name: 'C' })
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ 's:/A': a, 's:/B': b, 's:/C': c }),
    [loadedKey]: 's:/A',
    [draftKey]: JSON.stringify(draftFixture({ loadedSchemeId: 's:/A' })),
    [skillsKey]: JSON.stringify([legacySkillFixture()]),
  })
  const original = memory.snapshotJson()
  const add = IDBObjectStore.prototype.add
  let failedAsExpected = false
  try {
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'schemeQuarantineList') throw new Error('模拟迁移隔离写入失败')
      return add.apply(this, args)
    }
    await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  } catch (error) {
    failedAsExpected = error.message === '模拟迁移隔离写入失败'
  } finally {
    IDBObjectStore.prototype.add = add
  }
  const rolledBack = await storage.readFullSnapshot()
  check('首次迁移的隔离写入失败时不留半份库，也不登记迁移完成',
    failedAsExpected && !rolledBack.migrationCompleted && Object.keys(rolledBack.store.schemes).length === 0
    && (await storage.readCatalogSnapshot()).quarantinedSchemes.length === 0 && memory.snapshotJson() === original)

  const result = await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  const catalog = await storage.readCatalogSnapshot()
  const isolated = catalog.quarantinedSchemes[0]
  const recovery = isolated && await storage.readQuarantineRecord(isolated.id)
  check('A、C 可读取，当前项及草稿仍是 A',
    result.migrated && (await storage.readScheme(await migratedId(storage, 's:/A')))?.entry.name === 'A'
    && (await storage.readScheme(await migratedId(storage, 's:/C')))?.entry.name === 'C'
    && catalog.currentSchemeId === await migratedId(storage, 's:/A') && (await storage.readWorkingDraft()).draft?.loadedSchemeId === await migratedId(storage, 's:/A'))
  check('B 只读留存原值与依赖，旧存档完全不写',
    isolated?.sourceKey === 's:/B' && !catalog.schemeList.some(row => row.name === 'B')
    && JSON.stringify(recovery?.raw) === JSON.stringify(b)
    && recovery?.dependencies.referencedSkillIds.includes('dev-6_2010')
    && recovery?.dependencies.customSkills.length === 1 && memory.snapshotJson() === original)
}

console.log('[14] 首次迁移区分同目录冲突和不同目录重名')
for (const standardFirst of [false, true]) {
  const { storage, factory, databaseName } = makeStorage()
  const original = ['s:/队伍/测试', schemeFixture({ id: 's:/队伍/测试', name: '测试', folder: '/队伍', savedAt: 11 })]
  const legacy = ['/队伍/测试', schemeFixture({ id: 's:/队伍/测试', name: '测试', folder: '/队伍', savedAt: 22 })]
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({
      ...Object.fromEntries(standardFirst ? [original, legacy] : [legacy, original]),
      's:/队伍/测试 (2)': schemeFixture({ id: 's:/队伍/测试 (2)', name: '测试 (2)', folder: '/队伍', savedAt: 33 }),
      's:/另一队/测试': schemeFixture({ id: 's:/另一队/测试', name: '测试', folder: '/另一队', savedAt: 44 }),
    }),
    [loadedKey]: original[0],
    [draftKey]: JSON.stringify(draftFixture({ loadedSchemeId: legacy[0] })),
    [skillsKey]: '[]',
    [groupsKey]: '[]',
  })
  const oldKeys = memory.snapshotJson()
  const result = await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  storage.close()
  const reopened = createCalculatorStorage({ factory, databaseName })
  const snapshot = await reopened.readFullSnapshot()
  const catalog = await reopened.readCatalogSnapshot()
  check('标准编号保留，冲突副本绕过已有后缀，不同目录重名不改',
    result.migrated && Object.keys(snapshot.store.schemes).length === 4
    && localEntry(snapshot, 's:/队伍/测试')?.savedAt === 11
    && localEntry(snapshot, 's:/队伍/测试 (2)')?.savedAt === 33
    && localEntry(snapshot, 's:/队伍/测试 (3)')?.savedAt === 22
    && localEntry(snapshot, 's:/队伍/测试 (3)')?.folder === '/队伍'
    && localEntry(snapshot, 's:/另一队/测试')?.savedAt === 44
    && catalog.quarantinedSchemes.length === 0)
  check('当前方案和草稿各自跟回自己的方案，五个旧键不写',
    snapshot.currentSchemeId === await migratedId(storage, 's:/队伍/测试') && snapshot.draft?.loadedSchemeId === await migratedId(storage, 's:/队伍/测试 (3)')
    && memory.snapshotJson() === oldKeys && memory.metrics.writes === 0)
  check('给出改名清单，重新确认不重复改名',
    !result.needsSchemeSelection && JSON.stringify(result.renamedSchemes) === JSON.stringify([{ oldPath:'/队伍/测试', newPath:'/队伍/测试 (3)' }])
    && (await confirmCalculatorStorageMigration({ storage: reopened, getLegacyItem: memory.getLegacyItem })).renamedSchemes.length === 0)
  reopened.close()
}

{
  const { storage } = makeStorage()
  const record = schemeFixture({ id:'old-shared-id', name:'重复', folder:'/队伍' })
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({
      '/队伍/重复': record,
      's:s:/队伍/重复': { ...record, savedAt: 2000 },
    }),
    [loadedKey]: 's:/队伍/重复',
    [draftKey]: JSON.stringify(draftFixture({ loadedSchemeId: 'old-shared-id' })),
  })
  const result = await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  const snapshot = await storage.readFullSnapshot()
  check('找不到唯一旧引用时保留草稿正文、不随意绑定',
    result.needsSchemeSelection && Object.keys(snapshot.store.schemes).length === 2 && snapshot.currentSchemeId === null
    && snapshot.draft?.loadedSchemeId === '' && snapshot.draft?.savedAt === 2000)
}

for (const reverse of [true, false]) {
  const first = schemeFixture({ id: 's:/A', name: 'A', savedAt: 1 })
  const second = { ...first, id: 's:s:/A', savedAt: 2 }
  for (const ref of ['/A', 's:/A (2)', '/A (2)', first.id, second.id]) {
    const { storage } = makeStorage()
    const source = JSON.stringify(reverse ? [second, first] : [first, second])
    const memory = createLegacyMemory({ [historyKey]: source, [loadedKey]: ref,
      [draftKey]: JSON.stringify(draftFixture({ loadedSchemeId: ref })) })
    const status = await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
    const state = await storage.readRestoreSnapshot()
    const names = Object.values((await storage.readFullSnapshot()).store.schemes).sort((a,b) => a.savedAt - b.savedAt)
    check('旧数组同名按原 ID 关联，别名不猜 ' + reverse + ref, names[0]?.name === 'A' && names[1]?.name === 'A (2)'
      && status.renamedSchemes.length === 1 && memory.getLegacyItem(historyKey) === source &&
      (![first.id, second.id].includes(ref) ? status.needsSchemeSelection && !state.currentSchemeId && !state.scheme && !state.draft.loadedSchemeId
        : !status.needsSchemeSelection && state.scheme?.savedAt === (ref === first.id ? 1 : 2)
          && state.draft.loadedSchemeId === state.currentSchemeId))
    storage.close()
  }
}

for (const ref of ['s:/A', '/A', 's:s:/A']) {
  const { storage } = makeStorage()
  const history = [{ id: 's:/A', name: 'A', savedAt: 1 }, schemeFixture({ id: 's:s:/A', name: 'A' })]
  const memory = createLegacyMemory({ [historyKey]: JSON.stringify(history), [loadedKey]: ref,
    [draftKey]: JSON.stringify(draftFixture({ loadedSchemeId: ref, teamSlots: [teamSlot('ellen')] })) })
  await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  const state = await storage.readRestoreSnapshot()
  const expectedId = ref === 's:s:/A' ? await migratedId(storage, 's:/A') : null
  check('旧数组的损坏别名解除关联且健康原始 ID 仍然可读 ' + ref, state.currentSchemeId === expectedId &&
    state.draft?.loadedSchemeId === (expectedId ?? '') && (state.scheme?.id ?? null) === expectedId &&
    state.draft.teamSlots[0].agentId === 'ellen')
  storage.close()
}

for (const [from, to, explicit] of [['ellen', 'yixuan'], ['yixuan', 'ellen'], ['ellen', 'yixuan', true]]) {
  const { storage, factory, databaseName } = makeStorage()
  const skill = { id: 'old-public', name: '公用', agentId: '', source: 'custom', damageType: 'direct',
    baseMult: 123, multiplierMode: 'fixed', skillTypes: [] }
  const launch = { prepared: [{ id: 'p', skillId: skill.id, skillSource: 'custom' }],
    flow: [{ id: 'r', preparedId: 'p', ownerAgentId: from, count: 1 }] }
  const scheme = schemeFixture({ id: 's:/A', name: 'A', teamSlots: [teamSlot(from)], slots: [launch] })
  const draft = draftFixture({ loadedSchemeId: scheme.id, teamSlots: [teamSlot(to)], ...(explicit ? { slots: [] } : {}) })
  const memory = createLegacyMemory({ [historyKey]: historyRaw({ [scheme.id]: scheme }), [loadedKey]: scheme.id,
    [draftKey]: JSON.stringify(draft), [skillsKey]: JSON.stringify([skill]) })
  await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  storage.close()
  const reopened = createCalculatorStorage({ factory, databaseName })
  const state = await reopened.readRestoreSnapshot()
  const key = '缺流程草稿按恢复后的出手者核对 ' + from + '→' + to
  check(key + ' 原方案', !!state.scheme && (state.scheme.flowVariants?.variants[0]?.kind === 'isolated') === (from === 'yixuan'))
  check(key + (explicit ? ' 显式清空' : ' 继承'), explicit ? state.draft.slots?.length === 0
    : to === 'yixuan' ? state.draft.flowVariants?.variants[0]?.reason?.includes('跨持有者公式冲突')
      : state.draft.slots?.[0]?.flow[0]?.count === 1)
  reopened.close()
}

for (const agentId of ['yixuan', 'claret', 'ellen']) {
  const { storage, factory, databaseName } = makeStorage()
  const skill = { id: 'public', name: '公用', agentId: '', source: 'custom', damageType: 'direct',
    baseMult: 123, multiplierMode: 'fixed', skillTypes: [] }
  const group = legacyGroupFixture({ members: [{ skillId: skill.id, order: 0, count: 1 }] })
  const member = { ...teamSlot(agentId), affixCounts: { pen: 5 },
    affixDriveDiscMainStats: { slot4MainStat: 'critRate' } }
  const slots = [{ prepared: [{ id: 'p', skillId: skill.id, skillSource: 'custom' }],
    flow: [{ id: 'r', preparedId: 'p', ownerAgentId: agentId, count: 1 }] }]
  const scheme = schemeFixture({ teamSlots: [member], slots, panelCalcMode: 'affix' })
  const draft = draftFixture({ teamSlots: [member], slots: [{ ...slots[0],
    prepared: [{ id: 'p', skillGroupId: group.id, skillSource: 'custom' }] }] })
  const memory = createLegacyMemory({
    [historyKey]: historyRaw({ [scheme.id]: scheme }), [loadedKey]: scheme.id,
    [draftKey]: JSON.stringify(draft), [skillsKey]: JSON.stringify([skill]), [groupsKey]: JSON.stringify([group]),
  })
  const before = memory.snapshotJson()
  await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  storage.close()
  const reopened = createCalculatorStorage({ factory, databaseName })
  const snapshot = await reopened.readFullSnapshot()
  const saved = Object.values(snapshot.store.schemes)[0]
  check(agentId + ' 首迁保留旧键和角色词条主属性', memory.snapshotJson() === before
    && saved.slotPanels?.[agentId]?.affixCounts?.pen === 5
    && saved.slotPanels[agentId].affixDriveDiscMainStats.slot4MainStat === 'critRate')
  for (const [label, record] of [['方案', saved], ['草稿技能组', snapshot.draft]]) {
    const isolated = record.flowVariants?.variants.find(v => v.kind === 'isolated')
    if (record === snapshot.draft) {
      check(agentId + label + ' 持有者不影响旧组退役，草稿保留原文与原组',
        isolated?.reason.includes('自行重建') && JSON.parse(isolated.rawJson).slots[0].prepared[0].skillGroupId === group.id
        && snapshot.customGroups[0].members[0].skillId === skill.id)
      continue
    }
    check(agentId + label + ' 旧招式公式冲突按实际持有者判断', agentId === 'ellen'
      ? !isolated && record.slots?.[0].flow[0].count === 1
      : isolated?.reason.includes('跨持有者公式冲突') && JSON.parse(isolated.rawJson).customSkills[0].damageType === 'direct')
  }
  reopened.close()
}

{
  const { storage } = makeStorage()
  const skill = { id: 'missing-owner', name: '已下架', agentId: 'unknown-agent', source: 'custom',
    damageType: 'direct', baseMult: 123, multiplierMode: 'fixed', skillTypes: [] }
  const bad = schemeFixture({ id: 's:/B', name: 'B', slots: [{
    prepared: [{ id: 'p', skillId: skill.id, skillSource: 'custom' }],
    flow: [{ id: 'r', preparedId: 'p', count: 1 }],
  }] })
  const memory = createLegacyMemory({ [historyKey]: JSON.stringify([schemeFixture({ id: 's:/A', name: 'A' }), bad]),
    [skillsKey]: JSON.stringify([skill]), [loadedKey]: 's:/A' })
  const original = memory.snapshotJson()
  await confirmCalculatorStorageMigration({ storage, getLegacyItem: memory.getLegacyItem })
  const catalog = await storage.readCatalogSnapshot()
  const recovery = await storage.readQuarantineRecord(catalog.quarantinedSchemes[0].id)
  const b = (await storage.readScheme(await migratedId(storage, bad.id))).entry
  check('未知职业的招式及引用它的流程隔离，不影响其他方案和旧键',
    catalog.currentSchemeId === await migratedId(storage, 's:/A') && recovery.raw.id === skill.id &&
    b.flowVariants.activeId === null && b.flowVariants.variants[0].reason.includes(skill.id) &&
    memory.snapshotJson() === original)
  storage.close()
}

console.log(`结果：${passed} 通过 / ${failed} 失败`)
if (failed > 0) process.exitCode = 1
