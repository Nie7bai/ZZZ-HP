import { isDeepStrictEqual } from 'node:util'
/**
 * 单元三专项：IndexedDB 方案身份升级的完整只读备份、隔离恢复验证与失败演练
 *
 * 覆盖：
 * 1. 完整只读备份：全部仓库、坏 B 原文、隔离原件与摘要、草稿/目录、自建内容、meta 元数据、摘要稳定；
 * 2. 隔离 v3 恢复验证：写后逐仓库摘要一致，隔离库确实写入数据，结束删除；
 * 3. 失败演练：提交前注入失败整事务中止、无部分恢复；
 * 4. 手动只读备份与升级写锁内快照校验：漂移检测、草稿单独保存也拦截、备份是迁移前快照；
 * 5. 连接关闭边界；
 * 6. 从最新 v4 快照恢复到隔离 v3，保留升级后方案、草稿和关联。
 *
 * 只用合成数据与唯一测试库，不触碰真实浏览器存档。
 * 运行：npx vite-node scripts/test-calculator-scheme-identity-backup.mjs
 */
import { IDBFactory } from 'fake-indexeddb'

const {
  CALCULATOR_STORAGE_BACKUP_FORMAT_VERSION,
  CalculatorStorageBackupError,
  readCalculatorV3Backup,
  planCalculatorV3Rollback, planCalculatorV4Rollback,
  verifyCalculatorV3BackupRestore,
  assertCalculatorV3BackupStillCurrent,
  assertCalculatorV3BackupMatchesTransaction,
} = await import('../src/utils/calculatorSchemeIdentityBackup.ts')
const {
  META_SCHEME_IDENTITY,
  CALCULATOR_SCHEME_IDENTITY_VERSION,
  isLocalSchemeIdentityId,
  openCalculatorStorageForSchemeIdentityUpgrade,
} = await import('../src/utils/calculatorSchemeIdentityMigration.ts')
const { schemeKey } = await import('../src/utils/damageCalcHistory.ts')
const { buildSchemeListEntry } = await import('../src/utils/calculatorStorage.ts')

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
  const name = `zzz-hp-scheme-identity-backup-${++dbSeq}`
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

function openExisting(factory, name) {
  return new Promise((resolve, reject) => {
    const request = factory.open(name)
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

const DEEP_FOLDER = '/队/深'
const idHealthy = schemeKey(DEEP_FOLDER, '健康A')
const idBad = schemeKey('', '坏B')

const healthyRecord = {
  id: idHealthy,
  revision: 3,
  entry: entry({
    name: '健康A', folder: DEEP_FOLDER, body: 'A-original',
    savedAt: 1000, order: 2, origin: 'preset', sharedPresetId: 'schv1-abc',
  }),
}
const badRecord = { id: idBad, name: '坏B', savedAt: 3000, folder: '', broken: true }
const existingQuarantineRecord = {
  id: 'oldq1',
  sourceKey: 'legacy-import',
  source: 'storage',
  name: '旧隔离',
  reason: 'invalid-record',
  raw: { id: 'legacy-import', name: '旧隔离' },
  dependencies: { referencedSkillIds: [], referencedGroupIds: [], customSkills: [], skillGroups: [] },
}
const draftBodyRecord = {
  part: 'body',
  body: { loadedSchemeId: idHealthy, teamSlots: [teamSlot('a')], activeSlot: 1 },
}
const draftSlotsRecord = {
  part: 'slots',
  present: true,
  slots: [{ prepared: [{ id: 'p-1', skillId: 'skill-1' }], flow: [{ id: 'f-flow' }] }],
}
const draftMetaRecord = { part: 'meta', savedAt: 555, revision: 7 }
const customSkillRecord = { id: 'custom-skill-1', name: '自建招式', damageType: 'normal', agentId: '', category: 'attack', level: 1 }
const customGroupRecord = { id: 'custom-group-1', name: '自建组', members: [{ skillId: 'custom-skill-1', order: 0, count: 1 }] }

function buildSeeds() {
  return {
    schemes: [healthyRecord, badRecord],
    schemeList: [
      { id: idHealthy, name: '健康A', folder: DEEP_FOLDER, order: 2, savedAt: 1000, teamSlots: [teamSlot('a')], stats: { charN: 1, skillN: 0 }, revision: 3 },
    ],
    schemeQuarantine: [existingQuarantineRecord],
    schemeQuarantineList: [existingQuarantineRecord],
    directories: [
      { path: '', createdAt: 0, order: 0, revision: 2 },
      { path: DEEP_FOLDER, createdAt: 900, order: 0, revision: 2 },
    ],
    draft: [draftBodyRecord, draftSlotsRecord, draftMetaRecord],
    meta: [
      { key: 'storeRevision', value: 9 },
      { key: 'customCatalogRevision', value: 2 },
      { key: 'currentSchemeId', value: idHealthy },
      { key: 'migration', completed: true, completedAt: 1 },
    ],
    customSkills: [customSkillRecord],
    customGroups: [customGroupRecord],
  }
}

const EXPECTED_TOTAL_RECORDS = 16

async function openSeededV3() {
  const factory = new IDBFactory()
  const db = await openV3Database(factory)
  await seedStores(db, buildSeeds())
  return { factory, db }
}

console.log('[1] 完整只读备份：全部仓库、坏 B 原文、隔离、草稿/目录、自建内容、meta 与摘要稳定')
{
  const { db } = await openSeededV3()
  const backup = await readCalculatorV3Backup(db, { now: () => 120000 })
  const storeByName = (name) => backup.stores.find((store) => store.name === name)
  const recs = (name) => storeByName(name)?.records ?? []
  check('格式版本标记', backup.formatVersion === CALCULATOR_STORAGE_BACKUP_FORMAT_VERSION)
  check('数据库结构版本记录为 v3', backup.databaseVersion === 3, `version=${backup.databaseVersion}`)
  check('捕获时间来自注入时钟', backup.capturedAt === 120000)
  check('覆盖全部 9 个仓库', backup.stores.length === 9
    && Object.keys(STORE_SCHEMA).every((name) => Boolean(storeByName(name))))
  check('总记录数正确', backup.totalRecords === EXPECTED_TOTAL_RECORDS, `total=${backup.totalRecords}`)

  const schemes = recs('schemes')
  const bad = schemes.find((record) => record.id === idBad)
  check('坏 B 原文逐字段保留（含损坏标记）', Boolean(bad) && bad.broken === true
    && bad.name === '坏B' && bad.savedAt === 3000)
  const healthy = schemes.find((record) => record.id === idHealthy)
  check('健康方案正文保留', Boolean(healthy)
    && healthy.entry.panelState.enemyInput.bossName === 'A-original' && healthy.revision === 3)

  check('隔离原件保留 raw 与原因', recs('schemeQuarantine').some((record) => record.id === 'oldq1'
    && record.reason === 'invalid-record' && record.raw.id === 'legacy-import'))
  check('隔离摘要单独保存', recs('schemeQuarantineList').some((record) => record.id === 'oldq1'))

  const dirs = recs('directories')
  check('目录含根与深目录', dirs.some((record) => record.path === '')
    && dirs.some((record) => record.path === DEEP_FOLDER && record.createdAt === 900))

  const draft = recs('draft')
  const draftBody = draft.find((record) => record.part === 'body')
  const draftSlots = draft.find((record) => record.part === 'slots')
  const draftMeta = draft.find((record) => record.part === 'meta')
  check('草稿来源、分片、版本保留', draftBody.body.loadedSchemeId === idHealthy
    && draftSlots.present === true && draftMeta.revision === 7)
  check('从草稿分片读出 draftRevision', backup.draftRevision === 7)

  const meta = recs('meta')
  check('meta 整库版本、当前项、迁移标记、自建版本保留',
    meta.find((record) => record.key === 'storeRevision').value === 9
    && meta.find((record) => record.key === 'currentSchemeId').value === idHealthy
    && meta.find((record) => record.key === 'migration').completed === true
    && meta.find((record) => record.key === 'customCatalogRevision').value === 2)
  check('从 meta 读出 storeRevision', backup.storeRevision === 9)

  check('自建招式与自建组保留', recs('customSkills').some((record) => record.id === 'custom-skill-1')
    && recs('customGroups').some((record) => record.id === 'custom-group-1' && record.members[0]?.skillId === 'custom-skill-1'))

  const again = await readCalculatorV3Backup(db)
  check('连续两次备份摘要一致', again.digest === backup.digest)
  const liveAfter = await readAll(db, 'schemes')
  check('备份只读不改原库', liveAfter.length === 2 && liveAfter.some((record) => record.id === idBad))
  db.close()
}

console.log('\n[2] 隔离 v3 恢复验证：写后逐仓库摘要一致，隔离库确实写入，结束删除')
{
  const { factory, db } = await openSeededV3()
  const backup = await readCalculatorV3Backup(db)
  const kept = await verifyCalculatorV3BackupRestore(backup, {
    factory, keepDatabase: true, databaseName: 'zzz-hp-scheme-identity-backup-verify-keep',
  })
  check('恢复成功且逐仓库摘要一致', kept.restored === true && kept.matched === true
    && kept.perStore.every((store) => store.matched), `failure=${kept.failure?.message ?? '无'}`)
  check('隔离库名与源库不同', kept.isolatedDatabaseName !== db.name)
  check('恢复条数与源一致', kept.totalRecordsRestored === backup.totalRecords
    && kept.totalRecordsExpected === EXPECTED_TOTAL_RECORDS)
  check('保留时未删除库', kept.databaseDeleted === false)
  const inspect = await openExisting(factory, kept.isolatedDatabaseName)
  const isoSchemes = await readAll(inspect, 'schemes')
  check('隔离库里确有数据（含坏 B 原文）', isoSchemes.length === 2
    && isoSchemes.some((record) => record.id === idBad))
  const isoMeta = await readAll(inspect, 'meta')
  check('隔离库 meta 版本一致', isoMeta.find((record) => record.key === 'storeRevision').value === 9)
  inspect.close()
  await new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(kept.isolatedDatabaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })

  const del = await verifyCalculatorV3BackupRestore(backup, {
    factory, databaseName: 'zzz-hp-scheme-identity-backup-verify-del',
  })
  check('默认验证后删除隔离库', del.matched === true && del.databaseDeleted === true)
  check('源库全程未被改动', (await readAll(db, 'schemes')).length === 2)
  db.close()
}

console.log('\n[3] 失败演练：提交前注入失败，整事务中止、无部分恢复')
{
  const { factory, db } = await openSeededV3()
  const backup = await readCalculatorV3Backup(db)
  const injected = await verifyCalculatorV3BackupRestore(backup, {
    factory,
    databaseName: 'zzz-hp-scheme-identity-backup-verify-fail',
    beforeCommit: () => { throw new Error('注入的恢复写入故障') },
  })
  check('注入失败后恢复未完成', injected.restored === false && injected.matched === false)
  check('失败信息被捕获', injected.failure?.message.includes('注入的恢复写入故障') === true)
  check('中止后隔离库无任何残留', injected.partialDataPresent === false
    && injected.totalRecordsRestored === 0)
  check('失败时也已清理隔离库', injected.databaseDeleted === true)

  const injectedKeep = await verifyCalculatorV3BackupRestore(backup, {
    factory,
    keepDatabase: true,
    databaseName: 'zzz-hp-scheme-identity-backup-verify-fail-keep',
    beforeCommit: () => { throw new Error('再次注入') },
  })
  const inspect = await openExisting(factory, injectedKeep.isolatedDatabaseName)
  const leftoverSchemes = await readAll(inspect, 'schemes')
  const leftoverDraft = await readAll(inspect, 'draft')
  const leftoverMeta = await readAll(inspect, 'meta')
  check('逐仓库回读确认无半份写入', leftoverSchemes.length === 0
    && leftoverDraft.length === 0 && leftoverMeta.length === 0)
  inspect.close()
  await new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(injectedKeep.isolatedDatabaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
  check('源库在失败演练后完好', (await readAll(db, 'schemes')).length === 2)
  db.close()
}

console.log('\n[4] 备份与升级写锁内快照校验：漂移检测、草稿单独保存也拦截、备份是迁移前快照')
{
  const { db } = await openSeededV3()
  const backup = await readCalculatorV3Backup(db)
  const clean = await assertCalculatorV3BackupStillCurrent(db, backup)
  check('备份后立即校验一致', clean.consistent === true && clean.changedStores.length === 0)
  check('整库与草稿版本均匹配', clean.storeRevision.matched === true
    && clean.draftRevision.matched === true)

  await new Promise((resolve, reject) => {
    const tx = db.transaction(['draft'], 'readwrite')
    tx.objectStore('draft').put({ part: 'meta', savedAt: 556, revision: 8 })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  const draftDrift = await assertCalculatorV3BackupStillCurrent(db, backup)
  check('草稿单独保存即判为漂移', draftDrift.consistent === false
    && draftDrift.changedStores.includes('draft'))
  check('草稿漂移时 draftRevision 不一致', draftDrift.draftRevision.matched === false
    && draftDrift.draftRevision.actual === 8)
  check('草稿漂移不改整库版本', draftDrift.storeRevision.matched === true)

  const backup2 = await readCalculatorV3Backup(db)
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['schemes'], 'readwrite')
    tx.objectStore('schemes').put({ id: 's:/临时', revision: 1, entry: entry({ name: '临时', body: 'X' }) })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  const schemeDrift = await assertCalculatorV3BackupStillCurrent(db, backup2)
  check('方案写入被检测', schemeDrift.consistent === false
    && schemeDrift.changedStores.includes('schemes'))
  db.close()
}

{
  const backupModule = await import('../src/utils/calculatorSchemeIdentityBackup.ts')
  check('已移除确认→写入竞态的拼装升级入口',
    typeof backupModule.applyCalculatorSchemeIdentityUpgradeWithBackup !== 'function')

  const { factory, db } = await openSeededV3()
  const backup = await readCalculatorV3Backup(db)
  const databaseName = backup.databaseName
  const backupSchemes = backup.stores.find((store) => store.name === 'schemes').records
  check('备份保存的是迁移前路径键（非本机 UUID）', backupSchemes.some((record) => record.id === idHealthy)
    && backupSchemes.some((record) => record.id === idBad)
    && !backupSchemes.some((record) => isLocalSchemeIdentityId(record.id)))
  check('迁移前备份不含迁移元数据', backup.stores.find((store) => store.name === 'meta')
    .records.every((record) => record.key !== META_SCHEME_IDENTITY))
  db.close()

  const opened = await openCalculatorStorageForSchemeIdentityUpgrade(factory, databaseName, {
    now: () => 5000,
    verifySnapshotInWriteTransaction: (tx) => assertCalculatorV3BackupMatchesTransaction(tx, backup),
  })
  check('通过写锁内快照校验后完成真实 versionchange 升级',
    opened.database.version === 7 && opened.previousVersion === 3
    && opened.upgrade?.migrated === true && opened.upgrade.alreadyUpgraded === false)
  const liveSchemes = await readAll(opened.database, 'schemes')
  check('升级后原库换成本机 UUID', liveSchemes.every((record) => isLocalSchemeIdentityId(record.id)))
  const liveMeta = await readAll(opened.database, 'meta')
  check('升级后写入迁移元数据', liveMeta.some((record) => record.key === META_SCHEME_IDENTITY
    && record.version === CALCULATOR_SCHEME_IDENTITY_VERSION))
  check('升级后默认项指向本机 UUID', isLocalSchemeIdentityId(
    liveMeta.find((record) => record.key === 'currentSchemeId').value))

  const second = await openCalculatorStorageForSchemeIdentityUpgrade(factory, databaseName)
  check('再次受控打开只读、不重复升级', second.upgrade === null && second.database.version === 7)
  second.database.close()
  opened.database.close()
}
console.log('\n[5] 连接关闭与事务边界')
{
  const { db } = await openSeededV3()
  db.close()
  let caught = null
  try {
    await readCalculatorV3Backup(db)
  } catch (error) {
    caught = error
  }
  check('关闭连接后备份抛备份错误而非静默空备份',
    caught instanceof CalculatorStorageBackupError, caught?.message ?? '未抛错')
}

console.log('\n[6] 从最新 v4 快照恢复至隔离 v3，保留升级后修改')
{
  const { factory, db } = await openSeededV3()
  const databaseName = db.name
  const preUpgradeBackup = await readCalculatorV3Backup(db)
  db.close()
  const opened = await openCalculatorStorageForSchemeIdentityUpgrade(factory, databaseName)
  const liveDb = opened.database
  const newSchemeId = '33333333-3333-4333-8333-333333333333'
  const newEntry = { ...entry({ name: '升级后新建', folder: '/队伍', body: 'post-upgrade' }), id: newSchemeId }
  const originalByUuid = (await readAll(liveDb, 'schemes'))[0]
  const changedEntry = { ...originalByUuid.entry, folder: '/队伍', name: '升级后改名' }
  const { encodeBody, encodeList } = await import('../src/utils/calculatorDirectory.ts')
  const location = { parentId: crypto.randomUUID(), locationRevision: 22 }
  await new Promise((resolve, reject) => {
    const tx = liveDb.transaction(['schemes', 'schemeList', 'draft', 'meta', 'directories', 'customSkills', 'customGroups'], 'readwrite')
    for (const [entry, revision] of [[newEntry, 1], [changedEntry, 4]]) {
      tx.objectStore('schemes').put(encodeBody({ id: entry.id, revision, entry }, location))
      tx.objectStore('schemeList').put(encodeList(buildSchemeListEntry(entry, revision), location))
    }
    tx.objectStore('meta').put({ key: 'currentSchemeId', value: newSchemeId })
    tx.objectStore('meta').put({ key: 'storeRevision', value: 22 })
    tx.objectStore('directories').put({ id: location.parentId, parentId: 'root', name: '队伍',
      createdAt: 1, order: 3, locationRevision: 22, membersRevision: 22 })
    tx.objectStore('customSkills').put({ ...customSkillRecord, name: '新版改过的招式' })
    tx.objectStore('customGroups').put({ ...customGroupRecord, name: '新版改过的分组' })
    tx.objectStore('draft').put({ part: 'body', body: { loadedSchemeId: newSchemeId, label: 'latest-draft' } })
    tx.objectStore('draft').put({ part: 'meta', savedAt: 9000, revision: 42 })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  const postUpgradeBackup = planCalculatorV4Rollback(await readCalculatorV3Backup(liveDb))
  check('最新 v7 转独立物理 v4 逐仓校验', postUpgradeBackup.databaseVersion === 4 &&
    (await verifyCalculatorV3BackupRestore(postUpgradeBackup, { factory })).matched)
  check('升级后新内容存在于当前库与升级后备份',
    postUpgradeBackup.stores.find((store) => store.name === 'schemes')
      .records.some((record) => record.id === newSchemeId))
  check('升级前备份不含升级后新内容', preUpgradeBackup.stores.find((store) => store.name === 'schemes')
    .records.every((record) => record.id !== newSchemeId))

  const restoredOld = await verifyCalculatorV3BackupRestore(preUpgradeBackup, {
    factory, keepDatabase: true, databaseName: 'zzz-hp-scheme-identity-backup-revert-old',
  })
  const inspect = await openExisting(factory, restoredOld.isolatedDatabaseName)
  const restoredSchemes = await readAll(inspect, 'schemes')
  check('重新导入升级前旧快照只得到旧状态、不含新内容',
    restoredSchemes.every((record) => record.id !== newSchemeId)
    && restoredSchemes.some((record) => record.id === idHealthy))
  inspect.close()
  await new Promise((resolve) => {
    const request = factory.deleteDatabase(restoredOld.isolatedDatabaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => resolve()
  })
  const liveAfter = await readAll(liveDb, 'schemes')
  check('当前库仍保留升级后新内容（可由升级后备份取回）',
    liveAfter.some((record) => record.id === newSchemeId))
  const rollback = planCalculatorV3Rollback(postUpgradeBackup)
  const path = schemeKey(newEntry.folder, newEntry.name)
  check('新方案按最新目录和名称映射到 v3 路径键', rollback.schemePaths.get(newSchemeId) === path)
  check('完整隔离恢复逐仓库比对通过', (await verifyCalculatorV3BackupRestore(rollback.backup, { factory })).matched)
  const byName = (name) => rollback.backup.stores.find((store) => store.name === name).records
  check('新方案正文保留，仅替换 ID', isDeepStrictEqual(byName('schemes').find((row) => row.id === path)?.entry, { ...newEntry, id: path }))
  check('列表和默认项对应新路径键', byName('schemeList').some((row) => row.id === path)
    && byName('meta').find((row) => row.key === 'currentSchemeId')?.value === path)
  check('最新草稿正文、来源和版本保留', byName('draft').find((row) => row.part === 'body')?.body.label === 'latest-draft'
    && byName('draft').find((row) => row.part === 'body')?.body.loadedSchemeId === path
    && rollback.backup.draftRevision === 42)
  check('旧方案迁到最新目录和名称，原来的位置不被重建',
    rollback.schemePaths.get(originalByUuid.id) === schemeKey('/队伍', '升级后改名')
    && !byName('schemes').some((row) => row.id === idHealthy)
    && byName('directories').some((row) => row.path === '/队伍' && row.revision === 22))
  check('保留新版修改的依赖和原来的隔离证据',
    byName('customSkills').some((row) => row.name === '新版改过的招式')
    && byName('customGroups').some((row) => row.name === '新版改过的分组')
    && byName('schemeQuarantine').some((row) => row.raw?.broken === true))
  const conflicting = structuredClone(postUpgradeBackup)
  const conflictId = '44444444-4444-4444-8444-444444444444'
  conflicting.stores.find((store) => store.name === 'schemes').records.push({
    id: conflictId, revision: 2, entry: { ...newEntry, id: conflictId },
  })
  let refusedCollision = false
  try {
    planCalculatorV3Rollback(conflicting)
  } catch (error) {
    refusedCollision = error instanceof CalculatorStorageBackupError && error.message.includes(path)
  }
  check('v3 无法表达同位置两份方案时拒绝回退，不丢条目', refusedCollision)
  const dangling = structuredClone(postUpgradeBackup)
  dangling.stores.find((store) => store.name === 'draft').records.find((row) => row.part === 'body')
    .body.loadedSchemeId = conflictId
  const danglingPlan = planCalculatorV3Rollback(dangling)
  check('悬空来源保留证据，不拿别的方案补位',
    danglingPlan.unresolvedReferences.some((ref) => ref.field === 'draft' && ref.id === conflictId)
    && danglingPlan.backup.stores.find((store) => store.name === 'draft').records.find((row) => row.part === 'body')
      .body.loadedSchemeId === ''
    && dangling.stores.find((store) => store.name === 'draft').records.find((row) => row.part === 'body')
      .body.loadedSchemeId === conflictId)
  check('回退未改动源 v7 库', liveDb.version === 7 && (await readAll(liveDb, 'schemes')).some((row) => row.id === newSchemeId))
  liveDb.close()
}
console.log(`\n结果：${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
