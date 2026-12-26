import { buildSkillDirectory, definitionId, inspectSchemeFlows, reservedSkillReferences } from '@shared/skillFlowArchive.js'
import { selectionStructureIssue, presetDefinitionIssue, privateSkillOwnerIssue, schemePresetIndex, inspectSchemeDefinitions, inspectSchemePack, schemeVersionIssue } from '@shared/schemeValidation.js'
import { inspectStoredFlows, normalizeStoredFlows } from './skillFlowVariants'
import { projectLocalSchemesForExchange } from './calculatorSchemeExchangeProjection'
import {
  CustomSkillValidationError,
  formatCustomSkillValidationIssues,
  parseCustomSkillList,
  normalizeCustomSkillBatchForWrite,
} from '@/utils/skillLibrary'
import type { CharacterAttrKey, Skill, SkillGroup } from '@/types/calculator'
import type {
  AgentPanelProvenance,
  AgentPanelSources,
  DamageCalcHistoryEntry,
  DamageCalcHistoryExport,
  DamageCalcHistoryImportResult,
  DamageCalcSchemePanelSnapshot,
  DamageCalcWorkingDraft,
  SchemeFolderMeta,
  SchemePackImportMode,
  SchemeStore,
} from '@/types/damageCalcHistory'
import {
  countUnboundPreparations,
  groupsForCustomStore,
  mergeCustomGroups,
  mergeCustomSkills,
  parseSkillGroupList,
  rewriteScheme,
  schemeContentFingerprint,
  skillFingerprint,
  uniqueSchemeName,
} from '@/utils/schemePack'
import { containsRetiredSkillData, RETIRED_SKILL_DATA_MESSAGE, stripInertRetiredSkillFields } from '@/utils/retiredSkillFormat'
import {
  getDefaultCalculatorStorage,
  type CalculatorStorage,
  type CalculatorStorageSnapshot,
  type CalculatorV4BatchCommitInput,
  type CalculatorV4BatchCreateSchemeInput,
  type ExpectedStorageVersions,
} from '@/utils/calculatorStorage'
import {
  isSchemeRecord,
  makeQuarantineRecord,
  schemeQuarantineReason,
  schemeQuarantineReasonLabel,
  type SchemeQuarantineReason,
  type SchemeQuarantineRecord,
} from '@/utils/schemeQuarantine'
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
  const { baseDamageSource: _ignored, externalPanel, ...rest } = ps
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
    const { affixCounts: _counts, affixDriveDiscMainStats: _mains, ...rest } = slot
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
    customGroupCount: 0,
    renamed: 0,
    remappedSkills: 0,
    remappedGroups: 0,
    missingSkillCount: 0,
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
    for (const [index, items] of (entry.preparation ?? []).entries()) {
      for (const item of items) if (item.unboundReason) {
        warnings.push(`方案「${entry.name}」槽位 ${index+1} 的备用项 ${item.id} 未绑定，须重选。${item.unboundReason}`)
      }
    }
    for (const variant of entry.flowVariants?.variants ?? []) {
      if (variant.kind !== 'isolated') continue
      const reason = variant.reason || '原因未知，请导出原文核对'
      warnings.push(`方案「${schemePath(entry.folder, entry.name)}」的流程「${variant.name}」已隔离。${reason}`)
    }
  }
  return warnings
}

type CustomSkillList = Skill[]

interface ReplacedStorePreparationInput {
  store: SchemeStore
  incomingSkills: Skill[]
  requestedId: string | null | undefined
  incomingGroups: SkillGroup[]
  hasGroups: boolean
  presetGroupIds: Set<string>
  /** 本机现有技能组；覆盖包不带 skillGroups 时沿用这份 */
  readLocalGroups: () => SkillGroup[]
}

interface ReplacedStorePreparation {
  store: SchemeStore
  skills: CustomSkillList
  groups: SkillGroup[]
  /** 是否用包里的 skillGroups 替换本机组（旧包缺该字段时保留本机组） */
  replaceGroups: boolean
  loadedId: string
  report: DamageCalcHistoryImportResult
}

/**
 * 覆盖导入的纯准备过程：只校验、归一化并算出最终方案库、招式与组，不写任何存储。
 * 旧同步入口与 IndexedDB 异步入口共用，报告口径完全一致。
 */
function prepareReplacedStore(
  input: ReplacedStorePreparationInput,
): ReplacedStorePreparation | { error: DamageCalcHistoryImportResult } {
  // 先校验完整自建招式批次，任何写入（方案、组、草稿、招式）都在校验通过之后。
  let skills: CustomSkillList
  try {
    skills = normalizeCustomSkillBatchForWrite(input.incomingSkills)
  } catch (error) {
    if (error instanceof CustomSkillValidationError) {
      return {
        error: emptyImportResult([
          `自建招式数据无法写入（${formatCustomSkillValidationIssues(error.issues)}），未改动本机数据`,
        ]),
      }
    }
    throw error
  }
  const groups = input.hasGroups
    ? groupsForCustomStore(input.incomingGroups, input.presetGroupIds)
    : input.readLocalGroups()
  const ownerIssue = privateSkillOwnerIssue(skills, groups, input.presetGroupIds)
  if (ownerIssue) return { error: emptyImportResult([ownerIssue], 'replace') }
  const store = input.store
  ensureOrders(store)
  store.version = SCHEME_STORE_VERSION
  const report: DamageCalcHistoryImportResult = {
    added: Object.keys(store.schemes).length,
    skipped: 0,
    errors: [],
    customSkillCount: skills.length,
    customGroupCount: groups.length,
    renamed: 0,
    remappedSkills: 0,
    remappedGroups: 0,
    missingSkillCount: countUnboundPreparations(Object.values(store.schemes)),
    pendingSkillTargetCount: countPendingSchemeSkillTargets(store.schemes) || undefined,
    mode: 'replace',
    loadedId: resolveImportedLoadedId(store, input.requestedId),
  }
  const warnings = isolatedFlowWarnings(Object.values(store.schemes))
  if (warnings.length) report.isolatedFlowWarnings = warnings
  return { store, skills, groups, replaceGroups: input.hasGroups, loadedId: report.loadedId, report }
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
  customSkills: CustomSkillList
  customGroups: SkillGroup[]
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
  const directory = buildSkillDirectory(input.presetSkills ?? [], input.customSkills)
  const warnings: string[] = []
  for (const [key, entry] of Object.entries(schemes)) {
    const stored = inspectStoredFlows(entry)
    const report = inspectSchemeFlows(stored, directory)
    // 导出保留无法计算的原文，不能因为本机缺少依赖而跳过整套。
    schemes[key] = report.blockingReason ? stored : report.entry
    const reason = report.blockingReason || report.reason
    if (reason) warnings.push(reason)
    warnings.push(...report.notices)
  }
  const dirs = selectedIds.size > 0 ? pruneDirsForSchemes(store.dirs, schemes) : store.dirs
  const skillGroups = input.customGroups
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
    customSkills: input.customSkills,
    skillGroups,
    warnings,
  }
}

export interface ExportDamageCalcHistoryStorageOptions extends ExportDamageCalcHistoryOptions {
  storage?: CalculatorStorage
}

/**
 * IndexedDB 导出入口：`readFullSnapshot()` 同一只读事务读出方案库、当前方案、
 * 自建招式与组，输出与原方案包同口径。
 */
export async function exportDamageCalcHistoryFromStorage(
  options: ExportDamageCalcHistoryStorageOptions = {},
): Promise<string> {
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const snapshot = await storage.readFullSnapshot()
  const payload = buildDamageCalcHistoryPack({
    store: snapshot.store,
    currentSchemeId: snapshot.currentSchemeId,
    presetSkills: storage.presetSkillsForExport(snapshot.customCatalogRevision),
    customSkills: snapshot.customSkills,
    customGroups: snapshot.customGroups,
    schemeIds: options.schemeIds,
  })
  return JSON.stringify(stripInertRetiredSkillFields(payload), null, 2)
}

export interface ImportDamageCalcHistoryOptions {
  mode?: SchemePackImportMode
  presetSkills?: Skill[]
  presetGroups?: SkillGroup[]
}

function readImportedSkills(
  raw: unknown,
): { skills: Skill[] } | { error: string } {
  let parsed: ReturnType<typeof parseCustomSkillList>
  try {
    parsed = parseCustomSkillList(raw)
  } catch (error) {
    if (error instanceof CustomSkillValidationError) {
      return {
        error: `自建招式数据无效（${formatCustomSkillValidationIssues(error.issues)}），未改动本机数据`,
      }
    }
    throw error
  }
  if (parsed == null) return { error: '自建招式数据格式错误，未改动本机数据' }
  return { skills: parsed }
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

interface MergedPackPreparationInput {
  localStore: SchemeStore
  currentSchemeId: string | null
  incomingGroups: SkillGroup[]
  incomingSchemes: Record<string, DamageCalcHistoryEntry>
  incomingDirs: Record<string, SchemeFolderMeta>
  presetGroupIds: Set<string>
  skillMerge: ReturnType<typeof mergeCustomSkills>
  localGroups: SkillGroup[]
}

interface MergedCatalogPreparation {
  skills: CustomSkillList
  groups: SkillGroup[]
  cleanedSchemes: Record<string, DamageCalcHistoryEntry>
  skillAdded: number
  groupAdded: number
  skillIdMap: Record<string, string>
  remappedSkills: number
  remappedGroups: number
}

/** 合并导入的自建招式/组与条目清洗：统一 IndexedDB 导入准备。 */
function prepareMergedCatalog(
  input: MergedPackPreparationInput,
): MergedCatalogPreparation | { error: DamageCalcHistoryImportResult } {
  const { skillMerge } = input
  const groupMerge = mergeCustomGroups({
    local: input.localGroups,
    incoming: input.incomingGroups,
    skillIdMap: skillMerge.idMap,
    presetIds: input.presetGroupIds,
  })
  for (const owner of skillMerge.privateGroupIds) {
    if (groupMerge.idMap[owner] && groupMerge.idMap[owner] !== owner) {
      return { error: emptyImportResult(['私有招式所属技能组 ' + owner + ' 存在编号冲突，请核对组和成员，未改动本机数据'], 'merge') }
    }
  }
  // 写入前校验合并后的完整自建招式批次与本机输入；非法批次不写方案、组或招式。
  let skills: CustomSkillList
  try {
    skills = normalizeCustomSkillBatchForWrite(skillMerge.skills)
  } catch (error) {
    if (error instanceof CustomSkillValidationError) {
      return {
        error: emptyImportResult([
          `自建招式数据无法写入（${formatCustomSkillValidationIssues(error.issues)}），未改动本机数据`,
        ], 'merge'),
      }
    }
    throw error
  }
  const ownerIssue = privateSkillOwnerIssue(skills, groupMerge.groups, input.presetGroupIds)
  if (ownerIssue) return { error: emptyImportResult([ownerIssue], 'merge') }
  const cleanedSchemes: Record<string, DamageCalcHistoryEntry> = {}
  for (const [key, entry] of Object.entries(input.incomingSchemes)) {
    if (!entry || typeof entry !== 'object') {
      cleanedSchemes[key] = entry
      continue
    }
    cleanedSchemes[key] = sanitizeSchemeEntry(entry)
  }
  return {
    skills,
    groups: groupMerge.groups,
    cleanedSchemes,
    skillAdded: skillMerge.added,
    groupAdded: groupMerge.added,
    skillIdMap: skillMerge.idMap,
    remappedSkills: skillMerge.remapped,
    remappedGroups: groupMerge.remapped,
  }
}

type SchemeMergeMatchV4 =
  | { kind: 'added'; clientKey: string }
  | { kind: 'identical'; entries: DamageCalcHistoryEntry[] }

interface MergedPackPreparationV4 {
  createdSchemes: CalculatorV4BatchCreateSchemeInput[]
  directoryPuts: { path: string; createdAt: number; order: number }[]
  skills: CustomSkillList
  groups: SkillGroup[]
  report: DamageCalcHistoryImportResult
  matchesByIncomingKey: Map<string, SchemeMergeMatchV4>
}

/**
 * v4 合并准备：外来条目只按目录/内容匹配本机现有方案，外来 ID 不参与主键或覆盖判断。
 * 新条目仅生成待新增记录（id 由事务内随机分配），目录与依赖按既有重映射规则准备。
 */
function prepareMergedPackV4(
  input: MergedPackPreparationInput,
): MergedPackPreparationV4 | { error: DamageCalcHistoryImportResult } {
  const catalog = prepareMergedCatalog(input)
  if ('error' in catalog) return catalog
  const directoryPuts: MergedPackPreparationV4['directoryPuts'] = []
  const knownDirs = new Set(Object.keys(input.localStore.dirs).map((path) => normFolder(path)))
  const declaredDirs = new Map(Object.entries(input.incomingDirs).map(([path, meta]) => [normFolder(path), meta]))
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
  for (const [rawPath, meta] of Object.entries(input.incomingDirs)) {
    const folder = normFolder(rawPath)
    if (!folder) continue
    ensureDirectory(folder, 0, meta)
  }
  const localSchemes = input.localStore.schemes
  const namesByFolder = new Map<string, Set<string>>()
  const namesIn = (folder: string): Set<string> => {
    let set = namesByFolder.get(folder)
    if (!set) {
      set = new Set(
        Object.values(localSchemes)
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
  let skippedInvalid = 0
  const createdSchemes: CalculatorV4BatchCreateSchemeInput[] = []
  const plannedSchemes: Record<string, DamageCalcHistoryEntry> = {}
  const matchesByIncomingKey = new Map<string, SchemeMergeMatchV4>()
  for (const [rawKey, raw] of Object.entries(catalog.cleanedSchemes)) {
    if (!raw || typeof raw !== 'object') {
      skippedInvalid++
      continue
    }
    const rewritten = rewriteScheme(raw, catalog.skillIdMap)
    const path = schemeKeyToPath(rawKey)
    const folder = normFolder(rewritten.folder || parentFolder(path))
    let name = (rewritten.name || baseName(path)).trim()
    if (!name) {
      skippedInvalid++
      continue
    }
    const incomingFp = schemeContentFingerprint({ ...rewritten, folder })
    const identicalEntries = [...Object.values(localSchemes), ...Object.values(plannedSchemes)]
      .filter((item) => normFolder(item.folder || '') === folder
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
      name = uniqueSchemeName(names, name)
      renamed++
    }
    const clientKey = `incoming:${rawKey}`
    const entry: DamageCalcHistoryEntry = {
      ...rewritten,
      id: '',
      folder,
      name,
      order: typeof rewritten.order === 'number' ? rewritten.order : 0,
    }
    names.add(name)
    ensureDirectory(folder, entry.savedAt)
    createdSchemes.push({ clientKey, entry })
    plannedSchemes[clientKey] = entry
    matchesByIncomingKey.set(rawKey, { kind: 'added', clientKey })
    added++
  }
  const report: DamageCalcHistoryImportResult = {
    added,
    skipped: skippedIdentical + skippedInvalid,
    errors: [],
    customSkillCount: catalog.skillAdded,
    customGroupCount: catalog.groupAdded,
    renamed,
    remappedSkills: catalog.remappedSkills,
    remappedGroups: catalog.remappedGroups,
    missingSkillCount: 0,
    pendingSkillTargetCount: countPendingSchemeSkillTargets(catalog.cleanedSchemes) || undefined,
    mode: 'merge',
    loadedId: input.currentSchemeId ?? '',
  }
  report.missingSkillCount = countUnboundPreparations(createdSchemes.map(item => item.entry))
  const warnings = isolatedFlowWarnings(createdSchemes.map(item => item.entry))
  if (warnings.length) report.isolatedFlowWarnings = warnings
  return {
    createdSchemes,
    directoryPuts,
    skills: catalog.skills,
    groups: catalog.groups,
    report,
    matchesByIncomingKey,
  }
}
/** v4 合并的批量事务输入：只新增本机新记录，不按外来 ID 修改或覆盖本机方案。 */
function buildMergedV4BatchInput(
  prepared: MergedPackPreparationV4,
  before: CalculatorStorageSnapshot,
  quarantine: SchemeQuarantineRecord[],
): CalculatorV4BatchCommitInput {
  return {
    createSchemes: prepared.createdSchemes,
    directories: { put: prepared.directoryPuts },
    customSkills: customCatalogChangeSet(before.customSkills, prepared.skills),
    customGroups: customCatalogChangeSet(before.customGroups, prepared.groups),
    quarantine,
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
    changes.draft !== undefined ||
    changes.currentSchemeId !== undefined ||
    changes.currentSchemeClientKey !== undefined ||
    (changes.customSkills?.put?.length ?? 0) > 0 ||
    (changes.customSkills?.delete?.length ?? 0) > 0 ||
    (changes.customGroups?.put?.length ?? 0) > 0 ||
    (changes.customGroups?.delete?.length ?? 0) > 0,
  )
}

interface ParsedImportPack {
  incomingSkills: Skill[]
  presetSkills: Skill[]
  incomingGroups: SkillGroup[]
  schemes: Record<string, DamageCalcHistoryEntry>
  dirs: Record<string, SchemeFolderMeta>
  hasGroups: boolean
  currentId: string | null | undefined
  /** 原文件提交的条目数；null 表示没有有效的方案列表声明。 */
  sourceSchemeCount: number | null
}

type CustomRecord = { id: string }

/** 自建招式/组的差异：只提交真正新增或变化的记录，并删除已移除的 ID */
function customCatalogChangeSet<T extends CustomRecord>(
  before: T[],
  after: T[],
): { put: T[]; delete: string[] } {
  const afterIds = new Set(after.map((item) => item.id))
  const beforeById = new Map(before.map((item) => [item.id, JSON.stringify(item)]))
  return {
    put: after.filter((item) => beforeById.get(item.id) !== JSON.stringify(item)),
    delete: before.filter((item) => !afterIds.has(item.id)).map((item) => item.id),
  }
}

function packExpectedVersions(
  snapshot: CalculatorStorageSnapshot,
  explicit: ExpectedStorageVersions | undefined,
  mode: SchemePackImportMode,
): ExpectedStorageVersions {
  const expected: ExpectedStorageVersions = { customCatalogRevision: snapshot.customCatalogRevision, ...explicit }
  if (expected.storeRevision == null) expected.storeRevision = snapshot.storeRevision
  if (mode === 'replace' && expected.draftRevision == null) {
    expected.draftRevision = snapshot.draftRevision
  }
  return expected
}

export interface DamageCalcHistoryStorageImportOptions extends ImportDamageCalcHistoryOptions {
  /** 升级草稿与普通方案同时分配招式编号，之后才判断是否需要单独恢复。 */
  recovery?: { key: string; matches: (map: Record<string, string>) => boolean }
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

interface RejectedImportScheme {
  detail?: string
  sourceKey: string
  raw: unknown
  reason: SchemeQuarantineReason
}

/** 包级错误不写入；可识别的坏正文原样留存，不把整包清洗后的数据当作原始记录。 */
export function importedSchemeKey(sourceKey: string, entry: Pick<DamageCalcHistoryEntry, 'folder' | 'name'>): string {
  const path = schemeKeyToPath(sourceKey)
  return schemeKey(normFolder(entry.folder || parentFolder(path)), entry.name || baseName(path))
}

function inspectImportDocument(root: unknown) {
  const original = isSchemeRecord(root) ? root : {}
  return { original, definitions: inspectSchemePack(original) }
}

function prepareImportPack(
  { original, definitions }: ReturnType<typeof inspectImportDocument>,
  mode: SchemePackImportMode,
  snapshot: CalculatorStorageSnapshot,
  { presetGroups = [], presetSkills = [] }: ImportDamageCalcHistoryOptions,
): (ParsedImportPack & { rejected: RejectedImportScheme[]; original: Record<string, unknown>
  skillMerge?: ReturnType<typeof mergeCustomSkills> }) |
  { error: DamageCalcHistoryImportResult } {
  const presets = schemePresetIndex(presetSkills, presetGroups)
  const formatError = definitions.issue || definitions.skillConflict || presetDefinitionIssue(definitions, presets)
    || (mode === 'merge' && presetDefinitionIssue({ customSkills: snapshot.customSkills, skillGroups: snapshot.customGroups }, presets))
    || (mode === 'merge' && privateSkillOwnerIssue(snapshot.customSkills, snapshot.customGroups, presets.groups))
  if (formatError) return { error: emptyImportResult([formatError + '，未改动本机数据'], mode) }
  const rejected: RejectedImportScheme[] = []
  const supplied = parseSkillGroupList(definitions.skillGroups)
  if (!supplied) return { error: emptyImportResult(['技能组数据格式错误，未改动本机数据'], mode) }
  const incoming = readImportedSkills(definitions.customSkills)
  if ('error' in incoming) return { error: emptyImportResult([incoming.error], mode) }
  const ownerIssue = privateSkillOwnerIssue(incoming.skills, supplied, presets.groups)
  if (ownerIssue) return { error: emptyImportResult([ownerIssue], mode) }
  const directory = buildSkillDirectory(presetSkills, incoming.skills)
  const entries = Object.entries(original.schemes as Record<string, unknown>)
  const schemes: Record<string, DamageCalcHistoryEntry> = Object.create(null)
  const packagePaths = new Set<string>()
  for (const [sourceKey, raw] of entries) {
    const reason = schemeQuarantineReason(raw)
    if (reason) {
      const detail = isSchemeRecord(raw) ? selectionStructureIssue(raw) : ''
      rejected.push({ sourceKey, raw, reason, detail })
      continue
    }
    const report = inspectSchemeFlows(raw, directory)
    if (report.blockingReason) {
      rejected.push({ sourceKey, raw, reason: 'invalid-flow', detail: report.blockingReason })
      continue
    }
    const entry = sanitizeSchemeEntry(report.entry as DamageCalcHistoryEntry)
    const key = importedSchemeKey(sourceKey, entry)
    if (mode === 'replace' && packagePaths.has(key)) {
      rejected.push({ sourceKey, raw, reason: 'duplicate-path' })
      continue
    }
    packagePaths.add(key)
    schemes[sourceKey] = entry
  }
  if (!Object.keys(schemes).length && rejected.some(row => row.detail)) {
    return { error: emptyImportResult(rejected.map(row =>
      row.sourceKey + ' ' + (row.detail || schemeQuarantineReasonLabel(row.reason))), mode) }
  }
  const skillMerge = mode === 'merge' ? mergeCustomSkills(snapshot.customSkills, incoming.skills, presets.skills,
    reservedSkillReferences(Object.values(schemes))) : undefined
  const data = original as unknown as DamageCalcHistoryExport
  return { schemes, incomingGroups: supplied, dirs: { ...data.dirs }, currentId: data.currentId,
    hasGroups: data.skillGroups !== undefined, sourceSchemeCount: entries.length, rejected, original,
    incomingSkills: incoming.skills, skillMerge, presetSkills }
}

function importPresetGroupIds({ presetGroups = [] }: ImportDamageCalcHistoryOptions) {
  return new Set(presetGroups.map(group => definitionId(group.id)).filter(Boolean))
}

function verifyMappedDependencies(entry: DamageCalcHistoryEntry, directory: ReturnType<typeof buildSkillDirectory>) {
  const checked = inspectSchemeFlows(entry, directory)
  if (checked.blockingReason) return checked.blockingReason
  if (checked.targetNotices.length) return checked.targetNotices.join('；')
  // 原来已隔离的套或未绑定的备用项不参与改号后的依赖核验。
  for (const [index, report] of checked.reports.entries()) {
    if (entry.flowVariants?.variants[index]?.kind === 'isolated') continue
    if (report.reason) return report.reason
  }
  for (const ref of checked.spare) {
    if (!ref.item.unboundReason) return ref.where + ' ' + ref.reason
  }
  return ''
}

function prepareIncomingMerge(pack: ParsedImportPack, skillMerge: ReturnType<typeof mergeCustomSkills>,
  snapshot: CalculatorStorageSnapshot, presetGroupIds: Set<string>) {
  const result = prepareMergedPackV4({
    localStore: snapshot.store,
    currentSchemeId: snapshot.currentSchemeId,
    incomingGroups: pack.incomingGroups,
    incomingSchemes: pack.schemes,
    incomingDirs: pack.dirs,
    presetGroupIds, skillMerge,
    localGroups: snapshot.customGroups,
  })
  if ('error' in result) return result
  const destination = buildSkillDirectory(pack.presetSkills, result.skills)
  const byId = new Map(result.skills.map(skill => [skill.id, skill]))
  for (const skill of pack.incomingSkills) {
    const mapped = byId.get(skillMerge.idMap[skill.id]!)
    if (!mapped || skillFingerprint(mapped) !== skillFingerprint(skill))
      return { error: emptyImportResult(['换号后自建招式定义不一致 ' + skill.id], 'merge') }
  }
  for (const { entry } of result.createdSchemes) {
    const problem = verifyMappedDependencies(entry, destination)
    if (problem) return { error: emptyImportResult([problem], 'merge') }
  }
  return result
}

function quarantineRecordsForImport(
  parsed: { rejected: RejectedImportScheme[]; original: Record<string, unknown> },
): SchemeQuarantineRecord[] {
  const { customSkills, skillGroups } = parsed.original
  const batch = createHistoryEntryId()
  return parsed.rejected.map(({ sourceKey, raw, reason, detail }, i) => makeQuarantineRecord({
    id: `import:${batch}:${i}`, sourceKey, source: 'import', raw, reason, detail, customSkills, skillGroups,
  }))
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

/** IndexedDB 合并/覆盖导入入口：隔离记录和正常变更一起提交，事务失败原样抛给 UI */
export interface SchemeImportPreview {
  recoverySkipped?: boolean
  expected: ExpectedStorageVersions
  notices: string[]
  errors: string[]
}

/** 预览与提交共用解析和换号。只在落盘边界返回预览，确认时重查目录版本。 */
export async function previewSchemeImport(json: string, options: DamageCalcHistoryStorageImportOptions = {}): Promise<SchemeImportPreview> {
  const preview: SchemeImportPreview = { expected: {}, notices: [], errors: [] }
  const result = await runSchemeImport(json, options, preview)
  preview.errors = result.errors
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
  const presetGroupIds = importPresetGroupIds(options)
  let root: unknown
  try { root = JSON.parse(json) } catch { return emptyImportResult(['JSON 解析失败，请检查文件格式'], mode) }
  const document = inspectImportDocument(root)
  if (document.definitions.issue) return emptyImportResult([document.definitions.issue], mode)
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const snapshot = await storage.readFullSnapshot()
  if (options.recovery && options.expected?.draftRevision !== snapshot.draftRevision)
    return emptyImportResult(['本机草稿已变化，请重新预检'], mode)
  if (preview && options.expected) {
    const seen = options.expected
    if (seen.storeRevision != null && seen.storeRevision !== snapshot.storeRevision)
      return emptyImportResult(['方案目录已变化，请刷新并核对后再导入'], mode)
    if (mode === 'replace' && seen.draftRevision != null && seen.draftRevision !== snapshot.draftRevision)
      return emptyImportResult(['本机草稿已变化，请刷新并核对后再覆盖'], mode)
  }
  if (preview || options.expected?.presetSnapshot !== undefined) {
    const presetSnapshot = JSON.stringify([options.presetSkills ?? [], options.presetGroups ?? []])
    if (preview) preview.expected = { ...packExpectedVersions(snapshot, undefined, mode), presetSnapshot }
    else if (options.expected?.presetSnapshot !== presetSnapshot ||
      options.expected.customCatalogRevision !== snapshot.customCatalogRevision) {
      return emptyImportResult(['招式目录已变化，请刷新后重新选择文件核对'], mode)
    }
  }
  const parsed = prepareImportPack(document, mode, snapshot, options)
  if ('error' in parsed) return parsed.error
  if (parsed.skillMerge && options.recovery) {
    const { key, matches } = options.recovery
    if (!Object.hasOwn(parsed.schemes, key)) return emptyImportResult(['草稿无法安全恢复，请核对原件'], mode)
    if (preview) preview.expected.draftRevision = snapshot.draftRevision
    if (matches(parsed.skillMerge.idMap)) {
      delete parsed.schemes[key]
      if (preview) preview.recoverySkipped = true
    }
  }
  const quarantine = quarantineRecordsForImport(parsed)
  const quarantinedCount = quarantine.length || undefined
  if (preview) for (const rejected of parsed.rejected) {
    preview.notices.push(rejected.sourceKey + ' 将单独隔离。' + (rejected.detail || schemeQuarantineReasonLabel(rejected.reason)))
  }
  if (quarantine.length && Object.keys(parsed.schemes).length === 0) {
    const expected = packExpectedVersions(snapshot, options.expected, mode)
    if (!preview) await storage.commitSchemeIdentityBatchV4({ quarantine, expected })
    const detail = parsed.rejected.every(({ reason }) => reason === 'retired-skill-data')
      ? `；${RETIRED_SKILL_DATA_MESSAGE}` : ''
    return {
      ...emptyImportResult([`文件中没有可用方案，原方案库和草稿未改动${detail}`], mode),
      quarantinedCount,
    }
  }

  if (parsed.skillMerge) {
    const prepared = prepareIncomingMerge(parsed, parsed.skillMerge, snapshot, presetGroupIds)
    if ('error' in prepared) return prepared.error
    if (preview) {
      if (options.recovery && !preview.recoverySkipped) {
        const match = prepared.matchesByIncomingKey.get(options.recovery.key)
        const row = match?.kind === 'identical' ? match.entries[0] :
          prepared.createdSchemes.find(item => item.clientKey === match?.clientKey)?.entry
        if (row) preview.notices.push('源草稿' + (match?.kind === 'identical' ? '复用同内容方案' : '恢复为') +
          '「' + row.folder + '/' + row.name + '」，原关联请查阅 v6 原件。')
      }
      return prepared.report
    }
    const batch = buildMergedV4BatchInput(prepared, snapshot, quarantine)
    const changes = options.transformBatch?.(batch) ?? batch
    const previousStoreRevision = snapshot.storeRevision
    const committedStoreRevision = options.recovery || v4BatchHasMutations(changes)
      ? (await storage.commitSchemeIdentityBatchV4({
        ...changes,
        presetSkills: options.presetSkills,
        expected: packExpectedVersions(snapshot, options.expected, 'merge'),
      })).storeRevision
      : previousStoreRevision
    return { ...prepared.report, quarantinedCount, previousStoreRevision, committedStoreRevision }
  }

  const next = createEmptyStore()
  for (const d of Object.keys(parsed.dirs)) next.dirs[normFolder(d)] = parsed.dirs[d]!
  const ingested = ingestSchemes(next, parsed.schemes)
  // 非空文件全部被跳过时，绝不能把失败误当作用户主动导入空库。
  if ((parsed.sourceSchemeCount ?? 0) > 0 && ingested.added === 0) {
    return emptyImportResult(['文件中没有可用方案，未改动本机数据'], mode)
  }
  const prepared = prepareReplacedStore({
    store: next,
    incomingSkills: parsed.incomingSkills,
    requestedId: parsed.currentId,
    incomingGroups: parsed.incomingGroups,
    hasGroups: parsed.hasGroups,
    presetGroupIds,
    readLocalGroups: () => snapshot.customGroups,
  })
  if ('error' in prepared) {
    return prepared.error
  }
  const destination = buildSkillDirectory(options.presetSkills ?? [], prepared.skills)
  for (const entry of Object.values(prepared.store.schemes)) {
    const problem = verifyMappedDependencies(entry, destination)
    if (problem) return emptyImportResult([problem], mode)
  }
  if (preview) return prepared.report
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
    draft: { draft: null },
    ...(prepared.loadedId
      ? { currentSchemeClientKey: prepared.loadedId }
      : { currentSchemeId: null }),
    customSkills: customCatalogChangeSet(snapshot.customSkills, prepared.skills),
    quarantine,
  }
  if (prepared.replaceGroups) {
    changes.customGroups = customCatalogChangeSet(snapshot.customGroups, prepared.groups)
  }
  const committed = await storage.commitSchemeIdentityBatchV4({
    ...(options.transformBatch?.(changes) ?? changes),
    presetSkills: options.presetSkills,
    expected: packExpectedVersions(snapshot, options.expected, 'replace'),
  })
  const report: DamageCalcHistoryImportResult = {
    ...prepared.report,
    added: ingested.added,
    skipped: ingested.skipped,
    quarantinedCount,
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
  skillMerge: ReturnType<typeof mergeCustomSkills>
  storage: CalculatorStorage
  snapshot: CalculatorStorageSnapshot
  presetGroupIds: Set<string>
  options: DamageCalcHistorySharedSchemeOptions
}): Promise<DamageCalcHistorySharedSchemeResult> {
  const { preset, pack, storage, snapshot, presetGroupIds, options } = input
  const prepared = prepareIncomingMerge(pack, input.skillMerge, snapshot, presetGroupIds)
  if ('error' in prepared) {
    return { ...prepared.error, reusedExisting: false }
  }
  const incomingKey = Object.keys(pack.schemes)[0]
  const match = incomingKey === undefined ? undefined : prepared.matchesByIncomingKey.get(incomingKey)
  const addedMatch = match?.kind === 'added' ? match : undefined
  const identical = match?.kind === 'identical'
    ? match.entries.filter(row => row.id)
    : []
  const expectedName = incomingKey === undefined ? '' : pack.schemes[incomingKey]?.name.trim()
  const existingPick = identical.find(row => row.origin === 'preset' && row.sharedPresetId === preset.id)
    ?? identical.find(row => row.name === expectedName)
  const addedCreate = addedMatch
    ? prepared.createdSchemes.find((item) => item.clientKey === addedMatch.clientKey)
    : undefined
  if (!addedCreate && !existingPick) {
    return { ...emptyImportResult(['未找到可加载的共用方案，未改动本机数据'], 'merge'), reusedExisting: false }
  }
  if (addedCreate) {
    addedCreate.entry = { ...addedCreate.entry, origin: 'preset', sharedPresetId: preset.id }
  }
  const changes = buildMergedV4BatchInput(prepared, snapshot, [])
  if (addedCreate) {
    changes.currentSchemeClientKey = addedCreate.clientKey
  } else if (existingPick) {
    changes.currentSchemeId = existingPick.id
  }
  const committed = await storage.commitSchemeIdentityBatchV4({
    ...changes,
    draftFromCurrentScheme: true,
    presetSkills: options.presetSkills,
    expected: packExpectedVersions(snapshot, options.expected, 'replace'),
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
  presetGroups?: SkillGroup[]
  /** 页面冲突后按用户看到的版本明确重试 */
  expected?: ExpectedStorageVersions
}

export interface DamageCalcHistorySharedSchemeResult extends DamageCalcHistoryIndexedDbImportResult {
  /** true = 复用了本机已有方案，没有新增副本 */
  reusedExisting: boolean
}

/**
 * 公开预设只能加载合并阶段实际新增或内容匹配的记录。
 * 重复使用时优先复用经引用重映射后内容仍相同的本预设副本；其次复用同名同内容方案。
 */
export async function useSharedSchemeIntoStorage(
  preset: SharedSchemePackInput,
  options: DamageCalcHistorySharedSchemeOptions = {},
): Promise<DamageCalcHistorySharedSchemeResult> {
  const presetGroupIds = importPresetGroupIds(options)
  const versionError = schemeVersionIssue(preset.version, '共用方案 ' + preset.name)
  if (versionError) return { ...emptyImportResult([versionError], 'merge'), reusedExisting: false }
  const { issue } = inspectSchemeDefinitions(preset.dependencies)
  if (issue) return { ...emptyImportResult([issue], 'merge'), reusedExisting: false }
  // 共用方案来自 Vue 响应式列表；沿用原导入路径的 JSON 边界，去掉嵌套代理后再交给 IndexedDB。
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const snapshot = await storage.readFullSnapshot()
  const pack = prepareImportPack(inspectImportDocument(JSON.parse(JSON.stringify(buildSharedSchemePack(preset)))), 'merge', snapshot, options)
  if ('error' in pack) return { ...pack.error, reusedExisting: false }
  if (pack.rejected.length) {
    const errors = pack.rejected.map(row => row.sourceKey + ' ' + schemeQuarantineReasonLabel(row.reason))
    return { ...emptyImportResult(errors, 'merge'), reusedExisting: false }
  }
  if (!pack.skillMerge) throw new Error('共用方案缺少合并结果')
  return useSharedSchemeIntoStorageV4({
    skillMerge: pack.skillMerge,
    preset, pack, storage, snapshot, presetGroupIds, options,
  })
}
