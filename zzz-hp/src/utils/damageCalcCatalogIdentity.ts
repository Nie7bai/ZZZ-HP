/**
 * v4 身份目录/批量命令：方案库和整理模式共用。
 *
 * 边界：
 * - 只经 `commitSchemeIdentityBatchV4` 一次原子提交；任何冲突整次不写；
 * - 以本机 UUID 定位方案和目录，路径仅作展示快照的索引；纯目录/排序只推进目录版本与位置，
 *   不推进方案正文版本；
 * - 复制一律分配新 UUID；移动/改名保留 UUID 与正文版本；
 * - 版本只核对本次依赖的源/目标目录与方案，不挪用整库 storeRevision。
 */
import {
  type CalculatorStorage,
  type CalculatorStorageDirectoryWrite,
  CalculatorV4WriteRejectedError, StorageVersionConflictError,
  type ExpectedStorageVersions,
} from '@/utils/calculatorStorage'
import { normFolder, parentFolder } from '@/utils/damageCalcHistory'
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import type { CatalogItemTarget, CatalogSnapshot, CatalogMutationResult } from '@/utils/damageCalcCatalog'

function v4BaseName(path: string): string {
  const parts = String(path ?? '').split('/').filter(Boolean)
  return parts.length ? parts[parts.length - 1]! : ''
}

function v4JoinFolder(folder: string, name: string): string {
  const f = normFolder(folder)
  return f === '' ? `/${name}` : `${f}/${name}`
}

function v4IsInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder + '/')
}

function v4ChildFolders(snapshot: CatalogSnapshot, folder: string): string[] {
  const id = snapshot.folderNodes[normFolder(folder)]?.id
  const out = Object.keys(snapshot.directories).filter(path => snapshot.folderNodes[path]?.parentId === id)
  return out.sort((a, b) =>
    (snapshot.directories[a]?.order ?? 0) - (snapshot.directories[b]?.order ?? 0))
}

function v4DirectSchemes(snapshot: CatalogSnapshot, folder: string) {
  const target = normFolder(folder)
  return snapshot.schemeList
    .filter((item) => normFolder(item.folder ?? '') === target)
    .sort((a, b) => a.order - b.order)
}

function v4SchemesInSubtree(snapshot: CatalogSnapshot, folder: string) {
  const target = normFolder(folder)
  return snapshot.schemeList.filter((item) => v4IsInside(normFolder(item.folder ?? ''), target))
}

function v4DedupName(
  existingNames: Iterable<string>, desired: string, suffix = '复制',
): string {
  const names = new Set(existingNames)
  if (!names.has(desired)) return desired
  let i = 2
  let candidate = `${desired}-${suffix}`
  while (names.has(candidate)) {
    candidate = `${desired}-${suffix}${i}`
    i += 1
  }
  return candidate
}

/** 只保留本次操作真正依赖的目录/方案版本，避免整库或无关条目误拦。 */
// 同一个动作可以先选来源、后选目标。两份依据各自展开，交集也要核对两次。
export function v4Expected(
  snapshot: CatalogSnapshot,
  explicit: ExpectedStorageVersions | undefined,
  folders: string[],
  schemeIds: string[],
  body = true,
  positions: string[] = [],
  destination?: string,
): ExpectedStorageVersions {
  const source = explicit?.basis ?? snapshot
  const locations: NonNullable<ExpectedStorageVersions['locations']> = []
  const folderRevisions: NonNullable<ExpectedStorageVersions['folderRevisions']> = []
  const schemeRevisions: NonNullable<ExpectedStorageVersions['schemeRevisions']> = []
  function checkPath(view: CatalogSnapshot, path: string, members: boolean) {
    for (;;) {
      const row = view.folderNodes[path]
      if (!row) throw new CalculatorV4WriteRejectedError('source-location-mismatch', '缺少原目录依据，请重新选择')
      locations.push({ kind: 'folder', ...row })
      if (members) folderRevisions.push({ path, revision: row.membersRevision })
      if (!path) return
      members = false
      path = parentFolder(path)
    }
  }
  for (const path of new Set(folders)) {
    checkPath(source, path, true)
    const prior = explicit?.folderRevisions?.find(item => item.path === path)
    if (prior && !explicit?.basis) folderRevisions.push(prior)
  }
  for (const path of positions) {
    checkPath(source, path, false)
    const prior = explicit?.folderRevisions?.find(item => item.path === path)
    if (prior && !explicit?.basis) folderRevisions.push(prior)
  }
  if (destination !== undefined) checkPath(explicit?.destination ?? source, destination, true)
  const entries = new Map(source.schemeList.map(entry => [entry.id, entry]))
  for (const id of new Set(schemeIds)) {
    const row = entries.get(id)
    const location = source.schemeLocations[id]
    if (!row || !location) throw new StorageVersionConflictError([{ scope: 'scheme', key: id, expected: 0, actual: snapshot.schemeRevisions[id] ?? 0 }])
    locations.push({ kind: 'scheme', id, name: row.name, ...location })
    checkPath(source, row.folder, false)
    if (body) schemeRevisions.push({ id, revision: explicit?.schemeRevisions?.find(item => item.id === id)?.revision ?? row.revision })
  }
  return { locations, folderRevisions, schemeRevisions }
}

function v4Unchanged(snapshot: CatalogSnapshot): CatalogMutationResult {
  return {
    changed: false,
    currentSchemeId: snapshot.currentSchemeId,
    storeRevision: snapshot.storeRevision,
  }
}

function v4Changed(
  snapshot: CatalogSnapshot,
  storeRevision: number,
  currentSchemeId?: string | null,
): CatalogMutationResult {
  return {
    changed: true,
    currentSchemeId: currentSchemeId === undefined ? snapshot.currentSchemeId : currentSchemeId,
    storeRevision,
  }
}

function v4RequireFolder(snapshot: CatalogSnapshot, folder: string): void {
  const target = normFolder(folder)
  if (target !== '' && !snapshot.directories[target]) {
    throw new CalculatorV4WriteRejectedError(
      'target-folder-missing', `目标目录 ${target} 不存在，未写入`)
  }
}
export async function createCatalogFolderV4(
  storage: CalculatorStorage,
  path: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const target = normFolder(path)
  const name = v4BaseName(target)
  if (!target || !name || name.includes('/')) return v4Unchanged(snapshot)
  if (snapshot.directories[target]) return v4Unchanged(snapshot)
  const parent = parentFolder(target)
  v4RequireFolder(snapshot, parent)
  const siblings = v4ChildFolders(snapshot, parent)
  const puts: CalculatorStorageDirectoryWrite[] = siblings.map((sibling, index) => ({
    path: sibling,
    createdAt: snapshot.directories[sibling]?.createdAt ?? Date.now(),
    order: index + 1,
  }))
  puts.push({ path: target, createdAt: Date.now(), order: 0 })
  const result = await storage.commitSchemeIdentityBatchV4({
    directories: { put: puts },
    expected: v4Expected(snapshot, explicit, [parent], []),
  })
  return { ...v4Changed(snapshot, result.storeRevision), count: 1, affectedIds: [result.directoryIds[target]!] }
}

export async function reorderCatalogFolderV4(
  storage: CalculatorStorage,
  path: string,
  direction: -1 | 1,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const target = normFolder(path)
  const parent = parentFolder(target)
  const siblings = v4ChildFolders(snapshot, parent)
  const index = siblings.indexOf(target)
  const next = index + direction
  if (index < 0 || next < 0 || next >= siblings.length) return v4Unchanged(snapshot)
  const orders = siblings.map((sibling, position) => position)
  const swap = orders[index]!
  orders[index] = orders[next]!
  orders[next] = swap
  const puts: CalculatorStorageDirectoryWrite[] = siblings.map((sibling, position) => ({
    path: sibling,
    createdAt: snapshot.directories[sibling]?.createdAt ?? Date.now(),
    order: orders[position]!,
  }))
  const result = await storage.commitSchemeIdentityBatchV4({
    directories: { put: puts },
    expected: v4Expected(snapshot, explicit, [parent], [], false, [target, siblings[next]!]),
  })
  return { ...v4Changed(snapshot, result.storeRevision), count: 1, affectedIds: [snapshot.folderNodes[target]!.id] }
}

export async function reorderCatalogSchemeV4(
  storage: CalculatorStorage,
  schemeId: string,
  direction: -1 | 1,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const item = snapshot.schemeList.find((entry) => entry.id === schemeId)
  if (!item) throw new CalculatorV4WriteRejectedError('scheme-missing', '所选方案已不存在')
  const folder = normFolder(item.folder ?? '')
  const siblings = v4DirectSchemes(snapshot, folder)
  const index = siblings.findIndex((entry) => entry.id === schemeId)
  const next = index + direction
  if (index < 0 || next < 0 || next >= siblings.length) return v4Unchanged(snapshot)
  const result = await storage.commitSchemeIdentityBatchV4({
    relocateSchemes: siblings.map((entry, position) => ({
      schemeId: entry.id, from: { folder, name: entry.name },
      to: { folder, name: entry.name, order: position === index ? next : position === next ? index : position },
    })).filter(item => siblings.find(row => row.id === item.schemeId)?.order !== item.to.order),
    expected: v4Expected(snapshot, explicit, [folder], siblings.map(row => row.id), false),
  })
  return { ...v4Changed(snapshot, result.storeRevision), count: 1, affectedIds: [schemeId] }
}
export async function deleteCatalogItemsV4(
  storage: CalculatorStorage,
  targets: readonly CatalogItemTarget[],
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const schemeIds = new Set<string>()
  const folderPaths = new Set<string>()
  for (const target of targets) {
    if (target.kind === 'scheme') {
      if (!snapshot.schemeList.some(entry => entry.id === target.id)) {
        throw new CalculatorV4WriteRejectedError('scheme-missing', '所选方案已不存在，未删除任何内容')
      }
      schemeIds.add(target.id)
      continue
    }
    const folder = normFolder(target.path)
    if (folder === '' || !snapshot.directories[folder] || (target.id && snapshot.folderNodes[folder]?.id !== target.id)) {
      throw new CalculatorV4WriteRejectedError('source-folder-missing', '所选目录已不存在，未删除任何内容')
    }
    for (const dir of Object.keys(snapshot.directories)) {
      if (v4IsInside(dir, folder)) folderPaths.add(dir)
    }
    for (const item of v4SchemesInSubtree(snapshot, folder)) schemeIds.add(item.id)
  }
  if (schemeIds.size === 0 && folderPaths.size === 0) return v4Unchanged(snapshot)
  const folders = [...folderPaths]
  const guardedFolders = folders
  const deleteSchemes = [...schemeIds].map((schemeId) => ({
    schemeId,
    expectedSchemeRevision: snapshot.schemeRevisions[schemeId] ?? 0,
  }))
  const deleteDirectories = folders.map((path) => ({
    path,
    expectedRevision: snapshot.folderRevisions[path] ?? 0,
  }))
  const result = await storage.commitSchemeIdentityBatchV4({
    deleteSchemes,
    directories: { delete: deleteDirectories },
    unlinkDeletedDraftSource: true,
    expected: v4Expected(snapshot, explicit, guardedFolders, [...schemeIds]),
  })
  const currentSchemeId = snapshot.currentSchemeId && schemeIds.has(snapshot.currentSchemeId)
    ? null
    : snapshot.currentSchemeId
  return {
    ...v4Changed(snapshot, result.storeRevision),
    currentSchemeId,
    deletedSchemeIds: [...schemeIds],
    affectedIds: [...folders.map(path => snapshot.folderNodes[path]!.id), ...schemeIds],
    count: folders.filter(path => !folderPaths.has(parentFolder(path))).length +
      snapshot.schemeList.filter(row => schemeIds.has(row.id) && !folderPaths.has(row.folder)).length,
    draftUnlink: result.draftUnlink,
  }
}

export async function deleteCatalogFolderV4(
  storage: CalculatorStorage,
  path: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const basis = explicit?.basis ?? await storage.readCatalogSnapshot()
  return deleteCatalogItemsV4(storage, [{ kind: 'folder', path, id: basis.folderNodes[path]?.id ?? '' }], { ...explicit, basis })
}
export async function copyCatalogSchemeV4(
  storage: CalculatorStorage,
  schemeId: string,
  targetFolder: string | undefined,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const source = snapshot.schemeList.find((entry) => entry.id === schemeId)
  if (!source) throw new CalculatorV4WriteRejectedError('scheme-missing', '原方案已不存在')
  const folder = targetFolder === undefined ? normFolder(source.folder ?? '') : normFolder(targetFolder)
  v4RequireFolder(snapshot, folder)
  const body = await storage.readScheme(schemeId)
  if (!body) {
    throw new CalculatorV4WriteRejectedError('scheme-missing', `方案 ${schemeId} 正文已不存在，复制未写入`)
  }
  const siblings = v4DirectSchemes(snapshot, folder)
  const newName = v4DedupName(siblings.map((entry) => entry.name), source.name)
  const relocations = siblings.map((entry, index) => ({
    schemeId: entry.id,
    from: { folder: entry.folder, name: entry.name },
    to: { folder: entry.folder, name: entry.name, order: index + 1 },
  }))
  const expected = v4Expected(snapshot, explicit, [], [source.id], true, [], folder)
  const siblingPositions = v4Expected(snapshot, explicit, [], siblings.map(entry => entry.id), false)
  expected.locations!.push(...siblingPositions.locations!)
  const result = await storage.commitSchemeIdentityBatchV4({
    relocateSchemes: relocations,
    createSchemes: [{
      clientKey: 'copy',
      entry: { ...body.entry, id: '', folder, name: newName, savedAt: Date.now(), order: 0 },
    }],
    expected,
  })
  return { ...v4Changed(snapshot, result.storeRevision), count: 1, affectedIds: [result.created[0]!.entry.id] }
}

function v4CopyFolderDestination(
  snapshot: CatalogSnapshot, sourcePath: string, targetFolder: string,
): { root: string; name: string } | null {
  const target = normFolder(targetFolder)
  const base = v4BaseName(sourcePath)
  const names = new Set(v4ChildFolders(snapshot, target).map((path) => v4BaseName(path)))
  let index = 2
  let name = base
  while (names.has(name)) {
    name = index === 2 ? `${base}-复制` : `${base}-复制${index}`
    index += 1
  }
  return { root: v4JoinFolder(target, name), name }
}

export async function copyCatalogFolderV4(
  storage: CalculatorStorage,
  path: string,
  targetFolder: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const source = normFolder(path)
  if (!snapshot.directories[source]) throw new CalculatorV4WriteRejectedError('source-folder-missing', '源目录已不存在')
  const target = normFolder(targetFolder)
  v4RequireFolder(snapshot, target)
  const destination = v4CopyFolderDestination(snapshot, source, target)
  if (!destination) return v4Unchanged(snapshot)
  const puts: CalculatorStorageDirectoryWrite[] = []
  for (const sibling of v4ChildFolders(snapshot, target)) {
    puts.push({
      path: sibling,
      createdAt: snapshot.directories[sibling]?.createdAt ?? Date.now(),
      order: (snapshot.directories[sibling]?.order ?? 0) + 1,
    })
  }
  for (const dir of Object.keys(snapshot.directories)) {
    if (!v4IsInside(dir, source)) continue
    const mapped = destination.root + dir.slice(source.length)
    puts.push({
      path: mapped,
      createdAt: snapshot.directories[dir]?.createdAt ?? Date.now(),
      order: dir === source ? 0 : snapshot.directories[dir]?.order ?? 0,
    })
  }
  const sourceSchemes = v4SchemesInSubtree(snapshot, source)
  const records = await storage.readSchemes(sourceSchemes.map((entry) => entry.id))
  const recordMap = new Map(records.map((record) => [record.id, record.entry]))
  const creates = sourceSchemes
    .map((entry) => {
      const body = recordMap.get(entry.id)
      if (!body) throw new CalculatorV4WriteRejectedError('scheme-missing', '目录中的方案已不存在')
      const folder = destination.root + normFolder(entry.folder ?? '').slice(source.length)
      return {
        clientKey: entry.id,
        entry: { ...body, id: '', folder, name: entry.name, savedAt: Date.now(), order: entry.order },
      }
    })
  const result = await storage.commitSchemeIdentityBatchV4({
    directories: { put: puts },
    createSchemes: creates,
    expected: v4Expected(snapshot, explicit,
      [source, target, ...Object.keys(snapshot.directories).filter(path => v4IsInside(path, source))],
      sourceSchemes.map(entry => entry.id)),
  })
  return { ...v4Changed(snapshot, result.storeRevision), count: 1, affectedIds: [result.directoryIds[destination.root]!] }
}
async function v4RelocateFolderTree(
  storage: CalculatorStorage,
  snapshot: CatalogSnapshot,
  source: string,
  destinationRoot: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const destinationParent = parentFolder(destinationRoot)
  const puts: CalculatorStorageDirectoryWrite[] = []
  for (const sibling of v4ChildFolders(snapshot, destinationParent)) {
    if (v4IsInside(sibling, source)) continue
    puts.push({
      path: sibling,
      createdAt: snapshot.directories[sibling]?.createdAt ?? Date.now(),
      order: (snapshot.directories[sibling]?.order ?? 0) + 1,
    })
  }
  puts.push({ path: destinationRoot, sourceId: snapshot.folderNodes[source]!.id,
    createdAt: snapshot.directories[source]!.createdAt, order: 0 })
  const result = await storage.commitSchemeIdentityBatchV4({
    directories: { put: puts },
    expected: v4Expected(snapshot, explicit, [parentFolder(source)], [], false, [source], destinationParent),
  })
  return { ...v4Changed(snapshot, result.storeRevision), count: 1, affectedIds: [snapshot.folderNodes[source]!.id] }
}

export async function renameCatalogFolderV4(
  storage: CalculatorStorage,
  path: string,
  name: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const source = normFolder(path)
  const trimmed = String(name ?? '').trim()
  if (!snapshot.directories[source] || !trimmed || /[\\/]/.test(trimmed)) {
    throw new CalculatorV4WriteRejectedError('invalid-location', '原目录不存在或名称无效')
  }
  const parent = parentFolder(source)
  const destinationRoot = v4JoinFolder(parent, trimmed)
  if (destinationRoot === source) return v4Unchanged(snapshot)
  if (snapshot.directories[destinationRoot]) throw new CalculatorV4WriteRejectedError('location-conflict', '目标已有同名目录')
  return v4RelocateFolderTree(storage, snapshot, source, destinationRoot, explicit)
}

export async function moveCatalogFolderV4(
  storage: CalculatorStorage,
  path: string,
  targetFolder: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const source = normFolder(path)
  if (!snapshot.directories[source]) throw new CalculatorV4WriteRejectedError('source-folder-missing', '源目录已不存在')
  const target = normFolder(targetFolder)
  if (v4IsInside(target, source)) throw new CalculatorV4WriteRejectedError('invalid-location', '不能移入自身或子目录')
  v4RequireFolder(snapshot, target)
  const base = v4BaseName(source)
  const destinationRoot = v4JoinFolder(target, base)
  if (destinationRoot === source) return v4Unchanged(snapshot)
  if (snapshot.directories[destinationRoot]) throw new CalculatorV4WriteRejectedError('location-conflict', '目标已有同名目录')
  return v4RelocateFolderTree(
    storage, snapshot, source, destinationRoot, explicit)
}
export async function pasteCatalogItemsV4(
  storage: CalculatorStorage,
  op: 'copy' | 'cut',
  targets: readonly CatalogItemTarget[],
  targetFolder: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const snapshot = await storage.readCatalogSnapshot()
  const target = normFolder(targetFolder)
  v4RequireFolder(snapshot, target)
  const schemeItems: CatalogSnapshot['schemeList'] = []
  const folderItems: string[] = []
  const seenFolders = new Set<string>()
  for (const item of targets) {
    if (item.kind === 'scheme') {
      const scheme = snapshot.schemeList.find(entry => entry.id === item.id)
      if (!scheme) throw new CalculatorV4WriteRejectedError('scheme-missing', '剪贴板中的方案已不存在，未粘贴任何内容')
      if (!schemeItems.some(entry => entry.id === scheme.id)) schemeItems.push(scheme)
      continue
    }
    const folder = normFolder(item.path)
    if (!folder || !snapshot.directories[folder] || (item.id && snapshot.folderNodes[folder]?.id !== item.id)) {
      throw new CalculatorV4WriteRejectedError('source-folder-missing', '剪贴板中的目录已不存在，未粘贴任何内容')
    }
    if (!seenFolders.has(folder)) {
      seenFolders.add(folder)
      folderItems.push(folder)
    }
  }
  if (schemeItems.length === 0 && folderItems.length === 0) return v4Unchanged(snapshot)
  const top = folderItems.filter(path => !folderItems.some(other => path !== other && v4IsInside(path, other)))
  const singles = schemeItems.filter(item => !top.some(folder => v4IsInside(item.folder, folder)))
  if (op === 'copy') {
    return v4PasteCopy(storage, snapshot, singles, top, target, explicit)
  }
  return v4PasteCut(storage, snapshot, singles, top, target, explicit)
}

async function v4PasteCopy(
  storage: CalculatorStorage,
  snapshot: CatalogSnapshot,
  schemeItems: CatalogSnapshot['schemeList'],
  folderItems: string[],
  target: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const targetSchemeNames = new Set(v4DirectSchemes(snapshot, target).map((entry) => entry.name))
  const creates: { clientKey: string; entry: DamageCalcHistoryEntry }[] = []
  const schemeIds = schemeItems.map((entry) => entry.id)
  for (const folder of folderItems) {
    schemeIds.push(...v4SchemesInSubtree(snapshot, folder).map((entry) => entry.id))
  }
  const records = await storage.readSchemes([...new Set(schemeIds)])
  const bodyMap = new Map(records.map((record) => [record.id, record.entry]))
  for (const entry of schemeItems) {
    const body = bodyMap.get(entry.id)
    if (!body) throw new CalculatorV4WriteRejectedError('scheme-missing', '复制源缺失，未写入')
    const name = v4DedupName(targetSchemeNames, entry.name)
    targetSchemeNames.add(name)
    creates.push({
      clientKey: `scheme:${entry.id}`,
      entry: { ...body, id: '', folder: target, name, savedAt: Date.now(), order: 0 },
    })
  }
  const puts: CalculatorStorageDirectoryWrite[] = []
  const targetFolderNames = new Set(v4ChildFolders(snapshot, target).map((path) => v4BaseName(path)))
  for (const source of folderItems) {
    const base = v4BaseName(source)
    let index = 2
    let name = base
    while (targetFolderNames.has(name)) {
      name = index === 2 ? `${base}-复制` : `${base}-复制${index}`
      index += 1
    }
    targetFolderNames.add(name)
    const root = v4JoinFolder(target, name)
    for (const dir of Object.keys(snapshot.directories)) {
      if (!v4IsInside(dir, source)) continue
      puts.push({
        path: root + dir.slice(source.length),
        createdAt: snapshot.directories[dir]?.createdAt ?? Date.now(),
        order: dir === source ? 0 : snapshot.directories[dir]?.order ?? 0,
      })
    }
    for (const item of v4SchemesInSubtree(snapshot, source)) {
      const body = bodyMap.get(item.id)
      if (!body) throw new CalculatorV4WriteRejectedError('scheme-missing', '复制源缺失，未写入')
      const folder = root + normFolder(item.folder ?? '').slice(source.length)
      creates.push({
        clientKey: `folder:${source}:${item.id}`,
        entry: { ...body, id: '', folder, name: item.name, savedAt: Date.now(), order: item.order },
      })
    }
  }
  const guards = [
    ...Object.keys(snapshot.directories).filter(path => folderItems.some(folder => v4IsInside(path, folder)))]
  const result = await storage.commitSchemeIdentityBatchV4({
    directories: puts.length ? { put: puts } : undefined,
    createSchemes: creates,
    expected: v4Expected(snapshot, explicit, guards, schemeIds, true, [], target),
  })
  const affectedIds = [...puts.filter(item => parentFolder(item.path) === target).map(item => result.directoryIds[item.path]!),
    ...result.created.filter(item => item.entry.folder === target).map(item => item.entry.id)]
  return { ...v4Changed(snapshot, result.storeRevision), affectedIds, count: affectedIds.length }
}
async function v4PasteCut(
  storage: CalculatorStorage,
  snapshot: CatalogSnapshot,
  schemeItems: CatalogSnapshot['schemeList'],
  folderItems: string[],
  target: string,
  explicit: ExpectedStorageVersions | undefined,
): Promise<CatalogMutationResult> {
  const relocations: {
    schemeId: string
    from: { folder: string; name: string }
    to: { folder: string; name: string; order?: number }
    expectedSchemeRevision?: number
  }[] = []
  const targetSchemeNames = new Set(v4DirectSchemes(snapshot, target).map((entry) => entry.name))
  let order = 0
  for (const entry of schemeItems) {
    if (normFolder(entry.folder ?? '') === target) continue
    if (folderItems.some((folder) => v4IsInside(normFolder(entry.folder ?? ''), folder))) continue
    const name = v4DedupName(targetSchemeNames, entry.name, '移动')
    targetSchemeNames.add(name)
    relocations.push({
      schemeId: entry.id,
      from: { folder: entry.folder, name: entry.name },
      to: { folder: target, name, order: order++ },
    })
  }
  let movedCount = relocations.length
  // 去掉被同批祖先目录覆盖的子目录，避免重复移动。
  const roots = folderItems.filter((folder) =>
    !folderItems.some((other) => other !== folder && v4IsInside(folder, other)))
  const puts: CalculatorStorageDirectoryWrite[] = []

  const targetFolderNames = new Set(v4ChildFolders(snapshot, target).map((path) => v4BaseName(path)))
  for (const source of roots) {
    if (v4IsInside(target, source)) {
      throw new CalculatorV4WriteRejectedError('invalid-location', '不能将目录移入自身或子目录，未移动任何内容')
    }
    if (parentFolder(source) === target) continue
    movedCount += 1
    const base = v4BaseName(source)
    let index = 2
    let name = base
    while (targetFolderNames.has(name)) {
      name = `${base}-移动${index}`
      index += 1
    }
    targetFolderNames.add(name)
    const root = v4JoinFolder(target, name)
    puts.push({ path: root, sourceId: snapshot.folderNodes[source]!.id, order: 0,
      createdAt: snapshot.directories[source]!.createdAt })
  }
  const subtree = Object.keys(snapshot.directories).filter(path => roots.some(root => v4IsInside(path, root)))
  const guards = [...schemeItems.map(item => item.folder), ...roots.map(folder => parentFolder(folder)), ...subtree]
  const ids = [...schemeItems, ...roots.flatMap(root => v4SchemesInSubtree(snapshot, root))].map(item => item.id)
  const result = await storage.commitSchemeIdentityBatchV4({
    directories: puts.length ? { put: puts } : undefined,
    relocateSchemes: relocations,
    expected: v4Expected(snapshot, explicit, guards, ids, false, [], target),
  })
  return {
    ...v4Changed(snapshot, result.storeRevision), changed: movedCount > 0,
    movedCount, count: movedCount, affectedIds: [...puts.map(p => p.sourceId!), ...relocations.map(r => r.schemeId)],
  }
}
