import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import { encodeBody, type Location, type StoredBody } from './calculatorDirectory'
import type { StoredSchemeRecord } from './calculatorStorage'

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
  throw new Error('当前环境没有可用的加密随机数，无法生成本机方案 ID')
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
    throw new Error(`写入方案 ${record.id} 失败`, { cause: error })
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
      throw new Error(`ID 生成器返回了不合规的本机 ID：${id}`)
    }
    const record: StoredSchemeRecord = { id, revision: 1, entry: { ...entry, id } }
    if (await addSchemeRecordIfAbsent(store, options.location ? encodeBody(record, options.location) : record) === 'added') return record
  }
  throw new Error(`方案 ${entry.name} 连续 ${maxAttempts} 次主键冲突，未写入`)
}
