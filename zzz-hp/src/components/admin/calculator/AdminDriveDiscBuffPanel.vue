<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import AdminBuffEffectEditor from '@/components/admin/calculator/AdminBuffEffectEditor.vue'
import AdminCalculatorAvatarField from '@/components/admin/calculator/AdminCalculatorAvatarField.vue'
import { useAdminBuffFormState } from '@/components/admin/calculator/useAdminBuffFormState'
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
const avatarFieldRef = ref<InstanceType<typeof AdminCalculatorAvatarField> | null>(null)

const form = ref({
  id: '',
  name: '',
  twoPieceNote: '',
  fourPieceNote: '',
  twoPieceBlocks: [] as BuffEffectBlock[],
  fourPieceBuffs: createEmptySelfTeamBuffs(),
})
const { saveState, markSaved } = useAdminBuffFormState(form, saving)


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
  void nextTick(() => {
    avatarFieldRef.value?.setAvatarImage(doc.avatar_image)
  })
}

function resetForm() {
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
  selectedId.value = id
  const doc = driveDiscs.value.find((item) => item.id === id)
  if (doc) loadForm(doc)
}

function createNew() {
  resetForm()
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
  if (!isEditing && driveDiscs.value.some((item) => item.id === id)) {
    error.value = '该 ID 已存在'
    return
  }
  if (isEditing && selectedId.value !== id && driveDiscs.value.some((item) => item.id === id)) {
    error.value = '新 ID 已被其他驱动盘占用'
    return
  }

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

    if (isEditing && selectedId.value !== id) {
      await store.deleteDriveDisc(selectedId.value)
    }

    await store.upsertDriveDisc(doc)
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
  if (!selectedId.value) return
  const current = driveDiscs.value.find((item) => item.id === selectedId.value)
  if (!current) return

  try {
    await store.deleteDriveDisc(selectedId.value)
    message.value = `已删除驱动盘「${current.name}」`
    const next = driveDiscs.value[0]
    if (next) {
      selectItem(next.id)
    } else {
      resetForm()
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  }
}

watch(
  driveDiscs,
  (list) => {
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

const section = ref('2 件套')
</script>

<template>
  <AdminBuffWorkspace
    v-model="section" subject="驱动盘" :tabs="['2 件套', '4 件套', '套装注释', '基础资料']"
    description="佩戴 4 件套时会同时显示 2 件与 4 件的注释。4 件套按自身与队友分开配置。"
    :items="driveDiscs"
    :name="form.name" :selected-id="selectedId" :saving="saving" :error="error" :message="message"
    @select="selectItem" @create="createNew"
    @save="saveItem" @remove="removeItem"
  >
    <AdminBuffEffectEditor single-detail :save-state="saveState" v-show="section === '2 件套'" v-model="form.twoPieceBlocks" lock-apply-target="self"
      hint="局外生命%/局外攻击% 仅参与词条计算；其余增益在词条模式下计入局外面板。" />
    <AdminBuffEffectEditor single-detail :save-state="saveState" v-show="section === '4 件套'" v-model="form.fourPieceBuffs.effectBlocks"
      allow-teammates-target hint="当前计算槽位取自身增益，队友槽位取队友增益。" />
    <section v-show="section === '套装注释'" class="admin-doc">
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
    <section v-show="section === '基础资料'" class="admin-doc">
      <div id="admin-drive-disc-basic" class="editor-anchor">
        <div class="field-row">
          <label class="field">
            <span class="field-label">ID *</span>
            <input v-model="form.id" type="text" class="field-input" placeholder="如 woodpecker" />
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
    </section>
  </AdminBuffWorkspace>
</template>
