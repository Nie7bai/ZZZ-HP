<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ArcadeLayer from './ArcadeLayer.vue'
import type { SkillFlowVariantArchive } from '@/types/damageCalcHistory'
import { activeFlowVariant, isEditableFlow, type IsolatedSkillFlowVariant } from '@/utils/skillFlowVariants'

const props = defineProps<{ archive: SkillFlowVariantArchive; busy: boolean; viewing: boolean; arcade?: boolean; source?: string }>()
const emit = defineEmits<{
  select: [id: string]
  create: [sourceId?: string]
  rename: [id: string, name: string]
  remove: [id: string]
  recover: [variant: IsolatedSkillFlowVariant]
}>()

const active = computed(() => activeFlowVariant(props.archive))
const editable = computed(() => props.archive.variants.filter(isEditableFlow))
const isolated = computed(() => props.archive.variants.filter(row => row.kind === 'isolated'))
const menu = ref<{ id: string; left: number; top: number; confirming?: boolean } | null>(null)
const menuTarget = computed(() => editable.value.find(row => row.id === menu.value?.id))
const menuEl = ref<HTMLElement | null>(null)
const edit = ref<{ id: string } | null>(null)
const editTarget = computed(() => editable.value.find(row => row.id === edit.value?.id))
const name = ref('')
const recoveryOpen = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)
const deleteCancel = ref<HTMLButtonElement | null>(null)
const toolbar = ref<HTMLElement | null>(null)
let returnFocus: HTMLElement | null = null

const nameTaken = computed(() => props.archive.variants.some(row =>
  row.id !== edit.value?.id && row.name === name.value.trim(),
))

function restoreFocus() {
  const target = returnFocus
  returnFocus = null
  void nextTick(() => {
    if (target?.isConnected && (!('disabled' in target) || !target.disabled)) target.focus({ preventScroll: true })
    else toolbar.value?.querySelector<HTMLButtonElement>('[data-flow-add]')?.focus({ preventScroll: true })
  })
}

function closeMenu(restore = false) {
  if (!menu.value) return
  menu.value = null
  if (restore) restoreFocus()
  else returnFocus = null
}

function closeEdit(restore = false) {
  if (!edit.value) return
  edit.value = null
  if (restore) restoreFocus()
  else returnFocus = null
}

function outsideMenu(event: PointerEvent) {
  if (!(event.target instanceof Node)) return
  if (menuEl.value?.contains(event.target) || returnFocus?.contains(event.target)) return
  closeMenu()
}

function dismissMenu(event: Event) {
  if (event.target instanceof Node && menuEl.value?.contains(event.target)) return
  closeMenu()
}

let tabSize: ResizeObserver | undefined
onMounted(() => {
  const list = toolbar.value?.querySelector('.variant-list')
  if (props.arcade && list && typeof ResizeObserver !== 'undefined') {
    tabSize = new ResizeObserver(revealSelected)
    tabSize.observe(list)
  }
  document.addEventListener('pointerdown', outsideMenu, true)
  window.addEventListener('resize', dismissMenu)
  // 计算结果重排也会发出 scroll；只在用户主动滚动时收起。
  window.addEventListener('wheel', dismissMenu, { capture: true, passive: true })
  window.addEventListener('touchmove', dismissMenu, { capture: true, passive: true })
})
onBeforeUnmount(() => {
  tabSize?.disconnect()
  document.removeEventListener('pointerdown', outsideMenu, true)
  window.removeEventListener('resize', dismissMenu)
  window.removeEventListener('wheel', dismissMenu, true)
  window.removeEventListener('touchmove', dismissMenu, true)
})
watch([() => props.archive, () => props.archive.activeId], () => { closeMenu(); closeEdit() })
function revealSelected() {
  const list = toolbar.value?.querySelector<HTMLElement>('.variant-list')
  const selected = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
  if (!list || !selected) return
  const bounds = list.getBoundingClientRect()
  const current = selected.getBoundingClientRect()
  if (current.left < bounds.left) list.scrollLeft += current.left - bounds.left - 2
  else if (current.right > bounds.right) list.scrollLeft += current.right - bounds.right + 2
}
watch([() => props.archive.activeId, () => props.viewing, () => active.value?.name], revealSelected, { flush: 'post' })
watch(() => props.busy, busy => { if (busy) { closeMenu(); closeEdit() } })
watch(editTarget, target => { if (!target) closeEdit() })
watch(menuTarget, target => { if (!target) closeMenu() })

async function openMenu(id: string, event: MouseEvent | KeyboardEvent, fromPointer = false) {
  if (props.busy || !editable.value.some(row => row.id === id)) return
  if (!fromPointer && menu.value?.id === id) { closeMenu(true); return }
  closeEdit()
  const trigger = event.currentTarget
  if (!(trigger instanceof HTMLElement)) return
  returnFocus = trigger
  const rect = trigger.getBoundingClientRect()
  const x = fromPointer && event instanceof MouseEvent ? event.clientX : rect.left
  const y = fromPointer && event instanceof MouseEvent ? event.clientY : rect.bottom + 5
  menu.value = { id, left: x, top: y }
  await nextTick()
  const element = menuEl.value
  if (!element || menu.value?.id !== id) return
  clampMenu()
  element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
}

function clampMenu() {
  const element = menuEl.value
  const point = menu.value
  if (!element || !point) return
  const maxLeft = Math.max(8, window.innerWidth - element.offsetWidth - 8)
  const maxTop = Math.max(8, window.innerHeight - element.offsetHeight - 8)
  menu.value = {
    ...point,
    left: Math.min(Math.max(8, point.left), maxLeft),
    top: Math.min(Math.max(8, point.top), maxTop),
  }
}

function menuKeys(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return }
  if (menu.value?.confirming) {
    if (event.key === 'Tab') {
      const buttons = [...(menuEl.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
      if (!buttons.length) return
      const focused = buttons.indexOf(document.activeElement as HTMLButtonElement)
      event.preventDefault()
      const next = (focused + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length
      buttons[next]?.focus({ preventScroll: true })
    }
    return
  }
  if (event.key === 'Tab') { closeMenu(true); return }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const buttons = [...(menuEl.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
  if (!buttons.length) return
  event.preventDefault()
  const current = buttons.findIndex(button => button === document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (current + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length
  buttons[next]?.focus({ preventScroll: true })
}

function beginRename() {
  const row = menuTarget.value
  if (!row || props.busy) return
  menu.value = null
  name.value = row.name
  edit.value = { id: row.id }
  void nextTick(() => {
    nameInput.value?.focus({ preventScroll: true })
    nameInput.value?.select()
  })
}

async function beginRemove() {
  const point = menu.value
  if (!point || !menuTarget.value || props.busy || editable.value.length <= 1) return
  menu.value = { ...point, confirming: true }
  await nextTick()
  if (!menu.value?.confirming || menu.value.id !== point.id) return
  clampMenu()
  deleteCancel.value?.focus({ preventScroll: true })
}

function copyFlow() {
  const id = menu.value?.id
  if (!id || props.busy) return
  closeMenu(true)
  emit('create', id)
}

function submitName() {
  if (!editTarget.value || !name.value.trim() || nameTaken.value || props.busy) return
  emit('rename', editTarget.value.id, name.value.trim())
  closeEdit(true)
}

function submitRemove() {
  if (!menu.value?.confirming || !menuTarget.value || props.busy || editable.value.length <= 1) return
  const id = menuTarget.value.id
  closeMenu(true)
  emit('remove', id)
}
</script>

<template>
  <div ref="toolbar" class="variant-toolbar">
    <div class="variant-bar">
      <div class="variant-list" role="group" aria-label="流程列表">
        <button
          v-for="row in editable"
          :key="row.id"
          type="button"
          class="flow-stage-tab variant-tab"
          :class="{ active: viewing && row.id === archive.activeId }"
          :aria-pressed="viewing && row.id === archive.activeId"
          aria-haspopup="menu"
          :title="row.name"
          :aria-disabled="busy || undefined"
          @click="!busy && emit('select', row.id)"
          @contextmenu.prevent="openMenu(row.id, $event, true)"
          @keydown.shift.f10.prevent="openMenu(row.id, $event)"
          @keydown.context-menu.prevent="openMenu(row.id, $event)"
        >{{ row.name }}</button>
        <span v-if="!editable.length" class="variant-subtle">暂无可用流程</span>
      </div>
      <button
        type="button"
        class="chip chip--control variant-icon variant-add"
        data-flow-add
        aria-label="新建空流程"
        title="新建空流程"
        :disabled="busy"
        @click="emit('create')"
      >+</button>
      <button
        v-if="active"
        type="button"
        class="chip chip--control variant-icon"
        :aria-label="'管理流程：' + active.name"
        aria-haspopup="menu"
        :aria-expanded="menu?.id === active.id"
        :disabled="busy"
        title="复制、重命名或删除当前流程"
        @click="openMenu(active.id, $event)"
      >⋯</button>
      <button v-if="arcade && isolated.length" type="button" class="variant-icon af-recovery"
        :title="isolated.map(row => row.reason).join('。')" @click="recoveryOpen = true">{{ isolated.length }} 套不可用</button>
    </div>
    <Teleport to="body">
      <div
        v-if="menu"
        ref="menuEl"
        class="variant-menu"
        :class="{ 'variant-menu--confirm': menu.confirming, 'af-variant-menu': arcade }"
        :role="menu.confirming ? 'dialog' : 'menu'"
        :aria-label="menu.confirming ? '确认删除流程：' + (menuTarget?.name ?? '') : '流程操作'"
        :style="{ left: menu.left + 'px', top: menu.top + 'px' }"
        @keydown="menuKeys"
      >
        <template v-if="menu.confirming">
          <strong>删除「{{ menuTarget?.name }}」？</strong>
          <div class="variant-confirm-actions">
            <button ref="deleteCancel" type="button" @click="closeMenu(true)">取消</button>
            <button class="variant-danger" type="button" :disabled="busy || editable.length <= 1" @click="submitRemove">删除</button>
          </div>
        </template>
        <template v-else>
          <button type="button" role="menuitem" tabindex="-1" @click="copyFlow">复制流程</button>
          <button type="button" role="menuitem" tabindex="-1" @click="beginRename">重命名</button>
          <button
            type="button" role="menuitem" tabindex="-1" class="variant-danger"
            :disabled="editable.length <= 1"
            :title="editable.length <= 1 ? '至少保留一套流程' : undefined"
            @click="beginRemove"
          >删除流程</button>
        </template>
      </div>
    </Teleport>
    <ArcadeLayer v-if="edit && editTarget" :inline="!arcade" :open="true" kind="confirm" icon="flow" title="重命名流程" @close="closeEdit(true)">
    <form class="variant-form" @submit.prevent="submitName" @keydown.esc.stop="closeEdit(true)">
      <label>流程名称 <input ref="nameInput" v-model="name" /></label>
      <button class="chip active" type="submit" :disabled="busy || !name.trim() || nameTaken">保存</button>
      <button class="chip" type="button" @click="closeEdit(true)">取消</button>
      <span v-if="nameTaken" role="status" class="variant-danger">已有同名流程</span>
    </form>
    </ArcadeLayer>
    <ArcadeLayer v-if="isolated.length && (!arcade || recoveryOpen)" :inline="!arcade" :open="true"
      title="不可用流程 · 导出原文并自行重建" icon="history" kind="sheet" @close="recoveryOpen = false">
    <component :is="arcade ? 'div' : 'details'" class="variant-isolated">
      <summary v-if="!arcade">{{ isolated.length }} 套不可用 · 导出原文并自行重建</summary>
      <p>{{ source || '方案或草稿来源未知' }}</p>
      <ul>
        <li v-for="row in isolated" :key="row.id">
          <span>{{ row.name }}（{{ row.id }}）· {{ row.reason || '原因未知，请导出原文核对' }}</span>
          <button class="chip" type="button" @click="emit('recover', row)">导出原始数据</button>
        </li>
      </ul>
    </component>
    </ArcadeLayer>
  </div>
</template>

<style scoped>
.variant-toolbar {
  min-width: 0;
  flex: 1 1 16rem;
  display: grid;
  gap: 0.4rem;
  align-content: center;
}
.variant-bar, .variant-list, .variant-form, .variant-isolated li {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.35rem;
}
.variant-list {
  overflow-x: auto;
  overscroll-behavior-inline: contain;
  scrollbar-width: thin;
  padding: 2px;
}
.variant-tab, .variant-icon { flex: 0 0 auto; }
.variant-tab { max-width: min(13rem, 56vw); overflow: hidden; text-overflow: ellipsis; }
.variant-icon { min-width: 2rem; padding: 0.3rem; font-size: 1rem; }
.variant-add { color: #f1d29d; border-color: #a78850; }
.variant-form, .variant-isolated { font-size: 0.82rem; overflow-wrap: anywhere; }
.variant-form, .variant-isolated li { flex-wrap: wrap; }
.variant-form input {
  max-width: 100%;
  margin-inline: 0.25rem;
  padding: 0.3rem 0.45rem;
  border: 1px solid #58616d;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
}
.variant-isolated summary { cursor: pointer; }
.variant-isolated ul { margin: 0.3rem 0; padding: 0; }
.variant-subtle { font-size: 0.82rem; opacity: 0.75; }
.variant-menu {
  position: fixed;
  z-index: 1500;
  min-width: 8.5rem;
  max-width: calc(100vw - 1rem);
  padding: 0.25rem;
  display: grid;
  gap: 2px;
  color: #e3e9f2;
  background: #222832;
  border: 1px solid #495364;
  border-radius: 8px;
  box-shadow: 0 6px 20px #0004;
}
.variant-menu--confirm {
  box-sizing: border-box;
  width: min(16rem, calc(100vw - 1rem));
  max-height: calc(100dvh - 1rem);
  overflow: auto;
  padding: 0.65rem;
  gap: 0.4rem;
  font-size: 0.85rem;
  overflow-wrap: anywhere;
}
.variant-confirm-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 0.3rem; }
.variant-menu button {
  padding: 0.45rem 0.65rem;
  text-align: left;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.85rem;
  cursor: pointer;
}
.variant-menu button:is(:hover, :focus-visible):not(:disabled) { background: #ffffff15; }
.variant-menu button:disabled { opacity: 0.45; cursor: not-allowed; }
.variant-danger, .variant-menu .variant-danger { color: #f2a5a5; }
:global([data-theme='light']) .variant-menu { background: #fff; border-color: #d5dae3; color: #344054; }
:global([data-theme='light']) .variant-menu button:is(:hover, :focus-visible):not(:disabled) { background: #f0f3f7; }
:global([data-theme='light']) .variant-danger { color: #a63d3d; }
:global([data-theme='light']) .variant-add { color: #795a23; }
</style>
