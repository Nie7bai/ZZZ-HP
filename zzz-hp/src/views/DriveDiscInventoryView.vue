<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onBeforeUnmount } from 'vue'
import '@/assets/calculatorArcade.css'
import { startLocalScan } from '@/utils/localDiscScanner'
import { previewScannerFile } from '@/utils/discScanner'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import ArcadeLayer from '@/components/calculator/ArcadeLayer.vue'
import InventoryDiscGrid from '@/components/inventory/InventoryDiscGrid.vue'
import InventoryDiscEditorModal from '@/components/inventory/InventoryDiscEditorModal.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { useDiscInventory } from '@/utils/useDiscInventory'
import { newLocalId } from '@/utils/resolvedHit'
import { discOptions, type DriveDiscPiece } from '@/utils/driveDiscBuild'
import {
  mergeInventory,
  changeInventory,
  decodeInventory,
  encodeInventory,
  type InventoryItem,
} from '@/utils/discInventory'

const catalog = useCalculatorBuffStore()
const { current, busy, message, run } = useDiscInventory()
const sets = computed(() => catalog.driveDiscs.filter((d) => d.id !== 'none'))

const editorOpen = ref(false)
const previewOpen = ref(false)
const slot = ref(1)
const editing = ref('')
const editorPiece = ref<DriveDiscPiece>({
  id: '',
  slot: 1,
  rank: 'S',
  level: 15,
  setId: '',
  main: discOptions(1, 'S')[0]!.id,
  subs: [],
})
const editorTag = ref('')

const deleteTarget = ref<InventoryItem | null>(null)
const pendingSimilar = ref<{ piece: DriveDiscPiece; tag: string } | null>(null)

const incoming = shallowRef<ReturnType<typeof mergeInventory>>()
const scan = shallowRef<ReturnType<typeof previewScannerFile>>()
const includeMatches = ref(false)
const additions = computed(() => {
  if (!scan.value) return []
  return includeMatches.value ? scan.value.added.concat(scan.value.matched) : scan.value.added
})

onMounted(() =>
  catalog.ensureLoaded().catch(() => {
    message.value = '套装目录加载失败，可先导出仓库备份。'
  }),
)

function open(item?: InventoryItem, copy = false) {
  editing.value = item && !copy ? item.piece.id : ''
  const piece: DriveDiscPiece = item
    ? JSON.parse(JSON.stringify(item.piece))
    : {
        id: '',
        slot: slot.value,
        rank: 'S',
        level: 15,
        setId: '',
        main: discOptions(slot.value, 'S')[0]!.id,
        subs: [],
      }
  piece.id = editing.value || newLocalId('disc')
  editorPiece.value = piece
  editorTag.value = item && !copy ? (item.tag ?? '') : ''
  message.value = ''
  editorOpen.value = true
}

function buildItem(piece: DriveDiscPiece, tag: string, base?: InventoryItem): InventoryItem {
  const cleanTag = tag.trim()
  const next: InventoryItem = base
    ? { piece, locked: base.locked, ...(base.source ? { source: base.source } : {}) }
    : { piece, locked: false }
  if (cleanTag) next.tag = cleanTag
  return next
}

async function save(payload: { piece: DriveDiscPiece; tag: string }, allowSimilar = false) {
  const { piece, tag } = payload
  if (!editing.value && !allowSimilar && current.value) {
    const preview = mergeInventory(current.value.items, [buildItem(piece, tag)])
    if (preview.similar) {
      pendingSimilar.value = { piece, tag }
      return
    }
  }
  pendingSimilar.value = null
  if (
    await run((items) => {
      if (editing.value) {
        const original = items.find((i) => i.piece.id === editing.value)
        if (!original) throw Error('找不到该盘，请刷新仓库')
        return changeInventory(items, editing.value, buildItem(piece, tag, original))
      }
      return mergeInventory(items, [buildItem(piece, tag)]).items
    })
  ) {
    editorOpen.value = false
    message.value = '已保存 ' + piece.id
  }
}

async function confirmDelete() {
  const target = deleteTarget.value
  if (!target) return
  deleteTarget.value = null
  await run((items) => changeInventory(items, target.piece.id, null))
}

function download() {
  if (!current.value) return
  const link = document.createElement('a')
  link.href = URL.createObjectURL(
    new Blob([encodeInventory(current.value.items)], { type: 'application/json' }),
  )
  link.download = 'drive-discs-' + Date.now() + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

const scanning = shallowRef<AbortController>()
const maxOnly = ref(true)
const showSetup = ref(false)
function stopScan() {
  scanning.value?.abort()
}
onBeforeUnmount(stopScan)
const scanWarning = ref('')

function showScan(text: string, warning = '') {
  if (!current.value || !sets.value.length) throw Error('请等待套装目录加载完成后重试')
  incoming.value = undefined
  includeMatches.value = false
  scan.value = previewScannerFile(text, sets.value, current.value.items)
  scanWarning.value = warning
  message.value = ''
  previewOpen.value = true
}

async function startScan() {
  if (busy.value || !current.value || !sets.value.length) return
  const controller = new AbortController()
  scanning.value = controller
  busy.value = true
  window.addEventListener('pagehide', stopScan)
  try {
    let warning = ''
    const text = await startLocalScan(
      controller.signal,
      (status) => {
        message.value = status
      },
      () => {
        warning = maxOnly.value
          ? '已按设置在首张未满级盘处停止，以下为此前扫描到的满级盘。'
          : '扫描器遇到未满级盘时提前停止，以下仅为此前已识别的盘。'
      },
      maxOnly.value,
    )
    controller.signal.throwIfAborted()
    showScan(text, warning)
  } catch (error) {
    message.value = controller.signal.aborted
      ? '已取消，未写入仓库。'
      : error instanceof Error
        ? error.message
        : String(error)
  } finally {
    window.removeEventListener('pagehide', stopScan)
    scanning.value = undefined
    busy.value = false
  }
}

async function readFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !current.value || busy.value) return
  busy.value = true
  message.value = ''
  try {
    const text = (await file.text()).trim()
    if (text.startsWith('['))
      return showScan(
        text,
        /\.partial\.json$/i.test(file.name) ? '这是部分扫描结果，未覆盖整个仓库。' : '',
      )
    scan.value = undefined
    incoming.value = mergeInventory(current.value.items, decodeInventory(text))
    previewOpen.value = true
  } catch (e) {
    message.value = '未导入 · ' + String(e)
  } finally {
    busy.value = false
  }
}

async function accept() {
  if (scan.value) {
    const items = additions.value
    if (items.length && (await run((existing) => mergeInventory(existing, items).items))) {
      previewOpen.value = false
      message.value =
        '已导入 ' + items.length + ' 张盘，跳过异常 ' + scan.value.errors.length + ' 张'
    }
    return
  }
  const pending = incoming.value
  if (!pending?.added) return
  if (await run(() => pending.items)) {
    previewOpen.value = false
    message.value = '已导入 ' + pending.added + ' 张盘'
  }
}
</script>

<template>
  <main class="warehouse calc-arcade arc-warehouse">
    <header class="arc-wh-topbar">
      <div class="arc-wh-brand-row">
        <div class="arc-wh-brand">
          <span class="arc-wh-emblem" aria-hidden="true">
            <ArcadeIcon name="grid" :size="20" />
          </span>
          <div class="arc-wh-title-group">
            <small>DRIVE DISCS</small>
            <h1>驱动盘仓库</h1>
          </div>
        </div>
        <nav class="arc-wh-nav" aria-label="页面导航">
          <RouterLink class="arc-btn arc-wh-nav-link" to="/">
            <ArcadeIcon name="back" :size="15" />首页
          </RouterLink>
          <RouterLink class="arc-btn arc-wh-nav-link" to="/character-calculator/damage?layout=1e">
            角色计算器<ArcadeIcon name="go" :size="15" />
          </RouterLink>
        </nav>
      </div>

      <div class="arc-wh-tools">
        <button type="button" class="arc-btn" :disabled="busy" @click="run()">
          <ArcadeIcon name="history" :size="15" />刷新
        </button>
        <button type="button" class="arc-btn" :disabled="!current || busy" @click="download">
          <ArcadeIcon name="upRight" :size="15" />导出 JSON
        </button>
        <input
          ref="fileInput"
          type="file"
          accept=".json,application/json"
          hidden
          @change="readFile"
        />
        <button
          type="button"
          class="arc-btn"
          :disabled="!current || busy"
          title="导入仓库备份或扫描文件"
          @click="($refs.fileInput as HTMLInputElement).click()"
        >
          <ArcadeIcon name="folder" :size="15" />导入 JSON
        </button>
        <select v-model="slot" class="arc-wh-slot-select" aria-label="新增位置">
          <option v-for="i in 6" :key="i" :value="i">{{ i }} 号位</option>
        </select>
        <button
          type="button"
          class="arc-btn arc-primary"
          :disabled="busy || !current || !sets.length"
          @click="open()"
        >
          <ArcadeIcon name="plus" :size="15" />新增单盘
        </button>
      </div>
    </header>

    <div class="arc-wh-scroll">
      <div class="arc-wh-container">
        <section class="arc-paper arc-wh-scanner" aria-label="OCR 扫盘">
          <header class="arc-wh-card-head">
            <h3>
              <span><ArcadeIcon name="pulse" :size="18" /></span>
              OCR 扫盘
              <em class="arc-wh-os-tag">Windows</em>
            </h3>
            <div class="scan-actions">
              <label class="arc-wh-check">
                <input type="checkbox" v-model="maxOnly" :disabled="busy" />
                只扫满级盘
              </label>
              <button
                v-if="scanning"
                type="button"
                class="arc-btn arc-wh-danger-btn"
                @click="stopScan"
              >
                取消扫描
              </button>
              <button
                v-else
                type="button"
                class="arc-btn arc-primary"
                :disabled="busy || !current || !sets.length"
                @click="startScan"
              >
                开始扫描
              </button>
              <a class="arc-btn arc-wh-link-btn" href="/ZZZ-HP-Scanner.exe" download>下载助手</a>
              <button
                type="button"
                class="arc-btn"
                :aria-expanded="showSetup"
                aria-controls="scanner-setup"
                @click="showSetup = !showSetup"
              >
                扫盘说明
              </button>
            </div>
          </header>
          <div v-if="showSetup || scanning" class="arc-wh-scan-body">
            <div v-show="showSetup" id="scanner-setup" class="setup">
              <p>
                首次使用时，下载并运行 ZZZ-HP-Scanner.exe。助手会自动安装组件（约 81
                MiB），显示「设置完成」后即可关闭。
              </p>
              <p>
                打开游戏里的驱动盘仓库，回到本页点「开始扫描」，核对网址后允许扫描。扫描会占用鼠标，按
                F8 停止。
              </p>
              <p>
                默认只扫 15 级 S 盘。请按等级降序排列，遇到首张未满级盘就会停止。取消勾选可扫所有等级的
                S 盘。
              </p>
              <details>
                <summary>安装失败或无法连接？</summary>
                <p>
                  安装失败时，将<a
                    href="https://github.com/ZztIsolation/ZZZ-Scanner.Next/releases/download/scanner-1.0.53/ZZZ-Scanner.Next-win-x64-self-contained.zip"
                    target="_blank"
                    rel="noopener noreferrer"
                    >离线组件包</a
                  >放到助手旁边，保留原文件名，无需解压，再运行助手。
                </p>
                <p>无法连接时，允许浏览器打开助手和访问本地网络。旧版助手可重新下载安装。</p>
                <p>已有扫描文件？点上方「导入 JSON」选择 export.json。</p>
              </details>
            </div>
            <p v-if="scanning" class="arc-wh-scan-status" role="status">{{ message }}</p>
          </div>
        </section>

        <p v-if="!scanning && (busy || message)" class="arc-wh-status" role="status">
          {{ busy ? '正在处理…' : message }}
        </p>

        <section class="arc-paper arc-wh-inventory">
          <header class="arc-wh-card-head">
            <h3>
              <span><ArcadeIcon name="grid" :size="18" /></span>
              驱动盘库存
            </h3>
            <div class="arc-wh-head-actions">
              <span v-if="current" class="arc-wh-total">共 {{ current.items.length }} 张</span>
              <button
                type="button"
                class="arc-btn arc-primary"
                :disabled="busy || !current || !sets.length"
                @click="open()"
              >
                <ArcadeIcon name="plus" :size="15" />新增单盘
              </button>
            </div>
          </header>
          <div class="arc-wh-card-body">
            <InventoryDiscGrid v-if="current" :items="current.items" :sets="sets">
              <template #empty-actions>
                <button
                  type="button"
                  class="arc-wh-btn arc-wh-btn-primary"
                  :disabled="busy || !current || !sets.length"
                  @click="open()"
                >
                  ＋ 新增单盘
                </button>
              </template>
              <template #default="{ item }">
                <button type="button" :disabled="busy || item.locked" @click="open(item)">编辑</button>
                <button type="button" :disabled="busy" @click="open(item, true)">复制</button>
                <button
                  type="button"
                  :disabled="busy"
                  @click="
                    run((items) =>
                      changeInventory(items, item.piece.id, { ...item, locked: !item.locked }),
                    )
                  "
                >
                  {{ item.locked ? '解锁' : '锁定' }}
                </button>
                <button
                  type="button"
                  class="danger"
                  :disabled="busy || item.locked"
                  @click="deleteTarget = item"
                >
                  删除
                </button>
              </template>
            </InventoryDiscGrid>
            <p class="storage-note">仓库仅保存在当前浏览器，清理数据前请导出备份。</p>
          </div>
        </section>
      </div>
    </div>

    <InventoryDiscEditorModal
      :open="editorOpen"
      :editing="!!editing"
      :sets="sets"
      :piece="editorPiece"
      :tag="editorTag"
      :busy="busy"
      :status-message="message"
      @close="editorOpen = false"
      @save="(payload) => save(payload)"
    />

    <ArcadeLayer
      :open="!!pendingSimilar"
      kind="confirm"
      icon="grid"
      title="确认重复收录"
      @close="pendingSimilar = null"
    >
      <p class="arc-wh-confirm-text">已有属性完全相同的驱动盘，仍作为独立新盘收录吗？</p>
      <template #footer>
        <button type="button" class="arc-wh-btn" @click="pendingSimilar = null">取消</button>
        <button
          type="button"
          class="arc-wh-btn arc-wh-btn-primary"
          :disabled="busy"
          @click="pendingSimilar && save(pendingSimilar, true)"
        >
          确认收录
        </button>
      </template>
    </ArcadeLayer>

    <ArcadeLayer
      :open="!!deleteTarget"
      kind="confirm"
      icon="grid"
      title="确认删除驱动盘"
      @close="deleteTarget = null"
    >
      <p v-if="deleteTarget" class="arc-wh-confirm-text">
        确定删除 <strong>{{ deleteTarget.piece.id }}</strong>？已穿戴它的方案仍保留盘面快照。
      </p>
      <template #footer>
        <button type="button" class="arc-wh-btn" @click="deleteTarget = null">取消</button>
        <button
          type="button"
          class="arc-wh-btn arc-wh-btn-danger"
          :disabled="busy"
          @click="confirmDelete"
        >
          确认删除
        </button>
      </template>
    </ArcadeLayer>

    <ArcadeLayer
      :open="previewOpen"
      :kind="scan ? 'sheet' : 'confirm'"
      icon="list"
      :title="scan ? '核对扫描结果' : '合并库存'"
      class="arc-wh-preview-layer"
      @close="previewOpen = false"
    >
      <template v-if="scan">
        <p v-if="scanWarning" class="arc-wh-alert" role="alert">{{ scanWarning }}</p>
        <div class="arc-wh-scan-summary">
          <span>待新增 <b>{{ scan.added.length }}</b> 张</span>
          <span>与库存匹配 <b>{{ scan.matched.length }}</b> 张</span>
          <span>异常 <b>{{ scan.errors.length }}</b> 张</span>
        </div>
        <p class="arc-wh-dialog-note">
          只新增缺少的盘（默认附带「扫盘」标签，后续可自由修改）。强化后的盘会单独收录，原盘仍保留。
        </p>
        <details v-if="scan.errors.length" class="arc-wh-error-box" open>
          <summary>以下记录将跳过</summary>
          <ul class="errors">
            <li v-for="error in scan.errors" :key="error">{{ error }}</li>
          </ul>
        </details>
        <label v-if="scan.matched.length" class="arc-wh-match-toggle">
          <input type="checkbox" v-model="includeMatches" />
          将匹配的 {{ scan.matched.length }} 张也作为新盘收录（可能重复）
        </label>
        <InventoryDiscGrid v-if="additions.length" :items="additions" :sets="sets" hide-filters />
      </template>
      <template v-else-if="incoming">
        <p class="arc-wh-confirm-text">
          新增 {{ incoming.added }} 张，跳过相同记录 {{ incoming.skipped }} 张。现有记录全部保留。
        </p>
        <p v-if="incoming.similar" class="arc-wh-dialog-note">
          其中 {{ incoming.similar }} 张与其他盘属性相同、ID 不同，确认后将分别保留。
        </p>
      </template>
      <template #footer>
        <div class="arc-wh-layer-status" role="status">{{ message }}</div>
        <button type="button" class="arc-wh-btn" :disabled="busy" @click="previewOpen = false">
          取消
        </button>
        <button
          v-if="scan"
          type="button"
          class="arc-wh-btn arc-wh-btn-primary"
          :disabled="!additions.length || busy"
          @click="accept"
        >
          确认导入 {{ additions.length }} 张
        </button>
        <button
          v-else-if="incoming"
          type="button"
          class="arc-wh-btn arc-wh-btn-primary"
          :disabled="!incoming.added || busy"
          @click="accept"
        >
          确认导入
        </button>
      </template>
    </ArcadeLayer>
  </main>
</template>

<style scoped>
.arc-warehouse {
  --arc-black: #101113;
  --arc-rim: #080909;
  --arc-pad: clamp(12px, 1.5vw, 26px);
  --arc-paper: linear-gradient(120deg, #f9f8f3, #e7e8e4);
  --arc-head:
    radial-gradient(#ffffff0f 1px, transparent 1.3px) center/4px 4px,
    linear-gradient(130deg, #242629, #393b3e 69%, #292a2c 69%);
  --arc-edge: 3px solid #08090a;
  --arc-shadow: 0 4px #08090a, inset 0 -4px #090a0b23;
  --arc-rule: #181a1d25;
  --arc-ink: #17191c;
  --arc-panel-edge: 2px solid #26272a;
  --arc-panel-shadow: 0 2px #151619;
  --arc-secondary: #505359;
  font-family: 'Inter', 'Microsoft YaHei', 'PingFang SC', sans-serif;
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: #161719;
  color: #f4f4f2;
  font-variant-numeric: tabular-nums;
}

.arc-warehouse :focus-visible {
  outline: 3px solid #55a5ff;
  outline-offset: -2px;
}

/* 本页内共享 ArcadeLayer 1E 弹层外壳（不改动 calculatorStatistics.css） */
.arc-warehouse :deep(dialog.arc-layer) {
  position: fixed;
  inset: 0;
  width: min(750px, 100vw);
  max-width: 100vw;
  height: 100dvh;
  max-height: 100dvh;
  margin: 0 0 0 auto;
  padding: 0;
  border: var(--arc-edge);
  border-radius: 25px 0 0 25px;
  overflow: hidden;
  background: var(--arc-paper);
  color: var(--arc-ink);
  box-shadow: -10px 0 50px #0006;
  text-align: left;
  font-style: normal;
}

.arc-warehouse :deep(dialog.arc-layer[open]) {
  display: flex;
  flex-direction: column;
}

.arc-warehouse :deep(dialog.arc-layer::backdrop) {
  background: #07080b99;
  backdrop-filter: blur(2px);
}

.arc-warehouse :deep(dialog.arc-layer:is([data-kind='sheet'], [data-kind='confirm'])) {
  width: min(900px, 96vw);
  height: var(--arc-sheet-height, fit-content);
  max-height: 92dvh;
  margin: auto;
  border-radius: 24px;
  box-shadow: 0 5px #070809, 0 20px 70px #0007;
}

.arc-warehouse :deep(dialog.arc-layer[data-kind='confirm']) {
  width: min(450px, 94vw);
}

.arc-warehouse :deep(.arc-layer-head) {
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 18px;
  color: #fff;
  background: var(--arc-head);
  border-bottom: var(--arc-edge);
  min-height: 62px;
}

.arc-warehouse :deep(.arc-layer-head h3) {
  display: flex;
  align-items: center;
  margin: 0 auto 0 0;
  min-width: 0;
  gap: 11px;
  color: #fff;
  font-weight: 950;
  font-size: 19px;
  font-style: italic;
  text-shadow: 0 2px #080809;
}

.arc-warehouse :deep(.arc-layer-head h3 > span) {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  color: #121314;
  background: var(--arc-solid);
  border-radius: 50%;
  border: 2px solid #090909;
  box-shadow: 0 2px #090909;
}

.arc-warehouse :deep(.arc-layer-head button.arc-dismiss) {
  display: grid;
  place-items: center;
  flex: none;
  padding: 0;
  height: 35px;
  width: 35px;
  border-radius: 50%;
  background: #151618;
  border: 1px solid #ffffff35;
  color: #fff;
  cursor: pointer;
}

.arc-warehouse :deep(.arc-layer-head button.arc-dismiss:hover) {
  background: var(--arc-yellow);
  color: #111;
}

.arc-warehouse :deep(.arc-layer-content) {
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  padding: 18px 20px;
  flex: 1 1 auto;
}

.arc-warehouse :deep(.arc-layer-foot) {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex: none;
  gap: 10px;
  padding: 12px 20px;
  color: #565b62;
  font-size: 12px;
  background: #dedfdb;
  border-top: 1px solid var(--arc-rule);
}

/* 顶栏 */
.arc-wh-topbar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 18px;
  padding: 10px var(--arc-pad);
  background: linear-gradient(#343638, #18191b 55%);
  border-bottom: 3px solid var(--arc-rim);
  box-shadow: 0 4px 16px #0003, inset 0 1px #ffffff12;
}

.arc-wh-brand-row,
.arc-wh-brand,
.arc-wh-nav,
.arc-wh-tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.arc-wh-brand {
  gap: 12px;
  margin-right: 6px;
}

.arc-wh-emblem {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: var(--arc-yellow);
  color: #131415;
  border: 2px solid #090909;
  transform: skewX(-10deg) rotate(-4deg);
  box-shadow: 0 0 0 2px #fff, 0 3px 0 3px #080808;
  flex: none;
}

.arc-wh-title-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.arc-wh-title-group small {
  font: italic 10px/1.1 var(--arc-display);
  letter-spacing: 0.14em;
  color: var(--arc-yellow);
}

.arc-wh-title-group h1 {
  margin: 0;
  font-size: clamp(19px, 1.5vw, 24px);
  font-weight: 950;
  font-style: italic;
  line-height: 1.15;
  color: #fff;
  text-shadow: 1px 2px #000;
}

.arc-wh-nav-link,
.arc-wh-link-btn {
  text-decoration: none;
}

.arc-wh-slot-select {
  min-height: 37px;
  padding: 0 12px;
  border-radius: 30px;
  border: 2px solid #070808;
  background: #18191b;
  color: #fff;
  font-size: 13px;
  font-weight: 800;
  box-shadow: inset 0 1px #fff4, 0 2px #090909;
  cursor: pointer;
}

.arc-wh-slot-select:hover {
  border-color: #665615;
}

.arc-wh-topbar .arc-btn:disabled,
.arc-wh-scanner .arc-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

/* 工作区 */
.arc-wh-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  background-color: #252628;
  background-image:
    radial-gradient(#13141699 1px, transparent 1.6px),
    linear-gradient(115deg, #3a3c3f, #1d1e20);
  background-size: 6px 6px, cover;
}

.arc-wh-container {
  max-width: 1400px;
  width: 100%;
  margin: 0 auto;
  padding: var(--arc-pad);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.arc-warehouse .arc-paper {
  border-radius: 22px;
  border: var(--arc-edge);
  box-shadow: var(--arc-shadow);
  background: var(--arc-paper);
  color: var(--arc-ink);
  padding-bottom: 0;
  overflow: hidden;
}

.arc-wh-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  min-height: 54px;
  padding: 8px 18px;
  color: #fff;
  border-bottom: var(--arc-edge);
  background: var(--arc-head);
}

.arc-wh-card-head h3 {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: var(--arc-heading-size);
  font-style: italic;
  font-weight: 950;
  color: #fff;
  text-shadow: 0 2px #000;
}

.arc-wh-card-head h3 > span {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--arc-yellow);
  color: #141517;
  border: 2px solid #0c0d0e;
  box-shadow: 0 2px #0c0d0e;
  flex: none;
}

.arc-wh-os-tag {
  font-style: normal;
  font-size: 11px;
  font-weight: 800;
  padding: 2px 8px;
  border-radius: 20px;
  background: #141517;
  color: #d7d8da;
  border: 1px solid #ffffff2a;
}

.arc-wh-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}

.arc-wh-total {
  font-size: var(--arc-label-size);
  font-weight: 850;
  color: var(--arc-yellow);
}

/* OCR 扫盘区 */
.scan-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}

.arc-wh-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--arc-label-size);
  font-weight: 750;
  color: #e6e7ea;
  cursor: pointer;
  margin-right: 4px;
}

.arc-wh-check input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: var(--arc-yellow);
  cursor: pointer;
}

.arc-wh-danger-btn {
  background: #af3126 !important;
  color: #fff !important;
  border-color: #62120c !important;
}

.arc-wh-scan-body {
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.setup {
  padding: 14px 16px;
  border-radius: 14px;
  background: #fffefa;
  border: var(--arc-panel-edge);
  box-shadow: var(--arc-panel-shadow);
  color: var(--arc-ink);
  font-size: 13px;
  line-height: 1.7;
}

.setup p {
  margin: 6px 0 0;
}

.setup p:first-child {
  margin-top: 0;
}

.setup details {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--arc-rule);
}

.setup summary {
  cursor: pointer;
  font-weight: 850;
  color: var(--arc-ink);
}

.setup a {
  color: #7c5800;
  text-decoration: underline;
  text-underline-offset: 3px;
  font-weight: 800;
}

.arc-wh-scan-status {
  margin: 0;
  padding: 8px 12px;
  border-radius: 12px;
  background: #fff3b2;
  border: 1px solid var(--arc-selected-border);
  color: #4f3700;
  font-size: 13px;
  font-weight: 800;
}

.arc-wh-status {
  margin: 0;
  padding: 10px 16px;
  border-radius: 16px;
  border: 2px solid #050607;
  background: #202124;
  color: #fff;
  font-size: 13px;
  font-weight: 800;
  box-shadow: 0 3px #08090a;
  display: flex;
  align-items: center;
  gap: 9px;
}

.arc-wh-status::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--arc-yellow);
  flex: none;
}

.arc-wh-card-body {
  padding: 16px 18px 20px;
}

.storage-note {
  margin: 18px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--arc-rule);
  color: var(--arc-secondary);
  font-size: var(--arc-caption-size);
  font-weight: 650;
}

/* 弹层内辅助样式 */
.arc-wh-preview-layer {
  --arc-sheet-height: min(720px, 90dvh);
}

.arc-wh-confirm-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--arc-ink);
}

.arc-wh-dialog-note {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--arc-secondary);
  line-height: 1.6;
}

.arc-wh-alert {
  margin: 0 0 12px;
  padding: 10px 14px;
  border-radius: 12px;
  background: #fff3b2;
  border: 1px solid var(--arc-selected-border);
  color: #5c3b00;
  font-size: 13px;
  font-weight: 800;
}

.arc-wh-scan-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.arc-wh-scan-summary span {
  padding: 5px 12px;
  border-radius: 20px;
  background: #fffefa;
  border: 1px solid var(--arc-control-border);
  font-size: 13px;
  font-weight: 700;
  color: var(--arc-ink);
}

.arc-wh-error-box {
  margin: 10px 0 12px;
  padding: 10px 14px;
  border-radius: 12px;
  background: #fff5f1;
  border: 1px solid #d79c91;
  color: #7d1d12;
  font-size: 13px;
}

.arc-wh-error-box summary {
  cursor: pointer;
  font-weight: 850;
}

.errors {
  margin: 8px 0 0;
  padding-left: 18px;
  max-height: 9em;
  overflow: auto;
  overflow-wrap: anywhere;
}

.arc-wh-match-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 12px;
  font-size: 13px;
  font-weight: 750;
  color: var(--arc-ink);
  cursor: pointer;
}

.arc-wh-match-toggle input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: #202124;
}

.arc-wh-layer-status {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 750;
  color: var(--arc-ink);
  line-height: 1.4;
}

.arc-wh-btn {
  min-height: 36px;
  padding: 6px 16px;
  border-radius: 24px;
  border: 1px solid var(--arc-control-border);
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font-size: 13px;
  font-weight: 850;
  cursor: pointer;
  white-space: nowrap;
}

.arc-wh-btn:enabled:hover {
  background: #fff9db;
  border-color: var(--arc-selected-border);
}

.arc-wh-btn:disabled {
  opacity: 0.48;
  cursor: default;
}

.arc-wh-btn-primary {
  border: 2px solid #090909;
  background: var(--arc-solid);
  color: #111;
  box-shadow: inset 0 2px #fff9, 0 2px #090909, inset 0 -2px #d99b00;
}

.arc-wh-btn-primary:enabled:hover {
  background: var(--arc-solid);
  border-color: #665615;
  filter: brightness(1.08);
}

.arc-wh-btn-danger {
  border: 2px solid #62120c;
  background: #af3126;
  color: #fff;
}

.arc-wh-btn-danger:enabled:hover {
  background: #922319;
  border-color: #62120c;
}

@media (max-width: 720px) {
  .arc-wh-topbar {
    padding: 8px var(--arc-pad);
    gap: 8px;
  }

  .arc-wh-brand-row {
    width: 100%;
    justify-content: space-between;
  }

  .arc-wh-tools {
    width: 100%;
    gap: 6px;
  }

  .arc-wh-topbar .arc-btn,
  .arc-wh-slot-select {
    min-height: 32px;
    padding: 0 10px;
    font-size: 12px;
  }

  .arc-wh-card-head {
    padding: 8px 12px;
  }

  .arc-wh-card-body,
  .arc-wh-scan-body {
    padding: 12px;
  }
}
</style>
