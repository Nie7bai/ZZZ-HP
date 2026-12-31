import { requestResult } from './calculatorDirectory'
import { INCOMPATIBLE_SCHEME } from '@shared/schemeValidation.js'
import { getDefaultCalculatorStorage, type CalculatorStorage, type UpgradeArchive } from './calculatorStorage'

export const V8_DATABASE = 'zzz-hp-calculator-schemes-v8'
export const V7_DATABASE = 'zzz-hp-calculator-schemes-v7'
export const V6_DATABASE = 'zzz-hp-calculator-schemes-v6'
export const UPGRADE_DATABASES = { 6: V6_DATABASE, 7: V7_DATABASE, 8: V8_DATABASE } as const
export type UpgradeVersion = keyof typeof UPGRADE_DATABASES
const OLD_DATABASE = 'zzz-hp-calculator-storage'
export const CALCULATOR_LEGACY_STORAGE_KEYS = {
  schemeStore: 'zzz-hp-damage-calc-history',
  loadedSchemeId: 'zzz-hp-scheme-loaded',
  workingDraft: 'zzz-hp-damage-calc-draft',
  customSkills: 'zzz-hp-skill-library-custom',
  customSkillGroups: 'zzz-hp-skill-groups-custom',
} as const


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

class MissingOriginalDatabase extends Error {}

// 不指定版本。只有本次主动中止的建库事务能证明旧库不存在。
async function openOriginalDatabase(factory: IDBFactory, name: string) {
  const request = factory.open(name)
  let creating = false
  request.onupgradeneeded = event => {
    creating = event.oldVersion === 0
    request.transaction?.abort()
  }
  return new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('原库被占用，请关闭旧页面后重试'))
    }
    request.onsuccess = () => blocked ? request.result.close() : resolve(request.result)
    request.onerror = () => reject(creating && request.error?.name === 'AbortError'
      ? new MissingOriginalDatabase('未找到原库 ' + name)
      : request.error)
  })
}

function readComplete(tx: IDBTransaction) {
  return new Promise<void>((ok, fail) => {
    tx.oncomplete = () => ok()
    tx.onabort = () => fail(tx.error ?? new Error('读取旧库中断'))
  })
}

export async function readOriginalStores(factory: IDBFactory, selected?: string[], name = OLD_DATABASE) {
  const db = await openOriginalDatabase(factory, name)
  try {
    const names = Array.from(db.objectStoreNames).filter(name => !selected || selected.includes(name))
    if (!names.length) return { version: db.version, stores: {} }
    const tx = db.transaction(names, 'readonly')
    const done = readComplete(tx)
    const reads = names.map(async name => {
      const store = tx.objectStore(name)
      const [keys, values] = await Promise.all([requestResult(store.getAllKeys()), requestResult(store.getAll())])
      return [name,{ keys,values }] as const
    })
    const [rows] = await Promise.all([Promise.all(reads),done])
    return { version: db.version, stores: Object.fromEntries(rows) }
  } finally { db.close() }
}

const V8_META_ERROR = '无法核对 v8 旧库升级记录，请先取回 v8 原件'

// 启动提示只关心标记是否存在。取回及确认升级仍由 readSavedUpgrade 校验备份正文。
async function v8UpgradeMarkers(factory: IDBFactory) {
  const db = await openOriginalDatabase(factory, V8_DATABASE)
  try {
    if (!db.objectStoreNames.contains('meta')) throw new Error(V8_META_ERROR)
    const tx = db.transaction('meta', 'readonly')
    const meta = tx.objectStore('meta')
    const [version, v6, v7] = await Promise.all([
      requestResult(meta.get('schemePackVersion')),
      requestResult(meta.getKey('upgrade-v6')),
      requestResult(meta.getKey('upgrade-v7')),
      readComplete(tx),
    ])
    if (version?.value !== 8 || meta.keyPath !== 'key') throw new Error(V8_META_ERROR)
    return { 6: v6 !== undefined, 7: v7 !== undefined }
  } finally { db.close() }
}

/** v8 曾接受 v6、v7 升级。旧库尚未迁入新版时也必须认首次确认时的固定原件。 */
export function earlierUpgradeFromMeta(records: UpgradeArchive[], version: 6 | 7) {
  const key = 'upgrade-v' + version
  const record = records.find(row => row.key === key)
  if (!record) return undefined
  if (typeof record.backup !== 'string' || typeof record.history !== 'string') {
    throw new Error('旧版升级记录损坏 ' + key + '，请取回 v8 原件')
  }
  return { key, backup: record.backup, history: record.history }
}

export async function readSavedUpgrade(version: UpgradeVersion, storage: CalculatorStorage, factory: IDBFactory) {
  const current = await storage.readUpgradeArchive(version)
  if (current || version === 8) return current
  const canList = typeof factory.databases === 'function'
  if (canList && !(await factory.databases()).some(db => db.name === V8_DATABASE)) return undefined
  const original = await readOriginalStores(factory, ['meta'], V8_DATABASE).catch(error => {
    if (!canList && error instanceof MissingOriginalDatabase) return undefined
    throw error
  })
  if (!original) return undefined
  const records = original.stores.meta?.values
  if (!records || !records.some(row => row.key === 'schemePackVersion' && row.value === 8)) {
    throw new Error(V8_META_ERROR)
  }
  return earlierUpgradeFromMeta(records, version)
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

export async function checkCalculatorStorage({
  storage = getDefaultCalculatorStorage(), factory = globalThis.indexedDB, getLegacyItem = readKey,
}: ArchiveOptions = {}) {
  if (factory && typeof factory.databases !== 'function') {
    const notice = '当前浏览器无法自动检测旧库。如有 v6、v7 或 v8 方案，请在「方案库 → 更多」中按版本取回原件或升级。'
    return { status: 'ready' as const, notice, legacySource: '' }
  }
  let notice = ''
  let legacySource = ''
  try {
    const db = await databaseInfo(factory)
    const keys = Object.values(CALCULATOR_LEGACY_STORAGE_KEYS).filter(key => getLegacyItem(key) !== null)
    if (db || keys.length) {
      legacySource = [db && (OLD_DATABASE + ' v' + db.version), ...keys].filter(Boolean).join('、')
      notice = `旧档${INCOMPATIBLE_SCHEME}。在「方案库 → 更多」中可取回旧版原件。`
    }
  } catch (err) {
    notice = '旧档读取未完成，原件仍在原位置。' + String(err) + '。请在方案库取回原件或刷新重试。'
  }
  try {
    const names = new Set((await factory.databases()).map(db => db.name))
    let earlier: Record<6 | 7, boolean> | undefined
    for (const version of [8, 7, 6] as const) {
      if (!names.has(UPGRADE_DATABASES[version]) || await storage.hasUpgradeArchive(version)) continue
      if (version !== 8 && names.has(V8_DATABASE)) {
        earlier ??= await v8UpgradeMarkers(factory)
        if (earlier[version]) continue
      }
      notice += ' 检测到 v' + version + ' 方案库，可在「方案库 → 更多」取回原件并升级。'
    }
  } catch (error) {
    notice += ' 无法确认历史方案库状态，请在「方案库 → 更多」重试取回。' + String(error)
  }
  return { status: 'ready' as const, notice, legacySource }
}
