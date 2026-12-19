<script setup lang="ts">
import { computed, inject, nextTick, ref, watch, type Ref } from 'vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import { useMaskClose } from '@/composables/useMaskClose'

export interface EquipPickerChip {
  id: string
  label: string
  active?: boolean
  highlight?: boolean
}

export interface EquipPickerChipGroup {
  label?: string
  chips: EquipPickerChip[]
}

const dialogHost = inject<Ref<HTMLDialogElement | null> | undefined>('arcadeTipHost', undefined)
const props = withDefaults(
  defineProps<{
    arcade?: boolean
    /** 在抽屉内继续选择时，遮罩和键盘焦点都留在当前模态层。 */
    useDialogHost?: boolean
    title: string
    description?: string
    searchPlaceholder?: string
    emptyText?: string
    items?: Array<Record<string, unknown>>
    selectedId?: string | null
    selectedLabel?: string
    selectedAvatar?: string | null
    /** 单行 chips（兼容）；有 chipGroups 时优先用分组 */
    chips?: EquipPickerChip[]
    chipGroups?: EquipPickerChipGroup[]
    allowNone?: boolean
    noneLabel?: string
    multiSelect?: boolean
    disabledIds?: readonly string[]
    itemFilter?: (item: Record<string, unknown>) => boolean
    triggerLabel?: string
  }>(),
  {
    searchPlaceholder: '搜索…',
    emptyText: '无匹配项',
    items: () => [],
    allowNone: false,
    noneLabel: '不选择',
    disabledIds: () => [],
  },
)

const emit = defineEmits<{
  select: [id: string]
  selectMany: [ids: string[]]
  chipClick: [id: string]
}>()

const open = defineModel<boolean>('open', { default: false })

const search = ref('')
const pendingIds = ref<string[]>([])
const trigger = ref<HTMLButtonElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const modal = ref<HTMLElement | null>(null)

watch(open, async (isOpen) => {
  if (!isOpen) {
    search.value = ''
    pendingIds.value = []
  }
  if (!props.multiSelect && !props.useDialogHost) return
  await nextTick()
  if (open.value !== isOpen) return
  if (isOpen) searchInput.value?.focus({ preventScroll: true })
  else trigger.value?.focus({ preventScroll: true })
})

const resolvedChipGroups = computed<EquipPickerChipGroup[]>(() => {
  if (props.chipGroups?.length) return props.chipGroups
  if (props.chips?.length) return [{ chips: props.chips }]
  return []
})

function getId(item: Record<string, unknown>) {
  return String(item.id ?? '')
}

function getName(item: Record<string, unknown>) {
  return String(item.name ?? item.label ?? item.id ?? '')
}

function getAvatar(item: Record<string, unknown>) {
  const img = item.avatar_image ?? item.avatarImage
  return typeof img === 'string' ? img : null
}

function matchesSearch(item: Record<string, unknown>, keyword: string) {
  if (!keyword) return true
  const hay = [
    getName(item),
    String(item.profession ?? ''),
    String(item.element ?? ''),
    String(item.rarity ?? ''),
  ]
    .join(' ')
    .toLowerCase()
  return hay.includes(keyword)
}

const filteredItems = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  return props.items.filter((item) => (props.itemFilter?.(item) ?? true) && matchesSearch(item, keyword))
})

const showNone = computed(() => props.allowNone && (!props.multiSelect
  || props.noneLabel.toLowerCase().includes(search.value.trim().toLowerCase())))
const selectableIds = computed(() => new Set([
  ...props.items.map(getId).filter(Boolean),
  ...(props.allowNone ? ['none'] : []),
]))
const selectedIds = computed(() => pendingIds.value.filter(id => selectableIds.value.has(id) && !props.disabledIds.includes(id)))

function isSelected(id: string) {
  return props.multiSelect ? selectedIds.value.includes(id) : props.selectedId === id || (id === 'none' && !props.selectedId)
}

function confirmSelection() {
  if (!selectedIds.value.length) return
  emit('selectMany', [...selectedIds.value])
  close()
}

function handleModalKeydown(event: KeyboardEvent) {
  if (!props.multiSelect && !props.useDialogHost) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
  } else if (event.key === 'Tab') {
    const tabbable = modal.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')
    const first = tabbable?.[0]
    const last = tabbable?.[tabbable.length - 1]
    if (event.shiftKey && document.activeElement === first && last) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last && first) {
      event.preventDefault()
      first.focus()
    }
  }
}

function close() {
  open.value = false
}

function pick(id: string) {
  if (props.disabledIds.includes(id)) return
  if (props.multiSelect) {
    pendingIds.value = pendingIds.value.includes(id) ? pendingIds.value.filter(item => item !== id) : [...pendingIds.value, id]
    return
  }
  emit('select', id)
  close()
}

function onChip(chip: EquipPickerChip) {
  emit('chipClick', chip.id)
}

// 遮罩点击关闭：只有「按下 + 松开都在遮罩上」才关，拖选文字出界松手不误关
const { onMaskPointerDown, onMaskClick } = useMaskClose(close)
</script>

<template>
  <button ref="trigger" type="button" :class="triggerLabel ? 'picker-compact' : 'picker-summary'" @click="open = true">
    <span v-if="triggerLabel">{{ triggerLabel }}</span>
    <div v-else-if="selectedLabel" class="picker-selected">
      <CalculatorAvatar
        v-if="selectedAvatar !== undefined"
        class="picker-avatar"
        :avatar-image="selectedAvatar"
        :name="selectedLabel"
      />
      <span class="picker-name">{{ selectedLabel }}</span>
    </div>
    <span v-else class="picker-placeholder">未选择</span>
    <span v-if="!triggerLabel" class="picker-open-hint" aria-hidden="true">点击此处选择或切换</span>
  </button>

  <Teleport :to="useDialogHost && dialogHost?.open ? dialogHost : 'body'">
    <div
      v-if="open"
      class="equip-picker-overlay"
      :class="{ 'arc-equip': arcade }"
      role="presentation"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
    >
      <div ref="modal" class="equip-picker-modal" :class="{ 'equip-picker-multi': multiSelect }"
        role="dialog" aria-modal="true" :aria-label="title" @keydown="handleModalKeydown">
        <header class="equip-picker-header">
          <div>
            <h3>{{ title }}</h3>
            <p v-if="description">{{ description }}</p>
          </div>
          <button type="button" class="close-btn" aria-label="关闭" @click="close">×</button>
        </header>

        <div class="toolbar">
          <input
            ref="searchInput"
            v-model="search"
            type="search"
            :aria-label="searchPlaceholder"
            class="search"
            :placeholder="searchPlaceholder"
          />
        </div>

        <div v-for="(group, index) in resolvedChipGroups" :key="group.label ?? index" class="chip-group">
          <p v-if="group.label" class="chip-group-label">{{ group.label }}</p>
          <div class="chip-row">
            <button
              v-for="chip in group.chips"
              :key="chip.id"
              type="button"
              class="chip"
              :class="{ active: chip.active, highlight: chip.highlight }"
              :aria-pressed="!!chip.active"
              @click="onChip(chip)"
            >
              {{ chip.label }}
            </button>
          </div>
        </div>

        <div class="picker-items">
          <div class="item-grid">
            <button
              v-if="showNone"
              type="button"
              class="item-cell"
              :class="{ active: isSelected('none') }"
              :disabled="disabledIds.includes('none')"
              :aria-pressed="multiSelect ? isSelected('none') : undefined"
              @click="pick('none')"
            >
              <span class="item-placeholder">—</span>
              <span class="item-name">{{ noneLabel }}</span>
              <small v-if="disabledIds.includes('none')">已添加</small>
              <span v-else-if="multiSelect && isSelected('none')" class="selection-mark" aria-hidden="true">✓</span>
            </button>
            <button
              v-for="item in filteredItems"
              :key="getId(item)"
              type="button"
              class="item-cell"
              :class="{ active: isSelected(getId(item)) }"
              :disabled="disabledIds.includes(getId(item))"
              :aria-pressed="multiSelect ? isSelected(getId(item)) : undefined"
              @click="pick(getId(item))"
            >
              <CalculatorAvatar
                v-if="getAvatar(item)"
                class="item-avatar"
                :avatar-image="getAvatar(item)"
                :name="getName(item)"
              />
              <span v-else class="item-placeholder">?</span>
              <span class="item-name">{{ getName(item) }}</span>
              <small v-if="disabledIds.includes(getId(item))">已添加</small>
              <span v-else-if="multiSelect && isSelected(getId(item))" class="selection-mark" aria-hidden="true">✓</span>
            </button>
          </div>
          <p v-if="!filteredItems.length && !showNone" class="empty-hint">{{ emptyText }}</p>
        </div>
        <footer v-if="multiSelect" class="picker-footer">
          <span aria-live="polite">已选 {{ selectedIds.length }} 项</span>
          <button type="button" @click="close">取消</button>
          <button type="button" class="picker-confirm" :disabled="!selectedIds.length" @click="confirmSelection">添加所选</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.picker-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  width: 100%;
  padding: 0.55rem 0.75rem;
  border-radius: 10px;
  background: #0f1217;
  border: 1px solid #2d323a;
  cursor: pointer;
  text-align: left;
  font: inherit;
  transition:
    border-color 0.2s,
    background-color 0.2s;
}

.picker-summary:hover {
  border-color: #c9a55c;
  background: #141820;
}

.picker-selected {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  min-width: 0;
}

.picker-avatar :deep(.calculator-avatar) {
  width: 40px;
  height: 40px;
  border-radius: 8px;
}

.picker-name {
  font-size: 0.88rem;
  color: #e4e8ef;
  font-weight: 600;
}

.picker-placeholder {
  font-size: 0.84rem;
  color: #9aa3b0;
}

.picker-open-hint {
  flex-shrink: 0;
  border: 1px solid #343a44;
  border-radius: 8px;
  background: #12161d;
  color: #d5dae4;
  padding: 0.35rem 0.75rem;
  font-size: 0.8rem;
  pointer-events: none;
  white-space: nowrap;
}

.picker-summary:hover .picker-open-hint {
  border-color: #c9a55c;
  color: #f0d7a2;
}

.equip-picker-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(0, 0, 0, 0.55);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.equip-picker-modal {
  width: min(720px, 100%);
  max-height: min(85vh, 720px);
  overflow: auto;
  border: 1px solid #2d323a;
  border-radius: 14px;
  background: linear-gradient(180deg, #171a1f 0%, #12151a 100%);
  padding: 1rem;
}

.equip-picker-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 0.75rem;
}

.equip-picker-header h3 {
  margin: 0;
  font-size: 1rem;
  color: #f0f2f6;
}

.equip-picker-header p {
  margin: 0.25rem 0 0;
  font-size: 0.78rem;
  color: #9aa3b0;
}

.close-btn {
  border: none;
  background: transparent;
  color: #9aa3b0;
  font-size: 1.4rem;
  line-height: 1;
  cursor: pointer;
}

.toolbar {
  margin-bottom: 0.65rem;
}

.search {
  width: 100%;
  border: 1px solid #313640;
  border-radius: 10px;
  background: #0f1217;
  color: #edf0f5;
  padding: 0.55rem 0.75rem;
  font-size: 0.88rem;
}

.chip-group {
  margin-bottom: 0.65rem;
}

.chip-group-label {
  margin: 0 0 0.35rem;
  font-size: 0.76rem;
  color: #9aa3b0;
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.chip {
  border: 1px solid #343a44;
  border-radius: 999px;
  background: #12161d;
  color: #d5dae4;
  padding: 0.28rem 0.7rem;
  font-size: 0.78rem;
  cursor: pointer;
}

.chip.active {
  border-color: #c9a55c;
  background: rgba(201, 165, 92, 0.14);
  color: #f0d7a2;
}
.chip.highlight {
  border: 1px dashed #4a90d9 !important;
}

.item-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(78px, 1fr));
  gap: 0.45rem;
}

.item-cell {
  border: 1px solid #2d323a;
  border-radius: 10px;
  background: #10141a;
  color: #e4e8ef;
  padding: 0.45rem 0.35rem 0.35rem;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.3rem;
}

.item-cell.active {
  border-color: #c9a55c;
  box-shadow: inset 0 0 0 1px rgba(201, 165, 92, 0.35);
}

.item-avatar :deep(.calculator-avatar) {
  width: 56px;
  height: 56px;
  border-radius: 10px;
}

.item-placeholder {
  width: 56px;
  height: 56px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: #1a1f27;
  color: #7d8796;
}

.item-name {
  font-size: 0.72rem;
  text-align: center;
  line-height: 1.2;
}

.empty-hint {
  margin: 0.75rem 0 0;
  font-size: 0.8rem;
  color: #9aa3b0;
  text-align: center;
}
.picker-compact {
  border: 1px solid color-mix(in srgb, currentColor 30%, transparent);
  border-radius: 0.3rem;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0.25rem 0.5rem;
  cursor: pointer;
}
.equip-picker-multi {
  display: flex;
  flex-direction: column;
  width: min(920px, 100%);
  color: #e4e8ef;
  overflow: hidden;
}
.equip-picker-multi .picker-items { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.equip-picker-multi .item-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 94px), 1fr)); }
.equip-picker-multi .item-cell { position: relative; min-height: 88px; }
.equip-picker-multi .item-name { font-size: 0.8rem; overflow-wrap: anywhere; }
.equip-picker-multi .item-cell:disabled { opacity: 0.57; cursor: default; }
.selection-mark { position: absolute; top: 0.25rem; right: 0.4rem; color: #c9a55c; font-weight: 700; }
.picker-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding-top: 0.75rem;
  margin-top: 0.7rem;
  border-top: 1px solid color-mix(in srgb, currentColor 18%, transparent);
}
.picker-footer > span { margin-inline-end: auto; font-size: 0.85rem; }
.picker-footer button {
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
  border-radius: 8px;
  padding: 0.4rem 0.75rem;
  cursor: pointer;
}
.picker-footer .picker-confirm { border-color: #9c7635; background: #9c7635; color: #fff; }
.picker-footer .picker-confirm:disabled { opacity: 0.5; cursor: default; }
:global([data-theme='light'] .equip-picker-multi) { color: #293341; }
:global([data-theme='light'] .equip-picker-multi .selection-mark) { color: #795a23; }
</style>
