import { quarantineUnavailableGroup, groupRecoveryIssues } from './legacySkillFormulas'
import type { SchemeQuarantineRecord } from './schemeQuarantine'
/**
 * 计算页旧浏览器存档的一次性迁移编排（P3）
 *
 * 对外只给 P4 两个操作：
 * - `checkCalculatorStorage`：先读 P2 完成标记；已完成时完全不碰旧 Storage getter。
 *   未完成时只要五个旧键中任意一个有值（含空字符串）就返回 `needs-confirmation`；
 *   五个键全缺失时直接初始化空库。
 * - `confirmCalculatorStorageMigration`：用户确认后重新只读五个旧键，严格解码并交给 P2
 *   `initializeMigration`；登记完成标记前同步复核五个原始值，变化时抛
 *   `LegacyStorageChangedError` 并整体回滚，旧键不动，可再次确认重试。
 *
 * 本模块只调用 getter，不写入、不删除、不备份旧键；解码错误沿用 P1 的
 * `LegacyStorageDecodeError`（带来源键与记录定位），读取异常统一包装为
 * `LegacyStorageReadError`（带键名与原因）。所有 IndexedDB 异常原样抛给 UI。
 */
import type { SkillGroup } from '@/types/calculator'
import type { DamageCalcWorkingDraft } from '@/types/damageCalcHistory'
import { getDefaultCalculatorStorage } from './calculatorStorage'
import type { CalculatorStorage, CalculatorStorageMigrationData } from './calculatorStorage'
import { decodeLegacySchemesForMigration, decodeLegacyWorkingDraft } from './damageCalcHistory'
import { decodeLegacySkillBatch } from './skillLibrary'
import { legacySchemeMatches } from './legacySchemeReference'
import { decodeLegacyCustomSkillGroups } from './skillGroup'

/** 五个旧浏览器键；顺序固定，复核与错误提示共用 */
export const CALCULATOR_LEGACY_STORAGE_KEYS = {
  schemeStore: 'zzz-hp-damage-calc-history',
  loadedSchemeId: 'zzz-hp-scheme-loaded',
  workingDraft: 'zzz-hp-damage-calc-draft',
  customSkills: 'zzz-hp-skill-library-custom',
  customSkillGroups: 'zzz-hp-skill-groups-custom',
} as const

export type CalculatorLegacyStorageKey =
  (typeof CALCULATOR_LEGACY_STORAGE_KEYS)[keyof typeof CALCULATOR_LEGACY_STORAGE_KEYS]

const LEGACY_STORAGE_KEY_ORDER: readonly CalculatorLegacyStorageKey[] = [
  CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore,
  CALCULATOR_LEGACY_STORAGE_KEYS.loadedSchemeId,
  CALCULATOR_LEGACY_STORAGE_KEYS.workingDraft,
  CALCULATOR_LEGACY_STORAGE_KEYS.customSkills,
  CALCULATOR_LEGACY_STORAGE_KEYS.customSkillGroups,
]

/** 读取旧键失败：保留键名与原始原因（SecurityError 等可直接展示给 UI） */
export class LegacyStorageReadError extends Error {
  readonly key: string
  readonly reason: string
  readonly cause?: unknown

  constructor(key: string, cause: unknown) {
    const reason =
      cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause ?? '未知错误')
    super(`读取旧存档键 ${key} 失败：${reason}`)
    this.name = 'LegacyStorageReadError'
    this.key = key
    this.reason = reason
    this.cause = cause
  }
}

/** 采集后到登记完成前旧键发生变化（包括键从缺失变为存在） */
export class LegacyStorageChangedError extends Error {
  readonly changedKeys: CalculatorLegacyStorageKey[]

  constructor(changedKeys: CalculatorLegacyStorageKey[]) {
    super(`旧存档在确认期间发生变化：${changedKeys.join('、')}；请关闭或刷新旧版页面后重新确认`)
    this.name = 'LegacyStorageChangedError'
    this.changedKeys = changedKeys
  }
}

export type CalculatorStorageMigrationStatus = 'ready' | 'needs-confirmation'

export interface CalculatorStorageMigrationCheckResult {
  status: CalculatorStorageMigrationStatus
  /** 需要确认时列出实际有值的旧键；ready 时为空 */
  legacyKeysWithValues: CalculatorLegacyStorageKey[]
}

export interface CalculatorStorageMigrationConfirmResult {
  status: 'ready'
  /** 本次确认是否实际写入并登记完成标记；另一标签已先完成时为 false */
  migrated: boolean
  alreadyCompleted: boolean
  renamedSchemes: { oldPath: string; newPath: string }[]
  needsSchemeSelection: boolean
}

export interface CalculatorStorageMigrationOptions {
  /** 默认使用应用共享实例；测试注入独立 IndexedDB */
  storage?: CalculatorStorage
  /** 默认只读浏览器 localStorage；测试注入内存 Storage */
  getLegacyItem?: (key: string) => string | null
}

type LegacySnapshot = Record<CalculatorLegacyStorageKey, string | null>

function defaultLegacyItemGetter(key: string): string | null {
  if (typeof localStorage === 'undefined') return null
  return localStorage.getItem(key)
}

function readLegacyItem(
  getLegacyItem: (key: string) => string | null,
  key: CalculatorLegacyStorageKey,
): string | null {
  try {
    return getLegacyItem(key)
  } catch (error) {
    throw new LegacyStorageReadError(key, error)
  }
}

function readLegacySnapshot(
  getLegacyItem: (key: string) => string | null,
): LegacySnapshot {
  return {
    [CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore]: readLegacyItem(
      getLegacyItem,
      CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore,
    ),
    [CALCULATOR_LEGACY_STORAGE_KEYS.loadedSchemeId]: readLegacyItem(
      getLegacyItem,
      CALCULATOR_LEGACY_STORAGE_KEYS.loadedSchemeId,
    ),
    [CALCULATOR_LEGACY_STORAGE_KEYS.workingDraft]: readLegacyItem(
      getLegacyItem,
      CALCULATOR_LEGACY_STORAGE_KEYS.workingDraft,
    ),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkills]: readLegacyItem(
      getLegacyItem,
      CALCULATOR_LEGACY_STORAGE_KEYS.customSkills,
    ),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkillGroups]: readLegacyItem(
      getLegacyItem,
      CALCULATOR_LEGACY_STORAGE_KEYS.customSkillGroups,
    ),
  }
}

function legacyKeysWithValues(snapshot: LegacySnapshot): CalculatorLegacyStorageKey[] {
  return LEGACY_STORAGE_KEY_ORDER.filter((key) => snapshot[key] !== null)
}

function decodeLegacySnapshot(snapshot: LegacySnapshot): CalculatorStorageMigrationData & {
  renamedSchemes: CalculatorStorageMigrationConfirmResult['renamedSchemes']
  needsSchemeSelection: boolean
} {
  const decodedDraft: DamageCalcWorkingDraft | null = decodeLegacyWorkingDraft(
    snapshot[CALCULATOR_LEGACY_STORAGE_KEYS.workingDraft],
  )
  const originalGroups = new Map<string, unknown>()
  const customGroups: SkillGroup[] = decodeLegacyCustomSkillGroups(
    snapshot[CALCULATOR_LEGACY_STORAGE_KEYS.customSkillGroups], originalGroups,
  )
  const skillQuarantine: SchemeQuarantineRecord[] = []
  const { skills: customSkills, originals, invalid, invalidGroups, upgrade, upgradeDraft } = decodeLegacySkillBatch(
    snapshot[CALCULATOR_LEGACY_STORAGE_KEYS.customSkills], [...originalGroups.values()], skillQuarantine,
  )
  const usableGroups = customGroups.filter((group, index) => {
    const unavailable = groupRecoveryIssues(group, invalid, invalidGroups)
    if (!unavailable.length) return true
    skillQuarantine.push(quarantineUnavailableGroup(
      'legacy-group:' + index + ':' + group.id, unavailable, originalGroups.get(group.id), originals,
    ))
    return false
  })
  const loadedId = snapshot[CALCULATOR_LEGACY_STORAGE_KEYS.loadedSchemeId]
  const schemes = decodeLegacySchemesForMigration(
    snapshot[CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore],
    loadedId,
    originals,
    [...originalGroups.values()],
  )
  const draftId = decodedDraft?.loadedSchemeId
  const remappedDraftId = draftId ? schemes.resolveCollisionReference(draftId) : undefined
  const reference = remappedDraftId ?? draftId ?? schemes.loadedId
  const entries = schemes.store.schemes
  const matches = legacySchemeMatches(Object.entries(entries).map(([legacyId, entry]) => ({ legacyId, entry })), reference)
  const source = matches.length === 1 ? matches[0] : undefined
  const draft = decodedDraft && upgradeDraft({ ...decodedDraft, loadedSchemeId: source?.legacyId ?? '' }, source?.entry)
  for (const [key, entry] of Object.entries(entries)) entries[key] = upgrade(entry, key)
  return {
    store: schemes.store,
    renamedSchemes: schemes.renamedSchemes,
    needsSchemeSelection: schemes.renamedSchemes.length > 0 &&
      (remappedDraftId === '' || (loadedId != null && schemes.resolveCollisionReference(loadedId) === '')),
    quarantine: [...schemes.quarantine, ...skillQuarantine],
    draft,
    // 当前方案 ID 与草稿内的 loadedSchemeId 各自保留原语义；空串按「未选中」写入 null
    loadedSchemeId: schemes.loadedId && Object.hasOwn(schemes.store.schemes, schemes.loadedId)
      ? schemes.loadedId : null,
    customSkills,
    customGroups: usableGroups,
  }
}

function assertLegacySnapshotUnchanged(
  expected: LegacySnapshot,
  getLegacyItem: (key: string) => string | null,
): void {
  const current = readLegacySnapshot(getLegacyItem)
  const changedKeys = LEGACY_STORAGE_KEY_ORDER.filter((key) => current[key] !== expected[key])
  if (changedKeys.length > 0) throw new LegacyStorageChangedError(changedKeys)
}

/**
 * 检查是否需要迁移。已完成（含另一标签刚完成）时直接返回 ready，且不调用旧 getter。
 * 没有完成标记时：任一旧键有值（包括已存在的空字符串）返回 needs-confirmation 且不写；
 * 五个键全部缺失才在同一事务内初始化空库并登记完成标记。
 */
export async function checkCalculatorStorage(
  options: CalculatorStorageMigrationOptions = {},
): Promise<CalculatorStorageMigrationCheckResult> {
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const getLegacyItem = options.getLegacyItem ?? defaultLegacyItemGetter
  if (await storage.readMigrationCompleted()) {
    return { status: 'ready', legacyKeysWithValues: [] }
  }
  const snapshot = readLegacySnapshot(getLegacyItem)
  const presentKeys = legacyKeysWithValues(snapshot)
  if (presentKeys.length > 0) {
    return { status: 'needs-confirmation', legacyKeysWithValues: presentKeys }
  }
  await storage.initializeMigration({
    data: decodeLegacySnapshot(snapshot),
    verifyLegacySnapshot: () => assertLegacySnapshotUnchanged(snapshot, getLegacyItem),
  })
  return { status: 'ready', legacyKeysWithValues: [] }
}

/**
 * 用户确认后迁移：重新读取五个旧键（不沿用检查时的值），严格解码后交给 P2 原子初始化。
 * 复核失败抛 `LegacyStorageChangedError`，事务整体回滚；修复或刷新旧页面后可再次调用重试。
 */
export async function confirmCalculatorStorageMigration(
  options: CalculatorStorageMigrationOptions = {},
): Promise<CalculatorStorageMigrationConfirmResult> {
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const getLegacyItem = options.getLegacyItem ?? defaultLegacyItemGetter
  if (await storage.readMigrationCompleted()) {
    return { status: 'ready', migrated: false, alreadyCompleted: true, renamedSchemes: [], needsSchemeSelection: false }
  }
  const snapshot = readLegacySnapshot(getLegacyItem)
  const data = decodeLegacySnapshot(snapshot)
  const result = await storage.initializeMigration({
    data,
    verifyLegacySnapshot: () => assertLegacySnapshotUnchanged(snapshot, getLegacyItem),
  })
  return {
    status: 'ready',
    migrated: result.initialized,
    alreadyCompleted: result.alreadyCompleted,
    renamedSchemes: result.initialized ? data.renamedSchemes : [],
    needsSchemeSelection: result.initialized && data.needsSchemeSelection,
  }
}
