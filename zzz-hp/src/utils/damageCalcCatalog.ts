/**
 * 命名方案与目录的 IndexedDB 数据操作（P4B）。
 *
 * 边界：
 * - 只处理数据层；不接 Vue、不读写旧 localStorage 键、不碰计算与方案包；
 * - 轻量目录快照（列表投影 / 目录 / 当前方案 / 版本）一次只读事务读出，不含正文；
 * - 常规按 ID 读取正文；只有目录树复制、引用查询等确实需要的操作才批量读取；
 * - 方案使用稳定 ID，目录按永久 ID 和祖先链校验。
 */
import {
  getDefaultCalculatorStorage,
  type CalculatorCatalogSnapshot,
  type CalculatorStorage,
  type CalculatorV4FolderRevisionExpectation,
  type DraftWriteMode,
  type ExpectedStorageVersions,
  type SchemeListEntry,
  type SchemeReadResult,
  type SchemeSkillReference,
} from '@/utils/calculatorStorage'
import {
  childFolders,
  nameConflictTypeInStore,
  normFolder,
  pathType,
} from '@/utils/damageCalcHistory'
import type { DamageCalcHistoryEntry, DamageCalcWorkingDraft, SchemeStore } from '@/types/damageCalcHistory'
import {
  v4Expected,
  copyCatalogFolderV4,
  copyCatalogSchemeV4,
  createCatalogFolderV4,
  deleteCatalogFolderV4,
  deleteCatalogItemsV4,
  moveCatalogFolderV4,
  pasteCatalogItemsV4,
  renameCatalogFolderV4,
  reorderCatalogFolderV4,
  reorderCatalogSchemeV4,
} from '@/utils/damageCalcCatalogIdentity'
import { SCHEME_STORE_VERSION } from '@/types/damageCalcHistory'

export type CatalogSnapshot = CalculatorCatalogSnapshot

export interface CatalogMutationOptions {
  storage?: CalculatorStorage
  /** 界面确认的版本优先，按命令实际依赖核对。 */
  expected?: ExpectedStorageVersions
}

export interface CatalogMutationResult {
  /** v4 只通报删除的真实方案 ID，不再转发旧路径映射。 */
  deletedSchemeIds?: string[]
  draftUnlink?: import('./calculatorStorage').CatalogDraftUnlink
  affectedIds?: string[]
  count?: number
  movedCount?: number
  changed: boolean
  currentSchemeId: string | null
  storeRevision: number | null

}

function resolveStorage(storage?: CalculatorStorage): CalculatorStorage {
  return storage ?? getDefaultCalculatorStorage()
}

/** 轻量目录快照：一次只读事务读取列表投影、目录、当前方案与版本，不读正文 */
export async function readCatalogSnapshot(storage?: CalculatorStorage): Promise<CatalogSnapshot> {
  return resolveStorage(storage).readCatalogSnapshot()
}

/** 按 ID 读取方案正文（只读该记录） */
export async function readCatalogScheme(
  id: string,
  storage?: CalculatorStorage,
): Promise<SchemeReadResult | null> {
  return resolveStorage(storage).readScheme(id)
}

/** 删除个人招式提示：找出命名方案里 `slots[].prepared[].skillId` 的只读引用 */
export async function findSchemeSkillReferences(
  skillId: string,
  storage?: CalculatorStorage,
): Promise<SchemeSkillReference[]> {
  return resolveStorage(storage).listSchemeSkillReferences(skillId)
}

/** 列表占位对象仅供导航、排序和查重。 */
function listOnlyEntry(item: SchemeListEntry): DamageCalcHistoryEntry {
  return item as unknown as DamageCalcHistoryEntry
}

function navigationStore(snapshot: CatalogSnapshot): SchemeStore {
  const schemes: Record<string, DamageCalcHistoryEntry> = {}
  for (const item of snapshot.schemeList) schemes[item.id] = listOnlyEntry(item)
  return {
    version: SCHEME_STORE_VERSION,
    dirs: { ...snapshot.directories },
    schemes,
  }
}

/** 按快照里的目录顺序列出直接子目录 */
export function listCatalogFolders(snapshot: CatalogSnapshot, folder = ''): string[] {
  const store = navigationStore(snapshot)
  return childFolders(store, normFolder(folder)).sort(
    (a, b) => (store.dirs[a]?.order ?? 0) - (store.dirs[b]?.order ?? 0),
  )
}

/** 按快照里的顺序列出某目录下的方案投影 */
export function listCatalogSchemes(snapshot: CatalogSnapshot, folder = ''): SchemeListEntry[] {
  const f = normFolder(folder)
  return snapshot.schemeList
    .filter((item) => item.folder === f)
    .sort((a, b) => a.order - b.order)
}

export interface CatalogExpectedSelection {
  schemeIds?: string[]
  folderPaths?: string[]
  includeStoreRevision?: boolean
}

/** 从快照构造 expected；UI 可用它明确指定本次操作基于的方案/旧列表版本 */
export function catalogExpectedFromSnapshot(
  snapshot: CatalogSnapshot,
  selection: CatalogExpectedSelection = {},
): ExpectedStorageVersions {
  const expected: ExpectedStorageVersions = { basis: JSON.parse(JSON.stringify(snapshot)) }
  if (selection.includeStoreRevision) expected.storeRevision = snapshot.storeRevision
  if (selection.schemeIds?.length) {
    const folders = new Map(snapshot.schemeList.map(item => [item.id, item.folder]))
    expected.schemeRevisions = selection.schemeIds.map((id) => ({
      id,
      revision: snapshot.schemeRevisions[id] ?? 0,
      folder: folders.get(id),
    }))
  }
  if (selection.folderPaths?.length) {
    expected.folderRevisions = selection.folderPaths.map((path) => ({
      path,
      revision: snapshot.folderRevisions[path] ?? 0,
    }))
  }
  return expected
}

export interface CatalogCopyInput extends CatalogMutationOptions {
  path: string
  /** 缺省 = 复制到同目录 */
  targetFolder?: string
}

/** 复制方案（粘贴到同目录或指定目录），自动去重命名 */
export async function copyCatalogScheme(input: CatalogCopyInput): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return copyCatalogSchemeV4(storage, input.path, input.targetFolder, input.expected)
}

export interface CatalogMoveInput extends CatalogMutationOptions {
  path: string
  targetFolder: string
}

export interface CatalogRenameInput extends CatalogMutationOptions {
  path: string
  name: string
  folder?: string
}

export function moveCatalogScheme(input: CatalogMoveInput): Promise<CatalogMutationResult> {
  return relocateCatalogItem(input, input.targetFolder)
}

export function renameCatalogScheme(input: CatalogRenameInput): Promise<CatalogMutationResult> {
  return relocateCatalogItem(input, input.folder, input.name)
}

async function relocateCatalogItem(
  input: CatalogMutationOptions & { path: string },
  folder?: string,
  name?: string,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  const snapshot = await storage.readCatalogSnapshot()
  const item = snapshot.schemeList.find(entry => entry.id === input.path)
  if (!item) throw new Error('所选方案已不存在')
  if (item.name === (name ?? item.name) && item.folder === (folder ?? item.folder)) {
    return { changed: false, currentSchemeId: snapshot.currentSchemeId, storeRevision: snapshot.storeRevision }
  }
  const target = folder === undefined ? item.folder : normFolder(folder)
  const result = await storage.commitSchemeIdentityBatchV4({
    relocateSchemes: [{ schemeId: item.id, from: { folder: item.folder, name: item.name },
      to: { folder: target, name: name ?? item.name } }],
    expected: v4Expected(snapshot, input.expected, [item.folder], [item.id], false, [], target),
  })
  return { changed: true, count: 1, affectedIds: [item.id], currentSchemeId: snapshot.currentSchemeId, storeRevision: result.storeRevision }
}

export interface CatalogReorderInput extends CatalogMutationOptions {
  path: string
  direction: -1 | 1
}

export async function reorderCatalogScheme(
  input: CatalogReorderInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return reorderCatalogSchemeV4(storage, input.path, input.direction, input.expected)
}

export async function reorderCatalogFolder(
  input: CatalogReorderInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return reorderCatalogFolderV4(storage, input.path, input.direction, input.expected)
}

export type CatalogItemTarget =
  | { kind: 'scheme'; id: string }
  | { kind: 'folder'; id: string; path: string }

type CatalogItemSelection = { targets: readonly CatalogItemTarget[] }
export type CatalogDeleteItemsInput = CatalogMutationOptions & CatalogItemSelection

/** 批量删除方案与目录；删除当前方案时在同一次提交内清空当前选中 */
export async function deleteCatalogItems(
  input: CatalogDeleteItemsInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return deleteCatalogItemsV4(storage, input.targets, input.expected)
}

export interface CatalogFolderInput extends CatalogMutationOptions {
  path: string
}

/** 新建目录 */
export async function createCatalogFolder(input: CatalogFolderInput): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return createCatalogFolderV4(storage, input.path, input.expected)
}

export interface CatalogRenameFolderInput extends CatalogMutationOptions {
  path: string
  name: string
}

/** 重命名目录；子树内方案与当前选中项随 ID 在同一次提交内联动 */
export async function renameCatalogFolder(
  input: CatalogRenameFolderInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return renameCatalogFolderV4(storage, input.path, input.name, input.expected)
}

/** 删除目录及其全部子孙 */
export async function deleteCatalogFolder(input: CatalogFolderInput): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return deleteCatalogFolderV4(storage, input.path, input.expected)
}

export interface CatalogFolderTransferInput extends CatalogMutationOptions {
  path: string
  targetFolder: string
}

/** 递归复制目录子树（连同方案正文） */
export async function copyCatalogFolder(
  input: CatalogFolderTransferInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return copyCatalogFolderV4(storage, input.path, input.targetFolder, input.expected)
}

/** 递归移动目录子树；子树内方案与当前选中项随 ID 在同一次提交内联动 */
export async function moveCatalogFolder(
  input: CatalogFolderTransferInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return moveCatalogFolderV4(storage, input.path, input.targetFolder, input.expected)
}

/** 快照中的路径类型（只读投影，不读正文、不读旧键） */
export function catalogPathType(
  snapshot: CatalogSnapshot | null,
  path: string,
): 'dir' | 'scheme' | 'unknown' {
  if (!snapshot) return 'unknown'
  return pathType(navigationStore(snapshot), path)
}

/** 快照内同目录重名检查；目录与方案各自命名空间（与旧规则一致） */
export function catalogNameConflictType(
  snapshot: CatalogSnapshot | null,
  folder: string,
  name: string,
  type?: 'dir' | 'scheme',
): 'dir' | 'scheme' | null {
  if (!snapshot) return null
  return nameConflictTypeInStore(navigationStore(snapshot), folder, name, type)
}

/** 新建占用当前目录内同类型的第一个空闲名称；沿用存储层的同名规则。 */
export function nextCatalogCreationName(
  snapshot: CatalogSnapshot,
  folder: string,
  type: 'dir' | 'scheme',
): string {
  const base = type === 'dir' ? '新建文件夹' : '新建方案'
  const store = navigationStore(snapshot)
  let name = base
  for (let suffix = 2; nameConflictTypeInStore(store, folder, name, type); suffix++) {
    name = base + '(' + suffix + ')'
  }
  return name
}

export type CatalogPasteInput = CatalogMutationOptions & CatalogItemSelection & {
  op: 'copy' | 'cut'
  targetFolder: string
}

/**
 * 整理模式粘贴：在同一份快照与同一变更集里依次应用现有复制 / 剪切纯变换，
 * 全部准备完再一次 commit。保留剪切、复制、顺序与循环目录保护。
 */
export async function pasteCatalogItems(
  input: CatalogPasteInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  return pasteCatalogItemsV4(storage, input.op, input.targets, input.targetFolder, input.expected)
}

export interface CatalogV4CreateInput extends CatalogMutationOptions {
  entry: DamageCalcHistoryEntry
  makeCurrent?: boolean
  draft?: DamageCalcWorkingDraft
  draftWriteMode?: DraftWriteMode
  expectedDraftRevision?: number
  expectedFolderRevisions?: CalculatorV4FolderRevisionExpectation[]
  generateId?: () => string
  maxIdAttempts?: number
}

/** v4 新建：返回事务实际分配的本机 ID；同名冲突只拒绝，不转成覆盖。 */
export async function createCatalogSchemeV4(input: CatalogV4CreateInput) {
  const { storage, ...rest } = input
  const view = input.expected?.basis
  return resolveStorage(storage).createSchemeV4({ ...rest, expected: view
    ? v4Expected(view, input.expected, [], [], false, [], input.entry.folder) : input.expected })
}

export interface CatalogV4OverwriteInput extends CatalogMutationOptions {
  schemeId: string
  expectedEditingSourceRevision?: number
  entry: DamageCalcHistoryEntry
  expectedSchemeRevision: number
  makeCurrent?: boolean
  draft?: DamageCalcWorkingDraft
  draftWriteMode?: DraftWriteMode
  expectedDraftRevision?: number
  expectedFolderRevisions?: CalculatorV4FolderRevisionExpectation[]
}

/** v4 显式覆盖：目标 ID 与正文版本冻结，可在同一事务写草稿与当前项。 */
export async function overwriteCatalogSchemeV4(input: CatalogV4OverwriteInput) {
  const { storage, ...rest } = input
  const view = input.expected?.basis
  return resolveStorage(storage).overwriteSchemeV4({ ...rest, expected: view
    ? v4Expected(view, input.expected, [], [input.schemeId]) : input.expected })
}

export interface CatalogV4SelectInput extends CatalogMutationOptions {
  schemeId: string | null
  expectedSchemeRevision?: number
  draft?: DamageCalcWorkingDraft
  draftWriteMode?: DraftWriteMode
  expectedDraftRevision?: number
}

/** v4 明确选择/清空：当前项与完整草稿同一事务提交。 */
export async function selectCatalogSchemeV4(input: CatalogV4SelectInput) {
  const { storage, ...rest } = input
  return resolveStorage(storage).selectSchemeV4(rest)
}

export async function saveCatalogDraftV4(input: {
  storage?: CalculatorStorage
  draft: DamageCalcWorkingDraft
  expectedDraftRevision: number
  writeMode?: DraftWriteMode
}) {
  const { storage, ...rest } = input
  return resolveStorage(storage).saveWorkingDraftV4(rest)
}

export async function relocateCatalogSchemeV4(input: {
  storage?: CalculatorStorage
  schemeId: string
  from: { folder: string; name: string }
  to: { folder: string; name: string; order?: number }
  expected: { basis: CatalogSnapshot; schemeRevision: number; sourceFolderRevision: number; targetFolderRevision: number }
}) {
  const { storage, ...rest } = input
  return resolveStorage(storage).relocateSchemeV4(rest)
}
