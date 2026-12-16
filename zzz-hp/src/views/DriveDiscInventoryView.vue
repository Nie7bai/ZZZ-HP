<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import DiscInventoryGrid from '@/components/calculator/DiscInventoryGrid.vue'
import DriveDiscEditor from '@/components/calculator/DriveDiscEditor.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { useDiscInventory } from '@/utils/useDiscInventory'
import { newLocalId } from '@/utils/resolvedHit'
import { discBuildError, discOptions, type DiscBuild } from '@/utils/driveDiscBuild'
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
const editor = ref<HTMLDialogElement>(),
  preview = ref<HTMLDialogElement>()
const slot = ref(1),
  editing = ref(''),
  draft = ref<DiscBuild>({ individual: true, pieces: [], extraPairs: [] })
const incoming = ref<ReturnType<typeof mergeInventory>>()
const problem = computed(
  () =>
    discBuildError(draft.value) ||
    (!sets.value.some((d) => d.id === draft.value.pieces[0]?.setId) ? '请选择有效套装' : ''),
)
onMounted(() =>
  catalog.ensureLoaded().catch(() => {
    message.value = '套装目录加载失败，可先导出仓库备份。'
  }),
)

function open(item?: InventoryItem, copy = false) {
  editing.value = item && !copy ? item.piece.id : ''
  const piece = item
    ? JSON.parse(JSON.stringify(item.piece))
    : {
        slot: slot.value,
        rank: 'S',
        level: 15,
        setId: '',
        main: discOptions(slot.value, 'S')[0]!.id,
        subs: [],
      }
  piece.id = editing.value || newLocalId('disc')
  draft.value = { individual: true, pieces: [piece], extraPairs: [] }
  message.value = ''
  editor.value?.showModal()
}
async function save() {
  if (problem.value) return
  const piece = draft.value.pieces[0]!
  if (
    await run((items) => {
      if (editing.value) {
        const original = items.find((i) => i.piece.id === editing.value)!
        return changeInventory(items, editing.value, { ...original, piece })
      }
      const pending = mergeInventory(items, [{ piece, locked: false }])
      if (pending.similar && !window.confirm('已有属性完全相同的盘，仍作为独立新盘收录？'))
        throw Error('已取消新增')
      return pending.items
    })
  ) {
    editor.value?.close()
    message.value = '已保存 ' + piece.id
  }
}
async function remove(item: InventoryItem) {
  if (window.confirm('确定删除 ' + item.piece.id + '？已穿戴它的方案仍保留盘面快照。'))
    await run((items) => changeInventory(items, item.piece.id, null))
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
async function readFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !current.value || busy.value) return
  busy.value = true
  message.value = ''
  try {
    const items = decodeInventory(await file.text())
    incoming.value = mergeInventory(current.value.items, items)
    preview.value?.showModal()
  } catch (e) {
    message.value = '未导入 · ' + String(e)
  } finally {
    busy.value = false
  }
}
async function accept() {
  const pending = incoming.value
  if (!pending?.added) return
  if (await run(() => pending.items)) {
    preview.value?.close()
    message.value = '已导入 ' + pending.added + ' 张盘'
  }
}
</script>
<template>
  <main class="warehouse">
    <section>
      <nav>
        <RouterLink to="/">← 首页</RouterLink
        ><RouterLink to="/character-calculator">角色计算器 →</RouterLink>
      </nav>
      <header>
        <div>
          <small>DRIVE DISCS</small>
          <h1>驱动盘仓库</h1>
        </div>
        <div class="tools">
          <button :disabled="busy" @click="run()">刷新</button>
          <button :disabled="!current || busy" @click="download">导出 JSON</button>
          <input ref="fileInput" type="file" accept=".json,application/json" hidden @change="readFile" />
          <button :disabled="!current || busy" @click="($refs.fileInput as HTMLInputElement).click()">
            导入 JSON
          </button>
          <select v-model="slot" aria-label="新增位置">
            <option v-for="i in 6" :key="i" :value="i">{{ i }} 号位</option>
          </select>
          <button class="primary" :disabled="busy || !current || !sets.length" @click="open()">
            ＋ 新增单盘
          </button>
        </div>
      </header>
      <p>保存在当前浏览器。穿戴情况随方案变化，在计算页的逐盘录入中查看。清理浏览器前请导出备份。</p>
      <p role="status">{{ busy ? '正在处理…' : message }}</p>
      <DiscInventoryGrid v-if="current" :items="current.items" :sets="sets" v-slot="{ item }">
        <button :disabled="busy || item.locked" @click="open(item)">编辑</button>
        <button :disabled="busy" @click="open(item, true)">复制</button>
        <button
          :disabled="busy"
          @click="
            run((items) => changeInventory(items, item.piece.id, { ...item, locked: !item.locked }))
          "
        >
          {{ item.locked ? '解锁' : '锁定' }}
        </button>
        <button class="danger" :disabled="busy || item.locked" @click="remove(item)">删除</button>
      </DiscInventoryGrid>
    </section>
    <dialog ref="editor">
      <h2>{{ editing ? '编辑' : '新增' }}驱动盘</h2>
      <p>副属性初始强化次数为 0。未满级时填写实际主属性数值，百分比填百分数。</p>
      <DriveDiscEditor v-model="draft" single :sets="sets" four="none" two="none" :elemental="false" />
      <p role="status">{{ problem || message }}</p>
      <div class="tools">
        <button @click="editor?.close()">取消</button
        ><button class="primary" :disabled="!!problem || busy" @click="save">保存</button>
      </div>
    </dialog>
    <dialog ref="preview">
      <template v-if="incoming">
        <h2>合并库存</h2>
        <p>新增 {{ incoming.added }} 张，跳过相同记录 {{ incoming.skipped }} 张。现有记录全部保留。</p>
        <p v-if="incoming.similar">
          其中 {{ incoming.similar }} 张与其他盘属性相同、ID 不同，确认后将分别保留。
        </p>
        <p role="status">{{ message }}</p>
        <div class="tools">
          <button @click="preview?.close()">取消</button
          ><button class="primary" :disabled="!incoming.added || busy" @click="accept">确认导入</button>
        </div>
      </template>
    </dialog>
  </main>
</template>
<style scoped>
.warehouse,
dialog {
  background: #181a20;
  color: #eef1f4;
}
:global([data-theme='light']) .warehouse,
:global([data-theme='light']) .warehouse dialog {
  background: #f7f6f1;
  color: #222529;
}
.warehouse {
  height: 100dvh;
  overflow: auto;
}
section {
  max-width: 1340px;
  padding: 28px clamp(16px, 4vw, 64px) 72px;
  margin: auto;
}
header,
nav,
.tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
nav {
  margin-bottom: 36px;
}
a {
  color: inherit;
  text-decoration: none;
}
small {
  font-weight: 800;
  letter-spacing: 0.16em;
}
h1 {
  margin: 4px 0;
  font-size: clamp(28px, 4vw, 42px);
}
.tools {
  justify-content: flex-end;
}
button,
select {
  cursor: pointer;
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px;
  color: inherit;
  background: transparent;
  font: inherit;
  font-size: 14px;
}
option {
  color: CanvasText;
  background: Canvas;
}
button:hover {
  border-color: #56bfaa;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
.primary {
  color: #191c12;
  background: #d4ec35;
  font-weight: 700;
}
.danger {
  color: #d56759;
}
p {
  font-size: 14px;
  line-height: 1.6;
}
p[role='status'] {
  font-weight: 600;
}
dialog {
  margin: auto;
  width: min(740px, 94vw);
  max-height: 85dvh;
  overflow: auto;
  padding: 22px;
  border: 1px solid #8886;
  border-radius: 18px;
}
dialog::backdrop {
  background: #0009;
}
</style>
