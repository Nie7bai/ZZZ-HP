import { requestResult } from './calculatorDirectory'
import { INCOMPATIBLE_SCHEME } from '@shared/schemeValidation.js'
import { getDefaultCalculatorStorage, type CalculatorStorage } from './calculatorStorage'
import { normalizeSkillForWrite } from './skillLibrary'
import type { Skill } from '@/types/calculator'

export const V6_DATABASE = 'zzz-hp-calculator-schemes-v6'
const OLD_DATABASE = 'zzz-hp-calculator-storage'
export const CALCULATOR_LEGACY_STORAGE_KEYS = {
  schemeStore: 'zzz-hp-damage-calc-history',
  loadedSchemeId: 'zzz-hp-scheme-loaded',
  workingDraft: 'zzz-hp-damage-calc-draft',
  customSkills: 'zzz-hp-skill-library-custom',
  customSkillGroups: 'zzz-hp-skill-groups-custom',
} as const

const LEGACY_AUTO_UPGRADE_KEY = 'zzz-hp-legacy-auto-upgraded'

export interface LegacyAutoUpgradeState {
  v6?: boolean
  legacy?: boolean
}

/** 浏览器里哪类旧方案已经自动/手动迁入过新版库，避免每次加载重复合并。 */
export function readLegacyAutoUpgradeState(): LegacyAutoUpgradeState {
  try {
    const raw = globalThis.localStorage?.getItem(LEGACY_AUTO_UPGRADE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed as LegacyAutoUpgradeState : {}
  } catch {
    return {}
  }
}

export function markLegacyAutoUpgradeDone(kind: keyof LegacyAutoUpgradeState) {
  try {
    if (!globalThis.localStorage) return
    const next = { ...readLegacyAutoUpgradeState(), [kind]: true }
    globalThis.localStorage.setItem(LEGACY_AUTO_UPGRADE_KEY, JSON.stringify(next))
  } catch {
    /* 存不下只影响下次是否再自动尝试，不影响本次结果 */
  }
}


type ArchiveOptions = {
  factory?: IDBFactory
  storage?: CalculatorStorage
  getLegacyItem?: (key: string) => string | null
}

const readKey = (key: string) => globalThis.localStorage?.getItem(key) ?? null

async function databaseInfo(factory: IDBFactory) {
  if (typeof factory.databases !== 'function') throw new Error('浏览器无法枚举旧库，请保留原浏览器资料并在支持此功能的浏览器中重试')
  return (await factory.databases()).find(info => info.name === OLD_DATABASE)
}

// 不指定版本。探测与打开之间若旧库已被删除，终止创建事务。
export async function readOriginalStores(factory: IDBFactory, selected?: string[], name = OLD_DATABASE) {
  const request = factory.open(name)
  request.onupgradeneeded = () => request.transaction?.abort()
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('原库被占用，请关闭旧页面后重试'))
    }
    request.onsuccess = () => blocked ? request.result.close() : resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    const names = Array.from(db.objectStoreNames).filter(name => !selected || selected.includes(name))
    if (!names.length) return { version: db.version, stores: {} }
    const tx = db.transaction(names, 'readonly')
    const done = new Promise<void>((ok,no) => {
      tx.oncomplete = () => ok()
      tx.onabort = () => no(tx.error ?? new Error('读取旧库中断'))
    })
    const reads = names.map(async name => {
      const store = tx.objectStore(name)
      const [keys, values] = await Promise.all([requestResult(store.getAllKeys()), requestResult(store.getAll())])
      return [name,{ keys,values }] as const
    })
    const [rows] = await Promise.all([Promise.all(reads),done])
    return { version: db.version, stores: Object.fromEntries(rows) }
  } finally { db.close() }
}

export function serializeOriginalArchive(payload: object) {
  // IndexedDB 保留显式 undefined，JSON 会省略对象键或把数组项改成 null。
  const undefinedPaths: string[][] = []
  const path: string[] = []
  const ancestors = new Set<object>()
  function unsupported(): never {
    throw new Error('旧档中有无法无损导出的值，请保留浏览器数据（' + path.join('.') + '）')
  }
  function inspect(value: unknown) {
    if (value === undefined) {
      undefinedPaths.push([...path])
      return
    }
    if (value === null || typeof value === 'boolean' || typeof value === 'string' ||
      (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0))) return
    if (typeof value !== 'object' || ancestors.has(value)) unsupported()
    const entries = Object.entries(value)
    if (Array.isArray(value)) {
      // JSON 只保留连续数组下标，空位和其他自有字段都不能无损写出。
      if (entries.length !== value.length || entries.some(([key], index) => key !== String(index))) unsupported()
    } else if (Object.getPrototypeOf(value) !== Object.prototype) unsupported()
    ancestors.add(value)
    for (const [key, item] of entries) {
      path.push(key)
      inspect(item)
      path.pop()
    }
    ancestors.delete(value)
  }
  inspect(payload)
  if (!undefinedPaths.length) return JSON.stringify(payload)
  return JSON.stringify({ ...payload, undefinedPaths }, (_key, value) => value === undefined ? null : value)
}

export async function exportOriginalArchive({ factory = globalThis.indexedDB, getLegacyItem = readKey }: ArchiveOptions = {}) {
  const keys = Object.values(CALCULATOR_LEGACY_STORAGE_KEYS)
  const localStorage = Object.fromEntries(keys.map(key => [key, getLegacyItem(key)]))
  const database = await databaseInfo(factory) ? await readOriginalStores(factory) : null
  if (!database && Object.values(localStorage).every(value => value === null)) throw new Error('未找到旧版原件，请核对站点和浏览器配置')
  return serializeOriginalArchive({ type: 'zzz-hp-scheme-recovery', source: OLD_DATABASE, localStorage, database })
}

export async function downloadOriginalArchive() {
  const json = await exportOriginalArchive()
  downloadArchiveJson(json, 'zzz-hp-originals')
}

export function downloadArchiveJson(json: string, prefix: string) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = prefix + '-' + Date.now() + '.json'
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

/** 检测浏览器里是否还有旧版方案库或旧档原始数据（只读，不触发转换或清理）。 */
export async function detectLegacyArchiveSources({
  factory = globalThis.indexedDB,
  getLegacyItem = readKey,
}: Pick<ArchiveOptions, 'factory' | 'getLegacyItem'> = {}) {
  const legacyKeys = Object.values(CALCULATOR_LEGACY_STORAGE_KEYS).filter(key => getLegacyItem(key) !== null)
  let hasLegacyDb = false
  let hasV6 = false
  try {
    const databases = await factory?.databases?.()
    hasLegacyDb = Boolean(databases?.some(db => db.name === OLD_DATABASE))
    hasV6 = Boolean(databases?.some(db => db.name === V6_DATABASE))
  } catch {
    /* 无法枚举时只按旧 storage 键判断 */
  }
  return {
    hasV6,
    hasLegacy: hasLegacyDb || legacyKeys.length > 0,
    legacySource: [hasLegacyDb && OLD_DATABASE, ...legacyKeys].filter(Boolean).join('、'),
  }
}

/** 仅供用户明确确认后调用。deleteDatabase 被阻塞时请求仍有效，不能当作失败重发。 */
export async function clearConfirmedLegacyArchive({
  factory = globalThis.indexedDB,
  getLegacyItem = readKey,
  removeLegacyItem = key => globalThis.localStorage.removeItem(key),
  onBlocked,
}: Pick<ArchiveOptions, 'factory' | 'getLegacyItem'> & {
  removeLegacyItem?: (key: string) => void
  onBlocked?: () => void
} = {}) {
  const keys = Object.values(CALCULATOR_LEGACY_STORAGE_KEYS)
  const confirmed = keys.map(key => [key, getLegacyItem(key)] as const)
  if (await databaseInfo(factory)) {
    const request = factory.deleteDatabase(OLD_DATABASE)
    request.onblocked = () => onBlocked?.()
    await requestResult(request)
  }
  // 等待期间旧页面可能写入新内容，留给用户重新取回和确认。
  for (const [key, value] of confirmed) {
    if (value !== null && getLegacyItem(key) === value) removeLegacyItem(key)
  }
  if (await databaseInfo(factory) || keys.some(key => getLegacyItem(key) !== null)) {
    throw new Error('仍有旧档残留，请关闭旧页面，核对备份后重试。')
  }
}

function independentCatalog(values: unknown[]): { skills: Skill[]; omitted: number } {
  const skills = new Map<string,Skill>()
  const reserved = new Set<string>()
  for (const [index, raw] of values.entries()) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string,unknown>
    if (typeof row.id !== 'string' || !row.id.trim() || row.id.trim() !== row.id) continue
    if (reserved.has(row.id)) { skills.delete(row.id); continue }
    reserved.add(row.id)
    if (row.ownerGroupId != null || row.source !== 'custom' || row.cloneRelationMode === 'follow' ||
        !row.damageType || !row.multiplierMode) continue
    try { skills.set(row.id, normalizeSkillForWrite(row, null, index, true)) }
    catch { /* 不能确认属于现行格式，原定义留在原库。 */ }
  }
  return { skills: [...skills.values()], omitted: values.length - skills.size }
}

/** 新库可独立使用，旧库查看或读取失败不影响新草稿。 */
export async function checkCalculatorStorage({
  storage = getDefaultCalculatorStorage(), factory = globalThis.indexedDB, getLegacyItem = readKey, readPresetSkills,
}: ArchiveOptions & { readPresetSkills: () => Promise<Skill[]> }) {
  const copied = await storage.importedSkillCatalog()
  const upgraded = readLegacyAutoUpgradeState()
  let notice = ''
  let legacySource = ''
  let dismissible = true
  try {
    const db = await databaseInfo(factory)
    const keys = Object.values(CALCULATOR_LEGACY_STORAGE_KEYS).filter(key => getLegacyItem(key) !== null)
    if (db || keys.length) {
      legacySource = [db && (OLD_DATABASE + ' v' + db.version), ...keys].filter(Boolean).join('、')
      if (upgraded.legacy) {
        notice = '检测到旧版浏览器原件已转换迁移，原件仍保留在原位置。核对后可清理旧档。'
      } else {
        notice = `旧档${INCOMPATIBLE_SCHEME}。在「方案库 → 更多 → 旧版方案升级…」中可备份并升级旧版原件。`
        dismissible = false
      }
    }
    if (!copied && (db || keys.length)) {
      const saved = db ? await readOriginalStores(factory, ['customSkills']) : null
      const existing = saved?.stores.customSkills?.values
      const values = existing ?? JSON.parse(getLegacyItem(CALCULATOR_LEGACY_STORAGE_KEYS.customSkills) ?? '[]')
      if (!Array.isArray(values)) throw new Error('自建招式目录不是数组')
      const catalog = independentCatalog(values)
      const presets = catalog.skills.length ? await readPresetSkills() : []
      const conflicts = await storage.addIndependentSkillsOnce(catalog.skills, new Set(presets.map(skill => skill.id)))
      if (catalog.omitted) notice += ' 保留在原位置的非独立或无法确认的招式 ' + catalog.omitted + ' 条。'
      if (conflicts.length) notice += ' 预设或本机已有同号招式，未覆盖：' + conflicts.join('、')
    }
  } catch (err) {
    notice = '旧档读取未完成，原件仍在原位置。' + String(err) + '。请在方案库取回原件或刷新重试。'
    dismissible = false
  }
  try {
    if (typeof factory.databases === 'function' && (await factory.databases()).some(db => db.name === V6_DATABASE)) {
      if (!upgraded.v6) {
        const saved = await storage.readFullSnapshot().catch(() => null)
        const hasSchemes = (saved?.schemeList.length ?? 0) > 0 || Object.keys(saved?.store.schemes ?? {}).length > 0
        notice += hasSchemes
          ? ' 检测到浏览器仍保留 v6 方案库原件；新版库已有方案，如需合并可在「方案库 → 更多 → 旧版方案升级…」处理。'
          : ' 检测到 v6 方案库，可在「方案库 → 更多 → 旧版方案升级…」中升级。'
        dismissible = false
      }
    }
  } catch (error) {
    notice += ' 无法确认 v6 方案库状态，请在「方案库 → 更多 → 旧版方案升级…」中重试。' + String(error)
    dismissible = false
  }
  return { status: 'ready' as const, notice, legacySource, dismissible }
}
