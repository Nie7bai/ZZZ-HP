<script setup lang="ts">
import InfoTip from '@/components/common/InfoTip.vue'
import SchemeLegacyUpgradeDialog from '@/components/calculator/SchemeLegacyUpgradeDialog.vue'
import SchemeTeamDetails from '@/components/calculator/SchemeTeamDetails.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { chooseV6Flow, convertV6File, exportV6Original, previewV6Upgrade } from '@/utils/calculatorV6Upgrade'
import {
  detectLegacyArchiveSources,
  downloadArchiveJson,
  exportOriginalArchive,
  markLegacyAutoUpgradeDone,
} from '@/utils/calculatorStorageMigration'
import { convertLegacySchemeInput } from '@shared/legacySchemeConversion.js'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { AgentBuffDoc, DriveDiscBuffDoc, WengineBuffDoc } from '@/types/calculator'
import { summarizeSchemeTeam } from '@/utils/schemeTeamSummary'
import type { DamageCalcHistoryImportResult } from '@/types/damageCalcHistory'
import { fetchSharedSchemes, type SharedSchemeDoc } from '@/api/sharedSchemes'
import {
  catalogExpectedFromSnapshot,
  catalogNameConflictType,
  nextCatalogCreationName,
  copyCatalogScheme,
  createCatalogFolder,
  deleteCatalogFolder,
  deleteCatalogItems,
  listCatalogFolders,
  listCatalogSchemes,
  pasteCatalogItems,
  renameCatalogFolder,
  renameCatalogScheme,
  reorderCatalogFolder,
  reorderCatalogScheme,
  type CatalogItemTarget,
  type CatalogMutationResult,
  type CatalogSnapshot,
} from '@/utils/damageCalcCatalog'
import { StorageVersionConflictError, getDefaultCalculatorStorage, CalculatorV4WriteRejectedError } from '@/utils/calculatorStorage'
import type { CatalogDraftUnlink, ExpectedStorageVersions, SchemeListEntry } from '@/utils/calculatorStorage'
import type { SchemeSaveConflictView, SchemeSaveOutcome } from '@/types/schemeLibraryBridge'
import { useMaskClose } from '@/composables/useMaskClose'
import {
  baseName,
  exportDamageCalcHistoryFromStorage,
  exportQuarantinedScheme,
  formatDamageCalcHistoryTime,
  normFolder,
  parentFolder,
  schemePath,
} from '@/utils/damageCalcHistory'

import { schemeQuarantineReasonLabel } from '@/utils/schemeQuarantine'

/** 方案包导入 / 共用方案结果：成功时带数据层报告，冲突时保留所选内容等待再次提交 */
interface SchemePackOutcome {
  ok: boolean
  message?: string
  report?: DamageCalcHistoryImportResult
  reusedExisting?: boolean
  sharedPresetName?: string
  kind?: 'import' | 'shared'
  conflict?: boolean
}

interface SchemePackConflictView {
  message: string
  readOnly?: boolean
}

const props = defineProps<{
  arcade?: boolean
  /** 父组件在前序读盘就绪后取得的 IDB 目录快照（列表投影 + 目录 + 当前项 + 版本） */
  catalogSnapshot: CatalogSnapshot | null
  agents: AgentBuffDoc[]
  wengines: WengineBuffDoc[]
  driveDiscs: DriveDiscBuffDoc[]
  activeEntryId?: string
  message?: string
  /** 保存当前配置；等 IndexedDB 事务成功后才返回 ok */
  saveScheme: (payload: { name: string; folder: string; expectedFolderRevision: number; expected: ExpectedStorageVersions }) => Promise<SchemeSaveOutcome>
  /** 覆盖指定方案；核对这张卡片展示时的 revision */
  overwriteScheme: (id: string, expectedSchemeRevision: number, expected?: ExpectedStorageVersions) => Promise<SchemeSaveOutcome>
  /** 按 ID 读取一份 IDB 正文并应用 */
  loadScheme: (id: string) => Promise<SchemeSaveOutcome>
  /** 覆盖版本冲突：保留同一次写入，提供重新读取与明确重试 */
  saveConflict?: SchemeSaveConflictView | null
  retrySaveConflict?: () => Promise<SchemeSaveOutcome>
  reloadSaveConflict?: () => Promise<void>
  /** 等父组件刷新一次 IDB 目录快照（整理 / 目录操作成功后调用） */
  refreshCatalog: () => Promise<void>
  /** 清空当前页面配置；等 IndexedDB 当前引用实际更新成功后才清空内存 */
  clearLoaded: () => Promise<SchemeSaveOutcome>
  /** 本机文件合并 / 覆盖：父页面统一协调草稿暂停、版本核对与目标方案恢复 */
  previewImport: (json:string, mode:'replace'|'merge') => Promise<import('@/utils/damageCalcHistory').SchemeImportPreview>
  importSchemePack: (request: { json: string; mode: 'replace' | 'merge'; expected: ExpectedStorageVersions }) => Promise<SchemePackOutcome>
  /** 使用共用方案：父页面统一协调，数据层一次提交选中项与标记 */
  useSharedSchemePreset: (preset: SharedSchemeDoc) => Promise<SchemePackOutcome>
  /** 导入 / 共用方案冲突后按提示版本明确再次提交 */
  retrySchemePack: () => Promise<SchemePackOutcome>
  /** 导入 / 共用方案版本冲突视图（保留所选文件或预设） */
  packConflict?: SchemePackConflictView | null
}>()

const emit = defineEmits<{
  'clear-loaded': []
  /** 按事务实际发布的映射更新本页引用，不跟随另一页选中的方案。 */
  'catalog-items-deleted': [ids: readonly string[], unlink?: CatalogDraftUnlink]
}>()

const importMode = ref<'replace' | 'merge'>('replace')
/** 导出 / 导入 / 共用方案同一时段只跑一个，按钮真的开始后才置忙并防重复 */
const packBusy = ref(false)
const legacyDialogOpen = ref(false)
const legacyArchiveStatus = ref<{ hasV6: boolean; hasLegacy: boolean; legacySource: string } | null>(null)
async function withUpgradeStatus(run: () => Promise<void>) {
  if (packBusy.value) return
  packBusy.value = true
  try { await run() }
  catch (error) { reportAction('旧版操作未完成，原件未修改。' + String(error)) }
  finally { packBusy.value = false }
}

async function openLegacyDialog() {
  legacyDialogOpen.value = true
  legacyArchiveStatus.value = null
  try {
    legacyArchiveStatus.value = await detectLegacyArchiveSources()
  } catch {
    legacyArchiveStatus.value = { hasV6: false, hasLegacy: false, legacySource: '' }
  }
}

function upgradePresets() {
  const store = useCalculatorBuffStore()
  if (!store.skillTargetCatalogReady) throw new Error('招式目录尚未核实，请重新加载后重试')
  return { presetSkills: store.presetSkills, presetGroups: store.presetSkillGroups }
}

function upgradeV6Browser() {
  return withUpgradeStatus(async () => {
    // 先原样下载 v6 原件，预检失败（损坏、缺表等）时用户仍能取回原件恢复。
    downloadArchiveJson(await exportV6Original(), 'zzz-hp-v6-originals')
    const upgrade = await previewV6Upgrade({ ...upgradePresets(), chooseFlow: chooseV6Flow })
    const action = upgrade.merge
      ? '已有本机数据，将合并方案并保留本机草稿和当前项。'
      : '本机库为空，将恢复方案、当前项及可用的工作草稿。'
    confirmAlways({
      title: '升级浏览器旧方案库',
      message: '已下载 v6 原件备份。待处理 ' + upgrade.count + ' 份。' + action +
        '确认后请刷新页面读取新版库。' + upgrade.notices.join('；'),
      confirmText: '已备份，确认升级',
      importPreview: true,
    }, () => withUpgradeStatus(async () => {
      const report = await upgrade.commit()
      if (!report.errors.length) markLegacyAutoUpgradeDone('v6')
      reportAction(formatImportResult(report) + '。请刷新页面读取升级后的方案和草稿。')
    }))
  })
}

/** 手动把浏览器里更早的旧版原件转换成 v7 合并进新版库（先下载原件备份） */
function upgradeLegacyBrowserArchive() {
  return withUpgradeStatus(async () => {
    const status = await detectLegacyArchiveSources()
    if (!status.hasLegacy) throw new Error('未检测到更早的旧版浏览器原件')
    const archiveJson = await exportOriginalArchive()
    downloadArchiveJson(archiveJson, 'zzz-hp-originals')
    const store = useCalculatorBuffStore()
    const conversion = convertLegacySchemeInput(JSON.parse(archiveJson), {
      presetSkills: store.presetSkills,
      presetGroups: store.presetSkillGroups,
      presetAgents: props.agents.map((agent) => ({ id: agent.id, profession: agent.profession })),
    })
    if (conversion.error) throw new Error(conversion.error)
    if (!conversion.converted || !conversion.pack) throw new Error('旧版原件里没有可转换的方案库记录')
    const json = JSON.stringify(conversion.pack)
    const preview = await props.previewImport(json, 'merge')
    if (preview.errors.length) throw new Error([...conversion.notices, ...preview.errors].join('；'))
    const notices = [...conversion.notices, ...preview.notices]
    confirmAlways({
      title: '升级浏览器旧版方案库',
      message: '已下载旧版原件备份。将把浏览器里的旧方案转换后合并进新版库，已有方案保留。' +
        (notices.length ? '\n' + notices.join('\n') : ''),
      confirmText: '确认升级',
      importPreview: true,
    }, () => { void withUpgradeStatus(async () => {
      const outcome = await props.importSchemePack({ json, mode: 'merge', expected: preview.expected })
      applyPackOutcome(outcome, 'import')
      if (outcome.ok && !outcome.conflict) {
        markLegacyAutoUpgradeDone('legacy')
        await reloadCatalogSnapshot()
      }
    }) })
  })
}

function upgradeBrowserLegacy() {
  const status = legacyArchiveStatus.value
  if (!status) return
  legacyDialogOpen.value = false
  if (status.hasV6) {
    void upgradeV6Browser()
    return
  }
  if (status.hasLegacy) {
    void upgradeLegacyBrowserArchive()
    return
  }
  reportAction('未检测到浏览器里的旧方案库。')
}

/** 旧版文件统一入口：v6 文件先转 v7，旧版包 / 原件交给导入转换，再按合并导入 */
function upgradeLegacyFile(file: File) {
  legacyDialogOpen.value = false
  return withUpgradeStatus(async () => {
    const text = await file.text()
    let json = text
    let convertedNotices: string[] = []
    try {
      const parsed = JSON.parse(text)
      if (parsed?.type === 'zzz-hp-schemes' && Number(parsed.version) === 6) {
        const result = convertV6File(parsed, upgradePresets().presetSkills, chooseV6Flow)
        json = JSON.stringify(result.converted)
        convertedNotices = result.notices
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (!(error instanceof SyntaxError)) throw error
    }
    const preview = await props.previewImport(json, 'merge')
    const notices = [...convertedNotices, ...preview.notices]
    if (preview.errors.length) throw new Error([...notices, ...preview.errors].join('；'))
    confirmAlways({
      title: '导入旧版文件',
      message: `将把「${file.name}」转换后合并进新版库（不删除已有方案）。` +
        (notices.length ? '\n' + notices.join('\n') : ''),
      confirmText: '合并导入',
      importPreview: true,
    }, () => { void withUpgradeStatus(async () => {
      const outcome = await props.importSchemePack({ json, mode: 'merge', expected: preview.expected })
      applyPackOutcome(outcome, 'import')
      if (outcome.ok && !outcome.conflict) await reloadCatalogSnapshot()
    }) })
  })
}

// ============ 2次确认锁 + 自定义弹窗（替代浏览器原生 confirm / prompt） ============
const CONFIRM_KEY = 'zzz-hp-scheme-confirm'
const confirmEnabled = ref(true)
try {
  const cv = localStorage.getItem(CONFIRM_KEY)
  if (cv !== null) confirmEnabled.value = cv === '1'
} catch {
  /* 隐私模式 / 配额：读不到就用默认值 */
}

function toggleConfirmLock(e: Event) {
  confirmEnabled.value = (e.target as HTMLInputElement).checked
  try {
    localStorage.setItem(CONFIRM_KEY, confirmEnabled.value ? '1' : '0')
  } catch {
    /* 写不进去不影响本次会话 */
  }
}

interface PendingConfirm {
  title: string
  message: string
  danger?: boolean
  confirmText?: string
  cancelText?: string
  highlight?: string
  importPreview?: boolean
  onConfirm: () => void
}
const pendingConfirm = ref<PendingConfirm | null>(null)
const cancelButton = ref<HTMLButtonElement | null>(null)
let confirmTrigger: HTMLElement | null = null

function escapeHtml(s: string) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function confirmMessageHtml() {
  const p = pendingConfirm.value
  if (!p) return ''
  const escMsg = escapeHtml(p.message)
  if (!p.highlight) return escMsg
  const escHl = escapeHtml(p.highlight)
  return escMsg.split(escHl).join('<span class="scheme-confirm-hl">' + escHl + '</span>')
}

function confirmThen(opts: Omit<PendingConfirm, 'onConfirm'>, action: () => void) {
  if (!confirmEnabled.value) {
    action()
    return
  }
  pendingConfirm.value = { ...opts, onConfirm: action }
}

/** 不受二次确认锁影响，导入覆盖等破坏性操作必须走这层 */
function confirmAlways(opts: Omit<PendingConfirm, 'onConfirm'>, action: () => void) {
  pendingConfirm.value = { ...opts, onConfirm: action }
}

function closeConfirm() {
  pendingConfirm.value = null
}

// 遮罩点击关闭：只有「按下 + 松开都在遮罩上」才关，拖选文字出界松手不误关
const { onMaskPointerDown, onMaskClick } = useMaskClose(closeConfirm)

function runConfirm() {
  const fn = pendingConfirm.value?.onConfirm
  closeConfirm()
  if (fn) fn()
}

// ============ 状态 ============
const searchQuery = ref('')
// 搜索框：对齐 zzz-dev 的原生 oninput 做法——每次按键立即更新并强制刷新列表，
// 避免 Vue computed 对 searchQuery 的依赖偶发未被稳定收集导致"输 1 字符不搜、要 2 字符才搜"的错位。
function onSearchInput(e: Event) {
  const t = e.target as HTMLInputElement
  searchQuery.value = t.value
  revision.value++
}
// 安全网：searchQuery 变化时强制重算列表，确保任何响应式边界情况下都即时过滤
watch(searchQuery, () => {
  revision.value++
})
const currentFolder = ref('')
let destinationRemoved = false
let pasteDestination: CatalogSnapshot | undefined
let renameBasis: ExpectedStorageVersions | undefined
function folderItem(path: string): CatalogItemTarget {
  return { kind: 'folder', id: props.catalogSnapshot?.folderNodes[path]?.id ?? '', path }
}
function destinationAvailable() {
  if (!destinationRemoved) return true
  formMessage.value = '原目录已移除，请重新选择目的目录'
  return false
}
const modalOpen = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)
const formMessage = ref('')
/** 从伤害事件弹窗「新建方案」打开时为 true：保存成功后自动关闭方案库 */
const openedForEventSave = ref(false)

// ============ 共用方案（服务端预设）============
const libraryTab = ref<'mine' | 'presets'>('mine')
const sharedSchemes = ref<SharedSchemeDoc[]>([])
const sharedSearch = ref('')
const sharedCurrentFolder = ref('')
const sharedLoading = ref(false)
const sharedError = ref('')
let sharedLoaded = false

// ============ 浏览器站点存储用量（navigator.storage.estimate；拿不到可靠值就整体隐藏）============
interface StorageEstimateView {
  usageBytes: number
  quotaBytes: number
}

const storageEstimate = ref<StorageEstimateView | null>(null)

function formatStorageSizeMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

const storageUsageText = computed(() => {
  const estimate = storageEstimate.value
  if (!estimate) return ''
  return `已用 ${formatStorageSizeMiB(estimate.usageBytes)} / 浏览器站点额度 ${formatStorageSizeMiB(
    estimate.quotaBytes,
  )}`
})

/** 站点存储接近额度时提示；没有可靠估算值时不提示 */
const storageWarn = computed(() => {
  const estimate = storageEstimate.value
  if (!estimate || estimate.quotaBytes <= 0) return false
  return estimate.usageBytes / estimate.quotaBytes >= 0.9
})

/** 读取浏览器站点存储估算；不可用、缺字段或失败时清空，两处占用信息同时隐藏 */
async function refreshStorageEstimate(): Promise<void> {
  try {
    const estimate = await navigator.storage?.estimate?.()
    // 可靠估算要求 usage 有限且 ≥0、quota 有限且 >0；缺字段、NaN/Infinity 或异常值都整体隐藏读数
    const usage = estimate?.usage
    const quota = estimate?.quota
    if (
      typeof usage !== 'number' ||
      !Number.isFinite(usage) ||
      usage < 0 ||
      typeof quota !== 'number' ||
      !Number.isFinite(quota) ||
      quota <= 0
    ) {
      storageEstimate.value = null
      return
    }
    storageEstimate.value = { usageBytes: usage, quotaBytes: quota }
  } catch {
    storageEstimate.value = null
  }
}

// 数据版本计数器：父组件刷新 IDB 目录快照（props.catalogSnapshot 引用变化）或
// currentFolder / searchQuery 变化时，强制 subFolders / currentEntries 重算。
const revision = ref(0)

watch(
  () => props.catalogSnapshot,
  (now, previous) => {
    if (previous?.folderNodes && now?.folderNodes) {
      const paths = new Map(Object.entries(now.folderNodes).map(([path,node]) => [node.id,path]))
      let path = currentFolder.value
      const old = previous.folderNodes[path]
      while (path && !paths.has(previous.folderNodes[path]?.id ?? '')) path = parentFolder(path)
      currentFolder.value = paths.get(previous.folderNodes[path]?.id ?? '') ?? ''
      if (old && !paths.has(old.id)) {
        destinationRemoved = true
        formMessage.value = '原目录已移除，请重新选择目的目录'
      }
    }
    revision.value++
  },
)

// 整理模式
const manageMode = ref(false)
const arcadeManaging = computed(() => props.arcade && manageMode.value)
const selectedItems = ref<CatalogItemTarget[]>([])
const clipboard = ref<{
  op: 'copy' | 'cut'
  targets: CatalogItemTarget[]
  expected?: ExpectedStorageVersions
} | null>(null)

// 同一弹窗一次只提交一项新建；写入成功后再选中真实卡片的名字。
const creatingItem = ref(false)
const overwriting = ref(false)
const saving = computed(() => creatingItem.value || overwriting.value || packBusy.value)
const quickSaveTitle = computed(() => {
  const entry = loadedEntry()
  if (entry) return `更新「${entry.name}」 · ${entry.folder || '根目录'}`
  if (props.activeEntryId) return '当前方案不可用，请检查方案库'
  return `保存到${currentFolder.value || '根目录'}，然后编辑方案名`
})
const actionNotice = ref('')
let noticeTimer: ReturnType<typeof setTimeout> | undefined

function reportAction(text: string) {
  formMessage.value = text
  if (!props.arcade || modalOpen.value) return
  clearTimeout(noticeTimer)
  actionNotice.value = text
  noticeTimer = setTimeout(() => { actionNotice.value = '' }, 3000)
}

const saveNewSchemeButton = ref<HTMLButtonElement | null>(null)
const toolbarMenu = ref<HTMLDetailsElement | null>(null)

// 内联重命名
const renamingSchemePath = ref('')
const renamingSchemeValue = ref('')
const renamingFolder = ref('')
const renamingFolderValue = ref('')

// ============ 目录 / 方案变更统一执行（await IndexedDB 提交，成功后刷新一次）============
function describeCatalogFailure(error: unknown): string {
  if (error instanceof StorageVersionConflictError) {
    return '方案库已被其他标签页更新，已刷新当前目录，请确认最新内容后重新操作'
  }
  return error instanceof Error && error.message ? error.message : '方案库写入失败'
}

/**
 * 整理写入的预期版本（都取自界面当前展示的那份快照）：
 * - 单份方案操作传该方案在界面上的 revision；
 * - 目录树、排序与批量操作冻结当前列表及位置，按动作提取保护范围。
 * 数据层仍以 `damageCalcCatalog.ts` 的事务计划为准，这里只声明「基于哪份展示快照」。
 */
function entryDisplayName(id: string): string {
  return props.catalogSnapshot?.schemeList.find((entry) => entry.id === id)?.name || baseName(id)
}

function displayedSchemeExpected(id: string): ExpectedStorageVersions | undefined {
  const snapshot = props.catalogSnapshot
  if (!snapshot) return undefined
  const entry = snapshot.schemeList.find((item) => item.id === id)
  return catalogExpectedFromSnapshot(snapshot, {
    schemeIds: [id],
    ...(entry ? { folderPaths: [entry.folder] } : {}),
  })
}

function displayedCatalogExpected(): ExpectedStorageVersions | undefined {
  const snapshot = props.catalogSnapshot
  if (!snapshot) return undefined
  return catalogExpectedFromSnapshot(snapshot, {
    schemeIds: snapshot.schemeList.map((entry) => entry.id),
    folderPaths: Object.keys(snapshot.directories),
  })
}

/** 让父组件重新读取 IDB 目录快照；失败只回报布尔，不吞掉调用方的其它结果 */
async function reloadCatalogSnapshot(): Promise<boolean> {
  try {
    await props.refreshCatalog()
    return true
  } catch {
    return false
  }
}

/**
 * 统一执行一次目录/方案变更：
 * - await 对应 IndexedDB 调用，成功后刷新一次目录快照与站点存储估算；
 * - 版本冲突时先重读目录快照，保留输入、选择、剪贴板与当前草稿，只提示重新操作；
 * - 整理实际改到当前方案 ID 或删除当前方案时，把事务结果交给父组件跟随。
 */
async function runCatalogMutation(
  run: () => Promise<CatalogMutationResult>,
  describeSuccess: (result: CatalogMutationResult) => string,
): Promise<CatalogMutationResult | null> {
  try {
    const result = await run()
    if (result.deletedSchemeIds?.length) {
      emit('catalog-items-deleted', result.deletedSchemeIds, result.draftUnlink)
    }
    if (!(await reloadCatalogSnapshot())) {
      formMessage.value = '已保存，但目录刷新失败。请点「刷新目录」，无需重复操作'
      return result
    }
    void refreshStorageEstimate()
    formMessage.value = result.changed
      ? describeSuccess(result)
      : '未发生变化（可能已被其他标签页更新）'
    return result
  } catch (error) {
    if ((error instanceof StorageVersionConflictError || error instanceof CalculatorV4WriteRejectedError) && !(await reloadCatalogSnapshot())) {
      // 冲突后重读失败：明确要求手动刷新，避免继续用旧展示版本重试
      formMessage.value = '操作失败：方案库已被其他标签页更新，请点「刷新目录」读取最新版本后重新操作'
      return null
    }
    formMessage.value = `操作失败：${describeCatalogFailure(error)}`
    return null
  }
}

// ============ 打开 / 关闭 ============
let maskDownSelf = false
function onMaskMouseDown(e: MouseEvent) {
  maskDownSelf = e.target === e.currentTarget
}
function onMaskMouseUp(e: MouseEvent) {
  if (maskDownSelf && e.target === e.currentTarget) closeModal()
  maskDownSelf = false
}
function openModal() {
  actionNotice.value = ''
  modalOpen.value = true
  formMessage.value = ''
  openedForEventSave.value = false
  libraryTab.value = 'mine'
  sharedCurrentFolder.value = ''
  sharedSearch.value = ''
  void refreshStorageEstimate()
  void loadSharedSchemes()
  // 打开即重读目录快照：其他标签页的改动在这里生效，展示版本与数据库保持一致
  return reloadCatalogSnapshot()
}

/** 「刷新目录」入口：重读 IDB 目录快照后按界面展示的最新版本重新操作 */
async function refreshCatalogFromDisplay(): Promise<void> {
  formMessage.value = '正在读取最新方案库…'
  const reloaded = await reloadCatalogSnapshot()
  if (!reloaded) {
    formMessage.value = '刷新失败：未能重新读取方案库，请稍后重试'
    return
  }
  void refreshStorageEstimate()
  formMessage.value = '已读取最新方案库'
}

/** 预设区：首次打开时拉取；强制刷新按钮走 force */
async function loadSharedSchemes(force = false) {
  if (sharedLoading.value) return
  if (sharedLoaded && !force) return
  sharedLoading.value = true
  sharedError.value = ''
  try {
    sharedSchemes.value = await fetchSharedSchemes()
    sharedLoaded = true
  } catch (err) {
    sharedError.value = err instanceof Error ? err.message : '读取预设方案失败'
  } finally {
    sharedLoading.value = false
  }
}

function openPresetTab() {
  libraryTab.value = 'presets'
  sharedCurrentFolder.value = ''
  void loadSharedSchemes()
}

const sharedFolderIndex = computed(() => {
  const dirs = new Set<string>()
  const byFolder = new Map<string, SharedSchemeDoc[]>()
  for (const preset of sharedSchemes.value) {
    const folder = normFolder(preset.folder || '')
    const list = byFolder.get(folder) ?? []
    list.push(preset)
    byFolder.set(folder, list)
    let current = folder
    while (current) {
      dirs.add(current)
      current = parentFolder(current)
    }
  }
  return { dirs, byFolder }
})

const sharedSubFolders = computed(() => {
  const folder = sharedCurrentFolder.value
  const prefix = folder === '' ? '/' : `${folder}/`
  const children = new Set<string>()
  for (const dir of sharedFolderIndex.value.dirs) {
    if (!dir.startsWith(prefix)) continue
    const rest = dir.slice(prefix.length)
    const segment = rest.split('/')[0]
    if (segment) children.add(folder === '' ? `/${segment}` : `${folder}/${segment}`)
  }
  return [...children].sort((a, b) => a.localeCompare(b, 'zh-CN'))
})

const sharedEntriesInFolder = computed(() => {
  const q = sharedSearch.value.trim().toLowerCase()
  const list = sharedFolderIndex.value.byFolder.get(sharedCurrentFolder.value) ?? []
  return list
    .filter((preset) => !q || `${preset.name} ${preset.description}`.toLowerCase().includes(q))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN'))
})

const sharedBreadcrumbSegments = computed(() => {
  const parts = sharedCurrentFolder.value.split('/').filter(Boolean)
  return parts.map((name, index) => ({
    name,
    path: `/${parts.slice(0, index + 1).join('/')}`,
  }))
})

function sharedFolderCount(folder: string): number {
  let count = 0
  for (const [path, list] of sharedFolderIndex.value.byFolder) {
    if (path === folder || path.startsWith(`${folder}/`)) count += list.length
  }
  return count
}

function enterSharedFolder(path: string) {
  sharedCurrentFolder.value = path
}

/**
 * 使用预设：把它复制进本机方案库（必要时合并自建招式 / 技能组），再交给父组件加载。
 * 服务端预设本身不改；本机这份之后可正常改名 / 覆盖 / 删除。
 */
/** 使用预设：数据层一次提交复制与选中项，父页面随后按事务结果加载；失败保留页面。 */
async function useSharedScheme(preset: SharedSchemeDoc) {
  if (packBusy.value) return
  if (!preset.payload) {
    formMessage.value = '该预设缺少方案内容，无法使用'
    return
  }
  packBusy.value = true
  formMessage.value = `正在使用预设「${preset.name}」…`
  try {
    const outcome = await props.useSharedSchemePreset(preset)
    applyPackOutcome(outcome, 'shared', preset.name)
  } finally {
    packBusy.value = false
  }
}

/** 导入 / 共用方案结果的统一展示；冲突时保留所选文件或预设，等待明确再次提交 */
function applyPackOutcome(
  outcome: SchemePackOutcome,
  kind: 'import' | 'shared',
  presetName?: string,
) {
  if (outcome.conflict) {
    formMessage.value =
      outcome.message || '本机存档已被其他标签页更新，所选内容仍保留，请确认后再次提交'
    return
  }
  const report = outcome.report
  if (!outcome.ok || !report || report.errors.length) {
    formMessage.value = report?.errors.length
      ? formatImportResult(report)
      : outcome.message || '操作失败'
    return
  }
  if ((outcome.kind ?? kind) === 'shared') {
    const name = outcome.sharedPresetName || presetName || ''
    formMessage.value =
      (outcome.message || (outcome.reusedExisting
        ? `预设「${name}」已在本机方案中，已直接加载`
        : `已把预设「${name}」复制到我的方案并加载`)) + pendingImportHint(report)
    libraryTab.value = 'mine'
    return
  }
  formMessage.value = formatImportResult(report)
}

/** 冲突后按提示里的实际版本再次提交；仍冲突则更新提示并继续保留所选内容 */
async function handleRetryPackConflict() {
  if (packBusy.value) return
  packBusy.value = true
  formMessage.value = props.packConflict?.readOnly ? '正在读取已提交的存档…' : '正在再次提交…'
  try {
    const outcome = await props.retrySchemePack()
    applyPackOutcome(outcome, outcome.kind ?? 'import')
  } finally {
    packBusy.value = false
  }
}

function closeModal() {
  cancelImportPreview()
  modalOpen.value = false
  searchQuery.value = ''
  formMessage.value = ''
  openedForEventSave.value = false
  manageMode.value = false
  selectedItems.value = []
  clipboard.value = null
  renamingSchemePath.value = ''
  renamingFolder.value = ''
}

// ============ 保存（新建） ============
async function saveCurrent() {
  const snapshot = props.catalogSnapshot
  if (creatingItem.value || !snapshot || !destinationAvailable()) return
  const folder = currentFolder.value
  const name = nextCatalogCreationName(snapshot, folder, 'scheme')
  const fromEventSave = openedForEventSave.value
  creatingItem.value = true
  formMessage.value = '正在保存…'
  try {
    const result = await props.saveScheme({ name, folder, expected: catalogExpectedFromSnapshot(snapshot), expectedFolderRevision: snapshot.folderRevisions[folder] ?? 0 })
    formMessage.value = result.message || (result.ok ? '已保存' : '保存失败')
    if (!result.ok) return
    if (fromEventSave && openedForEventSave.value) {
      // 事件编辑的引导入口保持原行为：保存后回到事件弹窗。
      closeModal()
      return
    }
    await nextTick()
    if (!canRevealCreatedItem(folder)) return
    const entry = props.catalogSnapshot?.schemeList.find(
      (item) => item.folder === folder && item.name === name,
    )
    if (entry) startRenameScheme(entry)
  } catch (error) {
    formMessage.value = describeCatalogFailure(error)
  } finally {
    creatingItem.value = false
  }
}

function canRevealCreatedItem(folder: string) {
  if (!modalOpen.value || libraryTab.value !== 'mine' || currentFolder.value !== folder) return false
  searchQuery.value = ''
  return true
}

// ============ 加载 / 覆盖 ============
function loadEntry(id: string) {
  const name = props.catalogSnapshot?.schemeList.find((e) => e.id === id)?.name || '该方案'
  confirmThen(
    {
      title: '加载方案',
      message: `确认加载「${name}」？将覆盖当前计算页配置。`,
      danger: true,
      highlight: name,
    },
    async () => {
      formMessage.value = '正在加载…'
      const result = await props.loadScheme(id)
      if (!result.ok) {
        formMessage.value = result.message || '加载失败'
        return
      }
      formMessage.value = result.message || '已加载'
      closeModal()
    },
  )
}

/** 顶栏和库内按钮只认页面加载的 ID，不依赖当前目录、搜索结果或卡片顺序。 */
async function saveActiveScheme() {
  if (saving.value || pendingConfirm.value) return
  if (!props.activeEntryId) {
    // 新建后在真实卡片上改名，和库内「保存为新方案」一致。
    if (modalOpen.value) return
    const folder = currentFolder.value
    const ready = await openModal()
    if (!ready) formMessage.value = '读取方案库失败，请刷新目录后再保存'
    else if (modalOpen.value && libraryTab.value === 'mine' && currentFolder.value === folder
      && !props.activeEntryId && !saving.value) await saveCurrent()
    return
  }
  const entry = loadedEntry()
  if (!entry || props.saveConflict?.id === entry.id) {
    if (!modalOpen.value) void openModal()
    formMessage.value = entry && props.saveConflict ? props.saveConflict.message : '当前方案不可用，请刷新目录或保存为新方案'
    return
  }
  overwriteEntry(entry)
}

function overwriteEntry(entry: SchemeListEntry) {
  if (props.arcade && saving.value) return
  const id = entry.id
  const name = entry.name || '该方案'
  const updateCurrent = props.arcade && id === props.activeEntryId
  // 卡片点击时冻结目标 ID 与界面展示的正文版本；确认期间的位置/正文变化由事务核对。
  const expected = displayedSchemeExpected(id)
  const expectedSchemeRevision = props.catalogSnapshot?.schemeRevisions[id] ?? 0
  confirmThen(
    {
      title: updateCurrent ? '更新当前方案' : '覆盖保存方案',
      message: updateCurrent
        ? `确认更新「${name}」？\n将用当前配置覆盖「${entry.folder || '根目录'}」中的这份方案。`
        : `确认用当前配置覆盖「${name}」？原方案将被替换。`,
      confirmText: updateCurrent ? '确认更新' : '确认',
      danger: !updateCurrent,
      highlight: name,
    },
    async () => {
      overwriting.value = true
      formMessage.value = updateCurrent ? '正在更新…' : '正在覆盖…'
      try {
        const result = await props.overwriteScheme(id, expectedSchemeRevision, expected)
        if (!result.ok && props.arcade && !modalOpen.value) void openModal()
        reportAction(result.message || (result.ok ? '已覆盖' : '覆盖失败'))
      } catch (error) {
        reportAction(describeCatalogFailure(error))
      } finally {
        overwriting.value = false
      }
    },
  )
}

async function handleReloadConflict() {
  formMessage.value = '正在重新读取…'
  try {
    await props.reloadSaveConflict?.()
    formMessage.value = '已重新读取，确认后点「重试保存」。'
  } catch (error) {
    formMessage.value = describeCatalogFailure(error)
  }
}

async function handleRetryConflict() {
  formMessage.value = '正在重试保存…'
  const result = (await props.retrySaveConflict?.()) ?? { ok: false, message: '没有待重试的覆盖' }
  formMessage.value = result.message || (result.ok ? '已覆盖' : '覆盖失败')
}

// ============ 方案操作 ============
function deleteEntry(id: string) {
  const name = entryDisplayName(id)
  const expected = displayedSchemeExpected(id)
  confirmThen(
    {
      title: '删除方案',
      message: `确认删除「${name}」？本地未备份将无法找回。`,
      danger: true,
      highlight: name,
    },
    async () => {
      formMessage.value = '正在删除…'
      const result = await runCatalogMutation(
        () => deleteCatalogItems({ targets: [{ kind: 'scheme', id }], expected }),
        () => `已删除「${name}」`,
      )
      if (result) selectedItems.value = selectedItems.value.filter(item => item.kind !== 'scheme' || item.id !== id)
    },
  )
}

function copyEntry(id: string) {
  const name = entryDisplayName(id)
  void runCatalogMutation(
    () => copyCatalogScheme({ path: id, expected: displayedSchemeExpected(id) }),
    () => `已复制「${name}」`,
  )
}

function startRenameScheme(entry: SchemeListEntry) {
  renameBasis = displayedSchemeExpected(entry.id)
  renamingSchemePath.value = entry.id
  renamingSchemeValue.value = entry.name
  nextTick(() => {
    const el = document.querySelector<HTMLInputElement>('.scheme-rename-input')
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
    el?.select()
  })
}

function commitRenameScheme() {
  const id = renamingSchemePath.value
  const name = renamingSchemeValue.value.trim()
  renamingSchemePath.value = ''
  renamingSchemeValue.value = ''
  if (!id || !name) return
  const entry = props.catalogSnapshot?.schemeList.find((item) => item.id === id)
  if (name === (entry?.name || baseName(id))) return
  const folder = entry?.folder || parentFolder(id)
  const conflict = catalogNameConflictType(props.catalogSnapshot, folder, name, 'scheme')
  if (conflict === 'scheme') {
    formMessage.value = `当前目录下已存在同名方案「${name}」，请使用其他名称`
    return
  }
  void runCatalogMutation(
    () => renameCatalogScheme({ path: id, name, expected: renameBasis }),
    () => `方案已改名为「${name}」`,
  ).then((result) => {
    // 被拦后保留用户输入：恢复内联重命名，便于按刷新后的版本重新操作
    if (!result) {
      renamingSchemePath.value = id
      renamingSchemeValue.value = name
    }
  })
}

function moveOrder(path: string, dir: -1 | 1) {
  void runCatalogMutation(
    () => reorderCatalogScheme({ path, direction: dir, expected: displayedCatalogExpected() }),
    () => '已调整方案顺序',
  )
}

// ============ 目录操作 ============
// 列表与目录导航只读父组件给的 IDB 目录快照投影，不读旧键、不读方案正文。
const subFolders = computed(() => {
  void revision.value
  const snapshot = props.catalogSnapshot
  if (!snapshot) return []
  const q = searchQuery.value.trim().toLowerCase()
  return listCatalogFolders(snapshot, currentFolder.value).filter(
    (d) => !q || baseName(d).toLowerCase().includes(q),
  )
})

const currentEntries = computed<SchemeListEntry[]>(() => {
  void revision.value
  const snapshot = props.catalogSnapshot
  if (!snapshot) return []
  const q = searchQuery.value.trim().toLowerCase()
  return listCatalogSchemes(snapshot, currentFolder.value).filter((e) => {
    if (!q) return true
    return (e.name || '').toLowerCase().includes(q)
  })
})

/** 快照里的方案总数（用于空状态文案） */
const schemeCountTotal = computed(() => props.catalogSnapshot?.schemeList.length ?? 0)

function enterFolder(path: string) {
  currentFolder.value = path
  destinationRemoved = false
  if (clipboard.value) pasteDestination = displayedCatalogExpected()?.basis
}

// 整理模式下点击目录卡本体（非复选框、非重命名编辑中）→ 钻入该目录
// 参考 zzz-dev：目录可钻取，勾选仅由复选框负责；勾选跨目录保留，便于"父目录选方案→进子目录粘贴"
function onDirMetaClick(dir: string) {
  if (renamingFolder.value === dir) return
  enterFolder(dir)
}

// 整理模式下点击方案卡本体 → 勾选/取消（方案不可钻取）
function onSchemeMetaClick(entry: SchemeListEntry) {
  if (renamingSchemePath.value === entry.id) return
  if (manageMode.value) toggleSelect({ kind: 'scheme', id: entry.id })
}

async function startNewFolder() {
  const snapshot = props.catalogSnapshot
  if (creatingItem.value || !snapshot || !destinationAvailable()) return
  const folder = currentFolder.value
  const name = nextCatalogCreationName(snapshot, folder, 'dir')
  const path = schemePath(folder, name)
  creatingItem.value = true
  try {
    const result = await runCatalogMutation(
      () => createCatalogFolder({ path, expected: displayedCatalogExpected() }),
      () => '已新建目录「' + name + '」',
    )
    if (result?.changed && canRevealCreatedItem(folder)) startRenameFolder(path)
  } finally {
    creatingItem.value = false
  }
}

function deleteFolderByName(path: string) {
  const name = baseName(path)
  const snapshot = props.catalogSnapshot
  const schemeCount = snapshot ? listCatalogSchemes(snapshot, path).length : 0
  const dirCount = snapshot ? listCatalogFolders(snapshot, path).length : 0
  const expected = displayedCatalogExpected()
  confirmThen(
    {
      title: '删除目录',
      message:
        `确认删除目录「${name}」？将一并删除其下 ${schemeCount} 套方案` +
        (dirCount ? ` 及 ${dirCount} 个子目录` : '') +
        '，无法找回。',
      danger: true,
      highlight: name,
    },
    async () => {
      formMessage.value = '正在删除…'
      const result = await runCatalogMutation(
        () => deleteCatalogFolder({ path, expected }),
        () => `已删除目录「${name}」`,
      )
      if (!result) return
      selectedItems.value = selectedItems.value.filter(item => item.kind !== 'folder' || item.path !== path)
    },
  )
}

function startRenameFolder(path: string) {
  renameBasis = displayedCatalogExpected()
  renamingFolder.value = path
  renamingFolderValue.value = baseName(path)
  nextTick(() => {
    const el = document.querySelector<HTMLInputElement>('.folder-rename-input')
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
    el?.select()
  })
}

function commitRenameFolder() {
  const path = renamingFolder.value
  const name = renamingFolderValue.value.trim()
  renamingFolder.value = ''
  renamingFolderValue.value = ''
  if (!path || !name) return
  if (name === baseName(path)) return
  const conflict = catalogNameConflictType(props.catalogSnapshot, parentFolder(path), name, 'dir')
  if (conflict === 'dir') {
    formMessage.value = `当前目录下已存在同名目录「${name}」，请使用其他名称`
    return
  }
  void (async () => {
    const result = await runCatalogMutation(
      () => renameCatalogFolder({ path, name, expected: renameBasis }),
      () => `目录已改名为「${name}」`,
    )
    if (!result) {
      // 被拦后保留用户输入：恢复内联重命名，便于按刷新后的版本重新操作
      renamingFolder.value = path
      renamingFolderValue.value = name
      return
    }
  })()
}

// ============ 整理模式（批量管理） ============
function toggleManage() {
  manageMode.value = !manageMode.value
  if (!manageMode.value) {
    selectedItems.value = []
    clipboard.value = null
  }
}

function targetKey(item: CatalogItemTarget): string {
  return `${item.kind}:${item.id}`
}

function isSelected(target: CatalogItemTarget) {
  return selectedItems.value.some(item => targetKey(item) === targetKey(target))
}

function toggleSelect(target: CatalogItemTarget) {
  if (isSelected(target)) selectedItems.value = selectedItems.value.filter(item => targetKey(item) !== targetKey(target))
  else selectedItems.value = [...selectedItems.value, target]
}

function selectAllInFolder() {
  const here: CatalogItemTarget[] = [
    ...subFolders.value.map((path): CatalogItemTarget => folderItem(path)),
    ...currentEntries.value.map((e): CatalogItemTarget => ({ kind: 'scheme', id: e.id })),
  ]
  if (here.length > 0 && here.every(isSelected)) {
    const hereKeys = new Set(here.map(targetKey))
    selectedItems.value = selectedItems.value.filter(item => !hereKeys.has(targetKey(item)))
  } else {
    selectedItems.value = [...selectedItems.value, ...here.filter(item => !isSelected(item))]
  }
}

function batchDelete() {
  if (selectedItems.value.length === 0) return
  const targets = selectedItems.value.slice()
  const expected = displayedCatalogExpected()
  confirmThen(
    {
      title: '批量删除',
      message: `确认删除选中的 ${targets.length} 项（含其下方案/子目录）？本地未备份将无法找回。`,
      danger: true,
    },
    async () => {
      formMessage.value = '正在删除…'
      const result = await runCatalogMutation(
        () => deleteCatalogItems({ targets, expected }),
        result => `已删除 ${result.count} 项`,
      )
      if (!result) return
      selectedItems.value = []
      clipboard.value = null
    },
  )
}

function batchCopy() {
  if (selectedItems.value.length === 0) return
  pasteDestination = undefined
  clipboard.value = { op: 'copy', targets: selectedItems.value.slice(), expected: displayedCatalogExpected() }
  formMessage.value = `已复制 ${selectedItems.value.length} 项，切换到目标目录后点“粘贴”移动`
}

function batchCut() {
  if (selectedItems.value.length === 0) return
  pasteDestination = undefined
  clipboard.value = { op: 'cut', targets: selectedItems.value.slice(), expected: displayedCatalogExpected() }
  formMessage.value = `已剪切 ${selectedItems.value.length} 项，切换到目标目录后点“粘贴”移动`
}

function paste() {
  const pending = clipboard.value
  if (!pending) {
    formMessage.value = '剪贴板为空：请先复制或剪切方案/目录'
    return
  }
  const op = pending.op
  const targets = pending.targets
  const targetFolder = currentFolder.value
  if (!destinationAvailable()) return
  pasteDestination ??= displayedCatalogExpected()?.basis
  if (!pasteDestination || !pending.expected?.basis) return
  const expected = { ...pending.expected, destination: pasteDestination }
  void (async () => {
    formMessage.value = op === 'copy' ? '正在粘贴…' : '正在移动…'
    const result = await runCatalogMutation(
      () =>
        pasteCatalogItems({
          op,
          targets,
          targetFolder,
          expected,
        }),
      result => (op === 'copy' ? `已复制 ${result.count} 项` : `已移动 ${result.movedCount} 项`),
    )
    if (!result) return
    clipboard.value = null
    selectedItems.value = []
  })()
}

function moveDirOrder(path: string, dir: -1 | 1) {
  void runCatalogMutation(
    () => reorderCatalogFolder({ path, direction: dir, expected: displayedCatalogExpected() }),
    () => '已调整目录顺序',
  )
}

// ============ 路径面包屑 ============
const breadcrumbSegments = computed(() => {
  if (!currentFolder.value) return []
  const parts = currentFolder.value.split('/').filter(Boolean)
  return parts.map((seg, idx) => {
    const path = '/' + parts.slice(0, idx + 1).join('/')
    return { name: seg, path }
  })
})

function loadedEntry(): SchemeListEntry | undefined {
  if (!props.activeEntryId) return undefined
  return props.catalogSnapshot?.schemeList.find((e) => e.id === props.activeEntryId)
}

function jumpToLoadedFolder() {
  const e = loadedEntry()
  if (e) enterFolder(normFolder(e.folder || ''))
}

const clearLabel = computed(() => props.arcade ? '清空全部配置' : '清空当前配置')
/** 清空页面配置，不删除存档。1E 的全局清空始终先确认。 */
function clearLoadedScheme() {
  const confirm = props.arcade ? confirmAlways : confirmThen
  confirm(
    {
      title: clearLabel.value,
      message: props.arcade
        ? '队伍、邦布、面板、战斗条件和招式流程都会重置。\n方案库中已保存的方案不会受到影响。'
        : '确认清空当前页面的队伍、面板、额外 Buff、准备/流程和敌方配置？方案库里已保存的条目不会删除。',
      confirmText: clearLabel.value,
      danger: props.arcade,
    },
    async () => {
      formMessage.value = '正在清空…'
      const result = await props.clearLoaded()
      const message = result.ok && props.arcade ? '已清空全部配置，方案库存档已保留' : result.message
      reportAction(message || (result.ok ? '已清空当前页面配置' : '清空失败'))
    },
  )
}

// ============ 导出 / 导入 ============
function pendingImportHint(result: DamageCalcHistoryImportResult): string {
  const pending: string[] = []
  if (result.pendingSkillTargetCount) pending.push(result.pendingSkillTargetCount + ' 条增益的招式目标待补')
  if (result.missingSkillCount) pending.push('方案库有 ' + result.missingSkillCount + ' 处自建招式引用待补')
  if (result.missingSkillCount) pending.push('请将原方案与对应的自建招式一起导入')
  if (result.isolatedFlowWarnings?.length) {
    pending.unshift(...result.isolatedFlowWarnings, '载入对应方案，在流程列表的「不可用」处导出原文并自行重建')
  }
  return pending.length ? '。' + pending.join('。') : ''
}

function formatImportResult(result: DamageCalcHistoryImportResult): string {
  const isolatedHint = result.quarantinedCount
    ? `；已隔离 ${result.quarantinedCount} 条，可在「我的方案」导出追溯`
    : ''
  if (result.errors.length) return result.errors.join('；') + isolatedHint
  const pendingHint = pendingImportHint(result) + isolatedHint
  if (result.mode === 'merge') {
    const renameHint = result.renamed ? `（其中改名 ${result.renamed}）` : ''
    return `已合并 ${result.added} 个方案${renameHint}；自建招式 +${result.customSkillCount}，技能组 +${result.customGroupCount}，招式换号 ${result.remappedSkills}${pendingHint}`
  }
  return `已覆盖导入 ${result.added} 个方案、${result.customSkillCount} 条自建招式、${result.customGroupCount} 个技能组${pendingHint}`
}

function describePackFailure(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error ?? '未知错误')
}

async function downloadLocationEvidence(kind: string, id: string) {
  try {
    const evidence = await getDefaultCalculatorStorage().readDirectoryEvidence(kind, id)
    downloadJsonFile(JSON.stringify(evidence), 'zzz-hp-目录追溯-' + Date.now() + '.json')
  } catch (error) {
    formMessage.value = describeCatalogFailure(error)
  }
}

async function downloadQuarantinedScheme(id: string) {
  try {
    const json = await exportQuarantinedScheme(id)
    if (!json) {
      formMessage.value = '隔离记录不存在，暂时无法导出'
      return
    }
    downloadJsonFile(json, `zzz-hp-方案追溯-${Date.now()}.json`)
    formMessage.value = '已导出追溯文件，不是可直接导入的方案包'
  } catch {
    formMessage.value = '追溯文件导出失败，原记录仍保留'
  }
}

function downloadJsonFile(json: string, fileName: string) {
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  URL.revokeObjectURL(url)
}

function exportFileName(prefix = 'schemes') {
  return `zzz-hp-${prefix}-${new Date().toISOString().slice(0, 10)}.json`
}

function exportAll() {
  confirmThen(
    { title: '导出全部方案', message: '确认将当前方案库、自建招式和技能组导出为 JSON 文件？' },
    async () => {
      if (packBusy.value) return
      packBusy.value = true
      formMessage.value = '正在导出全部方案…'
      try {
        const json = await exportDamageCalcHistoryFromStorage()
        downloadJsonFile(json, exportFileName())
        const parsed = JSON.parse(json) as { warnings?: string[] }
        const n = parsed.warnings?.length ?? 0
        formMessage.value = n
          ? `已导出全部方案、自建招式和技能组（有 ${n} 条引用缺口，见文件 warnings）`
          : '已导出全部方案、自建招式和技能组'
      } catch (error) {
        formMessage.value = `导出失败：${describePackFailure(error)}`
      } finally {
        packBusy.value = false
      }
    },
  )
}
/** 选区 → 方案 id（选中目录时包含其下全部方案） */
function selectedSchemeIds(): string[] {
  const ids = new Set<string>()
  for (const target of selectedItems.value) {
    if (target.kind === 'scheme') {
      ids.add(target.id)
      continue
    }
    const path = target.path
    for (const entry of props.catalogSnapshot?.schemeList ?? []) {
      if (entry.folder === path || entry.folder.startsWith(`${path}/`)) ids.add(entry.id)
    }
  }
  return [...ids]
}

function exportSelected() {
  const ids = selectedSchemeIds()
  if (!ids.length) {
    formMessage.value = '所选目录里没有可导出的方案'
    return
  }
  confirmThen(
    {
      title: '导出所选方案',
      message: `确认导出选中的 ${ids.length} 个方案（连同其引用的自建招式 / 技能组）？`,
    },
    async () => {
      if (packBusy.value) return
      packBusy.value = true
      formMessage.value = `正在导出所选 ${ids.length} 个方案…`
      try {
        const json = await exportDamageCalcHistoryFromStorage({
          schemeIds: ids,
        })
        downloadJsonFile(json, exportFileName('schemes-selected'))
        const parsed = JSON.parse(json) as { warnings?: string[] }
        const n = parsed.warnings?.length ?? 0
        formMessage.value = n
          ? `已导出所选 ${ids.length} 个方案（有 ${n} 条引用缺口，见文件 warnings）`
          : `已导出所选 ${ids.length} 个方案`
      } catch (error) {
        formMessage.value = `导出失败：${describePackFailure(error)}`
      } finally {
        packBusy.value = false
      }
    },
  )
}
function triggerImport() {
  confirmAlways(
    {
      title: '导入会清空本机存档',
      message:
        '将删除本机全部方案（含准备招式、流程）、全部自建招式、自建技能组，以及当前工作草稿，再用文件内容替换。主题、账号、管理端登录不受影响。请先点「导出全部」在本地存档。确定已存档并继续？',
      danger: true,
      confirmText: '已存档，继续',
    },
    () => {
      confirmThen(
        {
          title: '再次确认导入',
          message: '确定清空本机方案、自建招式和自建技能组，然后选择导入文件？',
          danger: true,
        },
        () => {
          importMode.value = 'replace'
          fileInputRef.value?.click()
        },
      )
    },
  )
}

function triggerMergeImport() {
  confirmAlways(
    {
      title: '合并导入',
      message: '加到本机，不删除已有方案、自建招式和技能组。重名方案会改成「原名-复制」。',
      confirmText: '选择文件',
    },
    () => {
      importMode.value = 'merge'
      fileInputRef.value?.click()
    },
  )
}

// 每次选文件都创建独立的读取器，直到预览返回前，只有当前读取器可以释放忙状态。
let pendingImportReader: FileReader | null = null

function cancelImportPreview() {
  if (pendingConfirm.value?.importPreview) closeConfirm()
  const reader = pendingImportReader
  if (!reader) return
  pendingImportReader = null
  if (reader.readyState === FileReader.LOADING) reader.abort()
  packBusy.value = false
}

function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  const mode = importMode.value
  input.value = ''
  importMode.value = 'replace'
  if (!file || !modalOpen.value) return
  cancelImportPreview()
  if (packBusy.value || pendingConfirm.value) return
  const reader = new FileReader()
  pendingImportReader = reader
  packBusy.value = true
  reader.onerror = () => {
    if (pendingImportReader !== reader) return
    formMessage.value = file.name + '。' + (reader.error?.message || '文件读取失败')
    cancelImportPreview()
  }
  reader.onload = async () => {
    if (pendingImportReader !== reader) return
    const json = String(reader.result)
    let preview
    try {
      preview = await props.previewImport(json, mode)
      if (pendingImportReader !== reader || pendingConfirm.value) return
      if (preview.errors.length) {
        formMessage.value = file.name + '。' + preview.errors.join('；')
        return
      }
    } catch (error) {
      if (pendingImportReader === reader) formMessage.value = file.name + '。' + String(error)
      return
    } finally {
      if (pendingImportReader === reader) {
        pendingImportReader = null
        packBusy.value = false
      }
    }
    const {expected, notices} = preview
    const details = notices.length ? '\n' + notices.join('\n') : ''
    const run = async () => {
      if (packBusy.value) return
      packBusy.value = true
      formMessage.value =
        mode === 'merge' ? '正在合并导入…' : '正在覆盖导入…'
      try {
        const outcome = await props.importSchemePack({ json, mode, expected })
        applyPackOutcome(outcome, 'import')
      } finally {
        packBusy.value = false
      }
    }
    if (mode === 'merge') {
      confirmAlways(
        {
          title: '合并导入',
          message: `即将把「${file.name}」合并进本机。不删除已有方案。重名方案会改成「原名-复制」。${details}`,
          confirmText: '合并导入',
          highlight: file.name,
          importPreview: true,
        },
        run,
      )
    } else {
      confirmAlways(
        {
          title: '用文件覆盖本机',
          message: `即将用「${file.name}」替换本机全部方案、自建招式和自建技能组。此操作无法撤销。${details}`,
          danger: true,
          confirmText: '覆盖导入',
          highlight: file.name,
          importPreview: true,
        },
        run,
      )
    }
  }
  reader.readAsText(file)
}

// ============ 过滤 / 排序 / 显示 ============
const schemeTeamById = computed(() => {
  const lookup = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]))
  const names = {
    agents: lookup(props.agents),
    wengines: lookup(props.wengines),
    driveDiscs: lookup(props.driveDiscs),
  }
  return new Map(currentEntries.value.map((entry) => [entry.id, summarizeSchemeTeam(entry.teamSlots, names)]))
})

function dirStats(path: string) {
  const snapshot = props.catalogSnapshot
  if (!snapshot) return ''
  return `方案 ${listCatalogSchemes(snapshot, path).length} · 目录 ${listCatalogFolders(snapshot, path).length}`
}

// ============ 键盘 ============
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (pendingConfirm.value) {
    closeConfirm()
    return
  }
  if (modalOpen.value) closeModal()
}

watch(
  () => modalOpen.value,
  (isOpen) => {
    if (!pendingConfirm.value) {
      document.body.style.overflow = isOpen ? 'hidden' : ''
    }
  },
)

watch(pendingConfirm, (pending) => {
  if (pending) {
    document.body.style.overflow = 'hidden'
    if (props.arcade) {
      confirmTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
      void nextTick(() => cancelButton.value?.focus({ preventScroll: true }))
    }
    return
  }
  confirmTrigger?.focus({ preventScroll: true })
  confirmTrigger = null
  document.body.style.overflow = modalOpen.value ? 'hidden' : ''
})

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void refreshStorageEstimate()
})

onUnmounted(() => {
  cancelImportPreview()
  clearTimeout(noticeTimer)
  window.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})

defineExpose({
  openModal,
  closeModal,
  clearLoadedScheme,
  confirmAlways,
  quickSaveTitle,
  saving,
  saveActiveScheme,
  /** 打开方案库并带提示（例如：请先新建方案再保存事件）；层级高于事件弹窗 */
  openModalWithHint(hint: string) {
    modalOpen.value = true
    openedForEventSave.value = true
    formMessage.value = hint
    libraryTab.value = 'mine'
    void loadSharedSchemes()
    void nextTick(() => {
      const el = saveNewSchemeButton.value
      el?.focus()
      el?.scrollIntoView({ block: 'nearest' })
    })
  },
})
</script>

<template>
  <section id="damage-calc-history" class="history-section damage-anchor">
    <div
      class="history-trigger"
      role="button"
      tabindex="0"
      @click="openModal"
      @keydown.enter.prevent="openModal"
    >
      <header class="history-header">
        <div>
          <h2>
            方案库
            <InfoTip label="方案库说明" text="保存当前队伍与面板配置为方案，支持目录分组、搜索、整理、导出 / 导入全部。导入会清空本机方案和自建招式。存储使用浏览器站点存储（IndexedDB）。" />
          </h2>
          <p v-if="storageUsageText" class="history-desc">{{ storageUsageText }}</p>
        </div>
        <span class="history-open-hint" aria-hidden="true">›</span>
      </header>
      <div class="history-summary-bar">
        <div class="history-summary-text">
          <span class="history-summary-main">
            <template v-if="loadedEntry()">
              当前方案：{{ loadedEntry()?.name }} @ {{ loadedEntry()?.folder ? loadedEntry()?.folder : '根目录' }}
            </template>
            <template v-else>共 {{ schemeCountTotal }} 个方案</template>
          </span>
          <span v-if="catalogSnapshot?.quarantinedSchemes.length" class="history-summary-status">
            已隔离 {{ catalogSnapshot.quarantinedSchemes.length }} 条损坏方案
          </span>
          <span v-if="message" class="history-summary-status">{{ message }}</span>
        </div>
        <button
          type="button"
          class="loaded-clear"
          title="清空当前页面配置，不删除方案库里的存档"
          @click.stop="clearLoadedScheme"
        >
          {{ clearLabel }}
        </button>
      </div>
    </div>
  </section>

  <Teleport to="body">
    <div
      v-if="modalOpen"
      class="history-modal-overlay"
      :class="{ 'arc-scheme-library': arcade }"
      role="presentation"
      @mousedown="onMaskMouseDown"
      @mouseup="onMaskMouseUp"
    >
      <div
        class="history-modal scheme-modal"
        :class="{ manage: manageMode }"
        role="dialog"
        aria-modal="true"
        aria-label="方案库"
      >
        <header class="history-modal-header">
          <div class="history-title-area">
            <h2>
              方案库
              <InfoTip v-if="arcade" label="方案库说明" title="方案库">
                <dl class="arc-tip-guide">
                  <dt>更新</dt><dd>「更新当前方案」保存到已加载的方案。搜索和切换目录不会改变更新目标。</dd>
                  <dt>另存</dt><dd>「保存为新方案」在当前目录新建一份，保存在此浏览器中。</dd>
                  <dt>迁移</dt><dd>可导出全部方案，在其他浏览器中导入。</dd>
                  <dt>覆盖导入</dt><dd>会清空本机方案和自建招式，操作前请先备份。</dd>
                </dl>
              </InfoTip>
              <InfoTip v-else label="方案库说明" text="保存当前队伍与面板配置为方案，支持目录分组、搜索、整理、导出 / 导入全部。导入会清空本机方案和自建招式。存储使用浏览器站点存储（IndexedDB）。" />
            </h2>
            <p v-if="storageUsageText" class="history-modal-desc">{{ storageUsageText }}</p>
            <p v-if="formMessage || message" class="history-message scheme-header-message" role="status"
              :title="arcade ? formMessage || message : undefined">
              {{ formMessage || message }}
            </p>
            <p v-show="storageWarn" class="history-warn">浏览器站点存储接近额度，建议清理无用方案或「导出全部」备份于本地</p>
          </div>
          <div class="scheme-lib-tabs" role="tablist" aria-label="方案来源">
            <button
              type="button"
              class="scheme-lib-tab"
              :class="{ active: libraryTab === 'mine' }"
              role="tab"
              :aria-selected="libraryTab === 'mine'"
              @click="libraryTab = 'mine'"
            >
              我的方案
            </button>
            <button
              type="button"
              class="scheme-lib-tab"
              :class="{ active: libraryTab === 'presets' }"
              role="tab"
              :aria-selected="libraryTab === 'presets'"
              @click="openPresetTab"
            >
              预设方案
              <span v-if="sharedSchemes.length" class="tab-count">{{ sharedSchemes.length }}</span>
            </button>
          </div>
          <button type="button" class="history-modal-close" aria-label="关闭" @click="closeModal">
            ×
          </button>
        </header>

        <!-- 需要后续操作的冲突仍保留独立的重试入口。 -->
        <div v-if="packConflict || saveConflict" class="history-message-slot">
          <div v-if="packConflict" class="scheme-conflict-banner">
            <p>{{ packConflict.message }}</p>
            <button type="button" class="save-btn" :disabled="packBusy" @click="handleRetryPackConflict">
              {{ packConflict.readOnly ? '重试读取' : '再次提交' }}
            </button>
          </div>
          <div v-if="saveConflict" class="scheme-conflict-banner">
            <p>{{ saveConflict.message }}</p>
            <button type="button" class="save-btn" @click="handleReloadConflict">重新读取</button>
            <button type="button" class="save-btn" @click="handleRetryConflict">重试保存</button>
          </div>
        </div>

        <div v-show="libraryTab === 'mine'" class="scheme-mine-panel">
        <details v-if="catalogSnapshot?.issues?.length" class="scheme-quarantine">
          <summary>已隔离位置异常的目录或方案 · {{ catalogSnapshot.issues.length }} 条</summary>
          <ul>
            <li v-for="item in catalogSnapshot.issues" :key="item.kind + item.id">
              {{ item.kind === 'folder' ? '目录' : '方案' }} {{ item.id }} · {{ item.reason }}
              <button type="button" @click="downloadLocationEvidence(item.kind, item.id)">导出追溯</button>
            </li>
          </ul>
        </details>
        <details v-if="catalogSnapshot?.quarantinedSchemes.length" class="scheme-quarantine">
          <summary>已隔离（损坏） · {{ catalogSnapshot.quarantinedSchemes.length }} 条</summary>
          <p>隔离方案只读，不影响其他方案。可导出原始记录和已知依赖，用于离线追溯。</p>
          <ul>
            <li v-for="item in catalogSnapshot.quarantinedSchemes" :key="item.id">
              <span>
                {{ item.name }} · {{ item.detail || schemeQuarantineReasonLabel(item.reason) }}
                （{{ item.source === 'import' ? '文件导入' : '本机存档' }}：{{ item.sourceKey }}）
              </span>
              <button type="button" @click="downloadQuarantinedScheme(item.id)">导出追溯</button>
            </li>
          </ul>
        </details>
        <!-- 工具栏 -->
        <div class="scheme-toolbar">
          <span v-if="arcadeManaging" class="arc-selection-count" aria-live="polite">已选 {{ selectedItems.length }} 项</span>
          <input
            :value="searchQuery"
            type="text"
            class="field-input scheme-search"
            placeholder="搜索方案名 / 目录名…"
            @input="onSearchInput"
          />
          <template v-if="arcadeManaging">
            <button type="button" class="save-btn" title="全选或取消选择当前目录" @click="selectAllInFolder">全选</button>
            <button type="button" class="save-btn" :disabled="!selectedItems.length" @click="batchCopy">复制</button>
            <button type="button" class="save-btn" :disabled="!selectedItems.length" @click="batchCut">剪切</button>
          </template>
          <template v-else>
            <button
              type="button"
              class="save-btn scheme-mkdir"
              :disabled="creatingItem || !catalogSnapshot"
              @click="startNewFolder"
            >新建目录</button>
            <button
              ref="saveNewSchemeButton"
              type="button"
              class="save-btn scheme-save-new"
              :disabled="(arcade ? saving : creatingItem) || !catalogSnapshot"
              @click="saveCurrent"
            >保存为新方案</button>
            <button v-if="arcade" type="button" class="save-btn scheme-update"
              :disabled="saving || !activeEntryId" :title="activeEntryId ? quickSaveTitle : '请先加载或保存方案'"
              @click="saveActiveScheme">更新当前方案</button>
          </template>
          <button type="button" class="save-btn scheme-manage" :class="{ active: manageMode }" @click="toolbarMenu?.removeAttribute('open'); toggleManage()">
            {{ manageMode ? '退出整理模式' : '整理模式' }}
          </button>
          <button v-if="arcadeManaging" type="button" class="save-btn" :disabled="!clipboard" @click="paste">粘贴</button>
          <button v-else type="button" class="save-btn scheme-refresh" @click="toolbarMenu?.removeAttribute('open'); refreshCatalogFromDisplay()">刷新目录</button>
          <details ref="toolbarMenu" class="scheme-toolbar-menu">
            <summary class="save-btn">更多</summary>
            <div class="scheme-toolbar-menu-panel">
              <button type="button" class="save-btn" :disabled="packBusy"
                @click="toolbarMenu?.removeAttribute('open'); openLegacyDialog()">旧版方案升级…</button>
              <template v-if="arcadeManaging">
                <button type="button" class="save-btn" :disabled="packBusy || !selectedItems.length" @click="toolbarMenu?.removeAttribute('open'); exportSelected()">导出所选</button>
                <button type="button" class="save-btn batch-bdel" :disabled="!selectedItems.length" @click="toolbarMenu?.removeAttribute('open'); batchDelete()">删除所选</button>
              </template>
              <template v-else>
                <button type="button" class="save-btn scheme-export" :disabled="packBusy" @click="toolbarMenu?.removeAttribute('open'); exportAll()">导出全部</button>
                <button type="button" class="save-btn scheme-import" :disabled="packBusy" @click="toolbarMenu?.removeAttribute('open'); triggerImport()">导入全部</button>
                <button type="button" class="save-btn scheme-merge" :disabled="packBusy" @click="toolbarMenu?.removeAttribute('open'); triggerMergeImport()">合并导入</button>
              </template>
              <label
                class="scheme-lock"
                :class="{ on: confirmEnabled }"
                :title="confirmEnabled ? '已开启：删除 / 加载 / 覆盖 / 导入 / 导出 等动作会二次确认。点此关闭则可直接执行' : '已关闭：删除 / 加载 / 覆盖 / 导入 / 导出 等动作将直接执行，无二次确认。点此开启更安全'"
              >
                <input type="checkbox" :checked="confirmEnabled" @change="toggleConfirmLock" />
                <span class="lock-track" aria-hidden="true"><span class="lock-knob"></span></span>
                <span class="lock-text">{{ confirmEnabled ? '二次确认·开' : '二次确认·关' }}</span>
              </label>
            </div>
          </details>
          <input
            ref="fileInputRef"
            type="file"
            accept="application/json,.json"
            class="scheme-file-input"
            @change="onFilePicked"
          />
        </div>

        <!-- 整理模式批量栏 -->
        <div v-if="manageMode && !arcade" class="scheme-batch">
          <span class="batch-count">已选 {{ selectedItems.length }} 项</span>
          <button type="button" class="batch-btn" @click="selectAllInFolder">全部选择</button>
          <button
            type="button"
            class="batch-btn batch-bexport"
            :disabled="packBusy || !selectedItems.length"
            @click="exportSelected"
          >
            导出所选
          </button>
          <button type="button" class="batch-btn batch-bdel" @click="batchDelete">删除</button>
          <button type="button" class="batch-btn batch-bcopy" @click="batchCopy">复制</button>
          <button type="button" class="batch-btn batch-bcut" @click="batchCut">剪切</button>
          <button
            type="button"
            class="batch-btn batch-bpaste"
            :disabled="!clipboard"
            @click="paste"
          >
            粘贴
          </button>
        </div>

        <div class="scheme-context-row">
        <!-- 路径面包屑 -->
        <nav class="scheme-breadcrumb" aria-label="方案库目录路径">
          <button
            type="button"
            class="bc-seg"
            :class="{ current: currentFolder === '' }"
            @click="enterFolder('')"
          >
            根目录
          </button>
          <template v-for="seg in breadcrumbSegments" :key="seg.path">
            <span class="bc-sep">/</span>
            <button
              type="button"
              class="bc-seg"
              :class="{ current: currentFolder === seg.path }"
              @click="enterFolder(seg.path)"
            >
              {{ seg.name }}
            </button>
          </template>
          <span class="bc-count">{{ subFolders.length + currentEntries.length }} 项</span>
        </nav>

        <!-- 当前方案指示 -->
        <div v-if="arcade || activeEntryId" class="scheme-loaded-indicator">
          <div v-if="arcade && !activeEntryId" class="scheme-loaded-main">尚未载入方案</div>
          <div v-else class="scheme-loaded-main" :title="arcade ? quickSaveTitle : undefined">
            <span class="loaded-description">
              <span class="loaded-label">当前方案：</span><b>{{ loadedEntry()?.name || (arcade ? '方案不可用' : '') }}</b>
              <span v-if="!arcade || loadedEntry()" class="loaded-folder">
                @ {{ loadedEntry()?.folder ? loadedEntry()?.folder : '根目录' }}
              </span>
            </span>
            <button v-if="loadedEntry()" type="button" class="loaded-jump" @click="jumpToLoadedFolder">
              [跳转到目录]
            </button>
          </div>
          <button type="button" class="loaded-clear" @click="clearLoadedScheme">
            {{ clearLabel }}
          </button>
        </div>

        </div>

        <!-- 卡片网格 -->
        <div class="scheme-grid-wrap">
          <div v-if="subFolders.length === 0 && currentEntries.length === 0" class="history-empty">
            {{ schemeCountTotal ? '此目录暂无方案。' : '暂无方案，点击「保存为新方案」开始。' }}
          </div>

          <ul v-else class="scheme-list" role="list">
            <!-- 目录卡片 -->
            <li
              v-for="dir in subFolders"
              :key="dir"
              class="scheme-dir-card"
              :class="{ manage: manageMode }"
            >
              <div class="scheme-card-main">
                <label v-if="manageMode" class="scheme-check-wrap" @click.stop>
                  <input
                    type="checkbox"
                    class="scheme-check"
                    :checked="isSelected(folderItem(dir))"
                    @change="toggleSelect(folderItem(dir))"
                  />
                </label>
                <div class="scheme-meta dir-meta" @click="onDirMetaClick(dir)">
                  <div class="dir-head">
                    <span class="dir-icon">📁</span>
                    <input
                      v-if="renamingFolder === dir"
                      v-model="renamingFolderValue"
                      type="text"
                      class="field-input folder-rename-input"
                      aria-label="目录名称"
                      maxlength="40"
                      @keyup.enter="commitRenameFolder"
                      @keyup.esc="renamingFolder = ''"
                      @blur="commitRenameFolder"
                    />
                    <div v-else class="dir-title">
                      <span class="dir-tag">目录</span>
                      <span class="scheme-name" :title="baseName(dir)">{{ baseName(dir) }}</span>
                    </div>
                  </div>
                  <span class="scheme-stats">{{ dirStats(dir) }}</span>
                </div>
              </div>
              <div v-if="manageMode" class="order-ctrls">
                <button type="button" class="order-btn" title="前移" @click="moveDirOrder(dir, -1)">▲</button>
                <button type="button" class="order-btn" title="后移" @click="moveDirOrder(dir, 1)">▼</button>
              </div>
              <div v-else class="scheme-actions">
                <button type="button" class="card-btn card-rename" @click="startRenameFolder(dir)">改名</button>
                <button type="button" class="card-btn card-del" @click="deleteFolderByName(dir)">删除</button>
              </div>
            </li>

            <!-- 方案卡片 -->
            <li
              v-for="entry in currentEntries"
              :key="entry.id"
              class="scheme-card"
              :class="{
                'scheme-loaded': entry.id === activeEntryId,
                manage: manageMode,
              }"
            >
              <div class="scheme-card-main">
                  <label v-if="manageMode" class="scheme-check-wrap" @click.stop>
                    <input
                      type="checkbox"
                      class="scheme-check"
                      :checked="isSelected({ kind: 'scheme', id: entry.id })"
                      @change="toggleSelect({ kind: 'scheme', id: entry.id })"
                    />
                  </label>
                  <div class="scheme-meta" @click="onSchemeMetaClick(entry)">
                    <div class="scheme-name-row">
                      <span v-if="entry.id === activeEntryId" class="scheme-cur-tag">当前</span>
                      <span
                        v-if="entry.origin === 'preset'"
                        class="scheme-preset-tag"
                        title="从共用方案复制的副本"
                      >预设副本</span>
                      <input
                        v-if="renamingSchemePath === entry.id"
                        v-model="renamingSchemeValue"
                        type="text"
                        class="field-input scheme-rename-input"
                        aria-label="方案名称"
                        maxlength="40"
                        @keyup.enter="commitRenameScheme"
                        @keyup.esc="renamingSchemePath = ''"
                        @blur="commitRenameScheme"
                      />
                      <span v-else class="scheme-name" :title="entry.name">{{ entry.name }}</span>
                      <span class="scheme-card-details" @click.stop>
                        <InfoTip
                          label="查看方案详情"
                          :title="entry.name"
                          :text="formatDamageCalcHistoryTime(entry.savedAt) + ' · 事件 ' + entry.stats.skillN"
                        >
                          <SchemeTeamDetails :members="schemeTeamById.get(entry.id) ?? []" />
                        </InfoTip>
                      </span>
                    </div>
                    <ul v-if="schemeTeamById.get(entry.id)?.length" class="scheme-team" aria-label="队伍与音擎">
                      <li v-for="member in schemeTeamById.get(entry.id)" :key="member.index" class="scheme-team-member">
                        {{ member.badge }}
                      </li>
                    </ul>
                  </div>
                </div>
                <div v-if="manageMode" class="order-ctrls">
                  <button type="button" class="order-btn" title="前移" @click="moveOrder(entry.id, -1)">▲</button>
                  <button type="button" class="order-btn" title="后移" @click="moveOrder(entry.id, 1)">▼</button>
                </div>
                <div v-else class="scheme-actions">
                  <button type="button" class="card-btn card-save" :disabled="arcade && saving" title="用当前配置覆盖此方案" @click="overwriteEntry(entry)">覆盖此方案</button>
                  <button type="button" class="card-btn card-load" @click="loadEntry(entry.id)">加载</button>
                  <button type="button" class="card-btn card-copy" @click="copyEntry(entry.id)">复制</button>
                  <button type="button" class="card-btn card-rename" @click="startRenameScheme(entry)">改名</button>
                  <button type="button" class="card-btn card-del" @click="deleteEntry(entry.id)">删除</button>
                </div>
            </li>
          </ul>
        </div>
        </div>

        <div v-if="libraryTab === 'presets'" class="shared-scheme-panel">
          <div class="shared-scheme-toolbar">
            <input
              v-model="sharedSearch"
              type="text"
              class="field-input scheme-search"
              placeholder="搜索当前目录预设"
            />
            <button
              type="button"
              class="save-btn"
              :disabled="sharedLoading"
              @click="loadSharedSchemes(true)"
            >
              {{ sharedLoading ? '刷新中…' : '刷新' }}
            </button>
          </div>

          <nav class="scheme-breadcrumb" aria-label="预设目录路径">
            <button
              type="button"
              class="bc-seg"
              :class="{ current: sharedCurrentFolder === '' }"
              @click="enterSharedFolder('')"
            >
              全部预设
            </button>
            <template v-for="seg in sharedBreadcrumbSegments" :key="seg.path">
              <span class="bc-sep">/</span>
              <button
                type="button"
                class="bc-seg"
                :class="{ current: sharedCurrentFolder === seg.path }"
                @click="enterSharedFolder(seg.path)"
              >
                {{ seg.name }}
              </button>
            </template>
            <span class="bc-count">
              {{ sharedSubFolders.length + sharedEntriesInFolder.length }} 项
            </span>
          </nav>

          <p v-if="sharedError" class="history-warn">{{ sharedError }}</p>
          <p v-else-if="sharedLoading && !sharedSchemes.length" class="history-empty">
            正在读取预设方案…
          </p>
          <div
            v-else-if="!sharedSubFolders.length && !sharedEntriesInFolder.length"
            class="history-empty"
          >
            {{
              sharedSearch.trim()
                ? '当前目录没有匹配的预设方案。'
                : sharedSchemes.length
                  ? '此目录暂无预设方案。'
                  : '管理员暂未发布预设方案。'
            }}
          </div>
          <ul v-else class="scheme-list shared-scheme-list" role="list">
            <li
              v-for="dir in sharedSubFolders"
              :key="dir"
              class="scheme-dir-card"
            >
              <div class="scheme-card-main">
                <div class="scheme-meta dir-meta" @click="enterSharedFolder(dir)">
                  <div class="dir-head">
                    <span class="dir-icon">📁</span>
                    <div class="dir-title">
                      <span class="dir-tag">目录</span>
                      <span class="scheme-name" :title="baseName(dir)">{{ baseName(dir) }}</span>
                    </div>
                  </div>
                  <div class="scheme-time placeholder-line">&nbsp;</div>
                  <span class="scheme-stats">{{ sharedFolderCount(dir) }} 个预设</span>
                </div>
              </div>
            </li>
            <li
              v-for="preset in sharedEntriesInFolder"
              :key="preset.id"
              class="scheme-card shared-scheme-card"
            >
              <div class="scheme-card-main">
                <div class="scheme-meta">
                  <div class="scheme-name-row">
                    <span class="scheme-preset-tag">预设</span>
                    <span class="scheme-name" :title="preset.name">{{ preset.name }}</span>
                  </div>
                  <span class="scheme-time">{{ preset.folder || '根目录' }}</span>
                  <span class="scheme-stats">{{ preset.description || '管理员发布的共用方案' }}</span>
                </div>
              </div>
              <div class="scheme-actions">
                <button type="button" class="card-btn card-load" :disabled="packBusy" @click="useSharedScheme(preset)">
                  使用
                </button>
              </div>
            </li>
          </ul>
          <p class="shared-scheme-hint">
            「使用」会复制一份到「我的方案」，之后可自由改名 / 覆盖，不影响其他人和服务端预设。
          </p>
        </div>
      </div>
    </div>
  </Teleport>



  <!-- 顶栏与队伍卡片也可独立唤起确认，不需要打开方案库。 -->
  <Teleport to="body">
    <p v-if="arcade && actionNotice && !modalOpen && !pendingConfirm" class="arc-scheme-notice" role="status">{{ actionNotice }}</p>
    <div
      v-if="pendingConfirm"
      class="scheme-confirm-overlay"
      :class="{ 'arc-scheme-library': arcade }"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
    >
      <div class="scheme-confirm" :class="{ danger: pendingConfirm.danger }"
        role="alertdialog" aria-modal="true" :aria-label="pendingConfirm.title" aria-describedby="scheme-confirm-message">
        <div v-if="pendingConfirm.title" class="scheme-confirm-title">{{ pendingConfirm.title }}</div>
        <p id="scheme-confirm-message" class="scheme-confirm-msg" v-html="confirmMessageHtml()"></p>
        <div class="scheme-confirm-btns">
          <button ref="cancelButton" type="button" class="scheme-confirm-cancel" @click="closeConfirm">
            {{ pendingConfirm.cancelText || '取消' }}
          </button>
          <button
            type="button"
            class="scheme-confirm-ok"
            :class="{ danger: pendingConfirm.danger }"
            @click="runConfirm"
          >
            {{ pendingConfirm.confirmText || '确认' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
  <SchemeLegacyUpgradeDialog
    :open="legacyDialogOpen"
    :arcade="arcade"
    :busy="packBusy"
    :status="legacyArchiveStatus"
    @close="legacyDialogOpen = false"
    @upgrade-browser="upgradeBrowserLegacy"
    @pick-file="upgradeLegacyFile"
  />
</template>

<style scoped>
.history-section {
  border: 1px solid #2a2d33;
  border-radius: 14px;
  background: #171a1f;
  padding: 0;
  overflow: hidden;
}

.history-trigger {
  width: 100%;
  display: block;
  border: none;
  background: transparent;
  color: inherit;
  padding: 1rem;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.2s;
}

.history-trigger:hover {
  background: rgba(201, 165, 92, 0.06);
}

.history-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}

.history-header h2 {
  margin: 0;
  font-size: 1.05rem;
  color: #f0f2f6;
}

.history-desc {
  margin: 0.25rem 0 0;
  font-size: 0.8rem;
  color: #9aa3b0;
}

.history-open-hint {
  flex: 0 0 auto;
  font-size: 1.2rem;
  color: #8f96a3;
  line-height: 1;
  margin-top: 0.15rem;
}

/* 与伤害事件 mode-summary-bar 同结构：一条底框，左文案、右操作钮 */
.history-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-top: 0.65rem;
  padding: 0.55rem 0.75rem;
  border: 1px solid #2d323a;
  border-radius: 10px;
  background: #0f1217;
}

.history-summary-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.history-summary-main {
  font-size: 0.8rem;
  color: #b7c0cd;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.history-summary-status {
  font-size: 0.72rem;
  color: #8f96a3;
  line-height: 1.35;
}

.history-modal-overlay {
  position: fixed;
  inset: 0;
  /* 高于伤害事件弹窗（1200），避免从事件流打开方案库时被挡住 */
  z-index: 1400;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(0, 0, 0, 0.62);
  backdrop-filter: blur(3px);
}

.history-modal {
  position: relative;
  width: min(1080px, 100%);
  height: min(86vh, 820px);
  display: flex;
  flex-direction: column;
  border: 1px solid #2a2d33;
  border-radius: 14px;
  background: #171a1f;
  padding: 1rem;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}


/* 顶页固定：头部 / 工具栏 / 当前方案 / 批量栏 / 面包屑
   一律不收缩，始终占自然高度，避免内容增减时互相挤压导致弹窗抖动 */
.history-modal-header,
.scheme-toolbar,
.scheme-batch,
.scheme-breadcrumb,
.scheme-loaded-indicator {
  flex: 0 0 auto;
}

.history-modal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.45rem;
}

.history-modal-header h2 {
  margin: 0;
  font-size: 1.05rem;
  color: #f0f2f6;
}

.history-modal-desc {
  margin: 0.25rem 0 0;
  font-size: 0.8rem;
  color: #9aa3b0;
}

.history-modal-close {
  flex: 0 0 auto;
  width: 2rem;
  height: 2rem;
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #0f1217;
  color: #d5dae4;
  font-size: 1.2rem;
  line-height: 1;
  cursor: pointer;
}

.history-modal-close:hover {
  border-color: #c9a55c;
}

.field-input {
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #0f1217;
  color: #ebedf0;
  padding: 0.44rem 0.54rem;
  font-size: 0.84rem;
}

.save-btn {
  border: 1px solid #3a4a31;
  border-radius: 8px;
  background: #1a2218;
  color: #d8e8c8;
  padding: 0.48rem 0.9rem;
  font-size: 0.84rem;
  cursor: pointer;
  white-space: nowrap;
}

.save-btn:hover {
  border-color: #c9a55c;
  background: #222818;
}

.save-btn.active {
  border-color: #c9a55c;
  background: #2c2410;
  color: #f0d7a2;
}

.scheme-lock {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.8rem;
  color: #b7c0cd;
  cursor: pointer;
  user-select: none;
}

.scheme-lock input {
  display: none;
}

/* 滑动开关：关=灰、开=绿（已上锁保护） */
.lock-track {
  position: relative;
  flex: 0 0 auto;
  width: 2.4rem;
  height: 1.25rem;
  border-radius: 999px;
  background: #3a3f47;
  transition: background-color 0.15s;
}

.lock-knob {
  position: absolute;
  top: 0.15rem;
  left: 0.15rem;
  width: 0.95rem;
  height: 0.95rem;
  border-radius: 50%;
  background: #d5dae4;
  transition: transform 0.15s, background-color 0.15s;
}

.scheme-lock.on .lock-track {
  background: #2f7d4f;
}

.scheme-lock.on .lock-knob {
  transform: translateX(1.15rem);
  background: #eafff1;
}

.lock-text {
  font-size: 0.8rem;
  color: #8f96a3;
}

.scheme-lock.on .lock-text {
  color: #8fe0a8;
}

/* 顶部提示条：只在有信息时出现，不挤占列表。 */
.history-message-slot {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}

.scheme-conflict-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.35rem;
  padding: 0.4rem 0.55rem;
  border: 1px solid #b4530a;
  border-radius: 6px;
  background: rgba(180, 83, 10, 0.12);
  font-size: 0.78rem;
  color: #f2c79b;
}

.scheme-conflict-banner p {
  margin: 0;
  flex: 1 1 100%;
}

.history-message {
  margin: 0;
  max-width: 100%;
  font-size: 0.78rem;
  color: #9aa3b0;
  line-height: 1.35rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.history-title-area {
  display: flex;
  align-items: center;
  gap: 1rem;
  min-width: 0;
  flex: 1 1 auto;
}

.history-warn {
  margin: 0;
  margin-left: auto;
  flex: 0 1 auto;
  min-width: 0;
  font-size: 0.75rem;
  line-height: 1.2rem;
  color: #e85656;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.scheme-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  margin-top: 0.6rem;
}

.scheme-search {
  flex: 1 1 200px;
}

.scheme-toolbar .scheme-search {
  box-sizing: border-box;
  flex: 0 1 18rem;
  min-width: min(12rem, 100%);
  max-width: 100%;
}

.scheme-export,
.scheme-import,
.scheme-merge,
.scheme-manage,
.scheme-mkdir {
  flex: 0 0 auto;
}

.scheme-file-input {
  display: none;
}

.scheme-batch {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  margin-top: 0.55rem;
  padding: 0.5rem 0.65rem;
  border: 1px solid #2d323a;
  border-radius: 10px;
  background: #0f1217;
}

.batch-count {
  font-size: 0.78rem;
  color: #b7c0cd;
}

.batch-btn {
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #161a20;
  color: #d5dae4;
  padding: 0.36rem 0.7rem;
  font-size: 0.8rem;
  cursor: pointer;
}

.batch-btn:hover:not(:disabled) {
  border-color: #c9a55c;
}

.batch-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.batch-bdel {
  border-color: #5a3030;
  color: #e0a0a0;
}

.batch-bcopy,
.batch-bcut {
  border-color: #30485a;
  color: #a0c8e0;
}

.scheme-breadcrumb {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  margin-top: 0.55rem;
  font-size: 0.85rem;
  flex-wrap: wrap;
}

.bc-seg {
  border: none;
  background: transparent;
  color: #6b8fd4;
  cursor: pointer;
  padding: 0.15rem 0.25rem;
  font-size: inherit;
  border-radius: 4px;
}

.bc-seg:hover {
  color: #8fabdf;
  background: rgba(107, 143, 212, 0.1);
}

.bc-seg.current {
  color: #f0d7a2;
  cursor: default;
}

.bc-sep {
  color: #6b7685;
  padding: 0 0.1rem;
}

.bc-count {
  margin-left: auto;
  font-size: 0.78rem;
  color: #8f96a3;
}

.scheme-loaded-indicator {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin: 0.55rem 0 0;
  font-size: 0.8rem;
  color: #9fd6a0;
}

.scheme-loaded-main {
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scheme-loaded-indicator .loaded-folder {
  color: #8f96a3;
}

.loaded-jump {
  margin-left: 0.4rem;
  color: #6b8fd4;
  cursor: pointer;
  text-decoration: underline;
  background: transparent;
  border: none;
  font-size: inherit;
  padding: 0;
}

.loaded-jump:hover {
  color: #8fabdf;
}

.loaded-clear {
  flex-shrink: 0;
  margin-left: 0;
  border: 1px solid #343a44;
  border-radius: 8px;
  background: #12161d;
  color: #d5dae4;
  font-family: inherit;
  font-size: 0.8rem;
  padding: 0.35rem 0.75rem;
  cursor: pointer;
  white-space: nowrap;
  line-height: 1.2;
}

.history-summary-bar .loaded-clear {
  /* 嵌在摘要条内时与 mode-summary-hint 一致，避免另起一层白底造成色差 */
  background: #12161d;
}

.loaded-clear:hover {
  border-color: #c9a55c;
  color: #f0d7a2;
}

.scheme-modal .history-modal-header {
  align-items: center;
  flex-wrap: wrap;
}

.scheme-modal .history-title-area {
  flex: 1 1 auto;
  flex-wrap: wrap;
  column-gap: 0.65rem;
  row-gap: 0.25rem;
}

.scheme-header-message {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}

.scheme-modal .scheme-lib-tabs {
  margin: 0;
  border-bottom: 0;
}

@media (max-width: 640px) {
  .scheme-modal .scheme-lib-tabs {
    order: 1;
    width: 100%;
  }
}

.scheme-card-details {
  flex: 0 0 auto;
  margin-left: auto;
  align-self: flex-start;
}

.scheme-team {
  display: flex;
  flex-wrap: wrap;
  gap: 0.18rem 0.35rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.scheme-team-member {
  display: inline-flex;
  align-items: center;
  padding: 0.04rem 0.26rem;
  border: 1px solid color-mix(in srgb, currentColor 32%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, currentColor 7%, transparent);
  color: inherit;
  font-size: 0.72rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
  white-space: nowrap;
}

.scheme-card-details :deep(.info-tip-dot:is(:hover, :focus-visible, [aria-expanded='true'])) {
  border-color: currentColor;
  background: color-mix(in srgb, currentColor 10%, transparent);
  color: inherit;
}

.scheme-mine-panel {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-height: 0;
}

.scheme-context-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem 0.85rem;
  flex: 0 0 auto;
  margin-top: 0.4rem;
}

.scheme-context-row .scheme-breadcrumb,
.scheme-context-row .scheme-loaded-indicator {
  margin: 0;
}

.scheme-context-row .scheme-loaded-indicator {
  flex: 0 1 auto;
  flex-wrap: wrap;
  gap: 0.3rem 0.65rem;
  margin-inline-start: auto;
  min-width: 0;
  justify-content: flex-end;
}

.scheme-context-row .scheme-loaded-main {
  white-space: normal;
  overflow-wrap: anywhere;
}

.scheme-toolbar-menu {
  position: relative;
}

.scheme-toolbar-menu > summary {
  display: list-item;
}

.scheme-toolbar-menu-panel {
  position: absolute;
  z-index: 3;
  inset-inline-end: 0;
  margin-top: 0.25rem;
  min-width: max-content;
  padding: 0.4rem;
  border: 1px solid #3a4a31;
  border-radius: 8px;
  background: var(--scheme-menu-bg, #171a1f);
  box-shadow: 0 6px 20px #0005;
  display: grid;
  gap: 0.3rem;
}

:global([data-theme='light']) .scheme-toolbar-menu-panel {
  --scheme-menu-bg: #fff;
  border-color: #cad7bd;
}

.scheme-toolbar .save-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.scheme-grid-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  margin-top: 0.55rem;
  flex: 1 1 0;
  min-height: 0;
}

.history-empty {
  margin: 0.75rem 0 0;
  font-size: 0.8rem;
  color: #7a828f;
  text-align: center;
  padding: 1.5rem 1rem;
}

.scheme-list {
  margin: 0;
  padding: 0 0.25rem 0 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 0.55rem;
  overflow: auto;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  flex: 1;
  min-height: 0;
  align-content: start;
}

.scheme-card,
.scheme-dir-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  border: 1px solid #2d323a;
  border-radius: 10px;
  background: #0f1217;
  padding: 0.55rem 0.65rem;
  /* 卡片随内容撑高，不用占位行强行对齐；同一行由网格对齐。 */
}

.scheme-mine-panel :is(.scheme-card, .scheme-dir-card):not(.manage) {
  gap: 0.26rem;
  padding-block: 0.36rem;
}

.scheme-mine-panel .card-btn {
  padding-block: 0.2rem;
}

/* 目录卡：淡黄四边边框 + 淡黄底色，与方案卡一眼区分且不突兀 */
.scheme-dir-card {
  border: 1px solid rgba(201, 165, 92, 0.65);
  background: rgba(201, 165, 92, 0.12);
}

.scheme-card:hover {
  border-color: #657489;
}

/* 保留目录和已加载方案各自的状态样式 */
.scheme-dir-card:hover {
  border-color: #6b8fd4;
}

.scheme-card.scheme-loaded {
  border-color: #4caf72;
  box-shadow: 0 0 0 1px #4caf72 inset;
  background: rgba(76, 175, 114, 0.08);
}

.scheme-card.manage,
.scheme-dir-card.manage {
  flex-direction: row;
  align-items: center;
  gap: 10px;
}

.scheme-card.manage > .scheme-card-main,
.scheme-dir-card.manage > .scheme-card-main {
  flex: 1 1 auto;
  min-width: 0;
}

.scheme-card-main {
  display: flex;
  align-items: flex-start;
  gap: 0.45rem;
  min-width: 0;
  /* 不再 flex:1：避免与卡片 min-height 在缩放时错位导致按钮溢出；等高由网格 stretch + 按钮 margin-top:auto 兜底 */
}

.scheme-check-wrap {
  flex: 0 0 auto;
  padding-top: 0.1rem;
}

.scheme-check {
  width: 1rem;
  height: 1rem;
  cursor: pointer;
  accent-color: #c9a55c;
  margin: 0;
}

.scheme-meta {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
  flex: 1;
  cursor: pointer;
}

.scheme-name-row {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
}

.scheme-cur-tag {
  display: inline-block;
  flex: 0 0 auto;
  font-size: 0.7rem;
  font-weight: 700;
  color: #fff;
  background: #4caf72;
  border-radius: 4px;
  padding: 0.1rem 0.4rem;
}

.scheme-name {
  font-size: 0.92rem;
  font-weight: 600;
  color: #f0f2f6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.scheme-card.scheme-loaded .scheme-name {
  color: #a8e6bf;
}

.scheme-time {
  font-size: 0.76rem;
  color: #8f96a3;
}

.scheme-stats {
  font-size: 0.76rem;
  color: #8f96a3;
}

/* 目录卡占位行：与方案卡的时间行同高，保证目录卡初始行数/高度一致 */
.placeholder-line {
  visibility: hidden;
  pointer-events: none;
  user-select: none;
}

.dir-icon {
  font-size: 1rem;
  flex: 0 0 auto;
  line-height: 1;
}

.dir-head {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
}

.dir-title {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
}

.dir-tag {
  flex: 0 0 auto;
  font-size: 0.68rem;
  font-weight: 700;
  color: #9fc4ee;
  background: #1c3550;
  border: 1px solid #2f5378;
  border-radius: 4px;
  padding: 0.05rem 0.4rem;
  letter-spacing: 0.02rem;
}

.dir-meta {
  cursor: pointer;
}

.scheme-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  flex-shrink: 0; /* 关键：按钮区永不压缩/溢出卡片边界（zzz-dev 同款写法） */
  margin-top: auto; /* 卡片被网格拉伸时按钮沉底，避免悬空 */
}

.card-btn {
  border: 1px solid #2d323a;
  border-radius: 6px;
  background: #161a20;
  color: #d5dae4;
  padding: 0.28rem 0.55rem;
  font-size: 0.76rem;
  cursor: pointer;
}

.card-btn:hover {
  border-color: #c9a55c;
}

.card-save {
  border-color: #3a4a31;
  background: #1a2218;
  color: #d8e8c8;
}

.card-load {
  border-color: #3a4a31;
  background: #1a2218;
  color: #d8e8c8;
}

.card-copy,
.card-rename {
  border-color: #30485a;
  color: #a0c8e0;
}

.card-del {
  border-color: #5a3030;
  color: #e0a0a0;
}

.order-ctrls {
  display: inline-flex;
  flex-direction: column;
  gap: 0.25rem;
  flex-shrink: 0;
  margin-left: auto; /* 整理模式：排序按钮顶到卡片右侧（对齐 zzz-dev） */
}

.order-btn {
  width: 1.6rem;
  height: 1.25rem;
  line-height: 1;
  border: 1px solid #3a4a31;
  border-radius: 5px;
  background: #161a20;
  color: #d8e8c8;
  font-size: 0.7rem;
  cursor: pointer;
  text-align: center;
  padding: 0;
}

.order-btn:hover {
  border-color: #c9a55c;
}

.scheme-rename-input,
.folder-rename-input {
  width: 100%;
  min-width: 0;
  font-size: 0.84rem;
  padding: 0.25rem 0.45rem;
}

@media (max-width: 720px) {
  .scheme-list {
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  }
}

@media (max-width: 480px) {
  .scheme-list {
    grid-template-columns: 1fr;
  }
}
</style>

<!-- 确认框 Teleport 到 body，样式必须非 scoped，否则方案库关闭时可能看不见 -->
<style>
.scheme-confirm-overlay {
  position: fixed;
  inset: 0;
  z-index: 1500;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(2px);
}

.scheme-confirm {
  width: min(420px, 100%);
  max-height: 100%;
  border: 1px solid #2d323a;
  border-radius: 12px;
  background: linear-gradient(180deg, #1b1f25 0%, #13161b 100%);
  padding: 1rem;
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
}

.scheme-confirm.danger {
  border-color: #5a3030;
}

.scheme-confirm-title {
  font-size: 0.95rem;
  font-weight: 600;
  color: #f0f2f6;
  margin-bottom: 0.5rem;
}

.scheme-confirm-msg {
  max-height: 55vh;
  overflow-y: auto;
  margin: 0 0 1rem;
  font-size: 0.84rem;
  line-height: 1.55;
  color: #d5dae4;
  word-break: break-word;
}

.scheme-confirm-hl {
  color: #e0a0a0;
  font-weight: 600;
}

.scheme-confirm-btns {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}

.scheme-confirm-cancel {
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #161a20;
  color: #d5dae4;
  padding: 0.45rem 0.85rem;
  font-size: 0.84rem;
  cursor: pointer;
}

.scheme-confirm-cancel:hover {
  border-color: #c9a55c;
}

.scheme-confirm-ok {
  border: 1px solid #3a4a31;
  border-radius: 8px;
  background: #1a2218;
  color: #d8e8c8;
  padding: 0.45rem 0.85rem;
  font-size: 0.84rem;
  cursor: pointer;
}

.scheme-confirm-ok:hover {
  border-color: #c9a55c;
  background: #222818;
}

.scheme-confirm-ok.danger {
  border-color: #5a3030;
  background: #2a1616;
  color: #e8b4b4;
}

.scheme-confirm-ok.danger:hover {
  border-color: #d88a8a;
  background: #341a1a;
}

/* ============ 共用方案（预设） ============ */
.scheme-lib-tabs {
  display: flex;
  gap: 0.4rem;
  border-bottom: 1px solid #2a2d33;
  margin: 0.4rem 0 0.9rem;
}

.scheme-lib-tab {
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: #9aa0a8;
  padding: 0.45rem 0.75rem;
  font-size: 0.86rem;
  font-weight: 700;
  cursor: pointer;
}

.scheme-lib-tab:hover {
  color: #d8c39a;
}

.scheme-lib-tab.active {
  color: #f0d78c;
  border-bottom-color: #f0d78c;
}

.tab-count {
  display: inline-block;
  min-width: 1.2em;
  margin-left: 0.3em;
  padding: 0 0.3em;
  border-radius: 999px;
  background: rgba(240, 215, 140, 0.16);
  font-size: 0.7rem;
  line-height: 1.4;
}

.scheme-preset-tag {
  display: inline-block;
  flex: 0 0 auto;
  padding: 0.05rem 0.35rem;
  border: 1px solid rgba(120, 180, 140, 0.5);
  border-radius: 4px;
  background: rgba(80, 150, 100, 0.12);
  color: #9fd3ad;
  font-size: 0.66rem;
  font-weight: 700;
  line-height: 1.4;
}

.shared-scheme-panel {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.shared-scheme-toolbar {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}

.shared-scheme-toolbar .scheme-search {
  flex: 1 1 auto;
}

.shared-scheme-card .scheme-stats {
  color: #8f969f;
}

.shared-scheme-hint {
  margin: 0.2rem 0 0;
  color: #8f969f;
  font-size: 0.75rem;
}
</style>
