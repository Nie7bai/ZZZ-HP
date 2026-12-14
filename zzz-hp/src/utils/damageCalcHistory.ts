import { mapEditableFlowSlots } from './skillFlowVariants'
import { projectLocalSchemesForExchange } from './calculatorSchemeExchangeProjection'
import { normalizeFlowEventElements } from '@/utils/resolvedHit'
import { migrateAttributeAnomalyNamingDeep } from '@/utils/attributeAnomalyMigration'
import {
  formatLegacyDecodeIssues,
  LegacyStorageDecodeError,
  parseLegacyStorageJson,
} from '@/utils/legacyStorageDecode'
import type {
  LegacyDecodeMode,
  LegacyStorageDecodeIssue,
} from '@/utils/legacyStorageDecode'
import {
  CustomSkillValidationError,
  formatCustomSkillValidationIssues,
  isCustomSkillMigrationRequiredError,
  loadCustomSkills,
  parseCustomSkillList,
  normalizeCustomSkillBatchForWrite,
  replaceCustomSkills,
} from '@/utils/skillLibrary'
import {
  loadCustomSkillGroups,
  replaceCustomSkillGroups,
} from '@/utils/skillGroup'
import type { CharacterAttrKey, SkillGroup } from '@/types/calculator'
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
  applyOwnerGroupMap,
  buildExportedSkillGroups,
  collectExportWarnings,
  countMissingCustomRefs,
  dedupeIncomingCustomSkills,
  groupsForCustomStore,
  mergeCustomGroups,
  mergeCustomSkills,
  mergeSchemeStores,
  parseSkillGroupList,
  rewriteScheme,
  schemeContentFingerprint,
  uniqueSchemeName,
} from '@/utils/schemePack'
import { containsRetiredSkillData, RETIRED_SKILL_DATA_MESSAGE, stripInertRetiredSkillFields } from '@/utils/retiredSkillFormat'
import {
  getDefaultCalculatorStorage,
  type CalculatorStorage,
  type CalculatorStorageChanges,
  type CalculatorStorageSnapshot,
  type CalculatorV4BatchCommitInput,
  type CalculatorV4BatchCreateSchemeInput,
  type ExpectedStorageVersions,
} from '@/utils/calculatorStorage'
import {
  isSchemeRecord,
  makeQuarantineRecord,
  schemeQuarantineReason,
  type SchemeQuarantineReason,
  type SchemeQuarantineRecord,
} from '@/utils/schemeQuarantine'
import { buildSharedSchemePack, type SharedSchemePackInput } from '@/utils/sharedSchemePack'
import { MULTI_FLOW_SCHEME_PACK_VERSION, SCHEME_STORE_VERSION } from '@/types/damageCalcHistory'
import type { AffixCounts, AffixDriveDiscMainStats, PanelStats } from '@/types/calculatorPanel'
import {
  createDefaultAffixDriveDiscMainStats,
  createEmptyAffixCounts,
  resetSchemeExcludedPanelFields,
} from '@/types/calculatorPanel'
import {
  createAgentPanelSources,
  migrateLegacyPanelIntoSource,
  writeAffixInputsIntoSource,
} from '@/utils/agentPanelSources'

const STORAGE_KEY = 'zzz-hp-damage-calc-history'
const LOADED_KEY = 'zzz-hp-scheme-loaded'
const DRAFT_KEY = 'zzz-hp-damage-calc-draft'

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

/** 把带前缀的 scheme key 还原为路径（兼容多层 s: 前缀污染，用于导入/旧数据迁移） */
function schemeKeyToPath(key: string): string {
  let p = key || ''
  while (p.startsWith(SCHEME_KEY_PREFIX)) p = p.slice(SCHEME_KEY_PREFIX.length)
  // 清掉路径中因历史污染残留的 s: 段（如 /s:/父/名 -> /父/名）
  p = p.replace(/\/?s:\/?/g, '/')
  return p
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
export function pathType(path: string): 'dir' | 'scheme' | 'unknown'
export function pathType(store: SchemeStore, path: string): 'dir' | 'scheme' | 'unknown'
export function pathType(
  storeOrPath: SchemeStore | string,
  maybePath?: string,
): 'dir' | 'scheme' | 'unknown' {
  const store = typeof storeOrPath === 'string' ? readStore() : storeOrPath
  const path = typeof storeOrPath === 'string' ? storeOrPath : maybePath!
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
export function nameConflictType(
  folder: string,
  name: string,
  type?: 'dir' | 'scheme',
): 'dir' | 'scheme' | null {
  return nameConflictTypeInStore(readStore(), folder, name, type)
}

/** 同一重名规则，直接作用于给定方案库（供目录快照投影复用，不读旧键） */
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
function assignOrderFront(
  store: SchemeStore,
  type: 'dir' | 'scheme',
  folder: string,
  newPath: string,
) {
  let sibs: string[]
  if (type === 'dir') {
    sibs = childFolders(store, folder).sort((a, b) => dirOrder(store, a) - dirOrder(store, b))
    sibs = sibs.filter((d) => d !== newPath)
    sibs.unshift(newPath)
    sibs.forEach((d, i) => {
      if (!store.dirs[d]) store.dirs[d] = { createdAt: Date.now(), order: i }
      store.dirs[d].order = i
    })
  } else {
    sibs = Object.keys(store.schemes)
      .filter((p) => (store.schemes[p]?.folder || '') === folder)
      .sort((a, b) => schemeOrder(store, a) - schemeOrder(store, b))
    sibs = sibs.filter((p) => p !== newPath)
    sibs.unshift(newPath)
    sibs.forEach((p, i) => {
      if (store.schemes[p]) store.schemes[p].order = i
    })
  }
}

/** 为缺失 order 的目录/方案补连续序号 */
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

/**
 * 旧字段清理（早期版本 → 当前 `SCHEME_STORE_VERSION`；函数名沿用 v3）。
 *
 * 3.1.6.4 的「事件跟随方案」未上线，其 `directEvents` / `anomalyEvents` 与随之而来的
 * 全局事件复制迁移（migrateLegacyGlobalEvents）一并废弃：前者直接清除，后者已删除。
 *
 * 旧的全局自定义事件模式库不在这里处理——它转成**全局自定义招式库**，
 * 与方案无关。
 *
 * 局外面板的双来源归位不在这里：它逐条走 `sanitizeSchemeEntry`（读盘与导入都经过），
 * 因为归位要用到该条方案自己的 `teamSlots` 与 `panelCalcMode`。
 */
function migrateStoreToV3(store: SchemeStore): void {
  if (store.version >= SCHEME_STORE_VERSION) return
  for (const entry of Object.values(store.schemes)) {
    if (!entry) continue
    delete entry.directEvents
    delete entry.anomalyEvents
  }
  delete (store as unknown as Record<string, unknown>).customEventsMigrated
  store.version = SCHEME_STORE_VERSION
}

/**
 * 方案快照白名单策略：
 * - 方案只保存用户侧配置
 * - 计算器内部派生 / 公式入口不保存，防止通过导入/导出静默改变结算口径
 *
 * 当前剔除/重置项（关键）：
 * - 基础伤害来源开关：不随方案走
 * - 异化系数乘区输入：mutationCoeff / mutationCoeffFactor 重置为 0 / 100，不 delete
 *   （delete 后 `undefined + convert` 为 NaN，招式详情期望伤害显示为 —）
 */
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
  if (!importedPanel && !affixDerivedPanel) return null
  const next: AgentPanelSources = {
    active: raw.active === 'affixDerived' ? 'affixDerived' : 'imported',
  }
  if (importedPanel) next.importedPanel = importedPanel
  if (affixDerivedPanel) next.affixDerivedPanel = affixDerivedPanel
  if (raw.affixCounts && typeof raw.affixCounts === 'object') {
    next.affixCounts = { ...createEmptyAffixCounts(), ...(raw.affixCounts as AffixCounts) }
  }
  if (raw.affixDriveDiscMainStats && typeof raw.affixDriveDiscMainStats === 'object') {
    next.affixDriveDiscMainStats = {
      ...createDefaultAffixDriveDiscMainStats(),
      ...(raw.affixDriveDiscMainStats as AffixDriveDiscMainStats),
    }
  }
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
function migrateEntryToDualPanel(entry: DamageCalcHistoryEntry): void {
  const sources = sanitizeSchemeSlotPanels(entry.slotPanels) ?? {}
  const legacyPanels = sanitizeSchemeAnomalySlotPanels(entry.anomalySlotPanels)
  if (legacyPanels) {
    for (const [agentId, panel] of Object.entries(legacyPanels)) {
      if (sources[agentId]) continue
      sources[agentId] = migrateLegacyPanelIntoSource(
        undefined,
        panel as PanelStats,
        entry.panelCalcMode,
      )
    }
  }
  for (const slot of entry.teamSlots ?? []) {
    const agentId = slot?.agentId
    if (!agentId) continue
    const legacyCounts = slot.affixCounts
    const legacyMains = slot.affixDriveDiscMainStats
    if (!legacyCounts && !legacyMains) continue
    const current = sources[agentId] ?? createAgentPanelSources()
    sources[agentId] = writeAffixInputsIntoSource(current, {
      affixCounts: legacyCounts
        ? { ...createEmptyAffixCounts(), ...legacyCounts }
        : undefined,
      affixDriveDiscMainStats: legacyMains
        ? { ...createDefaultAffixDriveDiscMainStats(), ...legacyMains }
        : undefined,
    })
    delete slot.affixCounts
    delete slot.affixDriveDiscMainStats
  }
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
  const next: DamageCalcHistoryEntry = {
    ...entry,
    ...(entry.flowVariants === undefined
      ? { slots: entry.slots?.map(slot => ({ ...slot, flow: (slot.flow ?? []).map(normalizeFlowEventElements) })) }
      : { flowVariants: mapEditableFlowSlots(entry.flowVariants, slots => slots.map(slot => ({
          ...slot, flow: slot.flow.map(normalizeFlowEventElements),
        }))) }),
    panelState: sanitizeSchemePanelState(entry.panelState) ?? entry.panelState,
  }
  if (next.flowVariants !== undefined) delete next.slots
  // 老结构的归位与清洗都在这里做：方案库读盘、导出包导入都经过本函数
  migrateEntryToDualPanel(next)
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

function migrateFromLegacyArray(list: unknown[]): SchemeStore {
  const store = createEmptyStore()
  for (const raw of list) {
    if (!isValidEntry(raw)) continue
    const folder = normFolder(raw.folder || '')
    const name = (raw.name || '').trim() || baseName(raw.id)
    if (!name) continue
    // 同路径去重：自动加后缀
    let key = schemeKey(folder, name)
    let cand = name
    let i = 2
    while (store.schemes[key]) {
      cand = name + '-' + i
      key = schemeKey(folder, cand)
      i++
    }
    const entry: DamageCalcHistoryEntry = {
      ...raw,
      id: key,
      name: cand,
      folder,
      order: 0,
    }
    store.schemes[key] = sanitizeSchemeEntry(entry)
  }
  ensureOrders(store)
  return store
}

/** 旧读盘产出的规范化结果：纯转换只给出结果，是否落盘由调用方决定 */
export interface DecodedLegacySchemeStore {
  store: SchemeStore
  /** 规范化后仍有效的「当前加载方案」ID；无法归位时为空串 */
  loadedId: string
  /** 原始值是否为旧版方案数组（唯一需要一次性写回新结构的形状） */
  legacyArray: boolean
}

/**
 * 把 `zzz-hp-damage-calc-history` 的原始值解码为规范化方案库（纯函数，不读写存储）。
 *
 * - `raw` 为 null 表示键缺失（空库）；已存在但为空串、损坏 JSON、无效容器或无效记录
 *   一律抛 `LegacyStorageDecodeError`（带来源键与可定位的索引 / 方案 ID）；
 * - 旧方案数组沿用原有归位规则（同路径加后缀、顺序补全），并标记 `legacyArray`；
 *   严格模式下无效记录不再静默跳过，而是逐条报出；
 * - 对象库沿用原有 key 归一化、目录修复、排序与 v3 迁移，`loadedId` 按原规则尝试归位；
 * - 历史可读取记录的容错字段与归一化规则保持等价（缺 `panelState` 等仍按原口径处理）。
 */
export function decodeLegacySchemeStore(
  raw: string | null,
  loadedId: string | null,
): DecodedLegacySchemeStore {
  return decodeSchemeStoreCore(raw, loadedId, 'strict')
}

function normalizedLegacySchemeLocation(key: string, entry: DamageCalcHistoryEntry) {
  const path = schemeKeyToPath(key)
  const folderContaminated = /^\/?s:($|\/)/.test(entry.folder || '')
  const folder = normFolder(folderContaminated ? parentFolder(path) : entry.folder || parentFolder(path))
  const name = entry.name || baseName(path)
  return { folder, name, key: schemeKey(folder, name) }
}

function preserveLegacyObjectSchemes(entries: [string, unknown][]) {
  const candidates = entries.map(([sourceKey, value]) => {
    const entry = value as DamageCalcHistoryEntry // 调用方已剔除不可读取的记录
    return { sourceKey, entry, ...normalizedLegacySchemeLocation(sourceKey, entry) }
  })
  const candidatesBySource = new Map(candidates.map(({ sourceKey, key }) => [sourceKey, key]))
  const reserved = new Set(candidates.map(({ key }) => key))
  const occupied = new Set<string>()
  const counts = new Map<string, number>()
  for (const { key } of candidates) counts.set(key, (counts.get(key) ?? 0) + 1)
  const collisionKeys = new Set([...counts].filter(([, count]) => count > 1).map(([key]) => key))
  const exact = new Map<string, string>()
  const aliases = new Map<string, string>()
  const ambiguous = new Set<string>()
  const collisionAliases = new Set<string>()
  const renamedSchemes: { oldPath: string; newPath: string }[] = []
  // 原有的标准路径优先保留；其余按旧档的顺序分配，且不抢占别的方案原有名称。
  const ordered = candidates.filter(({ sourceKey, key }) => sourceKey === key)
    .concat(candidates.filter(({ sourceKey, key }) => sourceKey !== key))
  for (const { sourceKey, entry, folder, name, key } of ordered) {
    let newName = name
    let newKey = key
    for (let seq = 2; occupied.has(newKey) || (newKey !== key && reserved.has(newKey)); seq++) {
      newName = `${name.trim()} (${seq})`
      newKey = schemeKey(folder, newName)
    }
    occupied.add(newKey)
    exact.set(sourceKey, newKey)
    if (aliases.has(entry.id)) ambiguous.add(entry.id)
    aliases.set(entry.id, newKey)
    if (collisionKeys.has(key)) collisionAliases.add(entry.id)
    if (newKey !== key) renamedSchemes.push({ oldPath: schemePath(folder, name), newPath: schemePath(folder, newName) })
    Object.assign(entry, { id: newKey, folder, name: newName })
  }
  return {
    schemes: Object.fromEntries(candidates.map(({ entry }) => [entry.id, entry])),
    renamedSchemes,
    resolveCollisionReference(id: string) {
      if (exact.has(id)) {
        return collisionKeys.has(candidatesBySource.get(id)!) ? exact.get(id) : undefined
      }
      if (collisionAliases.has(id)) return ambiguous.has(id) ? '' : aliases.get(id)
      const path = schemeKeyToPath(id)
      return collisionKeys.has(schemeKey(parentFolder(path), baseName(path))) ? '' : undefined
    },
  }
}

/**
 * 首次迁移只把能定位到单条的损坏留进隔离区。
 * 整份 JSON、目录/方案容器仍走原严格校验；不把未知结构误作空库。
 */
export function decodeLegacySchemesForMigration(
  raw: string | null,
  loadedId: string | null,
  customSkills: unknown,
  skillGroups: unknown,
): DecodedLegacySchemeStore & {
  quarantine: SchemeQuarantineRecord[]
  damagedIds: Set<string>
  renamedSchemes: { oldPath: string; newPath: string }[]
  resolveCollisionReference: (id: string) => string | undefined
} {
  const quarantine: SchemeQuarantineRecord[] = []
  const damagedIds = new Set<string>()
  const damagedSourceKeys = new Set<string>()
  const noCollisions = { renamedSchemes: [], resolveCollisionReference: () => undefined }
  if (raw === null || raw === '') {
    return { ...decodeLegacySchemeStore(raw, loadedId), quarantine, damagedIds, ...noCollisions }
  }
  const parsed = parseLegacyStorageJson(raw, 'schemes')
  const object = isSchemeRecord(parsed) ? parsed : null
  const list = Array.isArray(parsed) ? parsed : null
  if (!list && (!object || !isSchemeRecord(object.schemes))) {
    return { ...decodeLegacySchemeStore(raw, loadedId), quarantine, damagedIds, ...noCollisions }
  }
  const entries: [string, unknown][] = list
    ? list.map((entry, index) => [`旧方案 #${index + 1}`, entry])
    : Object.entries(object?.schemes ?? {})
  const healthy: [string, unknown][] = []
  for (const [sourceKey, entry] of entries) {
    let reason = schemeQuarantineReason(entry)
    if (!reason) {
      try {
        sanitizeSchemeEntry(migrateAttributeAnomalyNamingDeep(entry) as DamageCalcHistoryEntry)
      } catch {
        reason = 'invalid-record'
      }
    }
    if (reason) {
      damagedSourceKeys.add(sourceKey)
      damagedIds.add(sourceKey)
      if (isSchemeRecord(entry) && typeof entry.id === 'string') damagedIds.add(entry.id)
      quarantine.push(makeQuarantineRecord({
        id: `legacy:${quarantine.length}:${sourceKey}`, sourceKey, source: 'storage', reason,
        raw: entry, customSkills, skillGroups,
      }))
    } else {
      healthy.push([sourceKey, entry])
    }
  }
  if (list) {
    const filtered = healthy.map(([, entry]) => entry)
    const decoded = decodeLegacySchemeStore(quarantine.length ? JSON.stringify(filtered) : raw, loadedId)
    return { ...decoded, quarantine, damagedIds, ...noCollisions }
  }
  const { schemes, renamedSchemes, resolveCollisionReference } = preserveLegacyObjectSchemes(healthy)
  const resolveReference = (id: string) => {
    if (damagedSourceKeys.has(id)) return ''
    const remapped = resolveCollisionReference(id)
    if (remapped !== undefined && damagedIds.has(id) && !Object.hasOwn(object?.schemes ?? {}, id)) return ''
    return remapped
  }
  const remapped = loadedId ? resolveReference(loadedId) : undefined
  const decoded = decodeSchemeStoreCore(JSON.stringify({ ...object, schemes }), remapped ?? loadedId, 'strict', true)
  return { ...decoded, quarantine, damagedIds, renamedSchemes, resolveCollisionReference: resolveReference }
}

/** 旧方案数组记录的定位信息：能取到字符串 id 时一并带上 */
function legacyArrayRecordIssue(item: unknown, index: number): LegacyStorageDecodeIssue {
  const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : null
  const id = record && typeof record.id === 'string' ? record.id : undefined
  return {
    index,
    id,
    message: '旧方案记录无效：需要字符串 id / name、数值 savedAt、teamSlots 数组与 panelState 对象',
  }
}

/**
 * 方案库解码核心：严格模式只供迁移入口使用，把空串、坏容器与坏记录变成可定位错误；
 * 宽松模式只给旧公开入口使用，保留原有容错（无效记录跳过、整体坏值兜底）。
 */
function decodeSchemeStoreCore(
  raw: string | null,
  loadedId: string | null,
  mode: LegacyDecodeMode,
  keysAlreadyNormalized = false,
): DecodedLegacySchemeStore {
  const strict = mode === 'strict'
  if (raw == null) {
    return { store: createEmptyStore(), loadedId: '', legacyArray: false }
  }
  if (raw === '') {
    if (!strict) return { store: createEmptyStore(), loadedId: '', legacyArray: false }
    throw new LegacyStorageDecodeError('schemes', '已存在的值为空字符串，无法解释为空库或方案库对象')
  }
  const parsed = migrateAttributeAnomalyNamingDeep(parseLegacyStorageJson(raw, 'schemes'))
  if (Array.isArray(parsed)) {
    if (strict) {
      const issues: LegacyStorageDecodeIssue[] = []
      parsed.forEach((item, index) => {
        if (!isValidEntry(item)) issues.push(legacyArrayRecordIssue(item, index))
      })
      if (issues.length) {
        throw new LegacyStorageDecodeError('schemes', formatLegacyDecodeIssues(issues), issues)
      }
    }
    // 旧方案数组 → 新结构：同路径加后缀、顺序补全；宽松模式沿用原规则跳过无效记录
    return {
      store: migrateFromLegacyArray(parsed),
      loadedId: loadedId ?? '',
      legacyArray: true,
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    if (!strict) return { store: createEmptyStore(), loadedId: '', legacyArray: false }
    throw new LegacyStorageDecodeError('schemes', '顶层既不是方案数组也不是方案库对象')
  }
  const o = parsed as Partial<SchemeStore>
  if (o.dirs != null && (typeof o.dirs !== 'object' || Array.isArray(o.dirs))) {
    throw new LegacyStorageDecodeError('schemes', '目录容器不是对象', [{ message: 'dirs' }])
  }
  // 迁移不能把损坏的对象当成用户明确保存的空库；旧读取入口仍按原口径兜底。
  if (strict && (!Object.hasOwn(o, 'schemes') || o.schemes == null)) {
    throw new LegacyStorageDecodeError('schemes', '缺少有效的方案容器', [{ message: 'schemes' }])
  }
  if (o.schemes != null && (typeof o.schemes !== 'object' || Array.isArray(o.schemes))) {
    throw new LegacyStorageDecodeError('schemes', '方案容器不是对象', [{ message: 'schemes' }])
  }
  const store: SchemeStore = {
    version: Number(o.version) || 2,
    dirs: (o.dirs as Record<string, SchemeFolderMeta>) || {},
    schemes: (o.schemes as Record<string, DamageCalcHistoryEntry>) || {},
  }
  // 记录容器逐条核对：非对象记录与非法 id 在严格模式下按方案 key 定位报错；
  // 宽松模式跳过非对象记录，避免一条坏记录连累其他可读方案（原实现会整体兜底成空库）。
  const invalidRecordIssues: LegacyStorageDecodeIssue[] = []
  for (const key of Object.keys(store.schemes)) {
    const record: unknown = store.schemes[key]
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      invalidRecordIssues.push({ id: key, message: '方案记录不是对象' })
      if (!strict) delete store.schemes[key]
      continue
    }
    const recordId = (record as Record<string, unknown>).id
    if (recordId != null && typeof recordId !== 'string') {
      invalidRecordIssues.push({ id: key, message: `方案记录的 id 不是字符串（${typeof recordId}）` })
    }
  }
  if (strict && invalidRecordIssues.length) {
    throw new LegacyStorageDecodeError(
      'schemes',
      formatLegacyDecodeIssues(invalidRecordIssues),
      invalidRecordIssues,
    )
  }
  // 迁移 + 清理：
  // 1) 任意 key（未前缀 / 多层 s: 前缀污染）统一还原为正确 schemeKey
  // 2) 修复历史上把 s: 前缀误当目录路径导致的 folder=「/s:/...」脏数据
  for (const key of Object.keys(store.schemes)) {
    const entry = store.schemes[key]!
    if (keysAlreadyNormalized) {
      store.schemes[key] = sanitizeSchemeEntry(entry)
      continue
    }
    const { folder, name, key: correctKey } = normalizedLegacySchemeLocation(key, entry)
    if (correctKey !== key) {
      if (!store.schemes[correctKey]) {
        entry.folder = folder
        entry.name = name
        entry.id = correctKey
        store.schemes[correctKey] = entry
      }
      delete store.schemes[key]
    }
    store.schemes[entry.id] = sanitizeSchemeEntry(entry)
  }
  // 当前高亮方案 id 同步到新 key（兼容多层 s: 前缀污染）
  let nextLoadedId = ''
  if (loadedId) {
    if (store.schemes[loadedId]) {
      nextLoadedId = loadedId
    } else {
      const loadedPath = schemeKeyToPath(loadedId)
      const alt = schemeKey(parentFolder(loadedPath), baseName(loadedPath))
      if (store.schemes[alt]) nextLoadedId = alt
    }
  }
  ensureOrders(store)
  migrateStoreToV3(store)
  // 本地历史 / 旧导入数据清洗：把不属于方案白名单的字段剥离掉
  for (const key of Object.keys(store.schemes)) {
    const entry = store.schemes[key]
    if (!entry?.panelState) continue
    const sanitized = sanitizeSchemePanelState(entry.panelState)
    if (sanitized) entry.panelState = sanitized
  }
  // 这里**不再无条件回写**（原实现是每次读盘都 setItem 一次）：
  // - 上面的 key 归一化 / ensureOrders / v3 迁移 / 快照清洗都是**幂等**的，读时在内存里做即可，
  //   消费方拿到的结果完全一样（真正的写入操作 writeStore 会把这套结果落盘）；
  // - 每次读都全量序列化 + 写一遍：既费 CPU 与同步 I/O，又会让「A 标签页的陈旧视图」
  //   覆盖 B 标签页刚保存的方案 —— 静默丢数据；
  // - 顺带：那次写入失败原本也不进 schemeStoreWriteFailed() 标记（漏报）。
  // 只有真正改变存储形状的一次性迁移（旧数组 → 新结构）才写盘。
  return { store, loadedId: nextLoadedId, legacyArray: false }
}

function readStore(): SchemeStore {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(STORAGE_KEY)
  } catch {
    return createEmptyStore()
  }
  try {
    const storedLoadedId = getLoadedSchemeId()
    const decoded = decodeSchemeStoreCore(raw, storedLoadedId, 'lenient')
    if (decoded.loadedId && decoded.loadedId !== storedLoadedId) {
      setLoadedSchemeId(decoded.loadedId)
    }
    if (decoded.legacyArray) {
      // 旧数组是唯一会改变存储形状的一次性迁移，读时顺手落盘；其余归一化幂等、只留在内存。
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(decoded.store))
      } catch {
        /* ignore */
      }
    }
    return decoded.store
  } catch {
    return createEmptyStore()
  }
}

function writeStore(store: SchemeStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
    lastSchemeWriteFailed = false
  } catch {
    // 配额满 / 隐私模式：**不静默** —— 页面读 schemeStoreWriteFailed() 并明确提示，不报「已保存」
    lastSchemeWriteFailed = true
  }
}

/** 最近一次方案库写入是否失败（配额满 / 隐私模式）。调用方必须提示用户 */
let lastSchemeWriteFailed = false

/** 读一次就复位：避免「上一次失败、这一次早退」被当成失败报给用户 */
export function takeSchemeStoreWriteFailed(): boolean {
  const failed = lastSchemeWriteFailed
  lastSchemeWriteFailed = false
  return failed
}

/** 供内部使用：显式复位标记（每次公开写入操作开始前调） */
function resetSchemeWriteFailed(): void {
  lastSchemeWriteFailed = false
}

/** 本地存储总用量（**字节**；localStorage 按 UTF-16 计，每码元 2 字节）。给「接近上限」预警用 */
export function localStorageUsageBytes(): number {
  // 面板里搜索每敲一个字都会重算（依赖 revision），全量扫描太浪费 → 2 秒缓存
  const now = Date.now()
  if (usageCache && now - usageCache.at < 2000) return usageCache.bytes
  let codeUnits = 0
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key == null) continue
      codeUnits += key.length + (localStorage.getItem(key)?.length ?? 0)
    }
  } catch {
    codeUnits = 0
  }
  const bytes = codeUnits * 2
  usageCache = { at: now, bytes }
  return bytes
}

let usageCache: { at: number; bytes: number } | null = null

// ===================== 方案条目 =====================

/** 当前目录下的方案列表（按 order 升序，与 dev 一致：order 小在前） */
export function listDamageCalcHistory(folder = ''): DamageCalcHistoryEntry[] {
  const f = normFolder(folder)
  const store = readStore()
  return Object.keys(store.schemes)
    .filter((p) => (store.schemes[p]?.folder || '') === f)
    .sort((a, b) => schemeOrder(store, a) - schemeOrder(store, b))
    .map((p) => store.schemes[p]!)
}

/** 全部方案（给父组件总览用） */
export function listAllDamageCalcHistory(): DamageCalcHistoryEntry[] {
  const store = readStore()
  return Object.values(store.schemes).sort(
    (a, b) => (a.order ?? a.savedAt) - (b.order ?? b.savedAt),
  )
}

// ===================== 目录树（支持嵌套） =====================

/** 当前 folder 下的直接子目录路径列表（按 order 升序） */
export function listFolders(folder = ''): string[] {
  const f = normFolder(folder)
  const store = readStore()
  return childFolders(store, f).sort(
    (a, b) => dirOrder(store, a) - dirOrder(store, b),
  )
}
// ===================== 方案与目录的纯变换 =====================
// 这些函数只修改传入的 `SchemeStore`，不读写任何存储；旧同步入口与新的
// IndexedDB 异步入口都复用这一套命名、排序、复制、移动与目录规则。

/** 纯变换结果：`currentSchemeId` 缺省表示当前选中项不变，`null` 表示清空 */
export interface CatalogTransformOutcome {
  changed: boolean
  currentSchemeId?: string | null
  /** 实际移动的方案 ID；独立于当前选中项。 */
  schemeIdRemap?: Record<string, string>
}

export interface SchemeCatalogDirectoryWrite {
  path: string
  createdAt: number
  order: number
}

/** 一次操作实际产生的变更集；只包含真正变化的记录 */
export interface SchemeCatalogChangeSet {
  schemes: { put: DamageCalcHistoryEntry[]; delete: string[] }
  directories: { put: SchemeCatalogDirectoryWrite[]; delete: string[] }
  /** undefined = 当前方案不变；null = 清空 */
  currentSchemeId?: string | null
}

export function cloneSchemeStore(store: SchemeStore): SchemeStore {
  return JSON.parse(JSON.stringify(store)) as SchemeStore
}

/** 对比变换前后的整份方案库，得出只包含实际变化的变更集 */
export function diffSchemeStore(before: SchemeStore, after: SchemeStore): SchemeCatalogChangeSet {
  const put: DamageCalcHistoryEntry[] = []
  for (const id of Object.keys(after.schemes)) {
    const previous = before.schemes[id]
    const next = after.schemes[id]!
    if (!previous || JSON.stringify(previous) !== JSON.stringify(next)) put.push(next)
  }
  const deleted = Object.keys(before.schemes).filter((id) => !after.schemes[id])
  const directoriesPut: SchemeCatalogDirectoryWrite[] = []
  for (const path of Object.keys(after.dirs)) {
    const previous = before.dirs[path]
    const next = after.dirs[path]!
    if (!previous || previous.createdAt !== next.createdAt || previous.order !== next.order) {
      directoriesPut.push({ path, createdAt: next.createdAt, order: next.order })
    }
  }
  const directoriesDelete = Object.keys(before.dirs).filter((path) => !after.dirs[path])
  return {
    schemes: { put, delete: deleted },
    directories: { put: directoriesPut, delete: directoriesDelete },
  }
}

export function createHistoryEntryId(): string {
  return `damage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** 目录内无冲突命名（仅与同目录下的「方案」去重；目录与方案可同名） */
function dedupBase(store: SchemeStore, folder: string, desired: string, suffix = '复制'): string {
  const f = normFolder(folder)
  const candidates = new Set<string>()
  for (const p of Object.keys(store.schemes)) {
    if ((store.schemes[p]?.folder || '') === f) candidates.add(baseName(p))
  }
  if (!candidates.has(desired)) return desired
  let i = 2
  let cand = desired + '-' + suffix
  while (candidates.has(cand)) {
    cand = desired + '-' + suffix + i
    i++
  }
  return cand
}

/** 保存或覆盖：entry.id / folder / name 规范化为路径，并排到同目录最前 */
export function applySaveScheme(
  store: SchemeStore,
  entry: DamageCalcHistoryEntry,
  options: { makeCurrent?: boolean } = {},
): CatalogTransformOutcome {
  const folder = normFolder(entry.folder || '')
  const name = (entry.name || '').trim()
  if (!name) return { changed: false }
  const key = schemeKey(folder, name)
  const normalized: DamageCalcHistoryEntry = {
    ...entry,
    id: key,
    folder,
    name,
    order: entry.order ?? 0,
  }
  store.schemes[key] = sanitizeSchemeEntry(normalized)
  assignOrderFront(store, 'scheme', folder, key)
  return { changed: true, ...(options.makeCurrent ? { currentSchemeId: key } : {}) }
}

/** 复制方案到同目录（targetFolder 缺省）或指定目录，自动去重命名 */
export function applyCopyScheme(
  store: SchemeStore,
  path: string,
  targetFolder?: string,
): CatalogTransformOutcome {
  const src = store.schemes[path]
  if (!src) return { changed: false }
  const folder = targetFolder === undefined ? src.folder || '' : normFolder(targetFolder)
  const newName = dedupBase(store, folder, src.name)
  const newKey = schemeKey(folder, newName)
  const copy: DamageCalcHistoryEntry = JSON.parse(JSON.stringify(src)) as DamageCalcHistoryEntry
  copy.id = newKey
  copy.folder = folder
  copy.name = newName
  copy.savedAt = Date.now()
  copy.order = 0
  store.schemes[newKey] = copy
  assignOrderFront(store, 'scheme', folder, newKey)
  return { changed: true }
}

/** 改名（可同时换目录）；目标同名时拒绝。当前选中项随 ID 联动 */
export function applyRenameScheme(
  store: SchemeStore,
  path: string,
  name: string,
  folder?: string,
  currentSchemeId?: string | null,
): CatalogTransformOutcome {
  const trimmed = name.trim()
  if (!trimmed) return { changed: false }
  const src = store.schemes[path]
  if (!src) return { changed: false }
  const targetFolder = folder !== undefined ? normFolder(folder) : src.folder || ''
  const newKey = schemeKey(targetFolder, trimmed)
  if (newKey !== path && store.schemes[newKey]) return { changed: false }
  const entry: DamageCalcHistoryEntry = { ...src, id: newKey, name: trimmed, folder: targetFolder }
  delete store.schemes[path]
  store.schemes[newKey] = entry
  assignOrderFront(store, 'scheme', targetFolder, newKey)
  return {
    changed: true,
    ...(currentSchemeId === path ? { currentSchemeId: newKey } : {}),
    ...(path !== newKey ? { schemeIdRemap: { [path]: newKey } } : {}),
  }
}

/** 移动到目标目录（剪切粘贴）；同目录时不变。同名自动加「移动」后缀 */
export function applyMoveScheme(
  store: SchemeStore,
  path: string,
  targetFolder: string,
  currentSchemeId?: string | null,
): CatalogTransformOutcome {
  const src = store.schemes[path]
  if (!src) return { changed: false }
  const folder = normFolder(targetFolder)
  if ((src.folder || '') === folder) return { changed: false }
  const newName = dedupBase(store, folder, src.name, '移动')
  const newKey = schemeKey(folder, newName)
  const entry: DamageCalcHistoryEntry = { ...src, id: newKey, folder, name: newName }
  delete store.schemes[path]
  store.schemes[newKey] = entry
  assignOrderFront(store, 'scheme', folder, newKey)
  return {
    changed: true,
    ...(currentSchemeId === path ? { currentSchemeId: newKey } : {}),
    ...(path !== newKey ? { schemeIdRemap: { [path]: newKey } } : {}),
  }
}

/** 前后移动方案：dir=-1 靠前，dir=1 靠后；越界时不产生变更 */
export function applyReorderScheme(
  store: SchemeStore,
  path: string,
  dir: -1 | 1,
): CatalogTransformOutcome {
  const target = store.schemes[path]
  if (!target) return { changed: false }
  const folder = target.folder || ''
  const siblings = Object.keys(store.schemes)
    .filter((p) => (store.schemes[p]?.folder || '') === folder)
    .sort((a, b) => schemeOrder(store, a) - schemeOrder(store, b))
  const i = siblings.indexOf(path)
  const j = i + dir
  if (i < 0 || j < 0 || j >= siblings.length) return { changed: false }
  const a = store.schemes[siblings[i]!]!
  const b = store.schemes[siblings[j]!]!
  const oa = a.order
  const ob = b.order
  a.order = ob
  b.order = oa
  return { changed: true }
}

/** 前后移动目录：dir=-1 靠前，dir=1 靠后；隐式目录先补齐为显式记录 */
export function applyReorderFolder(
  store: SchemeStore,
  path: string,
  dir: -1 | 1,
): CatalogTransformOutcome {
  const folder = parentFolder(path)
  const siblings = childFolders(store, folder).sort((a, b) => dirOrder(store, a) - dirOrder(store, b))
  const i = siblings.indexOf(path)
  const j = i + dir
  if (i < 0 || j < 0 || j >= siblings.length) return { changed: false }
  siblings.forEach((d, index) => {
    if (!store.dirs[d]) store.dirs[d] = { createdAt: Date.now(), order: index }
    else store.dirs[d]!.order = index
  })
  const a = store.dirs[siblings[i]!]!
  const b = store.dirs[siblings[j]!]!
  const oa = a.order
  a.order = b.order
  b.order = oa
  return { changed: true }
}

/** 批量删除方案与目录（目录递归删除）；当前选中项被删时清空 */
export function applyBatchDelete(
  store: SchemeStore,
  paths: string[],
  currentSchemeId?: string | null,
): CatalogTransformOutcome {
  const currentExisted = currentSchemeId ? !!store.schemes[currentSchemeId] : false
  let changed = false
  for (const p of paths) {
    const type = pathType(store, p)
    if (type === 'scheme') {
      delete store.schemes[p]
      changed = true
    } else if (type === 'dir') {
      deleteFolderInternal(store, p)
      changed = true
    }
  }
  if (!changed) return { changed: false }
  if (currentExisted && currentSchemeId && !store.schemes[currentSchemeId]) {
    return { changed: true, currentSchemeId: null }
  }
  return { changed: true }
}

export function applyCreateFolder(store: SchemeStore, folderPath: string): CatalogTransformOutcome {
  const fp = normFolder(folderPath)
  if (!fp) return { changed: false }
  if (baseName(fp).includes('/')) return { changed: false }
  if (store.dirs[fp]) return { changed: false }
  store.dirs[fp] = { createdAt: Date.now(), order: 0 }
  assignOrderFront(store, 'dir', parentFolder(fp), fp)
  return { changed: true }
}

function deleteFolderInternal(store: SchemeStore, folderPath: string) {
  for (const d of Object.keys(store.dirs)) {
    if (d === folderPath || d.indexOf(folderPath + '/') === 0) delete store.dirs[d]
  }
  for (const p of Object.keys(store.schemes)) {
    const f = store.schemes[p]?.folder || ''
    if (f === folderPath || f.indexOf(folderPath + '/') === 0) delete store.schemes[p]
  }
}

/** 删除目录及其全部子孙；当前选中项在子树内时清空 */
export function applyDeleteFolder(
  store: SchemeStore,
  folderPath: string,
  currentSchemeId?: string | null,
): CatalogTransformOutcome {
  const path = normFolder(folderPath)
  const currentExisted = currentSchemeId ? !!store.schemes[currentSchemeId] : false
  const hadDirectory = !!store.dirs[path]
  const hadScheme = Object.values(store.schemes).some((entry) => {
    const folder = entry.folder || ''
    return folder === path || folder.indexOf(path + '/') === 0
  })
  if (!path || (!hadDirectory && !hadScheme)) return { changed: false }
  deleteFolderInternal(store, path)
  if (currentExisted && currentSchemeId && !store.schemes[currentSchemeId]) {
    return { changed: true, currentSchemeId: null }
  }
  return { changed: true }
}

/** 递归复制目录子树到 targetFolder（目标目录内无冲突命名） */
export function applyCopyFolderTree(
  store: SchemeStore,
  srcPath: string,
  targetFolder: string,
): CatalogTransformOutcome {
  const src = normFolder(srcPath)
  if (!store.dirs[src]) return { changed: false }
  const target = normFolder(targetFolder)
  const base = baseName(src)
  let dstBase = base
  let i = 2
  while (store.dirs[schemePath(target, dstBase)]) {
    dstBase = i === 2 ? base + '-复制' : base + '-复制' + i
    i++
  }
  const dst = schemePath(target, dstBase)
  store.dirs[dst] = { createdAt: Date.now(), order: 0 }
  assignOrderFront(store, 'dir', target, dst)
  for (const d of Object.keys(store.dirs)) {
    if (d === src || d.indexOf(src + '/') === 0) {
      const nd = dst + d.slice(src.length)
      if (!store.dirs[nd]) store.dirs[nd] = { ...store.dirs[d]! }
    }
  }
  const copied: { path: string; folder: string }[] = []
  for (const p of Object.keys(store.schemes)) {
    const s = store.schemes[p]!
    const f = s.folder || ''
    if (f === src || f.indexOf(src + '/') === 0) {
      const nf = dst + (f ? f.slice(src.length) : '')
      const copy: DamageCalcHistoryEntry = JSON.parse(JSON.stringify(s)) as DamageCalcHistoryEntry
      copy.folder = nf
      const newKey = schemeKey(nf, s.name)
      copy.id = newKey
      store.schemes[newKey] = copy
      copied.push({ path: newKey, folder: nf })
    }
  }
  for (let k = copied.length - 1; k >= 0; k--) {
    assignOrderFront(store, 'scheme', copied[k]!.folder, copied[k]!.path)
  }
  return { changed: true }
}

/** 递归移动目录子树到 targetFolder；当前选中项随方案 ID 联动 */
export function applyMoveFolderTree(
  store: SchemeStore,
  srcPath: string,
  targetFolder: string,
  currentSchemeId?: string | null,
): CatalogTransformOutcome {
  const src = normFolder(srcPath)
  if (!store.dirs[src]) return { changed: false }
  const target = normFolder(targetFolder)
  if (target === src || target.indexOf(src + '/') === 0) return { changed: false }
  const base = baseName(src)
  let dstBase = base
  let i = 2
  while (store.dirs[schemePath(target, dstBase)]) {
    dstBase = base + '-移动' + i
    i++
  }
  const dst = schemePath(target, dstBase)
  store.dirs[dst] = { createdAt: Date.now(), order: 0 }
  assignOrderFront(store, 'dir', target, dst)
  for (const d of Object.keys(store.dirs)) {
    if (d === src || d.indexOf(src + '/') === 0) {
      const nd = dst + d.slice(src.length)
      store.dirs[nd] = store.dirs[d]!
      delete store.dirs[d]
    }
  }
  const idMapping: Record<string, string> = {}
  for (const p of Object.keys(store.schemes)) {
    const s = store.schemes[p]!
    const f = s.folder || ''
    if (f === src || f.indexOf(src + '/') === 0) {
      const nf = dst + (f ? f.slice(src.length) : '')
      s.folder = nf
      s.id = schemeKey(nf, s.name)
      store.schemes[s.id] = s
      if (s.id !== p) {
        idMapping[p] = s.id
        delete store.schemes[p]
      }
    }
  }
  return {
    changed: true,
    schemeIdRemap: idMapping,
    ...(currentSchemeId && idMapping[currentSchemeId]
      ? { currentSchemeId: idMapping[currentSchemeId] }
      : {}),
  }
}

/** 重命名目录（保留子目录与方案顺序）；当前选中项随方案 ID 联动 */
export function applyRenameFolder(
  store: SchemeStore,
  oldPath: string,
  newName: string,
  currentSchemeId?: string | null,
): CatalogTransformOutcome {
  const trimmed = newName.trim()
  if (!trimmed || trimmed.includes('/')) return { changed: false }
  const op = normFolder(oldPath)
  if (!store.dirs[op]) return { changed: false }
  const parent = parentFolder(op)
  const np = schemePath(parent, trimmed)
  if (np !== op && store.dirs[np]) return { changed: false }
  const dirsToRename = Object.keys(store.dirs).filter((d) => d === op || d.indexOf(op + '/') === 0)
  for (const d of dirsToRename) {
    const nd = np + d.slice(op.length)
    store.dirs[nd] = store.dirs[d]!
    delete store.dirs[d]
  }
  const idMapping: Record<string, string> = {}
  const schemesToMove = Object.keys(store.schemes).filter((p) => {
    const f = store.schemes[p]?.folder || ''
    return f === op || f.indexOf(op + '/') === 0
  })
  for (const p of schemesToMove) {
    const s = store.schemes[p]!
    const nf = np + (s.folder ? s.folder.slice(op.length) : '')
    s.folder = nf
    const newKey = schemeKey(nf, s.name)
    s.id = newKey
    store.schemes[newKey] = s
    if (newKey !== p) {
      idMapping[p] = newKey
      delete store.schemes[p]
    }
  }
  return {
    changed: true,
    schemeIdRemap: idMapping,
    ...(currentSchemeId && idMapping[currentSchemeId]
      ? { currentSchemeId: idMapping[currentSchemeId] }
      : {}),
  }
}

// ===================== 旧同步入口（尚未切换的 Vue / 测试用） =====================

function writeIfChanged(store: SchemeStore, outcome: CatalogTransformOutcome): void {
  if (outcome.changed) writeStore(store)
}

export function saveDamageCalcHistory(entry: DamageCalcHistoryEntry): DamageCalcHistoryEntry[] {
  resetSchemeWriteFailed()
  const store = readStore()
  writeIfChanged(store, applySaveScheme(store, entry))
  return listAllDamageCalcHistory()
}

export function copyScheme(path: string): DamageCalcHistoryEntry[] {
  const store = readStore()
  writeIfChanged(store, applyCopyScheme(store, path))
  return listAllDamageCalcHistory()
}

/** 把方案复制到 targetFolder（整理模式粘贴用） */
export function duplicateSchemeToFolder(path: string, targetFolder: string): DamageCalcHistoryEntry[] {
  const store = readStore()
  writeIfChanged(store, applyCopyScheme(store, path, targetFolder))
  return listAllDamageCalcHistory()
}

export function renameScheme(path: string, name: string, folder?: string): boolean {
  const store = readStore()
  const outcome = applyRenameScheme(store, path, name, folder)
  writeIfChanged(store, outcome)
  return outcome.changed
}

export function moveScheme(path: string, targetFolder: string): DamageCalcHistoryEntry[] {
  const store = readStore()
  writeIfChanged(store, applyMoveScheme(store, path, targetFolder))
  return listAllDamageCalcHistory()
}

export function reorderScheme(path: string, dir: -1 | 1): DamageCalcHistoryEntry[] {
  const store = readStore()
  writeIfChanged(store, applyReorderScheme(store, path, dir))
  return listAllDamageCalcHistory()
}

export function reorderFolder(path: string, dir: -1 | 1): DamageCalcHistoryEntry[] {
  const store = readStore()
  writeIfChanged(store, applyReorderFolder(store, path, dir))
  return listAllDamageCalcHistory()
}

export function batchDeleteSchemes(paths: string[]): DamageCalcHistoryEntry[] {
  const store = readStore()
  writeIfChanged(store, applyBatchDelete(store, paths))
  return listAllDamageCalcHistory()
}

export function createFolder(folderPath: string): boolean {
  const store = readStore()
  const outcome = applyCreateFolder(store, folderPath)
  writeIfChanged(store, outcome)
  return outcome.changed
}

export function deleteFolder(folderPath: string): void {
  const store = readStore()
  writeIfChanged(store, applyDeleteFolder(store, folderPath))
}

/** 递归复制目录子树到 targetFolder（目标目录内无冲突命名） */
export function copyFolderTree(srcPath: string, targetFolder: string): DamageCalcHistoryEntry[] {
  const store = readStore()
  writeIfChanged(store, applyCopyFolderTree(store, srcPath, targetFolder))
  return listAllDamageCalcHistory()
}

/** 递归移动目录子树到 targetFolder */
export function moveFolderTree(srcPath: string, targetFolder: string): DamageCalcHistoryEntry[] {
  const store = readStore()
  writeIfChanged(store, applyMoveFolderTree(store, srcPath, targetFolder))
  return listAllDamageCalcHistory()
}

export function renameFolder(oldPath: string, newName: string): boolean {
  const store = readStore()
  const outcome = applyRenameFolder(store, oldPath, newName)
  writeIfChanged(store, outcome)
  return outcome.changed
}
/** 目录下直接子方案数 */
export function countSchemesInFolder(folderPath: string): number {
  const f = normFolder(folderPath)
  const store = readStore()
  return Object.values(store.schemes).filter((s) => (s.folder || '') === f).length
}

/** 目录下直接子目录数 */
export function countChildFolders(folderPath: string): number {
  return childFolders(readStore(), normFolder(folderPath)).length
}

// ===================== 当前方案高亮 =====================

export function getLoadedSchemeId(): string {
  try {
    return localStorage.getItem(LOADED_KEY) || ''
  } catch {
    return ''
  }
}

export function setLoadedSchemeId(id: string): void {
  try {
    if (id) localStorage.setItem(LOADED_KEY, id)
    else localStorage.removeItem(LOADED_KEY)
  } catch {
    /* ignore */
  }
}

export function findDamageCalcHistory(id: string): DamageCalcHistoryEntry | null {
  if (!id) return null
  return listAllDamageCalcHistory().find((entry) => entry.id === id) ?? null
}

/** 本页已见过 / 已写入的最新草稿时间戳（多标签页判断用） */
let lastSeenDraftSavedAt = 0

/** 草稿写入结果。调用方必须按结果提示用户 —— **不能静默丢数据** */
export type SaveWorkingDraftResult = 'ok' | 'failed' | 'stale'

/**
 * 把 `zzz-hp-damage-calc-draft` 的原始值解码为工作草稿（纯函数，不读写存储）。
 *
 * - `raw` 为 null 表示键缺失（没有草稿），返回 null；已存在但为空串、损坏 JSON、
 *   非对象容器、缺少 `teamSlots` 数组或 `slots` 结构无效时抛 `LegacyStorageDecodeError`
 *   （带来源键与可定位的方案 ID / 槽位索引），不再抛无来源的 TypeError；
 * - 历史可读取数据的容错保持等价：`slots` 缺失保持未知（恢复端据此取已加载方案的流程）、
 *   `panelState` 缺失或为 null 合法、`slots[].flow` 缺失按空流程处理，
 *   事件元素沿用 `normalizeFlowEventElements`。
 */
export function decodeLegacyWorkingDraft(raw: string | null): DamageCalcWorkingDraft | null {
  if (raw == null) return null
  if (raw === '') {
    throw new LegacyStorageDecodeError('draft', '已存在的值为空字符串，无法解释为工作草稿')
  }
  const parsed = migrateAttributeAnomalyNamingDeep(parseLegacyStorageJson(raw, 'draft'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new LegacyStorageDecodeError('draft', '草稿不是对象容器')
  }
  const draft = parsed as DamageCalcWorkingDraft
  const schemeId = typeof draft.loadedSchemeId === 'string' ? draft.loadedSchemeId : ''
  if (!Array.isArray(draft.teamSlots)) {
    throw new LegacyStorageDecodeError('draft', '草稿缺少 teamSlots 数组', [
      { id: schemeId, message: 'teamSlots' },
    ])
  }
  const rawSlots: unknown = draft.slots
  if (rawSlots != null && !Array.isArray(rawSlots)) {
    throw new LegacyStorageDecodeError('draft', '草稿 slots 不是数组', [
      { id: schemeId, message: 'slots' },
    ])
  }
  const issues: LegacyStorageDecodeIssue[] = []
  const slotList = (rawSlots ?? []) as unknown[]
  slotList.forEach((slot, index) => {
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
      issues.push({ index, id: schemeId, message: '草稿槽位不是对象' })
      return
    }
    const flow = (slot as { flow?: unknown }).flow
    if (flow != null && !Array.isArray(flow)) {
      issues.push({ index, id: schemeId, message: '槽位 flow 不是数组' })
    }
  })
  if (issues.length) {
    throw new LegacyStorageDecodeError('draft', formatLegacyDecodeIssues(issues), issues)
  }
  const { slots: decodedSlots, ...rest } = draft
  // 缺省 slots 不能落成自有属性 `slots: undefined`：否则落盘端会把它当成「有 slots」，
  // 丢失旧草稿「从命名方案补齐流程」与「显式空流程」的区别。
  if (!Array.isArray(decodedSlots)) return rest as DamageCalcWorkingDraft
  return {
    ...rest,
    slots: decodedSlots.map(slot => ({
      ...slot,
      flow: (slot.flow ?? []).map(normalizeFlowEventElements),
    })),
  }
}

/**
 * 只读不标记：给写入前的比较用（标记了就看不出「别的标签页写过」）。
 * 旧公开入口保留原有容错：键缺失 / 空串视为没有草稿，坏值整体兜底为 null。
 */
function readStoredDraft(): DamageCalcWorkingDraft | null {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(DRAFT_KEY)
  } catch {
    return null
  }
  if (raw == null || raw === '') return null
  try {
    return decodeLegacyWorkingDraft(raw)
  } catch {
    return null
  }
}

export function loadWorkingDraft(): DamageCalcWorkingDraft | null {
  const parsed = readStoredDraft()
  if (parsed) lastSeenDraftSavedAt = Math.max(lastSeenDraftSavedAt, parsed.savedAt || 0)
  return parsed
}

/**
 * 写工作草稿。**绝不静默丢数据**：
 * - 取不到面板快照的那次落盘（子组件已拆）不能抹掉已存快照 → 没带 `panelState` 就沿用旧的那份；
 * - 配额满 / 隐私模式写入失败 → 返回 `'failed'`（调用方必须提示，不能假装已保存）；
 * - 发现别的标签页写过更新的草稿 → **照样写**（拒绝写会让本页从此永久停止保存 = 更大的坑，
 *   独立复核实测过这一支），但返回 `'stale'` 让调用方提示「对方的改动可能被覆盖」。
 *
 * 注：判断只用草稿自带的 `savedAt`（不再另存 meta key —— 那会多出一个 key 和一类「meta 在、草稿不在」的坏状态）。
 */
export function saveWorkingDraft(draft: DamageCalcWorkingDraft): SaveWorkingDraftResult {
  try {
    const stored = readStoredDraft()
    const otherTabWroteNewer = !!stored && stored.savedAt > lastSeenDraftSavedAt
    const payload = draft.panelState ? draft : { ...draft, panelState: stored?.panelState ?? null }
    const normalizedPayload = { ...payload, slots: payload.slots?.map(slot => ({ ...slot, flow: (slot.flow ?? []).map(normalizeFlowEventElements) })) }
    localStorage.setItem(DRAFT_KEY, JSON.stringify(normalizedPayload))
    // 关键：无论是否 stale 都要把「已见时间戳」推进，否则下一次还会判 stale → 永久阻断
    lastSeenDraftSavedAt = Math.max(lastSeenDraftSavedAt, payload.savedAt || 0)
    return otherTabWroteNewer ? 'stale' : 'ok'
  } catch {
    return 'failed'
  }
}

export function clearWorkingDraft(): void {
  try {
    localStorage.removeItem(DRAFT_KEY)
  } catch {
    /* ignore */
  }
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
    missingGroupCount: 0,
    mode,
    legacyPack: false,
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

function attachMissingCounts(
  result: DamageCalcHistoryImportResult,
  schemes: Record<string, DamageCalcHistoryEntry>,
  snapshot: { customSkills: ReturnType<typeof loadCustomSkills>; customGroups: SkillGroup[] },
  presetGroupIds: Set<string>,
): DamageCalcHistoryImportResult {
  const missing = countMissingCustomRefs({
    schemes,
    customSkills: snapshot.customSkills,
    groups: snapshot.customGroups,
    presetGroupIds,
  })
  result.missingSkillCount = missing.missingSkillCount
  result.missingGroupCount = missing.missingGroupCount
  return result
}

type CustomSkillList = ReturnType<typeof loadCustomSkills>

interface ReplacedStorePreparationInput {
  store: SchemeStore
  customRaw: unknown
  legacyPack: boolean
  requestedId: string | null | undefined
  groupRaw: unknown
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
  const incoming = readImportedSkills(input.customRaw)
  if ('error' in incoming) return { error: emptyImportResult([incoming.error]) }
  // 先校验完整自建招式批次，任何写入（方案、组、草稿、招式）都在校验通过之后。
  let skills: CustomSkillList
  try {
    skills = normalizeCustomSkillBatchForWrite(incoming.skills)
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
  let groups: SkillGroup[] = input.readLocalGroups()
  if (input.hasGroups) {
    const parsedGroups = parseSkillGroupList(input.groupRaw)
    if (parsedGroups == null) {
      return { error: emptyImportResult(['技能组数据格式错误，未改动本机数据']) }
    }
    groups = groupsForCustomStore(parsedGroups, input.presetGroupIds)
  }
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
    missingSkillCount: 0,
    missingGroupCount: 0,
    pendingSkillTargetCount: countPendingSchemeSkillTargets(store.schemes) || undefined,
    mode: 'replace',
    legacyPack: input.legacyPack,
    loadedId: resolveImportedLoadedId(store, input.requestedId),
  }
  attachMissingCounts(report, store.schemes, { customSkills: skills, customGroups: groups }, input.presetGroupIds)
  return { store, skills, groups, replaceGroups: input.hasGroups, loadedId: report.loadedId, report }
}

/** 旧 localStorage 入口：把纯准备结果落到旧键（待处理语义与原先一致） */
function applyPreparedReplacedStore(prepared: ReplacedStorePreparation): void {
  if (prepared.replaceGroups) replaceCustomSkillGroups(prepared.groups)
  writeStore(prepared.store)
  replaceCustomSkills(prepared.skills)
  clearWorkingDraft()
  setLoadedSchemeId(prepared.loadedId)
}

function commitReplacedStore(
  store: SchemeStore,
  customRaw: unknown,
  legacyPack: boolean,
  requestedId: string | null | undefined,
  groupRaw: unknown,
  hasGroups: boolean,
  presetGroupIds: Set<string>,
): DamageCalcHistoryImportResult {
  const prepared = prepareReplacedStore({
    store,
    customRaw,
    legacyPack,
    requestedId,
    groupRaw,
    hasGroups,
    presetGroupIds,
    readLocalGroups: () => loadCustomSkillGroups(),
  })
  if ('error' in prepared) return prepared.error
  applyPreparedReplacedStore(prepared)
  return prepared.report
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
  knownGroups?: SkillGroup[]
  schemeIds?: string[]
}): DamageCalcHistoryExport {
  const store = input.store
  const knownGroups = input.knownGroups ?? []
  const selectedIds = new Set(
    (input.schemeIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean),
  )
  const selected =
    selectedIds.size > 0
      ? Object.fromEntries(Object.entries(store.schemes).filter(([id]) => selectedIds.has(id)))
      : store.schemes
  const { schemes, currentId, renamed } = projectLocalSchemesForExchange(selected, input.currentSchemeId, schemeKey)
  const dirs = selectedIds.size > 0 ? pruneDirsForSchemes(store.dirs, schemes) : store.dirs
  const skillGroups = buildExportedSkillGroups({
    customGroups: input.customGroups,
    knownGroups,
    schemes,
  })
  const warnings = collectExportWarnings({
    schemes,
    customSkills: input.customSkills,
    knownGroups: [...input.customGroups, ...knownGroups],
  })
  for (const { folder, name, exportedName } of renamed) {
    warnings.push(`同一位置的同名方案「${name}」（${folder || '/'}）在导出文件中另存为「${exportedName}」；未改动本机方案。`)
  }
  return {
    type: 'zzz-hp-schemes',
    version: Object.values(schemes).some(entry => entry.flowVariants !== undefined)
      ? MULTI_FLOW_SCHEME_PACK_VERSION : SCHEME_STORE_VERSION,
    exportedAt: Date.now(),
    dirs,
    schemes,
    currentId,
    customSkills: input.customSkills,
    skillGroups,
    warnings,
  }
}

export function exportDamageCalcHistory(
  knownGroups: SkillGroup[] = [],
  options: ExportDamageCalcHistoryOptions = {},
): string {
  const payload = buildDamageCalcHistoryPack({
    store: readStore(),
    currentSchemeId: getLoadedSchemeId(),
    customSkills: loadCustomSkills(),
    customGroups: loadCustomSkillGroups(),
    knownGroups,
    schemeIds: options.schemeIds,
  })
  // 导出与导入必须同口径：不承载招式条件的退役字段（如旧扁平 extraGains 里的
  // skillCategory）在这里剥掉，否则导出一次就再也导不回来。
  return JSON.stringify(stripInertRetiredSkillFields(payload), null, 2)
}

export interface ExportDamageCalcHistoryStorageOptions extends ExportDamageCalcHistoryOptions {
  storage?: CalculatorStorage
}

/**
 * IndexedDB 导出入口：`readFullSnapshot()` 同一只读事务读出方案库、当前方案、
 * 自建招式与组，输出与原方案包同口径。
 */
export async function exportDamageCalcHistoryFromStorage(
  knownGroups: SkillGroup[] = [],
  options: ExportDamageCalcHistoryStorageOptions = {},
): Promise<string> {
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const snapshot = await storage.readFullSnapshot()
  const payload = buildDamageCalcHistoryPack({
    store: snapshot.store,
    currentSchemeId: snapshot.currentSchemeId,
    customSkills: snapshot.customSkills,
    customGroups: snapshot.customGroups,
    knownGroups,
    schemeIds: options.schemeIds,
  })
  return JSON.stringify(stripInertRetiredSkillFields(payload), null, 2)
}

export interface ImportDamageCalcHistoryOptions {
  mode?: SchemePackImportMode
  presetGroupIds?: Iterable<string>
}

function readImportedSkills(
  raw: unknown,
): { skills: ReturnType<typeof loadCustomSkills> } | { error: string } {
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
  const { skills, conflictIds } = dedupeIncomingCustomSkills(parsed)
  if (conflictIds.length) {
    return { error: `自建招式 ID 冲突（${conflictIds.join('、')}），未改动本机数据` }
  }
  return { skills }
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
  data: Partial<DamageCalcHistoryExport>
  incomingSchemes: Record<string, DamageCalcHistoryEntry>
  incomingDirs: Record<string, SchemeFolderMeta>
  presetGroupIds: Set<string>
  localSkills: CustomSkillList
  localGroups: SkillGroup[]
}

interface MergedPackPreparation {
  matchesByIncomingKey: ReturnType<typeof mergeSchemeStores>['matchesByIncomingKey']
  store: SchemeStore
  skills: CustomSkillList
  groups: SkillGroup[]
  report: DamageCalcHistoryImportResult
}

interface MergedCatalogPreparation {
  skills: CustomSkillList
  groups: SkillGroup[]
  cleanedSchemes: Record<string, DamageCalcHistoryEntry>
  skillAdded: number
  groupAdded: number
  skillIdMap: Record<string, string>
  groupIdMap: Record<string, string>
  remappedSkills: number
  remappedGroups: number
}

/** 合并导入的自建招式/组与条目清洗：旧同步入口与 v3/v4 异步入口共用。 */
function prepareMergedCatalog(
  input: MergedPackPreparationInput,
): MergedCatalogPreparation | { error: DamageCalcHistoryImportResult } {
  const incoming = readImportedSkills(input.data.customSkills)
  if ('error' in incoming) return { error: emptyImportResult([incoming.error], 'merge') }
  const incomingGroups = parseSkillGroupList(input.data.skillGroups)
  if (incomingGroups == null) {
    return { error: emptyImportResult(['技能组数据格式错误，未改动本机数据'], 'merge') }
  }
  const skillMerge = mergeCustomSkills(input.localSkills, incoming.skills)
  const groupMerge = mergeCustomGroups({
    local: input.localGroups,
    incoming: incomingGroups,
    skillIdMap: skillMerge.idMap,
    presetIds: input.presetGroupIds,
  })
  const mergedSkills = applyOwnerGroupMap(skillMerge.skills, groupMerge.idMap, skillMerge.writtenIds)
  // 写入前校验合并后的完整自建招式批次与本机输入；非法批次不写方案、组或招式。
  let skills: CustomSkillList
  try {
    skills = normalizeCustomSkillBatchForWrite(mergedSkills)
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
    groupIdMap: groupMerge.idMap,
    remappedSkills: skillMerge.remapped,
    remappedGroups: groupMerge.remapped,
  }
}

/**
 * 合并导入的纯准备过程：冲突去重、引用重映射与待处理统计都在这里完成，不写存储。
 * 保留本机草稿与未选数据；旧同步入口与 IndexedDB 异步入口共用。
 */
function prepareMergedPack(
  input: MergedPackPreparationInput,
): MergedPackPreparation | { error: DamageCalcHistoryImportResult } {
  const catalog = prepareMergedCatalog(input)
  if ('error' in catalog) return catalog
  const merged = mergeSchemeStores({
    local: input.localStore,
    incomingDirs: input.incomingDirs,
    incomingSchemes: catalog.cleanedSchemes,
    skillIdMap: catalog.skillIdMap,
    groupIdMap: catalog.groupIdMap,
  })
  ensureOrders(merged.store)
  merged.store.version = SCHEME_STORE_VERSION
  const report: DamageCalcHistoryImportResult = {
    added: merged.added,
    skipped: merged.skippedIdentical + merged.skippedInvalid,
    errors: [],
    customSkillCount: catalog.skillAdded,
    customGroupCount: catalog.groupAdded,
    renamed: merged.renamed,
    remappedSkills: catalog.remappedSkills,
    remappedGroups: catalog.remappedGroups,
    missingSkillCount: 0,
    missingGroupCount: 0,
    pendingSkillTargetCount: countPendingSchemeSkillTargets(catalog.cleanedSchemes) || undefined,
    mode: 'merge',
    legacyPack: false,
    loadedId: input.currentSchemeId ?? '',
  }
  attachMissingCounts(report, merged.store.schemes, {
    customSkills: catalog.skills, customGroups: catalog.groups,
  }, input.presetGroupIds)
  return {
    store: merged.store,
    skills: catalog.skills,
    groups: catalog.groups,
    report,
    matchesByIncomingKey: merged.matchesByIncomingKey,
  }
}
type SchemeMergeMatchV4 =
  | { kind: 'added'; clientKey: string }
  | { kind: 'identical'; ids: string[] }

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
  const ensureDirectory = (folder: string, fallbackCreatedAt: number, meta?: SchemeFolderMeta) => {
    if (!folder || knownDirs.has(folder)) return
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
    const rewritten = rewriteScheme(raw, catalog.skillIdMap, catalog.groupIdMap)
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
        ids: identicalEntries.map((item) => item.id).filter(Boolean),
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
    missingGroupCount: 0,
    pendingSkillTargetCount: countPendingSchemeSkillTargets(catalog.cleanedSchemes) || undefined,
    mode: 'merge',
    legacyPack: false,
    loadedId: input.currentSchemeId ?? '',
  }
  attachMissingCounts(report, { ...localSchemes, ...plannedSchemes }, {
    customSkills: catalog.skills, customGroups: catalog.groups,
  }, input.presetGroupIds)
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

function mergeIncomingPack(
  data: Partial<DamageCalcHistoryExport>,
  incomingSchemes: Record<string, DamageCalcHistoryEntry>,
  incomingDirs: Record<string, SchemeFolderMeta>,
  presetGroupIds: Set<string>,
): DamageCalcHistoryImportResult {
  let localSkills: CustomSkillList
  try {
    localSkills = loadCustomSkills()
  } catch (error) {
    if (isCustomSkillMigrationRequiredError(error)) {
      // 合并导入要读本机现有招式；本机仍是迁移前旧格式时在返回结构内说明原因，原字节不动。
      return emptyImportResult(
        [`本机个人招式存储仍是迁移前旧格式（${error.ids.join('、')}），需要一次性迁移后才能合并导入；本机数据未改动`],
        'merge',
      )
    }
    throw error
  }
  const prepared = prepareMergedPack({
    localStore: readStore(),
    currentSchemeId: getLoadedSchemeId(),
    data,
    incomingSchemes,
    incomingDirs,
    presetGroupIds,
    localSkills,
    localGroups: loadCustomSkillGroups(),
  })
  if ('error' in prepared) return prepared.error
  writeStore(prepared.store)
  replaceCustomSkills(prepared.skills)
  replaceCustomSkillGroups(prepared.groups)
  return prepared.report
}

interface ParsedImportPack {
  data: Partial<DamageCalcHistoryExport>
  schemes: Record<string, DamageCalcHistoryEntry>
  dirs: Record<string, SchemeFolderMeta>
  legacyPack: boolean
  hasGroups: boolean
  currentId: string | null | undefined
  /** 原文件提交的条目数；null 表示没有有效的方案列表声明。 */
  sourceSchemeCount: number | null
}

function schemePackFormatError(data: Record<string, unknown>): string | undefined {
  if (data.type === 'zzz-hp-scheme-recovery' || data.type === 'zzz-hp-skill-flow-recovery') return '追溯文件不能作为方案库导入'
  if (Object.hasOwn(data, 'type') && data.type !== 'zzz-hp-schemes') {
    return '文件类型错误：不是 zzz-hp-schemes 方案库文件'
  }
  if (Object.hasOwn(data, 'version')) {
    const version = data.version
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > MULTI_FLOW_SCHEME_PACK_VERSION) {
      return '不支持这个方案库文件版本，未改动本机数据'
    }
  }
  return undefined
}

/** 方案包文本的纯解析：校验、退役字段拦截与旧数组迁移，不读写存储 */
function parseImportPackJson(
  json: string,
  mode: SchemePackImportMode,
): ParsedImportPack | { error: DamageCalcHistoryImportResult } {
  let parsed: unknown
  try {
    parsed = migrateAttributeAnomalyNamingDeep(JSON.parse(json))
  } catch {
    return { error: emptyImportResult(['JSON 解析失败，请检查文件格式'], mode) }
  }

  return parseImportPackData(parsed, mode)
}

function parseImportPackData(
  parsed: unknown,
  mode: SchemePackImportMode,
): ParsedImportPack | { error: DamageCalcHistoryImportResult } {
  if (containsRetiredSkillData(parsed)) {
    return { error: emptyImportResult([RETIRED_SKILL_DATA_MESSAGE], mode) }
  }

  if (Array.isArray(parsed)) {
    const migrated = migrateFromLegacyArray(parsed)
    return {
      data: {},
      schemes: migrated.schemes,
      dirs: migrated.dirs,
      legacyPack: true,
      hasGroups: false,
      currentId: null,
      sourceSchemeCount: parsed.length,
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    return { error: emptyImportResult(['文件类型错误：不是 zzz-hp-schemes 方案库文件'], mode) }
  }
  const formatError = schemePackFormatError(parsed as Record<string, unknown>)
  if (formatError) return { error: emptyImportResult([formatError], mode) }
  const data = parsed as Partial<DamageCalcHistoryExport> & { entries?: unknown[] }
  if (data.type !== 'zzz-hp-schemes' && !Array.isArray(data.entries) && !data.schemes) {
    return { error: emptyImportResult(['文件类型错误：不是 zzz-hp-schemes 方案库文件'], mode) }
  }

  const incomingDirs = { ...(data.dirs || {}) }
  let incomingSchemes: Record<string, DamageCalcHistoryEntry> = data.schemes || {}
  if (Array.isArray(data.entries)) {
    const migrated = migrateFromLegacyArray(data.entries)
    incomingSchemes = migrated.schemes
    for (const d of Object.keys(migrated.dirs)) {
      if (!incomingDirs[d]) incomingDirs[d] = migrated.dirs[d]!
    }
  }

  return {
    data,
    schemes: incomingSchemes,
    dirs: incomingDirs,
    legacyPack: !Object.prototype.hasOwnProperty.call(data, 'customSkills'),
    hasGroups: Object.prototype.hasOwnProperty.call(data, 'skillGroups'),
    currentId: data.currentId,
    sourceSchemeCount: Array.isArray(data.entries)
      ? data.entries.length
      : data.schemes && typeof data.schemes === 'object' && !Array.isArray(data.schemes)
        ? Object.keys(data.schemes).length
        : null,
  }
}

/** 覆盖导入清空本机方案库、自建招式、自建组（新包）和工作草稿。合并导入不删本机。 */
export function importDamageCalcHistory(
  json: string,
  options: ImportDamageCalcHistoryOptions = {},
): DamageCalcHistoryImportResult {
  const mode: SchemePackImportMode = options.mode === 'merge' ? 'merge' : 'replace'
  const presetGroupIds = new Set(
    [...(options.presetGroupIds ?? [])].map((id) => String(id).trim()).filter(Boolean),
  )
  const parsed = parseImportPackJson(json, mode)
  if ('error' in parsed) return parsed.error

  if (mode === 'merge') {
    return mergeIncomingPack(parsed.data, parsed.schemes, parsed.dirs, presetGroupIds)
  }

  const next = createEmptyStore()
  for (const d of Object.keys(parsed.dirs)) next.dirs[d] = parsed.dirs[d]!
  const ingested = ingestSchemes(next, parsed.schemes)
  const result = commitReplacedStore(
    next,
    parsed.legacyPack ? [] : parsed.data.customSkills,
    parsed.legacyPack,
    parsed.currentId,
    parsed.data.skillGroups,
    parsed.hasGroups,
    presetGroupIds,
  )
  if (!result.errors.length) {
    result.added = ingested.added
    result.skipped = ingested.skipped
  }
  return result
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

/** 覆盖导入的整库变更：删旧方案/目录/自建招式，写入包内全部内容并清空草稿 */
function buildReplacedStorageChanges(
  prepared: ReplacedStorePreparation,
  before: CalculatorStorageSnapshot,
): CalculatorStorageChanges {
  const changes: CalculatorStorageChanges = {
    schemes: {
      put: Object.values(prepared.store.schemes),
      delete: Object.keys(before.store.schemes).filter((id) => !prepared.store.schemes[id]),
    },
    directories: {
      put: Object.entries(prepared.store.dirs).map(([path, meta]) => ({
        path,
        createdAt: meta.createdAt,
        order: meta.order,
      })),
      delete: Object.keys(before.store.dirs).filter((path) => !prepared.store.dirs[path]),
    },
    draft: { draft: null },
    currentSchemeId: prepared.loadedId || null,
    customSkills: customCatalogChangeSet(before.customSkills, prepared.skills),
  }
  // 含 skillGroups 才替换组；旧包缺该字段时保留本机自建组。
  if (prepared.replaceGroups) {
    changes.customGroups = customCatalogChangeSet(before.customGroups, prepared.groups)
  }
  return changes
}

/** 合并导入的整库变更：只提交真正变化的记录，保留草稿与未选数据 */
function buildMergedStorageChanges(
  prepared: MergedPackPreparation,
  before: CalculatorStorageSnapshot,
  options: { currentSchemeId?: string | null } = {},
): CalculatorStorageChanges {
  const diff = diffSchemeStore(before.store, prepared.store)
  const changes: CalculatorStorageChanges = {
    schemes: diff.schemes,
    directories: diff.directories,
    customSkills: customCatalogChangeSet(before.customSkills, prepared.skills),
    customGroups: customCatalogChangeSet(before.customGroups, prepared.groups),
  }
  if (options.currentSchemeId !== undefined) changes.currentSchemeId = options.currentSchemeId
  return changes
}

function storageChangesHaveMutations(changes: CalculatorStorageChanges): boolean {
  return Boolean(
    (changes.quarantine?.length ?? 0) > 0 ||
    (changes.schemes?.put?.length ?? 0) > 0 ||
      (changes.schemes?.delete?.length ?? 0) > 0 ||
      (changes.directories?.put?.length ?? 0) > 0 ||
      (changes.directories?.delete?.length ?? 0) > 0 ||
      changes.draft !== undefined ||
      changes.currentSchemeId !== undefined ||
      (changes.customSkills?.put?.length ?? 0) > 0 ||
      (changes.customSkills?.delete?.length ?? 0) > 0 ||
      (changes.customGroups?.put?.length ?? 0) > 0 ||
      (changes.customGroups?.delete?.length ?? 0) > 0,
  )
}

/**
 * 整库写预期版本：调用方显式给的版本优先（冲突后按页面所见版本重试），
 * 否则用本次快照；覆盖导入还必须核对草稿版本。
 */
function packExpectedVersions(
  snapshot: CalculatorStorageSnapshot,
  explicit: ExpectedStorageVersions | undefined,
  mode: SchemePackImportMode,
): ExpectedStorageVersions {
  const expected: ExpectedStorageVersions = { ...explicit }
  if (expected.storeRevision == null) expected.storeRevision = snapshot.storeRevision
  if (mode === 'replace' && expected.draftRevision == null) {
    expected.draftRevision = snapshot.draftRevision
  }
  return expected
}

export interface DamageCalcHistoryStorageImportOptions extends ImportDamageCalcHistoryOptions {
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
  /** 共用预设目标正文的版本，避免重读时把同一路径下的新记录当成原件。 */
  committedTargetSchemeRevision?: number
}

interface RejectedImportScheme {
  sourceKey: string
  raw: unknown
  reason: SchemeQuarantineReason
}

/** 包级错误不写入；可识别的坏正文原样留存，不把整包清洗后的数据当作原始记录。 */
function parseIndexedDbImportPack(
  json: string,
  mode: SchemePackImportMode,
): (ParsedImportPack & { rejected: RejectedImportScheme[]; original: Record<string, unknown> }) |
  { error: DamageCalcHistoryImportResult } {
  let root: unknown
  try {
    root = JSON.parse(json)
  } catch {
    return { error: emptyImportResult(['JSON 解析失败，请检查文件格式'], mode) }
  }
  const original = isSchemeRecord(root) ? root : {}
  const legacy = Array.isArray(root) ? root : Array.isArray(original.entries) ? original.entries : null
  const modern = legacy === null && isSchemeRecord(original.schemes) ? original.schemes : null
  const formatError = schemePackFormatError(original)
  if (formatError) return { error: emptyImportResult([formatError], mode) }
  if (!legacy && !modern) {
    return { error: emptyImportResult(['文件缺少有效的方案列表，未改动本机数据'], mode) }
  }
  if (original.dirs != null && (!isSchemeRecord(original.dirs) || !Object.values(original.dirs).every(isSchemeRecord))) {
    return { error: emptyImportResult(['文件目录结构损坏，未改动本机数据'], mode) }
  }
  const rejected: RejectedImportScheme[] = []
  const modernEntries: [string, DamageCalcHistoryEntry][] = []
  const legacyEntries: DamageCalcHistoryEntry[] = []
  const packagePaths = new Set<string>()
  const entries: [string, unknown][] = legacy
    ? legacy.map((raw, i) => [`旧方案 #${i + 1}`, raw])
    : Object.entries(modern ?? {}).sort(([a], [b]) => Number(b.startsWith('s:/')) - Number(a.startsWith('s:/')))
  for (const [sourceKey, raw] of entries) {
    const reason = schemeQuarantineReason(raw)
    if (reason) {
      rejected.push({ sourceKey, raw, reason })
      continue
    }
    try {
      const entry = migrateAttributeAnomalyNamingDeep(raw) as DamageCalcHistoryEntry
      if (legacy) {
        if (!Object.keys(migrateFromLegacyArray([entry]).schemes).length) {
          rejected.push({ sourceKey, raw, reason: 'invalid-record' })
        } else {
          legacyEntries.push(entry)
        }
      } else {
        const path = schemeKeyToPath(sourceKey)
        const folder = normFolder(entry.folder || parentFolder(path))
        const name = entry.name || baseName(path)
        const key = schemeKey(folder, name)
        if (mode === 'replace' && packagePaths.has(key)) {
          rejected.push({ sourceKey, raw, reason: 'duplicate-path' })
          continue
        }
        // 验证旧字段归位；兼容字段的容错仍由原有清洗方法决定。
        sanitizeSchemeEntry(entry)
        packagePaths.add(key)
        modernEntries.push([sourceKey, entry])
      }
    } catch {
      rejected.push({ sourceKey, raw, reason: 'invalid-record' })
    }
  }
  const filtered = Array.isArray(root) ? legacyEntries : {
    ...original,
    ...(legacy ? { entries: legacyEntries, schemes: undefined } : { schemes: Object.fromEntries(modernEntries) }),
  }
  const parsed = parseImportPackData(migrateAttributeAnomalyNamingDeep(filtered), mode)
  if ('error' in parsed) return parsed
  return { ...parsed, sourceSchemeCount: entries.length, rejected, original }
}

function quarantineRecordsForImport(
  parsed: { rejected: RejectedImportScheme[]; original: Record<string, unknown> },
  snapshot: CalculatorStorageSnapshot,
): SchemeQuarantineRecord[] {
  const withLocalFallback = (incoming: unknown, local: unknown[]) => {
    const records = Array.isArray(incoming) ? incoming.filter(isSchemeRecord) : []
    const ids = new Set(records.map((record) => record.id))
    return [...records, ...local.filter((record) => isSchemeRecord(record) && !ids.has(record.id))]
  }
  const customSkills = withLocalFallback(parsed.original.customSkills, snapshot.customSkills)
  const skillGroups = withLocalFallback(parsed.original.skillGroups, snapshot.customGroups)
  const batch = createHistoryEntryId()
  return parsed.rejected.map(({ sourceKey, raw, reason }, i) => makeQuarantineRecord({
    id: `import:${batch}:${i}`, sourceKey, source: 'import', raw, reason, customSkills, skillGroups,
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
export async function importDamageCalcHistoryIntoStorage(
  json: string,
  options: DamageCalcHistoryStorageImportOptions = {},
): Promise<DamageCalcHistoryIndexedDbImportResult> {
  const mode: SchemePackImportMode = options.mode === 'merge' ? 'merge' : 'replace'
  const presetGroupIds = new Set(
    [...(options.presetGroupIds ?? [])].map((id) => String(id).trim()).filter(Boolean),
  )
  const parsed = parseIndexedDbImportPack(json, mode)
  if ('error' in parsed) return parsed.error

  const storage = options.storage ?? getDefaultCalculatorStorage()
  const snapshot = await storage.readFullSnapshot()
  const quarantine = quarantineRecordsForImport(parsed, snapshot)
  const quarantinedCount = quarantine.length || undefined
  if (quarantine.length && Object.keys(parsed.schemes).length === 0) {
    const expected = packExpectedVersions(snapshot, options.expected, mode)
    if (storage.usesSchemeIdentityV4) {
      await storage.commitSchemeIdentityBatchV4({ quarantine, expected })
    } else {
      await storage.commitChanges({ changes: { quarantine }, expected })
    }
    const detail = parsed.rejected.every(({ reason }) => reason === 'retired-skill-data')
      ? `；${RETIRED_SKILL_DATA_MESSAGE}` : ''
    return {
      ...emptyImportResult([`文件中没有可用方案，原方案库和草稿未改动${detail}`], mode),
      quarantinedCount,
    }
  }

  if (mode === 'merge') {
    if (storage.usesSchemeIdentityV4) {
      const prepared = prepareMergedPackV4({
        localStore: snapshot.store,
        currentSchemeId: snapshot.currentSchemeId,
        data: parsed.data,
        incomingSchemes: parsed.schemes,
        incomingDirs: parsed.dirs,
        presetGroupIds,
        localSkills: snapshot.customSkills,
        localGroups: snapshot.customGroups,
      })
      if ('error' in prepared) return prepared.error
      const changes = buildMergedV4BatchInput(prepared, snapshot, quarantine)
      const previousStoreRevision = snapshot.storeRevision
      const committedStoreRevision = v4BatchHasMutations(changes)
        ? (await storage.commitSchemeIdentityBatchV4({
          ...changes,
          expected: packExpectedVersions(snapshot, options.expected, 'merge'),
        })).storeRevision
        : previousStoreRevision
      return { ...prepared.report, quarantinedCount, previousStoreRevision, committedStoreRevision }
    }
    const prepared = prepareMergedPack({
      localStore: snapshot.store,
      currentSchemeId: snapshot.currentSchemeId,
      data: parsed.data,
      incomingSchemes: parsed.schemes,
      incomingDirs: parsed.dirs,
      presetGroupIds,
      localSkills: snapshot.customSkills,
      localGroups: snapshot.customGroups,
    })
    if ('error' in prepared) {
      return prepared.error
    }
    const changes = { ...buildMergedStorageChanges(prepared, snapshot), quarantine }
    const previousStoreRevision = snapshot.storeRevision
    const committedStoreRevision = storageChangesHaveMutations(changes)
      ? (await storage.commitChanges({
        changes,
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
    customRaw: parsed.legacyPack ? [] : parsed.data.customSkills,
    legacyPack: parsed.legacyPack,
    requestedId: parsed.currentId,
    groupRaw: parsed.data.skillGroups,
    hasGroups: parsed.hasGroups,
    presetGroupIds,
    readLocalGroups: () => snapshot.customGroups,
  })
  if ('error' in prepared) {
    return prepared.error
  }
  if (storage.usesSchemeIdentityV4) {
    const desiredDirPaths = new Set(Object.keys(prepared.store.dirs).map((path) => normFolder(path)))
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
          .filter((path) => path !== '' && !desiredDirPaths.has(path))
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
      ...changes,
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
  const report: DamageCalcHistoryImportResult = {
    ...prepared.report,
    added: ingested.added,
    skipped: ingested.skipped,
    quarantinedCount,
  }
  const committed = await storage.commitChanges({
    changes: { ...buildReplacedStorageChanges(prepared, snapshot), quarantine },
    expected: packExpectedVersions(snapshot, options.expected, 'replace'),
  })
  return { ...report, committedDraftRevision: committed.draftRevision, committedStoreRevision: committed.storeRevision }
}

async function useSharedSchemeIntoStorageV4(input: {
  preset: SharedSchemePackInput
  pack: ReturnType<typeof buildSharedSchemePack>
  storage: CalculatorStorage
  snapshot: CalculatorStorageSnapshot
  presetGroupIds: Set<string>
  options: DamageCalcHistorySharedSchemeOptions
}): Promise<DamageCalcHistorySharedSchemeResult> {
  const { preset, pack, storage, snapshot, presetGroupIds, options } = input
  const prepared = prepareMergedPackV4({
    localStore: snapshot.store,
    currentSchemeId: snapshot.currentSchemeId,
    data: pack as Partial<DamageCalcHistoryExport>,
    incomingSchemes: pack.schemes,
    incomingDirs: pack.dirs,
    presetGroupIds,
    localSkills: snapshot.customSkills,
    localGroups: snapshot.customGroups,
  })
  if ('error' in prepared) {
    return { ...prepared.error, reusedExisting: false }
  }
  const incomingKey = Object.keys(pack.schemes)[0]
  const match = incomingKey === undefined ? undefined : prepared.matchesByIncomingKey.get(incomingKey)
  const addedMatch = match?.kind === 'added' ? match : undefined
  const identical = match?.kind === 'identical'
    ? match.ids
      .map((id) => snapshot.store.schemes[id])
      .filter((row): row is DamageCalcHistoryEntry => row != null)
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
    expected: packExpectedVersions(snapshot, options.expected, 'merge'),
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
    committedTargetSchemeRevision: created
      ? created.schemeRevision
      : snapshot.schemeList.find((entry) => entry.id === existingPick?.id)?.revision,
    loadedId: pickedId,
    reusedExisting: !addedCreate,
  }
}

export interface DamageCalcHistorySharedSchemeOptions {
  storage?: CalculatorStorage
  presetGroupIds?: Iterable<string>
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
  const presetGroupIds = new Set(
    [...(options.presetGroupIds ?? [])].map((id) => String(id).trim()).filter(Boolean),
  )
  // 共用方案来自 Vue 响应式列表；沿用原导入路径的 JSON 边界，去掉嵌套代理后再交给 IndexedDB。
  const pack = JSON.parse(JSON.stringify(buildSharedSchemePack(preset))) as ReturnType<typeof buildSharedSchemePack>
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const snapshot = await storage.readFullSnapshot()
  if (storage.usesSchemeIdentityV4) {
    return useSharedSchemeIntoStorageV4({
      preset, pack, storage, snapshot, presetGroupIds, options,
    })
  }
  const prepared = prepareMergedPack({
    localStore: snapshot.store,
    currentSchemeId: snapshot.currentSchemeId,
    data: pack as Partial<DamageCalcHistoryExport>,
    incomingSchemes: pack.schemes,
    incomingDirs: pack.dirs,
    presetGroupIds,
    localSkills: snapshot.customSkills,
    localGroups: snapshot.customGroups,
  })
  if ('error' in prepared) {
    return { ...prepared.error, reusedExisting: false }
  }

  const incomingKey = Object.keys(pack.schemes)[0]
  const match = incomingKey === undefined ? undefined : prepared.matchesByIncomingKey.get(incomingKey)
  const addedId = match?.kind === 'added' ? match.id : undefined
  const addedPick = addedId === undefined ? undefined : prepared.store.schemes[addedId]
  const identical = match?.kind === 'identical'
    ? match.ids.map(id => prepared.store.schemes[id]).filter((row): row is DamageCalcHistoryEntry => row != null)
    : []
  const expectedName = incomingKey === undefined ? '' : pack.schemes[incomingKey]?.name.trim()
  const existingPick = identical.find(row => row.origin === 'preset' && row.sharedPresetId === preset.id)
    ?? identical.find(row => row.name === expectedName)
  const picked = addedPick ?? existingPick
  if (!picked) {
    return { ...emptyImportResult(['未找到可加载的共用方案，未改动本机数据'], 'merge'), reusedExisting: false }
  }

  if (addedPick) {
    prepared.store.schemes[addedPick.id] = {
      ...addedPick,
      origin: 'preset',
      sharedPresetId: preset.id,
    }
  }
  const changes = buildMergedStorageChanges(prepared, snapshot, { currentSchemeId: picked.id })
  const committed = await storage.commitChanges({
    changes,
    expected: packExpectedVersions(snapshot, options.expected, 'merge'),
  })
  return {
    ...prepared.report,
    committedDraftRevision: committed.draftRevision,
    committedStoreRevision: committed.storeRevision,
    committedTargetSchemeRevision: changes.schemes?.put?.some((entry) => entry.id === picked.id)
      ? committed.storeRevision : snapshot.schemeList.find((entry) => entry.id === picked.id)?.revision,
    loadedId: picked.id,
    reusedExisting: !addedPick,
  }
}
