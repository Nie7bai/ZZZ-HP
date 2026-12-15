import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import type { SchemeListEntry, StoredSchemeRecord } from './calculatorStorage'

export interface CalculatorStorageDirectoryRecord {
  id: string
  parentId: string | null
  name: string
  order: number
  createdAt: number
  locationRevision: number
  membersRevision: number
}
type Directory = CalculatorStorageDirectoryRecord
export interface Location {
  parentId: string
  locationRevision: number
}
export type StoredList = Omit<SchemeListEntry, 'folder'> & Location
export type StoredBody = Omit<StoredSchemeRecord, 'entry'> &
  Location & {
    entry: Omit<DamageCalcHistoryEntry, 'folder'>
  }
// 旧库按原键读出，同序成员依赖这个顺序。换键前按同父、同种类稳定展开。
export function migrationOrders<T extends { order: number }>(
  rows: readonly T[],
  parentOf: (row: T) => string,
): Map<T, number> {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const key = parentOf(row)
    const siblings = groups.get(key) ?? []
    siblings.push(row)
    groups.set(key, siblings)
  }
  const orders = new Map<T, number>()
  for (const siblings of groups.values()) {
    if (new Set(siblings.map((row) => row.order)).size === siblings.length) continue
    siblings.sort((a, b) => a.order - b.order).forEach((row, index) => orders.set(row, index))
  }
  return orders
}

export const ROOT = 'root'
export function newRoot(version: number): Directory {
  return {
    id: ROOT,
    name: '',
    parentId: null,
    createdAt: 0,
    order: 0,
    locationRevision: version,
    membersRevision: version,
  }
}

export function requestResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export class DirectoryTree {
  readonly nodes = new Map<string, Directory>()
  readonly errors = new Map<string, string>()
  readonly paths = new Map<string, string>()
  readonly ids = new Map<string, string>()
  constructor(records: Directory[]) {
    for (const row of records) this.nodes.set(row.id, row)
    const root = this.nodes.get(ROOT)
    if (!root || root.parentId !== null || root.name !== '') throw new Error('缺少有效根目录')
    this.paths.set(ROOT, '')
    this.ids.set('', ROOT)
    for (const { id } of records) this.resolve(id)
  }

  private resolve(id: string) {
    const pending = new Set<string>()
    let key = id
    while (!this.paths.has(key)) {
      const node = this.nodes.get(key)
      const reason =
        this.errors.get(key) ??
        (pending.has(key)
          ? '目录父链成环'
          : !node?.parentId
            ? '缺少父目录'
            : !node.name.trim() || /[\\/]/.test(node.name)
              ? '目录名无效'
              : '')
      if (reason) {
        for (const child of pending) this.errors.set(child, reason)
        if (node) this.errors.set(key, reason)
        return
      }
      pending.add(key)
      key = node!.parentId!
    }
    let path = this.paths.get(key)!
    for (const child of [...pending].reverse()) {
      path += '/' + this.nodes.get(child)!.name
      if (this.ids.has(path)) throw new Error('目录位置冲突：' + path)
      this.paths.set(child, path)
      this.ids.set(path, child)
    }
  }

  node(path: string) {
    const id = this.ids.get(path)
    return id ? this.nodes.get(id) : undefined
  }

  require(path: string): Directory {
    const node = this.node(path)
    if (!node) throw new Error('目录不存在或已隔离：' + path)
    return node
  }

  path(id: string) {
    const path = this.paths.get(id)
    if (path === undefined) throw new Error(`目录 ${id} 已隔离：${this.errors.get(id) ?? '缺少父目录'}`)
    return path
  }

  // 仅在迁移、导入或创建目录时按父先子后建立层级。
  ensure(
    path: string,
    version: number,
    allocate: () => string,
    meta?: { order?: number; createdAt?: number },
  ) {
    if (!path) return this.require('')
    if (!path.startsWith('/') || path.includes('\\')) throw new Error('目录格式错误：' + path)
    let current = this.require('')
    let prefix = ''
    for (const part of path.slice(1).split('/')) {
      if (!part.trim() || part.trim() !== part) throw new Error('目录层级缺失：' + path)
      prefix += '/' + part
      let next = this.node(prefix)
      if (!next) {
        const id = allocate()
        if (this.nodes.has(id)) throw new Error('目录 ID 冲突：' + id)
        next = {
          id,
          name: part,
          parentId: current.id,
          order: 0,
          createdAt: 0,
          membersRevision: version,
          locationRevision: version,
        }
        this.nodes.set(id, next)
        this.paths.set(id, prefix)
        this.ids.set(prefix, id)
      }
      current = next
    }
    if (meta) {
      current.order = meta.order ?? 0
      current.createdAt = meta.createdAt ?? 0
    }
    return current
  }
}

const transactions = new WeakMap<IDBTransaction, Promise<DirectoryTree>>()
export function readTree(tx: IDBTransaction) {
  let tree = transactions.get(tx)
  if (!tree) {
    tree = requestResult(tx.objectStore('directories').getAll()).then((rows) => new DirectoryTree(rows))
    transactions.set(tx, tree)
  }
  return tree
}
export function refreshTree(tx: IDBTransaction) {
  transactions.delete(tx)
  return readTree(tx)
}

export function encodeBody(record: StoredSchemeRecord, location: Location): StoredBody {
  const { folder: _folder, ...entry } = record.entry
  return {
    id: record.id,
    revision: record.revision,
    entry,
    parentId: location.parentId,
    locationRevision: location.locationRevision,
  }
}
export function encodeList(row: SchemeListEntry, location: Location): StoredList {
  const { folder: _folder, ...fields } = row
  return { ...fields, parentId: location.parentId, locationRevision: location.locationRevision }
}
export function decodeBody(tree: DirectoryTree, raw: StoredBody): StoredSchemeRecord {
  return { id: raw.id, revision: raw.revision, entry: { ...raw.entry, folder: tree.path(raw.parentId) } }
}
export function decodeList(tree: DirectoryTree, raw: StoredList): SchemeListEntry {
  const { parentId, locationRevision: _revision, ...rest } = raw
  return { ...rest, folder: tree.path(parentId) }
}

// 版本事务中先完成旧方案身份转换，再切换目录键。任何错误都由打开入口中止整个事务。
export async function upgradeDirectories(tx: IDBTransaction, allocate: () => string) {
  const meta = tx.objectStore('meta')
  const bodies = tx.objectStore('schemes')
  const list = tx.objectStore('schemeList')
  const [oldDirs, records, rows, counter] = await Promise.all([
    requestResult(tx.objectStore('directories').getAll()) as Promise<
      Array<{ path: string; createdAt: number; order: number }>
    >,
    requestResult(bodies.getAll()) as Promise<StoredSchemeRecord[]>,
    requestResult(list.getAll()) as Promise<SchemeListEntry[]>,
    requestResult(meta.get('storeRevision')),
  ])
  const version = (counter?.value ?? 0) + 1
  if (!Number.isSafeInteger(version) || version < 1) throw new Error('存储版本无效')
  const root = newRoot(version)
  const tree = new DirectoryTree([root])
  for (const dir of oldDirs) {
    if (typeof dir.path !== 'string') throw new Error('旧目录缺少路径')
    if (dir.path === '') {
      root.createdAt = dir.createdAt ?? 0
      root.order = dir.order ?? 0
    } else tree.ensure(dir.path, version, allocate, dir)
  }
  const byId = new Map(rows.map((item) => [item.id, item]))
  const names = new Set<string>()
  if (byId.size !== records.length) throw new Error('方案正文与列表数量不一致')
  for (const row of records) {
    const entry = row.entry
    const item = byId.get(row.id)
    if (
      !entry ||
      !item ||
      !entry.name?.trim() ||
      entry.name.trim() !== entry.name ||
      entry.id !== row.id ||
      item.folder !== entry.folder ||
      item.name !== entry.name ||
      item.order !== entry.order ||
      item.revision !== row.revision
    )
      throw new Error('方案投影不一致：' + row.id)
    if (typeof entry.folder !== 'string') throw new Error('方案缺少目录：' + row.id)
    const parent = tree.ensure(entry.folder, version, allocate)
    const key = JSON.stringify([parent.id, entry.name.trim()])
    if (names.has(key)) throw new Error('重复方案：' + entry.folder + '/' + entry.name)
    names.add(key)
    const location = { parentId: parent.id, locationRevision: version }
    bodies.put(encodeBody(row, location))
    list.put(encodeList(item, location))
  }
  if (!bodies.indexNames.contains('parentId')) bodies.createIndex('parentId', 'parentId')
  tx.db.deleteObjectStore('directories')
  const dirs = tx.db.createObjectStore('directories', { keyPath: 'id' })
  for (const node of tree.nodes.values()) dirs.add(node)
  meta.put({ key: 'storeRevision', value: version })
  const verified = await refreshTree(tx)
  for (const [id, path] of tree.paths) {
    if (verified.path(id) !== path || verified.nodes.get(id)?.order !== tree.nodes.get(id)?.order) {
      throw new Error('目录还原失败：' + path)
    }
  }
  const saved = (await requestResult(bodies.getAll())) as StoredBody[]
  const projected = (await requestResult(list.getAll())) as StoredList[]
  const stable = (value: unknown) =>
    JSON.stringify(value, (_, x) =>
      x && typeof x === 'object' && !Array.isArray(x)
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, x[k]]),
          )
        : x,
    )
  if (
    stable(saved.map((r) => decodeBody(verified, r))) !== stable(records) ||
    stable(projected.map((r) => decodeList(verified, r))) !== stable(rows)
  ) {
    throw new Error('目录升级后方案或投影不一致')
  }
}
