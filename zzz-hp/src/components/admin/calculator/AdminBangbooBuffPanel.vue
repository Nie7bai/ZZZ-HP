<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import AdminBuffEffectEditor from '@/components/admin/calculator/AdminBuffEffectEditor.vue'
import AdminCalculatorAvatarField from '@/components/admin/calculator/AdminCalculatorAvatarField.vue'
import { useAdminBuffFormState } from '@/components/admin/calculator/useAdminBuffFormState'
import AdminBuffWorkspace from './AdminBuffWorkspace.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type {
  AgentMindscapeRankBuffs,
  BangbooBuffDoc,
  BuffEffect,
  BuffEffectBlock,
} from '@/types/calculator'
import {
  addStat,
  flatModsToEffects,
  flattenEffectBlocks,
  normalizeBuffEffectBlocks,
  packFromBlocks,
  packFromEffects,
} from '@/utils/buffEffect'
import {
  ensureRefinementFirstBlockName,
} from '@/utils/buffEffectBlockHelpers'
import {
  createEmptyBuffStatModifiers,
  createEmptySelfTeamBuffs,
  createEmptyWengineRefinementBuffs,
  REFINEMENT_RANKS,
} from '@/utils/calculatorUi'

const store = useCalculatorBuffStore()
const { bangboos } = storeToRefs(store)

const selectedId = ref('')
const message = ref('')
const error = ref('')
const saving = ref(false)
const activeRefinementRank = ref(1)
const avatarFieldRef = ref<InstanceType<typeof AdminCalculatorAvatarField> | null>(null)

const form = ref({
  id: '',
  name: '',
  fixedBuffs: createEmptySelfTeamBuffs(),
  refinementForm: createEmptyWengineRefinementBuffs(),
})
const { saveState, markSaved, changed, avatarChanged } = useAdminBuffFormState(form, saving, avatarFieldRef)


/** 与音擎一致：当前精炼阶的整包增益（含 effectBlocks） */
const activeRefinementForm = computed(
  () => form.value.refinementForm[activeRefinementRank.value - 1]!,
)

function forceTeamEffects(effects: BuffEffect[]): BuffEffect[] {
  return effects.map((effect) => ({
    ...effect,
    applyTarget: 'team' as const,
    convert: effect.convert ? { ...effect.convert } : undefined,
    elementFilter: Array.isArray(effect.elementFilter)
      ? [...effect.elementFilter]
      : effect.elementFilter,
  }))
}

function forceTeamBlocks(blocks: BuffEffectBlock[]): BuffEffectBlock[] {
  return normalizeBuffEffectBlocks(blocks).map((block) => ({
    ...block,
    note: typeof block.note === 'string' ? block.note : '',
    effects: forceTeamEffects(block.effects ?? []),
  }))
}

function blocksToPack(blocks: BuffEffectBlock[], rank?: number): AgentMindscapeRankBuffs {
  const normalized = forceTeamBlocks(blocks)
  const named =
    typeof rank === 'number' ? ensureRefinementFirstBlockName(normalized, rank) : normalized
  return packFromBlocks(named)
}

function loadFixedBuffs(doc: BangbooBuffDoc): AgentMindscapeRankBuffs {
  if (doc.effectBlocks?.length) {
    return blocksToPack(doc.effectBlocks)
  }
  if (doc.effects?.length) {
    return packFromEffects(forceTeamEffects(doc.effects))
  }
  return packFromEffects(forceTeamEffects(flatModsToEffects(doc.fixedMods, 'team')))
}

function loadRefinementForm(doc: BangbooBuffDoc): AgentMindscapeRankBuffs[] {
  return REFINEMENT_RANKS.map((_, index) => {
    const rank = index + 1
    const storedBlocks = doc.refinementEffectBlocks?.[index]
    if (storedBlocks?.length) {
      return blocksToPack(storedBlocks, rank)
    }
    const storedEffects = doc.refinementEffects?.[index]
    if (storedEffects?.length) {
      const packed = packFromEffects(forceTeamEffects(storedEffects))
      packed.effectBlocks = ensureRefinementFirstBlockName(packed.effectBlocks ?? [], rank)
      return packed
    }
    const mods = doc.refinementMods[index] ?? createEmptyBuffStatModifiers()
    const packed = packFromEffects(forceTeamEffects(flatModsToEffects(mods, 'team')))
    packed.effectBlocks = ensureRefinementFirstBlockName(packed.effectBlocks ?? [], rank)
    return packed
  })
}

function loadForm(doc: BangbooBuffDoc) {
  form.value = {
    id: doc.id,
    name: doc.name,
    fixedBuffs: loadFixedBuffs(doc),
    refinementForm: loadRefinementForm(doc),
  }
  void nextTick(() => {
    avatarFieldRef.value?.setAvatarImage(doc.avatar_image)
  })
}

function resetForm() {
  form.value = {
    id: '',
    name: '',
    fixedBuffs: createEmptySelfTeamBuffs(),
    refinementForm: createEmptyWengineRefinementBuffs(),
  }
  activeRefinementRank.value = 1
  selectedId.value = ''
  avatarFieldRef.value?.clearAvatarImage()
}

function selectItem(id: string) {
  error.value = ''
  message.value = ''
  selectedId.value = id
  const doc = bangboos.value.find((item) => item.id === id)
  if (doc) loadForm(doc)
}

function createNew() {
  error.value = ''
  message.value = ''
  resetForm()
}

function effectsToMods(list: BuffEffect[]) {
  let mods = createEmptyBuffStatModifiers()
  for (const effect of list) {
    const amount = Number(effect.value ?? effect.valuePerStack) || 0
    // addStat 同时处理内置键与 `custom:<key>` 自定义乘区键
    if (amount) mods = addStat(mods, effect.stat, amount)
  }
  return mods
}

/** 与音擎 buildRefinementBuffs 一致：按块打包，保留自定义名称与注释 */
function buildRefinementPacks() {
  return form.value.refinementForm.map((rank, index) =>
    packFromBlocks(
      ensureRefinementFirstBlockName(forceTeamBlocks(rank.effectBlocks ?? []), index + 1),
    ),
  )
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
  if (!isEditing && bangboos.value.some((item) => item.id === id)) {
    error.value = '该 ID 已存在'
    return
  }
  if (isEditing && selectedId.value !== id && bangboos.value.some((item) => item.id === id)) {
    error.value = '新 ID 已被其他邦布占用'
    return
  }

  saving.value = true
  try {
    const previousAvatar =
      bangboos.value.find((item) => item.id === selectedId.value)?.avatar_image ?? null
    // 在第一次异步等待前确定本次提交的内容，避免混入等待期间的新输入。
    const clearAvatar = Boolean(avatarFieldRef.value?.clearedByUser)
    const fixedPack = packFromBlocks(forceTeamBlocks(form.value.fixedBuffs.effectBlocks ?? []))
    const refinementPacks = buildRefinementPacks()
    const effectBlocks = fixedPack.effectBlocks
    const effects = flattenEffectBlocks(effectBlocks)
    const refinementEffectBlocks = refinementPacks.map((pack) => pack.effectBlocks ?? [])
    const refinementEffects = refinementPacks.map((pack) =>
      flattenEffectBlocks(pack.effectBlocks ?? []),
    )

    const doc: BangbooBuffDoc & { clearAvatar?: boolean } = {
      id,
      name,
      avatar_image: (await avatarFieldRef.value?.resolveAvatarImageOnSave(id, previousAvatar)) ?? null,
      clearAvatar,
      effectBlocks,
      effects,
      refinementEffectBlocks,
      refinementEffects,
      fixedMods: effectsToMods(effects),
      refinementMods: refinementEffects.map((list) => effectsToMods(list)),
    }

    await store.upsertBangboo(doc, isEditing && selectedId.value !== id ? selectedId.value : undefined)
    selectedId.value = id
    if (!markSaved()) {
      message.value = '已保存提交时的内容，后续改动仍需保存'
      return
    }
    const saved = bangboos.value.find((item) => item.id === id)
    if (saved) loadForm(saved)
    message.value = isEditing ? `已保存邦布「${name}」` : `已新增邦布「${name}」`
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function removeItem() {
  if (!selectedId.value) return
  try {
    await store.deleteBangboo(selectedId.value)
    message.value = '已删除'
    resetForm()
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  }
}


watch(
  bangboos,
  (list) => {
    // 其他页面刷新资料库时，保留还在编辑或提交的副本。
    if (saveState.value !== 'clean') return
    if (!selectedId.value && list[0]) selectItem(list[0].id)
  },
  { immediate: true },
)

const section = ref('固定增益')
</script>

<template>
  <AdminBuffWorkspace
    v-model="section" subject="邦布" :tabs="['固定增益', '精炼增益', '基础资料']"
    description="邦布增益默认作用于全队，包含当前计算槽位。精炼效果块可修改名称和注释。"
    :items="bangboos"
    :name="form.name" :selected-id="selectedId" :draft-id="form.id" :saving="saving" :error="error" :message="message"
    @select="selectItem" @create="createNew"
    :changed-tabs="[
      changed('fixedBuffs') ? '固定增益' : '', changed('refinementForm') ? '精炼增益' : '',
      changed('id') || changed('name') || avatarChanged ? '基础资料' : '',
    ]"
    :save-state="saveState" :save="saveItem" @remove="removeItem"
  >
    <template v-if="section === '精炼增益'" #ranks>
      <button v-for="rank in REFINEMENT_RANKS" :key="rank" type="button"
        :class="{ modified: changed('refinementForm', rank - 1) }" :aria-pressed="activeRefinementRank === rank" @click="activeRefinementRank = rank">精{{ rank }}</button>
    </template>
    <AdminBuffEffectEditor single-detail :save-state="saveState" v-show="section === '固定增益'" v-model="form.fixedBuffs.effectBlocks" lock-apply-target="team" />
    <AdminBuffEffectEditor single-detail :save-state="saveState" v-show="section === '精炼增益'"
      :key="`bangboo-refinement-${activeRefinementRank}`"
      v-model="activeRefinementForm.effectBlocks"
      lock-apply-target="team"
      :default-first-block-name="`精${activeRefinementRank}`"
    />
    <section v-show="section === '基础资料'" class="admin-doc">
      <div class="field-row">
        <label class="field">
          <span class="field-label">ID *</span>
          <input v-model="form.id" class="field-input" />
        </label>
        <label class="field">
          <span class="field-label">名称 *</span>
          <input v-model="form.name" class="field-input" />
        </label>
      </div>
      <div id="admin-bangboo-avatar" class="editor-anchor">
        <AdminCalculatorAvatarField ref="avatarFieldRef" kind="bangboo" />
      </div>
    </section>
  </AdminBuffWorkspace>
</template>
