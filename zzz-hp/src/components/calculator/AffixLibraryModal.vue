<script setup lang="ts">
import DiscSetText from './DiscSetText.vue'
import { useArcadeDialog } from '@/composables/useArcadeDialog'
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

const props = defineProps<{ arcade?: boolean; open: boolean; defaults: ReturnType<typeof resolveAnalysisLibrary>['choices'] }>()
const emit = defineEmits<{ close: [] }>()
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => emit('close'))
const storage = inject(affixLibrarySessionKey, createAffixLibrarySession, true)
const { busy, error, snapshot } = storage
const activeSet = computed(() => activeAffixLibrarySet(snapshot.value.store))
const editable = computed(() => activeSet.value.id === CUSTOM_LIBRARY_ID)
const libraryMask = useArcadeDialog(computed({
  get: () => props.open,
  set: open => { if (!open) emit('close') },
}))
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
    <component :is="arcade ? 'dialog' : 'div'" v-if="open" ref="libraryMask" class="affix-library-overlay"
      :class="{ 'ag-library': arcade }" :aria-label="arcade ? '词条库' : undefined"
      @cancel.self.prevent="emit('close')" @pointerdown="onMaskPointerDown" @click="onMaskClick">
      <section class="affix-library-modal" :role="arcade ? undefined : 'dialog'" :aria-modal="arcade ? undefined : true" aria-label="词条库">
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
            <h3>{{ editingEntryId ? '编辑自定义词条' : '添加自定义词条' }}<small>{{ group }}</small></h3>
            <AffixLibraryEntryFields :entry="draft" :groups="[]" fixed-group :disabled="busy">
              <div class="form-actions">
                <button v-if="editingEntryId" @click="cancelEdit">取消</button>
                <button class="primary" :disabled="busy" @click="submitForm">{{ editingEntryId ? '保存修改' : '＋ 添加词条' }}</button>
              </div>
            </AffixLibraryEntryFields>
            <p v-if="draftError" role="alert">{{ draftError }}</p>
          </div>
          <p v-else>游戏默认条目只读。切换到「自定义」可停用默认条目，或在当前组添加条目。</p>
          <h3 v-if="additions.length">自定义条目<small>{{ additions.length }}</small></h3>
          <div v-for="e in additions" :key="e.id" class="item custom-row">
            <input type="checkbox" :aria-label="e.label" :checked="isAffixLibraryEntryEnabled(activeSet.state, e)"
              :disabled="busy" @change="onToggleEntry(e.id, $event)" />
            <b>{{ e.label }}</b>
            <span>{{ affixTargetPickerSummary(e.target) }} · {{ formatAffixPerRoll(e.target, e.perRoll) }} {{ affixEntryConditionSummary(e) }}</span>
            <button :disabled="busy" @click="toggleEdit(e)">编辑</button>
            <button class="remove" :disabled="busy" @click="onRemoveEntry(e.id)">删除</button>
          </div>
          <h3>游戏默认条目<small>{{ editable ? '已启用 ' + current?.items.filter(item => item.enabled).length + ' / ' + current?.items.length : '只读' }}</small></h3>
          <div class="default-options" :class="{ sets: group.endsWith('件套') && current?.items.some(item => item.detail), editable }">
            <label v-for="item in current?.items" :key="item.id" class="item" :class="{ off: !item.enabled }">
              <input v-if="editable" type="checkbox" :checked="item.enabled" :disabled="busy"
                :data-entry="item.id" @change="onToggleEntry(item.id, $event)" />
              <b>
                <DiscSetText v-if="arcade && (item.id.startsWith('two:') || item.id.startsWith('four:'))" :text="item.label" />
                <template v-else>{{ item.label }}</template>
              </b><span v-if="item.detail">{{ item.detail }}</span>
            </label>
          </div>
        </div>
      </section>
    </component>
  </Teleport>
</template>

<style scoped>
.affix-library-overlay { position: fixed; inset: 0; z-index: 1250; background: #0008; display: grid; place-items: center; }
.affix-library-modal {
  --library-line: #414752;
  --library-muted: #b1b9c7;
  --library-field: #191c22;
  --library-soft: #242831;
  --library-accent: #edc780;
  --library-tint: #e7b35018;
  width: min(940px, 95vw);
  height: min(770px, 93dvh);
  background: #181b21;
  color: #f0f1f4;
  border: 1px solid var(--library-line);
  border-radius: 1rem;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 20px 65px #0005;
}
:global([data-theme='light'] .affix-library-modal) {
  --library-line: #d7dde5;
  --library-muted: #596579;
  --library-field: white;
  --library-soft: #f1f4f8;
  --library-accent: #845813;
  --library-tint: #fff5df;
}
header, nav, .libraries, h2, h3, .form-actions, .item {
  display: flex;
  align-items: center;
  gap: .65rem;
}
header { padding: 1.1rem 1.5rem .55rem; }
h2, h3, .item b { font-weight: 650; }
h2 { font-size: 1.22rem; margin: 0 .7rem 0 0; }
h2::before { content: ''; height: 1.05em; width: 4px; border-radius: 3px; background: #ce9f4c; }
h3 { margin: 1.4rem 0 .75rem; font-size: 1rem; }
small { font-size: .78rem; font-weight: 500; color: var(--library-muted); }
button {
  font: inherit;
  font-size: .87rem;
  padding: .42rem .85rem;
  background: transparent;
  color: inherit;
  border: 1px solid transparent;
  border-radius: .5rem;
  cursor: pointer;
  white-space: nowrap;
}
button:disabled { cursor: wait; opacity: .6; }
button:hover:not(:disabled), .editable .item:hover { background: var(--library-tint); color: var(--library-accent); }
.affix-library-modal :deep(:focus-visible) { outline: 2px solid #bc8a34; outline-offset: 2px; }
.libraries { gap: .18rem; background: var(--library-soft); border-radius: .65rem; padding: .2rem; }
.libraries button { color: var(--library-muted); }
.libraries button[aria-pressed=true] {
  background: var(--library-field);
  box-shadow: 0 1px 4px #0002;
  color: var(--library-accent);
  font-weight: 650;
}
.close-btn { margin-left: auto; font-size: 1.45rem; line-height: 1; padding: .45rem; }
nav { padding: 0 1.5rem; gap: 1.1rem; border-bottom: 1px solid var(--library-line); }
nav button { color: var(--library-muted); padding: .75rem .5rem; border-radius: 0; border-bottom: 3px solid transparent; }
nav button[aria-pressed=true] { border-bottom-color: #d2a14e; color: var(--library-accent); font-weight: 650; }
.content { padding: 0 1.5rem 1.5rem; overflow: auto; overscroll-behavior: contain; }
.add-entry {
  margin-top: 1.25rem;
  padding: 1.15rem 1.25rem 1.25rem;
  background: var(--library-soft);
  border: 1px solid var(--library-line);
  border-radius: .8rem;
}
.add-entry h3 { margin: 0 0 .9rem; }
.add-entry small { color: var(--library-accent); background: var(--library-tint); border: 1px solid #cc9b493d; border-radius: .35rem; padding: .1rem .45rem; }
.form-actions { justify-content: flex-end; }
.form-actions button { height: 2.55rem; }
.primary { background: #ecc57b; border-color: #d6a851; color: #38260b; font-weight: 650; min-width: 8rem; }
.primary:hover:not(:disabled) { background: #fad694; color: #38260b; }
.default-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .55rem; }
.default-options.sets { grid-template-columns: 1fr; }
.item {
  background: var(--library-field);
  border: 1px solid var(--library-line);
  border-radius: .6rem;
  padding: .78rem 1rem;
  font-size: .9rem;
  overflow-wrap: anywhere;
}
.item span { color: var(--library-muted); font-size: .84rem; }
.default-options:not(.sets) span { margin-left: auto; color: var(--library-accent); font-weight: 600; }
.editable .item { cursor: pointer; }
.sets b { flex: 0 0 9rem; }
.sets span, .custom-row span { flex: 1; }
.custom-row { margin-bottom: .5rem; }
.custom-row button { border-color: var(--library-line); }
.remove, [role=alert] { color: #de6151; }
.off { opacity: .62; background: var(--library-soft); }
input { accent-color: #c69a4d; width: 1rem; height: 1rem; margin: 0; flex-shrink: 0; cursor: pointer; }
p { font-size: .86rem; color: var(--library-muted); margin: 1rem 0 0; }
@media (max-width: 760px) {
  header { padding: .8rem; gap: .35rem; }
  h2 { margin: 0; font-size: 1.05rem; gap: .4rem; }
  .libraries button { padding: .4rem .5rem; }
  nav { gap: 0; padding: 0 .55rem; justify-content: space-between; }
  nav button { font-size: .8rem; padding: .6rem .15rem; }
  .content { padding: 0 .75rem 1rem; }
  .add-entry { padding: .85rem; margin-top: .8rem; }
  .item { padding: .65rem; flex-wrap: wrap; }
  .sets span, .custom-row span { flex-basis: 100%; order: 1; }
  .custom-row b { flex: 1; }
}
@media (max-width: 650px) {
  .form-actions { grid-column: 1 / -1; }
  .primary { flex: 1; }
  .default-options { grid-template-columns: 1fr; }
}
</style>
