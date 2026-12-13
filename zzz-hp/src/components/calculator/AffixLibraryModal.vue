<script setup lang="ts">
import InfoTip from '@/components/common/InfoTip.vue'
import { computed, inject, nextTick, ref, watch } from 'vue'
import { affixLibrarySessionKey, createAffixLibrarySession } from '@/composables/useAffixLibrarySession'
import { ensureAffixPresetLoaded, loadAffixPresetScheme } from '@/utils/affixPresetLoader'
import type {
  BuffApplySituation,
  BuffScope,
  BuffSkillTarget,
} from '@/types/calculator'
import AffixLibraryEntryFields from '@/components/calculator/AffixLibraryEntryFields.vue'
import { affixTargetPickerSummary } from '@/utils/affixTargetBranches'
// 批量上限入口的纯计算（与「照另写一份」的管理侧共用同一份解析口径，见文件头注释）
import { parseBatchEntryCapInput, summarizeEntryCaps } from '@/utils/affixBatchEntryCap'
import {
  AFFIX_LIBRARY_SET_NAME_MAX,
  DEFAULT_AFFIX_GROUP_CAP,
  activateAffixLibrarySet,
  activeAffixLibrarySet,
  addAffixLibraryGroup,
  addCustomAffixLibraryEntry,
  affixEntryConditionSummary,
  affixPerRollUnit,
  createAffixLibraryStateForOrigin,
  createAffixLibraryStateFromPreset,
  createAffixLibrarySet,
  defaultAffixPresetSchemeName,
  deleteAffixLibrarySet,
  exportAffixLibrarySet,
  prepareAffixLibraryImport,
  isGainTarget,
  isUsingServerAffixPreset,
  removeAffixLibraryEntry,
  removeAffixLibraryGroup,
  renameAffixLibraryGroup,
  replaceActiveAffixLibraryState,
  restoreAffixLibraryDefaults,
  setAffixLibraryEntryEnabled,
  setAffixLibraryGroupCap,
  setAffixLibraryGroupEntryCaps,
  setAffixLibraryGroupExcluded,
  updateAffixLibraryEntry,
  normalizeAffixScopeForSkillTargets,
  panelTarget,
  presetAffixSchemesBase,
  renameAffixLibrarySet,
  resolveAffixLibrary,
  resolveAffixLibraryAll,
  resolveAffixEntrySkillTargets,

  type AffixLibraryEntry,
  type AffixLibraryEntryTarget,
  type AffixLibraryGroup,
  type AffixLibraryState,
  type AffixLibraryStore,
} from '@/utils/affixLibrary'
import { normalizeBuffScopes } from '@/utils/buffScope'
import { buildAffixEffectTemplate, type AffixEffectTemplate } from '@/utils/affixEffectTemplate'

/**
 * 词条库弹窗：多套库切换 + 条目编辑 + 导入导出。
 *
 * 为什么做成弹窗：词条库内联在页面上会把布局撑很长，且「换一套配装」需要
 * 逐条改回来。多套库分开存、随时切换，编辑区收进弹窗。
 *
 * 词条库弹窗与计算结果共用同一会话快照；提交通过存储层检查原始版本。
 */

const props = withDefaults(
  defineProps<{
    open: boolean
    /** 当前激活库的全部条目（含未参与计算的） */
    library: AffixLibraryEntry[]
    /** 正在参与计算的条目 id */
    enabledIds: string[]
    /** 当前激活库的分组（组名 + 组额度），见分组页 */
    groups: AffixLibraryGroup[]
  }>(),
  {},
)

const emit = defineEmits<{ close: [] }>()

let maskDownSelf = false
function onMaskMouseDown(e: MouseEvent) {
  maskDownSelf = e.target === e.currentTarget
}
function onMaskMouseUp(e: MouseEvent) {
  if (maskDownSelf && e.target === e.currentTarget) emit('close')
  maskDownSelf = false
}

const enabledSet = computed(() => new Set(props.enabledIds))

/**
 * 右栏横向分页。
 *
 * `'manage'` = 组管理（首页）；`'__ungrouped__'` = 未分组（**只在真有未分组条目时出现**，
 * 因为预设里所有条目都在组里，平时看不到它；删组或新建未选组的条目时它会冒出来，
 * 否则那些条目会在界面上凭空消失）；其余值 = 组名。
 */
const UNGROUPED_TAB = '__ungrouped__'
const activeTab = ref<string>('manage')
const editingEntryId = ref('')

watch(activeTab, () => {
  if (editingEntryId.value) cancelEdit()
})

/** 当前页对应的组名；组管理页与未分组页为 '' */
const activeGroupName = computed(() =>
  activeTab.value === 'manage' || activeTab.value === UNGROUPED_TAB ? '' : activeTab.value,
)

/** 当前页要显示的条目 */
const visibleEntries = computed(() => {
  if (activeTab.value === 'manage') return []
  if (activeTab.value === UNGROUPED_TAB) return props.library.filter((entry) => !entry.group)
  return props.library.filter((entry) => entry.group === activeTab.value)
})

/** 当前页的组（组管理页 / 未分组页为 null） */
const activeGroup = computed(
  () => props.groups.find((group) => group.name === activeGroupName.value) ?? null,
)

/** 有未分组条目才给页签 */
const hasUngrouped = computed(() => props.library.some((entry) => !entry.group))

/** 本页条目是否**全部**已勾选（决定按钮显示「全选」还是「全部取消」） */
const allVisibleEnabled = computed(
  () => visibleEntries.value.length > 0 && visibleEntries.value.every((e) => enabledSet.value.has(e.id)),
)

/** 当前页的组被删掉时退回组管理页，避免停在一个不存在的页上 */
watch(
  () => props.groups.map((group) => group.name).join('\u0000'),
  () => {
    if (activeTab.value === 'manage' || activeTab.value === UNGROUPED_TAB) return
    if (!props.groups.some((group) => group.name === activeTab.value)) activeTab.value = 'manage'
  },
)

// ---------- 高级编辑开关 ----------

/**
 * 高级编辑：关闭时只留「勾选参与 + 调单词条上限」，其余编辑入口一律关掉。
 *
 * 默认**关闭** —— 这是给拿到预设就能用的用户准备的：词条库开箱是一份可用配置，
 * 想改结构的人自己把开关打开（状态记在本机）。
 *
 * 关闭时**不隐藏任何数据**：自定义条目、改过的值照常显示、照常参与计算，
 * 只是输入框不可改。藏起来会变成「看不见的东西在影响伤害」。
 */
const ADVANCED_EDITING_KEY = 'zzz-hp-affix-library-advanced-editing'

function loadAdvancedEditing(): boolean {
  try {
    return localStorage.getItem(ADVANCED_EDITING_KEY) === '1'
  } catch {
    return false
  }
}

const advancedEditing = ref(loadAdvancedEditing())
const simpleMode = computed(() => !advancedEditing.value)

watch(advancedEditing, (on) => {
  try {
    localStorage.setItem(ADVANCED_EDITING_KEY, on ? '1' : '0')
  } catch {
    /* 存不了就只在本次会话生效 */
  }
})

// ---------- 库列表 ----------

const storage = inject(affixLibrarySessionKey, createAffixLibrarySession, true)
const { error: storageError, busy: storageBusy } = storage
const store = computed(() => storage.snapshot.value.store)
const canExportOriginal = computed(() => !storage.snapshot.value.writable && storage.snapshot.value.raw !== null)

/** 弹窗打开时重新读盘：外部（内容编辑）可能已改过激活库的内容 */
watch(
  () => props.open,
  (open) => {
    if (!open) return
    storage.reload()
    editingSetId.value = ''
    editingEntryId.value = ''
    resetDraft()
    setMessage.value = ''
    importError.value = ''
    activeTab.value = 'manage'
    advancedEditing.value = loadAdvancedEditing()
    groupError.value = null
  },
)

const activeSet = computed(() => activeAffixLibrarySet(store.value))

/** 每套库的条目概览：全部条数 / 参与计算的条数 */
function setSummary(id: string): { total: number; enabled: number } {
  const set = store.value.sets.find((item) => item.id === id)
  if (!set) return { total: 0, enabled: 0 }
  return {
    total: resolveAffixLibraryAll(set.state).length,
    enabled: resolveAffixLibrary(set.state).length,
  }
}

const editingSetId = ref('')
const setDraftName = ref('')
const setMessage = ref('')
const renameInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null)

function commitStoreChange(change: (base: AffixLibraryStore) => AffixLibraryStore) {
  setMessage.value = ''
  return storage.save((base) => ({ store: change(base) }))
}

function saveContent(change: (state: AffixLibraryState) => AffixLibraryState) {
  return commitStoreChange((base) =>
    replaceActiveAffixLibraryState(base, change(activeAffixLibrarySet(base).state)),
  )
}

function reloadLibrary() {
  if (!storage.reload()) return
  editingSetId.value = ''
  pendingDeleteId.value = ''
  cancelNewSet()
  cancelEdit()
  activeTab.value = 'manage'
  newGroupDraftName.value = ''
  setDraftName.value = ''
  groupError.value = null
  setMessage.value = '已重读词条库'
  importError.value = ''
}

async function switchSet(id: string) {
  if (id === store.value.activeId) return
  if (await commitStoreChange((base) => activateAffixLibrarySet(base, id))) cancelEdit()
}

function startRename(id: string) {
  const set = store.value.sets.find((item) => item.id === id)
  if (!set) return
  editingSetId.value = id
  setDraftName.value = set.name
  void nextTick(focusRenameInput)
}

/**
 * 把光标送进重命名输入框。
 *
 * 这个输入框在 `v-for` 里面，Vue 会把 v-for 里的模板 ref 收成**数组**（ref_for），
 * 所以两种形状都要认，否则 `?.focus()` 会因为「数组没有 focus」而静默失败。
 */
function focusRenameInput() {
  const target = renameInputRef.value
  const input = Array.isArray(target) ? target[0] : target
  input?.focus()
}

async function commitRename() {
  const id = editingSetId.value
  const name = setDraftName.value.trim()
  if (!id || !name) return
  if (!await commitStoreChange((base) => renameAffixLibrarySet(base, id, name))) return
  editingSetId.value = ''
  setMessage.value = `已重命名为「${name}」`
}

function cancelRename() {
  editingSetId.value = ''
}

const newSetMode = ref(false)
const newSetName = ref('')
const newSetInputRef = ref<HTMLInputElement | null>(null)

/**
 * 新建库的起点（用户 2026-09-12 口径：新建时给用户选；2026-09-13：**新建完毕就冻结**）。
 *
 * 起点两类：**空配置** 或 **复制某一套官方预设方案**（用户 2026-09-13「要选到新方案」）。
 * 「复制」时把选中那套方案**整份**搬进本库，此后官方怎么改都与本库无关
 * （用户口径「你不独立，怎么跟官方维护」）。界面上空配置排前面。
 */
const EMPTY_SET_SOURCE = '__empty__'

/** 当前选中的起点：`EMPTY_SET_SOURCE` 或某个方案名 */
const newSetSource = ref<string>(EMPTY_SET_SOURCE)

/** 用户是否亲手点过起点（点过就不再被「快照到手」自动改成默认方案） */
const newSetSourceTouched = ref(false)

/** 正在取官方那份预设（新建「预设词条方案」时先取到再冻结，取的过程里按钮禁用） */
const newSetBusy = ref(false)

/** 服务端现有的方案（空数组 = 还没拿到快照） */
const schemeOptions = computed(() => presetAffixSchemesBase())

/** 默认方案名（新建面板的预选项） */
const defaultSchemeName = computed(() => defaultAffixPresetSchemeName())

/**
 * 选中的方案没了（管理员删了方案）就退回默认方案 —— 否则确定时会对着一套不存在的方案发请求。
 */
watch(schemeOptions, (list) => {
  if (!list.length) return
  if (newSetSource.value === EMPTY_SET_SOURCE) return
  if (!list.some((scheme) => scheme.name === newSetSource.value)) {
    newSetSource.value = defaultSchemeName.value
  }
})

function startNewSet() {
  newSetMode.value = true
  newSetName.value = ''
  newSetSourceTouched.value = false
  newSetSource.value = schemeOptions.value.length ? defaultSchemeName.value : EMPTY_SET_SOURCE
  /**
   * 提前把官方那份拉起来：点「确定」时多半已在手，新建就是当场冻结，不用等。
   * 拉到手才知道有哪些方案 —— 用户没自己点过的话，选中默认方案。
   */
  void ensureAffixPresetLoaded().then(() => {
    if (!newSetSourceTouched.value) newSetSource.value = defaultSchemeName.value
  })
  void nextTick(() => newSetInputRef.value?.focus())
}

/**
 * 确定新建：**新建完毕就冻结** —— 先把选中的那套方案取到，再当场整份复制进新库。
 *
 * 为什么等取到才建：新建那一刻要冻的是**官方**那份；若官方还没取到就复制，冻进去的是
 * 代码兜底，与官方对不上且之后不再纠正（用户 2026-09-13「肯定有偏差的」）。
 * 取不到就**不建**，如实告诉用户（可以改用空配置）。
 *
 * 「默认方案」走已经在手的那份（`createAffixLibraryStateForOrigin('copy')`）；
 * 其他方案现拉一份（`loadAffixPresetScheme`，不污染全局快照 —— 那份是计算页在用的）。
 */
async function commitNewSet() {
  if (newSetBusy.value || storageBusy.value) return
  const expected = storage.snapshot.value
  const name = newSetName.value.trim() || '新建词条库'
  const source = newSetSource.value
  let presetState: AffixLibraryState | null = null

  if (source !== EMPTY_SET_SOURCE) {
    newSetBusy.value = true
    try {
      if (source === defaultSchemeName.value) {
        await ensureAffixPresetLoaded()
        if (!isUsingServerAffixPreset()) {
          setMessage.value = '拿不到官方预设（服务器没响应），暂时没法复制一份；可以先用「空配置」'
          return
        }
      } else {
        try {
          const snapshot = await loadAffixPresetScheme(source)
          presetState = createAffixLibraryStateFromPreset(snapshot.entries, snapshot.groups)
        } catch {
          setMessage.value = `拿不到方案「${source}」（服务器没响应），暂时没法复制；可以先用「空配置」`
          return
        }
      }
    } finally {
      newSetBusy.value = false
    }
  }

  if (expected !== storage.snapshot.value) return
  if (!await commitStoreChange((base) =>
    createAffixLibrarySet(
      base,
      name,
      presetState ??
        createAffixLibraryStateForOrigin(source === EMPTY_SET_SOURCE ? 'empty' : 'copy'),
    ),
  )) return
  newSetMode.value = false
  newSetName.value = ''
  cancelEdit()
  setMessage.value =
    source === EMPTY_SET_SOURCE
      ? `已新建空配置库「${name}」并切了过去`
      : `已新建「${name}」并切了过去（复制自「${source}」）`
}

function cancelNewSet() {
  newSetMode.value = false
  newSetName.value = ''
}

/** 待确认的删除：最后一套不给删，所以只需确认一次 */
const pendingDeleteId = ref('')

function startDeleteSet(id: string) {
  pendingDeleteId.value = id
}

function cancelDeleteSet() {
  pendingDeleteId.value = ''
}

async function confirmDeleteSet() {
  const id = pendingDeleteId.value
  if (!id || store.value.sets.length <= 1) return
  if (!await commitStoreChange((base) => deleteAffixLibrarySet(base, id))) return
  pendingDeleteId.value = ''
  cancelEdit()
  setMessage.value = `已删除，当前使用「${activeSet.value.name}」`
}

// ---------- 导出 / 导入 ----------

const fileInputRef = ref<HTMLInputElement | null>(null)
const importError = ref('')

function exportCurrent() {
  const json = exportAffixLibrarySet(store.value)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  const safeName = activeSet.value.name.replace(/[\\/:*?"<>|]/g, '_')
  a.download = `zzz-hp-affix-library-${safeName}-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
  setMessage.value = `已导出「${activeSet.value.name}」`
}

function exportOriginalArchive() {
  const raw = storage.snapshot.value.raw
  if (raw === null) return
  const url = URL.createObjectURL(new Blob([raw], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'zzz-hp-affix-library-original.txt'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * 导入：只走「新增一套库」这一条路。
 *
 * 曾经还有「覆盖当前库」（就地替换、保留库身份）—— 用户 2026-09-13 判定多余，去掉：
 * 想还原备份就「先删旧库、再导入为新库」。`importAffixLibrarySet` 的 `'replace'`
 * 模式仍保留在 utils 里（有测试覆盖），恢复按钮只是加个 UI 的事。
 */
function triggerImport() {
  importError.value = ''
  fileInputRef.value?.click()
}

async function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const expected = storage.snapshot.value
  let text = ''
  try {
    text = await file.text()
  } catch {
    importError.value = '读取文件失败'
    return
  }
  if (expected !== storage.snapshot.value) {
    importError.value = '词条库已切换，请重新选择导入文件。'
    return
  }
  await applyImport(text)
}

async function applyImport(json: string) {
  setMessage.value = ''
  importError.value = ''
  if (!await storage.save((base) => prepareAffixLibraryImport(base, json, 'new'))) return
  cancelEdit()
  setMessage.value = `已导入为新库「${activeSet.value.name}」`
}

// ---------- 条目编辑（提交成功后由共享快照驱动重算） ----------

async function onToggleEntry(entryId: string, event: Event) {
  const input = event.target as HTMLInputElement
  const enabled = input.checked
  if (!await saveContent((state) => setAffixLibraryEntryEnabled(state, entryId, enabled))) {
    input.checked = enabledSet.value.has(entryId)
  }
}

function onUpdateEntry(entryId: string, patch: Partial<AffixLibraryEntry>) {
  return saveContent((state) => updateAffixLibraryEntry(state, entryId, patch))
}

async function onRemoveEntry(entryId: string) {
  if (await saveContent((state) => removeAffixLibraryEntry(state, entryId))
    && editingEntryId.value === entryId) cancelEdit()
}

/**
 * 本页「全选 / 全部取消」。
 *
 * 只作用于**当前页看到的条目**（组页 = 该组的条目，未分组页 = 没组的条目）——
 * 这是「组内页面」的语义：想整组一起上就不要逐条点。
 * 一次 emit 多条、页面一次落盘：逐条 emit 会让求解重跑 N 次。
 */
function toggleAllVisible() {
  const ids = visibleEntries.value.map((entry) => entry.id)
  if (!ids.length) return
  const next = !allVisibleEnabled.value
  void saveContent((state) => ids.reduce((value, id) => setAffixLibraryEntryEnabled(value, id, next), state))
}

/**
 * 恢复默认：独立库要按**当前官方预设**重新复制一份，因此同样得先拿到官方那份；
 * 拿不到就不动手（免得把代码兜底冻成「官方」），并如实说明。
 */
async function onRestoreDefaults() {
  const expected = storage.snapshot.value
  if (activeSet.value.state.origin === 'copy' && !isUsingServerAffixPreset()) {
    await ensureAffixPresetLoaded()
    if (!isUsingServerAffixPreset()) {
      setMessage.value = '拿不到官方预设（服务器没响应），暂时没法恢复默认'
      return
    }
  }
  if (expected === storage.snapshot.value) {
    await saveContent((state) => restoreAffixLibraryDefaults(state.origin))
  }
}

// ---------- 分组（组名 + 组额度） ----------

/** 组额度说明：一句话讲清这个数字管什么 */
const GROUP_CAP_HINT = '组内各条档数之和 ≤ 额度'

/** 组规则「不消耗总词条数」的说明（用户 2026-09-18 口径） */
const GROUP_EXCLUDE_HINT =
  '打开后：本组条目的基础占用不计入总词条数（买了不占数）；与副词条冲突的额外 x 仍照扣'

/** 额度 0 的说明：别只说「不限」，要说清它还是一种约束的关闭状态 */
const GROUP_CAP_UNLIMITED_HINT = '0 = 不限制（这几条可以同时用满各自上限）'

const groupError = ref<string | null>(null)

function onPickGroup(target: string, value: string) {
  if (target === 'draft') {
    draft.value.group = value
    return
  }
  void onUpdateEntry(target, { group: value })
}

function onSetGroupCap(name: string, value: number) {
  void saveContent((state) => setAffixLibraryGroupCap(state, name, value))
}

/** 开关某组的「不消耗总词条数」（组管理页里的勾选框） */
async function onSetGroupExcluded(name: string, event: Event) {
  const input = event.target as HTMLInputElement
  const excluded = input.checked
  if (!await saveContent((state) => setAffixLibraryGroupExcluded(state, name, excluded))) {
    input.checked = props.groups.find((group) => group.name === name)?.excludedFromTotalRolls === true
  }
}

/**
 * 「本组单词条上限」批量入口（2026-09-17 加）：
 * 把当前页签这一组每条的 `cap` 一次设成同一个值（0 = 不限）。
 *
 * 与「组额度」是两层：本行改的是**每条各自的档数上限**，组额度仍在组管理页改。
 * 未分组页签也走这里 —— `activeGroupName` 对未分组返回 `''`，与库里 `group === ''` 的口径一致。
 *
 * ⚠️ **故意不预填**（用户 2026-09-17 口径）：输入框默认留空，只放占位提示。
 * 试过"预填本组最常见的上限"，但那个数字不管取什么值都容易被当成"本组当前的设置"来读，
 * 表意不清 —— 当前状态由右边「本组当前：…」负责说，输入框只回答"你想改成几"。
 *
 * ⚠️ 类型：`<input type="number">` + `v-model` 会**自动按数字解析**，所以这里可能是 **number 而不是字符串**
 * （空输入则是 `''`）。所以 ref 声明成 `string | number`，解析一律走 `parseBatchEntryCapInput`
 * —— 2026-09-17 事故：写成 `.trim()` 时 computed 抛错、渲染整体崩掉，按钮永远停在禁用态（"填了数字点不动"）。
 */
const batchEntryCapInput = ref<string | number>('')

/** 输入框里的合法值（空 / 非数字 → null，此时按钮禁用） */
const batchEntryCapValue = computed<number | null>(() => parseBatchEntryCapInput(batchEntryCapInput.value))

/**
 * 本组当前上限的显示口径（用户 2026-09-17 定）：
 * - 全部一致 → `全部 30（10 条）` / `全部不限（10 条）`
 * - **只要有一条不一样 → `上限不一致`**（不列分布：批量入口只需要回答"能不能一次改"，明细在表里看）
 */
const entryCapSummary = computed(() => summarizeEntryCaps(visibleEntries.value.map((entry) => entry.cap)))

async function applyGroupEntryCaps() {
  const cap = batchEntryCapValue.value
  if (!visibleEntries.value.length || cap == null) return
  // 应用后清空：这个框是「一次性动作」的入参，不是状态显示
  const name = activeGroupName.value
  if (await saveContent((state) => setAffixLibraryGroupEntryCaps(state, name, cap))) batchEntryCapInput.value = ''
}

/** 改组名：空名 / 重名一律拒绝，并把输入框还原成原值（否则界面与实际不符） */
async function onRenameGroup(from: string, event: Event) {
  const input = event.target as HTMLInputElement
  const to = input.value.trim()
  if (!to || to === from) {
    input.value = from
    return
  }
  if (props.groups.some((group) => group.name === to)) {
    groupError.value = `已有同名分组「${to}」`
    input.value = from
    return
  }
  groupError.value = null
  if (!await saveContent((state) => renameAffixLibraryGroup(state, from, to))) input.value = from
}

/** 删组：只删组，组内条目变回自由条目（页面负责清引用） */
function onRemoveGroup(name: string) {
  groupError.value = null
  void saveContent((state) => removeAffixLibraryGroup(state, name))
}

/** 分组页的新建表单（与条目行共用建组逻辑） */
const newGroupDraftName = ref('')
const newGroupDraftCap = ref(DEFAULT_AFFIX_GROUP_CAP)

async function submitNewGroup() {
  const name = newGroupDraftName.value.trim()
  if (!name) {
    groupError.value = '请填写组名'
    return
  }
  if (props.groups.some((group) => group.name === name)) {
    groupError.value = `已有同名分组「${name}」`
    return
  }
  groupError.value = null
  const cap = newGroupDraftCap.value
  if (!await saveContent((state) => addAffixLibraryGroup(state, name, cap))) return
  newGroupDraftName.value = ''
  newGroupDraftCap.value = DEFAULT_AFFIX_GROUP_CAP
}

// ---------- 条目编辑（新增表单） ----------

type EntryFormDraft = {
  label: string
  target: AffixLibraryEntryTarget
  perRoll: number
  cap: number
  group: string
  applySituation: BuffApplySituation
  scope?: BuffScope[]
  skillTargets?: BuffSkillTarget[]
  skillTargetsPendingReview?: true
  skillTargetsTouched?: boolean
  effectTemplate?: AffixEffectTemplate
}

function emptyDraft(): EntryFormDraft {
  return {
    label: '',
    target: panelTarget('atkPercent'),
    perRoll: 3,
    cap: 0,
    group: '',
    applySituation: 'global',
    scope: ['general'],
    skillTargets: [],
  }
}

const draft = ref(emptyDraft())
const draftError = ref<string | null>(null)

function perRollUnitHint(target: AffixLibraryEntryTarget): string {
  return affixPerRollUnit(target) === 'percent' ? '%' : ''
}

function conditionFieldsFromForm(row: EntryFormDraft): Partial<AffixLibraryEntry> {
  if (!isGainTarget(row.target)) {
    return {
      applySituation: undefined,
      scope: undefined,
      skillTargets: undefined,
      skillTargetsPendingReview: undefined,
      effectTemplate: buildAffixEffectTemplate({ target: row.target }) ?? undefined,
    }
  }
  const targets = resolveAffixEntrySkillTargets(row, row.skillTargetsTouched ? null : row.effectTemplate)
  const conditions = {
    applySituation: row.applySituation,
    scope: normalizeAffixScopeForSkillTargets(row.scope, targets.skillTargets, targets.skillTargetsPendingReview),
    skillTargets: targets.skillTargetsPendingReview ? [] : targets.skillTargets,
    skillTargetsPendingReview: targets.skillTargetsPendingReview ? true as const : undefined,
  }
  return {
    ...conditions,
    effectTemplate: buildAffixEffectTemplate({ target: row.target, ...conditions }) ?? undefined,
  }
}

function resetDraft() {
  draft.value = emptyDraft()
  draftError.value = null
}

function cancelEdit() {
  editingEntryId.value = ''
  resetDraft()
}

async function toggleEdit(entry: AffixLibraryEntry) {
  if (editingEntryId.value === entry.id) {
    cancelEdit()
    return
  }
  editingEntryId.value = entry.id
  draftError.value = null
  draft.value = {
    label: entry.label,
    target: entry.target,
    perRoll: entry.perRoll,
    cap: entry.cap,
    group: entry.group,
    applySituation: entry.applySituation || 'global',
    scope: normalizeBuffScopes(entry.scope),
    skillTargets: entry.skillTargets ? [...entry.skillTargets] : undefined,
    skillTargetsPendingReview: entry.skillTargetsPendingReview,
    effectTemplate: entry.effectTemplate,
  }
  await nextTick()
  document.querySelector('.affix-library-modal .add-entry')?.scrollIntoView({ block: 'nearest' })
}

async function submitForm() {
  const label = draft.value.label.trim()
  if (!label) {
    draftError.value = '请填写词条名称'
    return
  }
  if (!Number.isFinite(draft.value.perRoll) || draft.value.perRoll <= 0) {
    draftError.value = '每档数值须为正数'
    return
  }
  draftError.value = null
  const editingId = editingEntryId.value
  if (editingId) {
    const saved = await onUpdateEntry(editingId, {
      label,
      target: draft.value.target,
      perRoll: draft.value.perRoll,
      cap: draft.value.cap,
      group: draft.value.group.trim(),
      ...conditionFieldsFromForm(draft.value),
    })
    if (saved) cancelEdit()
    return
  }
  const entry = {
      label,
      target: draft.value.target,
      perRoll: draft.value.perRoll,
      cap: draft.value.cap,
      group: draft.value.group.trim(),
      rollCost: 1,
      enabledByDefault: true,
      ...conditionFieldsFromForm(draft.value),
  }
  if (await saveContent((state) => addCustomAffixLibraryEntry(state, entry))) resetDraft()
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="affix-library-overlay" role="presentation" @mousedown="onMaskMouseDown" @mouseup="onMaskMouseUp">
      <div class="affix-library-modal" role="dialog" aria-modal="true" aria-label="词条库">
        <header class="modal-header">
          <h2>词条库</h2>
          <button type="button" class="close-btn" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <div class="modal-body">
          <!-- 左：多套库 -->
          <aside class="set-pane">
            <div class="pane-head">
              <span class="pane-title">我的词条库（{{ store.sets.length }}）</span>
              <InfoTip
                label="官方预设说明"
                text="官方预设在服务器上、仅由管理员维护。你新建时可以复制其中的预设方案用于快速创建；新建后存于本机浏览器，后续由你维护。"
              />
              <button type="button" class="mini-btn" @click="startNewSet">+ 新建</button>
            </div>



            <div v-if="newSetMode" class="set-new-panel">
              <input
                ref="newSetInputRef"
                v-model="newSetName"
                type="text"
                class="field-input"
                :maxlength="AFFIX_LIBRARY_SET_NAME_MAX"
                placeholder="新库名…"
                @keyup.enter="commitNewSet"
                @keyup.esc="cancelNewSet"
              />

              <p class="option-caption">从哪来：</p>
              <label class="origin-option">
                <input
                  v-model="newSetSource"
                  type="radio"
                  :value="EMPTY_SET_SOURCE"
                  @change="newSetSourceTouched = true"
                />
                <span class="origin-body">
                  <strong>空配置</strong>
                  <span class="origin-desc">不加载官方预设，条目与分组都自己建</span>
                </span>
              </label>

              <!-- 官方预设有几套方案就列几项（用户 2026-09-13「要选到新方案」） -->
              <label
                v-for="scheme in schemeOptions"
                :key="scheme.name"
                class="origin-option"
              >
                <input
                  v-model="newSetSource"
                  type="radio"
                  :value="scheme.name"
                  @change="newSetSourceTouched = true"
                />
                <span class="origin-body">
                  <strong>预设词条方案「{{ scheme.name }}」</strong>
                </span>
              </label>

              <!-- 快照还没到手：如实说没有方案可选，不假装有 -->
              <p v-if="!schemeOptions.length" class="origin-desc origin-desc--hint">
                还没拿到官方预设（服务器没响应），暂时看不到可复制的方案；可以先用「空配置」
              </p>

              <div class="set-new-actions">
                <button type="button" class="mini-btn ok" :disabled="newSetBusy" @click="commitNewSet">
                  {{ newSetBusy ? '取官方预设…' : '确定' }}
                </button>
                <button type="button" class="mini-btn" :disabled="newSetBusy" @click="cancelNewSet">
                  取消
                </button>
              </div>
            </div>

            <ul class="set-list">
              <li
                v-for="set in store.sets"
                :key="set.id"
                class="set-item"
                :class="{ active: set.id === store.activeId }"
              >
                <template v-if="editingSetId === set.id">
                  <input
                    ref="renameInputRef"
                    v-model="setDraftName"
                    type="text"
                    class="field-input rename-input"
                    :maxlength="AFFIX_LIBRARY_SET_NAME_MAX"
                    @keyup.enter="commitRename"
                    @keyup.esc="cancelRename"
                  />
                  <button type="button" class="mini-btn ok" @click="commitRename">确定</button>
                  <button type="button" class="mini-btn" @click="cancelRename">取消</button>
                </template>
                <template v-else>
                  <button type="button" class="set-main" @click="switchSet(set.id)">
                    <span class="set-name">{{ set.name }}</span>
                    <span class="set-meta">
                      {{ setSummary(set.id).enabled }} / {{ setSummary(set.id).total }} 条参与
                    </span>
                  </button>
                  <!-- 空配置的库标一下，免得日后忘了它是从零搭的 -->
                  <span v-if="set.state.origin === 'empty'" class="set-badge set-badge--muted">
                    空配置
                  </span>
                  <span v-if="set.id === store.activeId" class="set-badge">使用中</span>
                  <button
                    type="button"
                    class="mini-btn icon"
                    title="重命名"
                    @click.stop="startRename(set.id)"
                  >
                    改名
                  </button>
                  <button
                    type="button"
                    class="mini-btn icon danger"
                    title="删除该库"
                    :disabled="store.sets.length <= 1"
                    @click.stop="startDeleteSet(set.id)"
                  >
                    删除
                  </button>
                </template>
              </li>
            </ul>

            <p v-if="pendingDeleteId" class="confirm-row danger">
              删除这套库的内容？
              <button type="button" class="mini-btn danger" @click="confirmDeleteSet">删除</button>
              <button type="button" class="mini-btn" @click="cancelDeleteSet">取消</button>
            </p>

            <div class="pane-actions">
              <button type="button" class="mini-btn" @click="exportCurrent">导出当前库</button>
              <button type="button" class="mini-btn" @click="triggerImport">导入为新库</button>
            </div>
            <input
              ref="fileInputRef"
              type="file"
              accept="application/json,.json"
              class="file-input"
              @change="onFilePicked"
            />

            <p v-if="importError" class="err">{{ importError }}</p>
            <p v-if="canExportOriginal" class="err" role="status">
              存档有无法识别的内容，可查看已读取的词条，但不能覆盖原档。
              <button type="button" class="mini-btn" @click="exportOriginalArchive">导出原始存档</button>
            </p>
            <p v-if="storageError" class="err" role="alert">
              {{ storageError }}
              <button type="button" class="mini-btn" :disabled="storageBusy" @click="reloadLibrary">
                重读词条库（放弃本页未保存修改）
              </button>
            </p>
            <p v-if="setMessage" class="ok-msg">{{ setMessage }}</p>
          </aside>

          <!-- 右：当前库的横向分页（组管理 → 各组 → 未分组） -->
          <section class="entry-pane">
            <div class="pane-head">
              <span class="pane-title">「{{ activeSet.name }}」</span>
              <label class="advanced-switch" title="关闭后只能勾选参与与调整单词条上限">
                <input v-model="advancedEditing" type="checkbox" />
                <span>高级编辑</span>
              </label>
            </div>

            <div class="tab-strip" role="tablist">
              <button
                type="button"
                class="chip"
                :class="{ active: activeTab === 'manage' }"
                role="tab"
                :aria-selected="activeTab === 'manage'"
                @click="activeTab = 'manage'"
              >
                组管理
              </button>
              <button
                v-for="group in groups"
                :key="group.name"
                type="button"
                class="chip"
                :class="{ active: activeTab === group.name }"
                role="tab"
                :aria-selected="activeTab === group.name"
                @click="activeTab = group.name"
              >
                {{ group.name }}
              </button>
              <button
                v-if="hasUngrouped"
                type="button"
                class="chip"
                :class="{ active: activeTab === UNGROUPED_TAB }"
                role="tab"
                :aria-selected="activeTab === UNGROUPED_TAB"
                @click="activeTab = UNGROUPED_TAB"
              >
                未分组
              </button>
            </div>

            <!-- 组页首行：组名 + 组额度（额度只在这里显示，改在组管理页） -->
            <div v-if="activeGroup" class="group-head">
              <span class="group-head-name">{{ activeGroup.name }}</span>
              <span class="group-head-cap">
                组额度：
                <strong>{{ activeGroup.cap === 0 ? '不限制' : activeGroup.cap }}</strong>
              </span>
              <span class="group-head-hint">
                {{
                  activeGroup.cap === 0
                    ? '这几条可以同时用满各自上限'
                    : `${GROUP_CAP_HINT}（改额度去「组管理」页）`
                }}
              </span>
              <button
                type="button"
                class="chip group-select-all"
                :disabled="!visibleEntries.length"
                :title="allVisibleEnabled ? '本页条目全部取消勾选' : '本页条目全部勾选'"
                @click="toggleAllVisible"
              >
                {{ allVisibleEnabled ? '全部取消' : '全选' }}
              </button>
            </div>
            <div v-if="activeTab === UNGROUPED_TAB" class="group-head">
              <span class="group-head-name">未分组</span>
              <span class="group-head-hint">这些条目不属于任何组，彼此不约束</span>
              <button
                type="button"
                class="chip group-select-all"
                :disabled="!visibleEntries.length"
                :title="allVisibleEnabled ? '本页条目全部取消勾选' : '本页条目全部勾选'"
                @click="toggleAllVisible"
              >
                {{ allVisibleEnabled ? '全部取消' : '全选' }}
              </button>
            </div>

            <!-- 批量改本组单词条上限：简单模式也显示（单词条上限在简单模式下本就能逐条调）
                 输入框**故意不预填**：它是一次性动作的入参，当前状态由右边「本组当前」说。
                 ⚠️ 这里**不能**用 `v-model.lazy`（2026-09-17 用户真机：填了数字直接点按钮没反应）：
                 lazy 只在失焦/回车时提交 → 按钮处于禁用态 → 禁用按钮既不接收点击、又不会让输入框失焦
                 → 值永远提交不上去，死锁。必须实时绑定，让按钮可用性跟着输入走。 -->
            <div v-if="activeTab !== 'manage'" class="group-cap-row">
              <span class="group-cap-label">本组单词条上限统一改成</span>
              <input
                v-model="batchEntryCapInput"
                class="group-cap-input"
                type="number"
                min="0"
                step="1"
                title="0 = 不限；填好再点右边按钮"
              />
              <button
                type="button"
                class="chip group-cap-apply"
                :disabled="!visibleEntries.length || batchEntryCapValue == null"
                :title="
                  batchEntryCapValue == null
                    ? '先填一个上限（0 = 不限）'
                    : `把本组 ${visibleEntries.length} 条的单词条上限都设成 ${batchEntryCapValue}`
                "
                @click="applyGroupEntryCaps"
              >
                应用到本组 {{ visibleEntries.length }} 条
              </button>
              <span class="group-cap-now">
                本组当前：<strong>{{ entryCapSummary }}</strong>
              </span>
            </div>

            <div v-if="activeTab !== 'manage'" class="entry-scroll">
              <table class="library-table library-table--entries">
                <colgroup>
                  <col class="col-participate" />
                  <col class="col-label" />
                  <col class="col-target" />
                  <col class="col-perroll" />
                  <col class="col-cap" />
                  <col class="col-group" />
                  <col class="col-del" />
                </colgroup>
                <thead>
                  <tr>
                    <th>参与</th>
                    <th>名称</th>
                    <th>目标</th>
                    <th>每档</th>
                    <th>上限</th>
                    <th>分组</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <template v-for="entry in visibleEntries" :key="entry.id">
                  <tr
                    :class="{ disabled: !enabledSet.has(entry.id), editing: editingEntryId === entry.id }"
                  >
                    <td>
                      <input
                        type="checkbox"
                        :checked="enabledSet.has(entry.id)"
                        @change="
                          onToggleEntry(entry.id, $event)
                        "
                      />
                    </td>
                    <td>
                      <input
                        class="inline-input"
                        :value="entry.label"
                        :disabled="simpleMode"
                        @change="
                          onUpdateEntry(entry.id, {
                            label: ($event.target as HTMLInputElement).value,
                          })
                        "
                      />
                    </td>
                    <td class="target-cell" :title="entry.target">
                      {{ affixTargetPickerSummary(entry.target) }}
                      <span
                        v-if="affixEntryConditionSummary(entry)"
                        class="condition-hint"
                      >
                        {{ affixEntryConditionSummary(entry) }}
                      </span>
                    </td>
                    <td>
                      <span class="per-roll-cell">
                        <input
                          class="inline-input num"
                          type="number"
                          step="0.1"
                          :value="entry.perRoll"
                          :disabled="simpleMode"
                          @change="
                            onUpdateEntry(entry.id, {
                              perRoll: Number(($event.target as HTMLInputElement).value),
                            })
                          "
                        />
                        <span class="unit-hint">{{ perRollUnitHint(entry.target) }}</span>
                      </span>
                    </td>
                    <td>
                      <input
                        class="inline-input num"
                        type="number"
                        min="0"
                        step="1"
                        :value="entry.cap"
                        title="0 表示不设上限"
                        @change="
                          onUpdateEntry(entry.id, {
                            cap: Number(($event.target as HTMLInputElement).value),
                          })
                        "
                      />
                    </td>
                    <td>
                      <select
                        class="inline-input"
                        :value="entry.group"
                        :disabled="simpleMode"
                        @change="onPickGroup(entry.id, ($event.target as HTMLSelectElement).value)"
                      >
                        <option value="">空=自由</option>
                        <option v-for="group in groups" :key="group.name" :value="group.name">
                          {{ group.name }}
                        </option>
                      </select>
                    </td>
                    <td class="actions-cell">
                      <button
                        v-if="!simpleMode"
                        type="button"
                        class="edit-btn"
                        :title="editingEntryId === entry.id ? '取消修改，回到新增' : '用下方表单改这条'"
                        @click="toggleEdit(entry)"
                      >
                        {{ editingEntryId === entry.id ? '收起' : '修改' }}
                      </button>
                      <button
                        type="button"
                        class="del-btn"
                        title="删除该条目（默认条目可用「恢复默认」找回）"
                        :disabled="simpleMode"
                        @click="onRemoveEntry(entry.id)"
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                  </template>
                </tbody>
              </table>
            </div>

            <div v-if="activeTab !== 'manage' && !simpleMode" class="add-entry">
              <h5>{{ editingEntryId ? '修改词条' : '新增词条' }}</h5>
              <AffixLibraryEntryFields
                :entry="draft"
                :groups="groups"
                empty-group-label="空=自由"
              >
                <button type="button" class="btn-primary" @click="submitForm">
                  {{ editingEntryId ? '完成' : '添加' }}
                </button>
              </AffixLibraryEntryFields>
              <p v-if="draftError" class="err">{{ draftError }}</p>
            </div>


            <InfoTip
              v-if="activeTab !== 'manage'"
              label="词条档数说明"
              text="同一字段有多条词条时，档数会相加（各条按自己的每档值分别折算后累加），排列顺序不影响结果。"
            />

            <!-- 组管理页：建 / 改名 / 改额度 / 删（额度只在这一处维护） -->
            <template v-else>
              <div class="entry-scroll">
                <table class="library-table library-table--groups">
                  <colgroup>
                    <col class="col-groupname" />
                    <col class="col-groupcap" />
                    <col class="col-groupexclude" />
                    <col class="col-groupnote" />
                    <col class="col-del" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>组名</th>
                      <th>组额度</th>
                      <th>不占词条数</th>
                      <th>说明</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="group in groups" :key="group.name">
                      <td>
                        <input
                          class="inline-input"
                          type="text"
                          :value="group.name"
                          :disabled="simpleMode"
                          @change="onRenameGroup(group.name, $event)"
                        />
                      </td>
                      <td>
                        <input
                          class="inline-input num"
                          type="number"
                          min="0"
                          step="1"
                          :value="group.cap"
                          title="组内各条档数之和的上限；0 = 不限"
                          :disabled="simpleMode"
                          @change="
                            onSetGroupCap(
                              group.name,
                              Number(($event.target as HTMLInputElement).value),
                            )
                          "
                        />
                      </td>
                      <td class="group-exclude-cell">
                        <label class="group-exclude-toggle" :title="GROUP_EXCLUDE_HINT">
                          <input
                            type="checkbox"
                            aria-label="不占词条数"
                            :checked="group.excludedFromTotalRolls === true"
                            :disabled="simpleMode"
                            @change="
                              onSetGroupExcluded(
                                group.name,
                                $event,
                              )
                            "
                          />
                        </label>
                      </td>
                      <td class="type-cell">
                        {{ group.cap === 0 ? GROUP_CAP_UNLIMITED_HINT : GROUP_CAP_HINT }}
                      </td>
                      <td>
                        <button
                          type="button"
                          class="del-btn"
                          title="只删这个分组，组内条目会变回未分组"
                          :disabled="simpleMode"
                          @click="onRemoveGroup(group.name)"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                    <tr v-if="!groups.length">
                      <td colspan="4" class="empty-cell">
                        还没有分组。分组用来表达「这几条共享一个档数额度」—— 比如 5 号位主属性
                        只能选一个，就建一个额度 1 的组，把候选条目放进去。
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div v-if="!simpleMode" class="add-entry">
                <h5>新建分组</h5>
                <div class="add-grid">
                  <label>
                    <span>组名</span>
                    <input v-model="newGroupDraftName" type="text" placeholder="如：5号位主属性" />
                  </label>
                  <label>
                    <span>组额度</span>
                    <input
                      v-model.number="newGroupDraftCap"
                      type="number"
                      min="0"
                      step="1"
                      title="组内各条档数之和的上限；0 = 不限"
                    />
                  </label>
                  <button type="button" class="btn-primary" @click="submitNewGroup">
                    添加分组
                  </button>
                </div>
              </div>

              <p v-if="groupError" class="err">{{ groupError }}</p>
              <p v-if="simpleMode" class="footnote">
                当前是只读模式：可以勾选条目、调单词条上限；新建 / 删除 / 改名分组、
                改组额度需要先勾上右上角的「高级编辑」。
              </p>

              <InfoTip
                v-else
                label="删分组说明"
                text="删分组只删组本身，组内条目会变回未分组（条目不会被删掉）。条目在「词条」页的下拉里选组，额度不够时求解器会少分配档数。"
              />
              <div class="pane-actions">
                <button
                  type="button"
                  class="mini-btn"
                  title="把整份词条库恢复成预设（自建条目与所有改动都会没）"
                  @click="onRestoreDefaults"
                >
                  恢复默认
                </button>
              </div>
            </template>
          </section>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.affix-library-overlay {
  position: fixed;
  inset: 0;
  z-index: 1250;
  background: rgba(0, 0, 0, 0.55);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.affix-library-modal {
  width: 1080px;
  height: 720px;
  max-width: calc(100vw - 2rem);
  max-height: calc(100vh - 2rem);
  border: 1px solid #2d323a;
  border-radius: 14px;
  background: linear-gradient(180deg, #171a1f 0%, #12151a 100%);
  color: #e4e8ef;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.5);
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.85rem 1rem;
  border-bottom: 1px solid #2d323a;
  flex-shrink: 0;
}

.modal-header h2 {
  margin: 0;
  font-size: 1rem;
  color: #f0f2f6;
}

.close-btn {
  border: none;
  background: transparent;
  color: #9aa3b0;
  font-size: 1.4rem;
  line-height: 1;
  cursor: pointer;
}

.close-btn:hover {
  color: #f0f2f6;
}

.modal-body {
  flex: 1;
  min-height: 0;
  display: grid;
  /* minmax(0, …) 两列都写上：右列是宽表格，默认的 `1fr` 有 min-content 下限，
     窄屏时会把左列挤出去、整块横向溢出。 */
  grid-template-columns: minmax(0, 280px) minmax(0, 1fr);
}

/* 窄屏（手机 / 分屏）：两栏改成上下两段，表格自己横向滚动 */
@media (max-width: 820px) {
  .affix-library-modal {
    width: calc(100vw - 1rem);
    height: calc(100vh - 1rem);
  }

  .modal-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }

  .set-pane {
    border-right: none;
    border-bottom: 1px solid #2d323a;
    max-height: 38vh;
    overflow-y: auto;
  }
}

/* ---------- 左：库列表 ---------- */

.set-pane {
  border-right: 1px solid #2d323a;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0.7rem 0.75rem;
  gap: 0.5rem;
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-shrink: 0;
}

.pane-title {
  font-size: 0.85rem;
  font-weight: 600;
  color: #cfd6e0;
}

/* 右栏横向分页条（组管理 → 各组 → 未分组）：按钮本体用统一 chip，这里只管排布 */
.tab-strip {
  display: flex;
  gap: 0.35rem;
  overflow-x: auto;
  padding-bottom: 0.2rem;
  flex-shrink: 0;
}

.tab-strip .chip {
  flex-shrink: 0;
}

/* 高级编辑开关 */
.advanced-switch {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.76rem;
  color: #9aa3b0;
  margin-left: auto;
  cursor: pointer;
  user-select: none;
}

/* 组页首行：组名 + 额度 */
.group-head {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  flex-shrink: 0;
  font-size: 0.8rem;
  color: #cfd6e0;
}

.group-head-name {
  font-weight: 600;
}

.group-head-cap strong {
  color: #f0dfb4;
}

.group-head-hint {
  color: #8b94a1;
  font-size: 0.74rem;
}

/* 组页「全选 / 全部取消」：靠右站，不跟组名抢位置 */
.group-select-all {
  margin-left: auto;
  flex-shrink: 0;
}

/* 批量改本组单词条上限：一行（标签 + 输入 + 应用 + 当前值）
   颜色不硬写：跟着所在表格的正文色走，白天主题由 calculatorLight.css 覆盖 */
/* 组管理：不占词条数的勾选 + 额度说明（配色不硬写，跟着所在表格的正文字色走） */
.group-exclude-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  cursor: pointer;
}

.group-cap-note {
  display: block;
  margin-top: 0.15rem;
  opacity: 0.75;
}

.group-cap-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  flex-shrink: 0;
  font-size: 0.8rem;
  color: inherit;
}

.group-cap-input {
  width: 4.5rem;
  padding: 0.2rem 0.4rem;
  border: 1px solid #3a4049;
  border-radius: 6px;
  background: #10131a;
  color: #e4e8ef;
  font: inherit;
}

/* 「本组当前」跟标签同色（之前用注释灰 → 白天主题下几乎看不见） */
.group-cap-now {
  color: inherit;
  font-size: 0.78rem;
}

.group-cap-now strong {
  color: #f0dfb4;
}

.empty-cell {
  color: #8b94a1;
  font-size: 0.78rem;
  padding: 0.6rem 0.45rem;
}

/* 常驻说明：官方预设是底料，列表里看不到它 —— 不写一句会被当成 bug */

.set-new-panel {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  flex-shrink: 0;
  border: 1px solid #3a4049;
  border-radius: 9px;
  padding: 0.45rem;
  margin-bottom: 0.35rem;
  background: #14181f;
}

.option-caption {
  margin: 0;
  font-size: 0.72rem;
  color: #8b94a1;
}

.origin-option {
  display: flex;
  align-items: flex-start;
  gap: 0.4rem;
  font-size: 0.74rem;
  color: #cdd3dc;
  cursor: pointer;
}

.origin-option input[type='radio'] {
  margin-top: 0.15rem;
  flex-shrink: 0;
}

.origin-body {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.origin-desc {
  font-size: 0.68rem;
  line-height: 1.4;
  color: #7d8694;
}

/* 「还没拿到预设」这类提示：不跟真选项抢注意力，但要说清为什么没得选 */
.origin-desc--hint {
  margin: 0;
  padding-top: 0.1rem;
}

.set-new-actions {
  display: flex;
  gap: 0.3rem;
  margin-top: 0.1rem;
}

.field-input {
  flex: 1;
  min-width: 0;
  border: 1px solid #3a4049;
  border-radius: 8px;
  background: #10131a;
  color: #e4e8ef;
  font: inherit;
  font-size: 0.82rem;
  padding: 0.25rem 0.45rem;
}

.rename-input {
  font-size: 0.8rem;
}

.set-list {
  list-style: none;
  margin: 0;
  padding: 0;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.set-item {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  border: 1px solid #2d323a;
  border-radius: 9px;
  padding: 0.3rem 0.4rem;
  background: #161a21;
}

.set-item.active {
  border-color: #c9a55c;
  background: #221d13;
}

.set-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.1rem;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-align: left;
  padding: 0.1rem 0.15rem;
}

.set-name {
  font-size: 0.85rem;
  color: #eef1f6;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.set-meta {
  font-size: 0.72rem;
  color: #8b94a1;
}

.set-badge {
  flex-shrink: 0;
  font-size: 0.68rem;
  color: #5c4818;
  background: #e8d3a0;
  border-radius: 999px;
  padding: 0.05rem 0.4rem;
}

.pane-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  flex-shrink: 0;
  border-top: 1px solid #2d323a;
  padding-top: 0.5rem;
}

.file-input {
  display: none;
}

.mini-btn {
  border: 1px solid #3a4049;
  border-radius: 8px;
  background: #1b1f27;
  color: #cfd6e0;
  font: inherit;
  font-size: 0.76rem;
  padding: 0.2rem 0.5rem;
  cursor: pointer;
}

.mini-btn:hover:not(:disabled) {
  border-color: #c9a55c;
  color: #f0f2f6;
}

.mini-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.mini-btn.ok {
  border-color: #c9a55c;
  background: #2a2314;
  color: #f0dfb4;
}

.mini-btn.danger:hover:not(:disabled) {
  border-color: #d16b6b;
  color: #f3c9c9;
}

.confirm-row {
  margin: 0;
  font-size: 0.78rem;
  color: #d8dde6;
  display: flex;
  align-items: center;
  gap: 0.35rem;
  flex-wrap: wrap;
  flex-shrink: 0;
}

/* 危险确认句（删除这套库）：淡粉在深色底上像褪色正文，改成错误红 —— 一眼看出是危险操作 */
.confirm-row.danger {
  color: #f08c8c;
}

.err {
  margin: 0;
  font-size: 0.78rem;
  color: #f08c8c;
}

.ok-msg {
  margin: 0;
  font-size: 0.78rem;
  color: #a8d5a8;
}

/* ---------- 右：条目编辑 ---------- */

.entry-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0.7rem 0.85rem;
  gap: 0.5rem;
}

.entry-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid #2d323a;
  border-radius: 10px;
}

.library-table {
  width: 100%;
  /* 固定表格布局：输入框自带约 20 字符的固有宽度，不锁列宽的话「每档 / 上限」会被撑到 200px+ */
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 0.8rem;
}

/* 单元格里的输入框要能被列宽约束住（否则固有宽度仍是撑宽的元凶） */
.library-table td > .inline-input,
.library-table td .per-roll-cell > .inline-input,
.library-table td select.inline-input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.library-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: #1b1f27;
  color: #9aa3b0;
  font-weight: 600;
  text-align: left;
  padding: 0.4rem 0.45rem;
  border-bottom: 1px solid #2d323a;
  white-space: nowrap;
}

.library-table td {
  padding: 0.25rem 0.45rem;
  border-bottom: 1px solid #23282f;
}

.library-table tr.disabled {
  opacity: 0.5;
}

.library-table tr.editing td {
  background: rgba(201, 165, 92, 0.08);
}

/** 目标列：只读摘要（时机 · 组 · 叶子）；改目标走底部同一套表单 */
.target-cell {
  color: #9aa3b0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.condition-hint {
  display: block;
  margin-top: 0.1rem;
  font-size: 0.7rem;
  color: #c9a55c;
  white-space: normal;
}

.check-row {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  color: #e4e8ef;
  font-size: 0.8rem;
}

/* ---------- 列宽（固定表格布局，不锁宽度输入框会把列撑到 200px+） ---------- */

.library-table--entries .col-participate {
  width: 46px;
}
/*
 * 名称列必须给宽度：`table-layout: fixed` 下没设宽度的列在容器不够宽时会被**压到 0px**
 * （实测：加了「目标」列后名称列变成 0，名字整列看不见）。
 * 给了宽度后容器更窄就整体横向滚动（`.entry-scroll` 已是 `overflow: auto`），不会再挤没谁。
 */
.library-table--entries .col-label {
  width: 190px;
}
.library-table--entries .col-target {
  width: 200px;
}
.library-table--entries .col-perroll {
  width: 104px;
}
.library-table--entries .col-cap {
  width: 72px;
}
.library-table--entries .col-group {
  width: 118px;
}
.library-table--entries .col-del,
.library-table--groups .col-del {
  width: 88px;
}

.library-table--groups .col-groupcap {
  width: 96px;
}
/* 「不占词条数」单独一列：与说明文字分开，别再挤在一格里（用户 2026-09-18） */
.library-table--groups .col-groupexclude {
  width: 96px;
}
.library-table--groups .col-groupnote {
  width: 260px;
}

.group-exclude-cell {
  text-align: center;
}

.inline-input {
  width: 100%;
  min-width: 0;
  border: 1px solid #3a4049;
  border-radius: 6px;
  background: #10131a;
  color: #e4e8ef;
  font: inherit;
  font-size: 0.78rem;
  padding: 0.15rem 0.35rem;
}

.inline-input.num {
  text-align: right;
}

.per-roll-cell {
  display: inline-flex;
  align-items: center;
  gap: 0.15rem;
  width: 100%;
}

/* 输入框吃掉单位槽以外的空间；单位槽宽度固定 → 每行输入框等宽、右边缘对齐 */
.per-roll-cell > .inline-input {
  flex: 1 1 auto;
}

.unit-hint {
  /* 固定宽度（不是 auto）：% 只在百分比行出现，auto 会让那些行的输入框被挤窄 */
  flex: 0 0 0.62rem;
  width: 0.62rem;
  text-align: left;
  color: #8b94a1;
  font-size: 0.75rem;
  line-height: 1;
}

.del-btn {
  border: none;
  background: transparent;
  color: #9aa3b0;
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
}

.del-btn:hover {
  color: #f08c8c;
}

.actions-cell {
  white-space: nowrap;
}

.edit-btn {
  border: 1px solid #3a4049;
  border-radius: 6px;
  background: #10131a;
  color: #e4e8ef;
  font: inherit;
  font-size: 0.74rem;
  padding: 0.12rem 0.4rem;
  margin-right: 0.2rem;
  cursor: pointer;
}

.edit-btn:hover {
  border-color: #c9a55c;
}

.add-entry {
  flex-shrink: 0;
}

.add-entry h5 {
  margin: 0 0 0.35rem;
  font-size: 0.82rem;
  color: #cfd6e0;
}

.add-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 0.45rem;
  align-items: end;
}

.add-grid label {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.75rem;
  color: #9aa3b0;
}

.add-grid input,
.add-grid select {
  border: 1px solid #3a4049;
  border-radius: 7px;
  background: #10131a;
  color: #e4e8ef;
  font: inherit;
  font-size: 0.8rem;
  padding: 0.2rem 0.4rem;
  /* 输入框默认有一份固定的内容宽度，不给 100% 会顶出网格格子 */
  width: 100%;
  min-width: 0;
}

.add-grid .add-grid--wide {
  grid-column: 1 / -1;
}

.btn-primary {
  border: 1px solid #c9a55c;
  border-radius: 8px;
  background: #2a2314;
  color: #f0dfb4;
  font: inherit;
  font-size: 0.8rem;
  padding: 0.28rem 0.7rem;
  cursor: pointer;
  height: fit-content;
}

.btn-primary:hover {
  background: #3a3018;
}

.footnote {
  margin: 0;
  font-size: 0.72rem;
  color: #8b94a1;
  flex-shrink: 0;
}

.add-entry + .footnote {
  margin-top: 2.4em;
}
</style>
