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
  /** 3 = 当前产品默认（v4 生命周期全部入口验证前保持）；4 = 方案身份生命周期入口 */
  schemaVersion?: 3 | 4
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

export function buildSchemeListEntry(entry: DamageCalcHistoryEntry, revision: number): SchemeListEntry {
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
/**
 * 未登记迁移标记的 v4 是否已有任何业务内容（目录根记录不算）。
 * 首次启动写入前用它守住「不清库、不覆盖已有数据」的边界。
 */
async function hasExistingV4Content(tx: IDBTransaction): Promise<boolean> {
  const [
    schemeKeys,
    listKeys,
    draftKeys,
    skillKeys,
    groupKeys,
    quarantineKeys,
    directoryKeys,
  ] = await Promise.all([
    requestToPromise(tx.objectStore('schemes').getAllKeys()),
    requestToPromise(tx.objectStore('schemeList').getAllKeys()),
    requestToPromise(tx.objectStore('draft').getAllKeys()),
    requestToPromise(tx.objectStore('customSkills').getAllKeys()),
    requestToPromise(tx.objectStore('customGroups').getAllKeys()),
    requestToPromise(tx.objectStore('schemeQuarantine').getAllKeys()),
    requestToPromise(tx.objectStore('directories').getAllKeys()),
  ])
  return schemeKeys.length > 0 || listKeys.length > 0 || draftKeys.length > 0
    || skillKeys.length > 0 || groupKeys.length > 0 || quarantineKeys.length > 0
    || directoryKeys.some((key) => key !== '')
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

export type CalculatorV4WriteRejectionReason =
  | 'v3-instance'
  | 'legacy-entry-v4'
  | 'non-local-scheme-id'
  | 'scheme-missing'
  | 'source-location-mismatch'
  | 'location-conflict'
  | 'target-folder-missing'
  | 'source-folder-missing'
  | 'draft-revision-required'
  | 'invalid-location'

/**
 * v4 正式写事务拒绝：携带机器可读原因，禁止调用方把失败当成可忽略的空操作。
 * 版本实际不一致仍抛 `StorageVersionConflictError`，便于页面读取冲突时的当前值。
 */
export class CalculatorV4WriteRejectedError extends Error {
  readonly reason: CalculatorV4WriteRejectionReason

  constructor(reason: CalculatorV4WriteRejectionReason, message: string) {
    super(message)
    this.name = 'CalculatorV4WriteRejectedError'
    this.reason = reason
  }
}

/**
 * 未登记迁移完成标记的 v4 库已有内容：不清库、也不用旧键覆盖，交由调用方可见地失败并保留。
 */
export class CalculatorV4InitializationConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CalculatorV4InitializationConflictError'
  }
}
type SchemeIdentityModule = typeof import('./calculatorSchemeIdentityMigration')
let schemeIdentityModulePromise: Promise<SchemeIdentityModule> | null = null

/** 延迟加载身份模块，避免与 calculatorSchemeIdentityMigration 的静态循环依赖。 */
function loadSchemeIdentityModule(): Promise<SchemeIdentityModule> {
  if (!schemeIdentityModulePromise) {
    schemeIdentityModulePromise = import('./calculatorSchemeIdentityMigration')
  }
  return schemeIdentityModulePromise
}

export interface CalculatorV4FolderRevisionExpectation {
  path: string
  revision: number
}

export interface CalculatorV4CreateSchemeInput {
  /** 正文草稿；其中的 `id` 一律忽略，由本机重新分配 */
  entry: DamageCalcHistoryEntry
  /** 目标目录及必要父目录的版本；只核对真正依赖的位置，不核对整库 */
  expectedFolderRevisions?: CalculatorV4FolderRevisionExpectation[]
  /** 测试注入的 ID 生成器 */
  generateId?: () => string
  maxIdAttempts?: number
  /** 新建同时把本机新 ID 设为当前项（默认恢复项） */
  makeCurrent?: boolean
  /** 同一次新建事务可附带完整工作草稿；必须核对草稿版本 */
  draft?: DamageCalcWorkingDraft
  draftWriteMode?: DraftWriteMode
  expectedDraftRevision?: number
}

export interface CalculatorV4CreateSchemeResult {
  entry: DamageCalcHistoryEntry
  schemeRevision: number
  folderRevisions: Record<string, number>
  storeRevision: number
  currentSchemeId?: string | null
  draftRevision?: number | null
  draftSchemeUnlinked?: true
}

export interface CalculatorV4OverwriteSchemeInput {
  /** 必须显式给出本机 UUID；旧路径键、导入 ID 一律拒绝 */
  schemeId: string
  entry: DamageCalcHistoryEntry
  expectedSchemeRevision: number
  expectedFolderRevisions?: CalculatorV4FolderRevisionExpectation[]
  /** 同一次动作可选保存草稿；提供草稿时必须同时核对草稿版本 */
  draft?: DamageCalcWorkingDraft
  draftWriteMode?: DraftWriteMode
  expectedDraftRevision?: number
  /** 覆盖成功后把本机目标 ID 设为当前项 */
  makeCurrent?: boolean
}

export interface CalculatorV4OverwriteSchemeResult {
  entry: DamageCalcHistoryEntry
  schemeRevision: number
  storeRevision: number
  draftRevision: number | null
  draftSchemeUnlinked?: true
  currentSchemeId?: string | null
}

/** 明确加载 / 新建 / 清空时，把当前项与完整草稿放进同一个 v4 事务。 */
export interface CalculatorV4SelectSchemeInput {
  /** null 表示清空当前关联；非 null 只接受本机 UUID */
  schemeId: string | null
  expectedSchemeRevision?: number
  draft?: DamageCalcWorkingDraft
  draftWriteMode?: DraftWriteMode
  expectedDraftRevision?: number
}

export interface CalculatorV4SelectSchemeResult {
  currentSchemeId: string | null
  schemeRevision: number | null
  draftRevision: number | null
  savedAt?: number
  draftSchemeUnlinked?: true
  storeRevision: number
}
export interface CalculatorV4SaveDraftInput {
  draft: DamageCalcWorkingDraft
  expectedDraftRevision: number
  writeMode?: DraftWriteMode
}

export type CalculatorV4DraftSourceStatus =
  | 'none'
  | 'kept'
  | 'unlinked-missing'
  | 'unlinked-invalid-id'

export interface CalculatorV4SaveDraftResult {
  savedAt: number
  draftRevision: number
  loadedSchemeId: string
  sourceStatus: CalculatorV4DraftSourceStatus
  draftSchemeUnlinked?: true
}

export interface CalculatorV4RelocateSchemeInput {
  schemeId: string
  /** 命令冻结的当前位置；与事务内现有位置不一致时不写 */
  from: { folder: string; name: string }
  to: { folder: string; name: string; order?: number }
  expected: {
    schemeRevision: number
    sourceFolderRevision: number
    targetFolderRevision: number
  }
}

export interface CalculatorV4RelocateSchemeResult {
  entry: DamageCalcHistoryEntry
  schemeRevision: number
  folderRevisions: Record<string, number>
  storeRevision: number
}

function normalizeV4Folder(folder: string): string {
  const trimmed = String(folder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return trimmed ? `/${trimmed}` : ''
}

function normalizeV4Name(name: string): string {
  return String(name ?? '').trim()
}

function assertV4LocalSchemeId(
  identity: SchemeIdentityModule,
  schemeId: string,
  action: string,
): void {
  if (!identity.isLocalSchemeIdentityId(schemeId)) {
    throw new CalculatorV4WriteRejectedError(
      'non-local-scheme-id',
      `${action} 只接受本机 UUID，收到「${schemeId}」；导入 ID 或旧路径键不能作为本机目标`,
    )
  }
}

async function readV4SchemeList(tx: IDBTransaction): Promise<SchemeListEntry[]> {
  return requestToPromise(tx.objectStore('schemeList').getAll()) as Promise<SchemeListEntry[]>
}

async function findV4LocationOccupant(
  tx: IDBTransaction,
  folder: string,
  name: string,
  excludeId?: string,
): Promise<SchemeListEntry | null> {
  const targetFolder = normalizeV4Folder(folder)
  const targetName = normalizeV4Name(name)
  for (const record of await readV4SchemeList(tx)) {
    if (record.id === excludeId) continue
    if (normalizeV4Folder(record.folder) !== targetFolder) continue
    if (normalizeV4Name(record.name) === targetName) return record
  }
  return null
}

async function readV4SchemeRecord(
  tx: IDBTransaction,
  schemeId: string,
): Promise<StoredSchemeRecord | null> {
  const record = (await requestToPromise(tx.objectStore('schemes').get(schemeId))) as
    | StoredSchemeRecord
    | undefined
  if (!record || storedSchemeReason(record)) return null
  return record
}
interface V4DraftSourceResolution {
  draft: DamageCalcWorkingDraft
  loadedSchemeId: string
  status: CalculatorV4DraftSourceStatus
}

/** 只按 UUID 精确查来源；来源不存在或不是本机 UUID 时仅解绑，绝不按位置改绑新方案。 */
async function resolveV4DraftSource(
  tx: IDBTransaction,
  identity: SchemeIdentityModule,
  draft: DamageCalcWorkingDraft,
): Promise<V4DraftSourceResolution> {
  const sourceId = typeof draft.loadedSchemeId === 'string' ? draft.loadedSchemeId : ''
  if (!sourceId) return { draft, loadedSchemeId: '', status: 'none' }
  if (!identity.isLocalSchemeIdentityId(sourceId)) {
    return { draft: { ...draft, loadedSchemeId: '' }, loadedSchemeId: '', status: 'unlinked-invalid-id' }
  }
  if (!(await readV4SchemeRecord(tx, sourceId))) {
    return { draft: { ...draft, loadedSchemeId: '' }, loadedSchemeId: '', status: 'unlinked-missing' }
  }
  return { draft, loadedSchemeId: sourceId, status: 'kept' }
}

async function writeV4Draft(
  tx: IDBTransaction,
  identity: SchemeIdentityModule,
  draft: DamageCalcWorkingDraft,
  mode: DraftWriteMode,
  revision: number,
  previousDraft: DamageCalcWorkingDraft | null,
) {
  // 仅保存流程时，来源仍属于已落盘的草稿正文，不能被本次流程写入改绑。
  const slotsOnly = mode === 'slots-only' && previousDraft !== null
  const source = await resolveV4DraftSource(tx, identity, slotsOnly ? previousDraft : draft)
  const saved = writeDraftRecords(tx, slotsOnly ? draft : source.draft, mode, revision, previousDraft)
  if (slotsOnly && source.draft !== previousDraft) {
    const { body } = splitDraft(source.draft)
    tx.objectStore('draft').put({ part: DRAFT_BODY_PART, body } satisfies DraftBodyRecord)
  }
  return { ...saved, source }
}

function throwV4SchemeRevisionConflict(schemeId: string, expected: number, actual: number): never {
  throw new StorageVersionConflictError([
    { scope: 'scheme', key: schemeId, expected, actual },
  ])
}

function throwV4FolderRevisionConflict(path: string, expected: number, actual: number): never {
  throw new StorageVersionConflictError([
    { scope: 'folder', key: path, expected, actual },
  ])
}

function assertV4ExpectedFolderRevision(
  record: CalculatorStorageDirectoryRecord | undefined,
  path: string,
  expected: number,
): void {
  const actual = record?.revision ?? 0
  if (actual !== expected) throwV4FolderRevisionConflict(path, expected, actual)
}

function createSchemeInV4Transaction(
  tx: IDBTransaction,
  identity: SchemeIdentityModule,
  input: CalculatorV4CreateSchemeInput,
): Promise<CalculatorV4CreateSchemeResult> {
  return (async () => {
    const folder = normalizeV4Folder(input.entry.folder)
    const name = normalizeV4Name(input.entry.name)
    if (!name) {
      throw new CalculatorV4WriteRejectedError('invalid-location', '新建方案缺少名称，未写入')
    }
    for (const expected of input.expectedFolderRevisions ?? []) {
      assertV4ExpectedFolderRevision(
        await readDirectoryRecord(tx, expected.path), expected.path, expected.revision)
    }
    if (folder !== '' && !(await readDirectoryRecord(tx, folder))) {
      throw new CalculatorV4WriteRejectedError(
        'target-folder-missing', `目标目录 ${folder} 不存在，未写入`)
    }
    if (await findV4LocationOccupant(tx, folder, name)) {
      throw new CalculatorV4WriteRejectedError(
        'location-conflict', `位置 ${folder || '/'} / ${name} 已被占用，新建不转成覆盖`)
    }
    const storeRevision = await readStoreRevision(tx)
    const nextStoreRevision = storeRevision + 1
    const insertOptions = input.generateId
      ? { generateId: input.generateId, ...(input.maxIdAttempts != null ? { maxAttempts: input.maxIdAttempts } : {}) }
      : { ...(input.maxIdAttempts != null ? { maxAttempts: input.maxIdAttempts } : {}) }
    const record = await identity.insertNewSchemeWithIdentity(
      tx.objectStore('schemes'),
      { ...input.entry, id: '', folder, name },
      insertOptions,
    )
    tx.objectStore('schemeList').add(buildSchemeListEntry(record.entry, record.revision))
    const folderRevisions: Record<string, number> = {
      [folder]: await bumpFolderRevision(tx, folder, record.entry.savedAt, nextStoreRevision),
    }
    let currentSchemeId: string | null | undefined
    if (input.makeCurrent) {
      currentSchemeId = record.entry.id
      tx.objectStore('meta').put({
        key: META_CURRENT_SCHEME_ID, value: currentSchemeId,
      } satisfies CurrentSchemeIdRecord)
    }
    let draftRevision: number | null | undefined
    let draftSchemeUnlinked = false
    if (input.draft) {
      if (input.expectedDraftRevision == null) {
        throw new CalculatorV4WriteRejectedError(
          'draft-revision-required', '同一次新建附带草稿时必须提供已核对的草稿版本')
      }
      const draftRead = await readDraftRecords(tx)
      if (draftRead.revision !== input.expectedDraftRevision) {
        throwIfConflicts([{
          scope: 'draft', key: '', expected: input.expectedDraftRevision, actual: draftRead.revision,
        }])
      }
      draftRevision = nextRevision(draftRead.revision)
      const draftToWrite: DamageCalcWorkingDraft = input.makeCurrent
        ? { ...input.draft, loadedSchemeId: record.entry.id }
        : input.draft
      const { source } = await writeV4Draft(
        tx, identity, draftToWrite, input.draftWriteMode ?? 'full', draftRevision, draftRead.draft)
      draftSchemeUnlinked = source.status === 'unlinked-missing' || source.status === 'unlinked-invalid-id'
    }
    tx.objectStore('meta').put({
      key: META_STORE_REVISION, value: nextStoreRevision,
    } satisfies StoreRevisionRecord)
    return {
      entry: record.entry,
      schemeRevision: record.revision,
      folderRevisions,
      storeRevision: nextStoreRevision,
      ...(currentSchemeId !== undefined ? { currentSchemeId } : {}),
      ...(draftRevision !== undefined ? { draftRevision } : {}),
      ...(draftSchemeUnlinked ? { draftSchemeUnlinked: true as const } : {}),
    }
  })()
}
function overwriteSchemeInV4Transaction(
  tx: IDBTransaction,
  identity: SchemeIdentityModule,
  input: CalculatorV4OverwriteSchemeInput,
): Promise<CalculatorV4OverwriteSchemeResult> {
  return (async () => {
    assertV4LocalSchemeId(identity, input.schemeId, '覆盖方案')
    const existing = await readV4SchemeRecord(tx, input.schemeId)
    if (!existing) {
      throw new CalculatorV4WriteRejectedError(
        'scheme-missing', `方案 ${input.schemeId} 已不存在，覆盖未写入且不重定向`)
    }
    if (existing.revision !== input.expectedSchemeRevision) {
      throwV4SchemeRevisionConflict(input.schemeId, input.expectedSchemeRevision, existing.revision)
    }
    for (const expected of input.expectedFolderRevisions ?? []) {
      assertV4ExpectedFolderRevision(
        await readDirectoryRecord(tx, expected.path), expected.path, expected.revision)
    }
    let draftRevision: number | null = null
    let draftSchemeUnlinked = false
    if (input.draft) {
      if (input.expectedDraftRevision == null) {
        throw new CalculatorV4WriteRejectedError(
          'draft-revision-required', '同一次覆盖附带草稿时必须提供已核对的草稿版本')
      }
      const draftRead = await readDraftRecords(tx)
      if (draftRead.revision !== input.expectedDraftRevision) {
        throwIfConflicts([{
          scope: 'draft', key: '', expected: input.expectedDraftRevision, actual: draftRead.revision,
        }])
      }
      draftRevision = nextRevision(draftRead.revision)
      const draftToWrite: DamageCalcWorkingDraft = input.makeCurrent
        ? { ...input.draft, loadedSchemeId: input.schemeId }
        : input.draft
      const { source } = await writeV4Draft(
        tx, identity, draftToWrite, input.draftWriteMode ?? 'full', draftRevision, draftRead.draft)
      draftSchemeUnlinked = source.status === 'unlinked-missing' || source.status === 'unlinked-invalid-id'
    }
    if (input.makeCurrent) {
      tx.objectStore('meta').put({
        key: META_CURRENT_SCHEME_ID, value: input.schemeId,
      } satisfies CurrentSchemeIdRecord)
    }
    const entry: DamageCalcHistoryEntry = {
      ...input.entry,
      id: input.schemeId,
      // 覆盖按事务内现有位置落盘，保留其他页面已提交的改名或移动。
      folder: existing.entry.folder,
      name: existing.entry.name,
      order: existing.entry.order,
    }
    const schemeRevision = nextRevision(existing.revision)
    tx.objectStore('schemes').put({ id: input.schemeId, revision: schemeRevision, entry })
    tx.objectStore('schemeList').put(buildSchemeListEntry(entry, schemeRevision))
    const storeRevision = (await readStoreRevision(tx)) + 1
    tx.objectStore('meta').put({ key: META_STORE_REVISION, value: storeRevision } satisfies StoreRevisionRecord)
    return {
      entry,
      schemeRevision,
      storeRevision,
      draftRevision,
      ...(input.makeCurrent ? { currentSchemeId: input.schemeId } : {}),
      ...(draftSchemeUnlinked ? { draftSchemeUnlinked: true as const } : {}),
    }
  })()
}

function selectSchemeInV4Transaction(
  tx: IDBTransaction,
  identity: SchemeIdentityModule,
  input: CalculatorV4SelectSchemeInput,
): Promise<CalculatorV4SelectSchemeResult> {
  return (async () => {
    let schemeRevision: number | null = null
    if (input.schemeId !== null) {
      assertV4LocalSchemeId(identity, input.schemeId, '选择当前方案')
      const existing = await readV4SchemeRecord(tx, input.schemeId)
      if (!existing) {
        throw new CalculatorV4WriteRejectedError(
          'scheme-missing', `方案 ${input.schemeId} 已不存在，当前项未切换`)
      }
      if (input.expectedSchemeRevision != null && existing.revision !== input.expectedSchemeRevision) {
        throwV4SchemeRevisionConflict(input.schemeId, input.expectedSchemeRevision, existing.revision)
      }
      schemeRevision = existing.revision
    }
    let draftRevision: number | null = null
    let savedAt: number | undefined
    let draftSchemeUnlinked = false
    if (input.draft) {
      if (input.expectedDraftRevision == null) {
        throw new CalculatorV4WriteRejectedError(
          'draft-revision-required', '切换当前项并保存草稿时必须提供已核对的草稿版本')
      }
      const draftRead = await readDraftRecords(tx)
      if (draftRead.revision !== input.expectedDraftRevision) {
        throwIfConflicts([{
          scope: 'draft', key: '', expected: input.expectedDraftRevision, actual: draftRead.revision,
        }])
      }
      draftRevision = nextRevision(draftRead.revision)
      const draftToWrite: DamageCalcWorkingDraft = {
        ...input.draft,
        loadedSchemeId: input.schemeId ?? '',
      }
      const saved = await writeV4Draft(
        tx, identity, draftToWrite, input.draftWriteMode ?? 'full', draftRevision, draftRead.draft)
      savedAt = saved.savedAt
      draftSchemeUnlinked = saved.source.status === 'unlinked-missing'
        || saved.source.status === 'unlinked-invalid-id'
    }
    tx.objectStore('meta').put({
      key: META_CURRENT_SCHEME_ID, value: input.schemeId,
    } satisfies CurrentSchemeIdRecord)
    const storeRevision = (await readStoreRevision(tx)) + 1
    tx.objectStore('meta').put({
      key: META_STORE_REVISION, value: storeRevision,
    } satisfies StoreRevisionRecord)
    return {
      currentSchemeId: input.schemeId,
      schemeRevision,
      draftRevision,
      ...(savedAt !== undefined ? { savedAt } : {}),
      ...(draftSchemeUnlinked ? { draftSchemeUnlinked: true as const } : {}),
      storeRevision,
    }
  })()
}
function saveDraftInV4Transaction(
  tx: IDBTransaction,
  identity: SchemeIdentityModule,
  input: CalculatorV4SaveDraftInput,
): Promise<CalculatorV4SaveDraftResult> {
  return (async () => {
    const draftRead = await readDraftRecords(tx)
    if (draftRead.revision !== input.expectedDraftRevision) {
      throwIfConflicts([{
        scope: 'draft', key: '', expected: input.expectedDraftRevision, actual: draftRead.revision,
      }])
    }
    const revision = nextRevision(draftRead.revision)
    const { savedAt, source } = await writeV4Draft(
      tx, identity, input.draft, input.writeMode ?? 'full', revision, draftRead.draft)
    const unlinked = source.status === 'unlinked-missing' || source.status === 'unlinked-invalid-id'
    return {
      savedAt,
      draftRevision: revision,
      loadedSchemeId: source.loadedSchemeId,
      sourceStatus: source.status,
      ...(unlinked ? { draftSchemeUnlinked: true as const } : {}),
    }
  })()
}
function relocateSchemeInV4Transaction(
  tx: IDBTransaction,
  identity: SchemeIdentityModule,
  input: CalculatorV4RelocateSchemeInput,
): Promise<CalculatorV4RelocateSchemeResult> {
  return (async () => {
    assertV4LocalSchemeId(identity, input.schemeId, '改名/移动方案')
    const existing = await readV4SchemeRecord(tx, input.schemeId)
    if (!existing) {
      throw new CalculatorV4WriteRejectedError(
        'scheme-missing', `方案 ${input.schemeId} 已不存在，改名/移动未写入`)
    }
    if (existing.revision !== input.expected.schemeRevision) {
      throwV4SchemeRevisionConflict(input.schemeId, input.expected.schemeRevision, existing.revision)
    }
    const fromFolder = normalizeV4Folder(input.from.folder)
    const fromName = normalizeV4Name(input.from.name)
    if (normalizeV4Folder(existing.entry.folder) !== fromFolder
      || normalizeV4Name(existing.entry.name) !== fromName) {
      throw new CalculatorV4WriteRejectedError(
        'source-location-mismatch', `方案 ${input.schemeId} 已不在命令冻结的位置，未写入`)
    }
    const toFolder = normalizeV4Folder(input.to.folder)
    const toName = normalizeV4Name(input.to.name)
    if (!toName) {
      throw new CalculatorV4WriteRejectedError('invalid-location', '目标方案缺少名称，未写入')
    }
    const sourceDirectory = await readDirectoryRecord(tx, fromFolder)
    if (fromFolder !== '' && !sourceDirectory) {
      throw new CalculatorV4WriteRejectedError(
        'source-folder-missing', `来源目录 ${fromFolder} 已不存在，未写入`)
    }
    const targetDirectory = fromFolder === toFolder ? sourceDirectory : await readDirectoryRecord(tx, toFolder)
    if (toFolder !== '' && !targetDirectory) {
      throw new CalculatorV4WriteRejectedError(
        'target-folder-missing', `目标目录 ${toFolder} 已不存在，未写入`)
    }
    assertV4ExpectedFolderRevision(sourceDirectory, fromFolder, input.expected.sourceFolderRevision)
    assertV4ExpectedFolderRevision(targetDirectory, toFolder, input.expected.targetFolderRevision)
    if (await findV4LocationOccupant(tx, toFolder, toName, input.schemeId)) {
      throw new CalculatorV4WriteRejectedError(
        'location-conflict', `目标位置 ${toFolder || '/'} / ${toName} 已被占用，未写入`)
    }
    const storeRevision = (await readStoreRevision(tx)) + 1
    const entry: DamageCalcHistoryEntry = {
      ...existing.entry,
      folder: toFolder,
      name: toName,
      ...(input.to.order != null ? { order: input.to.order } : {}),
    }
    // 纯改名/移动保留 UUID 与正文版本；草稿和当前项都引用同一个 ID，无需改写。
    tx.objectStore('schemes').put({ id: input.schemeId, revision: existing.revision, entry })
    tx.objectStore('schemeList').put(buildSchemeListEntry(entry, existing.revision))
    const folderRevisions: Record<string, number> = {}
    folderRevisions[fromFolder] = await bumpFolderRevision(
      tx, fromFolder, existing.entry.savedAt, storeRevision)
    if (toFolder === fromFolder) {
      folderRevisions[toFolder] = folderRevisions[fromFolder]!
    } else {
      folderRevisions[toFolder] = await bumpFolderRevision(
        tx, toFolder, existing.entry.savedAt, storeRevision)
    }
    tx.objectStore('meta').put({ key: META_STORE_REVISION, value: storeRevision } satisfies StoreRevisionRecord)
    return { entry, schemeRevision: existing.revision, folderRevisions, storeRevision }
  })()
}

export interface CalculatorV4BatchCreateSchemeInput {
  /** 调用方临时定位键，不写入存储；用于把事务实际分配的本机 UUID 对回调用方条目 */
  clientKey: string
  entry: DamageCalcHistoryEntry
}

export interface CalculatorV4BatchUpdateSchemeInput {
  schemeId: string
  expectedSchemeRevision: number
  entry: DamageCalcHistoryEntry
}

export interface CalculatorV4BatchDeleteSchemeInput {
  schemeId: string
  expectedSchemeRevision?: number
}
/** 仅移动位置/次序：保留本机 UUID 与正文版本，不推进 schemeRevision。 */
export interface CalculatorV4BatchRelocateSchemeInput {
  schemeId: string
  from: { folder: string; name: string }
  to: { folder: string; name: string; order?: number }
  /** 命令冻结的正文版本；只用于确认目标身份冲突，不因位置变化推进。 */
  expectedSchemeRevision?: number
}

export interface CalculatorV4BatchDirectoryDeleteInput {
  path: string
  expectedRevision?: number
}

/**
 * v4 身份批量事务输入：新增只 add（事务内分配本机 UUID），修改/删除/当前项只接受本机 UUID。
 * 目录、草稿、自建招式/组与隔离记录与方案同一事务提交；只写显式提供的操作。
 */
export interface CalculatorV4BatchCommitInput {
  createSchemes?: CalculatorV4BatchCreateSchemeInput[]
  updateSchemes?: CalculatorV4BatchUpdateSchemeInput[]
  deleteSchemes?: CalculatorV4BatchDeleteSchemeInput[]
  directories?: {
    put?: CalculatorStorageDirectoryWrite[]
    delete?: CalculatorV4BatchDirectoryDeleteInput[]
  }
  draft?: { draft: DamageCalcWorkingDraft | null; writeMode?: DraftWriteMode }
  /** 只改位置/次序的批量移动（保留 UUID 与正文版本） */
  relocateSchemes?: CalculatorV4BatchRelocateSchemeInput[]
  /** 删除方案后若工作草稿来源已不存在，仅解绑来源并保留正文 */
  unlinkDeletedDraftSource?: boolean
  /** 明确本机当前项；null 表示清空 */
  currentSchemeId?: string | null
  /** 本次 createSchemes 中的 clientKey：事务内解析为该新记录的实际本机 UUID 后设为当前项 */
  currentSchemeClientKey?: string
  customSkills?: { put?: Skill[]; delete?: string[] }
  customGroups?: { put?: SkillGroup[]; delete?: string[] }
  quarantine?: SchemeQuarantineRecord[]
  expected?: ExpectedStorageVersions
  generateId?: () => string
  maxIdAttempts?: number
}

export interface CalculatorV4BatchCreatedScheme {
  clientKey: string
  entry: DamageCalcHistoryEntry
  schemeRevision: number
}

export interface CalculatorV4BatchUpdatedScheme {
  schemeId: string
  entry: DamageCalcHistoryEntry
  schemeRevision: number
}

export interface CalculatorV4BatchCommitResult {
  storeRevision: number
  draftRevision: number
  created: CalculatorV4BatchCreatedScheme[]
  updated: CalculatorV4BatchUpdatedScheme[]
  deleted: string[]
  folderRevisions: Record<string, number>
  currentSchemeId?: string | null
  draftSchemeUnlinked?: true
  draftSchemeReferenceChange?: DraftSchemeReferenceChange
}

function commitV4IdentityBatchInTransaction(
  tx: IDBTransaction,
  identity: SchemeIdentityModule,
  input: CalculatorV4BatchCommitInput,
): Promise<CalculatorV4BatchCommitResult> {
  return (async () => {
    const storeRevision = await readStoreRevision(tx)
    const draftRead = await readDraftRecords(tx)
    throwIfConflicts(
      await collectVersionConflicts(tx, input.expected, {
        storeRevision,
        draftRevision: draftRead.revision,
      }),
    )
    const nextStoreRevision = storeRevision + 1
    const folderRevisions: Record<string, number> = {}
    const deletedFolderPaths = new Set<string>()
    for (const item of input.directories?.delete ?? []) {
      deletedFolderPaths.add(normalizeV4Folder(item.path))
    }
    const bump = async (path: string, fallbackCreatedAt: number): Promise<void> => {
      // 同次事务已删除的目录不得因方案删除或父目录联动被 bump 重新创建。
      if (deletedFolderPaths.has(path)) return
      if (folderRevisions[path] != null) return
      folderRevisions[path] = await bumpFolderRevision(tx, path, fallbackCreatedAt, nextStoreRevision)
    }
    const directoryStore = tx.objectStore('directories')
    for (const item of input.directories?.delete ?? []) {
      const path = normalizeV4Folder(item.path)
      if (path === '') {
        throw new CalculatorV4WriteRejectedError('invalid-location', '根目录不能删除，未写入')
      }
      const existing = await readDirectoryRecord(tx, path)
      if (item.expectedRevision != null) {
        const actual = existing?.revision ?? 0
        if (actual !== item.expectedRevision) throwV4FolderRevisionConflict(path, item.expectedRevision, actual)
      }
      directoryStore.delete(path)
      delete folderRevisions[path]
      await bump(parentFolderPath(path), 0)
    }
    for (const directory of input.directories?.put ?? []) {
      const path = normalizeV4Folder(directory.path)
      const existing = await readDirectoryRecord(tx, path)
      const revision = nextStoreRevision
      directoryStore.put({
        path,
        createdAt: directory.createdAt ?? existing?.createdAt ?? 0,
        order: directory.order ?? existing?.order ?? 0,
        revision,
      } satisfies CalculatorStorageDirectoryRecord)
      folderRevisions[path] = revision
      if (path !== '') await bump(parentFolderPath(path), 0)
    }
    const schemeStore = tx.objectStore('schemes')
    const listStore = tx.objectStore('schemeList')
    const deleted: string[] = []
    for (const item of input.deleteSchemes ?? []) {
      assertV4LocalSchemeId(identity, item.schemeId, '删除方案')
      const existing = (await requestToPromise(schemeStore.get(item.schemeId))) as
        | StoredSchemeRecord
        | undefined
      if (!existing) {
        throw new CalculatorV4WriteRejectedError('scheme-missing', `方案 ${item.schemeId} 已不存在，删除未写入`)
      }
      if (storedSchemeReason(existing)) throw new StorageTransactionError('方案已损坏，不能删除')
      if (item.expectedSchemeRevision != null && existing.revision !== item.expectedSchemeRevision) {
        throwV4SchemeRevisionConflict(item.schemeId, item.expectedSchemeRevision, existing.revision)
      }
      schemeStore.delete(item.schemeId)
      listStore.delete(item.schemeId)
      await bump(normalizeV4Folder(existing.entry.folder), existing.entry.savedAt)
      deleted.push(item.schemeId)
    }
    if (input.relocateSchemes?.length) {
      // 先整体核对：本批次自身新位置不重复，且只被同批移动的旧件占用。
      const plannedPositions = new Map<string, string>()
      const prepared: {
        item: CalculatorV4BatchRelocateSchemeInput
        existing: StoredSchemeRecord
        toFolder: string
        toName: string
      }[] = []
      for (const item of input.relocateSchemes) {
        assertV4LocalSchemeId(identity, item.schemeId, '移动方案')
        const existing = (await requestToPromise(schemeStore.get(item.schemeId))) as
          | StoredSchemeRecord
          | undefined
        if (!existing) {
          throw new CalculatorV4WriteRejectedError(
            'scheme-missing', `方案 ${item.schemeId} 已不存在，移动未写入`)
        }
        if (storedSchemeReason(existing)) throw new StorageTransactionError('方案已损坏，不能移动')
        if (item.expectedSchemeRevision != null && existing.revision !== item.expectedSchemeRevision) {
          throwV4SchemeRevisionConflict(item.schemeId, item.expectedSchemeRevision, existing.revision)
        }
        if (normalizeV4Folder(existing.entry.folder) !== normalizeV4Folder(item.from.folder)
          || normalizeV4Name(existing.entry.name) !== normalizeV4Name(item.from.name)) {
          throw new CalculatorV4WriteRejectedError(
            'source-location-mismatch', `方案 ${item.schemeId} 已不在命令冻结的位置，未写入`)
        }
        const toFolder = normalizeV4Folder(item.to.folder)
        const toName = normalizeV4Name(item.to.name)
        if (!toName) {
          throw new CalculatorV4WriteRejectedError('invalid-location', '目标方案缺少名称，未写入')
        }
        const positionKey = `${toFolder}\u0000${toName}`
        if (plannedPositions.has(positionKey)) {
          throw new CalculatorV4WriteRejectedError(
            'location-conflict', `目标位置 ${toFolder || '/'} / ${toName} 重复，未写入`)
        }
        plannedPositions.set(positionKey, item.schemeId)
        prepared.push({ item, existing, toFolder, toName })
      }
      const movingIds = new Set(prepared.map((entry) => entry.item.schemeId))
      const occupants = await readV4SchemeList(tx)
      for (const entry of prepared) {
        for (const other of occupants) {
          if (movingIds.has(other.id)) continue
          if (normalizeV4Folder(other.folder) === entry.toFolder
            && normalizeV4Name(other.name) === entry.toName) {
            throw new CalculatorV4WriteRejectedError(
              'location-conflict', `目标位置 ${entry.toFolder || '/'} / ${entry.toName} 已被占用，未写入`)
          }
        }
        if (entry.toFolder !== '' && !(await readDirectoryRecord(tx, entry.toFolder))) {
          throw new CalculatorV4WriteRejectedError(
            'target-folder-missing', `目标目录 ${entry.toFolder} 不存在，未写入`)
        }
      }
      for (const entry of prepared) {
        const fromFolder = normalizeV4Folder(entry.existing.entry.folder)
        const nextEntry: DamageCalcHistoryEntry = {
          ...entry.existing.entry,
          folder: entry.toFolder,
          name: entry.toName,
          ...(entry.item.to.order != null ? { order: entry.item.to.order } : {}),
        }
        schemeStore.put({
          id: entry.item.schemeId,
          revision: entry.existing.revision,
          entry: nextEntry,
        } satisfies StoredSchemeRecord)
        listStore.put(buildSchemeListEntry(nextEntry, entry.existing.revision))
        await bump(fromFolder, entry.existing.entry.savedAt)
        if (fromFolder !== entry.toFolder) await bump(entry.toFolder, entry.existing.entry.savedAt)
      }
    }
    const updated: CalculatorV4BatchUpdatedScheme[] = []
    for (const item of input.updateSchemes ?? []) {
      assertV4LocalSchemeId(identity, item.schemeId, '修改方案')
      const existing = (await requestToPromise(schemeStore.get(item.schemeId))) as
        | StoredSchemeRecord
        | undefined
      if (!existing) {
        throw new CalculatorV4WriteRejectedError('scheme-missing', `方案 ${item.schemeId} 已不存在，修改未写入`)
      }
      if (storedSchemeReason(existing)) throw new StorageTransactionError('方案已损坏，不能覆盖')
      if (existing.revision !== item.expectedSchemeRevision) {
        throwV4SchemeRevisionConflict(item.schemeId, item.expectedSchemeRevision, existing.revision)
      }
      const folder = normalizeV4Folder(item.entry.folder)
      const name = normalizeV4Name(item.entry.name)
      if (!name) {
        throw new CalculatorV4WriteRejectedError('invalid-location', '修改方案缺少名称，未写入')
      }
      if (folder !== '' && !(await readDirectoryRecord(tx, folder))) {
        throw new CalculatorV4WriteRejectedError('target-folder-missing', `目标目录 ${folder} 不存在，未写入`)
      }
      if (await findV4LocationOccupant(tx, folder, name, item.schemeId)) {
        throw new CalculatorV4WriteRejectedError(
          'location-conflict', `位置 ${folder || '/'} / ${name} 已被占用，未写入`)
      }
      const entry: DamageCalcHistoryEntry = { ...item.entry, id: item.schemeId, folder, name }
      const schemeRevision = nextRevision(existing.revision)
      schemeStore.put({ id: item.schemeId, revision: schemeRevision, entry } satisfies StoredSchemeRecord)
      listStore.put(buildSchemeListEntry(entry, schemeRevision))
      await bump(folder, entry.savedAt)
      const previousFolder = normalizeV4Folder(existing.entry.folder)
      if (previousFolder !== folder) await bump(previousFolder, existing.entry.savedAt)
      updated.push({ schemeId: item.schemeId, entry, schemeRevision })
    }
    const created: CalculatorV4BatchCreatedScheme[] = []
    for (const item of input.createSchemes ?? []) {
      const folder = normalizeV4Folder(item.entry.folder)
      const name = normalizeV4Name(item.entry.name)
      if (!name) {
        throw new CalculatorV4WriteRejectedError('invalid-location', '新建方案缺少名称，未写入')
      }
      if (folder !== '' && !(await readDirectoryRecord(tx, folder))) {
        throw new CalculatorV4WriteRejectedError('target-folder-missing', `目标目录 ${folder} 不存在，未写入`)
      }
      if (await findV4LocationOccupant(tx, folder, name)) {
        throw new CalculatorV4WriteRejectedError(
          'location-conflict', `位置 ${folder || '/'} / ${name} 已被占用，新建不转成覆盖`)
      }
      const insertOptions = {
        ...(input.generateId ? { generateId: input.generateId } : {}),
        ...(input.maxIdAttempts != null ? { maxAttempts: input.maxIdAttempts } : {}),
      }
      const record = await identity.insertNewSchemeWithIdentity(
        schemeStore,
        { ...item.entry, id: '', folder, name },
        insertOptions,
      )
      listStore.add(buildSchemeListEntry(record.entry, record.revision))
      await bump(folder, record.entry.savedAt)
      created.push({ clientKey: item.clientKey, entry: record.entry, schemeRevision: record.revision })
    }
    let draftRevision = draftRead.revision
    let draftSchemeUnlinked = false
    let draftSchemeReferenceChange: DraftSchemeReferenceChange | undefined
    if (input.draft) {
      draftRevision = nextRevision(draftRead.revision)
      if (input.draft.draft === null) {
        clearDraftRecords(tx, draftRevision)
      } else {
        const { source } = await writeV4Draft(
          tx,
          identity,
          input.draft.draft,
          input.draft.writeMode ?? 'full',
          draftRevision,
          draftRead.draft,
        )
        draftSchemeUnlinked = source.status === 'unlinked-missing' || source.status === 'unlinked-invalid-id'
      }
    }
    if (!input.draft && input.unlinkDeletedDraftSource && draftRead.draft) {
      const draftSourceId = draftRead.draft.loadedSchemeId
      if (draftSourceId && deleted.includes(draftSourceId)) {
        // 删除当前条目时只解绑草稿来源，正文与 slots 原样保留。
        draftRevision = nextRevision(draftRead.revision)
        writeDraftRecords(
          tx, { ...draftRead.draft, loadedSchemeId: '' }, 'body-only', draftRevision, draftRead.draft)
        draftSchemeUnlinked = true
        draftSchemeReferenceChange = {
          from: draftSourceId, to: null, previousDraftRevision: draftRead.revision, draftRevision,
        }
      }
    }
    let resolvedCurrentSchemeId: string | null | undefined
    if (input.currentSchemeClientKey !== undefined && input.currentSchemeId !== undefined) {
      throw new CalculatorV4WriteRejectedError(
        'invalid-location', 'currentSchemeId 与 currentSchemeClientKey 不能同时提供')
    }
    if (input.currentSchemeClientKey !== undefined) {
      const matched = created.find((item) => item.clientKey === input.currentSchemeClientKey)
      if (!matched) {
        throw new CalculatorV4WriteRejectedError(
          'scheme-missing', `本次新建中未找到当前方案 ${input.currentSchemeClientKey}`)
      }
      resolvedCurrentSchemeId = matched.entry.id
    } else if (input.currentSchemeId !== undefined) {
      resolvedCurrentSchemeId = input.currentSchemeId
    }
    if (input.currentSchemeId === undefined && input.currentSchemeClientKey === undefined) {
      const currentId = await readCurrentSchemeId(tx)
      if (currentId && deleted.includes(currentId)) resolvedCurrentSchemeId = null
    }
    if (resolvedCurrentSchemeId !== undefined) {
      if (resolvedCurrentSchemeId !== null) {
        assertV4LocalSchemeId(identity, resolvedCurrentSchemeId, '设置当前方案')
        if (!(await readV4SchemeRecord(tx, resolvedCurrentSchemeId))) {
          throw new CalculatorV4WriteRejectedError(
            'scheme-missing', `当前方案 ${resolvedCurrentSchemeId} 不存在，未写入`)
        }
      }
      tx.objectStore('meta').put({
        key: META_CURRENT_SCHEME_ID,
        value: resolvedCurrentSchemeId,
      } satisfies CurrentSchemeIdRecord)
    }
    if (input.customSkills) {
      const skillStore = tx.objectStore('customSkills')
      for (const skill of input.customSkills.put ?? []) skillStore.put(skill)
      for (const id of input.customSkills.delete ?? []) skillStore.delete(id)
    }
    if (input.customGroups) {
      const groupStore = tx.objectStore('customGroups')
      for (const group of input.customGroups.put ?? []) groupStore.put(group)
      for (const id of input.customGroups.delete ?? []) groupStore.delete(id)
    }
    const customCatalogMutations =
      (input.customSkills?.put?.length ?? 0) + (input.customSkills?.delete?.length ?? 0) +
      (input.customGroups?.put?.length ?? 0) + (input.customGroups?.delete?.length ?? 0)
    if (customCatalogMutations > 0) {
      tx.objectStore('meta').put({
        key: META_CUSTOM_CATALOG_REVISION,
        value: (await readCustomCatalogRevision(tx)) + 1,
      } satisfies CustomCatalogRevisionRecord)
    }
    for (const record of input.quarantine ?? []) putQuarantine(tx, record)
    tx.objectStore('meta').put({
      key: META_STORE_REVISION,
      value: nextStoreRevision,
    } satisfies StoreRevisionRecord)
    return {
      storeRevision: nextStoreRevision,
      draftRevision,
      created,
      updated,
      deleted,
      folderRevisions,
      ...(resolvedCurrentSchemeId !== undefined ? { currentSchemeId: resolvedCurrentSchemeId } : {}),
      ...(draftSchemeUnlinked ? { draftSchemeUnlinked: true as const } : {}),
      ...(draftSchemeReferenceChange ? { draftSchemeReferenceChange } : {}),
    }
  })()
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
  private readonly schemaVersion: 3 | 4

  /** v4 使用固定身份；旧库恢复与兼容回归仍可创建独立 v3 实例。 */
  get usesSchemeIdentityV4(): boolean {
    return this.schemaVersion === 4
  }
  private database: IDBDatabase | null = null
  private opening: Promise<IDBDatabase> | null = null
  private closedByVersionChange = false
  private upgradeBlocked = false
  private readonly upgradeBlockedListeners = new Set<(blocked: boolean) => void>()

  subscribeUpgradeBlocked(listener: (blocked: boolean) => void): () => void {
    this.upgradeBlockedListeners.add(listener)
    listener(this.upgradeBlocked)
    return () => { this.upgradeBlockedListeners.delete(listener) }
  }

  private setUpgradeBlocked(blocked: boolean): void {
    if (this.upgradeBlocked === blocked) return
    this.upgradeBlocked = blocked
    for (const listener of this.upgradeBlockedListeners) listener(blocked)
  }

  constructor(options: CalculatorStorageOptions = {}) {
    this.factory = options.factory
    this.databaseName = options.databaseName ?? CALCULATOR_STORAGE_SCHEMA.databaseName
    this.schemaVersion = options.schemaVersion ?? 3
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
    if (this.schemaVersion === 4) {
      return loadSchemeIdentityModule()
        .then((identity) => identity.openCalculatorStorageForSchemeIdentityUpgrade(
          factory, this.databaseName, { onBlocked: () => this.setUpgradeBlocked(true) }))
        .then(({ database }) => {
          database.onversionchange = () => {
            database.close()
            if (this.database === database) this.database = null
            this.closedByVersionChange = true
          }
          return database
        }, (error: unknown) => {
          throw new StorageOpenError('打开 v4 存档数据库失败', error)
        }).finally(() => this.setUpgradeBlocked(false))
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
    this.assertLegacyEntryAllowed('saveWorkingDraft')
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
    this.assertLegacyEntryAllowed('saveScheme')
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
    this.assertLegacyEntryAllowed('commitChanges')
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

  private assertV4Entry(operationName: string): void {
    if (this.schemaVersion !== 4) {
      throw new CalculatorV4WriteRejectedError(
        'v3-instance', `${operationName} 只能在 v4 入口使用`)
    }
  }

  private assertLegacyEntryAllowed(operationName: string): void {
    if (this.schemaVersion === 4) {
      throw new CalculatorV4WriteRejectedError(
        'legacy-entry-v4',
        `${operationName} 是 v3 兼容入口，v4 下显式拒绝；请改用方案身份事务入口`,
      )
    }
  }

  /** v4 新建：随机本机 UUID，只 add；位置按目录 + 名核对，冲突不覆盖。 */
  async createSchemeV4(input: CalculatorV4CreateSchemeInput): Promise<CalculatorV4CreateSchemeResult> {
    this.assertV4Entry('createSchemeV4')
    const identity = await loadSchemeIdentityModule()
    return this.runTransaction(
      ['schemes', 'schemeList', 'directories', 'meta', 'draft'],
      'readwrite',
      (tx) => createSchemeInV4Transaction(tx, identity, input),
    )
  }

  /** v4 覆盖：显式本机 ID + 正文版本；目标消失或正文过期时不写、不重定向。 */
  async overwriteSchemeV4(
    input: CalculatorV4OverwriteSchemeInput,
  ): Promise<CalculatorV4OverwriteSchemeResult> {
    this.assertV4Entry('overwriteSchemeV4')
    const identity = await loadSchemeIdentityModule()
    return this.runTransaction(
      ['schemes', 'schemeList', 'directories', 'meta', 'draft'],
      'readwrite',
      (tx) => overwriteSchemeInV4Transaction(tx, identity, input),
    )
  }

  /** v4 草稿落盘：只核对 draftRevision 与 UUID 来源，不读整库/自建目录版本。 */
  async saveWorkingDraftV4(input: CalculatorV4SaveDraftInput): Promise<CalculatorV4SaveDraftResult> {
    this.assertV4Entry('saveWorkingDraftV4')
    const identity = await loadSchemeIdentityModule()
    return this.runTransaction(
      ['draft', 'schemes'],
      'readwrite',
      (tx) => saveDraftInV4Transaction(tx, identity, input),
    )
  }

  /** v4 明确选择/清空：当前项与完整草稿同一事务提交，只核对草稿版本与目标 UUID。 */
  async selectSchemeV4(input: CalculatorV4SelectSchemeInput): Promise<CalculatorV4SelectSchemeResult> {
    this.assertV4Entry('selectSchemeV4')
    const identity = await loadSchemeIdentityModule()
    return this.runTransaction(ALL_STORAGE_STORES, 'readwrite', (tx) =>
      selectSchemeInV4Transaction(tx, identity, input))
  }

  /** v4 纯改名/移动：保留 UUID、正文版本和草稿；核对来源/目标目录版本与位置。 */
  async relocateSchemeV4(
    input: CalculatorV4RelocateSchemeInput,
  ): Promise<CalculatorV4RelocateSchemeResult> {
    this.assertV4Entry('relocateSchemeV4')
    const identity = await loadSchemeIdentityModule()
    return this.runTransaction(
      ['schemes', 'schemeList', 'directories', 'meta'],
      'readwrite',
      (tx) => relocateSchemeInV4Transaction(tx, identity, input),
    )
  }

  /**
   * v4 身份批量写事务：新增只 add 并分配本机 UUID（冲突重分配），修改/删除/当前项只接受本机 UUID；
   * 目录、草稿、自建招式/组、隔离记录与方案在同一事务提交，任一失败整体回滚。
   */
  async commitSchemeIdentityBatchV4(
    input: CalculatorV4BatchCommitInput,
  ): Promise<CalculatorV4BatchCommitResult> {
    this.assertV4Entry('commitSchemeIdentityBatchV4')
    const identity = await loadSchemeIdentityModule()
    return this.runTransaction(ALL_STORAGE_STORES, 'readwrite', (tx) =>
      commitV4IdentityBatchInTransaction(tx, identity, input))
  }

  /** v4 纯自建库事务：只写自建招式/组与隔离记录，不触碰方案、目录、草稿与当前项。 */
  async commitCustomCatalogV4(input: {
    customSkills?: { put?: Skill[]; delete?: string[] }
    customGroups?: { put?: SkillGroup[]; delete?: string[] }
    quarantine?: SchemeQuarantineRecord[]
    expected?: ExpectedStorageVersions
  }): Promise<CalculatorV4BatchCommitResult> {
    this.assertV4Entry('commitCustomCatalogV4')
    const identity = await loadSchemeIdentityModule()
    return this.runTransaction(ALL_STORAGE_STORES, 'readwrite', (tx) =>
      commitV4IdentityBatchInTransaction(tx, identity, {
        customSkills: input.customSkills,
        customGroups: input.customGroups,
        quarantine: input.quarantine,
        expected: input.expected,
      }))
  }

  /**
   * 统一初始化入口：v4 实例走方案身份首次启动事务，v3 实例保留原有一次性迁移。
   * 只有确认没有既有有效库内容、且旧键在落盘期间未变化，才写入完成标记。
   */
  async initializeMigration(input: InitializeMigrationInput): Promise<InitializeMigrationResult> {
    if (this.schemaVersion === 4) return this.initializeMigrationV4(input)
    return this.initializeMigrationV3(input)
  }

  /**
   * v4 首次启动：同一事务写入目录、方案本机 UUID、原坏记录隔离、当前项、
   * 草稿来源重映射、自建依赖与迁移完成标记。未标记却已有内容的库显式失败，
   * 既不清库也不用旧键覆盖；旧键复核失败时整体回滚，可再次确认重试。
   */
  private async initializeMigrationV4(
    input: InitializeMigrationInput,
  ): Promise<InitializeMigrationResult> {
    this.assertV4Entry('initializeMigrationV4')
    const identity = await loadSchemeIdentityModule()
    return this.runTransaction(ALL_STORAGE_STORES, 'readwrite', async (tx) => {
      const migration = await readMigrationRecord(tx)
      if (migration?.completed) return { initialized: false, alreadyCompleted: true }
      if (await hasExistingV4Content(tx)) {
        throw new CalculatorV4InitializationConflictError(
          '本机 v4 存档已有内容但缺少迁移完成标记，已保留原数据，不使用旧键覆盖；请先导出备份后再处理',
        )
      }
      const storeRevision = await readStoreRevision(tx)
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
      const legacyIdToLocalId = new Map<string, string>()
      for (const entry of Object.values(input.data.store.schemes)) {
        legacyIdToLocalId.set(entry.id, identity.deterministicSchemeIdentityId(entry.id))
      }
      const remapReference = (value: string | null | undefined): string | null =>
        value && value !== '' ? legacyIdToLocalId.get(value) ?? null : null
      const schemeStore = tx.objectStore('schemes')
      const listStore = tx.objectStore('schemeList')
      for (const entry of Object.values(input.data.store.schemes)) {
        const id = legacyIdToLocalId.get(entry.id)
        if (!id) throw new Error(`旧方案 ${entry.id} 缺少本机身份映射`)
        const convertedEntry: DamageCalcHistoryEntry = { ...entry, id }
        schemeStore.put({ id, revision: 1, entry: convertedEntry } satisfies StoredSchemeRecord)
        listStore.put(buildSchemeListEntry(convertedEntry, 1))
        if (convertedEntry.folder !== '' && !hasOwn(dirs, convertedEntry.folder)) {
          directoryStore.put({
            path: convertedEntry.folder,
            createdAt: convertedEntry.savedAt,
            order: 0,
            revision: 1,
          } satisfies CalculatorStorageDirectoryRecord)
        }
      }
      for (const record of input.data.quarantine ?? []) putQuarantine(tx, record)
      if (input.data.draft) {
        writeDraftRecords(tx, {
          ...input.data.draft,
          loadedSchemeId: remapReference(input.data.draft.loadedSchemeId) ?? '',
        }, 'full', 1)
      }
      tx.objectStore('meta').put({
        key: META_CURRENT_SCHEME_ID,
        value: remapReference(input.data.loadedSchemeId),
      } satisfies CurrentSchemeIdRecord)
      for (const skill of input.data.customSkills ?? []) tx.objectStore('customSkills').put(skill)
      for (const group of input.data.customGroups ?? []) tx.objectStore('customGroups').put(group)
      // 已迁移空库不回读旧键；真正写入前才同步复核采集时的五个原始值（沿用 v3 约束）。
      input.verifyLegacySnapshot?.()
      tx.objectStore('meta').put({
        key: META_MIGRATION,
        completed: true,
        completedAt: Date.now(),
      } satisfies MigrationRecord)
      tx.objectStore('meta').put({
        key: META_STORE_REVISION,
        value: storeRevision + 1,
      } satisfies StoreRevisionRecord)
      return { initialized: true, alreadyCompleted: false }
    })
  }

  /**
   * P3 一次性初始化：同一读写事务内检查完成标记、复核旧档、写入完整数据并登记标记。
   * 已完成时直接保留现有库；`verifyLegacySnapshot` 抛错即中止事务且不写任何数据。
   */
  private async initializeMigrationV3(input: InitializeMigrationInput): Promise<InitializeMigrationResult> {
    this.assertLegacyEntryAllowed('initializeMigration')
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
  if (!defaultCalculatorStorage) defaultCalculatorStorage = new CalculatorStorage({ schemaVersion: 4 })
  return defaultCalculatorStorage
}

/** 测试或隔离环境用的独立实例 */
export function createCalculatorStorage(options: CalculatorStorageOptions = {}): CalculatorStorage {
  return new CalculatorStorage(options)
}
