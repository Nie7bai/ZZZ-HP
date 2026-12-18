<script setup lang="ts">
import { useMaskClose } from '@/composables/useMaskClose'
import { computed, inject, nextTick, ref, watch } from 'vue'
import { affixLibrarySessionKey, createAffixLibrarySession } from '@/composables/useAffixLibrarySession'
import { CUSTOM_LIBRARY_ID, entryCap, findDuplicateAnalysisEntry, type resolveAnalysisLibrary } from '@/utils/analysisLibrary'
import type { BuffApplySituation, BuffScope, BuffSkillTarget } from '@/types/calculator'
import AffixLibraryEntryFields from './AffixLibraryEntryFields.vue'
import {
  activateAffixLibrarySet, activeAffixLibrarySet, addCustomAffixLibraryEntry,
  affixEntryConditionSummary, formatAffixPerRoll, isGainTarget, isAffixLibraryEntryEnabled,
  normalizeAffixScopeForSkillTargets, panelTarget, removeAffixLibraryEntry, replaceActiveAffixLibraryState,
  resolveAffixEntrySkillTargets, setAffixLibraryEntryEnabled, updateAffixLibraryEntry,
  type AffixLibraryEntry, type AffixLibraryEntryTarget, type AffixLibraryState,
} from '@/utils/affixLibrary'
import { normalizeBuffScopes } from '@/utils/buffScope'
import { buildAffixEffectTemplate, type AffixEffectTemplate } from '@/utils/affixEffectTemplate'
import { affixTargetPickerSummary } from '@/utils/affixTargetBranches'

const props = defineProps<{ open: boolean; defaults: ReturnType<typeof resolveAnalysisLibrary>['choices'] }>()
const emit = defineEmits<{ close: [] }>()
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => emit('close'))
const storage = inject(affixLibrarySessionKey, createAffixLibrarySession, true)
const { busy, error, snapshot } = storage
const activeSet = computed(() => activeAffixLibrarySet(snapshot.value.store))
const editable = computed(() => activeSet.value.id === CUSTOM_LIBRARY_ID)
const group = ref('副词条')
const current = computed(() => props.defaults.find(g => g.name === group.value))
const additions = computed(() => activeSet.value.state.customEntries.filter(e => e.group === group.value))
const editingEntryId = ref('')

watch(() => props.open, open => {
  if (open) {
    storage.reload()
    group.value = '副词条'
    cancelEdit()
  }
})
watch([group, () => activeSet.value.id], () => cancelEdit())

async function switchLibrary(id: string) {
  if (activeSet.value.id !== id) await storage.save(base => ({ store: activateAffixLibrarySet(base, id) }))
}

function saveContent(change: (state: AffixLibraryState) => AffixLibraryState) {
  if (!editable.value) return Promise.resolve(false)
  return storage.save(base => ({ store: replaceActiveAffixLibraryState(base, change(activeAffixLibrarySet(base).state)) }))
}

async function onToggleEntry(entryId: string, event: Event) {
  const input = event.target as HTMLInputElement
  const enabled = input.checked
  if (!await saveContent((state) => setAffixLibraryEntryEnabled(state, entryId, enabled))) {
    input.checked = !enabled
  }
}

async function onRemoveEntry(entryId: string) {
  if (await saveContent((state) => removeAffixLibraryEntry(state, entryId))
    && editingEntryId.value === entryId) cancelEdit()
}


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
    group: group.value,
    applySituation: 'global',
    scope: ['general'],
    skillTargets: [],
  }
}

const draft = ref(emptyDraft())
const draftError = ref<string | null>(null)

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
  document.querySelector('.affix-library-modal .add-entry')?.scrollIntoView?.({ block: 'nearest' })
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
  const entry = {
    label,
    target: draft.value.target,
    perRoll: draft.value.perRoll,
    cap: entryCap(group.value),
    group: group.value,
    ...conditionFieldsFromForm(draft.value),
  }
  const duplicate = findDuplicateAnalysisEntry(
    { ...entry, id: editingId, rollCost: 1, enabledByDefault: true },
    activeSet.value.state.customEntries,
  )
  if (duplicate) {
    const enabled = isAffixLibraryEntryEnabled(activeSet.value.state, duplicate)
    draftError.value = '与「' + duplicate.label + '」重复。' + (enabled ? '请直接使用已有条目。' : '请重新启用已有条目。')
    return
  }
  const saved = await saveContent(state => editingId
    ? updateAffixLibraryEntry(state, editingId, entry)
    : addCustomAffixLibraryEntry(state, { ...entry, rollCost: 1, enabledByDefault: true }))
  if (saved) cancelEdit()
}

</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="affix-library-overlay" @pointerdown="onMaskPointerDown" @click="onMaskClick">
      <section class="affix-library-modal" role="dialog" aria-modal="true" aria-label="词条库">
        <header>
          <h2>词条库</h2>
          <div class="libraries">
            <button v-for="set in snapshot.store.sets" :key="set.id" :aria-pressed="activeSet.id === set.id"
              :disabled="busy" @click="switchLibrary(set.id)">{{ set.name }}</button>
          </div>
          <button class="close-btn" aria-label="关闭" @click="emit('close')">×</button>
        </header>
        <nav>
          <button v-for="item in defaults" :key="item.name" :aria-pressed="item.name === group"
            :disabled="busy" @click="group = item.name">{{ item.name }}</button>
        </nav>
        <p v-if="error || !snapshot.writable" role="alert">
          {{ error || '无法安全保存，原存档未覆盖。' }}
          <button @click="storage.reload(); cancelEdit()">重新读取</button>
        </p>
        <div class="content">
          <div v-if="editable" class="add-entry">
            <h3>{{ editingEntryId ? '编辑' : '新增' }} · {{ group }}</h3>
            <AffixLibraryEntryFields :entry="draft" :groups="[]" fixed-group :disabled="busy">
              <button class="primary" :disabled="busy" @click="submitForm">{{ editingEntryId ? '保存' : '添加' }}</button>
              <button v-if="editingEntryId" @click="cancelEdit">取消</button>
            </AffixLibraryEntryFields>
            <p v-if="draftError" role="alert">{{ draftError }}</p>
          </div>
          <p v-else>游戏默认条目只读。切换到「自定义」可停用默认条目，或在当前组添加条目。</p>
          <h3 v-if="additions.length">自定义条目</h3>
          <div v-for="e in additions" :key="e.id" class="item custom-row">
            <input type="checkbox" :aria-label="e.label" :checked="isAffixLibraryEntryEnabled(activeSet.state, e)"
              :disabled="busy" @change="onToggleEntry(e.id, $event)" />
            <b>{{ e.label }}</b>
            <span>{{ affixTargetPickerSummary(e.target) }} · {{ formatAffixPerRoll(e.target, e.perRoll) }} {{ affixEntryConditionSummary(e) }}</span>
            <button :disabled="busy" @click="toggleEdit(e)">编辑</button>
            <button :disabled="busy" @click="onRemoveEntry(e.id)">删除</button>
          </div>
          <h3>游戏默认条目</h3>
          <div class="default-options">
            <label v-for="item in current?.items" :key="item.id" class="item" :class="{ off: !item.enabled }">
              <input v-if="editable" type="checkbox" :checked="item.enabled" :disabled="busy"
                :data-entry="item.id" @change="onToggleEntry(item.id, $event)" />
              <b>{{ item.label }}</b><span>{{ item.detail }}</span>
            </label>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.affix-library-overlay { position: fixed; inset: 0; z-index: 1250; background: #0008; display: grid; place-items: center; }
.affix-library-modal {
  width: min(900px, 94vw); height: min(730px, 92vh); background: #181b21; color: #eee;
  border: 1px solid #8884; border-radius: 14px; display: flex; flex-direction: column; overflow: hidden;
}
:global(html[data-theme='light'] .affix-library-modal) { background: #faf8f2; color: #292722; }
header, nav, .libraries, .item { display: flex; align-items: center; gap: .55rem; flex-wrap: wrap; }
header, nav { padding: .8rem 1.2rem; border-bottom: 1px solid #8884; }
h2 { font-size: 1.08rem; margin: 0 1rem 0 0; }
h3 { margin: 1rem 0 .5rem; font-size: .92rem; }
button { padding: .42rem .8rem; font: inherit; font-size: .88rem; background: transparent; color: inherit; border: 1px solid #8885; border-radius: 8px; cursor: pointer; }
button:hover, button[aria-pressed=true], .primary { border-color: #c89f53; background: #dca53224; }
.close-btn { margin-left: auto; border: none; font-size: 1.3rem; }
.content { padding: 0 1.2rem 1rem; overflow: auto; }
.item { padding: .65rem .35rem; border-bottom: 1px solid #8883; font-size: .87rem; }
.item b { min-width: 9rem; }
.item span { flex: 1 1 12rem; overflow-wrap: anywhere; opacity: .8; }
.off { opacity: .55; }
input { accent-color: #c89f53; }
p { font-size: .86rem; }
[role=alert] { color: #e65844; margin: .5rem 1rem; }
.add-entry { margin-top: 1rem; padding: 1rem; background: #8881; border: 1px solid #8884; border-radius: 10px; }
.add-entry h3 { margin-top: 0; }
.add-entry :deep(.entry-fields--target) { grid-column: auto; }
.add-entry :deep(.entry-fields) { grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr)); }
</style>
