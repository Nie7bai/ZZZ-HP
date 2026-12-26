import * as discRules from '@shared/driveDiscRules.js'
import { discBuildError, type DriveDiscPiece, type DiscBuild } from './driveDiscBuild'

export interface InventoryItem {
  piece: DriveDiscPiece
  locked: boolean
  source?: { provider: string; externalId: string }
  tag?: string
}
export interface InventorySnapshot {
  revision: number
  items: InventoryItem[]
}
type Equipped = { discBuild?: DiscBuild }
export function occupiedBy(team: readonly Equipped[], active: number, id: string) {
  return discRules.occupiedBy(team, active, id)
}
export function uniqueEquippedDiscs(team: readonly Equipped[]) {
  return discRules.uniqueEquippedDiscs(team)
}
export function equipDisc(build: DiscBuild, piece: DriveDiscPiece): DiscBuild {
  if (!build.individual) throw Error('请先切换到逐盘录入')
  const snapshot: DriveDiscPiece = { ...JSON.parse(JSON.stringify(piece)), inventory: true }
  return {
    ...build,
    pieces: [...build.pieces.filter((p) => p.slot !== piece.slot), snapshot].sort(
      (a, b) => a.slot - b.slot,
    ),
  }
}
export function discSignature(p: DriveDiscPiece) {
  return JSON.stringify([
    p.slot,
    p.setId,
    p.rank,
    p.level,
    p.main,
    p.mainValue,
    p.element,
    p.subs.map((s) => [s.key, s.upgrades]).sort(),
  ])
}
function sourceKey(item: InventoryItem) {
  return item.source ? JSON.stringify([item.source.provider, item.source.externalId]) : ''
}
function onlyKeys(obj: object, keys: string[]) {
  return Object.keys(obj).every((k) => keys.includes(k))
}
function normalizeTag(tag: unknown) {
  return typeof tag === 'string' ? tag.trim() : ''
}
function validate(items: InventoryItem[]) {
  if (!Array.isArray(items)) throw Error('库存列表格式错误')
  const ids = new Set<string>(),
    sources = new Set<string>()
  items.forEach((item, index) => {
    const prefix = '第 ' + (index + 1) + ' 张盘 · '
    const p = item?.piece
    if (
      !p ||
      typeof item.locked !== 'boolean' ||
      !onlyKeys(item, ['piece', 'locked', 'source', 'tag']) ||
      !onlyKeys(p, ['id', 'setId', 'slot', 'level', 'rank', 'main', 'mainValue', 'element', 'subs']) ||
      (item.tag !== undefined &&
        (typeof item.tag !== 'string' || !item.tag.trim() || item.tag.trim().length > 20)) ||
      (item.source !== undefined &&
        (!item.source ||
          !onlyKeys(item.source, ['provider', 'externalId']) ||
          ![item.source.provider, item.source.externalId].every(
            (v) => typeof v === 'string' && v.trim(),
          )))
    )
      throw Error(prefix + '记录格式错误')
    const error = discBuildError({ individual: true, pieces: [p], extraPairs: [] })
    if (error || p.subs.some((sub) => !onlyKeys(sub, ['key', 'upgrades'])))
      throw Error(prefix + (error || '副属性格式错误'))
    if (ids.has(p.id)) throw Error(prefix + 'ID 重复 ' + p.id)
    ids.add(p.id)
    const source = sourceKey(item)
    if (source && sources.has(source)) throw Error(prefix + '外部来源重复')
    if (source) sources.add(source)
  })
}
export function mergeInventory(items: InventoryItem[], incoming: InventoryItem[]) {
  validate(incoming)
  const map = new Map(items.map((item) => [item.piece.id, item]))
  const signatures = new Set(items.map((item) => discSignature(item.piece)))
  let similar = 0
  for (const item of incoming) {
    const known = map.get(item.piece.id)
    const signature = discSignature(item.piece)
    if (known) {
      if (
        discSignature(known.piece) !== signature ||
        known.locked !== item.locked ||
        sourceKey(known) !== sourceKey(item) ||
        normalizeTag(known.tag) !== normalizeTag(item.tag)
      )
        throw Error('ID ' + item.piece.id + ' 与库存内容冲突，未写入。请核对原盘和文件。')
      continue
    }
    if (signatures.has(signature)) similar++
    signatures.add(signature)
    map.set(item.piece.id, item)
  }
  const result = [...map.values()]
  validate(result)
  const added = result.length - items.length
  return { items: result, added, similar, skipped: incoming.length - added }
}
export function changeInventory(items: InventoryItem[], id: string, next: InventoryItem | null) {
  const old = items.find((item) => item.piece.id === id)
  if (!old) throw Error('找不到该盘，请刷新仓库')
  if (
    next &&
    (next.piece.id !== id || next.piece.slot !== old.piece.slot || sourceKey(old) !== sourceKey(next))
  )
    throw Error('不能更改盘的身份、来源或位置')
  if (
    old.locked &&
    (!next ||
      discSignature(next.piece) !== discSignature(old.piece) ||
      normalizeTag(next.tag) !== normalizeTag(old.tag))
  )
    throw Error('请先解锁')
  const result = next
    ? items.map((item) => (item === old ? next : item))
    : items.filter((item) => item !== old)
  validate(result)
  return result
}
export function encodeInventory(items: InventoryItem[]) {
  validate(items)
  return JSON.stringify({ type: 'zzz-hp-drive-discs', version: 1, items }, null, 2)
}
export function decodeInventory(text: string): InventoryItem[] {
  const pack = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (pack?.type !== 'zzz-hp-drive-discs' || pack.version !== 1)
    throw Error('请选择驱动盘仓库导出的 JSON 文件')
  validate(pack.items)
  return pack.items
}

// 独立于方案库。版本核对与写入必须在同一读写事务中完成。
export function inventoryStorage(
  factory: IDBFactory = indexedDB,
  databaseName = 'zzz-hp-disc-inventory',
) {
  function access(update?: InventorySnapshot): Promise<InventorySnapshot> {
    return new Promise((resolve, reject) => {
      const req = factory.open(databaseName, 1)
      let blocked = false
      req.onblocked = () => {
        blocked = true
        reject(Error('仓库被旧页面占用，请关闭旧页面后重试'))
      }
      req.onupgradeneeded = () => req.result.createObjectStore('inventory')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        if (blocked) {
          db.close()
          return
        }
        db.onversionchange = () => db.close()
        try {
          const tx = db.transaction('inventory', update ? 'readwrite' : 'readonly')
          const store = tx.objectStore('inventory')
          let result: InventorySnapshot
          tx.onabort = () => {
            db.close()
            reject(tx.error ?? Error('库存事务中断，未保存'))
          }
          tx.oncomplete = () => {
            db.close()
            resolve(result)
          }
          const read = store.get('current')
          read.onsuccess = () => {
            try {
              result = read.result === undefined ? { revision: 0, items: [] } : read.result
              if (!Number.isSafeInteger(result?.revision) || result.revision < 0)
                throw Error('仓库版本损坏')
              validate(result.items)
              if (!update) return
              if (update.revision !== result.revision) throw Error('仓库已在其他页面更新，请刷新后重试')
              validate(update.items)
              result = { revision: result.revision + 1, items: update.items }
              store.put(result, 'current')
            } catch (e) {
              reject(e)
              tx.abort()
            }
          }
        } catch (e) {
          db.close()
          reject(e)
        }
      }
    })
  }
  return {
    read: () => access(),
    save: (revision: number, items: InventoryItem[]) => {
      const data = JSON.parse(JSON.stringify(items))
      return access({ revision, items: data })
    },
  }
}
