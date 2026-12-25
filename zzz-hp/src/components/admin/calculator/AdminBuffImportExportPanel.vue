<script setup lang="ts">
import AdminWorkDialog from './AdminWorkDialog.vue'
import AdminPageHeading from './AdminPageHeading.vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import { computed, nextTick, onMounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'
import {
  fetchCalculatorBuffSnapshot,
  importCalculatorBuffSnapshotFile,
  isAdminAuthError,
} from '@/api/calculatorBuffs'
import { fetchAffixPreset, type AffixPresetSchemeDoc } from '@/api/affixPreset'
import AdminConfirmDialog from '@/components/admin/AdminConfirmDialog.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type {
  CalculatorBuffData,
  CalculatorBuffImportSummary,
} from '@/types/calculator'
import { clearAdminAuthenticated } from '@/utils/adminAuth'
import { isCustomSkillGroup } from '@/utils/skillGroup'
import '@/components/admin/calculator/adminCalculatorPanel.css'

const router = useRouter()

const store = useCalculatorBuffStore()
const {
  agents,
  wengines,
  bangboos,
  driveDiscs,
  damageEventModes,
  presetSkills,
  skillGroups,
} = storeToRefs(store)

/** 管理端导入导出只碰预设组，不含计算页本机自建 */
const presetSkillGroups = computed(() =>
  skillGroups.value.filter((item) => !isCustomSkillGroup(item)),
)

type SnapshotKey = keyof Pick<
  CalculatorBuffData,
  | 'agents'
  | 'wengines'
  | 'bangboos'
  | 'driveDiscs'
  | 'damageEventModes'
  | 'skills'
  | 'skillGroups'
  | 'affixPresets'
>
type ExportScope = 'all' | SnapshotKey | 'picked'

interface PickRow {
  id: string
  title: string
  hint: string
}

const TYPE_LABELS: Record<SnapshotKey, string> = {
  agents: '角色',
  wengines: '音擎',
  bangboos: '邦布',
  driveDiscs: '驱动盘',
  damageEventModes: '伤害事件模式',
  skills: '招式库',
  skillGroups: '技能组',
  affixPresets: '词条库',
}

const SNAPSHOT_KEYS = Object.keys(TYPE_LABELS) as SnapshotKey[]

/**
 * 词条库这一类与前 7 类的两处不同，凡涉及它的分支都从此处取键，别散写字面量：
 * 1. 值不是数组，是 `{ kind, schemes }` 层级结构；
 * 2. 写入是**整份替换同名方案**，不是按 id 增量。
 *
 * 声明成字面量（而不是 `: SnapshotKey`）是必要的：各处的
 * `if (key === AFFIX_PRESET_KEY) …continue` 靠它把 key 收窄成其余各类的数组类型，
 * 否则 `snapshot[key].filter(...)` 这类访问过不了类型检查。
 */
const AFFIX_PRESET_KEY = 'affixPresets' as const

/** 快照 `kind` 标记，与后端 / `scripts/export-affix-preset.mjs` 同值 */
const AFFIX_PRESET_KIND = 'zzz-hp-affix-preset'

const showSelection = ref(false)
const mobileSide = ref<'export' | 'import'>('export')
const exportScope = ref<ExportScope>('picked')
const pickType = ref<SnapshotKey>('agents')
const pickQuery = ref('')
const selectedIds = ref<Record<SnapshotKey, string[]>>({
  agents: [],
  wengines: [],
  bangboos: [],
  driveDiscs: [],
  damageEventModes: [],
  skills: [],
  skillGroups: [],
  affixPresets: [],
})

/** 词条库的方案清单（供自选 picker 列行）；拉不到就空着，不影响其他分类 */
const affixSchemeRows = ref<AffixPresetSchemeDoc[]>([])

onMounted(async () => {
  try {
    const snapshot = await fetchAffixPreset()
    affixSchemeRows.value = snapshot.schemes ?? []
  } catch {
    affixSchemeRows.value = []
  }
})

const exporting = ref(false)
const importing = ref(false)
const message = ref('')
const messageKind = ref<'ok' | 'err'>('ok')
const importBody = ref<HTMLElement>()
const importedFileName = ref('')
const importSummary = ref<CalculatorBuffImportSummary | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const pendingFile = ref<File | null>(null)
const pendingPreview = ref<{ label: string; count: number }[]>([])
const importConfirmVisible = ref(false)
const authDialogVisible = ref(false)

const agentNameById = computed(() => {
  const map = new Map<string, string>()
  for (const item of agents.value) map.set(item.id, item.name)
  return map
})

function agentHint(agentId: string | undefined) {
  if (!agentId) return '通用'
  return agentNameById.value.get(agentId) || agentId
}

const pickLists = computed<Record<SnapshotKey, PickRow[]>>(() => ({
  agents: agents.value.map((item) => ({
    id: item.id,
    title: item.name,
    hint: [item.profession, item.element, item.id].filter(Boolean).join(' · '),
  })),
  wengines: wengines.value.map((item) => ({
    id: item.id,
    title: item.name,
    hint: [item.profession, item.rarity ? `${item.rarity}星` : '', item.id].filter(Boolean).join(' · '),
  })),
  bangboos: bangboos.value.map((item) => ({
    id: item.id,
    title: item.name,
    hint: item.id,
  })),
  driveDiscs: driveDiscs.value.map((item) => ({
    id: item.id,
    title: item.name,
    hint: item.id,
  })),
  damageEventModes: damageEventModes.value.map((item) => ({
    id: item.id,
    title: item.name,
    hint: `${agentHint(item.agentId)} · ${item.id}`,
  })),
  skills: presetSkills.value.map((item) => ({
    id: item.id,
    title: item.name,
    hint: `${agentHint(item.agentId)}${item.element ? ` · ${item.element}` : ''} · ${item.id}`,
  })),
  skillGroups: presetSkillGroups.value.map((item) => ({
    id: item.id,
    title: item.name,
    hint: `${agentHint(item.agentId)} · ${item.members.length} 段 · ${item.id}`,
  })),
  affixPresets: affixSchemeRows.value.map((item) => ({
    id: item.name,
    title: item.name,
    hint: `${item.isDefault ? '默认方案 · ' : ''}${item.entryCount} 条 · 导入时整份替换同名方案`,
  })),
}))

const counts = computed(() =>
  SNAPSHOT_KEYS.map((key) => ({
    key,
    label: TYPE_LABELS[key],
    count: pickLists.value[key].length,
  })),
)

const filteredPickRows = computed(() => {
  const keyword = pickQuery.value.trim().toLowerCase()
  const rows = pickLists.value[pickType.value]
  if (!keyword) return rows
  return rows.filter(
    (row) =>
      row.title.toLowerCase().includes(keyword) ||
      row.hint.toLowerCase().includes(keyword) ||
      row.id.toLowerCase().includes(keyword),
  )
})

const selectedCount = computed(() =>
  SNAPSHOT_KEYS.reduce((sum, key) => sum + selectedIds.value[key].length, 0),
)

const selectedSummary = computed(() =>
  SNAPSHOT_KEYS.filter((key) => selectedIds.value[key].length)
    .map((key) => `${TYPE_LABELS[key]} ${selectedIds.value[key].length}`)
    .join('、'),
)

/** 只勾了词条库时，计数单位是「套方案」而不是「条」 */
const selectedUnit = computed(() =>
  selectedCount.value > 0 && selectedIds.value[AFFIX_PRESET_KEY].length === selectedCount.value
    ? '套方案'
    : '条',
)

const selectedRows = computed(() => SNAPSHOT_KEYS.map(key => {
  const catalog = new Map(pickLists.value[key].map(item => [item.id, item]))
  return {
    key, title: TYPE_LABELS[key],
    items: selectedIds.value[key].map(id => catalog.get(id) ?? { id, title: id, hint: '此条目已不在当前列表' }),
  }
}).filter(group => group.items.length))

function unpick(key: SnapshotKey, id: string) {
  selectedIds.value[key] = selectedIds.value[key].filter(item => item !== id)
}
function isPicked(id: string) {
  return selectedIds.value[pickType.value].includes(id)
}

function togglePicked(id: string) {
  const current = selectedIds.value[pickType.value]
  selectedIds.value[pickType.value] = current.includes(id)
    ? current.filter((item) => item !== id)
    : [...current, id]
}

function selectFiltered() {
  const ids = new Set(selectedIds.value[pickType.value])
  for (const row of filteredPickRows.value) ids.add(row.id)
  selectedIds.value[pickType.value] = [...ids]
}

function clearCurrentType() {
  selectedIds.value[pickType.value] = []
}

function clearAllPicked() {
  for (const key of SNAPSHOT_KEYS) selectedIds.value[key] = []
}

function openPickedType(key: SnapshotKey) {
  mobileSide.value = 'export'
  exportScope.value = 'picked'
  pickType.value = key
  pickQuery.value = ''
}

function emptySnapshot(exportedAt?: string): CalculatorBuffData {
  return {
    agents: [],
    wengines: [],
    bangboos: [],
    driveDiscs: [],
    damageEventModes: [],
    skills: [],
    skillGroups: [],
    affixPresets: { kind: AFFIX_PRESET_KIND, exportedAt, schemes: [] },
    exportedAt,
  }
}

/** 快照里某一类的条数 —— 词条库数的是**方案数**，不是条目数 */
function countInSnapshot(data: CalculatorBuffData, key: SnapshotKey): number {
  if (key === AFFIX_PRESET_KEY) return data.affixPresets?.schemes.length ?? 0
  return data[key]?.length ?? 0
}

/** 选中文件后的预览条数（读的是还没过校验的裸 JSON，所以单独判一层） */
function previewCount(data: Record<string, unknown>, key: SnapshotKey): number {
  if (key === AFFIX_PRESET_KEY) {
    const affix = data[AFFIX_PRESET_KEY] as { schemes?: unknown } | undefined
    return Array.isArray(affix?.schemes) ? affix.schemes.length : 0
  }
  const value = data[key]
  return Array.isArray(value) ? value.length : 0
}

function stamp() {
  return new Date().toISOString().slice(0, 10)
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], {
    type: 'application/json;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

function pickSnapshotSlice(snapshot: CalculatorBuffData, scope: SnapshotKey): CalculatorBuffData {
  const empty = emptySnapshot(snapshot.exportedAt)
  if (scope === AFFIX_PRESET_KEY) {
    empty.affixPresets = snapshot.affixPresets ?? empty.affixPresets
    return empty
  }
  empty[scope] = (snapshot[scope] ?? []) as never
  return empty
}

function filterSnapshotByPicks(snapshot: CalculatorBuffData): CalculatorBuffData {
  const empty = emptySnapshot(snapshot.exportedAt)
  for (const key of SNAPSHOT_KEYS) {
    const ids = new Set(selectedIds.value[key])
    if (!ids.size) continue
    if (key === AFFIX_PRESET_KEY) {
      // 词条库这边勾的是**方案名**（不是条目 id），整份方案一起进出
      empty.affixPresets = {
        ...snapshot.affixPresets,
        kind: snapshot.affixPresets?.kind ?? AFFIX_PRESET_KIND,
        schemes: (snapshot.affixPresets?.schemes ?? []).filter((item) => ids.has(item.name)),
      }
      continue
    }
    empty[key] = (snapshot[key] ?? []).filter((item) => ids.has(item.id)) as never
  }
  return empty
}

async function exportSnapshot() {
  exporting.value = true
  message.value = ''
  importSummary.value = null
  try {
    if (exportScope.value === 'picked') {
      if (!selectedCount.value) throw new Error('请先勾选要导出的条目')
      const snapshot = await fetchCalculatorBuffSnapshot()
      const payload = filterSnapshotByPicks(snapshot)
      const total = SNAPSHOT_KEYS.reduce((sum, key) => sum + countInSnapshot(payload, key), 0)
      if (!total) throw new Error('勾选的条目在数据库中已不存在，请刷新后再试')
      const onlyKey = SNAPSHOT_KEYS.find((key) => countInSnapshot(payload, key) === total)
      const filename = onlyKey
        ? `zzz-hp-${onlyKey}-picked-${total}-${stamp()}.json`
        : `zzz-hp-picked-${total}-${stamp()}.json`
      downloadJson(filename, payload)
      messageKind.value = 'ok'
      message.value = `已导出 ${selectedSummary.value}`
      return
    }

    const snapshot = await fetchCalculatorBuffSnapshot()
    const payload =
      exportScope.value === 'all' ? snapshot : pickSnapshotSlice(snapshot, exportScope.value)
    const filename =
      exportScope.value === 'all'
        ? `zzz-hp-calculator-buffs-${stamp()}.json`
        : `zzz-hp-${exportScope.value}-${stamp()}.json`
    downloadJson(filename, payload)
    messageKind.value = 'ok'
    message.value =
      exportScope.value === 'all'
        ? '已导出全部计算器增益快照'
        : `已导出全部${TYPE_LABELS[exportScope.value]}`
  } catch (err) {
    if (isAdminAuthError(err)) {
      openAuthDialog()
      return
    }
    messageKind.value = 'err'
    message.value = err instanceof Error ? err.message : '导出失败'
  } finally {
    exporting.value = false
  }
}

function openFilePicker() {
  fileInputRef.value?.click()
}

async function onFileChosen(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importSummary.value = null
  message.value = ''
  pendingFile.value = file
  pendingPreview.value = []
  try {
    const text = await file.text()
    if (pendingFile.value !== file) return
    const raw = JSON.parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>
    const data = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as Record<string, unknown>
    pendingPreview.value = SNAPSHOT_KEYS.map((key) => ({
      label: TYPE_LABELS[key],
      count: previewCount(data, key),
    })).filter((row) => row.count > 0)
    if (!pendingPreview.value.length) {
      // 整份文件只有词条库：`export-affix-preset.mjs` 的产物，或旧单方案扁平格式
      if (Array.isArray(data.schemes)) {
        pendingPreview.value = [
          { label: `${TYPE_LABELS[AFFIX_PRESET_KEY]}（按方案整份替换）`, count: data.schemes.length },
        ]
      } else if (Array.isArray(data.entries) || Array.isArray(data.groups)) {
        pendingPreview.value = [
          { label: `${TYPE_LABELS[AFFIX_PRESET_KEY]}（单方案 → 默认方案）`, count: 1 },
        ]
      } else if (data.id) {
        pendingPreview.value = [{ label: '单条增益（导入时自动识别类型）', count: 1 }]
      } else {
        throw new Error('文件中没有可识别的增益条目')
      }
    }
    messageKind.value = 'ok'
    message.value =
      previewCount(data, AFFIX_PRESET_KEY) > 0 || Array.isArray(data.schemes) || Array.isArray(data.entries) || Array.isArray(data.groups)
        ? `已读取 ${file.name}，确认后写入数据库（词条库按方案整份替换，其余按 ID 更新、不删除未出现的条目）`
        : `已读取 ${file.name}，确认后写入数据库（按 ID 更新，不删除未出现的条目）`
  } catch (err) {
    if (pendingFile.value !== file) return
    pendingFile.value = null
    pendingPreview.value = []
    messageKind.value = 'err'
    message.value = err instanceof Error ? err.message : '读取文件失败'
  }
}

function cancelPending() {
  message.value = ''
  pendingFile.value = null
  pendingPreview.value = []
}

function openAuthDialog() {
  authDialogVisible.value = true
  messageKind.value = 'err'
  message.value = '管理员会话无效或已过期，请重新登录后再导入 / 导出'
}

function goRelogin() {
  authDialogVisible.value = false
  clearAdminAuthenticated()
  void router.push({
    path: '/admin/login',
    query: { redirect: router.currentRoute.value.fullPath },
  })
}

function askImportConfirm() {
  if (!pendingFile.value) return
  importConfirmVisible.value = true
}

function closeImportConfirm() {
  if (importing.value) return
  importConfirmVisible.value = false
}

async function confirmImport() {
  if (!pendingFile.value) return
  importing.value = true
  message.value = ''
  try {
    const summary = await importCalculatorBuffSnapshotFile(pendingFile.value)
    importedFileName.value = pendingFile.value.name
    importSummary.value = summary
    void nextTick(() => { if (importBody.value) importBody.value.scrollTop = 0 })
    pendingFile.value = null
    pendingPreview.value = []
    importConfirmVisible.value = false
    await store.loadAll(true)
    const totalCreated = Object.values(summary).reduce((sum, row) => sum + row.created, 0)
    const totalUpdated = Object.values(summary).reduce((sum, row) => sum + row.updated, 0)
    const totalErrors = Object.values(summary).reduce((sum, row) => sum + row.errors.length, 0)
    messageKind.value = totalErrors ? 'err' : 'ok'
    message.value = totalErrors
      ? `导入完成：新增 ${totalCreated}，更新 ${totalUpdated}，失败 ${totalErrors} 条`
      : `导入完成：新增 ${totalCreated}，更新 ${totalUpdated}`
  } catch (err) {
    importConfirmVisible.value = false
    if (isAdminAuthError(err)) {
      openAuthDialog()
      return
    }
    messageKind.value = 'err'
    message.value = err instanceof Error ? err.message : '导入失败'
  } finally {
    importing.value = false
  }
}

function summaryRows(summary: CalculatorBuffImportSummary) {
  return SNAPSHOT_KEYS.map((key) => ({
    key,
    label: TYPE_LABELS[key],
    ...summary[key],
  }))
}
</script>

<template>
  <section class="editor-panel import-export-panel">
    <AdminPageHeading title="增益导入 / 导出" icon="swap"
      description="完整快照从数据库读取。选择上方分类可切换到自选导出，勾选的条目会跨分类保留。">
      <template #actions>
        <button type="button" class="secondary-btn selection-count" :disabled="!selectedCount" @click="showSelection = true">
          已选清单 · {{ selectedCount }} {{ selectedUnit }}
        </button>
      </template>
    </AdminPageHeading>

    <div class="admin-tools count-grid" aria-label="选择导出分类">
      <button
        v-for="item in counts"
        :key="item.key"
        type="button"
        class="count-card"
        :class="{ active: exportScope === 'picked' && pickType === item.key }"
        :aria-pressed="exportScope === 'picked' && pickType === item.key"
        @click="openPickedType(item.key)"
      >
        <span class="count-label">{{ item.label }}</span>
        <strong class="count-value">{{ item.count }}</strong>
        <small v-if="selectedIds[item.key].length" :title="'已选 ' + selectedIds[item.key].length + ' 条'">✓</small>
      </button>
      <select class="transfer-types field-input" aria-label="选择自选导出分类" :value="exportScope === 'picked' ? pickType : ''"
        @change="openPickedType(($event.target as HTMLSelectElement).value as SnapshotKey)">
        <option value="" disabled>选择分类 · 自选导出</option>
        <option v-for="item in counts" :key="item.key" :value="item.key">
          {{ item.label }} · {{ item.count }}{{ selectedIds[item.key].length ? ' · 已选 ' + selectedIds[item.key].length : '' }}
        </option>
      </select>
    </div>

    <nav class="pair-switch" aria-label="数据操作">
      <button type="button" :aria-pressed="mobileSide === 'export'" @click="mobileSide = 'export'">导出</button>
      <button type="button" :aria-pressed="mobileSide === 'import'" @click="mobileSide = 'import'">导入{{ pendingFile ? ' · 已选文件' : '' }}</button>
    </nav>
    <div class="admin-page-body data-split transfer" :class="{ 'second-pane': mobileSide === 'import' }">
      <section class="admin-sheet io-card export-card">
        <header class="admin-card-title">
          <ArcadeIcon name="list" /><h2>{{ exportScope === 'picked' ? TYPE_LABELS[pickType] : '数据导出' }}</h2>
          <label>范围
            <select v-model="exportScope" class="field-input">
              <option value="picked">自选若干条</option>
              <option value="all">全部</option>
              <option v-for="key in SNAPSHOT_KEYS" :key="key" :value="key">全部{{ TYPE_LABELS[key] }}</option>
            </select>
          </label>
        </header>
        <div v-if="exportScope === 'picked'" class="picker">
          <div class="picker-toolbar">
            <input
              v-model="pickQuery"
              class="search-input"
              type="search"
              :placeholder="`搜索${TYPE_LABELS[pickType]}名称或 ID`"
            />
            <button type="button" class="secondary-btn compact" @click="selectFiltered">
              全选当前筛选
            </button>
            <button type="button" class="secondary-btn compact" @click="clearCurrentType">清空此类</button>
            <button type="button" class="secondary-btn compact" @click="clearAllPicked">清空全部</button>
          </div>
          <div class="current-note">
            <span>筛选 {{ filteredPickRows.length }} 项 · 本类已选 {{ selectedIds[pickType].length }}</span>
            <button type="button" class="inline-link" :disabled="!selectedCount"
              :title="selectedSummary" @click="showSelection = true">查看已选清单 <ArcadeIcon name="upRight" :size="14" /></button>
          </div>
          <div :key="pickType" class="pick-list">
            <label v-for="row in filteredPickRows" :key="row.id" class="pick-item">
              <ArcadeIcon :name="pickType === 'skills' || pickType === 'skillGroups' ? 'flow' : pickType === 'agents' ? 'team' : 'book'" :size="18" />
              <input type="checkbox" :checked="isPicked(row.id)" @change="togglePicked(row.id)" />
              <span class="pick-text">
                <span class="pick-title">{{ row.title }}</span>
                <span class="pick-hint">{{ row.hint }}</span>
              </span>
            </label>
            <p v-if="!filteredPickRows.length" class="empty-hint">没有匹配的条目</p>
          </div>
        </div>
        <div v-else class="export-scope">
          <ArcadeIcon name="book" :size="34" />
          <strong>{{ exportScope === 'all' ? '完整快照' : '全部' + TYPE_LABELS[exportScope] }}</strong>
          <p>导出时从数据库读取最新数据。以下为当前页面的参考数量，切回自选保留先前勾选。</p>
          <ul class="preview-list">
            <li v-for="row in counts.filter(row => exportScope === 'all' || row.key === exportScope)" :key="row.key">
              {{ row.label }}<strong>{{ row.count }} {{ row.key === AFFIX_PRESET_KEY ? '套' : '条' }}</strong>
            </li>
          </ul>
        </div>

        <div class="io-actions">
          <small>{{ exportScope === 'picked' ? '跨分类保留勾选' : '按范围导出' }}</small>
          <button
            type="button"
            class="primary-btn"
            :disabled="exporting || (exportScope === 'picked' && !selectedCount)"
            @click="exportSnapshot"
          >
            {{
              exporting
                ? '导出中...'
                : exportScope === 'picked'
                  ? `导出已选 ${selectedCount} ${selectedUnit}`
                  : '导出 JSON'
            }}
          </button>
        </div>
      </section>
      <section class="admin-sheet io-card import-card">
        <header class="admin-card-title"><ArcadeIcon name="folder" /><h2>导入</h2></header>
        <div ref="importBody" class="import-body">
          <input
            ref="fileInputRef"
            class="hidden-input"
            type="file"
            accept="application/json,.json"
            @change="onFileChosen"
          />
          <div class="file-choice" :class="{ ready: pendingFile }">
            <ArcadeIcon name="folder" :size="26" />
            <button type="button" class="secondary-btn" :disabled="importing" @click="openFilePicker">
              选择 JSON 文件
            </button>
            <span :title="pendingFile?.name || (importSummary ? importedFileName : '')">{{ pendingFile?.name || (importSummary ? importedFileName : '尚未选择文件') }}</span>
          </div>
          <template v-if="pendingPreview.length">
            <h3>文件预览</h3>
            <ul class="preview-list">
              <li v-for="row in pendingPreview" :key="row.label">
                <span>{{ row.label }}</span><strong>{{ row.count }} {{ row.label.startsWith(TYPE_LABELS[AFFIX_PRESET_KEY]) ? '套' : '条' }}</strong>
              </li>
            </ul>
          </template>
          <p v-if="!importSummary" class="io-hint">支持完整快照、某一类数组或单条增益对象。导入前请先备份。</p>
          <div v-if="!importSummary" class="import-rules">
            <strong>按 ID 新增或覆盖</strong>
            <p>角色、音擎等数据保留文件中未包含的条目。</p>
            <strong>词条库按方案整份替换</strong>
            <p>同名方案会被覆盖，其他方案保持不变。</p>
          </div>
          <section v-if="importSummary" class="import-result">
            <h3>导入结果</h3>
            <ul v-if="summaryRows(importSummary).some((row) => row.errors.length)" class="error-list" aria-label="导入失败条目">
              <template v-for="row in summaryRows(importSummary)" :key="`err-${row.key}`">
                <li v-for="item in row.errors" :key="`${row.key}-${item.id}`">
                  {{ row.label }} {{ item.id }}：{{ item.message }}
                </li>
              </template>
            </ul>
            <table class="result-table">
              <thead>
                <tr>
                  <th>类型</th>
                  <th>新增</th>
                  <th>更新</th>
                  <th>跳过</th>
                  <th>失败</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in summaryRows(importSummary)" :key="row.key">
                  <td>
                    {{ row.label }}
                    <span v-if="row.key === AFFIX_PRESET_KEY" class="unit-tag">（单位：套方案）</span>
                  </td>
                  <td>{{ row.created }}</td>
                  <td>{{ row.updated }}</td>
                  <td>{{ row.skipped }}</td>
                  <td>{{ row.errors.length }}</td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>
        <div class="io-actions">
          <button type="button" class="secondary-btn" :disabled="importing || !pendingFile" @click="cancelPending">取消</button>
          <button type="button" class="primary-btn" :disabled="importing || !pendingFile || !pendingPreview.length" @click="askImportConfirm">
            {{ importing ? '导入中…' : '确认导入' }}
          </button>
        </div>
      </section>
    </div>
    <footer class="admin-feedback" :class="{ failed: message && messageKind === 'err' }" role="status">
      <span>{{ message || '选择上方分类可跨分类勾选，导出时合并为一份 JSON。完整快照从数据库读取。' }}</span>
    </footer>

    <AdminWorkDialog v-if="showSelection" class="selection-dialog" title="自选导出清单" @close="showSelection = false">
      <div class="selection-scroll">
        <section v-for="group in selectedRows" :key="group.key">
          <h3>{{ group.title }} · {{ group.items.length }}</h3>
          <div v-for="item in group.items" :key="item.id" class="selection-line">
            <span>{{ item.title }}<small>{{ item.hint }}</small></span>
            <button type="button" class="secondary-btn" :aria-label="'移除 ' + item.title"
              :disabled="exporting" @click="unpick(group.key, item.id)">移除</button>
          </div>
        </section>
        <p v-if="!selectedCount" class="empty-hint">已清空自选清单</p>
      </div>
      <footer><strong>已选 {{ selectedCount }} {{ selectedUnit }}</strong>
        <button type="button" class="primary-btn" @click="showSelection = false">完成</button>
      </footer>
    </AdminWorkDialog>
    <AdminConfirmDialog
      :visible="importConfirmVisible"
      title="确认导入增益"
      message="角色、音擎等按 ID 新增或覆盖，不会删除文件中没有的条目；词条库按方案整份替换同名方案，文件里没有的方案保留不动。导入前建议先导出备份。"
      confirm-text="导入"
      :danger="true"
      :loading="importing"
      @confirm="confirmImport"
      @cancel="closeImportConfirm"
    />
    <AdminConfirmDialog
      :visible="authDialogVisible"
      title="需要重新登录"
      message="当前后台会话无效或已过期，无法导入 / 导出。请重新登录管理员账号后再试。"
      confirm-text="去登录"
      cancel-text="稍后"
      @confirm="goRelogin"
      @cancel="authDialogVisible = false"
    />
  </section>
</template>
