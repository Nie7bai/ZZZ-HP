import { inspectLocalScheme, schemePackFormatError, schemeStructureIssue } from '@shared/schemeValidation.js'
import { inspectStoredFlows, normalizeStoredFlows } from './skillFlowVariants'
import { projectLocalSchemesForExchange } from './calculatorSchemeExchangeProjection'
import type { CharacterAttrKey, Skill } from '@/types/calculator'
import type {
  AgentPanelProvenance,
  AgentPanelSources,
  DamageCalcHistoryEntry,
  DamageCalcHistoryExport,
  DamageCalcHistoryImportResult,
  DamageCalcSchemePanelSnapshot,
  SchemeFolderMeta,
  SchemePackImportMode,
  SchemeStore,
} from '@/types/damageCalcHistory'
import {
  schemeContentFingerprint,
  uniqueSchemeName,
} from '@/utils/schemePack'
import { stripInertRetiredSkillFields } from '@/utils/retiredSkillFormat'
import {
  getDefaultCalculatorStorage,
  type CalculatorStorage,
  type CalculatorStorageSnapshot,
  type CalculatorV4BatchCommitInput,
  type CalculatorV4BatchCreateSchemeInput,
  type ExpectedStorageVersions,
} from '@/utils/calculatorStorage'
import { schemeQuarantineReason, schemeQuarantineReasonLabel } from '@/utils/schemeQuarantine'
import { buildSharedSchemePack, type SharedSchemePackInput } from '@/utils/sharedSchemePack'
import { SCHEME_PACK_VERSION, SCHEME_STORE_VERSION } from '@/types/damageCalcHistory'
import type { AffixCounts, PanelStats } from '@/types/calculatorPanel'
import {
  normalizeAffixDriveDiscMainStats, normalizeBlankAffixCounts,
  resetSchemeExcludedPanelFields,
} from '@/types/calculatorPanel'
import {
  schemeSlotPanels,
} from '@/utils/agentPanelSources'

const schemeKeyToPath = (key: string) => key.startsWith('s:/') ? key.slice(2) : key

// ===================== 路径规范工具（对齐 zzz-dev） =====================
// 路径以 "/" 开头，多级用 "/" 分隔，末尾无 "/"。根目录 folder = ""。

function normFolder(f: string): string {
  if (!f) return ''
  f = String(f).replace(/\\/g, '/')
  if (f === '/' || f === '') return ''
  if (f[0] !== '/') f = '/' + f
  return f.replace(/\/+$/, '')
}

function schemePath(folder: string, name: string): string {
  folder = normFolder(folder)
  name = (name || '').trim()
  if (folder === '') return '/' + name
  return folder + '/' + name
}

const SCHEME_KEY_PREFIX = 's:'
/** 旧版存储及交换格式的路径键，不是 v4 的本机方案身份；保留目录与方案同名规则。 */
export function schemeKey(folder: string, name: string): string {
  return SCHEME_KEY_PREFIX + schemePath(folder, name)
}

function parentFolder(path: string): string {
  path = String(path || '')
  const i = path.lastIndexOf('/')
  if (i <= 0) return ''
  return path.slice(0, i)
}

function baseName(path: string): string {
  path = String(path || '')
  const i = path.lastIndexOf('/')
  return i >= 0 ? path.slice(i + 1) : path
}

/** 返回 folder 下的直接子目录路径列表（合并显式 dirs + 方案 folder 隐含的目录） */
function childFolders(store: SchemeStore, folder: string): string[] {
  const set = new Set<string>()
  const prefix = folder === '' ? '/' : folder + '/'
  for (const d of Object.keys(store.dirs)) {
    if (d.indexOf(prefix) === 0) {
      const rest = d.slice(prefix.length)
      const seg = rest.split('/')[0]
      if (seg) set.add(folder === '' ? '/' + seg : folder + '/' + seg)
    }
  }
  for (const p of Object.keys(store.schemes)) {
    const f = store.schemes[p]?.folder || ''
    if (!f || f === folder) continue
    if (f.indexOf(prefix) === 0) {
      const rest = f.slice(prefix.length)
      const seg = rest.split('/')[0]
      if (seg) set.add(folder === '' ? '/' + seg : folder + '/' + seg)
    }
  }
  return Array.from(set)
}

/** 判断路径是目录还是方案 */
export function pathType(store: SchemeStore, path: string): 'dir' | 'scheme' | 'unknown' {
  if (store.dirs[path]) return 'dir'
  if (store.schemes[path]) return 'scheme'
  return 'unknown'
}

/**
 * 检测 folder 下 name 是否与已有项重名。
 * 目录与方案现已解耦（方案 key 带 s: 前缀），可「目录与方案同名」。
 * 因此默认仍按 type 区分：type='dir' 只查目录冲突，type='scheme' 只查方案冲突；
 * 不传 type 则两者都查（向后兼容）。
 * 返回 'dir' | 'scheme' 表示冲突类型，null 表示无冲突。
 */
export function nameConflictTypeInStore(
  store: SchemeStore,
  folder: string,
  name: string,
  type?: 'dir' | 'scheme',
): 'dir' | 'scheme' | null {
  const trimmed = (name || '').trim()
  if (!trimmed || trimmed.includes('/')) return null
  const sp = schemePath(normFolder(folder), trimmed)
  if (type !== 'scheme' && store.dirs[sp]) return 'dir'
  if (type !== 'dir' && (store.schemes[schemeKey(normFolder(folder), trimmed)]
    || Object.values(store.schemes).some((entry) => schemePath(entry.folder, entry.name) === sp))) return 'scheme'
  return null
}

export { normFolder, schemePath, parentFolder, baseName, childFolders }

function dirOrder(store: SchemeStore, d: string): number {
  return store.dirs[d]?.order ?? 0
}

function schemeOrder(store: SchemeStore, p: string): number {
  return store.schemes[p]?.order ?? 0
}

/** 把新建/产出的项排到同级最前，并重排同级为连续 0..n-1 */
function ensureOrders(store: SchemeStore): boolean {
  let changed = false
  const dirsByFolder: Record<string, string[]> = {}
  for (const d of Object.keys(store.dirs)) {
    const par = parentFolder(d)
    ;(dirsByFolder[par] = dirsByFolder[par] || []).push(d)
  }
  for (const f of Object.keys(dirsByFolder)) {
    const dirSiblings = dirsByFolder[f]!
    dirSiblings
      .sort((a, b) => {
        const oa = dirOrder(store, a)
        const ob = dirOrder(store, b)
        if (oa !== ob) return oa - ob
        return a.localeCompare(b, 'zh-CN')
      })
      .forEach((d, i) => {
        if (typeof store.dirs[d]?.order !== 'number') {
          if (!store.dirs[d]) store.dirs[d] = { createdAt: Date.now(), order: 0 }
          store.dirs[d]!.order = i
          changed = true
        }
      })
  }
  const schByFolder: Record<string, string[]> = {}
  for (const p of Object.keys(store.schemes)) {
    const f = store.schemes[p]!.folder || ''
    ;(schByFolder[f] = schByFolder[f] || []).push(p)
  }
  for (const f of Object.keys(schByFolder)) {
    const schSiblings = schByFolder[f]!
    schSiblings
      .sort((a, b) => {
        const oa = schemeOrder(store, a)
        const ob = schemeOrder(store, b)
        if (oa !== ob) return oa - ob
        const ta = store.schemes[a]!.savedAt ?? 0
        const tb = store.schemes[b]!.savedAt ?? 0
        if (ta !== tb) return tb - ta
        return (store.schemes[a]!.name || a).localeCompare(
          store.schemes[b]!.name || b,
          'zh-CN',
        )
      })
      .forEach((p, i) => {
        if (typeof store.schemes[p]?.order !== 'number') {
          store.schemes[p]!.order = i
          changed = true
        }
      })
  }
  return changed
}

// ===================== 底层读写 / 迁移 =====================

function createEmptyStore(): SchemeStore {
  return { version: SCHEME_STORE_VERSION, dirs: {}, schemes: {} }
}

function sanitizeSchemePanelState(
  panelState: unknown,
): DamageCalcSchemePanelSnapshot | null {
  if (!panelState || typeof panelState !== 'object') return null
  const ps = panelState as Record<string, unknown>
  const { externalPanel, ...rest } = ps
  delete rest.baseDamageSource
  const nextExternalPanel = sanitizeSchemePanelLike(externalPanel)
  // 额外 Buff 的原始值原样保留：归一化只在 `PanelCalcSection.loadSnapshot`（唯一丢弃点）做，
  // 这里删条或计数会让"跳过 N 条"丢失（Spec §6 第 3 项）。
  const extraGains = ps.extraGains

  return {
    ...rest,
    extraGains: extraGains as DamageCalcSchemePanelSnapshot['extraGains'],
    externalPanel: nextExternalPanel ?? externalPanel,
  } as DamageCalcSchemePanelSnapshot
}

function sanitizeSchemePanelLike(panel: unknown) {
  if (!panel || typeof panel !== 'object') return null
  return resetSchemeExcludedPanelFields(panel as Record<string, unknown>)
}

function sanitizeSchemeAnomalySlotPanels(
  panels: DamageCalcHistoryEntry['anomalySlotPanels'],
): DamageCalcHistoryEntry['anomalySlotPanels'] {
  if (!panels || typeof panels !== 'object') return panels
  const next: NonNullable<DamageCalcHistoryEntry['anomalySlotPanels']> = {}
  for (const [agentId, panel] of Object.entries(panels)) {
    const sanitized = sanitizeSchemePanelLike(panel)
    if (sanitized) next[agentId] = sanitized as unknown as PanelStats
  }
  return next
}

/** 单份来源记录的白名单清洗；两份面板都空则整条丢弃 */
function sanitizeAgentPanelSources(value: unknown): AgentPanelSources | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<AgentPanelSources> & Record<string, unknown>
  const importedPanel = sanitizeSchemePanelLike(raw.importedPanel) as PanelStats | null
  const affixDerivedPanel = sanitizeSchemePanelLike(raw.affixDerivedPanel) as PanelStats | null
  const next: AgentPanelSources = {
    active: raw.active === 'affixDerived' ? 'affixDerived' : 'imported',
  }
  if (importedPanel) next.importedPanel = importedPanel
  if (affixDerivedPanel) next.affixDerivedPanel = affixDerivedPanel
  if (raw.affixCounts && typeof raw.affixCounts === 'object') {
    next.affixCounts = normalizeBlankAffixCounts(raw.affixCounts as AffixCounts)
  }
  if (raw.affixDriveDiscMainStats && typeof raw.affixDriveDiscMainStats === 'object') {
    next.affixDriveDiscMainStats = normalizeAffixDriveDiscMainStats(raw.affixDriveDiscMainStats)
  }
  if (!importedPanel && !affixDerivedPanel && !next.affixCounts && !next.affixDriveDiscMainStats) return null
  const provenance = raw.provenance as AgentPanelProvenance | undefined
  if (provenance && typeof provenance === 'object') next.provenance = { ...provenance }
  const baked = raw.importedConvertBaked
  if (baked && typeof baked === 'object') {
    const kept: Partial<Record<CharacterAttrKey, number>> = {}
    for (const [key, value] of Object.entries(baked)) {
      if (typeof value === 'number' && Number.isFinite(value)) kept[key as CharacterAttrKey] = value
    }
    next.importedConvertBaked = kept
  }
  return next
}

function sanitizeSchemeSlotPanels(
  panels: DamageCalcHistoryEntry['slotPanels'],
): Record<string, AgentPanelSources> | undefined {
  if (!panels || typeof panels !== 'object') return undefined
  const next: Record<string, AgentPanelSources> = {}
  for (const [agentId, sources] of Object.entries(panels)) {
    const sanitized = sanitizeAgentPanelSources(sources)
    if (sanitized) next[agentId] = sanitized
  }
  return next
}

/**
 * 老结构 → 双面板（`dev-docs/calculator/affixes/affix-calc-manual.md` §1.1、§1.7）。
 *
 * 老方案只有一份面板，归位规则**只读** `panelCalcMode`：
 * `affix` → 词条导入那份；其他 → 面板导入那份。不扫描、不校验、不标注「旧数据」。
 * 槽位上的词条数与 4/5/6 主属性一并搬进该来源记录，随后清掉老字段。
 */
export function materializeSchemePanels(entry: DamageCalcHistoryEntry): void {
  const sources = schemeSlotPanels(entry)
  // 预检和正式导入可能共用输入，迁出旧字段时只替换当前副本中的槽位。
  entry.teamSlots = (entry.teamSlots ?? []).map(slot => {
    if (!slot?.agentId || (!slot.affixCounts && !slot.affixDriveDiscMainStats)) return slot
    const rest = { ...slot }
    delete rest.affixCounts
    delete rest.affixDriveDiscMainStats
    return rest
  })
  if (Object.keys(sources).length) entry.slotPanels = sources
  else delete entry.slotPanels
  delete entry.anomalySlotPanels
}

/**
 * 方案白名单适配层：
 * - 保留：队伍、词条数、主属性、额外 Buff 增益、敌方配置、准备/流程、各角色录入面板
 * - 丢弃：会直接改变工具内部结算口径的字段
 *
 * 当前明确不跟方案走：
 * - panelState.baseDamageSource
 * - 所有方案面板容器里的 mutationCoeff / mutationCoeffFactor（重置为 0 / 100，不 delete）
 */
function sanitizeSchemeEntry(entry: DamageCalcHistoryEntry): DamageCalcHistoryEntry {
  const next = normalizeStoredFlows(entry)
  next.panelState = sanitizeSchemePanelState(next.panelState) ?? next.panelState
  next.slotPanels = sanitizeSchemeSlotPanels(next.slotPanels)
  next.anomalySlotPanels = sanitizeSchemeAnomalySlotPanels(next.anomalySlotPanels)
  materializeSchemePanels(next)
  return next
}

function isValidEntry(item: unknown): item is DamageCalcHistoryEntry {
  if (!item || typeof item !== 'object') return false
  const c = item as Record<string, unknown>
  return (
    typeof c.id === 'string' &&
    typeof c.name === 'string' &&
    typeof c.savedAt === 'number' &&
    Array.isArray(c.teamSlots) &&
    !!c.panelState &&
    typeof c.panelState === 'object'
  )
}

export function createHistoryEntryId(): string {
  return `damage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export { schemeStats } from './schemeListStats'

export function formatDamageCalcHistoryTime(savedAt: number): string {
  const date = new Date(savedAt)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

// ===================== 导出 / 导入（对齐 dev 的 zzz_schemes 包） =====================

function emptyImportResult(
  errors: string[],
  mode: SchemePackImportMode = 'replace',
): DamageCalcHistoryImportResult {
  return {
    added: 0,
    skipped: 0,
    errors,
    customSkillCount: 0,
    renamed: 0,
    mode,
    loadedId: '',
  }
}

function ingestSchemes(
  target: SchemeStore,
  incomingSchemes: Record<string, DamageCalcHistoryEntry>,
): { added: number; skipped: number } {
  let added = 0
  let skipped = 0
  for (const p of Object.keys(incomingSchemes)) {
    const v = incomingSchemes[p]
    if (!v || !isValidEntry(v)) {
      skipped++
      continue
    }
    const rawPath = schemeKeyToPath(p)
    const folder = normFolder(v.folder || parentFolder(rawPath))
    const name = v.name || baseName(rawPath)
    const key = schemeKey(folder, name)
    const entry: DamageCalcHistoryEntry = {
      ...v,
      id: key,
      folder,
      name,
      order: typeof v.order === 'number' ? v.order : 0,
    }
    delete entry.directEvents
    delete entry.anomalyEvents
    target.schemes[key] = sanitizeSchemeEntry(entry)
    added++
  }
  return { added, skipped }
}

function resolveImportedLoadedId(store: SchemeStore, requested?: string | null): string {
  const want = String(requested ?? '').trim()
  if (want && store.schemes[want]) return want
  if (want) {
    const found = Object.values(store.schemes).find((entry) => entry.id === want)
    if (found) return found.id
  }
  return Object.values(store.schemes)[0]?.id ?? ''
}

/** 按导入后的名称提示；不把本机方案名写进可复制、可改名的隔离原文。 */
function isolatedFlowWarnings(entries: DamageCalcHistoryEntry[]) {
  const warnings: string[] = []
  for (const entry of entries) {
    for (const variant of entry.flowVariants?.variants ?? []) {
      if (variant.kind !== 'isolated') continue
      const reason = variant.reason || '原因未知，请导出原文核对'
      warnings.push(`方案「${schemePath(entry.folder, entry.name)}」的流程「${variant.name}」已隔离。${reason}`)
    }
  }
  return warnings
}

function countCustomSkills(entries: DamageCalcHistoryEntry[]) {
  return entries.reduce((count, entry) => count + entry.customSkills.length, 0)
}

function prepareReplacedStore(input: { store: SchemeStore; requestedId?: string | null }) {
  const store = input.store
  ensureOrders(store)
  store.version = SCHEME_STORE_VERSION
  const report: DamageCalcHistoryImportResult = {
    added: Object.keys(store.schemes).length,
    skipped: 0,
    errors: [],
    customSkillCount: countCustomSkills(Object.values(store.schemes)),
    renamed: 0,
    pendingSkillTargetCount: countPendingSchemeSkillTargets(store.schemes) || undefined,
    mode: 'replace',
    loadedId: resolveImportedLoadedId(store, input.requestedId),
  }
  const warnings = isolatedFlowWarnings(Object.values(store.schemes))
  if (warnings.length) report.isolatedFlowWarnings = warnings
  return { store, loadedId: report.loadedId, report }
}

export interface ExportDamageCalcHistoryOptions {
  /** 只导出这些方案 id；为空/缺省时导出全部（目录会按所选方案裁剪） */
  schemeIds?: string[]
}

/** 只保留所选方案实际用到的目录（含其上级目录） */
function pruneDirsForSchemes(
  dirs: Record<string, SchemeFolderMeta>,
  schemes: Record<string, DamageCalcHistoryEntry>,
): Record<string, SchemeFolderMeta> {
  const keep = new Set<string>()
  for (const entry of Object.values(schemes)) {
    let folder = normFolder(entry?.folder ?? '')
    while (folder) {
      keep.add(folder)
      const index = folder.lastIndexOf('/')
      folder = index > 0 ? folder.slice(0, index) : ''
    }
  }
  return Object.fromEntries(Object.entries(dirs).filter(([path]) => keep.has(path)))
}

/** 导出包的纯数据构造：旧同步入口与 IndexedDB 异步入口共用同一口径 */
export function buildDamageCalcHistoryPack(input: {
  store: SchemeStore
  currentSchemeId: string | null
  schemeIds?: string[]
  presetSkills?: Skill[]
}): DamageCalcHistoryExport {
  const store = input.store
  const selectedIds = new Set(
    (input.schemeIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean),
  )
  const selected =
    selectedIds.size > 0
      ? Object.fromEntries(Object.entries(store.schemes).filter(([id]) => selectedIds.has(id)))
      : store.schemes
  const { schemes, currentId, renamed } = projectLocalSchemesForExchange(selected, input.currentSchemeId, schemeKey)
  const warnings: string[] = []
  for (const [key, entry] of Object.entries(schemes)) {
    const stored = inspectStoredFlows(entry)
    const report = inspectLocalScheme(stored, input.presetSkills ?? [])
    // 导出保留无法计算的原文，不能因为本机缺少依赖而跳过整套。
    schemes[key] = report.blockingReason ? stored : report.entry
    const reason = report.blockingReason || report.reason
    if (reason) warnings.push(reason)
    warnings.push(...report.notices)
  }
  const dirs = selectedIds.size > 0 ? pruneDirsForSchemes(store.dirs, schemes) : store.dirs
  for (const { folder, name, exportedName } of renamed) {
    warnings.push(`同一位置的同名方案「${name}」（${folder || '/'}）在导出文件中另存为「${exportedName}」；未改动本机方案。`)
  }
  return {
    type: 'zzz-hp-schemes',
    version: SCHEME_PACK_VERSION,
    exportedAt: Date.now(),
    dirs,
    schemes,
    currentId,
    warnings,
  }
}

export interface ExportDamageCalcHistoryStorageOptions extends ExportDamageCalcHistoryOptions {
  storage?: CalculatorStorage
}

export async function exportDamageCalcHistoryFromStorage(
  options: ExportDamageCalcHistoryStorageOptions = {},
): Promise<string> {
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const snapshot = await storage.readSchemeSnapshot()
  const payload = buildDamageCalcHistoryPack({
    store: snapshot.store,
    currentSchemeId: snapshot.currentSchemeId,
    presetSkills: storage.presetSkillsForExport(),
    schemeIds: options.schemeIds,
  })
  if (snapshot.isolationWarning) payload.warnings = [snapshot.isolationWarning, ...payload.warnings ?? []]
  return JSON.stringify(stripInertRetiredSkillFields(payload), null, 2)
}

export interface ImportDamageCalcHistoryOptions {
  mode?: SchemePackImportMode
  presetSkills?: Skill[]
}

function countPendingSchemeSkillTargets(schemes: Record<string, DamageCalcHistoryEntry>): number {
  let count = 0
  for (const entry of Object.values(schemes)) {
    const gains = entry?.panelState?.extraGains
    for (const gain of Array.isArray(gains) ? gains : []) {
      for (const effect of Array.isArray(gain?.effects) ? gain.effects : []) {
        if (effect?.skillTargetsPendingReview) count++
      }
    }
  }
  return count
}

type SchemeMergeMatchV4 =
  | { kind: 'added'; clientKey: string }
  | { kind: 'identical'; entries: DamageCalcHistoryEntry[] }

interface MergedPackPreparationV4 {
  createdSchemes: CalculatorV4BatchCreateSchemeInput[]
  directoryPuts: { path: string; createdAt: number; order: number }[]
  report: DamageCalcHistoryImportResult
  matchesByIncomingKey: Map<string, SchemeMergeMatchV4>
}

/**
 * v4 合并准备：外来条目只按目录/内容匹配本机现有方案，外来 ID 不参与主键或覆盖判断。
 */
function prepareIncomingMerge(
  pack: ParsedImportPack, snapshot: SchemeSnapshot,
  source: 'file' | 'upgrade' | { presetId: string },
): MergedPackPreparationV4 {
  const directoryPuts: MergedPackPreparationV4['directoryPuts'] = []
  const knownDirs = new Set(Object.keys(snapshot.store.dirs).map((path) => normFolder(path)))
  const declaredDirs = new Map(Object.entries(pack.dirs).map(([path, meta]) => [normFolder(path), meta]))
  const ensureDirectory = (folder: string, fallbackCreatedAt: number, meta?: SchemeFolderMeta) => {
    if (!folder || knownDirs.has(folder)) return
    const parent = parentFolder(folder)
    ensureDirectory(parent, fallbackCreatedAt, declaredDirs.get(parent))
    knownDirs.add(folder)
    directoryPuts.push({
      path: folder,
      createdAt: meta?.createdAt ?? fallbackCreatedAt,
      order: typeof meta?.order === 'number' ? meta.order : 0,
    })
  }
  for (const [rawPath, meta] of Object.entries(pack.dirs)) {
    const folder = normFolder(rawPath)
    if (!folder) continue
    ensureDirectory(folder, 0, meta)
  }
  const localSchemes = snapshot.store.schemes
  const namesByFolder = new Map<string, Set<string>>()
  const namesIn = (folder: string): Set<string> => {
    let set = namesByFolder.get(folder)
    if (!set) {
      set = new Set(
        snapshot.schemeList
          .filter((item) => normFolder(item.folder || '') === folder)
          .map((item) => item.name),
      )
      namesByFolder.set(folder, set)
    }
    return set
  }
  let added = 0
  let renamed = 0
  let skippedIdentical = 0
  const createdSchemes: CalculatorV4BatchCreateSchemeInput[] = []
  const matchesByIncomingKey = new Map<string, SchemeMergeMatchV4>()
  const reserved = new Map<string, Set<string>>()
  const incoming = Object.entries(pack.schemes).map(([rawKey, raw]) => {
    const path = schemeKeyToPath(rawKey)
    const folder = normFolder(raw.folder || parentFolder(path))
    const name = (raw.name || baseName(path)).trim()
    if (!reserved.has(folder)) reserved.set(folder, new Set())
    reserved.get(folder)!.add(name)
    return { rawKey, raw, folder, name }
  })
  for (const { rawKey, raw, folder, name: originalName } of incoming) {
    let name = originalName
    const incomingFp = source === 'upgrade' ? null : schemeContentFingerprint({ ...raw, folder })
    const identicalEntries = source === 'upgrade' ? [] : Object.values(localSchemes)
      .filter((item) => normFolder(item.folder || '') === folder
        && (source === 'file' ? item.name === name : (item.origin === 'preset' && item.sharedPresetId === source.presetId))
        && schemeContentFingerprint(item) === incomingFp)
    if (identicalEntries.length) {
      matchesByIncomingKey.set(rawKey, {
        kind: 'identical',
        entries: identicalEntries,
      })
      skippedIdentical++
      continue
    }
    const names = namesIn(folder)
    if (names.has(name)) {
      name = uniqueSchemeName(new Set([...names, ...reserved.get(folder)!]), name)
      renamed++
    }
    const clientKey = `incoming:${rawKey}`
    const entry: DamageCalcHistoryEntry = {
      ...raw,
      id: '',
      folder,
      name,
      order: typeof raw.order === 'number' ? raw.order : 0,
    }
    names.add(name)
    ensureDirectory(folder, entry.savedAt)
    createdSchemes.push({ clientKey, entry })
    matchesByIncomingKey.set(rawKey, { kind: 'added', clientKey })
    added++
  }
  const report: DamageCalcHistoryImportResult = {
    added,
    skipped: skippedIdentical,
    errors: [],
    customSkillCount: countCustomSkills(createdSchemes.map(item => item.entry)),
    renamed,
    pendingSkillTargetCount: countPendingSchemeSkillTargets(pack.schemes) || undefined,
    mode: 'merge',
    loadedId: snapshot.currentSchemeId ?? '',
  }
  const warnings = isolatedFlowWarnings(createdSchemes.map(item => item.entry))
  if (warnings.length) report.isolatedFlowWarnings = warnings
  return {
    createdSchemes,
    directoryPuts,
    report,
    matchesByIncomingKey,
  }
}
/** v4 合并的批量事务输入：只新增本机新记录，不按外来 ID 修改或覆盖本机方案。 */
function buildMergedV4BatchInput(
  prepared: MergedPackPreparationV4,
): CalculatorV4BatchCommitInput {
  return {
    createSchemes: prepared.createdSchemes,
    directories: { put: prepared.directoryPuts },
  }
}

function v4BatchHasMutations(changes: CalculatorV4BatchCommitInput): boolean {
  return Boolean(
    (changes.quarantine?.length ?? 0) > 0 ||
    (changes.createSchemes?.length ?? 0) > 0 ||
    (changes.updateSchemes?.length ?? 0) > 0 ||
    (changes.deleteSchemes?.length ?? 0) > 0 ||
    (changes.directories?.put?.length ?? 0) > 0 ||
    (changes.directories?.delete?.length ?? 0) > 0 ||
    changes.currentSchemeId !== undefined ||
    changes.currentSchemeClientKey !== undefined,
  )
}

interface ParsedImportPack {
  schemes: Record<string, DamageCalcHistoryEntry>
  dirs: Record<string, SchemeFolderMeta>
  currentId?: string | null
}

type SchemeSnapshot = Omit<CalculatorStorageSnapshot, 'draft' | 'draftRevision'> & { draftRevision?: number }

function packExpectedVersions(
  snapshot: SchemeSnapshot,
  explicit: ExpectedStorageVersions | undefined,
  checksDraft: boolean,
): ExpectedStorageVersions {
  const expected: ExpectedStorageVersions = { ...explicit }
  if (expected.storeRevision == null) expected.storeRevision = snapshot.storeRevision
  if (!checksDraft) delete expected.draftRevision
  if (checksDraft && expected.draftRevision == null) {
    expected.draftRevision = snapshot.draftRevision
  }
  return expected
}

export interface DamageCalcHistoryStorageImportOptions extends ImportDamageCalcHistoryOptions {
  /** 预览与提交均执行同一纯转换。 */
  transformBatch?: (changes: CalculatorV4BatchCommitInput) => CalculatorV4BatchCommitInput
  /** 测试或隔离环境用的独立存储；缺省用共享实例 */
  storage?: CalculatorStorage
  /** 页面冲突后按用户看到的版本明确重试 */
  expected?: ExpectedStorageVersions
}

export interface DamageCalcHistoryIndexedDbImportResult extends DamageCalcHistoryImportResult {
  /** 事务提交时的草稿版本，不把提交之后其他标签的写入当作本页已知版本。 */
  committedDraftRevision?: number
  /** 目录版本来自事务本身，而不是随后重读得到的新版本。 */
  committedStoreRevision?: number
  previousStoreRevision?: number
}

export function importedSchemeKey(sourceKey: string, entry: Pick<DamageCalcHistoryEntry, 'folder' | 'name'>): string {
  const path = schemeKeyToPath(sourceKey)
  return schemeKey(normFolder(entry.folder || parentFolder(path)), entry.name || baseName(path))
}

function prepareImportPack(
  data: DamageCalcHistoryExport,
  mode: SchemePackImportMode,
  presetSkills: Skill[],
  publish = false,
): ParsedImportPack | { error: DamageCalcHistoryImportResult } {
  const schemes: Record<string, DamageCalcHistoryEntry> = Object.create(null)
  const packagePaths = new Set<string>()
  const errors: string[] = []
  for (const [sourceKey, raw] of Object.entries(data.schemes)) {
    try {
      const issue = schemeStructureIssue(raw)
      if (issue) throw new Error(issue)
      const reason = schemeQuarantineReason(raw)
      if (reason) throw new Error(schemeQuarantineReasonLabel(reason))
      const report = inspectLocalScheme(raw, presetSkills, { publish })
      if (report.blockingReason) throw new Error(report.blockingReason)
      const entry = sanitizeSchemeEntry(report.entry)
      if (!(entry.name || baseName(schemeKeyToPath(sourceKey))).trim()) throw new Error('方案名称为空')
      const key = importedSchemeKey(sourceKey, entry)
      if (mode === 'replace' && packagePaths.has(key)) throw new Error('原始路径冲突')
      packagePaths.add(key)
      schemes[sourceKey] = entry
    } catch (error) {
      errors.push(sourceKey + ' ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  if (errors.length) return { error: emptyImportResult(errors, mode) }
  return { schemes, dirs: { ...data.dirs }, currentId: data.currentId }
}

export async function exportQuarantinedScheme(
  id: string,
  storage: CalculatorStorage = getDefaultCalculatorStorage(),
): Promise<string | null> {
  const record = await storage.readQuarantineRecord(id)
  if (!record) return null
  return JSON.stringify({
    type: 'zzz-hp-scheme-recovery',
    version: 1,
    exportedAt: Date.now(),
    entries: [record],
  }, null, 2)
}

export interface SchemeImportPreview {
  expected: ExpectedStorageVersions
  notices: string[]
  errors: string[]
}

/** 预览与提交共用逐份解析和批量准备。只在落盘边界返回预览，确认时重查目录版本。 */
export async function previewSchemeImport(json: string, options: DamageCalcHistoryStorageImportOptions = {}): Promise<SchemeImportPreview> {
  const preview: SchemeImportPreview = { expected: {}, notices: [], errors: [] }
  const result = await runSchemeImport(json, options, preview)
  preview.errors = result.errors
  if (result.isolationWarning) preview.notices.push(result.isolationWarning)
  preview.notices.push(...result.isolatedFlowWarnings ?? [])
  return preview
}

export function importDamageCalcHistoryIntoStorage(json: string, options: DamageCalcHistoryStorageImportOptions = {}) {
  return runSchemeImport(json, options)
}

async function runSchemeImport(
  json: string,
  options: DamageCalcHistoryStorageImportOptions,
  preview?: SchemeImportPreview,
): Promise<DamageCalcHistoryIndexedDbImportResult> {
  const mode: SchemePackImportMode = options.mode === 'merge' ? 'merge' : 'replace'
  let root: unknown
  try { root = JSON.parse(json) } catch { return emptyImportResult(['JSON 解析失败，请检查文件格式'], mode) }
  const issue = schemePackFormatError(root)
  if (issue) return emptyImportResult([issue], mode)
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const checksDraft = mode === 'replace' || !!options.transformBatch
  const snapshot = await storage.readSchemeSnapshot({ checkRevision: checksDraft })
  const presetSkills = options.presetSkills ?? storage.presetSkillsForExport()
  if ((preview || options.expected?.presetSnapshot !== undefined) && options.expected) {
    const seen = options.expected
    if (seen.storeRevision != null && seen.storeRevision !== snapshot.storeRevision)
      return emptyImportResult(['方案目录已变化，请刷新并核对后再导入'], mode)
    if (checksDraft && seen.draftRevision != null && seen.draftRevision !== snapshot.draftRevision)
      return emptyImportResult(['本机草稿已变化，请刷新并核对后再覆盖'], mode)
  }
  if (preview || options.expected?.presetSnapshot !== undefined) {
    const presetSnapshot = JSON.stringify(presetSkills)
    if (preview) preview.expected = { ...packExpectedVersions(snapshot, undefined, checksDraft), presetSnapshot }
    else if (options.expected?.presetSnapshot !== presetSnapshot) {
      return emptyImportResult(['招式目录已变化，请刷新后重新选择文件核对'], mode)
    }
  }
  const parsed = prepareImportPack(root as DamageCalcHistoryExport, mode, presetSkills)
  if ('error' in parsed) return parsed.error
  if (mode === 'merge') {
    const prepared = prepareIncomingMerge(parsed, snapshot, options.transformBatch ? 'upgrade' : 'file')
    if (snapshot.isolationWarning) prepared.report.isolationWarning = snapshot.isolationWarning
    const batch = buildMergedV4BatchInput(prepared)
    const changes = options.transformBatch?.(batch) ?? batch
    if (preview) return prepared.report
    const previousStoreRevision = snapshot.storeRevision
    const committedStoreRevision = options.transformBatch || v4BatchHasMutations(changes)
      ? (await storage.commitSchemeIdentityBatchV4({
        ...changes,
        presetSkills: options.presetSkills,
        expected: packExpectedVersions(snapshot, options.expected, checksDraft),
      })).storeRevision
      : previousStoreRevision
    return { ...prepared.report, previousStoreRevision, committedStoreRevision }
  }

  const next = createEmptyStore()
  for (const d of Object.keys(parsed.dirs)) next.dirs[normFolder(d)] = parsed.dirs[d]!
  const ingested = ingestSchemes(next, parsed.schemes)
  // 非空文件全部被跳过时，绝不能把失败误当作用户主动导入空库。
  if (Object.keys(parsed.schemes).length > 0 && ingested.added === 0) {
    return emptyImportResult(['文件中没有可用方案，未改动本机数据'], mode)
  }
  const prepared = prepareReplacedStore({ store: next, requestedId: parsed.currentId })
  // 事务要求目录真实存在，补齐路径已声明的祖先目录。
  const dirs = prepared.store.dirs
  const addAncestors = (path: string, createdAt: number) => {
    for (let directory = normFolder(path); directory; directory = parentFolder(directory)) {
      if (!Object.hasOwn(dirs, directory)) dirs[directory] = { createdAt, order: 0 }
    }
  }
  for (const [path, meta] of Object.entries(dirs)) addAncestors(path, meta.createdAt)
  for (const entry of Object.values(prepared.store.schemes)) addAncestors(entry.folder, entry.savedAt)
  const changes: CalculatorV4BatchCommitInput = {
    createSchemes: Object.values(prepared.store.schemes).map((entry) => ({
      clientKey: entry.id,
      entry,
    })),
    deleteSchemes: Object.keys(snapshot.store.schemes).map((schemeId) => ({ schemeId })),
    directories: {
      put: Object.entries(prepared.store.dirs).map(([path, meta]) => ({
        path: normFolder(path),
        createdAt: meta.createdAt,
        order: meta.order,
      })),
      delete: Object.keys(snapshot.store.dirs)
        .map((path) => normFolder(path))
        .filter((path) => path !== '')
        .map((path) => ({ path })),
    },
    ...(prepared.loadedId
      ? { currentSchemeClientKey: prepared.loadedId }
      : { currentSchemeId: null }),
  }
  const transformed = options.transformBatch?.(changes) ?? changes
  if (preview) return prepared.report
  const committed = await storage.commitSchemeIdentityBatchV4({
    ...transformed,
    presetSkills: options.presetSkills,
    expected: packExpectedVersions(snapshot, options.expected, true),
  })
  const report: DamageCalcHistoryImportResult = {
    ...prepared.report,
    added: ingested.added,
    skipped: ingested.skipped,
    loadedId: committed.currentSchemeId ?? '',
  }
  return {
    ...report,
    committedDraftRevision: committed.draftRevision,
    committedStoreRevision: committed.storeRevision,
  }
}

async function useSharedSchemeIntoStorageV4(input: {
  preset: SharedSchemePackInput
  pack: ParsedImportPack
  storage: CalculatorStorage
  snapshot: SchemeSnapshot
  options: DamageCalcHistorySharedSchemeOptions
}): Promise<DamageCalcHistorySharedSchemeResult> {
  const { preset, pack, storage, snapshot, options } = input
  const prepared = prepareIncomingMerge(pack, snapshot, { presetId: preset.id })
  const incomingKey = Object.keys(pack.schemes)[0]
  const match = incomingKey === undefined ? undefined : prepared.matchesByIncomingKey.get(incomingKey)
  const addedMatch = match?.kind === 'added' ? match : undefined
  const identical = match?.kind === 'identical'
    ? match.entries.filter(row => row.id)
    : []
  const existingPick = identical[0]
  const addedCreate = addedMatch
    ? prepared.createdSchemes.find((item) => item.clientKey === addedMatch.clientKey)
    : undefined
  if (!addedCreate && !existingPick) {
    return { ...emptyImportResult(['未找到可加载的共用方案，未改动本机数据'], 'merge'), reusedExisting: false }
  }
  if (addedCreate) {
    addedCreate.entry = { ...addedCreate.entry, origin: 'preset', sharedPresetId: preset.id }
  }
  const changes = buildMergedV4BatchInput(prepared)
  if (addedCreate) {
    changes.currentSchemeClientKey = addedCreate.clientKey
  } else if (existingPick) {
    changes.currentSchemeId = existingPick.id
  }
  const committed = await storage.commitSchemeIdentityBatchV4({
    ...changes,
    presetSkills: options.presetSkills,
    expected: packExpectedVersions(snapshot, options.expected, true),
  })
  const created = addedCreate
    ? committed.created.find((item) => item.clientKey === addedCreate.clientKey)
    : undefined
  const pickedId = created?.entry.id ?? existingPick?.id
  if (!pickedId) {
    return { ...emptyImportResult(['未找到可加载的共用方案，未改动本机数据'], 'merge'), reusedExisting: false }
  }
  return {
    ...prepared.report,
    committedDraftRevision: committed.draftRevision,
    committedStoreRevision: committed.storeRevision,
    loadedId: pickedId,
    reusedExisting: !addedCreate,
  }
}

export interface DamageCalcHistorySharedSchemeOptions {
  storage?: CalculatorStorage
  presetSkills?: Skill[]
  /** 页面冲突后按用户看到的版本明确重试 */
  expected?: ExpectedStorageVersions
}

export interface DamageCalcHistorySharedSchemeResult extends DamageCalcHistoryIndexedDbImportResult {
  /** true = 复用了本机已有方案，没有新增副本 */
  reusedExisting: boolean
}

/**
 * 公开预设只能加载合并阶段实际新增或内容匹配的记录。
 * 重复使用时优先复用内容相同的本预设副本；其次复用同名同内容方案。
 */
export async function useSharedSchemeIntoStorage(
  preset: SharedSchemePackInput,
  options: DamageCalcHistorySharedSchemeOptions = {},
): Promise<DamageCalcHistorySharedSchemeResult> {
  let data: DamageCalcHistoryExport
  try {
    // 共用方案来自 Vue 响应式列表，先去掉嵌套代理，避免写入 IndexedDB 失败。
    data = JSON.parse(JSON.stringify(buildSharedSchemePack(preset)))
  } catch (error) {
    return { ...emptyImportResult([error instanceof Error ? error.message : String(error)], 'merge'), reusedExisting: false }
  }
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const pack = prepareImportPack(data, 'merge', options.presetSkills ?? storage.presetSkillsForExport(), true)
  if ('error' in pack) return { ...pack.error, reusedExisting: false }
  const snapshot = await storage.readSchemeSnapshot({ checkRevision: true })
  return useSharedSchemeIntoStorageV4({ preset, pack, storage, snapshot, options })
}
