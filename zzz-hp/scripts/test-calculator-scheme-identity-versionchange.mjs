import { DirectoryTree } from '../src/utils/calculatorDirectory.ts'
/**
 * 单元四专项：真实 IndexedDB（fake-indexeddb）versionchange 原子 v3→v5 升级入口
 *
 * 覆盖：
 * 1. 受控入口真的 factory.open(name, 5)，在单个 versionchange 事务内完成转换与校验；
 * 2. 失败注入后物理版本与正文一起回退到 v3（factory.open(name, 3) 可回读），解除故障可重试；
 * 3. 旧连接阻塞报告 pending/blocked，不误报为空库；重复请求不重复转换；
 * 4. 备份之后、升级之前的新写入不会被默认吞掉：基于备份的写锁内校验不匹配即中止；
 * 5. A/C 正常、坏 B 隔离、空库升级；
 * 6. 页面使用 v5，共享的 v3 恢复入口仍可独立使用。
 *
 * 仅合成数据库，不触碰真实浏览器存档。运行：npx vite-node scripts/test-calculator-scheme-identity-versionchange.mjs
 */
import { IDBFactory } from 'fake-indexeddb'

const {
  CALCULATOR_SCHEME_IDENTITY_VERSION,
  CALCULATOR_SCHEME_IDENTITY_DATABASE_VERSION,
  META_SCHEME_IDENTITY,
  SchemeIdentityUpgradeError,
  applyCalculatorSchemeIdentityUpgradeInTransaction,
  deterministicSchemeIdentityId,
  isLocalSchemeIdentityId,
  openCalculatorStorageForSchemeIdentityUpgrade,
  CalculatorSchemeIdentityUpgradeCoordinator,
} = await import('../src/utils/calculatorSchemeIdentityMigration.ts')
const {
  readCalculatorV3Backup,
  assertCalculatorV3BackupMatchesTransaction,
} = await import('../src/utils/calculatorSchemeIdentityBackup.ts')
const { createCalculatorStorage, getDefaultCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
const { schemeKey } = await import('../src/utils/damageCalcHistory.ts')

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
  const name = `zzz-hp-scheme-identity-versionchange-${++dbSeq}`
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

function tryOpenVersion(factory, name, version) {
  return new Promise((resolve) => {
    const request = factory.open(name, version)
    request.onsuccess = () => resolve({ ok: true, db: request.result, errorName: null })
    request.onerror = () => resolve({ ok: false, db: null, errorName: request.error?.name ?? 'Error' })
    request.onblocked = () => resolve({ ok: false, db: null, errorName: 'Blocked' })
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

function waitUntil(predicate, label, timeoutMs = 2000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) { resolve(true); return }
      if (Date.now() - start > timeoutMs) { reject(new Error(`等待超时：${label}`)); return }
      setTimeout(tick, 5)
    }
    tick()
  })
}
const DEEP_FOLDER = '/队/深'
const idA = schemeKey(DEEP_FOLDER, '方案A')
const idC = schemeKey('', '方案C')
const idB = schemeKey('', '坏B')
const idExistingQuarantine = 'oldq1'

function buildSeeds() {
  return {
    schemes: [
      {
        id: idA, revision: 3,
        entry: entry({
          name: '方案A', folder: DEEP_FOLDER, body: 'A-original',
          savedAt: 1000, order: 2, origin: 'preset', sharedPresetId: 'schv1-abc',
        }),
      },
      {
        id: idC, revision: 5,
        entry: entry({ name: '方案C', folder: '', body: 'C-original', savedAt: 2000, order: 0 }),
      },
      { id: idB, revision: 1, entry: { id: idB, name: '坏B', savedAt: 3000, folder: '' } },
    ],
    schemeList: [
      { id: idA, name: '方案A', folder: DEEP_FOLDER, order: 2, savedAt: 1000, teamSlots: [teamSlot('a')], stats: { charN: 1, skillN: 0 }, revision: 3 },
      { id: idC, name: '方案C', folder: '', order: 0, savedAt: 2000, teamSlots: [teamSlot('a')], stats: { charN: 1, skillN: 0 }, revision: 5 },
      { id: idB, name: '坏B', folder: '', order: 0, savedAt: 3000, teamSlots: [], stats: { charN: 0, skillN: 0 }, revision: 1 },
    ],
    schemeQuarantine: [{
      id: idExistingQuarantine,
      sourceKey: 'legacy-import',
      source: 'storage',
      name: '旧隔离',
      reason: 'invalid-record',
      raw: { id: 'legacy-import' },
      dependencies: { referencedSkillIds: [], referencedGroupIds: [], customSkills: [], skillGroups: [] },
    }],
    schemeQuarantineList: [{
      id: idExistingQuarantine,
      sourceKey: 'legacy-import',
      source: 'storage',
      name: '旧隔离',
      reason: 'invalid-record',
    }],
    directories: [
      { path: '', createdAt: 0, order: 0, revision: 2 },
      { path: DEEP_FOLDER, createdAt: 900, order: 0, revision: 2 },
    ],
    draft: [
      { part: 'body', body: { loadedSchemeId: idA, teamSlots: [teamSlot('a')], activeSlot: 1 } },
      { part: 'slots', present: true, slots: [{ prepared: [{ id: 'p-1', skillId: 'skill-1' }], flow: [{ id: 'f-flow' }] }] },
      { part: 'meta', savedAt: 555, revision: 7 },
    ],
    meta: [
      { key: 'storeRevision', value: 9 },
      { key: 'customCatalogRevision', value: 2 },
      { key: 'currentSchemeId', value: idC },
      { key: 'migration', completed: true, completedAt: 1 },
    ],
    customSkills: [],
    customGroups: [],
  }
}

async function openSeededV3() {
  const factory = new IDBFactory()
  const db = await openV3Database(factory)
  await seedStores(db, buildSeeds())
  return { factory, db, name: db.name }
}
console.log('[1] 页面使用 v5，仍可单独检查 v3 旧库')
{
  check('共享和新建存储均只有稳定身份写入入口',
    [getDefaultCalculatorStorage(), createCalculatorStorage()].every(s =>
      typeof s.createSchemeV4 === 'function' && !('saveScheme' in s)))
  check('受控入口目标物理版本为 v5',
    CALCULATOR_SCHEME_IDENTITY_DATABASE_VERSION === 5)
  check('调用者事务核心与受控打开入口已导出',
    typeof applyCalculatorSchemeIdentityUpgradeInTransaction === 'function'
    && typeof openCalculatorStorageForSchemeIdentityUpgrade === 'function'
    && typeof CalculatorSchemeIdentityUpgradeCoordinator === 'function')
}

console.log('\n[2] 真实 factory.open(name, 5) 单次 versionchange 完成 v3→v5，A/C 正常、坏 B 隔离')
{
  const { factory, db, name } = await openSeededV3()
  const backup = await readCalculatorV3Backup(db)
  db.close()

  const opened = await openCalculatorStorageForSchemeIdentityUpgrade(factory, name, {
    now: () => 5000,
    verifySnapshotInWriteTransaction: (tx) => assertCalculatorV3BackupMatchesTransaction(tx, backup),
  })
  check('物理版本与升级前版本正确',
    opened.database.version === 5 && opened.previousVersion === 3)
  check('转换计划成功提交', opened.upgrade?.migrated === true
    && opened.upgrade.alreadyUpgraded === false && opened.upgrade.schemeCount === 2)

  const schemes = await readAll(opened.database, 'schemes')
  const byOldA = schemes.find((record) => record.id === deterministicSchemeIdentityId(idA))
  const byOldC = schemes.find((record) => record.id === deterministicSchemeIdentityId(idC))
  check('A/C 均改成确定的本机 UUID 且正文保留',
    schemes.length === 2
    && byOldA?.entry.panelState.enemyInput.bossName === 'A-original'
    && !('folder' in byOldA.entry) && new DirectoryTree(await readAll(opened.database, 'directories')).path(byOldA.parentId) === DEEP_FOLDER
    && byOldA?.entry.origin === 'preset'
    && byOldC?.entry.panelState.enemyInput.bossName === 'C-original')
  check('schemes 中不再保留旧路径键或坏 B',
    schemes.every((record) => isLocalSchemeIdentityId(record.id))
    && schemes.every((record) => record.id !== idA && record.id !== idC && record.id !== idB))

  const list = await readAll(opened.database, 'schemeList')
  check('列表投影与新身份一致',
    list.length === 2
    && list.some((record) => record.id === byOldA.id && record.name === '方案A')
    && list.some((record) => record.id === byOldC.id && record.name === '方案C'))

  const quarantine = await readAll(opened.database, 'schemeQuarantine')
  check('坏 B 原文进入隔离且保留既有隔离记录',
    quarantine.length === 2
    && quarantine.some((record) => record.id === idExistingQuarantine)
    && quarantine.some((record) => record.sourceKey === idB
      && record.raw?.entry?.name === '坏B'))

  const draft = await readAll(opened.database, 'draft')
  const draftBody = draft.find((record) => record.part === 'body')
  check('草稿来源使用同一张映射',
    draftBody?.body.loadedSchemeId === byOldA.id
    && draft.find((record) => record.part === 'meta')?.revision === 7)
  const meta = await readAll(opened.database, 'meta')
  const identityMeta = meta.find((record) => record.key === META_SCHEME_IDENTITY)
  check('默认项转换与身份升级元数据落盘',
    meta.find((record) => record.key === 'currentSchemeId')?.value === byOldC.id
    && identityMeta?.version === CALCULATOR_SCHEME_IDENTITY_VERSION
    && identityMeta?.legacySchemeCount === 2
    && meta.find((record) => record.key === 'storeRevision')?.value === 10)

  opened.database.close()
  const rawV5 = await tryOpenVersion(factory, name, 5)
  check('升级后可 factory.open(name, 5) 直接打开',
    rawV5.ok === true && rawV5.db.version === 5)
  rawV5.db?.close()
  const rawV3 = await tryOpenVersion(factory, name, 3)
  check('升级成功后旧版 v3 连接被版本拒绝（物理版本确已提交为 5）',
    rawV3.ok === false && rawV3.errorName === 'VersionError',
    `error=${rawV3.errorName}`)
  const directAgain = await openCalculatorStorageForSchemeIdentityUpgrade(factory, name)
  check('已是 v5 时受控入口只打开、不重复转换',
    directAgain.database.version === 5 && directAgain.upgrade === null)
  directAgain.database.close()
}
console.log('\n[3] 失败注入：物理版本与正文原子回到 v3，解除故障后可重试')
{
  const { factory, db, name } = await openSeededV3()
  db.close()
  let caught = null
  try {
    await openCalculatorStorageForSchemeIdentityUpgrade(factory, name, {
      now: () => 6000,
      beforeCommit: () => { throw new Error('注入的提交前故障') },
    })
  } catch (error) {
    caught = error
  }
  check('失败以 SchemeIdentityUpgradeError 抛给调用方',
    caught instanceof SchemeIdentityUpgradeError, caught?.message ?? '未抛错')

  const reopenedV3 = await tryOpenVersion(factory, name, 3)
  check('失败后物理版本仍为 v3，可 factory.open(name, 3) 回读',
    reopenedV3.ok === true && reopenedV3.db.version === 3,
    reopenedV3.ok ? `version=${reopenedV3.db.version}` : `error=${reopenedV3.errorName}`)
  const schemesAfter = await readAll(reopenedV3.db, 'schemes')
  const metaAfter = await readAll(reopenedV3.db, 'meta')
  const draftAfter = await readAll(reopenedV3.db, 'draft')
  check('正文、列表、草稿、隔离保持原路径键，没有半份转换',
    schemesAfter.length === 3
    && schemesAfter.some((record) => record.id === idA)
    && schemesAfter.some((record) => record.id === idC)
    && schemesAfter.some((record) => record.id === idB)
    && metaAfter.every((record) => record.key !== META_SCHEME_IDENTITY)
    && draftAfter.find((record) => record.part === 'body')?.body.loadedSchemeId === idA)
  reopenedV3.db.close()

  const retried = await openCalculatorStorageForSchemeIdentityUpgrade(factory, name, {
    now: () => 7000,
  })
  check('解除故障后重试一次成功',
    retried.database.version === 5 && retried.upgrade?.migrated === true)
  const retriedSchemes = await readAll(retried.database, 'schemes')
  check('重试后的结果只转换一次且全部是本机身份',
    retriedSchemes.length === 2
    && retriedSchemes.every((record) => isLocalSchemeIdentityId(record.id))
    && retriedSchemes.some((record) => record.id === deterministicSchemeIdentityId(idA))
    && retriedSchemes.some((record) => record.id === deterministicSchemeIdentityId(idC)))
  retried.database.close()
}

console.log('\n[4] 旧连接阻塞：保持 pending/blocked，不误报空库；重复请求去重')
{
  const { factory, db: oldDb, name } = await openSeededV3()
  let blockedCount = 0
  let nowCalls = 0
  const stateEvents = []
  const coordinator = new CalculatorSchemeIdentityUpgradeCoordinator({
    factory,
    databaseName: name,
    now: () => { nowCalls += 1; return 8000 },
    onBlocked: () => { blockedCount += 1 },
    onStateChange: (state) => stateEvents.push(state),
  })
  let settled = false
  const first = coordinator.requestUpgrade()
  first.then(() => { settled = true }, () => { settled = true })
  check('请求发出即进入 pending 且可观察', coordinator.state === 'pending'
    && coordinator.isPending && coordinator.pending === first)

  await waitUntil(() => coordinator.state === 'blocked', 'blocked')
  check('旧连接占用时报告 blocked 且请求保持等待、不解析为空库',
    coordinator.state === 'blocked' && coordinator.isPending && !settled
    && blockedCount > 0 && oldDb.version === 3,
    `state=${coordinator.state} blockedCount=${blockedCount}`)

  const second = coordinator.requestUpgrade()
  check('阻塞期间重复请求返回同一 Promise（去重，不重复开库）',
    second === first && coordinator.state === 'blocked')

  oldDb.close()
  const opened = await first
  check('释放旧连接后升级继续并完成一次转换',
    opened.database.version === 5 && opened.upgrade?.migrated === true
    && coordinator.state === 'completed')
  check('整个过程只执行一次转换', nowCalls === 1 && opened.upgrade.upgradedAt === 8000,
    `nowCalls=${nowCalls}`)
  const schemes = await readAll(opened.database, 'schemes')
  check('阻塞解除后的升级结果包含 A/C 本机身份',
    schemes.length === 2 && schemes.some((record) => record.id === deterministicSchemeIdentityId(idA)))
  opened.database.close()

  const again = await coordinator.requestUpgrade()
  check('完成后再次请求只打开 v5，不进行第二次转换',
    again.database.version === 5 && again.upgrade === null && nowCalls === 1)
  again.database.close()
  check('状态序列包含 pending → blocked → completed',
    stateEvents.includes('pending') && stateEvents.includes('blocked')
    && stateEvents.includes('completed'), stateEvents.join('→'))
}
console.log('\n[5] 备份之后、升级之前的新写入：基于备份升级须在写锁内校验，不默认吞掉')
{
  const { factory, db, name } = await openSeededV3()
  const backup = await readCalculatorV3Backup(db)
  const idD = schemeKey('', '后写D')
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['schemes', 'meta'], 'readwrite')
    tx.objectStore('schemes').put({
      id: idD, revision: 1,
      entry: entry({ name: '后写D', folder: '', body: 'D-after-backup', savedAt: 4000, order: 5 }),
    })
    tx.objectStore('meta').put({ key: 'storeRevision', value: 10 })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  db.close()

  let caught = null
  try {
    await openCalculatorStorageForSchemeIdentityUpgrade(factory, name, {
      verifySnapshotInWriteTransaction: (tx) => assertCalculatorV3BackupMatchesTransaction(tx, backup),
    })
  } catch (error) {
    caught = error
  }
  check('快照不匹配时升级被拒绝并报错',
    caught instanceof SchemeIdentityUpgradeError
    && caught.message.includes('不一致'), caught?.message ?? '未抛错')

  const stillV3 = await tryOpenVersion(factory, name, 3)
  check('拒绝后物理版本仍为 v3',
    stillV3.ok === true && stillV3.db.version === 3)
  const v3Schemes = await readAll(stillV3.db, 'schemes')
  const v3Meta = await readAll(stillV3.db, 'meta')
  check('备份后写入的 D 未被吞掉，原库仍保留 A/C/坏 B/D',
    v3Schemes.length === 4
    && v3Schemes.some((record) => record.id === idD && record.entry.panelState.enemyInput.bossName === 'D-after-backup')
    && v3Schemes.some((record) => record.id === idA)
    && v3Meta.find((record) => record.key === 'storeRevision')?.value === 10
    && v3Meta.every((record) => record.key !== META_SCHEME_IDENTITY))
  stillV3.db.close()

  const upgraded = await openCalculatorStorageForSchemeIdentityUpgrade(factory, name)
  check('不基于旧备份升级时，实际库内最新写入 D 一并被转换',
    upgraded.database.version === 5 && upgraded.upgrade?.migrated === true
    && upgraded.upgrade.schemeCount === 3)
  const migratedStates = await readAll(upgraded.database, 'schemes')
  const migratedD = migratedStates.find((record) => record.id === deterministicSchemeIdentityId(idD))
  check('D 转换后正文保留且 A/C 同时存在',
    migratedD?.entry.panelState.enemyInput.bossName === 'D-after-backup'
    && migratedStates.some((record) => record.id === deterministicSchemeIdentityId(idA))
    && migratedStates.some((record) => record.id === deterministicSchemeIdentityId(idC)))
  upgraded.database.close()
}

console.log('\n[6] 空库 v3→v5：没有旧方案也可升级且不报空库错误')
{
  const factory = new IDBFactory()
  const db = await openV3Database(factory)
  const name = db.name
  db.close()
  const opened = await openCalculatorStorageForSchemeIdentityUpgrade(factory, name)
  check('空库升级到 v5 成功',
    opened.database.version === 5 && opened.upgrade?.migrated === true
    && opened.upgrade.schemeCount === 0)
  const schemes = await readAll(opened.database, 'schemes')
  const meta = await readAll(opened.database, 'meta')
  check('空库结果没有方案、写入身份元数据',
    schemes.length === 0
    && meta.some((record) => record.key === META_SCHEME_IDENTITY
      && record.version === CALCULATOR_SCHEME_IDENTITY_VERSION
      && record.legacySchemeCount === 0))
  opened.database.close()
}
console.log(`\n结果：${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
