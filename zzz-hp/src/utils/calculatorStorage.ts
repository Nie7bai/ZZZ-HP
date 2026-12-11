import { allEditableSchemeSlots } from './skillFlowVariants'
/**
 * 计算页共享 IndexedDB 存档模块（P2）
 *
 * 边界：
 * - 只负责 IndexedDB 读写的原子事务；不接 Vue、不读写 localStorage、不碰计算与方案包；
 * - 业务 DTO 直接沿用 `@/types/damageCalcHistory`（`DamageCalcHistoryEntry` /
 *   `DamageCalcWorkingDraft` / `SchemeSlot` / `SchemeStore`），记录只额外包一层版本；
 * - 可注入 `IDBFactory` 与数据库名；应用通过 `getDefaultCalculatorStorage()` 共享同一实例；
 * - 事务内只等待 IndexedDB 请求，序列化与业务转换由调用方在事务外完成。
 *
 * 版本模型（供 P3/P4 接线）：
 * - `storeRevision`：每次成功提交 +1，用于「整库」预期；
 * - `draftRevision`：每次草稿落盘 +1，用于「同一草稿」预期；
 * - 方案记录带 `revision`：用于「同一方案」预期；
 * - 目录记录带 `revision`：用于「适用方案目录」预期；
 * - 写入接口在事务内先核对预期版本，不一致抛 `StorageVersionConflictError`（携带 actual），
 *   检查通过后才写入，失败整体回滚。
 */
import type { Skill, SkillGroup } from '@/types/calculator'
import type {
  DamageCalcHistoryEntry,
  DamageCalcWorkingDraft,
  SchemeFolderMeta,
  SchemeSlot,
  SchemeStore,
} from '@/types/damageCalcHistory'
import { SCHEME_STORE_VERSION } from '@/types/damageCalcHistory'
import { schemeStats } from './schemeListStats'
import {
  makeQuarantineRecord, schemeQuarantineReason, summarizeQuarantine,
  type SchemeQuarantineRecord, type SchemeQuarantineSummary,
} from './schemeQuarantine'

/** 可读的数据库结构：对象仓库与主键。命名属于 Spec 的可裁量区。 */
export const CALCULATOR_STORAGE_SCHEMA = {
  databaseName: 'zzz-hp-calculator-storage',
  version: 3,
  stores: {
    /** 方案正文，按业务 ID 存整条 `DamageCalcHistoryEntry` */
    schemes: { keyPath: 'id' },
    schemeQuarantine: { keyPath: 'id' },
    schemeQuarantineList: { keyPath: 'id' },
    /** 方案列表投影：只含列表、统计和队伍概要，不含正文 */
    schemeList: { keyPath: 'id' },
    /** 目录节点（含根目录空串记录，用于目录版本） */
    directories: { keyPath: 'path' },
    /** 工作草稿：`body` / `slots` / `meta` 三条记录分开落盘 */
    draft: { keyPath: 'part' },
    /** 全局元数据：完成标记、当前方案、整库版本 */
    meta: { keyPath: 'key' },
    /** 自建招式，按招式 ID 存 */
    customSkills: { keyPath: 'id' },
    /** 自建技能组，按组 ID 存 */
    customGroups: { keyPath: 'id' },
  },
} as const

type StorageStoreName = keyof typeof CALCULATOR_STORAGE_SCHEMA.stores
const ALL_STORAGE_STORES = Object.keys(CALCULATOR_STORAGE_SCHEMA.stores) as StorageStoreName[]

const META_STORE_REVISION = 'storeRevision'
const META_CURRENT_SCHEME_ID = 'currentSchemeId'
const META_MIGRATION = 'migration'
const META_CUSTOM_CATALOG_REVISION = 'customCatalogRevision'

const DRAFT_BODY_PART = 'body'
const DRAFT_SLOTS_PART = 'slots'
const DRAFT_META_PART = 'meta'

/** 打开失败（含被其他连接 blocked） */
export class StorageOpenError extends Error {
  readonly cause?: unknown

  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'StorageOpenError'
    this.cause = cause
  }
}

/** versionchange 后连接已主动关闭，需要重新打开 */
export class StorageConnectionClosedError extends Error {
  readonly cause?: unknown

  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'StorageConnectionClosedError'
    this.cause = cause
  }
}

/** 事务创建 / 请求 / 中止失败；只有 `oncomplete` 之后才视为成功 */
export class StorageTransactionError extends Error {
  readonly cause?: unknown

  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'StorageTransactionError'
    this.cause = cause
  }
}

export type StorageVersionScope = 'store' | 'draft' | 'scheme' | 'folder' | 'customCatalog'

/** 一条版本冲突：作用域、定位键、预期值与发现冲突时的当前值 */
export interface StorageVersionConflictDetail {
  scope: StorageVersionScope
  key: string
  expected: number
  actual: number
}

/** 事务内核对预期版本失败；调用方可从 `conflicts` 读取发现冲突时的当前版本 */
export class StorageVersionConflictError extends Error {
  readonly conflicts: StorageVersionConflictDetail[]

  constructor(conflicts: StorageVersionConflictDetail[]) {
    super(
      `存档版本冲突：${conflicts
        .map((conflict) => `${conflict.scope}${conflict.key ? `(${conflict.key})` : ''} 预期 ${conflict.expected}，当前 ${conflict.actual}`)
        .join('；')}`,
    )
    this.name = 'StorageVersionConflictError'
    this.conflicts = conflicts
  }
}
/** 方案列表投影：列表/统计/队伍概要所需的最小数据，不含正文 */
export interface SchemeListEntry {
  id: string
  name: string
  folder: string
  order: number
  savedAt: number
  origin?: 'preset' | 'user'
  sharedPresetId?: string
  /** 队伍概要（只保留界面显示所需字段） */
  teamSlots: DamageCalcHistoryEntry['teamSlots']
  stats: { charN: number; skillN: number }
  revision: number
}

/** 目录节点记录 */
export interface CalculatorStorageDirectoryRecord {
  path: string
  createdAt: number
  order: number
  revision: number
}

/** 方案正文记录（版本随正文一起落盘，读取单份即可拿到） */
export interface StoredSchemeRecord {
  id: string
  revision: number
  entry: DamageCalcHistoryEntry
}

/** 草稿正文（`slots` 与 `savedAt` 分开落盘） */
type WorkingDraftBody = Omit<DamageCalcWorkingDraft, 'slots' | 'flowVariants' | 'savedAt'>

interface DraftBodyRecord {
  part: typeof DRAFT_BODY_PART
  body: WorkingDraftBody
}

interface DraftSlotsRecord {
  part: typeof DRAFT_SLOTS_PART
  present: true
  slots?: SchemeSlot[]
  flowVariants?: DamageCalcWorkingDraft['flowVariants']
}

interface DraftMetaRecord {
  part: typeof DRAFT_META_PART
  savedAt: number
  revision: number
}

interface StoreRevisionRecord {
  key: typeof META_STORE_REVISION
  value: number
}

/** 自建招式与组共享的内部版本：只有自建目录真正变更时才推进，与草稿/整库版本解耦 */
interface CustomCatalogRevisionRecord {
  key: typeof META_CUSTOM_CATALOG_REVISION
  value: number
}

interface CurrentSchemeIdRecord {
  key: typeof META_CURRENT_SCHEME_ID
  value: string | null
}

interface MigrationRecord {
  key: typeof META_MIGRATION
  completed: boolean
  completedAt: number | null
}

/** 读版本接口返回的完整版本视图 */
export interface CalculatorStorageVersions {
  storeRevision: number
  draftRevision: number
  schemeRevisions: Record<string, number | null>
  folderRevisions: Record<string, number | null>
}

/** 普通保存可选带的预期版本（只用到的字段才会被检查） */
export interface ExpectedStorageVersions {
  storeRevision?: number
  draftRevision?: number
  schemeRevisions?: { id: string; revision: number }[]
  folderRevisions?: { path: string; revision: number }[]
  /** 自建招式与组共享的内部版本预期 */
  customCatalogRevision?: number
}

export interface SchemeReadResult {
  id: string
  entry: DamageCalcHistoryEntry
  revision: number
}

export interface WorkingDraftReadResult {
  draft: DamageCalcWorkingDraft | null
  revision: number
}

/** 删除个人招式提示用：引用该招式的命名方案及准备条目实例 ID */
export interface SchemeSkillReference {
  schemeId: string
  name: string
  folder: string
  preparedIds: string[]
}

/** 轻量目录快照：列表投影、目录、当前方案与版本都在同一只读事务内读出，不含方案正文 */
export interface CalculatorCatalogSnapshot {
  schemeList: SchemeListEntry[]
  quarantinedSchemes: SchemeQuarantineSummary[]
  directories: Record<string, SchemeFolderMeta>
  currentSchemeId: string | null
  storeRevision: number
  schemeRevisions: Record<string, number>
  folderRevisions: Record<string, number>
}

/** 恢复草稿：草稿、当前方案 ID，以及草稿或当前 ID 引用的方案正文（同一只读事务） */
export interface RestoreSnapshot {
  draft: DamageCalcWorkingDraft | null
  draftRevision: number
  storeRevision: number
  currentSchemeId: string | null
  referencedSchemeId: string
  scheme: DamageCalcHistoryEntry | null
  schemeRevision: number | null
}

/** 一致的全量快照：导入、导出、人工恢复共用 */
export interface CalculatorStorageSnapshot {
  store: SchemeStore
  schemeList: SchemeListEntry[]
  directories: Record<string, SchemeFolderMeta>
  currentSchemeId: string | null
  draft: DamageCalcWorkingDraft | null
  draftRevision: number
  customSkills: Skill[]
  customGroups: SkillGroup[]
  storeRevision: number
  migrationCompleted: boolean
}

/** 草稿落盘范围：full = 主体 + slots；slots-only = 只写 slots 与保存元数据；body-only = 只写主体 */
export type DraftWriteMode = 'full' | 'slots-only' | 'body-only'

export interface SaveWorkingDraftInput {
  draft: DamageCalcWorkingDraft
  writeMode?: DraftWriteMode
  expected?: ExpectedStorageVersions
  /** 对应草稿中方案 ID 的已确认目录版本；确认重试只允许保存内容，不授权猜测方案身份。 */
  schemeReference?: { storeRevision: number | null; confirmed?: boolean }
}

export interface SaveWorkingDraftResult {
  savedAt: number
  draftRevision: number
  storeRevision: number
  draftSchemeUnlinked?: true
}

export interface SaveSchemeInput {
  entry: DamageCalcHistoryEntry
  expected?: ExpectedStorageVersions
}

export interface SaveSchemeResult {
  entry: DamageCalcHistoryEntry
  schemeRevision: number
  folderRevisions: Record<string, number>
  storeRevision: number
}

export interface CalculatorStorageDirectoryWrite {
  path: string
  createdAt?: number
  order?: number
}

/** P4C 用的多记录变更：同一事务提交多个方案 / 目录 / 草稿 / 自建招式与组 */
export interface CalculatorStorageChanges {
  quarantine?: SchemeQuarantineRecord[]
  schemes?: { put?: DamageCalcHistoryEntry[]; delete?: string[] }
  directories?: { put?: CalculatorStorageDirectoryWrite[]; delete?: string[] }
  draft?: { draft: DamageCalcWorkingDraft | null; writeMode?: DraftWriteMode }
  /** 仅目录操作传入：旧方案 ID 改名、移动或解除引用（null）。 */
  draftSchemeReferenceChanges?: Record<string, string | null>
  currentSchemeId?: string | null
  customSkills?: { put?: Skill[]; delete?: string[] }
  customGroups?: { put?: SkillGroup[]; delete?: string[] }
}

export interface CommitChangesInput {
  changes: CalculatorStorageChanges
  expected?: ExpectedStorageVersions
}

export interface DraftSchemeReferenceChange {
  from: string
  to: string | null
  previousDraftRevision: number
  draftRevision: number
}

export interface CommitChangesResult {
  storeRevision: number
  draftRevision: number
  draftSchemeReferenceChange?: DraftSchemeReferenceChange
}

/** P3 迁移输入：沿用旧版解码产出的 `SchemeStore`，外加其余四类数据 */
export interface CalculatorStorageMigrationData {
  store: SchemeStore
  quarantine?: SchemeQuarantineRecord[]
  draft?: DamageCalcWorkingDraft | null
  loadedSchemeId?: string | null
  customSkills?: Skill[]
  customGroups?: SkillGroup[]
}

export interface InitializeMigrationInput {
  data: CalculatorStorageMigrationData
  /** 登记完成标记前的同步复核；抛错即中止整个事务 */
  verifyLegacySnapshot?: () => void
}

export interface InitializeMigrationResult {
  initialized: boolean
  alreadyCompleted: boolean
}

export interface CalculatorStorageOptions {
  /** 测试注入的独立实现；缺省用 `globalThis.indexedDB` */
  factory?: IDBFactory
  databaseName?: string
}
function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new StorageTransactionError('IndexedDB 请求失败', request.error))
  })
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function nextRevision(current: number | undefined): number {
  return (current ?? 0) + 1
}

function normalizeFolderPath(path: string): string {
  return path.replace(/^\/+|\/+$/g, '')
}

/** 父目录路径：根目录返回空串 */
export function parentFolderPath(path: string): string {
  const trimmed = normalizeFolderPath(path)
  const index = trimmed.lastIndexOf('/')
  return index < 0 ? '' : `/${trimmed.slice(0, index)}`
}

function buildSchemeListEntry(entry: DamageCalcHistoryEntry, revision: number): SchemeListEntry {
  return {
    id: entry.id,
    name: entry.name,
    folder: entry.folder,
    order: entry.order,
    savedAt: entry.savedAt,
    ...(entry.origin ? { origin: entry.origin } : {}),
    ...(entry.sharedPresetId ? { sharedPresetId: entry.sharedPresetId } : {}),
    teamSlots: entry.teamSlots.map((slot) => ({
      agentId: slot.agentId,
      rank: slot.rank,
      wengineId: slot.wengineId,
      wengineRefine: slot.wengineRefine,
      twoPieceDriveDiscId: slot.twoPieceDriveDiscId,
      fourPieceDriveDiscId: slot.fourPieceDriveDiscId,
    })),
    stats: schemeStats(entry),
    revision,
  }
}

/** 按 `slots[].prepared[].skillId` 收集引用指定普通招式的准备条目实例 ID */
function collectPreparedSkillInstanceIds(entry: DamageCalcHistoryEntry, skillId: string): string[] {
  const instanceIds: string[] = []
  for (const slot of allEditableSchemeSlots(entry)) {
    for (const prepared of slot?.prepared ?? []) {
      if (prepared?.skillId === skillId) instanceIds.push(prepared.id)
    }
  }
  return instanceIds
}

interface SplitDraftResult {
  body: WorkingDraftBody
  savedAt: number
  slotsPresent: boolean
  slots?: SchemeSlot[]
  flowVariants?: DamageCalcWorkingDraft['flowVariants']
}

function splitDraft(draft: DamageCalcWorkingDraft): SplitDraftResult {
  const savedAt = typeof draft.savedAt === 'number' ? draft.savedAt : Date.now()
  const { slots: _slots, flowVariants, savedAt: _savedAt, ...body } = draft
  return {
    body: body as WorkingDraftBody,
    savedAt,
    // 只有明确的数组才算「有 slots」：缺省（含 undefined 自有属性）保持缺省，交给恢复端从命名方案补齐。
    slotsPresent: flowVariants !== undefined || Array.isArray(draft.slots),
    ...(flowVariants !== undefined ? { flowVariants } : { slots: Array.isArray(draft.slots) ? draft.slots : [] }),
  }
}

function assembleDraft(
  bodyRecord: DraftBodyRecord | undefined,
  slotsRecord: DraftSlotsRecord | undefined,
  metaRecord: DraftMetaRecord | undefined,
): DamageCalcWorkingDraft | null {
  // 只有元数据、没有正文与 slots 表示草稿已被显式清空：返回 null，
  // 版本号保留在元数据里继续递增，避免陈旧标签以旧版本覆写。
  if (!bodyRecord && !slotsRecord) return null
  const draft = { ...(bodyRecord?.body ?? {}), savedAt: metaRecord?.savedAt ?? 0 } as DamageCalcWorkingDraft
  if (slotsRecord?.present) {
    if (slotsRecord.flowVariants !== undefined) draft.flowVariants = slotsRecord.flowVariants
    else draft.slots = slotsRecord.slots
  }
  return draft
}

async function readDraftRecords(tx: IDBTransaction): Promise<WorkingDraftReadResult> {
  const store = tx.objectStore('draft')
  const [bodyRecord, slotsRecord, metaRecord] = await Promise.all([
    requestToPromise(store.get(DRAFT_BODY_PART)) as Promise<DraftBodyRecord | undefined>,
    requestToPromise(store.get(DRAFT_SLOTS_PART)) as Promise<DraftSlotsRecord | undefined>,
    requestToPromise(store.get(DRAFT_META_PART)) as Promise<DraftMetaRecord | undefined>,
  ])
  return { draft: assembleDraft(bodyRecord, slotsRecord, metaRecord), revision: metaRecord?.revision ?? 0 }
}
async function readStoreRevision(tx: IDBTransaction): Promise<number> {
  const record = (await requestToPromise(
    tx.objectStore('meta').get(META_STORE_REVISION),
  )) as StoreRevisionRecord | undefined
  return record?.value ?? 0
}

async function readCustomCatalogRevision(tx: IDBTransaction): Promise<number> {
  const record = (await requestToPromise(
    tx.objectStore('meta').get(META_CUSTOM_CATALOG_REVISION),
  )) as CustomCatalogRevisionRecord | undefined
  return record?.value ?? 0
}

/** 判断本次变更是否真正改动了自建招式/组目录（用于决定是否推进内部版本） */
function hasCustomCatalogMutations(changes: CalculatorStorageChanges): boolean {
  const skillMutations =
    (changes.customSkills?.put?.length ?? 0) + (changes.customSkills?.delete?.length ?? 0)
  const groupMutations =
    (changes.customGroups?.put?.length ?? 0) + (changes.customGroups?.delete?.length ?? 0)
  return skillMutations + groupMutations > 0
}

async function readCurrentSchemeId(tx: IDBTransaction): Promise<string | null> {
  const record = (await requestToPromise(
    tx.objectStore('meta').get(META_CURRENT_SCHEME_ID),
  )) as CurrentSchemeIdRecord | undefined
  return record?.value ?? null
}

async function readMigrationRecord(tx: IDBTransaction): Promise<MigrationRecord | undefined> {
  return (await requestToPromise(tx.objectStore('meta').get(META_MIGRATION))) as
    | MigrationRecord
    | undefined
}

async function readDirectoryRecord(
  tx: IDBTransaction,
  path: string,
): Promise<CalculatorStorageDirectoryRecord | undefined> {
  return (await requestToPromise(tx.objectStore('directories').get(path))) as
    | CalculatorStorageDirectoryRecord
    | undefined
}

async function collectVersionConflicts(
  tx: IDBTransaction,
  expected: ExpectedStorageVersions | undefined,
  state: { storeRevision: number; draftRevision: number },
): Promise<StorageVersionConflictDetail[]> {
  if (!expected) return []
  const conflicts: StorageVersionConflictDetail[] = []
  if (expected.storeRevision != null && expected.storeRevision !== state.storeRevision) {
    conflicts.push({
      scope: 'store',
      key: '',
      expected: expected.storeRevision,
      actual: state.storeRevision,
    })
  }
  if (expected.draftRevision != null && expected.draftRevision !== state.draftRevision) {
    conflicts.push({
      scope: 'draft',
      key: '',
      expected: expected.draftRevision,
      actual: state.draftRevision,
    })
  }
  for (const item of expected.schemeRevisions ?? []) {
    const record = (await requestToPromise(tx.objectStore('schemes').get(item.id))) as
      | StoredSchemeRecord
      | undefined
    const actual = record?.revision ?? 0
    if (actual !== item.revision) {
      conflicts.push({ scope: 'scheme', key: item.id, expected: item.revision, actual })
    }
  }
  for (const item of expected.folderRevisions ?? []) {
    const record = await readDirectoryRecord(tx, item.path)
    const actual = record?.revision ?? 0
    if (actual !== item.revision) {
      conflicts.push({ scope: 'folder', key: item.path, expected: item.revision, actual })
    }
  }
  if (expected.customCatalogRevision != null) {
    const actual = await readCustomCatalogRevision(tx)
    if (actual !== expected.customCatalogRevision) {
      conflicts.push({ scope: 'customCatalog', key: '', expected: expected.customCatalogRevision, actual })
    }
  }
  return conflicts
}

function throwIfConflicts(conflicts: StorageVersionConflictDetail[]): void {
  if (conflicts.length > 0) throw new StorageVersionConflictError(conflicts)
}

async function clearObjectStore(tx: IDBTransaction, storeName: StorageStoreName): Promise<void> {
  const store = tx.objectStore(storeName)
  const keys = await requestToPromise(store.getAllKeys())
  for (const key of keys) store.delete(key)
}

/** 在事务内按指定范围写入草稿记录；返回本次落盘使用的时间与版本 */
function writeDraftRecords(
  tx: IDBTransaction,
  draft: DamageCalcWorkingDraft,
  requestedMode: DraftWriteMode,
  revision: number,
  previousDraft: DamageCalcWorkingDraft | null = null,
): { savedAt: number; revision: number } {
  // 首次保存需要主体与流程。只写流程在已有主体时才足以恢复完整草稿。
  const writeMode = previousDraft ? requestedMode : 'full'
  const snapshot = draft.panelState == null && previousDraft?.panelState != null
    ? { ...draft, panelState: previousDraft.panelState }
    : draft
  const { body, savedAt, slotsPresent, slots, flowVariants } = splitDraft(snapshot)
  const store = tx.objectStore('draft')
  if (writeMode !== 'slots-only') {
    store.put({ part: DRAFT_BODY_PART, body } satisfies DraftBodyRecord)
  }
  if (writeMode !== 'body-only') {
    if (slotsPresent) {
      store.put({ part: DRAFT_SLOTS_PART, present: true, ...(flowVariants !== undefined ? { flowVariants } : { slots }) } satisfies DraftSlotsRecord)
    } else {
      store.delete(DRAFT_SLOTS_PART)
    }
  }
  store.put({ part: DRAFT_META_PART, savedAt, revision } satisfies DraftMetaRecord)
  return { savedAt, revision }
}

/** 清空草稿正文与 slots，仅保留一条递增版本的保存元数据 */
function clearDraftRecords(tx: IDBTransaction, revision: number): void {
  const store = tx.objectStore('draft')
  store.delete(DRAFT_BODY_PART)
  store.delete(DRAFT_SLOTS_PART)
  store.put({ part: DRAFT_META_PART, savedAt: Date.now(), revision } satisfies DraftMetaRecord)
}
function putQuarantine(tx: IDBTransaction, record: SchemeQuarantineRecord): void {
  tx.objectStore('schemeQuarantine').add(record)
  tx.objectStore('schemeQuarantineList').add(summarizeQuarantine(record))
}

function storedSchemeReason(record: StoredSchemeRecord) {
  const reason = schemeQuarantineReason(record.entry)
  if (reason) return reason
  if (record.entry.id !== record.id || typeof record.entry.folder !== 'string'
    || !Number.isFinite(record.entry.order) || !Number.isFinite(record.revision)) return 'invalid-record'
  return null
}

/** 原样保留正文与可追溯依赖，再原子移出正常库；仅解除草稿引用，不删除草稿。 */
async function isolateDamagedStoredSchemes(tx: IDBTransaction, records: StoredSchemeRecord[]): Promise<Set<string>> {
  const damaged = records.flatMap((record) => {
    const reason = storedSchemeReason(record)
    return reason ? [{ record, reason }] : []
  })
  const ids = new Set(damaged.map(({ record }) => record.id))
  if (!ids.size) return ids
  const [storeRevision, currentSchemeId, draft, customSkills, skillGroups] = await Promise.all([
    readStoreRevision(tx), readCurrentSchemeId(tx), readDraftRecords(tx),
    requestToPromise(tx.objectStore('customSkills').getAll()),
    requestToPromise(tx.objectStore('customGroups').getAll()),
  ])
  const listStore = tx.objectStore('schemeList')
  const damagedProjections = await Promise.all([...ids].map((id) =>
    requestToPromise(listStore.get(id)) as Promise<SchemeListEntry | undefined>,
  ))
  const affectedFolders = new Set(damagedProjections.flatMap((record) =>
    typeof record?.folder === 'string' ? [record.folder] : [],
  ))
  for (const path of affectedFolders) {
    const directory = await readDirectoryRecord(tx, path)
    if (directory) tx.objectStore('directories').put({ ...directory, revision: storeRevision + 1 })
  }
  for (const { record, reason } of damaged) {
    putQuarantine(tx, makeQuarantineRecord({
      id: `storage:${storeRevision + 1}:${record.id}`, sourceKey: record.id,
      source: 'storage', reason, raw: record, entry: record.entry, customSkills, skillGroups,
    }))
    tx.objectStore('schemes').delete(record.id)
    listStore.delete(record.id)
  }
  if (currentSchemeId && ids.has(currentSchemeId)) {
    tx.objectStore('meta').put({ key: META_CURRENT_SCHEME_ID, value: null })
  }
  if (draft.draft?.loadedSchemeId && ids.has(draft.draft.loadedSchemeId)) {
    writeDraftRecords(tx, { ...draft.draft, loadedSchemeId: '' }, 'body-only', draft.revision + 1, draft.draft)
  }
  tx.objectStore('meta').put({ key: META_STORE_REVISION, value: storeRevision + 1 })
  return ids
}

/** v3 防止不认识多流程的旧版继续写盘，不重写旧正文；首次建库才写入种子。 */
function upgradeCalculatorStorageSchema(
  request: IDBOpenDBRequest,
  oldVersion: number,
): void {
  const db = request.result
  const tx = request.transaction
  if (!db || !tx) return
  for (const [storeName, definition] of Object.entries(CALCULATOR_STORAGE_SCHEMA.stores)) {
    if (!db.objectStoreNames.contains(storeName)) {
      db.createObjectStore(storeName, { keyPath: definition.keyPath })
    }
  }
  if (oldVersion !== 0) {
    if (oldVersion < 2) {
      void requestToPromise(tx.objectStore('schemes').getAll())
        .then((records) => isolateDamagedStoredSchemes(tx, records as StoredSchemeRecord[]))
        .catch(() => {
          try { tx.abort() } catch { /* 失败可能已中止事务 */ }
        })
    }
    return
  }
  tx.objectStore('directories').put({ path: '', createdAt: 0, order: 0, revision: 0 })
  tx.objectStore('meta').put({ key: META_STORE_REVISION, value: 0 } satisfies StoreRevisionRecord)
  tx.objectStore('meta').put({
    key: META_CURRENT_SCHEME_ID,
    value: null,
  } satisfies CurrentSchemeIdRecord)
  tx.objectStore('meta').put({
    key: META_MIGRATION,
    completed: false,
    completedAt: null,
  } satisfies MigrationRecord)
}

/**
 * 计算页共享 IndexedDB 存档实例。
 *
 * 方法全部惰性打开数据库；打开失败 / blocked 会以 `StorageOpenError` 结束，
 * 调用方可修正环境后重试（下一次调用会重新尝试打开）。
 */
export class CalculatorStorage {
  private readonly factory?: IDBFactory
  private readonly databaseName: string
  private database: IDBDatabase | null = null
  private opening: Promise<IDBDatabase> | null = null
  private closedByVersionChange = false

  constructor(options: CalculatorStorageOptions = {}) {
    this.factory = options.factory
    this.databaseName = options.databaseName ?? CALCULATOR_STORAGE_SCHEMA.databaseName
  }

  /** versionchange 后连接已由本模块主动关闭 */
  get isClosedByVersionChange(): boolean {
    return this.closedByVersionChange
  }

  close(): void {
    this.database?.close()
    this.database = null
  }

  private async ensureDatabase(): Promise<IDBDatabase> {
    if (this.database) return this.database
    if (this.closedByVersionChange) {
      throw new StorageConnectionClosedError('数据库连接已因版本变更关闭，请重新打开存档')
    }
    if (!this.opening) {
      this.opening = this.openDatabase().finally(() => {
        this.opening = null
      })
    }
    const db = await this.opening
    this.database = db
    return db
  }

  private openDatabase(): Promise<IDBDatabase> {
    const factory =
      this.factory ?? (typeof globalThis === 'undefined' ? undefined : globalThis.indexedDB)
    if (!factory) {
      return Promise.reject(new StorageOpenError('当前环境没有可用的 IndexedDB'))
    }
    let request: IDBOpenDBRequest
    try {
      request = factory.open(this.databaseName, CALCULATOR_STORAGE_SCHEMA.version)
    } catch (error) {
      return Promise.reject(new StorageOpenError('打开存档数据库失败', error))
    }
    return new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false
      const fail = (message: string, cause?: unknown) => {
        if (settled) return
        settled = true
        reject(new StorageOpenError(message, cause))
      }
      request.onupgradeneeded = (event) => {
        upgradeCalculatorStorageSchema(request, (event as IDBVersionChangeEvent).oldVersion)
      }
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          if (this.database === db) this.database = null
          this.closedByVersionChange = true
        }
        if (settled) {
          db.close()
          return
        }
        settled = true
        resolve(db)
      }
      request.onerror = () => fail('打开存档数据库失败', request.error)
      request.onblocked = () => fail('存档数据库被其他连接占用，暂时无法打开')
    })
  }

  private async runTransaction<T>(
    storeNames: StorageStoreName[],
    mode: IDBTransactionMode,
    work: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    const db = await this.ensureDatabase()
    return new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction
      try {
        tx = db.transaction(storeNames, mode)
      } catch (error) {
        reject(new StorageTransactionError('创建存档事务失败', error))
        return
      }
      let settled = false
      let result: T
      const rejectOnce = (error: unknown) => {
        if (settled) return
        settled = true
        reject(error)
      }
      tx.oncomplete = () => {
        if (settled) return
        settled = true
        resolve(result)
      }
      tx.onabort = () => rejectOnce(new StorageTransactionError('存档事务已中止', tx.error))
      tx.onerror = () => rejectOnce(new StorageTransactionError('存档事务写入失败', tx.error))
      Promise.resolve()
        .then(() => work(tx))
        .then(
          (value) => {
            result = value
          },
          (error) => {
            try {
              tx.abort()
            } catch {
              /* 事务可能已经结束 */
            }
            rejectOnce(error)
          },
        )
    })
  }

  /** 读整库版本与草稿版本 */
  async readVersion(): Promise<{ storeRevision: number; draftRevision: number }> {
    return this.runTransaction(['meta', 'draft'], 'readonly', async (tx) => {
      const storeRevision = await readStoreRevision(tx)
      const draft = await readDraftRecords(tx)
      return { storeRevision, draftRevision: draft.revision }
    })
  }

  /** 按需读取方案 / 目录版本，供冲突后获取发现冲突时的当前值 */
  async readVersions(
    input: { schemeIds?: string[]; folderPaths?: string[] } = {},
  ): Promise<CalculatorStorageVersions> {
    return this.runTransaction(
      ['meta', 'draft', 'schemes', 'directories'],
      'readonly',
      async (tx) => {
        const storeRevision = await readStoreRevision(tx)
        const draft = await readDraftRecords(tx)
        const schemeRevisions: Record<string, number | null> = {}
        for (const id of input.schemeIds ?? []) {
          const record = (await requestToPromise(tx.objectStore('schemes').get(id))) as
            | StoredSchemeRecord
            | undefined
          schemeRevisions[id] = record?.revision ?? null
        }
        const folderRevisions: Record<string, number | null> = {}
        for (const path of input.folderPaths ?? []) {
          const record = await readDirectoryRecord(tx, path)
          folderRevisions[path] = record?.revision ?? null
        }
        return {
          storeRevision,
          draftRevision: draft.revision,
          schemeRevisions,
          folderRevisions,
        }
      },
    )
  }

  async readMigrationCompleted(): Promise<boolean> {
    return this.runTransaction(['meta'], 'readonly', async (tx) => {
      const record = await readMigrationRecord(tx)
      return record?.completed === true
    })
  }

  /** 只读列表投影，不触碰方案正文存储 */
  async readSchemeList(): Promise<SchemeListEntry[]> {
    return this.runTransaction(['schemeList'], 'readonly', async (tx) => {
      const records = (await requestToPromise(tx.objectStore('schemeList').getAll())) as
        SchemeListEntry[]
      return records
    })
  }

  /** 只读指定正文；发现损坏时，在写事务重新核对并隔离。 */
  async readScheme(id: string): Promise<SchemeReadResult | null> {
    return (await this.readSchemes([id]))[0] ?? null
  }

  async readQuarantineRecord(id: string): Promise<SchemeQuarantineRecord | null> {
    return this.runTransaction(['schemeQuarantine'], 'readonly', async (tx) =>
      (await requestToPromise(tx.objectStore('schemeQuarantine').get(id)) as SchemeQuarantineRecord | undefined) ?? null,
    )
  }

  /** 读目录元数据（不含根目录记录） */
  async readDirectories(): Promise<Record<string, SchemeFolderMeta>> {
    return this.runTransaction(['directories'], 'readonly', async (tx) => {
      const records = (await requestToPromise(tx.objectStore('directories').getAll())) as
        CalculatorStorageDirectoryRecord[]
      const directories: Record<string, SchemeFolderMeta> = {}
      for (const record of records) {
        if (record.path === '') continue
        directories[record.path] = { createdAt: record.createdAt, order: record.order }
      }
      return directories
    })
  }

  /**
   * 轻量目录快照：同一只读事务读取方案列表投影、目录元数据、当前方案与版本。
   * 不读取任何方案正文，供列表/目录树/当前选中渲染使用。
   */
  async readCatalogSnapshot(): Promise<CalculatorCatalogSnapshot> {
    return this.runTransaction(
      ['schemeList', 'directories', 'meta', 'schemeQuarantineList'],
      'readonly',
      async (tx) => {
        const [listRecords, directoryRecords] = await Promise.all([
          requestToPromise(tx.objectStore('schemeList').getAll()) as Promise<SchemeListEntry[]>,
          requestToPromise(tx.objectStore('directories').getAll()) as Promise<
            CalculatorStorageDirectoryRecord[]
          >,
        ])
        const [currentSchemeId, storeRevision, quarantinedSchemes] = await Promise.all([
          readCurrentSchemeId(tx),
          readStoreRevision(tx),
          requestToPromise(tx.objectStore('schemeQuarantineList').getAll()) as Promise<SchemeQuarantineSummary[]>,
        ])
        const directories: Record<string, SchemeFolderMeta> = {}
        const folderRevisions: Record<string, number> = {}
        for (const record of directoryRecords) {
          folderRevisions[record.path] = record.revision
          if (record.path === '') continue
          directories[record.path] = { createdAt: record.createdAt, order: record.order }
        }
        const schemeRevisions: Record<string, number> = {}
        for (const record of listRecords) schemeRevisions[record.id] = record.revision
        return {
          schemeList: listRecords,
          quarantinedSchemes,
          directories,
          currentSchemeId,
          storeRevision,
          schemeRevisions,
          folderRevisions,
        }
      },
    )
  }

  /** 按 ID 批量读取正文（同一只读事务，只取请求的记录） */
  async readSchemes(ids: string[]): Promise<SchemeReadResult[]> {
    if (ids.length === 0) return []
    const read = async (tx: IDBTransaction) => {
      const records = await Promise.all([...new Set(ids)].map((id) =>
        requestToPromise(tx.objectStore('schemes').get(id)) as Promise<StoredSchemeRecord | undefined>,
      ))
      return records.filter((record) => record !== undefined)
    }
    const records = await this.runTransaction(['schemes'], 'readonly', read)
    if (!records.some(storedSchemeReason)) return records
    return this.runTransaction(ALL_STORAGE_STORES, 'readwrite', async (tx) => {
      const current = await read(tx)
      const isolated = await isolateDamagedStoredSchemes(tx, current)
      return current.filter((record) => !isolated.has(record.id))
    })
  }

  /**
   * 查找引用了指定普通招式（`slots[].prepared[].skillId`）的命名方案。
   * 这是删除个人招式提示专用的只读查询；普通列表不读取方案正文。
   */
  async listSchemeSkillReferences(skillId: string): Promise<SchemeSkillReference[]> {
    if (!skillId) return []
    return this.readWithQuarantine(['schemes'], async (tx, isolate) => {
      const records = (await requestToPromise(
        tx.objectStore('schemes').getAll(),
      )) as StoredSchemeRecord[]
      if (!isolate && records.some(storedSchemeReason)) return null
      const isolated = isolate ? await isolateDamagedStoredSchemes(tx, records) : new Set<string>()
      const references: SchemeSkillReference[] = []
      for (const record of records) {
        if (isolated.has(record.id)) continue
        const preparedIds = collectPreparedSkillInstanceIds(record.entry, skillId)
        if (preparedIds.length === 0) continue
        references.push({
          schemeId: record.id,
          name: record.entry.name,
          folder: record.entry.folder,
          preparedIds,
        })
      }
      return references
    })
  }
  async readCurrentSchemeId(): Promise<string | null> {
    return this.runTransaction(['meta'], 'readonly', async (tx) => readCurrentSchemeId(tx))
  }

  async readWorkingDraft(): Promise<WorkingDraftReadResult> {
    return this.runTransaction(['draft'], 'readonly', async (tx) => readDraftRecords(tx))
  }

  /** 恢复草稿：草稿、当前方案与草稿/当前 ID 引用方案在同一只读事务内读出 */
  async readRestoreSnapshot(): Promise<RestoreSnapshot> {
    const read = async (tx: IDBTransaction, isolate: boolean): Promise<RestoreSnapshot | null> => {
      let draftRead = await readDraftRecords(tx)
      let currentSchemeId = await readCurrentSchemeId(tx)
      const referencedSchemeId = draftRead.draft?.loadedSchemeId ?? currentSchemeId ?? ''
      let scheme: DamageCalcHistoryEntry | null = null
      let schemeRevision: number | null = null
      if (referencedSchemeId) {
        const record = (await requestToPromise(
          tx.objectStore('schemes').get(referencedSchemeId),
        )) as StoredSchemeRecord | undefined
        if (record && storedSchemeReason(record)) {
          if (!isolate) return null
          await isolateDamagedStoredSchemes(tx, [record])
          draftRead = await readDraftRecords(tx)
          currentSchemeId = await readCurrentSchemeId(tx)
        } else if (record) {
          scheme = record.entry
          schemeRevision = record.revision
        }
      }
      return {
        draft: draftRead.draft,
        draftRevision: draftRead.revision,
        currentSchemeId,
        referencedSchemeId,
        storeRevision: await readStoreRevision(tx),
        scheme,
        schemeRevision,
      }
    }
    return this.readWithQuarantine(['draft', 'meta', 'schemes'], read)
  }

  private async readWithQuarantine<T>(
    stores: StorageStoreName[],
    read: (tx: IDBTransaction, isolate: boolean) => Promise<T | null>,
  ): Promise<T> {
    const snapshot = await this.runTransaction(stores, 'readonly', (tx) => read(tx, false))
    if (snapshot !== null) return snapshot
    const repaired = await this.runTransaction(ALL_STORAGE_STORES, 'readwrite', (tx) => read(tx, true))
    if (repaired === null) throw new StorageTransactionError('隔离损坏方案后无法读取存档')
    return repaired
  }

  /** 一致的全量快照：导入、导出与人工恢复共用同一只读事务 */
  async readFullSnapshot(): Promise<CalculatorStorageSnapshot> {
    return this.readWithQuarantine(ALL_STORAGE_STORES, async (tx, isolate) => {
      const [schemeRecords, listRecords, directoryRecords, skillRecords, groupRecords] =
        await Promise.all([
          requestToPromise(tx.objectStore('schemes').getAll()) as Promise<StoredSchemeRecord[]>,
          requestToPromise(tx.objectStore('schemeList').getAll()) as Promise<SchemeListEntry[]>,
          requestToPromise(tx.objectStore('directories').getAll()) as Promise<
            CalculatorStorageDirectoryRecord[]
          >,
          requestToPromise(tx.objectStore('customSkills').getAll()) as Promise<Skill[]>,
          requestToPromise(tx.objectStore('customGroups').getAll()) as Promise<SkillGroup[]>,
        ])
      if (!isolate && schemeRecords.some(storedSchemeReason)) return null
      const isolated = isolate ? await isolateDamagedStoredSchemes(tx, schemeRecords) : new Set<string>()
      const [storeRevision, currentSchemeId, migrationRecord, draftRead] = await Promise.all([
        readStoreRevision(tx),
        readCurrentSchemeId(tx),
        readMigrationRecord(tx),
        readDraftRecords(tx),
      ])
      const dirs: Record<string, SchemeFolderMeta> = {}
      for (const record of directoryRecords) {
        if (record.path === '') continue
        dirs[record.path] = { createdAt: record.createdAt, order: record.order }
      }
      const schemes: Record<string, DamageCalcHistoryEntry> = {}
      for (const record of schemeRecords) {
        if (!isolated.has(record.id)) schemes[record.id] = record.entry
      }
      return {
        store: { version: SCHEME_STORE_VERSION, dirs, schemes },
        schemeList: listRecords.filter((record) => !isolated.has(record.id)),
        directories: dirs,
        currentSchemeId,
        draft: draftRead.draft,
        draftRevision: draftRead.revision,
        customSkills: skillRecords,
        customGroups: groupRecords,
        storeRevision,
        migrationCompleted: migrationRecord?.completed === true,
      }
    })
  }

  /** 自建招式与自建组一次读出 */
  async readCustomSkillsAndGroups(): Promise<{
    customSkills: Skill[]
    customGroups: SkillGroup[]
    customCatalogRevision: number
  }> {
    return this.runTransaction(['customSkills', 'customGroups', 'meta'], 'readonly', async (tx) => {
      const [customSkills, customGroups, customCatalogRevision] = await Promise.all([
        requestToPromise(tx.objectStore('customSkills').getAll()) as Promise<Skill[]>,
        requestToPromise(tx.objectStore('customGroups').getAll()) as Promise<SkillGroup[]>,
        readCustomCatalogRevision(tx),
      ])
      // 自建目录版本与招式/组在同一读事务返回，供调用方在提交事务内比对。
      return { customSkills, customGroups, customCatalogRevision }
    })
  }

  /** 草稿落盘：`full` 写主体与 slots；`slots-only` 只写 slots 与保存元数据；`body-only` 只写主体 */
  async saveWorkingDraft(input: SaveWorkingDraftInput): Promise<SaveWorkingDraftResult> {
    const writeMode = input.writeMode ?? 'full'
    return this.runTransaction(['draft', 'meta'], 'readwrite', async (tx) => {
      const storeRevision = await readStoreRevision(tx)
      const draftRead = await readDraftRecords(tx)
      const reference = input.draft.loadedSchemeId ? input.schemeReference : undefined
      const reviewedStoreRevision = reference?.confirmed ? input.expected?.storeRevision : undefined
      const expected = reference
        ? { ...input.expected, storeRevision: reviewedStoreRevision ?? reference.storeRevision ?? -1 }
        : input.expected
      throwIfConflicts(
        await collectVersionConflicts(tx, expected, {
          storeRevision,
          draftRevision: draftRead.revision,
        }),
      )
      // 目录变过时路径可能被复用；明确确认后仅保存编辑内容，不保留无法证实的关联。
      const unlink = reference != null && reference.storeRevision !== storeRevision
      const draft = unlink ? { ...input.draft, loadedSchemeId: '' } : input.draft
      const revision = nextRevision(draftRead.revision)
      const { savedAt } = writeDraftRecords(tx, draft, unlink ? 'full' : writeMode, revision, draftRead.draft)
      // 草稿单独落盘只推进草稿版本：不写整库版本，避免另一个标签页改草稿就让方案列表版本过时。
      return { savedAt, draftRevision: revision, storeRevision, ...(unlink ? { draftSchemeUnlinked: true } : {}) }
    })
  }

  /** 保存单份命名方案：正文、列表投影与目录版本在同一事务内更新 */
  async saveScheme(input: SaveSchemeInput): Promise<SaveSchemeResult> {
    return this.runTransaction(
      ['schemes', 'schemeList', 'directories', 'meta'],
      'readwrite',
      async (tx) => {
        const storeRevision = await readStoreRevision(tx)
        throwIfConflicts(
          await collectVersionConflicts(tx, input.expected, { storeRevision, draftRevision: 0 }),
        )
        const entry = input.entry
        const schemeStore = tx.objectStore('schemes')
        const existing = (await requestToPromise(schemeStore.get(entry.id))) as
          | StoredSchemeRecord
          | undefined
        if (existing && storedSchemeReason(existing)) throw new StorageTransactionError('方案已损坏，不能覆盖')
        const revision = storeRevision + 1
        schemeStore.put({ id: entry.id, revision, entry } satisfies StoredSchemeRecord)
        tx.objectStore('schemeList').put(buildSchemeListEntry(entry, revision))
        const folderRevisions: Record<string, number> = {}
        const folders = new Set<string>([entry.folder])
        if (existing && existing.entry.folder !== entry.folder) folders.add(existing.entry.folder)
        for (const folder of folders) {
          folderRevisions[folder] = await bumpFolderRevision(tx, folder, entry.savedAt, storeRevision + 1)
        }
        tx.objectStore('meta').put({
          key: META_STORE_REVISION,
          value: storeRevision + 1,
        } satisfies StoreRevisionRecord)
        return {
          entry,
          schemeRevision: revision,
          folderRevisions,
          storeRevision: storeRevision + 1,
        }
      },
    )
  }

  /**
   * P4C 用的批量提交：多个方案 / 目录 / 草稿 / 当前方案 / 自建招式与组在同一写事务中提交。
   * 只写传入的变更，不整库复制；任一请求失败或预期版本冲突都会整体回滚。
   */
  async commitChanges(input: CommitChangesInput): Promise<CommitChangesResult> {
    return this.runTransaction(ALL_STORAGE_STORES, 'readwrite', async (tx) => {
      const storeRevision = await readStoreRevision(tx)
      const draftRead = await readDraftRecords(tx)
      throwIfConflicts(
        await collectVersionConflicts(tx, input.expected, {
          storeRevision,
          draftRevision: draftRead.revision,
        }),
      )
      const changes = input.changes
      const nextCustomCatalogRevision = hasCustomCatalogMutations(changes)
        ? (await readCustomCatalogRevision(tx)) + 1
        : null
      const nextStoreRevision = storeRevision + 1
      const folderRevisions: Record<string, number> = {}
      const deletedFolderPaths = new Set(changes.directories?.delete ?? [])
      const bump = async (path: string, fallbackCreatedAt: number): Promise<void> => {
        // 同次事务已删除的目录不得因方案删除或父目录联动被 bump 重新创建。
        if (deletedFolderPaths.has(path)) return
        if (folderRevisions[path] != null) return
        folderRevisions[path] = await bumpFolderRevision(tx, path, fallbackCreatedAt, nextStoreRevision)
      }
      const directoryStore = tx.objectStore('directories')
      for (const directory of changes.directories?.put ?? []) {
        const existing = await readDirectoryRecord(tx, directory.path)
        const revision = nextStoreRevision
        directoryStore.put({
          path: directory.path,
          createdAt: directory.createdAt ?? existing?.createdAt ?? 0,
          order: directory.order ?? existing?.order ?? 0,
          revision,
        } satisfies CalculatorStorageDirectoryRecord)
        folderRevisions[directory.path] = revision
        if (directory.path !== '') await bump(parentFolderPath(directory.path), 0)
      }
      for (const path of changes.directories?.delete ?? []) {
        directoryStore.delete(path)
        delete folderRevisions[path]
        if (path !== '') await bump(parentFolderPath(path), 0)
      }
      const schemeStore = tx.objectStore('schemes')
      const listStore = tx.objectStore('schemeList')
      for (const id of changes.schemes?.delete ?? []) {
        const existing = (await requestToPromise(schemeStore.get(id))) as
          | StoredSchemeRecord
          | undefined
        if (existing && storedSchemeReason(existing)) throw new StorageTransactionError('方案已损坏，不能删除')
        schemeStore.delete(id)
        listStore.delete(id)
        if (existing) await bump(existing.entry.folder, existing.entry.savedAt)
      }
      for (const entry of changes.schemes?.put ?? []) {
        const existing = (await requestToPromise(schemeStore.get(entry.id))) as
          | StoredSchemeRecord
          | undefined
        if (existing && storedSchemeReason(existing)) throw new StorageTransactionError('方案已损坏，不能覆盖')
        const revision = nextStoreRevision
        schemeStore.put({ id: entry.id, revision, entry } satisfies StoredSchemeRecord)
        listStore.put(buildSchemeListEntry(entry, revision))
        await bump(entry.folder, entry.savedAt)
        if (existing && existing.entry.folder !== entry.folder) {
          await bump(existing.entry.folder, entry.savedAt)
        }
      }
      let draftRevision = draftRead.revision
      let draftSchemeReferenceChange: DraftSchemeReferenceChange | undefined
      if (changes.draft) {
        draftRevision = nextRevision(draftRead.revision)
        if (changes.draft.draft === null) {
          clearDraftRecords(tx, draftRevision)
        } else {
          writeDraftRecords(
            tx,
            changes.draft.draft,
            changes.draft.writeMode ?? 'full',
            draftRevision,
            draftRead.draft,
          )
        }
      }
      const previousDraft = draftRead.draft
      const previousSchemeId = previousDraft?.loadedSchemeId
      const referenceChanges = changes.draftSchemeReferenceChanges
      if (!changes.draft && previousDraft && previousSchemeId && referenceChanges
        && Object.hasOwn(referenceChanges, previousSchemeId)) {
        const nextSchemeId = referenceChanges[previousSchemeId]
        if (nextSchemeId !== undefined && nextSchemeId !== previousSchemeId) {
          draftRevision = nextRevision(draftRead.revision)
          writeDraftRecords(
            tx,
            { ...previousDraft, loadedSchemeId: nextSchemeId ?? '' },
            'body-only',
            draftRevision,
            previousDraft,
          )
          draftSchemeReferenceChange = {
            from: previousSchemeId,
            to: nextSchemeId,
            previousDraftRevision: draftRead.revision,
            draftRevision,
          }
        }
      }
      if (changes.currentSchemeId !== undefined) {
        tx.objectStore('meta').put({
          key: META_CURRENT_SCHEME_ID,
          value: changes.currentSchemeId,
        } satisfies CurrentSchemeIdRecord)
      }
      if (changes.customSkills) {
        const skillStore = tx.objectStore('customSkills')
        for (const skill of changes.customSkills.put ?? []) skillStore.put(skill)
        for (const id of changes.customSkills.delete ?? []) skillStore.delete(id)
      }
      if (changes.customGroups) {
        const groupStore = tx.objectStore('customGroups')
        for (const group of changes.customGroups.put ?? []) groupStore.put(group)
        for (const id of changes.customGroups.delete ?? []) groupStore.delete(id)
      }
      for (const record of changes.quarantine ?? []) putQuarantine(tx, record)
      if (nextCustomCatalogRevision != null) {
        tx.objectStore('meta').put({
          key: META_CUSTOM_CATALOG_REVISION,
          value: nextCustomCatalogRevision,
        } satisfies CustomCatalogRevisionRecord)
      }
      tx.objectStore('meta').put({
        key: META_STORE_REVISION,
        value: nextStoreRevision,
      } satisfies StoreRevisionRecord)
      return { storeRevision: nextStoreRevision, draftRevision, ...(draftSchemeReferenceChange ? { draftSchemeReferenceChange } : {}) }
    })
  }

  /**
   * P3 一次性初始化：同一读写事务内检查完成标记、复核旧档、写入完整数据并登记标记。
   * 已完成时直接保留现有库；`verifyLegacySnapshot` 抛错即中止事务且不写任何数据。
   */
  async initializeMigration(input: InitializeMigrationInput): Promise<InitializeMigrationResult> {
    return this.runTransaction(ALL_STORAGE_STORES, 'readwrite', async (tx) => {
      const migration = await readMigrationRecord(tx)
      if (migration?.completed) return { initialized: false, alreadyCompleted: true }
      const storeRevision = await readStoreRevision(tx)
      const clearTargets: StorageStoreName[] = [
        'schemes',
        'schemeList',
        'directories',
        'draft',
        'customSkills',
        'customGroups',
      ]
      for (const storeName of clearTargets) await clearObjectStore(tx, storeName)
      const now = Date.now()
      const directoryStore = tx.objectStore('directories')
      directoryStore.put({
        path: '',
        createdAt: 0,
        order: 0,
        revision: 1,
      } satisfies CalculatorStorageDirectoryRecord)
      const dirs = input.data.store.dirs
      for (const [path, meta] of Object.entries(dirs)) {
        directoryStore.put({
          path,
          createdAt: meta.createdAt,
          order: meta.order,
          revision: 1,
        } satisfies CalculatorStorageDirectoryRecord)
      }
      const schemeStore = tx.objectStore('schemes')
      const listStore = tx.objectStore('schemeList')
      for (const entry of Object.values(input.data.store.schemes)) {
        schemeStore.put({ id: entry.id, revision: 1, entry } satisfies StoredSchemeRecord)
        listStore.put(buildSchemeListEntry(entry, 1))
        if (entry.folder !== '' && !hasOwn(dirs, entry.folder)) {
          directoryStore.put({
            path: entry.folder,
            createdAt: entry.savedAt,
            order: 0,
            revision: 1,
          } satisfies CalculatorStorageDirectoryRecord)
        }
      }
      for (const record of input.data.quarantine ?? []) putQuarantine(tx, record)
      if (input.data.draft) writeDraftRecords(tx, input.data.draft, 'full', 1)
      tx.objectStore('meta').put({
        key: META_CURRENT_SCHEME_ID,
        value: input.data.loadedSchemeId ?? null,
      } satisfies CurrentSchemeIdRecord)
      for (const skill of input.data.customSkills ?? []) tx.objectStore('customSkills').put(skill)
      for (const group of input.data.customGroups ?? []) tx.objectStore('customGroups').put(group)
      // 所有写入都已安排、完成标记写入之前才同步复核旧键原始值：与采集值不同即中止事务
      // （Spec §3.3），由调用方回到等待确认状态。
      input.verifyLegacySnapshot?.()
      tx.objectStore('meta').put({
        key: META_MIGRATION,
        completed: true,
        completedAt: now,
      } satisfies MigrationRecord)
      tx.objectStore('meta').put({
        key: META_STORE_REVISION,
        value: storeRevision + 1,
      } satisfies StoreRevisionRecord)
      return { initialized: true, alreadyCompleted: false }
    })
  }
}

/** 目录版本 +1；目录记录不存在时补一条（方案所在目录始终有版本可核对） */
async function bumpFolderRevision(
  tx: IDBTransaction,
  path: string,
  fallbackCreatedAt: number,
  revisionOverride?: number,
): Promise<number> {
  const existing = await readDirectoryRecord(tx, path)
  const revision = revisionOverride ?? nextRevision(existing?.revision)
  tx.objectStore('directories').put(
    existing
      ? { ...existing, revision }
      : { path, createdAt: fallbackCreatedAt, order: 0, revision },
  )
  return revision
}

let defaultCalculatorStorage: CalculatorStorage | null = null

/** 应用共享的默认实例（同一 IndexedDB 数据库，惰性打开） */
export function getDefaultCalculatorStorage(): CalculatorStorage {
  if (!defaultCalculatorStorage) defaultCalculatorStorage = new CalculatorStorage()
  return defaultCalculatorStorage
}

/** 测试或隔离环境用的独立实例 */
export function createCalculatorStorage(options: CalculatorStorageOptions = {}): CalculatorStorage {
  return new CalculatorStorage(options)
}
