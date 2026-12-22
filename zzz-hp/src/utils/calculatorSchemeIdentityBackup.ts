import { downgradeSkillFormula } from './legacySkillFormulas'
import { DirectoryTree, decodeBody, decodeList, type CalculatorStorageDirectoryRecord, type StoredBody, type StoredList } from './calculatorDirectory'
/**
 * 计算页本机存档完整只读备份、隔离恢复验证与失败演练（方案身份改造单元三）
 *
 * 职责边界：
 * - 只读：备份与一致性检查只开 `readonly` 事务，不改任何记录；
 * - 完整：按数据库现有全部对象仓库逐条 `getAll`，保留损坏方案原文、隔离原件与摘要、
 *   草稿分片、目录、自建招式/组、meta 原始记录；
 * - 一致快照：所有仓库在同一次 `readonly` 事务内读出，得到同一时点的整库视图；
 * - 隔离恢复：把备份写入一个唯一命名的独立库并在写后逐仓库核对摘要，结束即关闭并删除；
 * - 失败演练：写事务提交前可注入失败，注入后整事务中止、不留半份恢复数据。
 *
 * 与升级的关系（单元四后）：
 * - `readCalculatorV3Backup` 是独立的手动只读备份能力；健康库升级不需要用户确认或备份。
 * - 若升级接口声明「基于某份备份升级」，必须在 versionchange 写事务内、转换写入前用
 *   `assertCalculatorV3BackupMatchesTransaction(tx, backup)` 校验同一快照；该回调通过单元四
 *   `openCalculatorStorageForSchemeIdentityUpgrade` 的 `verifySnapshotInWriteTransaction` 传入。
 * - `assertCalculatorV3BackupStillCurrent` 只是另一次只读诊断，不能充当升级闸门（检查与写入不在
 *   同一把写锁内）；前一单元遗留的「先校验再另开迁移事务」拼装入口已移除。
 *
 * 回退从最新 v4 完整只读备份生成独立的 v3 恢复快照，不覆盖源库。
 * 升级前备份只能还原升级前状态，不能代替新版编辑后的备份。
 *
 * 合成数据、唯一测试库；不触碰真实浏览器存档，不启用 v4，不改 UI / 交换包。
 */

import { isLocalSchemeIdentityId, legacySchemePathKey, META_SCHEME_IDENTITY } from './calculatorSchemeIdentityMigration'
import type { SchemeListEntry, StoredSchemeRecord } from './calculatorStorage'

export const CALCULATOR_STORAGE_BACKUP_FORMAT_VERSION = 1

export class CalculatorStorageBackupError extends Error {
  readonly cause?: unknown

  constructor(message: string, cause?: unknown) {
    super(cause instanceof Error ? `${message}：${cause.name}: ${cause.message}` : message)
    this.name = 'CalculatorStorageBackupError'
    this.cause = cause
  }
}

function requestAsPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(
      request.error ?? new CalculatorStorageBackupError('IndexedDB 请求失败'))
  })
}

function transactionCompletion(tx: IDBTransaction, scope: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new CalculatorStorageBackupError(`${scope}事务失败`))
    tx.onabort = () => reject(tx.error ?? new CalculatorStorageBackupError(`${scope}事务被中止`))
  })
}

/** 稳定 32 位 FNV-1a 散列：只用于一致性与恢复核对，非加密用途 */
function stableDigest(input: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function digestRecords(records: readonly unknown[]): string {
  return `${records.length}:${stableDigest(JSON.stringify(records))}`
}

export interface CalculatorStorageBackupStore {
  name: string
  keyPath: string | string[] | null
  autoIncrement: boolean
  recordCount: number
  records: unknown[]
  digest: string
}

export interface CalculatorStorageBackup {
  formatVersion: number
  databaseName: string
  /** 备份时的数据库结构版本（v3 迁移前应为 3） */
  databaseVersion: number
  capturedAt: number
  /** meta 中的整库版本；缺失时为 null */
  storeRevision: number | null
  /** 草稿 meta 分片的草稿版本；缺失时为 null */
  draftRevision: number | null
  stores: CalculatorStorageBackupStore[]
  totalRecords: number
  digest: string
}

function readStoreRevisionFrom(records: readonly unknown[]): number | null {
  const record = records.find(
    (item) => (item as { key?: unknown } | null)?.key === 'storeRevision',
  ) as { value?: unknown } | undefined
  return typeof record?.value === 'number' ? record.value : null
}

function readDraftRevisionFrom(records: readonly unknown[]): number | null {
  const record = records.find(
    (item) => (item as { part?: unknown } | null)?.part === 'meta',
  ) as { revision?: unknown } | undefined
  return typeof record?.revision === 'number' ? record.revision : null
}

function computeOverallDigest(stores: readonly CalculatorStorageBackupStore[]): string {
  return stableDigest(stores.map((store) => `${store.name}#${store.digest}`).join('|'))
}

export function planCalculatorV4Rollback(source: CalculatorStorageBackup): CalculatorStorageBackup {
  if (![5, 6, 7].includes(source.databaseVersion) || !source.storeRevision || source.digest !== computeOverallDigest(source.stores)) {
    throw new CalculatorStorageBackupError('回退需要有效的 v5、v6 或 v7 完整快照')
  }
  const index = new Map(source.stores.map(store => [store.name, store]))
  for (const name of ['directories','schemeList','schemes','draft','meta','customSkills','customGroups','schemeQuarantine','schemeQuarantineList']) {
    const store = index.get(name)
    if (!store || store.recordCount !== store.records.length || store.digest !== digestRecords(store.records))
      throw new CalculatorStorageBackupError('快照缺失或校验失败：' + name)
  }
  const tree = new DirectoryTree(index.get('directories')!.records as CalculatorStorageDirectoryRecord[])
  const bodies = index.get('schemes')!.records as StoredBody[]
  const list = index.get('schemeList')!.records as StoredList[]
  const rows = new Map(list.map(row => [row.id,row]))
  if (rows.size !== bodies.length || list.length !== bodies.length) throw new CalculatorStorageBackupError('正文和列表条数不符')
  for (const body of bodies) {
    const item = rows.get(body.id)
    if (!item || !tree.paths.has(body.parentId) || item.parentId !== body.parentId ||
        item.locationRevision !== body.locationRevision || item.name !== body.entry.name ||
        item.order !== body.entry.order || item.revision !== body.revision || body.id !== body.entry.id) {
      throw new CalculatorStorageBackupError('无法还原方案：' + body.id)
    }
  }
  const directories = [...tree.nodes.values()].map(node => ({
    path: tree.path(node.id), order: node.order, createdAt: node.createdAt, revision: source.storeRevision,
  })).sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const changed = new Map<string,unknown[]>([['directories', directories],
    ['schemes', bodies.map(row => decodeBody(tree,row))], ['schemeList', list.map(row => decodeList(tree,row))]])
  if (source.databaseVersion >= 6) {
    changed.set('customSkills', index.get('customSkills')!.records.map(downgradeSkillFormula))
  }
  const stores = source.stores.map(store => {
    const records = changed.get(store.name) ?? store.records
    return { ...store, keyPath: store.name === 'directories' ? 'path' : store.keyPath,
      records, recordCount: records.length, digest: digestRecords(records) }
  })
  return { ...source, databaseVersion: 4, stores, digest: computeOverallDigest(stores) }
}

/** 将最新 v4 快照转换为独立 v3 恢复输入。失败不改原库或原快照。 */
export function planCalculatorV3Rollback(source: CalculatorStorageBackup) {
  if (source.databaseVersion !== 4) throw new CalculatorStorageBackupError('回退需要最新 v4 完整备份')
  const storesByName = new Map(source.stores.map((store) => [store.name, store]))
  for (const required of [
    'schemes', 'schemeList', 'directories', 'schemeQuarantine', 'schemeQuarantineList',
    'draft', 'meta', 'customSkills', 'customGroups',
  ]) {
    if (!storesByName.has(required)) throw new CalculatorStorageBackupError(`备份缺少 ${required}`)
  }
  const records = (name: string) => storesByName.get(name)!.records
  const schemePaths = new Map<string, string>()
  const paths = new Set<string>()
  const schemes = records('schemes').map((raw) => {
    const row = raw as StoredSchemeRecord | null
    if (!row || !isLocalSchemeIdentityId(row.id) || row.entry?.id !== row.id
      || typeof row.entry.folder !== 'string' || typeof row.entry.name !== 'string'
      || !row.entry.name.trim() || schemePaths.has(row.id)) {
      throw new CalculatorStorageBackupError('备份内有无法安全转换的方案，原备份保持不变')
    }
    const path = legacySchemePathKey(row.entry.folder, row.entry.name)
    if (paths.has(path)) throw new CalculatorStorageBackupError(`旧版不能容纳同一位置的两份方案：${path}`)
    paths.add(path)
    schemePaths.set(row.id, path)
    return { ...row, id: path, entry: { ...row.entry, id: path } }
  })
  const projected = new Set<string>()
  const list = records('schemeList').map((raw) => {
    const row = raw as SchemeListEntry | null
    const path = row ? schemePaths.get(row.id) : undefined
    if (!row || !path || projected.has(path)) throw new CalculatorStorageBackupError('方案列表与正文不一致')
    projected.add(path)
    return { ...row, id: path }
  })
  if (projected.size !== schemes.length) throw new CalculatorStorageBackupError('方案列表缺少正文条目')
  const unresolvedReferences: { field: 'draft' | 'current'; id: string }[] = []
  const resolveReference = (field: 'draft' | 'current', value: unknown) => {
    if (typeof value !== 'string' || !value) return null
    const path = schemePaths.get(value)
    if (!path) unresolvedReferences.push({ field, id: value })
    return path ?? null
  }
  const draft = records('draft').map((raw) => {
    const row = raw as { part?: string; body?: Record<string, unknown> } | null
    if (row?.part !== 'body' || !row.body || !Object.hasOwn(row.body, 'loadedSchemeId')) return raw
    return { ...row, body: { ...row.body, loadedSchemeId: resolveReference('draft', row.body.loadedSchemeId) ?? '' } }
  })
  const meta = records('meta').flatMap((raw) => {
    const row = raw as { key?: string; value?: unknown } | null
    if (row?.key === META_SCHEME_IDENTITY) return []
    if (row?.key === 'currentSchemeId') return [{ ...row, value: resolveReference('current', row.value) }]
    return [raw]
  })
  const orderById = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  const changes = new Map<string, unknown[]>([
    ['schemes', schemes.sort(orderById)], ['schemeList', list.sort(orderById)],
    ['draft', draft], ['meta', meta],
  ])
  const stores = source.stores.map((store) => {
    const rows = changes.get(store.name)
    return rows ? { ...store, records: rows, recordCount: rows.length, digest: digestRecords(rows) } : store
  })
  const backup: CalculatorStorageBackup = {
    ...source,
    databaseVersion: 3,
    stores,
    totalRecords: stores.reduce((sum, store) => sum + store.recordCount, 0),
    digest: computeOverallDigest(stores),
  }
  return { backup, schemePaths, unresolvedReferences }
}
/**
 * 完整只读备份：在单一 `readonly` 事务内读取数据库现有全部对象仓库。
 * 记录逐条原样保存（含损坏方案原文、隔离原件与摘要、草稿分片、目录、自建内容、meta），
 * 因此是同一时点的整库一致快照。连接已关闭或没有仓库时抛错，不返回残缺备份。
 */
export async function readCalculatorV3Backup(
  database: IDBDatabase,
  options: { now?: () => number } = {},
): Promise<CalculatorStorageBackup> {
  const storeNames = Array.from(database.objectStoreNames)
  if (storeNames.length === 0) {
    throw new CalculatorStorageBackupError('数据库没有可备份的对象仓库')
  }
  let tx: IDBTransaction
  try {
    tx = database.transaction(storeNames, 'readonly')
  } catch (error) {
    throw new CalculatorStorageBackupError('无法开启只读备份事务（连接可能已关闭）', error)
  }
  try {
    const stores: CalculatorStorageBackupStore[] = []
    for (const name of storeNames) {
      const objectStore = tx.objectStore(name)
      const records = (await requestAsPromise(objectStore.getAll())) as unknown[]
      stores.push({
        name,
        keyPath: objectStore.keyPath,
        autoIncrement: objectStore.autoIncrement,
        recordCount: records.length,
        records,
        digest: digestRecords(records),
      })
    }
    const metaStore = stores.find((store) => store.name === 'meta')
    const draftStore = stores.find((store) => store.name === 'draft')
    return {
      formatVersion: CALCULATOR_STORAGE_BACKUP_FORMAT_VERSION,
      databaseName: database.name,
      databaseVersion: database.version,
      capturedAt: (options.now ?? Date.now)(),
      storeRevision: metaStore ? readStoreRevisionFrom(metaStore.records) : null,
      draftRevision: draftStore ? readDraftRevisionFrom(draftStore.records) : null,
      stores,
      totalRecords: stores.reduce((sum, store) => sum + store.recordCount, 0),
      digest: computeOverallDigest(stores),
    }
  } catch (error) {
    throw error instanceof CalculatorStorageBackupError
      ? error
      : new CalculatorStorageBackupError('读取完整备份失败', error)
  }
}

export interface RestoreVerificationPerStore {
  name: string
  expectedCount: number
  actualCount: number
  expectedDigest: string
  actualDigest: string
  matched: boolean
}

export interface RestoreVerificationResult {
  restored: boolean
  matched: boolean
  isolatedDatabaseName: string
  sourceDigest: string
  restoredDigest: string | null
  totalRecordsExpected: number
  totalRecordsRestored: number
  perStore: RestoreVerificationPerStore[]
  failure: { message: string } | null
  /** 失败/中止后隔离库里是否残留任何记录（恒应为 false） */
  partialDataPresent: boolean
  databaseDeleted: boolean
}

export interface RestoreVerificationOptions {
  factory?: IDBFactory
  /** 隔离库名；缺省自动生成唯一名 */
  databaseName?: string
  /** 写入全部安排完、提交前的失败注入点；抛错即中止事务 */
  beforeCommit?: () => void
  /** 是否保留隔离库供人工检查；缺省删除 */
  keepDatabase?: boolean
  now?: () => number
}

let restoreSequence = 0

function openIsolatedDatabase(
  factory: IDBFactory,
  databaseName: string,
  backup: CalculatorStorageBackup,
): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(databaseName, backup.databaseVersion)
    let created = false
    let blocked = false
    const alreadyExists = () => new CalculatorStorageBackupError('恢复只允许写入全新的隔离库')
    request.onupgradeneeded = (event) => {
      if (blocked || event.oldVersion !== 0) {
        request.transaction?.abort()
        reject(alreadyExists())
        return
      }
      const database = request.result
      for (const store of backup.stores) {
        database.createObjectStore(store.name, {
          keyPath: store.keyPath,
          autoIncrement: store.autoIncrement,
        })
      }
      created = true
    }
    request.onsuccess = () => {
      if (!created || blocked) {
        request.result.close()
        reject(alreadyExists())
        return
      }
      resolve(request.result)
    }
    request.onerror = () => reject(
      request.error ?? new CalculatorStorageBackupError('打开隔离数据库失败'))
    request.onblocked = () => {
      blocked = true
      reject(new CalculatorStorageBackupError('隔离数据库被其他连接占用'))
    }
  })
}

function closeDatabase(database: IDBDatabase): void {
  try {
    database.close()
  } catch {
    // 已关闭，忽略
  }
}

function deleteDatabase(factory: IDBFactory, databaseName: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = factory.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(
      request.error ?? new CalculatorStorageBackupError('删除隔离数据库失败'))
    request.onblocked = () => reject(new CalculatorStorageBackupError('隔离数据库被占用，未立即清理'))
  })
}

async function readAllStores(
  database: IDBDatabase,
  storeNames: readonly string[],
): Promise<Record<string, unknown[]>> {
  const tx = database.transaction([...storeNames], 'readonly')
  const result: Record<string, unknown[]> = {}
  for (const name of storeNames) {
    result[name] = (await requestAsPromise(tx.objectStore(name).getAll())) as unknown[]
  }
  return result
}
/**
 * 隔离 v3 恢复验证：把备份写入一个独立命名、与真实存档无关的新库，
 * 写后逐仓库比对条数与摘要，结束即关闭并删除该库。
 * `beforeCommit` 抛错时整事务中止，回读确认隔离库没有任何残留记录，证明「写失败无部分恢复」。
 */
export async function verifyCalculatorV3BackupRestore(
  backup: CalculatorStorageBackup,
  options: RestoreVerificationOptions = {},
): Promise<RestoreVerificationResult> {
  const factory = options.factory ?? globalThis.indexedDB
  if (!factory) {
    throw new CalculatorStorageBackupError('当前环境没有可用的 indexedDB')
  }
  restoreSequence += 1
  const isolatedDatabaseName = options.databaseName
    ?? `zzz-hp-scheme-identity-backup-verify-${options.now?.() ?? Date.now()}-${restoreSequence}-${Math.random().toString(36).slice(2, 8)}`
  if (isolatedDatabaseName === backup.databaseName
    || !isolatedDatabaseName.startsWith('zzz-hp-scheme-identity-backup-')) {
    throw new CalculatorStorageBackupError('恢复目标必须是独立的新隔离库')
  }
  const storeNames = backup.stores.map((store) => store.name)
  const database = await openIsolatedDatabase(factory, isolatedDatabaseName, backup)
  let failure: { message: string } | null = null
  let writeTransaction: IDBTransaction | undefined
  let writeCompletion: Promise<void> | null = null
  try {
    writeTransaction = database.transaction(storeNames, 'readwrite')
    writeCompletion = transactionCompletion(writeTransaction, '恢复写入')
    for (const store of backup.stores) {
      const objectStore = writeTransaction.objectStore(store.name)
      for (const record of store.records) objectStore.put(record)
    }
    options.beforeCommit?.()
    await writeCompletion
  } catch (error) {
    failure = { message: error instanceof Error ? error.message : String(error) }
    try {
      writeTransaction?.abort()
    } catch {
      // 事务可能已中止，忽略
    }
    if (writeCompletion) await writeCompletion.catch(() => {})
  }
  const restoredStores = await readAllStores(database, storeNames)
  const perStore: RestoreVerificationPerStore[] = backup.stores.map((store) => {
    const actualRecords = restoredStores[store.name] ?? []
    const actualDigest = digestRecords(actualRecords)
    return {
      name: store.name,
      expectedCount: store.recordCount,
      actualCount: actualRecords.length,
      expectedDigest: store.digest,
      actualDigest,
      matched: actualRecords.length === store.recordCount && actualDigest === store.digest,
    }
  })
  const partialDataPresent = perStore.some((store) => store.actualCount > 0)
  const restoredDigest = computeOverallDigest(
    backup.stores.map((store) => {
      const actualRecords = restoredStores[store.name] ?? []
      return {
        ...store,
        recordCount: actualRecords.length,
        records: actualRecords,
        digest: digestRecords(actualRecords),
      }
    }),
  )
  const matched = failure === null && perStore.every((store) => store.matched)
  closeDatabase(database)
  let databaseDeleted = false
  if (!options.keepDatabase) {
    await deleteDatabase(factory, isolatedDatabaseName)
    databaseDeleted = true
  }
  return {
    restored: failure === null,
    matched,
    isolatedDatabaseName,
    sourceDigest: backup.digest,
    restoredDigest: failure === null ? restoredDigest : null,
    totalRecordsExpected: backup.totalRecords,
    totalRecordsRestored: perStore.reduce((sum, store) => sum + store.actualCount, 0),
    perStore,
    failure,
    partialDataPresent,
    databaseDeleted,
  }
}

export interface BackupConsistencyReport {
  consistent: boolean
  changedStores: string[]
  missingStores: string[]
  extraStores: string[]
  storeRevision: { expected: number | null; actual: number | null; matched: boolean }
  draftRevision: { expected: number | null; actual: number | null; matched: boolean }
  expectedDigest: string
  liveDigest: string
}

function revisionReport(
  expected: number | null,
  actual: number | null,
): { expected: number | null; actual: number | null; matched: boolean } {
  return { expected, actual, matched: expected === actual }
}

/**
 * 迁移前一致性校验：重新读取整库快照并与备份逐仓库比对摘要、条数与整库 / 草稿版本。
 * 备份之后只要发生任何写入（含草稿单独保存导致 `draftRevision` 变化），都会判为不一致，
 * 调用方必须重新备份后再迁移，避免在「不含最新写入」的旧备份上继续升级。
 */
export async function assertCalculatorV3BackupStillCurrent(
  database: IDBDatabase,
  backup: CalculatorStorageBackup,
): Promise<BackupConsistencyReport> {
  const live = await readCalculatorV3Backup(database)
  const expectedByName = new Map(backup.stores.map((store) => [store.name, store]))
  const liveByName = new Map(live.stores.map((store) => [store.name, store]))
  const changedStores = backup.stores
    .filter((store) => {
      const current = liveByName.get(store.name)
      return !current || current.digest !== store.digest || current.recordCount !== store.recordCount
    })
    .map((store) => store.name)
  const missingStores = backup.stores
    .filter((store) => !liveByName.has(store.name))
    .map((store) => store.name)
  const extraStores = live.stores
    .filter((store) => !expectedByName.has(store.name))
    .map((store) => store.name)
  const storeRevision = revisionReport(backup.storeRevision, live.storeRevision)
  const draftRevision = revisionReport(backup.draftRevision, live.draftRevision)
  return {
    consistent: changedStores.length === 0 && missingStores.length === 0 && extraStores.length === 0
      && storeRevision.matched && draftRevision.matched,
    changedStores,
    missingStores,
    extraStores,
    storeRevision,
    draftRevision,
    expectedDigest: backup.digest,
    liveDigest: live.digest,
  }
}

/**
 * versionchange 写事务内的快照校验：调用方若声明「基于这份只读备份升级」，
 * 必须在同一写事务里、转换写入前调用本函数（通过受控打开入口的
 * `verifySnapshotInWriteTransaction` 传入），否则校验与写入之间存在竞态。
 * 任一所仓库/记录数/摘要/整库或草稿版本不一致都会抛错，由升级事务整体中止、物理版本留在 v3。
 */
export async function assertCalculatorV3BackupMatchesTransaction(
  tx: IDBTransaction,
  backup: CalculatorStorageBackup,
): Promise<void> {
  const expectedNames = new Set(backup.stores.map((store) => store.name))
  const extraStores: string[] = []
  for (let index = 0; index < tx.objectStoreNames.length; index += 1) {
    const name = tx.objectStoreNames.item(index)
    if (name && !expectedNames.has(name)) extraStores.push(name)
  }
  if (extraStores.length > 0) {
    throw new CalculatorStorageBackupError(
      `升级写事务包含备份未覆盖的仓库：${extraStores.join('、')}`)
  }
  const liveStores: CalculatorStorageBackupStore[] = []
  for (const expected of backup.stores) {
    let objectStore: IDBObjectStore
    try {
      objectStore = tx.objectStore(expected.name)
    } catch (error) {
      throw new CalculatorStorageBackupError(`升级写事务缺少备份仓库：${expected.name}`, error)
    }
    const records = (await requestAsPromise(objectStore.getAll())) as unknown[]
    const digest = digestRecords(records)
    if (records.length !== expected.recordCount || digest !== expected.digest) {
      throw new CalculatorStorageBackupError(
        `升级写事务中的记录与备份快照不一致（仓库：${expected.name}），已拒绝升级`)
    }
    liveStores.push({ ...expected, recordCount: records.length, records, digest })
  }
  const metaStore = liveStores.find((store) => store.name === 'meta')
  const draftStore = liveStores.find((store) => store.name === 'draft')
  const storeRevision = metaStore ? readStoreRevisionFrom(metaStore.records) : null
  const draftRevision = draftStore ? readDraftRevisionFrom(draftStore.records) : null
  if (storeRevision !== backup.storeRevision || draftRevision !== backup.draftRevision) {
    throw new CalculatorStorageBackupError('升级写事务中的整库或草稿版本与备份快照不一致，已拒绝升级')
  }
  if (computeOverallDigest(liveStores) !== backup.digest) {
    throw new CalculatorStorageBackupError('升级写事务中的整库摘要与备份快照不一致，已拒绝升级')
  }
}
