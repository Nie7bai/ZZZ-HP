<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import AdminBuffEffectEditor from '@/components/admin/calculator/AdminBuffEffectEditor.vue'
import AdminCalculatorAvatarField from '@/components/admin/calculator/AdminCalculatorAvatarField.vue'
import { useAdminBuffFormState } from '@/components/admin/calculator/useAdminBuffFormState'
import AdminWorkDialog from './AdminWorkDialog.vue'
import AdminBuffWorkspace from './AdminBuffWorkspace.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type { AgentMindscapeRankBuffs, BuffEffectBlock, DriveDiscBuffDoc } from '@/types/calculator'
import {
  addStat,
  flatModsToEffects,
  flattenEffectBlocks,
  normalizeBuffEffectBlocks,
  packFromBlocks,
  packFromEffects,
  wrapEffectsAsBlocks,
} from '@/utils/buffEffect'
import { createEmptyBuffStatModifiers, createEmptySelfTeamBuffs } from '@/utils/calculatorUi'

const store = useCalculatorBuffStore()
const { driveDiscs } = storeToRefs(store)

const selectedId = ref('')
const message = ref('')
const error = ref('')
const saving = ref(false)
const removingId = ref('')
const avatarFieldRef = ref<InstanceType<typeof AdminCalculatorAvatarField> | null>(null)

const form = ref({
  id: '',
  name: '',
  twoPieceNote: '',
  fourPieceNote: '',
  twoPieceBlocks: [] as BuffEffectBlock[],
  fourPieceBuffs: createEmptySelfTeamBuffs(),
})
const { saveState, markSaved, changed, avatarChanged, original } = useAdminBuffFormState(form, saving, avatarFieldRef)

// 目录同时展示两套，右侧只绑定当前套装。旧数据中的块 ID 可能在两套之间重复。
const activeSection = ref(0)
const sections = computed(() => [
  { label: '2 件套', blocks: form.value.twoPieceBlocks, original: original.value.twoPieceBlocks },
  { label: '4 件套', blocks: form.value.fourPieceBuffs.effectBlocks ?? [], original: original.value.fourPieceBuffs.effectBlocks ?? [] },
])
const activeBlocks = computed({
  get: () => sections.value[activeSection.value]!.blocks,
  set: (blocks: BuffEffectBlock[]) => {
    if (activeSection.value === 0) form.value.twoPieceBlocks = blocks
    else form.value.fourPieceBuffs.effectBlocks = blocks
  },
})

function cloneSelfTeamBuffs(buffs: AgentMindscapeRankBuffs): AgentMindscapeRankBuffs {
  if (buffs.effectBlocks?.length) {
    return packFromBlocks(
      buffs.effectBlocks.map((block) => ({
        ...block,
        effects: block.effects.map((effect) => ({
          ...effect,
          convert: effect.convert ? { ...effect.convert } : undefined,
          elementFilter: Array.isArray(effect.elementFilter)
            ? [...effect.elementFilter]
            : effect.elementFilter,
        })),
      })),
    )
  }
  return packFromEffects(
    (buffs.effects ?? []).map((effect) => ({
      ...effect,
      convert: effect.convert ? { ...effect.convert } : undefined,
      elementFilter: Array.isArray(effect.elementFilter)
        ? [...effect.elementFilter]
        : effect.elementFilter,
    })),
  )
}

function loadForm(doc: DriveDiscBuffDoc) {
  const twoPieceBlocks = doc.twoPieceEffectBlocks?.length
    ? normalizeBuffEffectBlocks(doc.twoPieceEffectBlocks)
    : wrapEffectsAsBlocks(
        doc.twoPieceEffects?.length
          ? doc.twoPieceEffects
          : flatModsToEffects(doc.twoPieceMods, 'self'),
      )
  form.value = {
    id: doc.id,
    name: doc.name,
    twoPieceNote: doc.twoPieceNote,
    fourPieceNote: doc.fourPieceNote,
    twoPieceBlocks,
    fourPieceBuffs: cloneSelfTeamBuffs(doc.fourPieceBuffs),
  }
  if (!activeBlocks.value.length) {
    activeSection.value = !twoPieceBlocks.length && form.value.fourPieceBuffs.effectBlocks?.length ? 1 : 0
  }
  void nextTick(() => {
    avatarFieldRef.value?.setAvatarImage(doc.avatar_image)
  })
}

function resetForm() {
  activeSection.value = 0
  form.value = {
    id: '',
    name: '',
    twoPieceNote: '',
    fourPieceNote: '',
    twoPieceBlocks: [],
    fourPieceBuffs: createEmptySelfTeamBuffs(),
  }
  selectedId.value = ''
  avatarFieldRef.value?.clearAvatarImage()
}

function selectItem(id: string) {
  error.value = ''
  message.value = ''
  selectedId.value = id
  const doc = driveDiscs.value.find((item) => item.id === id)
  if (doc) loadForm(doc)
}

function createNew() {
  error.value = ''
  message.value = ''
  resetForm()
  infoOpen.value = true
}

async function saveItem() {
  message.value = ''
  error.value = ''

  const id = form.value.id.trim()
  const name = form.value.name.trim()
  if (!id || !name) {
    error.value = 'ID 与名称为必填项'
    return
  }

  const isEditing = Boolean(selectedId.value)

  saving.value = true
  try {
    const previousAvatar =
      driveDiscs.value.find((item) => item.id === selectedId.value)?.avatar_image ?? null
    const avatar_image =
      (await avatarFieldRef.value?.resolveAvatarImageOnSave(id, previousAvatar)) ?? null
    const twoPieceBlocks = normalizeBuffEffectBlocks(form.value.twoPieceBlocks)
    const twoPieceEffects = flattenEffectBlocks(twoPieceBlocks)
    let twoPieceMods = createEmptyBuffStatModifiers()
    for (const effect of twoPieceEffects) {
      const amount = Number(effect.value ?? effect.valuePerStack) || 0
      if (amount) twoPieceMods = addStat(twoPieceMods, effect.stat, amount)
    }
    const doc: DriveDiscBuffDoc & { clearAvatar?: boolean } = {
      id,
      name,
      avatar_image,
      clearAvatar: Boolean(avatarFieldRef.value?.clearedByUser),
      twoPieceNote: form.value.twoPieceNote.trim(),
      fourPieceNote: form.value.fourPieceNote.trim(),
      twoPieceEffectBlocks: twoPieceBlocks,
      twoPieceEffects,
      twoPieceMods,
      fourPieceBuffs: packFromBlocks(form.value.fourPieceBuffs.effectBlocks ?? []),
    }

    await store.upsertDriveDisc(doc, selectedId.value || null)
    selectedId.value = id
    markSaved()
    message.value = isEditing ? `已保存驱动盘「${name}」` : `已新增驱动盘「${name}」`
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function removeItem() {
  const id = selectedId.value
  if (!id || removingId.value || saving.value) return
  const current = driveDiscs.value.find((item) => item.id === selectedId.value)
  if (!current) return

  removingId.value = id
  try {
    await store.deleteDriveDisc(id)
    if (selectedId.value !== id) return
    const next = driveDiscs.value[0]
    if (next) {
      selectItem(next.id)
    } else {
      resetForm()
    }
    message.value = `已删除驱动盘「${current.name}」`
  } catch (err) {
    error.value = `删除「${id}」失败` + (err instanceof Error ? ' · ' + err.message : '')
  } finally {
    removingId.value = ''
  }
}

watch(
  driveDiscs,
  (list) => {
    // 其他页面刷新资料库时，保留还在编辑或提交的副本。
    if (removingId.value || saveState.value !== 'clean') return
    if (!list.length) {
      resetForm()
      return
    }
    if (!selectedId.value || !list.some((item) => item.id === selectedId.value)) {
      selectItem(list[0]!.id)
    }
  },
  { immediate: true },
)

const infoOpen = ref(false)
</script>

<template>
  <AdminBuffWorkspace
    subject="驱动盘" :tabs="[]"
    description="从效果目录中选择 2 件套或 4 件套的增益。2 件套固定作用于自身，4 件套可选择作用目标。两套增益与注释一起保存。"
    :items="driveDiscs"
    :name="form.name" :selected-id="selectedId" :draft-id="form.id" :saving="saving" :removing-id="removingId" :error="error" :message="message"
    @select="selectItem" @create="createNew"
    :save-state="saveState" :save="saveItem" @remove="removeItem"
  >
    <template #sections>
      <button type="button" aria-haspopup="dialog" :disabled="!!removingId && removingId === selectedId" :class="{ modified: changed('name') || changed('id') || changed('twoPieceNote') || changed('fourPieceNote') || avatarChanged }"
        @click="infoOpen = true">套装资料与注释</button>
    </template>
    <template #ranks><span class="rank-context disc-context">2 件套与 4 件套一起保存</span></template>
    <template #default="{ duplicateId }">
      <AdminBuffEffectEditor :key="selectedId" v-model="activeBlocks" single-detail
        :sections="sections" @switch-section="activeSection = $event"
        :default-first-block-name="sections[activeSection]!.label"
        :save-state="saveState" :lock-apply-target="activeSection === 0 ? 'self' : null"
        :allow-teammates-target="activeSection === 1"
        :hint="activeSection === 0
          ? '局外生命%/局外攻击% 仅参与词条计算；其余增益在词条模式下计入局外面板。'
          : '当前计算槽位取自身增益，队友槽位取队友增益。'" />
      <AdminWorkDialog :open="infoOpen" :title="selectedId ? '套装资料与注释' : '新增驱动盘'" class="disc-info" @close="infoOpen = false">
        <section class="admin-doc">
          <div id="admin-drive-disc-basic" class="editor-anchor">
            <div class="field-row">
              <label class="field">
                <span class="field-label">ID *</span>
                <input v-model="form.id" type="text" class="field-input" :aria-invalid="duplicateId" placeholder="如 woodpecker" />
              </label>
              <label class="field">
                <span class="field-label">名称 *</span>
                <input v-model="form.name" type="text" class="field-input" placeholder="驱动盘名称" />
              </label>
            </div>
          </div>

          <div id="admin-drive-disc-avatar" class="editor-anchor">
            <AdminCalculatorAvatarField ref="avatarFieldRef" kind="drive_disc" />
          </div>

          <label class="field note-field">
            <span class="field-label">2 件套注释</span>
            <textarea
              v-model="form.twoPieceNote"
              class="field-textarea"
              rows="2"
              placeholder="佩戴该套装 2 件套时显示"
            />
          </label>
          <label class="field note-field">
            <span class="field-label">4 件套注释</span>
            <textarea
              v-model="form.fourPieceNote"
              class="field-textarea"
              rows="2"
              placeholder="佩戴该套装 4 件套时显示"
            />
          </label>
        </section>
        <footer>
          <span v-if="duplicateId" role="alert">ID 已被占用，请修改</span>
          <span v-else>与套装增益一起保存</span>
          <button type="button" class="primary-btn" @click="infoOpen = false">完成</button>
        </footer>
      </AdminWorkDialog>
    </template>
  </AdminBuffWorkspace>
</template>
