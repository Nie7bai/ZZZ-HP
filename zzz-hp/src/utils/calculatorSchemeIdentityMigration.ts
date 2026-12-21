import { upgradeBrowserFormulas } from './legacySkillFormulas'
import { encodeBody, migrationOrders, upgradeDirectories, type Location, type StoredBody } from './calculatorDirectory'
/**
 * 计算页本机方案稳定身份与 v3 → v4 数据升级核心（方案身份改造单元二）
 *
 * 职责边界：
 * - 本机方案 ID 与「旧路径键」解耦：新建、复制、导入都分配本机随机 ID；
 * - 旧路径键到本机 ID 的映射是确定函数：同一批旧记录重复运行得到同一组 ID；
 * - 只新增写入：`add` 命中主键冲突时重新分配 ID，不转成覆盖；
 * - 提供不触库的纯转换计划，以及在既有连接上执行的原子升级事务；
 *   任一步失败都整体回滚，旧库与旧记录原样保留。
 *
 */
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import type { Skill, SkillGroup } from '@/types/calculator'
import {
  CALCULATOR_STORAGE_SCHEMA,
  buildSchemeListEntry,
  type SchemeListEntry,
  type StoredSchemeRecord,
} from './calculatorStorage'
import {
  isUsableScheme,
  makeQuarantineRecord,
  normalizeLegacyEmptyTeamSlots,
  summarizeQuarantine,
  type SchemeQuarantineRecord,
} from './schemeQuarantine'

/** 本机方案身份数据结构版本（与 JSON 包 4/5 版、数据库结构版本各自独立） */
export const CALCULATOR_SCHEME_IDENTITY_VERSION = 4

export const CALCULATOR_SCHEME_IDENTITY_DATABASE_VERSION = CALCULATOR_STORAGE_SCHEMA.version

/** meta 仓库里记录本机身份升级结果的键 */
export const META_SCHEME_IDENTITY = 'schemeIdentity'

export interface SchemeIdentityUpgradeRecord {
  key: typeof META_SCHEME_IDENTITY
  version: number
  upgradedAt: number
  /** 升级时搬运的健康方案条数（用于核对记录数；不参与业务） */
  legacySchemeCount: number
}

/** 升级/转换失败：消息可直接展示，`cause` 保留原始错误 */
export class SchemeIdentityUpgradeError extends Error {
  readonly cause?: unknown

  constructor(message: string, cause?: unknown) {
    super(cause instanceof Error ? `${message}：${cause.name}: ${cause.message}` : message)
    this.name = 'SchemeIdentityUpgradeError'
    this.cause = cause
  }
}

/** 草稿主体记录（只关心来源字段，其余字段原样搬运） */
export interface DraftBodyRecordLike {
  part: string
  body: Record<string, unknown>
}

const LOCAL_SCHEME_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function isLocalSchemeIdentityId(value: unknown): boolean {
  return typeof value === 'string' && LOCAL_SCHEME_ID_PATTERN.test(value)
}

function toUuidV4Hex(hex: string): string {
  const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** 生成本机随机方案 ID（UUID v4）；没有加密随机源时显式失败，不退回伪随机 */
export function createLocalSchemeIdentityId(): string {
  const cryptoApi = typeof globalThis === 'undefined' ? undefined : globalThis.crypto
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID().toLowerCase()
  if (cryptoApi?.getRandomValues) {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16))
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return toUuidV4Hex(hex)
  }
  throw new SchemeIdentityUpgradeError('当前环境没有可用的加密随机数，无法生成本机方案 ID')
}

/** cyrb128：稳定 128 位散列，只用于把旧路径键确定映射成本机 ID */
function cyrb128(value: string): [number, number, number, number] {
  let h1 = 1779033703
  let h2 = 3144134277
  let h3 = 1013904242
  let h4 = 2773480762
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    h1 = h2 ^ Math.imul(h1 ^ code, 597399067)
    h2 = h3 ^ Math.imul(h2 ^ code, 2869860233)
    h3 = h4 ^ Math.imul(h3 ^ code, 951274213)
    h4 = h1 ^ Math.imul(h4 ^ code, 2716044179)
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067)
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233)
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213)
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179)
  h1 ^= h2 ^ h3 ^ h4
  h2 ^= h1
  h3 ^= h1
  h4 ^= h1
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0]
}
/** 128 位散列 → UUID 文本（固定 version/variant 位，保持 UUID 形状） */
export function deterministicSchemeIdentityId(legacyKey: string): string {
  const parts = cyrb128(`zzz-hp-calculator-scheme:${legacyKey}`)
  const hex = parts.map((part) => part.toString(16).padStart(8, '0')).join('')
  return toUuidV4Hex(hex)
}

/** 旧目录字段规范化：统一斜杠并带前导 `/`，根目录为空串 */
function normalizeLegacyFolder(folder: string): string {
  const trimmed = String(folder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return trimmed ? `/${trimmed}` : ''
}

/** v3 记录的存储键：`s:` + 路径；与 `schemeKey()` 保持同一口径（不反向依赖业务模块） */
export function legacySchemePathKey(folder: string, name: string): string {
  const normalizedFolder = normalizeLegacyFolder(folder)
  const trimmedName = String(name ?? '').trim()
  return normalizedFolder === '' ? `s:/${trimmedName}` : `s:${normalizedFolder}/${trimmedName}`
}

/** 旧 ID / 旧路径键 → 规范化路径（兼容多层 `s:` 前缀污染） */
export function legacySchemePathFromKey(value: string): string {
  let path = String(value ?? '').trim()
  while (path.startsWith('s:')) path = path.slice(2)
  path = path.replace(/\/?s:\/?/g, '/')
  if (!path.startsWith('/')) path = `/${path}`
  return path.replace(/\/{2,}/g, '/')
}

/**
 * 为一批旧方案 ID 建立确定的「旧 ID → 本机 ID」映射。
 * 与输入顺序无关：按旧 ID 排序后逐个分配；散列碰撞时追加序号重算。
 */
export function buildLegacySchemeIdentityMap(
  legacyIds: readonly string[],
): Record<string, string> {
  const sorted = [...new Set(legacyIds)].sort()
  const used = new Set<string>()
  const map: Record<string, string> = Object.create(null)
  for (const legacyId of sorted) {
    let attempt = 0
    let candidate = deterministicSchemeIdentityId(legacyId)
    while (used.has(candidate)) {
      attempt += 1
      candidate = deterministicSchemeIdentityId(`${legacyId}#${attempt}`)
    }
    used.add(candidate)
    map[legacyId] = candidate
  }
  return map
}

function identityOf(map: Record<string, string>, legacyId: string): string {
  const identity = map[legacyId]
  if (!identity) throw new SchemeIdentityUpgradeError(`旧方案 ${legacyId} 缺少身份映射`)
  return identity
}

export type SchemeIdentityReferenceStatus =
  | 'none'
  | 'remapped'
  | 'unlinked-missing'
  | 'unlinked-ambiguous'

export interface SchemeIdentityReferenceResolution {
  /** 原草稿/默认项里记录的值（空串与缺省分别保留） */
  legacyId: string | null
  /** 迁移后应写入的本机 ID；无法确认时为 null */
  identityId: string | null
  status: SchemeIdentityReferenceStatus
}

export interface SchemeIdentityReferenceChange {
  from: string | null
  to: string | null
  status: SchemeIdentityReferenceStatus
}

export interface SchemeIdentityPathConflict {
  legacyPathKey: string
  legacyIds: string[]
}

export interface ConvertedSchemeRecord {
  legacyId: string
  record: StoredSchemeRecord
  listEntry: SchemeListEntry
}

export interface CalculatorSchemeIdentityPlan {
  identityByLegacyId: Record<string, string>
  convertedSchemes: ConvertedSchemeRecord[]
  quarantinedRecords: SchemeQuarantineRecord[]
  pathConflicts: SchemeIdentityPathConflict[]
  /** 记录主键与正文 `id` 不一致的旧条目（照常保留，只留证据） */
  idMismatchLegacyIds: string[]
  draftBody: DraftBodyRecordLike | null
  draftSourceChange: SchemeIdentityReferenceChange | null
  currentSchemeIdChange: SchemeIdentityReferenceChange | null
}

export interface BuildCalculatorSchemeIdentityPlanInput {
  schemeRecords: readonly unknown[]
  draftBody?: DraftBodyRecordLike | null
  currentSchemeId?: string | null
  customSkills?: readonly Skill[]
  skillGroups?: readonly SkillGroup[]
}

function healthyRecordOf(raw: unknown): { legacyId: string; revision: number; entry: DamageCalcHistoryEntry } | null {
  if (raw == null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id === '') return null
  const entry = normalizeLegacyEmptyTeamSlots(record.entry)
  if (!isUsableScheme(entry)) return null
  const revision = typeof record.revision === 'number' && Number.isFinite(record.revision)
    ? record.revision : 0
  return { legacyId: record.id, revision, entry }
}

/** 首次搬入旧存档与原库升级共用相同的引用判定。 */
export function createLegacyReferenceResolver(
  healthy: readonly { legacyId: string; entry: DamageCalcHistoryEntry }[],
  identityByLegacyId: Record<string, string>,
  damagedIds: ReadonlySet<string> = new Set(),
) {
  return (value: unknown): SchemeIdentityReferenceResolution => {
    if (value == null) return { legacyId: null, identityId: null, status: 'none' }
    if (typeof value !== 'string') return { legacyId: null, identityId: null, status: 'none' }
    if (value === '') return { legacyId: '', identityId: null, status: 'none' }
    if (damagedIds.has(value)) return { legacyId: value, identityId: null, status: 'unlinked-missing' }
    const mapped = Object.hasOwn(identityByLegacyId, value) ? identityByLegacyId[value] : undefined
    if (mapped) return { legacyId: value, identityId: mapped, status: 'remapped' }
    // 旧库里可能是路径 ID 的变体（缺前缀、历史多前缀），只在能唯一认领时迁移
    const candidatePath = legacySchemePathFromKey(value)
    const matches = healthy.filter(({ entry }) =>
      legacySchemePathFromKey(legacySchemePathKey(entry.folder, entry.name)) === candidatePath)
    const [uniqueMatch] = matches
    if (matches.length === 1 && uniqueMatch) {
      return {
        legacyId: value,
        identityId: identityOf(identityByLegacyId, uniqueMatch.legacyId),
        status: 'remapped',
      }
    }
    return {
      legacyId: value,
      identityId: null,
      status: matches.length > 1 ? 'unlinked-ambiguous' : 'unlinked-missing',
    }
  }
}

/**
 * 纯转换：不接触 IndexedDB。健康记录换外层身份并重建列表投影；损坏记录原样隔离；
 * 草稿来源与默认项按同一张映射转换，找不到或存在歧义时只解除关联并留证据，不猜。
 */
export function buildCalculatorSchemeIdentityPlan(
  input: BuildCalculatorSchemeIdentityPlanInput,
): CalculatorSchemeIdentityPlan {
  const healthy: { legacyId: string; revision: number; entry: DamageCalcHistoryEntry }[] = []
  const damaged: { legacyId: string; raw: unknown }[] = []
  input.schemeRecords.forEach((raw, index) => {
    const record = healthyRecordOf(raw)
    if (record) {
      healthy.push(record)
      return
    }
    const legacyId = raw != null && typeof raw === 'object'
      && typeof (raw as Record<string, unknown>).id === 'string'
      && (raw as Record<string, unknown>).id !== ''
      ? (raw as Record<string, unknown>).id as string
      : `invalid:${index}`
    damaged.push({ legacyId, raw })
  })

  const identityByLegacyId = buildLegacySchemeIdentityMap(healthy.map((item) => item.legacyId))

  const orders = migrationOrders(healthy.map(item => item.entry), entry => entry.folder)
  const convertedSchemes: ConvertedSchemeRecord[] = healthy.map(({ legacyId, revision, entry }) => {
    const id = identityOf(identityByLegacyId, legacyId)
    const convertedEntry: DamageCalcHistoryEntry = { ...entry, id, order: orders.get(entry) ?? entry.order }
    return {
      legacyId,
      record: { id, revision, entry: convertedEntry },
      listEntry: buildSchemeListEntry(convertedEntry, revision),
    }
  })

  const quarantinedRecords: SchemeQuarantineRecord[] = damaged.map(({ legacyId, raw }) =>
    makeQuarantineRecord({
      id: `storage-identity:${legacyId}`,
      sourceKey: legacyId,
      source: 'storage',
      reason: 'invalid-record',
      raw,
      entry: raw != null && typeof raw === 'object'
        ? (raw as Record<string, unknown>).entry : raw,
      customSkills: input.customSkills ?? [],
      skillGroups: input.skillGroups ?? [],
    }))

  const byPath = new Map<string, string[]>()
  for (const { legacyId, entry } of healthy) {
    const pathKey = legacySchemePathKey(entry.folder, entry.name)
    byPath.set(pathKey, [...(byPath.get(pathKey) ?? []), legacyId])
  }
  const pathConflicts: SchemeIdentityPathConflict[] = [...byPath.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([legacyPathKey, legacyIds]) => ({ legacyPathKey, legacyIds: [...legacyIds].sort() }))

  const idMismatchLegacyIds = healthy
    .filter(({ legacyId, entry }) => entry.id !== legacyId)
    .map(({ legacyId }) => legacyId)
    .sort()

  const resolveReference = createLegacyReferenceResolver(healthy, identityByLegacyId,
    new Set(damaged.map(record => record.legacyId)))
  const draftBody = input.draftBody ?? null
  let draftSourceChange: SchemeIdentityReferenceChange | null = null
  let nextDraftBody: DraftBodyRecordLike | null = null
  if (draftBody && Object.hasOwn(draftBody.body, 'loadedSchemeId')) {
    const resolution = resolveReference(draftBody.body.loadedSchemeId)
    if (resolution.status !== 'none') {
      draftSourceChange = {
        from: resolution.legacyId,
        to: resolution.identityId,
        status: resolution.status,
      }
      nextDraftBody = {
        ...draftBody,
        body: { ...draftBody.body, loadedSchemeId: resolution.identityId ?? '' },
      }
    }
  }

  const current = resolveReference(input.currentSchemeId)
  const currentSchemeIdChange: SchemeIdentityReferenceChange | null = current.status === 'none'
    ? null
    : { from: current.legacyId, to: current.identityId, status: current.status }

  return {
    identityByLegacyId,
    convertedSchemes,
    quarantinedRecords,
    pathConflicts,
    idMismatchLegacyIds,
    draftBody: nextDraftBody,
    draftSourceChange,
    currentSchemeIdChange,
  }
}

/** 写入前自检：身份唯一、列表投影与正文一致、记录数不变；不通过即中止升级 */
export function validateCalculatorSchemeIdentityPlan(plan: CalculatorSchemeIdentityPlan): void {
  const ids = new Set<string>()
  for (const { legacyId, record, listEntry } of plan.convertedSchemes) {
    if (!isLocalSchemeIdentityId(record.id)) {
      throw new SchemeIdentityUpgradeError(`方案 ${legacyId} 分配的本机 ID 不合规：${record.id}`)
    }
    if (ids.has(record.id)) {
      throw new SchemeIdentityUpgradeError(`方案 ${legacyId} 的本机 ID 与其他记录重复：${record.id}`)
    }
    ids.add(record.id)
    if (record.entry.id !== record.id) {
      throw new SchemeIdentityUpgradeError(`方案 ${legacyId} 的正文身份未同步：${record.entry.id}`)
    }
    if (listEntry.id !== record.id || listEntry.name !== record.entry.name
      || listEntry.folder !== record.entry.folder || listEntry.order !== record.entry.order
      || listEntry.savedAt !== record.entry.savedAt) {
      throw new SchemeIdentityUpgradeError(`方案 ${legacyId} 的列表投影与正文不一致`)
    }
  }
  if (Object.keys(plan.identityByLegacyId).length !== plan.convertedSchemes.length) {
    throw new SchemeIdentityUpgradeError('旧 ID 映射条数与健康方案条数不一致')
  }
}
/** 事务内读取全部记录（保持事务由请求续命，不在读写之间穿插其他异步工作） */
function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new SchemeIdentityUpgradeError('读取存档记录失败', request.error))
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(new SchemeIdentityUpgradeError('身份升级事务失败', tx.error))
    tx.onabort = () => reject(new SchemeIdentityUpgradeError('身份升级事务被中止', tx.error))
  })
}

function isConstraintError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'ConstraintError'
}

export type OnlyAddSchemeResult = 'added' | 'exists'

/**
 * 按主键只新增：已有同键记录时返回 `exists`，绝不转成覆盖。
 * 调用方必须先决定是「复用」（改名/移动）还是「重新分配 ID」。
 */
export async function addSchemeRecordIfAbsent(
  store: IDBObjectStore,
  record: StoredSchemeRecord | StoredBody,
): Promise<OnlyAddSchemeResult> {
  try {
    await new Promise<void>((resolve, reject) => {
      const request = store.add(record)
      request.onsuccess = () => resolve()
      request.onerror = (event) => {
        event.preventDefault()
        event.stopPropagation()
        reject(request.error)
      }
    })
    return 'added'
  } catch (error) {
    if (isConstraintError(error)) return 'exists'
    throw new SchemeIdentityUpgradeError(`写入方案 ${record.id} 失败`, error)
  }
}

export interface InsertNewSchemeWithIdentityOptions {
  location?: Location
  /** 测试注入的 ID 生成器；缺省用加密随机 UUID */
  generateId?: () => string
  /** 主键冲突时的重试上限；每次重试都换新 ID，不覆盖已有记录 */
  maxAttempts?: number
}

/**
 * 新增方案：分配本机 ID 后以 `add` 写入；主键冲突时重新分配再试。
 * 只负责主键唯一性；位置（目录 + 名称）查重由调用入口按 Spec 3.3 另行核对。
 */
export async function insertNewSchemeWithIdentity(
  store: IDBObjectStore,
  entry: DamageCalcHistoryEntry,
  options: InsertNewSchemeWithIdentityOptions = {},
): Promise<StoredSchemeRecord> {
  const generateId = options.generateId ?? createLocalSchemeIdentityId
  const maxAttempts = options.maxAttempts ?? 5
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const id = generateId()
    if (!isLocalSchemeIdentityId(id)) {
      throw new SchemeIdentityUpgradeError(`ID 生成器返回了不合规的本机 ID：${id}`)
    }
    const record: StoredSchemeRecord = { id, revision: 1, entry: { ...entry, id } }
    if (await addSchemeRecordIfAbsent(store, options.location ? encodeBody(record, options.location) : record) === 'added') return record
  }
  throw new SchemeIdentityUpgradeError(`方案 ${entry.name} 连续 ${maxAttempts} 次主键冲突，未写入`)
}
export const SCHEME_IDENTITY_STORES: readonly string[] = [
  'schemes',
  'schemeList',
  'schemeQuarantine',
  'schemeQuarantineList',
  'draft',
  'meta',
  'customSkills',
  'customGroups',
]

export interface ApplySchemeIdentityUpgradeInTransactionOptions {
  /**
   * 写入全部安排完、提交前的同步校验点；抛错即中止事务（用于失败注入与旧库保留验收）。
   */
  physicalV4?: boolean
  beforeCommit?: () => void
  now?: () => number
  /**
   * 在调用者提供的写事务内、转换写入前校验外部快照（例如只读备份）。
   * 必须与转换共用同一个事务，才能保证校验与写入之间没有其他写入窗口。
   */
  verifySnapshotInWriteTransaction?: (tx: IDBTransaction) => Promise<void> | void
}

export type ApplySchemeIdentityUpgradeOptions = ApplySchemeIdentityUpgradeInTransactionOptions

export interface AppliedSchemeIdentityUpgrade {
  migrated: boolean
  alreadyUpgraded: boolean
  upgradedAt: number | null
  /** 本次搬运的健康方案条数；已升级过时为记录里的值 */
  schemeCount: number
  /** 本次实际转换计划；已升级过时为 null */
  plan: CalculatorSchemeIdentityPlan | null
}

async function readSchemeIdentityRecord(
  tx: IDBTransaction,
): Promise<SchemeIdentityUpgradeRecord | undefined> {
  const records = await requestToPromise(tx.objectStore('meta').getAll()) as
    { key?: string }[]
  const record = records.find((item) => item?.key === META_SCHEME_IDENTITY)
  return record as SchemeIdentityUpgradeRecord | undefined
}

function assertSchemeIdentityStoresAvailable(tx: IDBTransaction): void {
  const missing = SCHEME_IDENTITY_STORES.filter((name) => {
    try {
      tx.objectStore(name)
      return false
    } catch {
      return true
    }
  })
  if (missing.length > 0) {
    throw new SchemeIdentityUpgradeError(`存档结构缺少仓库：${missing.join('、')}`)
  }
}
/**
 * 转换核心：只使用调用者传入的 IDBTransaction，不再自行开事务。
 * 供真实 versionchange 升级事务（`request.transaction`）与旧版数据接口复用；
 * 任何一步失败都会中止该事务并向调用方抛错。
 */
export async function applyCalculatorSchemeIdentityUpgradeInTransaction(
  tx: IDBTransaction,
  options: ApplySchemeIdentityUpgradeInTransactionOptions = {},
): Promise<AppliedSchemeIdentityUpgrade> {
  if (tx.mode === 'readonly') {
    throw new SchemeIdentityUpgradeError('身份升级需要读写事务，不能使用只读事务')
  }
  assertSchemeIdentityStoresAvailable(tx)
  try {
    await options.verifySnapshotInWriteTransaction?.(tx)
    const existing = await readSchemeIdentityRecord(tx)
    if ((tx.mode === 'versionchange' && options.physicalV4) || (existing && existing.version >= CALCULATOR_SCHEME_IDENTITY_VERSION)) {
      if (tx.mode !== 'versionchange') await transactionDone(tx)
      return {
        migrated: false,
        alreadyUpgraded: true,
        upgradedAt: existing?.upgradedAt ?? null,
        schemeCount: existing?.legacySchemeCount ?? 0,
        plan: null,
      }
    }
    const schemeRecords = await requestToPromise(tx.objectStore('schemes').getAll())
    const schemeListKeys = await requestToPromise(tx.objectStore('schemeList').getAllKeys())
    const draftRecords = await requestToPromise(tx.objectStore('draft').getAll()) as
      DraftBodyRecordLike[]
    const metaRecords = await requestToPromise(tx.objectStore('meta').getAll()) as
      { key?: string; value?: unknown }[]
    const quarantineKeys = await requestToPromise(
      tx.objectStore('schemeQuarantine').getAllKeys())
    const customSkills = await requestToPromise(tx.objectStore('customSkills').getAll()) as Skill[]
    const skillGroups = await requestToPromise(tx.objectStore('customGroups').getAll()) as SkillGroup[]

    const draftBody = draftRecords.find((item) => item?.part === 'body') ?? null
    const currentRecord = metaRecords.find((item) => item?.key === 'currentSchemeId')
    const plan = buildCalculatorSchemeIdentityPlan({
      schemeRecords,
      draftBody,
      currentSchemeId: typeof currentRecord?.value === 'string' ? currentRecord.value : null,
      customSkills,
      skillGroups,
    })
    validateCalculatorSchemeIdentityPlan(plan)

    const schemeStore = tx.objectStore('schemes')
    for (const key of await requestToPromise(schemeStore.getAllKeys())) schemeStore.delete(key)
    const listStore = tx.objectStore('schemeList')
    for (const key of schemeListKeys) listStore.delete(key)
    for (const { record, listEntry } of plan.convertedSchemes) {
      schemeStore.add(record)
      listStore.add(listEntry)
    }

    const occupiedQuarantine = new Set(quarantineKeys.map((key) => String(key)))
    const quarantineStore = tx.objectStore('schemeQuarantine')
    const quarantineListStore = tx.objectStore('schemeQuarantineList')
    for (const record of plan.quarantinedRecords) {
      let id = record.id
      let attempt = 0
      while (occupiedQuarantine.has(id)) {
        attempt += 1
        id = `${record.id}#${attempt + 1}`
      }
      occupiedQuarantine.add(id)
      const stored = id === record.id ? record : { ...record, id }
      quarantineStore.add(stored)
      quarantineListStore.add(summarizeQuarantine(stored))
    }

    if (plan.draftBody) tx.objectStore('draft').put(plan.draftBody)
    if (plan.currentSchemeIdChange
      && plan.currentSchemeIdChange.from !== plan.currentSchemeIdChange.to) {
      tx.objectStore('meta').put({
        key: 'currentSchemeId',
        value: plan.currentSchemeIdChange.to,
      })
    }
    const upgradedAt = (options.now ?? Date.now)()
    tx.objectStore('meta').put({
      key: META_SCHEME_IDENTITY,
      version: CALCULATOR_SCHEME_IDENTITY_VERSION,
      upgradedAt,
      legacySchemeCount: plan.convertedSchemes.length,
    } satisfies SchemeIdentityUpgradeRecord)

    options.beforeCommit?.()
    if (tx.mode !== 'versionchange') await transactionDone(tx)
    return {
      migrated: true,
      alreadyUpgraded: false,
      upgradedAt,
      schemeCount: plan.convertedSchemes.length,
      plan,
    }
  } catch (error) {
    try {
      tx.abort()
    } catch {
      // 事务可能已中止，忽略
    }
    throw error instanceof SchemeIdentityUpgradeError
      ? error
      : new SchemeIdentityUpgradeError('方案身份升级失败，原库保持不变', error)
  }
}/**
 * 兼容单元二既有测试的数据级入口：在已打开的 v3 连接上另开一个读写事务执行转换核心。
 * 它不是数据库结构升级入口（不改变物理版本）；真实 v3→v5 升级必须走下方 versionchange 受控打开。
 */
export async function applyCalculatorSchemeIdentityUpgrade(
  database: IDBDatabase,
  options: ApplySchemeIdentityUpgradeOptions = {},
): Promise<AppliedSchemeIdentityUpgrade> {
  const missing = SCHEME_IDENTITY_STORES.filter(
    (name) => !database.objectStoreNames.contains(name))
  if (missing.length > 0) {
    throw new SchemeIdentityUpgradeError(`存档结构缺少仓库：${missing.join('、')}`)
  }
  let tx: IDBTransaction
  try {
    tx = database.transaction([...SCHEME_IDENTITY_STORES], 'readwrite')
  } catch (error) {
    throw new SchemeIdentityUpgradeError('创建身份升级事务失败', error)
  }
  try {
    return await applyCalculatorSchemeIdentityUpgradeInTransaction(tx, options)
  } catch (error) {
    try {
      tx.abort()
    } catch {
      // 事务可能已中止，忽略
    }
    throw error
  }
}

export interface OpenCalculatorStorageForSchemeIdentityUpgradeOptions
  extends ApplySchemeIdentityUpgradeInTransactionOptions {
  /** 旧连接仍占用数据库、versionchange 被阻塞时调用；请求继续保持等待，不会返回空库 */
  onBlocked?: () => void
}

export interface OpenedCalculatorStorageForSchemeIdentityUpgrade {
  database: IDBDatabase
  /** 升级前的数据库结构版本；无需升级时与 database.version 相同 */
  previousVersion: number
  /** 本次 versionchange 升级结果；打开时已是 v5 则为 null */
  upgrade: AppliedSchemeIdentityUpgrade | null
}

function ensureCalculatorStorageStores(db: IDBDatabase): void {
  for (const [storeName, definition] of Object.entries(CALCULATOR_STORAGE_SCHEMA.stores)) {
    if (!db.objectStoreNames.contains(storeName)) {
      db.createObjectStore(storeName, { keyPath: definition.keyPath })
    }
  }
}

/**
 * 受控打开入口：直接 `factory.open(name, 6)`，在同一个 versionchange 事务内
 * 建缺失仓库、校验（可选）、分配本机 ID、转换、自检、提交。
 * - 成功：物理版本与正文一起提交为 v6；
 * - 任何失败：中止该升级事务，物理版本与全部记录一起回到原版本，并原样抛错供重试；
 * - 旧连接阻塞：保持等待并触发 onBlocked，绝不提前成功或当作空库。
 */
export function openCalculatorStorageForSchemeIdentityUpgrade(
  factory: IDBFactory,
  databaseName: string,
  options: OpenCalculatorStorageForSchemeIdentityUpgradeOptions = {},
): Promise<OpenedCalculatorStorageForSchemeIdentityUpgrade> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest
    try {
      request = factory.open(databaseName, CALCULATOR_SCHEME_IDENTITY_DATABASE_VERSION)
    } catch (error) {
      reject(new SchemeIdentityUpgradeError('打开存档数据库升级失败', error))
      return
    }
    let previousVersion = -1
    let upgradeStarted = false
    let upgradeResult: AppliedSchemeIdentityUpgrade | null = null
    let upgradeFailure: unknown = null
    let upgradePromise: Promise<AppliedSchemeIdentityUpgrade> | null = null

    request.onupgradeneeded = (event) => {
      const tx = request.transaction
      const db = request.result
      previousVersion = (event as IDBVersionChangeEvent).oldVersion
      try {
        if (!tx) throw new SchemeIdentityUpgradeError('版本升级缺少升级事务')
        // v1、v2 缺的仓库在版本事务内补齐，旧正文、草稿和隔离记录共用同一升级计划。
        ensureCalculatorStorageStores(db)
        upgradeStarted = true
        upgradePromise = applyCalculatorSchemeIdentityUpgradeInTransaction(tx, {
          ...options, physicalV4: previousVersion >= 4, beforeCommit: undefined,
        }).then(async result => {
          if (previousVersion < 5) await upgradeDirectories(tx, createLocalSchemeIdentityId)
          await upgradeBrowserFormulas(tx)
          options.beforeCommit?.()
          return result
        })
        upgradePromise.then(
          (result) => {
            upgradeResult = result
          },
          (error) => {
            upgradeFailure = error instanceof SchemeIdentityUpgradeError ? error : new SchemeIdentityUpgradeError(String(error), error)
            try {
              tx.abort()
            } catch {
              // 事务可能已中止，忽略
            }
          },
        )
      } catch (error) {
        upgradeFailure = error instanceof SchemeIdentityUpgradeError
          ? error
          : new SchemeIdentityUpgradeError('初始化版本升级事务失败', error)
        try {
          tx?.abort()
        } catch {
          // 事务可能已中止，忽略
        }
      }
    }
    request.onblocked = () => {
      options.onBlocked?.()
    }
    request.onsuccess = () => {
      const db = request.result
      if (upgradeFailure) {
        db.close()
        reject(upgradeFailure)
        return
      }
      if (!upgradeStarted) {
        resolve({ database: db, previousVersion: db.version, upgrade: null })
        return
      }
      const done = upgradePromise ?? Promise.resolve(null)
      done.then(
        () => {
          if (upgradeFailure) {
            db.close()
            reject(upgradeFailure)
            return
          }
          resolve({ database: db, previousVersion, upgrade: upgradeResult })
        },
        (error) => {
          db.close()
          reject(error)
        },
      )
    }
    request.onerror = () => {
      reject(upgradeFailure
        ?? new SchemeIdentityUpgradeError('打开存档数据库并升级失败', request.error))
    }
  })
}
export type CalculatorSchemeIdentityUpgradeState =
  | 'idle'
  | 'pending'
  | 'blocked'
  | 'completed'
  | 'failed'

export interface CalculatorSchemeIdentityUpgradeCoordinatorOptions
  extends Omit<OpenCalculatorStorageForSchemeIdentityUpgradeOptions, 'onBlocked'> {
  factory?: IDBFactory
  databaseName: string
  onStateChange?: (state: CalculatorSchemeIdentityUpgradeState) => void
  onBlocked?: () => void
}

/**
 * 可复用的升级请求协调器：暴露 pending / blocked 状态并对重复请求去重。
 * - 同一时刻只有一个进行中的打开/升级请求，重复调用返回同一个 Promise；
 * - 旧连接阻塞时进入 `blocked`（仍属于 pending），不会解析成空库或已完成；
 * - 失败后进入 `failed`，再次调用会发起新请求重试；
 * - 成功后再调用只会以 v5 打开，不会再次触发 versionchange 转换。
 */
export class CalculatorSchemeIdentityUpgradeCoordinator {
  private readonly factory?: IDBFactory
  private readonly databaseName: string
  private readonly options: CalculatorSchemeIdentityUpgradeCoordinatorOptions
  private stateValue: CalculatorSchemeIdentityUpgradeState = 'idle'
  private inflight: Promise<OpenedCalculatorStorageForSchemeIdentityUpgrade> | null = null

  constructor(options: CalculatorSchemeIdentityUpgradeCoordinatorOptions) {
    this.options = options
    this.factory = options.factory
    this.databaseName = options.databaseName
  }

  get state(): CalculatorSchemeIdentityUpgradeState {
    return this.stateValue
  }

  get isPending(): boolean {
    return this.stateValue === 'pending' || this.stateValue === 'blocked'
  }

  /** 当前进行中的请求；没有时返回 null，供界面显示等待状态或复用 */
  get pending(): Promise<OpenedCalculatorStorageForSchemeIdentityUpgrade> | null {
    return this.inflight
  }

  requestUpgrade(): Promise<OpenedCalculatorStorageForSchemeIdentityUpgrade> {
    if (this.inflight) return this.inflight
    const factory = this.factory
      ?? (typeof globalThis === 'undefined' ? undefined : globalThis.indexedDB)
    if (!factory) {
      return Promise.reject(new SchemeIdentityUpgradeError('当前环境没有可用的 IndexedDB'))
    }
    this.setState('pending')
    const promise = openCalculatorStorageForSchemeIdentityUpgrade(factory, this.databaseName, {
      beforeCommit: this.options.beforeCommit,
      now: this.options.now,
      verifySnapshotInWriteTransaction: this.options.verifySnapshotInWriteTransaction,
      onBlocked: () => {
        this.setState('blocked')
        this.options.onBlocked?.()
      },
    }).then(
      (result) => {
        this.setState('completed')
        return result
      },
      (error) => {
        this.setState('failed')
        throw error
      },
    )
    this.inflight = promise
    const clear = () => {
      if (this.inflight === promise) this.inflight = null
    }
    promise.then(clear, clear)
    return promise
  }

  private setState(state: CalculatorSchemeIdentityUpgradeState): void {
    if (this.stateValue === state) return
    this.stateValue = state
    this.options.onStateChange?.(state)
  }
}
