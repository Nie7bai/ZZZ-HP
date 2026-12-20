<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import AdminBuffEffectEditor from '@/components/admin/calculator/AdminBuffEffectEditor.vue'
import { useAdminBuffFormState } from '@/components/admin/calculator/useAdminBuffFormState'
import AdminBuffWorkspace from './AdminBuffWorkspace.vue'
import AdminCalculatorAvatarField from '@/components/admin/calculator/AdminCalculatorAvatarField.vue'
import AdminNumericStatFieldGrid from '@/components/admin/calculator/AdminNumericStatFieldGrid.vue'
import { isStaleWriteError } from '@/api/calculatorBuffs'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type { AgentBasePanel, AgentBuffDoc, AgentMindscapeRankBuffs, SupportStatNeed } from '@/types/calculator'
import { packFromBlocks, packFromEffects } from '@/utils/buffEffect'
import {
  AGENT_BASE_PANEL_FIELDS,
  AGENT_ELEMENTS,
  AGENT_MINDSCAPE_RANKS,
  AGENT_ROLES,
  createEmptyAgentBasePanel,
  createEmptyMindscapeBuffs,
  createEmptyMindscapeNotes,
  createEmptySelfTeamBuffs,
  defaultAnomalyMultByElement,
  defaultDisorderStats,
  defaultTurbulenceStats,
  normalizeMindscapeNotes,
  SUPPORT_STAT_OPTIONS,
} from '@/utils/calculatorUi'

const store = useCalculatorBuffStore()
const { agents } = storeToRefs(store)

const selectedId = ref('')
const message = ref('')
const error = ref('')
const saving = ref(false)
const removingId = ref('')
const refreshing = ref(false)
/** 本次保存被并发保护拦下（库里这行已变）：提示刷新，而不是假装保存成功 */
const staleConflict = ref(false)
/** 加载表单时该行库里的 updated_at：保存时作为乐观锁基准发给后端 */
const formUpdatedAt = ref<string | undefined>(undefined)
const activeMindscapeRank = ref(0)
const avatarFieldRef = ref<InstanceType<typeof AdminCalculatorAvatarField> | null>(null)

const form = ref({
  id: '',
  name: '',
  profession: '',
  element: '',
  note: '',
  basePanel: createEmptyAgentBasePanel(),
  supportNeeds: [] as SupportStatNeed[],
  mindscapeForm: createEmptyMindscapeBuffs(),
  mindscapeNotes: createEmptyMindscapeNotes(),
})
const { saveState, markSaved, changed, avatarChanged, captureDraft } = useAdminBuffFormState(form, saving, avatarFieldRef)

/** 工具条「当前编辑 ▾」下拉里的角色条目（搜索/职业筛选在 AdminBuffOwnerSwitcher 里） */
const ownerItems = computed(() =>
  agents.value.map((agent) => ({
    id: agent.id,
    name: agent.name,
    avatar_image: agent.avatar_image,
    meta: [agent.profession, agent.element].filter(Boolean).join(' · ') || undefined,
    profession: agent.profession,
  })),
)

const activeMindscapeForm = computed(() => form.value.mindscapeForm[activeMindscapeRank.value]!)
const activeMindscapeNote = computed({
  get: () => form.value.mindscapeNotes[activeMindscapeRank.value] ?? '',
  set: (value: string) => {
    form.value.mindscapeNotes[activeMindscapeRank.value] = value
  },
})

function loadMindscapeForm(mindscapeBuffs: AgentBuffDoc['mindscapeBuffs']) {
  return AGENT_MINDSCAPE_RANKS.map((_, index) => {
    const rank = mindscapeBuffs[index] ?? createEmptySelfTeamBuffs()
    if (rank.effectBlocks?.length) {
      return packFromBlocks(
        rank.effectBlocks.map((block) => ({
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
      (rank.effects ?? []).map((effect) => ({
        ...effect,
        convert: effect.convert ? { ...effect.convert } : undefined,
        elementFilter: Array.isArray(effect.elementFilter)
          ? [...effect.elementFilter]
          : effect.elementFilter,
      })),
    )
  })
}

function loadForm(agent: AgentBuffDoc) {
  form.value = {
    id: agent.id,
    name: agent.name,
    profession: agent.profession,
    element: agent.element,
    note: agent.note ?? '',
    basePanel: { ...agent.basePanel },
    supportNeeds: [...agent.supportNeeds],
    mindscapeForm: loadMindscapeForm(agent.mindscapeBuffs),
    mindscapeNotes: normalizeMindscapeNotes(agent.mindscapeNotes),
  }
  // 记住这份副本是「哪一版」：保存时据此判断库里有没有被别的东西改过
  formUpdatedAt.value = agent.updatedAt
  void nextTick(() => {
    avatarFieldRef.value?.setAvatarImage(agent.avatar_image)
  })
}

function resetForm() {
  form.value = {
    id: '',
    name: '',
    profession: '',
    element: '',
    note: '',
    basePanel: createEmptyAgentBasePanel(),
    supportNeeds: [],
    mindscapeForm: createEmptyMindscapeBuffs(),
    mindscapeNotes: createEmptyMindscapeNotes(),
  }
  formUpdatedAt.value = undefined
  activeMindscapeRank.value = 0
  selectedId.value = ''
  avatarFieldRef.value?.clearAvatarImage()
}

function selectAgent(id: string) {
  error.value = ''
  message.value = ''
  staleConflict.value = false
  selectedId.value = id
  const agent = agents.value.find((item) => item.id === id)
  if (agent) loadForm(agent)
}

function createNew() {
  error.value = ''
  message.value = ''
  staleConflict.value = false
  resetForm()
}

function toggleSupportNeed(stat: SupportStatNeed) {
  const index = form.value.supportNeeds.indexOf(stat)
  if (index >= 0) {
    form.value.supportNeeds.splice(index, 1)
    return
  }
  form.value.supportNeeds.push(stat)
}

function onElementChange() {
  form.value.basePanel.attributeAnomalyMult = defaultAnomalyMultByElement(form.value.element)
  const agentKey = `${form.value.id} ${form.value.name}`
  const disorder = defaultDisorderStats(form.value.element, agentKey)
  const turbulence = defaultTurbulenceStats(form.value.element, agentKey)
  form.value.basePanel.disorderBaseMult = disorder.disorderBaseMult
  form.value.basePanel.anomalyDuration = disorder.anomalyDuration
  form.value.basePanel.disorderCompMult = disorder.disorderCompMult
  form.value.basePanel.turbulenceBaseMult = turbulence.turbulenceBaseMult
  form.value.basePanel.turbulenceCompMult = turbulence.turbulenceCompMult
}

function buildMindscapeBuffs(): AgentMindscapeRankBuffs[] {
  return form.value.mindscapeForm.map((rank) =>
    packFromBlocks(rank.effectBlocks ?? []),
  )
}

async function saveAgent() {
  message.value = ''
  error.value = ''
  staleConflict.value = false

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
      agents.value.find((item) => item.id === selectedId.value)?.avatar_image ?? null
    const avatar_image =
      (await avatarFieldRef.value?.resolveAvatarImageOnSave(id, previousAvatar)) ?? null
    const doc: AgentBuffDoc & { clearAvatar?: boolean } = {
      id,
      name,
      profession: form.value.profession.trim(),
      element: form.value.element.trim(),
      supportNeeds: [...form.value.supportNeeds],
      avatar_image,
      clearAvatar: Boolean(avatarFieldRef.value?.clearedByUser),
      note: form.value.note.trim(),
      basePanel: { ...form.value.basePanel } as AgentBasePanel,
      mindscapeNotes: form.value.mindscapeNotes.map((item) => item.trim()),
      mindscapeBuffs: buildMindscapeBuffs(),
      // 乐观锁基准：这份表单是从哪一版加载的（新建时为空，后端不校验）
      ...(formUpdatedAt.value ? { updatedAt: formUpdatedAt.value } : {}),
    }

    const saved = await store.upsertAgent(doc, selectedId.value || null)
    selectedId.value = id
    markSaved()
    formUpdatedAt.value = saved.updatedAt
    message.value = isEditing ? `已保存角色「${name}」` : `已新增角色「${name}」`
  } catch (err) {
    if (isStaleWriteError(err)) {
      // 并发保护命中：库里的行已经被别的东西改过，本次整份覆盖被拒绝。
      // 千万不要提示「保存成功」，也不要假装本地已是最新。
      error.value = '这条数据已被其它操作更新，本次保存已取消。请刷新后重试。'
      staleConflict.value = true
      message.value = ''
      return
    }
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

/**
 * 强制重新拉取（loadAll(true) 绕开缓存）→ 用最新数据重填表单。
 * 这是「刷新」入口的唯一实现：面板顶部按钮和并发提示里的按钮都走这里。
 */
async function refreshFromServer() {
  if (refreshing.value || saving.value || removingId.value) return
  const current = form.value
  const unchanged = captureDraft()
  const targetId = selectedId.value || current.id
  refreshing.value = true
  try {
    await store.loadAll(true)
    if (form.value !== current) return
    if (!unchanged()) {
      message.value = '已刷新列表，保留了刷新期间的输入，当前改动仍需保存'
      return
    }
    const latest = targetId ? agents.value.find((item) => item.id === targetId) : agents.value[0]
    error.value = ''
    staleConflict.value = false
    if (latest) {
      selectedId.value = latest.id
      loadForm(latest)
      message.value = `已刷新角色「${latest.name}」的最新数据`
      return
    }
    if (targetId) {
      // 这行已经在库里被删掉了，表单里留着也没有可写回的目标
      resetForm()
      message.value = ''
      error.value = '这条数据已在库里被删除，无法继续编辑。'
      return
    }
    message.value = '已刷新'
  } catch (err) {
    if (form.value === current) error.value = err instanceof Error ? err.message : '刷新失败'
  } finally {
    refreshing.value = false
  }
}

async function removeAgent() {
  const id = selectedId.value
  if (!id || removingId.value || saving.value || refreshing.value) return
  const current = agents.value.find((item) => item.id === selectedId.value)
  if (!current) return

  removingId.value = id
  try {
    await store.deleteAgent(id)
    if (selectedId.value !== id) return
    const next = agents.value[0]
    if (next) {
      selectAgent(next.id)
    } else {
      resetForm()
    }
    message.value = `已删除角色「${current.name}」`
  } catch (err) {
    error.value = `删除「${id}」失败` + (err instanceof Error ? ' · ' + err.message : '')
  } finally {
    removingId.value = ''
  }
}

watch(
  agents,
  (list) => {
    // 其他页面刷新资料库时，保留还在编辑或提交的副本。
    if (removingId.value || refreshing.value || saveState.value !== 'clean') return
    if (!list.length) {
      resetForm()
      return
    }
    if (!selectedId.value || !list.some((item) => item.id === selectedId.value)) {
      selectAgent(list[0]!.id)
    }
  },
  { immediate: true },
)

const section = ref('影画增益')
</script>

<template>
  <AdminBuffWorkspace
    v-model="section" subject="角色" :tabs="['影画增益', '影画注释', '基础资料', '基础面板']"
    description="主副定位在计算时选择。基础资料包含职业、属性、头像、注释和辅助需求。"
    :items="ownerItems" :role-options="AGENT_ROLES"
    :name="form.name" :selected-id="selectedId" :draft-id="form.id" :saving="saving" :removing-id="removingId" :refreshing="refreshing" :error="error" :message="message"
    @select="selectAgent" @create="createNew"
    :changed-tabs="[
      changed('mindscapeForm') ? '影画增益' : '', changed('mindscapeNotes') ? '影画注释' : '',
      changed('basePanel') ? '基础面板' : '',
      changed('id') || changed('name') || changed('profession') || changed('element') || changed('note') || changed('supportNeeds') || avatarChanged ? '基础资料' : '',
    ]"
    :save-state="saveState" :save="saveAgent" @remove="removeAgent"
  >
    <template #actions="{ guard }">
      <button
        type="button"
        class="secondary-btn"
        :disabled="refreshing || saving || !!removingId"
        title="从数据库强制重新拉取（丢弃表单里未保存的改动）"
        @click="guard('刷新数据', refreshFromServer)"
      >
        {{ refreshing ? '刷新中...' : '刷新数据' }}
      </button>
    </template>
    <template #feedback="{ guard }">
      <button v-if="error && staleConflict" type="button" class="secondary-btn" :disabled="refreshing || saving || !!removingId" @click="guard('刷新数据', refreshFromServer)">
        {{ refreshing ? '刷新中...' : '刷新' }}
      </button>
    </template>
    <template v-if="section.startsWith('影画')" #ranks>
      <button v-for="rank in AGENT_MINDSCAPE_RANKS" :key="rank"
        type="button" :class="{ modified: changed('mindscapeForm', rank) || changed('mindscapeNotes', rank) }"
        :aria-pressed="activeMindscapeRank === rank" @click="activeMindscapeRank = rank">{{ rank }}影</button>
    </template>
    <AdminBuffEffectEditor single-detail :save-state="saveState"
      v-show="section === '影画增益'"
      :key="`agent-mindscape-${activeMindscapeRank}`"
      v-model="activeMindscapeForm.effectBlocks"
      :agent-id="form.id || undefined"
      owner-kind="agent"
    />
    <section v-show="section === '影画注释'" class="admin-doc">
      <header class="mindscape-header">
        <h3>{{ activeMindscapeRank }} 影 · 注释</h3>
        <p>该影画阶的机制说明、触发条件等。</p>
      </header>
      <label class="field note-field">
        <span class="field-label">{{ activeMindscapeRank }} 影注释</span>
        <textarea
          v-model="activeMindscapeNote"
          class="field-textarea"
          rows="8"
          placeholder="该影画阶的机制说明、触发条件等"
        />
      </label>
    </section>
    <section v-show="section === '基础资料'" class="admin-doc">
      <div id="admin-agent-basic" class="editor-anchor">
      <div class="field-row">
        <label class="field">
          <span class="field-label">ID *</span>
          <input v-model="form.id" type="text" class="field-input" placeholder="如 anby" />
        </label>
        <label class="field">
          <span class="field-label">名称 *</span>
          <input v-model="form.name" type="text" class="field-input" placeholder="角色名称" />
        </label>
      </div>

      <div class="field-row">
        <label class="field">
          <span class="field-label">职业</span>
          <select v-model="form.profession" class="field-input">
            <option value="">请选择职业</option>
            <option v-for="profession in AGENT_ROLES" :key="profession" :value="profession">
              {{ profession }}
            </option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">属性</span>
          <select v-model="form.element" class="field-input" @change="onElementChange">
            <option value="">请选择属性</option>
            <option v-for="element in AGENT_ELEMENTS" :key="element" :value="element">
              {{ element }}
            </option>
          </select>
        </label>
      </div>
      </div>

      <div id="admin-agent-support" class="editor-anchor support-needs">
        <p class="field-label">辅助需求属性</p>
        <p class="support-hint">记录该角色作为辅助入队时需要堆叠的属性，与它是不是当前计算槽位无关。</p>
        <div class="checkbox-grid">
          <label
            v-for="option in SUPPORT_STAT_OPTIONS"
            :key="option.id"
            class="checkbox-item"
          >
            <input
              type="checkbox"
              :checked="form.supportNeeds.includes(option.id)"
              @change="toggleSupportNeed(option.id)"
            />
            <span>{{ option.label }}</span>
          </label>
        </div>
      </div>

      <label id="admin-agent-note" class="field note-field editor-anchor">
        <span class="field-label">角色注释</span>
        <textarea
          v-model="form.note"
          class="field-textarea"
          rows="3"
          placeholder="角色通用说明，将在队伍槽位与查阅页显示"
        />
      </label>

      <div id="admin-agent-avatar" class="editor-anchor">
        <AdminCalculatorAvatarField ref="avatarFieldRef" kind="agent" />
      </div>
    </section>
    <section v-show="section === '基础面板'" id="admin-agent-base-panel" class="admin-doc">
      <header class="mindscape-header">
        <h3>基础面板</h3>
        <p>基础属性用于配装计算。SP 能量回复增益只影响 SP。RP、EP 仅记录和展示，不参与增益或转模。空白表示未知，填 0 表示确定为零。</p>
      </header>
      <AdminNumericStatFieldGrid v-model="form.basePanel" :fields="AGENT_BASE_PANEL_FIELDS" />
    </section>
  </AdminBuffWorkspace>
</template>
