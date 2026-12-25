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
