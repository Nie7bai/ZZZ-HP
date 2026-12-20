<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import AdminBuffEffectEditor from '@/components/admin/calculator/AdminBuffEffectEditor.vue'
import AdminBuffWorkspace from './AdminBuffWorkspace.vue'
import AdminCalculatorAvatarField from '@/components/admin/calculator/AdminCalculatorAvatarField.vue'
import AdminRememberedNumberField from '@/components/admin/calculator/AdminRememberedNumberField.vue'
import AdminWengineAdvancedStatsGrid from '@/components/admin/calculator/AdminWengineAdvancedStatsGrid.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type { AgentMindscapeRankBuffs, WengineBuffDoc } from '@/types/calculator'
import { packFromBlocks, packFromEffects } from '@/utils/buffEffect'
import {
  ensureRefinementFirstBlockName,
} from '@/utils/buffEffectBlockHelpers'
import {
  rememberWengineStatValue,
  WENGINE_BASE_ATK_FIELD_KEY,
  WENGINE_BASE_DEF_FIELD_KEY,
  wengineAdvancedStatFieldKey,
} from '@/utils/wengineStatSuggestions'
import {
  AGENT_ROLES,
  createEmptySelfTeamBuffs,
  createEmptyWengineRefinementBuffs,
  normalizeWengineAdvancedStats,
  REFINEMENT_RANKS,
  WENGINE_ADVANCED_STAT_FIELDS,
  WENGINE_RARITIES,
} from '@/utils/calculatorUi'

const store = useCalculatorBuffStore()
const { wengines } = storeToRefs(store)

const selectedId = ref('')
const message = ref('')
const error = ref('')
const saving = ref(false)
const suggestionRefreshToken = ref(0)
const activeRefinementRank = ref(1)
/** 工作区视图：固定增益，或精炼 1..5 */
const activeBuffView = ref<'fixed' | number>('fixed')
const avatarFieldRef = ref<InstanceType<typeof AdminCalculatorAvatarField> | null>(null)

function selectBuffView(view: 'fixed' | number) {
  if (view === 'fixed') {
    activeBuffView.value = 'fixed'
    return
  }
  activeRefinementRank.value = Number(view)
  activeBuffView.value = Number(view)
}

const form = ref({
  id: '',
  name: '',
  profession: '',
  rarity: 'A' as WengineBuffDoc['rarity'],
  note: '',
  baseAtk: 0,
  baseDef: 0,
  advancedStats: normalizeWengineAdvancedStats({}),
  fixedBuffs: createEmptySelfTeamBuffs(),
  refinementForm: createEmptyWengineRefinementBuffs(),
})

/** 工具条「当前编辑 ▾」下拉里的音擎条目（搜索/职业筛选在 AdminBuffOwnerSwitcher 里） */
const ownerItems = computed(() =>
  wengines.value.map((item) => ({
    id: item.id,
    name: item.name,
    avatar_image: item.avatar_image,
    meta: [item.rarity ? `${item.rarity} 级` : '', item.profession || '未分类']
      .filter(Boolean)
      .join(' · '),
    profession: item.profession,
  })),
)

const activeRefinementForm = computed(
  () => form.value.refinementForm[activeRefinementRank.value - 1]!,
)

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

function loadRefinementForm(refinementBuffs: WengineBuffDoc['refinementBuffs']) {
  return REFINEMENT_RANKS.map((_, index) => {
    const packed = cloneSelfTeamBuffs(refinementBuffs[index] ?? createEmptySelfTeamBuffs())
    packed.effectBlocks = ensureRefinementFirstBlockName(packed.effectBlocks ?? [], index + 1)
    return packed
  })
}

function loadForm(doc: WengineBuffDoc) {
  form.value = {
    id: doc.id,
    name: doc.name,
    profession: doc.profession ?? '',
    rarity: doc.rarity,
    note: doc.note ?? '',
    baseAtk: doc.baseAtk,
    baseDef: doc.baseDef ?? 0,
    advancedStats: normalizeWengineAdvancedStats(doc.advancedStats),
    fixedBuffs: cloneSelfTeamBuffs(doc.fixedBuffs),
    refinementForm: loadRefinementForm(doc.refinementBuffs),
  }
  activeRefinementRank.value = 1
  void nextTick(() => {
    avatarFieldRef.value?.setAvatarImage(doc.avatar_image)
    // 切音擎 = 载入已保存的数据，工具条回到「无改动」
    fixedEditorRef.value?.markSaved?.()
    refinementEditorRef.value?.markSaved?.()
  })
}

function resetForm() {
  form.value = {
    id: '',
    name: '',
    profession: '',
    rarity: 'A',
    note: '',
    baseAtk: 0,
    baseDef: 0,
    advancedStats: normalizeWengineAdvancedStats({}),
    fixedBuffs: createEmptySelfTeamBuffs(),
    refinementForm: createEmptyWengineRefinementBuffs(),
  }
  activeRefinementRank.value = 1
  selectedId.value = ''
  avatarFieldRef.value?.clearAvatarImage()
  void nextTick(() => {
    fixedEditorRef.value?.markSaved?.()
    refinementEditorRef.value?.markSaved?.()
  })
}

function selectItem(id: string) {
  selectedId.value = id
  const doc = wengines.value.find((item) => item.id === id)
  if (doc) loadForm(doc)
}

function createNew() {
  resetForm()
}

function buildRefinementBuffs() {
  return form.value.refinementForm.map((rank, index) =>
    packFromBlocks(
      ensureRefinementFirstBlockName(rank.effectBlocks ?? [], index + 1),
    ),
  )
}

function copyRefinementFrom(sourceRank: number) {
  const source = form.value.refinementForm[sourceRank - 1]
  const target = form.value.refinementForm[activeRefinementRank.value - 1]
  if (!source || !target) return
  // 深拷贝，避免精2~精5与精1共享同一批 effect 对象
  target.effectBlocks = cloneSelfTeamBuffs(source).effectBlocks
  message.value = `已把精${sourceRank}的配置复制到精${activeRefinementRank.value}，请修改数值`
  error.value = ''
}


function rememberWenginePanelStats() {
  rememberWengineStatValue(WENGINE_BASE_ATK_FIELD_KEY, form.value.baseAtk)
  rememberWengineStatValue(WENGINE_BASE_DEF_FIELD_KEY, form.value.baseDef)
  for (const field of WENGINE_ADVANCED_STAT_FIELDS) {
    rememberWengineStatValue(
      wengineAdvancedStatFieldKey(field.key),
      form.value.advancedStats[field.key],
    )
  }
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
  if (!isEditing && wengines.value.some((item) => item.id === id)) {
    error.value = '该 ID 已存在'
    return
  }
  if (isEditing && selectedId.value !== id && wengines.value.some((item) => item.id === id)) {
    error.value = '新 ID 已被其他音擎占用'
    return
  }

  saving.value = true
  try {
    const previousAvatar =
      wengines.value.find((item) => item.id === selectedId.value)?.avatar_image ?? null
    const avatar_image =
      (await avatarFieldRef.value?.resolveAvatarImageOnSave(id, previousAvatar)) ?? null
    const doc: WengineBuffDoc & { clearAvatar?: boolean } = {
      id,
      name,
      profession: form.value.profession,
      rarity: form.value.rarity,
      note: form.value.note.trim(),
      avatar_image,
      clearAvatar: Boolean(avatarFieldRef.value?.clearedByUser),
      baseAtk: Number(form.value.baseAtk) || 0,
      baseDef: Number(form.value.baseDef) || 0,
      advancedStats: normalizeWengineAdvancedStats(form.value.advancedStats),
      fixedBuffs: packFromBlocks(form.value.fixedBuffs.effectBlocks ?? []),
      refinementBuffs: buildRefinementBuffs(),
    }

    if (isEditing && selectedId.value !== id) {
      await store.deleteWengine(selectedId.value)
    }

    await store.upsertWengine(doc)
    selectedId.value = id
    fixedEditorRef.value?.markSaved?.()
    refinementEditorRef.value?.markSaved?.()
    rememberWenginePanelStats()
    suggestionRefreshToken.value += 1
    message.value = isEditing ? `已保存音擎「${name}」` : `已新增音擎「${name}」`
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function removeItem() {
  if (!selectedId.value) return
  const current = wengines.value.find((item) => item.id === selectedId.value)
  if (!current) return
  if (!window.confirm(`确定删除音擎「${current.name}」吗？`)) return

  try {
    await store.deleteWengine(selectedId.value)
    message.value = `已删除音擎「${current.name}」`
    const next = wengines.value[0]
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
  wengines,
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

const fixedEditorRef = ref<{ markSaved?: () => void } | null>(null)
const refinementEditorRef = ref<{ markSaved?: () => void } | null>(null)

const section = ref('音擎增益')
</script>

<template>
  <AdminBuffWorkspace
    v-model="section" subject="音擎" :tabs="['音擎增益', '基础资料', '基础属性']"
    description="固定增益和精炼增益分开编辑。保存会同时提交基础资料、属性和各档增益。"
    :items="ownerItems" :role-options="AGENT_ROLES"
    :name="form.name" :selected-id="selectedId" :saving="saving" :error="error" :message="message"
    @select="selectItem" @create="createNew"
    @save="saveItem" @remove="removeItem"
  >
    <template v-if="section === '音擎增益'" #ranks>
      <button type="button" :aria-pressed="activeBuffView === 'fixed'" @click="selectBuffView('fixed')">固定</button>
      <button v-for="rank in REFINEMENT_RANKS" :key="rank" type="button"
        :aria-pressed="activeBuffView === rank" @click="selectBuffView(rank)">精{{ rank }}</button>
    </template>
    <template #extra>
      <button v-if="section === '音擎增益'" type="button" class="secondary-btn copy-refinement"
        :disabled="activeBuffView === 'fixed' || activeRefinementRank <= 1"
        title="用精 1 的增益替换当前档，再调整数值" @click="copyRefinementFrom(1)">从精1复制</button>
    </template>
    <AdminBuffEffectEditor
      v-show="section === '音擎增益' && activeBuffView === 'fixed'"
      ref="fixedEditorRef" v-model="form.fixedBuffs.effectBlocks"
      owner-kind="wengine" :save-state="saving ? 'saving' : undefined"
    />
    <AdminBuffEffectEditor
      v-show="section === '音擎增益' && activeBuffView !== 'fixed'"
      :key="`wengine-refinement-${activeRefinementRank}`"
      ref="refinementEditorRef" v-model="activeRefinementForm.effectBlocks"
      :default-first-block-name="`精${activeRefinementRank}`"
      owner-kind="wengine" :save-state="saving ? 'saving' : undefined"
    />
    <section v-show="section === '基础资料'" class="admin-doc">
      <div id="admin-wengine-basic" class="editor-anchor">
      <div class="field-row">
        <label class="field">
          <span class="field-label">ID *</span>
          <input v-model="form.id" type="text" class="field-input" placeholder="如 s-resonance" />
        </label>
        <label class="field">
          <span class="field-label">名称 *</span>
          <input v-model="form.name" type="text" class="field-input" placeholder="音擎名称" />
        </label>
      </div>

      <div class="field-row">
        <label class="field">
          <span class="field-label">职业</span>
          <select v-model="form.profession" class="field-input">
            <option value="">未分类</option>
            <option v-for="role in AGENT_ROLES" :key="role" :value="role">
              {{ role }}
            </option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">稀有度</span>
          <select v-model="form.rarity" class="field-input">
            <option v-for="rarity in WENGINE_RARITIES" :key="rarity" :value="rarity">
              {{ rarity }}
            </option>
          </select>
        </label>
      </div>
      </div>

      <div id="admin-wengine-note" class="editor-anchor">
        <label class="field note-field">
          <span class="field-label">音擎注释</span>
          <textarea
            v-model="form.note"
            class="field-textarea"
            rows="3"
            placeholder="佩戴该音擎时在伤害计算页显示此注释"
          />
        </label>
      </div>

      <div id="admin-wengine-avatar" class="editor-anchor">
        <AdminCalculatorAvatarField ref="avatarFieldRef" kind="wengine" />
      </div>
    </section>
    <section v-show="section === '基础属性'" id="admin-wengine-base-stats" class="admin-doc">
      <header class="mindscape-header">
        <h3>基础属性</h3>
        <p>音擎局外基础攻击与高级属性，暂不纳入当前伤害计算；保存后数值会记入本机历史，可从下拉快速选用。</p>
      </header>
      <AdminRememberedNumberField
        v-model="form.baseAtk"
        :field-key="WENGINE_BASE_ATK_FIELD_KEY"
        label="基础攻击力"
        :refresh-token="suggestionRefreshToken"
      />
      <AdminRememberedNumberField
        v-model="form.baseDef"
        :field-key="WENGINE_BASE_DEF_FIELD_KEY"
        label="基础防御力"
        :refresh-token="suggestionRefreshToken"
      />
      <p class="hint">锋御音擎的基础属性为防御力，填在此处；其余职业填基础攻击力。</p>
      <p class="mods-section-title">高级属性</p>
      <AdminWengineAdvancedStatsGrid
        v-model="form.advancedStats"
        :fields="WENGINE_ADVANCED_STAT_FIELDS"
        :refresh-token="suggestionRefreshToken"
      />
    </section>
  </AdminBuffWorkspace>
</template>
