/**
 * 命名方案与目录的 IndexedDB 数据操作（P4B）。
 *
 * 边界：
 * - 只处理数据层；不接 Vue、不读写旧 localStorage 键、不碰计算与方案包；
 * - 轻量目录快照（列表投影 / 目录 / 当前方案 / 版本）一次只读事务读出，不含正文；
 * - 常规按 ID 读取正文；只有目录树复制/移动、引用查询等确实需要的操作才批量读取；
 * - 所有修改先从快照准备变更集，再用 `commitChanges` 原子提交并 await；
 * - 命名、排序、复制、移动与目录规则全部复用 `damageCalcHistory.ts` 的纯变换，
 *   旧同步入口也调用同一套函数，尚未切换的 Vue/测试可继续编译。
 */
import {
  getDefaultCalculatorStorage,
  type CalculatorCatalogSnapshot,
  type CalculatorStorage,
  type CalculatorV4FolderRevisionExpectation,
  type DraftSchemeReferenceChange,
  type DraftWriteMode,
  type ExpectedStorageVersions,
  type StorageVersionConflictDetail,
  StorageVersionConflictError,
  type SchemeListEntry,
  type SchemeReadResult,
  type SchemeSkillReference,
} from '@/utils/calculatorStorage'
import {
  applyBatchDelete,
  applyCopyFolderTree,
  applyCopyScheme,
  applyCreateFolder,
  applyDeleteFolder,
  applyMoveFolderTree,
  applyMoveScheme,
  applyRenameFolder,
  applyRenameScheme,
  applyReorderFolder,
  applyReorderScheme,
  applySaveScheme,
  childFolders,
  cloneSchemeStore,
  nameConflictTypeInStore,
  diffSchemeStore,
  normFolder,
  pathType,
  type CatalogTransformOutcome,
  type SchemeCatalogChangeSet,
} from '@/utils/damageCalcHistory'
import type { DamageCalcHistoryEntry, DamageCalcWorkingDraft, SchemeStore } from '@/types/damageCalcHistory'
import {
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
  /**
   * 显式预期版本（UI 持有的方案/旧列表或现场版本）。提交时总会核对计划快照的
   * 整库 storeRevision：自带 storeRevision 时采用它，否则用本次快照的版本，
   * 其余显式版本原样保留，冲突后可用现场发现的实际版本明确重试。
   */
  expected?: ExpectedStorageVersions
}

export interface CatalogMutationResult {
  changed: boolean
  currentSchemeId: string | null
  storeRevision: number | null
  previousStoreRevision?: number
  draftSchemeReferenceChange?: DraftSchemeReferenceChange
  draftSchemeReferenceChanges?: Record<string, string | null>
  /** 实际提交的变更集；没有实际变更时为 null */
  changeSet: SchemeCatalogChangeSet | null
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

/**
 * 列表投影转「仅用于导航」的占位方案。只供目录/命名/排序变换读取路径字段；
 * 任何会复制或展开正文的操作，必须先通过 `loadSchemeBodies` 换成正文。
 */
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
  const expected: ExpectedStorageVersions = {}
  if (selection.includeStoreRevision) expected.storeRevision = snapshot.storeRevision
  if (selection.schemeIds?.length) {
    expected.schemeRevisions = selection.schemeIds.map((id) => ({
      id,
      revision: snapshot.schemeRevisions[id] ?? 0,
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

/**
 * 合并显式预期与计划快照的整库版本：快照 `storeRevision` 覆盖目标目录、目标方案
 * 等本次没有单独列出的竞争（调用方只给原选中方案版本时也不会漏检）；
 * UI 显式给出的 `storeRevision` 优先，其余显式版本原样保留。
 */
function expectedWithSnapshotStoreRevision(
  snapshot: CatalogSnapshot,
  explicit: ExpectedStorageVersions | undefined,
): ExpectedStorageVersions {
  return { ...explicit, storeRevision: explicit?.storeRevision ?? snapshot.storeRevision }
}

interface CatalogMutationPlan {
  storage: CalculatorStorage
  snapshot: CatalogSnapshot
  store: SchemeStore
  before: SchemeStore
}

async function readMutationPlan(storage: CalculatorStorage): Promise<CatalogMutationPlan> {
  const snapshot = await storage.readCatalogSnapshot()
  const store = navigationStore(snapshot)
  return { storage, snapshot, store, before: cloneSchemeStore(store) }
}

async function loadSchemeBodies(plan: CatalogMutationPlan, ids: string[]): Promise<void> {
  const records = await plan.storage.readSchemes(ids)
  for (const record of records) {
    plan.store.schemes[record.id] = record.entry
    // 基线同步为正文，避免把「列表投影」误判成变更而提交未改动正文。
    plan.before.schemes[record.id] = JSON.parse(JSON.stringify(record.entry)) as DamageCalcHistoryEntry
  }
}

async function commitPlan(
  plan: CatalogMutationPlan,
  outcome: CatalogTransformOutcome,
  options: CatalogMutationOptions,
): Promise<CatalogMutationResult> {
  const unchanged: CatalogMutationResult = {
    changed: false,
    currentSchemeId: plan.snapshot.currentSchemeId,
    storeRevision: plan.snapshot.storeRevision,
    changeSet: null,
  }
  if (!outcome.changed) return unchanged
  const changes = diffSchemeStore(plan.before, plan.store)
  if (outcome.currentSchemeId !== undefined) changes.currentSchemeId = outcome.currentSchemeId
  const hasActualChanges =
    changes.schemes.put.length > 0 ||
    changes.schemes.delete.length > 0 ||
    changes.directories.put.length > 0 ||
    changes.directories.delete.length > 0 ||
    changes.currentSchemeId !== undefined
  if (!hasActualChanges) return unchanged
  const expected = expectedWithSnapshotStoreRevision(plan.snapshot, options.expected)
  const draftSchemeReferenceChanges: Record<string, string | null> = Object.fromEntries(
    changes.schemes.delete.map(id => [id, null]),
  )
  Object.assign(draftSchemeReferenceChanges, outcome.schemeIdRemap)
  const result = await plan.storage.commitChanges({
    changes: { ...changes, draftSchemeReferenceChanges },
    expected,
  })
  return {
    changed: true,
    currentSchemeId:
      changes.currentSchemeId !== undefined
        ? changes.currentSchemeId
        : plan.snapshot.currentSchemeId,
    storeRevision: result.storeRevision,
    previousStoreRevision: plan.snapshot.storeRevision,
    draftSchemeReferenceChange: result.draftSchemeReferenceChange,
    draftSchemeReferenceChanges,
    changeSet: changes,
  }
}

export interface CatalogSaveInput extends CatalogMutationOptions {
  entry: DamageCalcHistoryEntry
  /** 保存后把该方案设为当前加载方案（与方案同一次提交） */
  makeCurrent?: boolean
}

/** 保存命名方案；同 ID 再次调用即为覆盖 */
export async function saveCatalogScheme(input: CatalogSaveInput): Promise<CatalogMutationResult> {
  const plan = await readMutationPlan(resolveStorage(input.storage))
  // 保存会把同目录其他方案重排，先换成正文，避免把列表投影当成正文提交。
  await loadSchemeBodies(plan, schemeIdsInFolder(plan.snapshot, input.entry.folder || ''))
  const outcome = applySaveScheme(plan.store, input.entry, {
    makeCurrent: input.makeCurrent ?? false,
  })
  return commitPlan(plan, outcome, input)
}

/** 覆盖已有方案（与 `saveCatalogScheme` 同一路径，名称更明确） */
export async function overwriteCatalogScheme(input: CatalogSaveInput): Promise<CatalogMutationResult> {
  return saveCatalogScheme(input)
}

export interface CatalogCopyInput extends CatalogMutationOptions {
  path: string
  /** 缺省 = 复制到同目录 */
  targetFolder?: string
}

/** 复制方案（粘贴到同目录或指定目录），自动去重命名 */
export async function copyCatalogScheme(input: CatalogCopyInput): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    return copyCatalogSchemeV4(storage, input.path, input.targetFolder, input.expected)
  }
  const plan = await readMutationPlan(storage)
  const source = plan.snapshot.schemeList.find((item) => item.id === input.path)
  const targetFolder =
    input.targetFolder === undefined ? source?.folder ?? '' : normFolder(input.targetFolder)
  await loadSchemeBodies(plan, [
    ...new Set([input.path, ...schemeIdsInFolder(plan.snapshot, targetFolder)]),
  ])
  const outcome = applyCopyScheme(plan.store, input.path, input.targetFolder)
  return commitPlan(plan, outcome, input)
}

export interface CatalogMoveInput extends CatalogMutationOptions {
  path: string
  targetFolder: string
}

/** 剪切/移动方案到目标目录；当前选中项随 ID 在同一次提交内联动 */
export async function moveCatalogScheme(input: CatalogMoveInput): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    const snapshot = await storage.readCatalogSnapshot()
    const item = snapshot.schemeList.find((entry) => entry.id === input.path)
    if (!item) return { changed: false, currentSchemeId: snapshot.currentSchemeId, storeRevision: snapshot.storeRevision, changeSet: null }
    const targetFolder = normFolder(input.targetFolder)
    const result = await storage.relocateSchemeV4({
      schemeId: item.id,
      from: { folder: item.folder, name: item.name },
      to: { folder: targetFolder, name: item.name },
      expected: {
        schemeRevision: snapshot.schemeRevisions[item.id] ?? 0,
        sourceFolderRevision: snapshot.folderRevisions[item.folder] ?? 0,
        targetFolderRevision: snapshot.folderRevisions[targetFolder] ?? 0,
      },
    })
    return { changed: true, currentSchemeId: snapshot.currentSchemeId, storeRevision: result.storeRevision, changeSet: null }
  }
  const plan = await readMutationPlan(storage)
  const source = plan.snapshot.schemeList.find((item) => item.id === input.path)
  await loadSchemeBodies(plan, [
    ...new Set([
      input.path,
      ...schemeIdsInFolder(plan.snapshot, source?.folder ?? ''),
      ...schemeIdsInFolder(plan.snapshot, input.targetFolder),
    ]),
  ])
  const outcome = applyMoveScheme(
    plan.store,
    input.path,
    input.targetFolder,
    plan.snapshot.currentSchemeId,
  )
  return commitPlan(plan, outcome, input)
}

export interface CatalogRenameInput extends CatalogMutationOptions {
  path: string
  name: string
  folder?: string
}

/** 改名（可同时换目录）；当前选中项随 ID 在同一次提交内联动 */
export async function renameCatalogScheme(input: CatalogRenameInput): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    const snapshot = await storage.readCatalogSnapshot()
    const item = snapshot.schemeList.find((entry) => entry.id === input.path)
    if (!item) return { changed: false, currentSchemeId: snapshot.currentSchemeId, storeRevision: snapshot.storeRevision, changeSet: null }
    const targetFolder = input.folder !== undefined ? normFolder(input.folder) : item.folder
    const result = await storage.relocateSchemeV4({
      schemeId: item.id,
      from: { folder: item.folder, name: item.name },
      to: { folder: targetFolder, name: input.name },
      expected: {
        schemeRevision: snapshot.schemeRevisions[item.id] ?? 0,
        sourceFolderRevision: snapshot.folderRevisions[item.folder] ?? 0,
        targetFolderRevision: snapshot.folderRevisions[targetFolder] ?? 0,
      },
    })
    return { changed: true, currentSchemeId: snapshot.currentSchemeId, storeRevision: result.storeRevision, changeSet: null }
  }
  const plan = await readMutationPlan(storage)
  const source = plan.snapshot.schemeList.find((item) => item.id === input.path)
  const targetFolder =
    input.folder !== undefined ? normFolder(input.folder) : source?.folder ?? ''
  await loadSchemeBodies(plan, [
    ...new Set([
      input.path,
      ...schemeIdsInFolder(plan.snapshot, source?.folder ?? ''),
      ...schemeIdsInFolder(plan.snapshot, targetFolder),
    ]),
  ])
  const outcome = applyRenameScheme(
    plan.store,
    input.path,
    input.name,
    input.folder,
    plan.snapshot.currentSchemeId,
  )
  return commitPlan(plan, outcome, input)
}

export interface CatalogReorderInput extends CatalogMutationOptions {
  path: string
  direction: -1 | 1
}

export async function reorderCatalogScheme(
  input: CatalogReorderInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    return reorderCatalogSchemeV4(storage, input.path, input.direction, input.expected)
  }
  const plan = await readMutationPlan(storage)
  const item = plan.snapshot.schemeList.find((entry) => entry.id === input.path)
  if (item) await loadSchemeBodies(plan, schemeIdsInFolder(plan.snapshot, item.folder))
  const outcome = applyReorderScheme(plan.store, input.path, input.direction)
  return commitPlan(plan, outcome, input)
}

export async function reorderCatalogFolder(
  input: CatalogReorderInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    return reorderCatalogFolderV4(storage, input.path, input.direction, input.expected)
  }
  const plan = await readMutationPlan(storage)
  const outcome = applyReorderFolder(plan.store, input.path, input.direction)
  return commitPlan(plan, outcome, input)
}

function schemeIdsInFolder(snapshot: CatalogSnapshot, folder: string): string[] {
  const f = normFolder(folder)
  return snapshot.schemeList
    .filter((item) => item.folder === f || item.folder.startsWith(f + '/'))
    .map((item) => item.id)
}

export interface CatalogDeleteItemsInput extends CatalogMutationOptions {
  paths: string[]
}

/** 批量删除方案与目录；删除当前方案时在同一次提交内清空当前选中 */
export async function deleteCatalogItems(
  input: CatalogDeleteItemsInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    return deleteCatalogItemsV4(storage, input.paths, input.expected)
  }
  const plan = await readMutationPlan(storage)
  const outcome = applyBatchDelete(plan.store, input.paths, plan.snapshot.currentSchemeId)
  return commitPlan(plan, outcome, input)
}

export interface CatalogFolderInput extends CatalogMutationOptions {
  path: string
}

/** 新建目录 */
export async function createCatalogFolder(input: CatalogFolderInput): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    return createCatalogFolderV4(storage, input.path, input.expected)
  }
  const plan = await readMutationPlan(storage)
  const outcome = applyCreateFolder(plan.store, input.path)
  return commitPlan(plan, outcome, input)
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
  if (storage.usesSchemeIdentityV4) {
    return renameCatalogFolderV4(storage, input.path, input.name, input.expected)
  }
  const plan = await readMutationPlan(storage)
  await loadSchemeBodies(plan, schemeIdsInFolder(plan.snapshot, input.path))
  const outcome = applyRenameFolder(
    plan.store,
    input.path,
    input.name,
    plan.snapshot.currentSchemeId,
  )
  return commitPlan(plan, outcome, input)
}

/** 删除目录及其全部子孙 */
export async function deleteCatalogFolder(input: CatalogFolderInput): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    return deleteCatalogFolderV4(storage, input.path, input.expected)
  }
  const plan = await readMutationPlan(storage)
  const outcome = applyDeleteFolder(plan.store, input.path, plan.snapshot.currentSchemeId)
  return commitPlan(plan, outcome, input)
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
  if (storage.usesSchemeIdentityV4) {
    return copyCatalogFolderV4(storage, input.path, input.targetFolder, input.expected)
  }
  const plan = await readMutationPlan(storage)
  await loadSchemeBodies(plan, schemeIdsInFolder(plan.snapshot, input.path))
  const outcome = applyCopyFolderTree(plan.store, input.path, input.targetFolder)
  return commitPlan(plan, outcome, input)
}

/** 递归移动目录子树；子树内方案与当前选中项随 ID 在同一次提交内联动 */
export async function moveCatalogFolder(
  input: CatalogFolderTransferInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  if (storage.usesSchemeIdentityV4) {
    return moveCatalogFolderV4(storage, input.path, input.targetFolder, input.expected)
  }
  const plan = await readMutationPlan(storage)
  await loadSchemeBodies(plan, schemeIdsInFolder(plan.snapshot, input.path))
  const outcome = applyMoveFolderTree(
    plan.store,
    input.path,
    input.targetFolder,
    plan.snapshot.currentSchemeId,
  )
  return commitPlan(plan, outcome, input)
}

export interface CatalogSetCurrentInput extends CatalogMutationOptions {
  currentSchemeId: string | null
}

/** 只更新当前选中方案；用整库版本做预期，避免陈旧标签覆盖 */
export async function setCatalogCurrentSchemeId(
  input: CatalogSetCurrentInput,
): Promise<CatalogMutationResult> {
  const storage = resolveStorage(input.storage)
  const snapshot = await storage.readCatalogSnapshot()
  const hasExplicitExpectation =
    input.expected != null &&
    Object.values(input.expected).some((value) => value !== undefined)
  if (snapshot.currentSchemeId === input.currentSchemeId) {
    // 同 ID 时也不能跳过显式预期校验（例如加载路径带来的「实际读到的方案版本」）。
    if (hasExplicitExpectation) throwIfSnapshotConflicts(snapshot, input.expected!)
    return {
      changed: false,
      currentSchemeId: snapshot.currentSchemeId,
      storeRevision: snapshot.storeRevision,
      changeSet: null,
    }
  }
  const result = await storage.commitChanges({
    changes: { currentSchemeId: input.currentSchemeId },
    expected: expectedWithSnapshotStoreRevision(snapshot, input.expected),
  })
  return {
    changed: true,
    currentSchemeId: input.currentSchemeId,
    storeRevision: result.storeRevision,
    changeSet: {
      schemes: { put: [], delete: [] },
      directories: { put: [], delete: [] },
      currentSchemeId: input.currentSchemeId,
    },
  }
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

export interface CatalogPasteInput extends CatalogMutationOptions {
  op: 'copy' | 'cut'
  paths: string[]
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
  if (storage.usesSchemeIdentityV4) {
    return pasteCatalogItemsV4(storage, input.op, input.paths, input.targetFolder, input.expected)
  }
  const plan = await readMutationPlan(storage)
  const affectedIds = new Set<string>()
  for (const path of input.paths) {
    const type = pathType(plan.store, path)
    if (type === 'scheme') affectedIds.add(path)
    else if (type === 'dir') {
      for (const id of schemeIdsInFolder(plan.snapshot, path)) affectedIds.add(id)
    }
  }
  for (const id of schemeIdsInFolder(plan.snapshot, input.targetFolder)) affectedIds.add(id)
  await loadSchemeBodies(plan, [...affectedIds])
  let currentSchemeId = plan.snapshot.currentSchemeId
  const schemeIdRemap: Record<string, string> = {}
  let changed = false
  for (const path of input.paths) {
    const type = pathType(plan.store, path)
    const outcome =
      type === 'scheme'
        ? input.op === 'copy'
          ? applyCopyScheme(plan.store, path, input.targetFolder)
          : applyMoveScheme(plan.store, path, input.targetFolder, currentSchemeId)
        : type === 'dir'
          ? input.op === 'copy'
            ? applyCopyFolderTree(plan.store, path, input.targetFolder)
            : applyMoveFolderTree(plan.store, path, input.targetFolder, currentSchemeId)
          : { changed: false }
    if (!outcome.changed) continue
    changed = true
    if (outcome.currentSchemeId !== undefined) currentSchemeId = outcome.currentSchemeId
    if (outcome.schemeIdRemap) {
      // 剪切按顺序处理，同一方案在子树操作中多次换路径时，原 ID 应指向最终路径。
      for (const [original, intermediate] of Object.entries(schemeIdRemap)) {
        const next = outcome.schemeIdRemap[intermediate]
        if (next !== undefined) schemeIdRemap[original] = next
      }
      for (const [from, to] of Object.entries(outcome.schemeIdRemap)) {
        if (Object.hasOwn(plan.before.schemes, from) && !Object.hasOwn(schemeIdRemap, from)) {
          schemeIdRemap[from] = to
        }
      }
    }
  }
  return commitPlan(
    plan,
    {
      changed,
      schemeIdRemap,
      ...(currentSchemeId !== plan.snapshot.currentSchemeId ? { currentSchemeId } : {}),
    },
    input,
  )
}

/** 同 ID 且带显式预期时，用刚读到的快照核对预期版本（不写入、不推进版本） */
function throwIfSnapshotConflicts(
  snapshot: CatalogSnapshot,
  expected: ExpectedStorageVersions,
): void {
  const conflicts: StorageVersionConflictDetail[] = []
  if (expected.storeRevision != null && expected.storeRevision !== snapshot.storeRevision) {
    conflicts.push({
      scope: 'store',
      key: '',
      expected: expected.storeRevision,
      actual: snapshot.storeRevision,
    })
  }
  for (const item of expected.schemeRevisions ?? []) {
    const actual = snapshot.schemeRevisions[item.id] ?? 0
    if (actual !== item.revision) {
      conflicts.push({ scope: 'scheme', key: item.id, expected: item.revision, actual })
    }
  }
  for (const item of expected.folderRevisions ?? []) {
    const actual = snapshot.folderRevisions[item.path] ?? 0
    if (actual !== item.revision) {
      conflicts.push({ scope: 'folder', key: item.path, expected: item.revision, actual })
    }
  }
  if (conflicts.length > 0) throw new StorageVersionConflictError(conflicts)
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
  return resolveStorage(storage).createSchemeV4(rest)
}

export interface CatalogV4OverwriteInput extends CatalogMutationOptions {
  schemeId: string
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
  return resolveStorage(storage).overwriteSchemeV4(rest)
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
  expected: { schemeRevision: number; sourceFolderRevision: number; targetFolderRevision: number }
}) {
  const { storage, ...rest } = input
  return resolveStorage(storage).relocateSchemeV4(rest)
}
