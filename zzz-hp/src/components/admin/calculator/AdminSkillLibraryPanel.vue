<script setup lang="ts">
import type { SkillParameters } from '@/types/calculator'
import { parameterSignature } from '@shared/skillParameters.js'
import { defaultDirectSkillType } from '@shared/skillDefinition.js'
import { computed, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import SkillIntrinsicMultipliersFields from '@/components/calculator/SkillIntrinsicMultipliersFields.vue'
import SkillDefinitionForm from '@/components/calculator/SkillDefinitionForm.vue'
import AgentFuzzySelect from '@/components/admin/calculator/AgentFuzzySelect.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { useMaskClose } from '@/composables/useMaskClose'
import type {
  Skill,
  SkillCloneRelationMode,
  SkillCreationSource,
  SkillDamageType,
  SkillGroup,
  SkillGroupMember,
  SkillIntrinsicMultipliers,
  SkillMultiplierMode,
  SkillMultiplierTalentLevelKey,
  SkillTypeId,
} from '@/types/calculator'
import { DAMAGE_EVENT_KIND_OPTIONS } from '@/utils/damageEvent'
import { PUBLIC_ANOMALY_ELEMENTS } from '@/utils/publicAnomalySkills'
import { skillNeedsDualAgents } from '@/utils/resolvedHit'

import { isCustomSkillGroup, sortSkillGroupMembers } from '@/utils/skillGroup'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'
import { SKILL_MULTIPLIER_MODE_LABELS, skillEventMultiplierSource } from '@/utils/skillMultiplierDisplay'
import { SKILL_TALENT_LEVEL_KEYS, SKILL_TALENT_LEVEL_LABELS } from '@/utils/skillTalentLevels'
import {
  computeSkillGrowthBaseMultPercent,
  isSkillCloneSource,
  normalizeSkillIntrinsicMultipliers as normalizeIntrinsicMultipliers,
  normalizeSkillMultiplierDefinition,
  resolveSkillMultiplierSettings,
  resolveSkillTalentLevelKey,
  supportsSkillGrowth,
} from '@shared/skillDefinition.js'

const store = useCalculatorBuffStore()
const { agents, presetSkills, localArchiveStatus, localArchiveError } = storeToRefs(store)
const presetSkillGroups = computed(() =>
  store.skillGroups.filter((item) => !isCustomSkillGroup(item)),
)

onMounted(() => {
  // 管理端独立于计算页启动；自建目录尚未 ready 时接 P4A1 的统一初始化入口。
  if (store.localArchiveStatus === 'waiting') void store.initializeLocalArchive()
})

async function retryLocalArchive() {
  await store.retryLocalArchive()
}

const message = ref('')
const error = ref('')
const saving = ref(false)
const selectedId = ref('')
const filterAgentId = ref('')
const listQuery = ref('')
/** 招式库内子区：普通招式 / 技能组 */
const libraryTab = ref<'skills' | 'groups'>('skills')

const creationSourceLabels: Record<SkillCreationSource, string> = {
  nanoka: '取自 Nanoka',
  manual: '自建',
  clone: '克隆于招式',
}
const relationModeLabels: Record<SkillCloneRelationMode, string> = {
  none: '无',
  follow: '持续跟随',
  snapshot: '一次克隆',
}
const parameterRows = [
  ['失衡倍率', 'stunRatio', 'stunRatioGrowth'],
  ['SP 回复', 'spRecovery', 'spRecoveryGrowth'],
  ['RP 回复', 'rpRecovery', 'rpRecoveryGrowth'],
] as const
const parameterStatus = {
  manual: '手动修改',
  collected: '自动采集',
  multiple: '多组参数',
  missing: '参数不全',
  unmatched: '未匹配',
  changed: '保留原倍率',
}
const collectionIssues = {
  multiple: '存在多组参数，无法自动采集。保留原值。',
  missing: '来源缺少部分参数，已有值已保留。',
  unmatched: '未匹配到来源招式。',
  changed: '',
  collected: '',
  manual: '',
}
function createSkillForm(agentId = '') {
  return {
    id: '',
    agentId,
    name: '',
    damageType: defaultDirectSkillType(agents.value.find(agent => agent.id === agentId)?.profession) as SkillDamageType,
    skillTypes: [] as SkillTypeId[],
    intrinsicMultipliers: undefined as SkillIntrinsicMultipliers | undefined,
    baseMult: 0 as number | '',
    multiplierCorrectionPercent: 100 as number | '',
    isPolarDisorder: false,
    settlementMult: 0,
    element: '',
    ownerGroupId: '',
    note: '',
    multiplierMode: 'event' as SkillMultiplierMode,
    multiplierTalentLevelKey: '' as SkillMultiplierTalentLevelKey | '',
    firstLevelPercent: '' as number | '',
    levelGrowthPercent: '' as number | '',
    parameters: { stunRatio: null, stunRatioGrowth: null, spRecovery: null, spRecoveryGrowth: null,
      rpRecovery: null, rpRecoveryGrowth: null, status: 'manual' } as SkillParameters,
    nanokaProtected: false,
    storedDamagePercentage: undefined as number | undefined,
    storedDamagePercentageGrowth: undefined as number | undefined,
  }
}

const form = ref(createSkillForm())
const chosenCreationSource = ref<'manual' | 'nanoka' | ''>('')
const cloneDraftSource = ref<Skill | null>(null)
const draftRelationMode = ref<'' | 'follow' | 'snapshot'>('')
const selectedSkill = computed(() => presetSkills.value.find(item => item.id === selectedId.value))
const sourceId = computed(() => cloneDraftSource.value?.id ?? selectedSkill.value?.clonedFromSkillId)
const sourceSkill = computed(() => sourceId.value ? store.findSkill(sourceId.value) : null)
const relationMode = computed(() => cloneDraftSource.value
  ? draftRelationMode.value
  : selectedSkill.value?.cloneRelationMode ?? 'none')
const isFollowing = computed(() => relationMode.value === 'follow')
const followingDefinition = computed(() => {
  if (!isFollowing.value) return null
  return cloneDraftSource.value ? sourceSkill.value : store.findSkill(selectedId.value)
})
const canCloneSelected = computed(() => Boolean(selectedSkill.value?.definitionRevision)
  && isSkillCloneSource(selectedSkill.value))
const growthSupported = computed(() => supportsSkillGrowth(form.value.damageType))
function toStoredGrowthValue(percent: number | '', stored: number | undefined): number {
  if (stored != null && stored / 100 === percent) return stored
  return Number(percent) * 100
}
const growthParameters = computed(() => ({
  damagePercentage: toStoredGrowthValue(form.value.firstLevelPercent, form.value.storedDamagePercentage),
  damagePercentageGrowth: toStoredGrowthValue(form.value.levelGrowthPercent, form.value.storedDamagePercentageGrowth),
}))
const growthInputsValid = computed(() => Number.isFinite(form.value.firstLevelPercent)
  && Number.isFinite(form.value.levelGrowthPercent)
  && Number.isFinite(growthParameters.value.damagePercentage)
  && Number.isFinite(growthParameters.value.damagePercentageGrowth)
  && Boolean(form.value.multiplierTalentLevelKey))
const growthPreview = computed(() => {
  if (form.value.multiplierMode !== 'growth' || !growthInputsValid.value
    || (isFollowing.value && !followingDefinition.value)) return []
  const { damagePercentage, damagePercentageGrowth } = growthParameters.value
  return Array.from({ length: 16 }, (_, index) => {
    const level = index + 1
    const percent = computeSkillGrowthBaseMultPercent(damagePercentage, damagePercentageGrowth, level)
    return { level, percent }
  })
})

function creationSourceLabel(skill?: Skill) {
  return skill?.creationSource ? creationSourceLabels[skill.creationSource] : '待选择'
}

function relationStateLabel(skill: Skill) {
  const labels = {
    none: '无',
    following: '持续跟随',
    current: '来源未变化',
    changed: '已断开',
    missing: '源招式缺失',
  }
  return labels[store.skillRelationState(skill.id)]
}

function fillDefinition(item: Skill) {
  const settings = resolveSkillMultiplierSettings(item)
  Object.assign(form.value, {
    parameters: { ...(item.skillParameters ?? createSkillForm().parameters) },
    nanokaProtected: item.nanokaProtected === true,
    agentId: item.agentId,
    damageType: item.damageType,
    skillTypes: [...item.skillTypes],
    intrinsicMultipliers: normalizeIntrinsicMultipliers(item.intrinsicMultipliers),
    baseMult: item.baseMult,
    multiplierCorrectionPercent: item.multiplierCorrectionPercent ?? 100,
    isPolarDisorder: item.isPolarDisorder === true,
    settlementMult: item.settlementMult ?? 0,
    element: item.element ?? '',
    ownerGroupId: item.ownerGroupId ?? '',
    note: item.note ?? '',
    multiplierMode: settings.multiplierMode,
    multiplierTalentLevelKey: settings.multiplierTalentLevelKey ?? '',
    storedDamagePercentage: item.damagePercentage,
    storedDamagePercentageGrowth: item.damagePercentageGrowth,
    firstLevelPercent: Number.isFinite(item.damagePercentage) ? Number(item.damagePercentage) / 100 : '',
    levelGrowthPercent: Number.isFinite(item.damagePercentageGrowth)
      ? Number(item.damagePercentageGrowth) / 100
      : settings.multiplierMode === 'growth' ? 0 : '',
  })
}

watch(followingDefinition, (definition, previous) => {
  if (definition) fillDefinition(definition)
  else if (previous && cloneDraftSource.value && !isFollowing.value) fillDefinition(cloneDraftSource.value)
})

const groupForm = ref({
  id: '',
  agentId: '',
  name: '',
  note: '',
  members: [] as SkillGroupMember[],
})

const memberModalOpen = ref(false)
const memberLibraryQuery = ref('')
const privateSkillFormOpen = ref(false)
const privateSkillDraft = ref({
  name: '',
  damageType: 'normal' as SkillDamageType,
  skillTypes: ['basic'] as SkillTypeId[],
  intrinsicMultipliers: undefined as SkillIntrinsicMultipliers | undefined,
  baseMult: 0 as number | '',
  multiplierMode: 'event' as SkillMultiplierMode,
  multiplierCorrectionPercent: 100 as number | '',
  isPolarDisorder: false,
  settlementMult: 0,
  note: '',
})

// 遮罩点击关闭：只有「按下 + 松开都在遮罩上」才关，拖选文字出界松手不误关。
// 本组件有两个遮罩弹窗，各用一个独立实例，按下态不会互相串。
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => {
  memberModalOpen.value = false
})
const {
  onMaskPointerDown: onPrivateSkillFormMaskPointerDown,
  onMaskClick: onPrivateSkillFormMaskClick,
} = useMaskClose(() => {
  privateSkillFormOpen.value = false
})

const sortedList = computed(() => {
  const q = listQuery.value.trim().toLowerCase()
  return [...presetSkills.value]
    .filter((item) => !item.ownerGroupId)
    .filter((item) => {
      if (!filterAgentId.value) return true
      if (filterAgentId.value === '__common__') return !item.agentId
      return item.agentId === filterAgentId.value
    })
    .filter((item) => {
      if (!q) return true
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.note ?? '').toLowerCase().includes(q) ||
        damageTypeLabel(item.damageType).toLowerCase().includes(q)
      )
    })
    .sort(
      (a, b) =>
        a.agentId.localeCompare(b.agentId) ||
        a.damageType.localeCompare(b.damageType) ||
        a.name.localeCompare(b.name),
    )
})

const sortedGroups = computed(() => {
  const q = listQuery.value.trim().toLowerCase()
  return [...presetSkillGroups.value]
    .filter((item) => {
      if (!filterAgentId.value) return true
      if (filterAgentId.value === '__common__') return !item.agentId
      return item.agentId === filterAgentId.value
    })
    .filter((item) => {
      if (!q) return true
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.note ?? '').toLowerCase().includes(q)
      )
    })
    .sort(
      (a, b) =>
        a.agentId.localeCompare(b.agentId) ||
        a.name.localeCompare(b.name, 'zh') ||
        a.id.localeCompare(b.id),
    )
})

const groupMemberSkillIds = computed(
  () => new Set(groupForm.value.members.map((m) => m.skillId)),
)

const groupSelectableSkills = computed(() => {
  const agentId = groupForm.value.agentId
  const groupId = selectedId.value || groupForm.value.id || '__new__'
  let list = store.skillsSelectableForGroup(agentId, groupId)
  const q = memberLibraryQuery.value.trim().toLowerCase()
  if (q) {
    list = list.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.note ?? '').toLowerCase().includes(q) ||
        damageTypeLabel(item.damageType).toLowerCase().includes(q),
    )
  }
  return list.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
})

const memberSkillName = (skillId: string) => {
  return store.findSkillRecord(skillId)?.name ?? skillId
}

const memberSkillNote = (skillId: string) => {
  const record = store.findSkillRecord(skillId)
  if (record?.cloneRelationMode === 'follow' && store.skillRelationState(skillId) === 'missing') {
    return '源招式缺失，暂不可用'
  }
  return record?.note?.trim() ?? ''
}

function onDamageTypeUserChange(event: Event) {
  const next = (event.target as HTMLSelectElement).value as SkillDamageType
  form.value.damageType = next
  if (skillNeedsDualAgents(next)) form.value.skillTypes = []
  if (next === 'additionalDamage') {
    form.value.multiplierMode = 'fixed'
  } else if (!supportsSkillGrowth(next) && form.value.multiplierMode === 'growth') {
    form.value.multiplierMode = 'event'
  }
  if (next !== 'disorder') form.value.isPolarDisorder = false
  form.value.baseMult = 0
  form.value.settlementMult = 0
}

function onMultiplierModeChange() {
  if (form.value.multiplierMode === 'event') form.value.baseMult = 0
  if (form.value.multiplierMode === 'growth' && !form.value.multiplierTalentLevelKey) {
    form.value.multiplierTalentLevelKey = resolveSkillTalentLevelKey(form.value.skillTypes) ?? ''
  }
}

const finalMultiplierInput = computed(() =>
  form.value.damageType === 'disorder' || form.value.damageType === 'turbulence',
)

function agentName(id: string) {
  if (!id) return '公共'
  return agents.value.find((item) => item.id === id)?.name ?? id
}

function damageTypeLabel(id: string) {
  return DAMAGE_EVENT_KIND_OPTIONS.find((item) => item.id === id)?.label ?? id
}

function resetForm() {
  form.value = createSkillForm(filterAgentId.value === '__common__' ? '' : filterAgentId.value)
  cloneDraftSource.value = null
  chosenCreationSource.value = ''
  draftRelationMode.value = ''
  selectedId.value = ''
  message.value = ''
  error.value = ''
}

function resetGroupForm() {
  groupForm.value = {
    id: '',
    agentId: filterAgentId.value === '__common__' ? '' : filterAgentId.value,
    name: '',
    note: '',
    members: [],
  }
  selectedId.value = ''
  memberModalOpen.value = false
  memberLibraryQuery.value = ''
  message.value = ''
  error.value = ''
}

function parameterPayload(original?: Skill | null) {
  if (isFollowing.value) return {}
  const current = form.value.parameters
  if (parameterSignature(current) === parameterSignature(original?.skillParameters ?? createSkillForm().parameters)) {
    return {}
  }
  return { skillParameters: { ...current, status: 'manual' } as SkillParameters }
}

function selectItem(item: Skill) {
  resetForm()
  libraryTab.value = 'skills'
  selectedId.value = item.id
  form.value.id = item.id
  form.value.name = item.name
  fillDefinition(store.findSkill(item.id) ?? item)
}

function beginClone() {
  const source = selectedSkill.value
  if (!source || !canCloneSelected.value) return
  resetForm()
  cloneDraftSource.value = {
    ...source,
    skillTypes: [...source.skillTypes],
    intrinsicMultipliers: normalizeIntrinsicMultipliers(source.intrinsicMultipliers),
  }
  form.value.name = source.name + '（副本）'
  fillDefinition(source)
}

function cancelClone() {
  const original = sourceSkill.value
  if (original) selectItem(original)
  else resetForm()
}

function selectGroup(item: SkillGroup) {
  libraryTab.value = 'groups'
  selectedId.value = item.id
  groupForm.value = {
    id: item.id,
    agentId: item.agentId,
    name: item.name,
    note: item.note ?? '',
    members: sortSkillGroupMembers(item.members.map((m) => ({ ...m }))),
  }
}

function toggleSkillType(id: SkillTypeId) {
  const index = form.value.skillTypes.indexOf(id)
  if (index >= 0) form.value.skillTypes.splice(index, 1)
  else form.value.skillTypes.push(id)
}

function switchTab(tab: 'skills' | 'groups') {
  libraryTab.value = tab
  if (tab === 'skills') resetForm()
  else resetGroupForm()
}

function moveMember(index: number, delta: number) {
  const next = index + delta
  const list = groupForm.value.members
  if (next < 0 || next >= list.length) return
  const copy = [...list]
  const row = copy[index]
  if (!row) return
  copy.splice(index, 1)
  copy.splice(next, 0, row)
  groupForm.value.members = copy.map((item, i) => ({ ...item, order: i }))
}

function removeMember(index: number) {
  groupForm.value.members = groupForm.value.members
    .filter((_, i) => i !== index)
    .map((item, i) => ({ ...item, order: i }))
}

function addMemberSkill(skill: Skill) {
  if (!store.findSkill(skill.id)) return
  // 同一招式可多次加入；顺序决定结算展开顺序
  groupForm.value.members = [
    ...groupForm.value.members,
    {
      skillId: skill.id,
      order: groupForm.value.members.length,
      count: 1,
      includeInFlow: true,
    },
  ]
}

async function createPrivateSkillInGroup() {
  if (!groupForm.value.agentId) {
    error.value = '请先为技能组选择角色，再创建组内招式'
    return
  }
  if (!selectedId.value) {
    error.value = '请先保存技能组，再创建组内招式'
    return
  }
  privateSkillDraft.value = {
    name: '',
    damageType: defaultDirectSkillType(agents.value.find(agent => agent.id === groupForm.value.agentId)?.profession),
    skillTypes: ['basic'],
    intrinsicMultipliers: undefined,
    baseMult: 0,
    multiplierMode: 'event',
    multiplierCorrectionPercent: 100,
    isPolarDisorder: false,
    settlementMult: 0,
    note: '',
  }
  privateSkillFormOpen.value = true
}

async function savePrivateSkillInGroup() {
  const name = privateSkillDraft.value.name.trim()
  if (!name) {
    error.value = '请填写招式名称'
    return
  }
  if (!groupForm.value.agentId || !selectedId.value) return
  try {
    const draft = privateSkillDraft.value
    const anomaly = skillNeedsDualAgents(draft.damageType)
    const settings = normalizeSkillMultiplierDefinition({
      damageType: draft.damageType,
      baseMult: draft.baseMult === '' ? undefined : draft.baseMult,
      multiplierMode: draft.multiplierMode,
      multiplierCorrectionPercent: draft.multiplierCorrectionPercent === '' ? undefined : draft.multiplierCorrectionPercent,
      isPolarDisorder: draft.isPolarDisorder,
    })
    const saved = await store.upsertPresetSkillDoc({
      id: '',
      agentId: groupForm.value.agentId,
      name,
      source: 'preset',
      damageType: privateSkillDraft.value.damageType,
      skillTypes: anomaly ? [] : [...privateSkillDraft.value.skillTypes],
      intrinsicMultipliers: normalizeIntrinsicMultipliers(privateSkillDraft.value.intrinsicMultipliers),
      ...settings,
      multiplierCorrectionPercent: draft.multiplierCorrectionPercent === '' ? undefined : settings.multiplierCorrectionPercent,
      settlementMult: Number(privateSkillDraft.value.settlementMult) || 0,
      element: agents.value.find((a) => a.id === groupForm.value.agentId)?.element ?? '',
      ownerGroupId: selectedId.value,
      note: privateSkillDraft.value.note.trim() || undefined,
    })
    groupForm.value.members = [
      ...groupForm.value.members,
      {
        skillId: saved.id,
        order: groupForm.value.members.length,
        count: 1,
        includeInFlow: true,
      },
    ]
    privateSkillFormOpen.value = false
    message.value = `已创建组内招式「${saved.name}」`
  } catch (err) {
    error.value = err instanceof Error ? err.message : '创建组内招式失败'
  }
}

async function deletePrivateMemberSkill(skillId: string) {
  const skill = presetSkills.value.find((item) => item.id === skillId)
  if (!skill?.ownerGroupId || skill.ownerGroupId !== selectedId.value) return
  if (!window.confirm(`确认删除组内招式「${skill.name}」？定义会一并删除。`)) return
  try {
    await store.removePresetSkillDoc(skillId)
    groupForm.value.members = groupForm.value.members
      .filter((item) => item.skillId !== skillId)
      .map((item, i) => ({ ...item, order: i }))
    message.value = `已删除「${skill.name}」`
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  }
}

function memberIsPrivate(skillId: string) {
  const skill = presetSkills.value.find((item) => item.id === skillId)
  return Boolean(skill?.ownerGroupId && skill.ownerGroupId === selectedId.value)
}

async function saveItem() {
  message.value = ''
  error.value = ''
  const name = form.value.name.trim()
  if (!name) {
    error.value = '名称为必填项'
    return
  }
  const draft = cloneDraftSource.value
  const mode = draftRelationMode.value
  if (draft && !mode) {
    error.value = '请选择持续跟随或一次克隆'
    return
  }
  const growth = form.value.multiplierMode === 'growth'
  if (!isFollowing.value && growth && (!growthSupported.value || !growthInputsValid.value)) {
    error.value = '请核对伤害类型、技能等级类别、一级倍率和每级增量'
    return
  }
  saving.value = true
  try {
    const anomaly = skillNeedsDualAgents(form.value.damageType)
    const original = selectedSkill.value
    const { multiplierMode, multiplierCorrectionPercent, isPolarDisorder } = form.value
    const baseMult = multiplierMode === 'event'
      ? 0
      : form.value.baseMult === '' ? undefined : form.value.baseMult
    const settings = isFollowing.value ? null : normalizeSkillMultiplierDefinition({
      damageType: form.value.damageType,
      baseMult,
      multiplierMode,
      multiplierTalentLevelKey: growth ? form.value.multiplierTalentLevelKey || null : null,
      multiplierCorrectionPercent: multiplierCorrectionPercent === '' ? undefined : multiplierCorrectionPercent,
      isPolarDisorder,
      ...(growth ? growthParameters.value : {}),
    })
    const saved = await store.upsertPresetSkillDoc({
      id: selectedId.value || '',
      agentId: form.value.agentId,
      name,
      source: 'preset',
      damageType: form.value.damageType,
      skillTypes: anomaly ? [] : [...form.value.skillTypes],
      intrinsicMultipliers: form.value.intrinsicMultipliers,
      baseMult: baseMult ?? 0,
      settlementMult: Number(form.value.settlementMult) || 0,
      element: form.value.element,
      ownerGroupId: form.value.ownerGroupId || null,
      note: form.value.note.trim(),
      ...parameterPayload(original ?? draft),
      ...(!draft && (original?.creationSource === 'nanoka' || chosenCreationSource.value === 'nanoka')
        && form.value.nanokaProtected !== Boolean(original?.nanokaProtected)
        ? { nanokaProtected: form.value.nanokaProtected } : {}),
      ...(settings ? {
        ...settings,
        multiplierCorrectionPercent: multiplierCorrectionPercent === '' ? undefined : settings.multiplierCorrectionPercent,
      } : {}),
      ...(original?.creationSource == null && chosenCreationSource.value
        ? { creationSource: chosenCreationSource.value }
        : {}),
      ...(draft && mode ? {
        creationSource: 'clone',
        cloneRelationMode: mode,
        clonedFromSkillId: draft.id,
        cloneSourceRevision: mode === 'snapshot' ? draft.definitionRevision : null,
      } : {}),
    })
    selectItem(saved)
    message.value = draft ? '已创建克隆招式' : '已保存招式'
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function saveGroup() {
  message.value = ''
  error.value = ''
  const name = groupForm.value.name.trim()
  if (!name) {
    error.value = '技能组名称为必填项'
    return
  }
  saving.value = true
  try {
    const saved = await store.upsertPresetSkillGroupDoc({
      id: selectedId.value || '',
      agentId: groupForm.value.agentId,
      name,
      note: groupForm.value.note,
      members: sortSkillGroupMembers(
        groupForm.value.members.map((m, i) => ({
          ...m,
          order: i,
          count: Math.max(0, Number(m.count) || 0),
          includeInFlow: true,
        })),
      ),
    })
    selectedId.value = saved.id
    groupForm.value.id = saved.id
    groupForm.value.members = sortSkillGroupMembers(saved.members.map((m) => ({ ...m })))
    message.value = '已保存技能组'
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function removeItem() {
  if (!selectedId.value) return
  if (libraryTab.value === 'groups') {
    if (!window.confirm(`确认删除技能组「${groupForm.value.name || selectedId.value}」？组内私有招式也会删除。`))
      return
    try {
      // 管理端只维护预设；若误选到自建组，改走本机删除
      const existing = store.findSkillGroup(selectedId.value)
      if (existing && isCustomSkillGroup(existing)) {
        await store.removeCustomSkillGroupDoc(selectedId.value)
      } else {
        await store.removePresetSkillGroupDoc(selectedId.value)
      }
      resetGroupForm()
      message.value = '已删除技能组'
    } catch (err) {
      error.value = err instanceof Error ? err.message : '删除失败'
    }
    return
  }
  const dependents = presetSkills.value.filter(item => item.clonedFromSkillId === selectedId.value)
  const consequences = dependents.map(item => {
    const outcome = item.cloneRelationMode === 'follow' ? '暂不可用' : '可继续使用'
    return `${relationModeLabels[item.cloneRelationMode ?? 'none']}「${item.name}」将提示源招式缺失，${outcome}。`
  })
  const confirmation = [`确认删除招式「${form.value.name || selectedId.value}」？`, ...consequences].join('\n')
  if (!window.confirm(confirmation)) return
  try {
    await store.removePresetSkillDoc(selectedId.value)
    resetForm()
    message.value = '已删除'
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  }
}

async function saveCurrent() {
  if (libraryTab.value === 'groups') return saveGroup()
  return saveItem()
}

defineExpose({
  selectedId,
  saving,
  saveItem: saveCurrent,
  removeItem,
})
</script>

<template>
  <div class="editor-panel">
    <header class="panel-header admin-skill-head">
      <div class="admin-skill-head-row">
        <h1 class="panel-title">招式库</h1>
        <div class="tab-row" role="tablist" aria-label="招式库分区">
          <button
            type="button"
            class="tab-btn"
            :class="{ active: libraryTab === 'skills' }"
            @click="switchTab('skills')"
          >
            招式
          </button>
          <button
            type="button"
            class="tab-btn"
            :class="{ active: libraryTab === 'groups' }"
            @click="switchTab('groups')"
          >
            技能组
          </button>
        </div>
      </div>
      <div class="admin-skill-toolbar">
        <label class="field admin-skill-filter">
          <span class="field-label">角色</span>
          <AgentFuzzySelect v-model="filterAgentId" :agents="agents" empty-label="全部角色" />
        </label>
        <label class="field admin-skill-search">
          <span class="field-label">搜索</span>
          <input
            v-model="listQuery"
            class="field-input"
            type="search"
            :placeholder="libraryTab === 'skills' ? '招式名 / 备注 / ID' : '组名 / 备注 / ID'"
          />
        </label>
      </div>
    </header>

    <p v-if="localArchiveStatus === 'needs-confirmation'" class="form-error" role="alert">
      本机还有旧版招式 / 技能组存档，需先到
      <RouterLink to="/character-calculator">计算页</RouterLink>
      确认迁移后才能在这里管理自建数据。
    </p>
    <p v-else-if="localArchiveStatus === 'failed'" class="form-error" role="alert">
      本机招式 / 技能组存档读取失败：{{ localArchiveError }}
      <button type="button" class="secondary-btn" @click="retryLocalArchive">重试</button>
    </p>
    <p v-else-if="localArchiveStatus === 'checking'" class="field-hint">正在读取本机招式存档…</p>

    <div class="editor-layout">
      <aside class="item-list">
        <button
          v-if="libraryTab === 'skills'"
          type="button"
          class="secondary-btn"
          @click="resetForm"
        >
          + 新建招式
        </button>
        <button v-else type="button" class="secondary-btn" @click="resetGroupForm">
          + 新建技能组
        </button>
        <div class="list-scroll">
          <template v-if="libraryTab === 'skills'">
            <button
              v-for="item in sortedList"
              :key="item.id"
              type="button"
              class="list-item"
              :class="{ active: selectedId === item.id }"
              @click="selectItem(item)"
            >
              <span class="list-name">{{ item.name }}</span>
              <span v-if="item.nanokaProtected" class="protection-label">已保护</span>
              <span v-else-if="item.skillParameters && collectionIssues[item.skillParameters.status]" class="skill-relation-warning">{{ parameterStatus[item.skillParameters.status] }}</span>
              <span class="list-meta">
                {{ agentName(item.agentId) }} · {{ damageTypeLabel(item.damageType)
                }}{{ item.element ? ` · ${item.element}` : ''
                }}{{ item.note?.trim() ? ` · ${item.note.trim()}` : '' }}
              </span>
              <span class="skill-list-provenance">
                {{ creationSourceLabel(item) }} · {{ SKILL_MULTIPLIER_MODE_LABELS[resolveSkillMultiplierSettings(store.findSkill(item.id) ?? item).multiplierMode] }}
                <span :class="{ 'skill-relation-warning': relationStateLabel(item) === '源招式缺失' }">
                  · {{ relationStateLabel(item) }}
                </span>
              </span>
            </button>
            <p v-if="!sortedList.length" class="list-empty-hint">没有匹配的招式。</p>
          </template>
          <template v-else>
            <button
              v-for="item in sortedGroups"
              :key="item.id"
              type="button"
              class="list-item"
              :class="{ active: selectedId === item.id }"
              @click="selectGroup(item)"
            >
              <span class="list-name"
                ><span class="group-badge">组</span>{{ item.name }}</span
              >
              <span class="list-meta">
                {{ agentName(item.agentId) }} · {{ item.members.length }} 段
                {{ item.note?.trim() ? ` · ${item.note.trim()}` : '' }}
              </span>
            </button>
            <p v-if="!sortedGroups.length" class="list-empty-hint">没有匹配的技能组。</p>
          </template>
        </div>
      </aside>

      <form
        v-if="libraryTab === 'skills'"
        class="editor-form"
        @submit.prevent="saveItem"
      >
        <section class="mindscape-section">
          <header class="mindscape-header skill-editor-header">
            <h3>{{ cloneDraftSource ? '克隆招式' : selectedId ? '编辑招式' : '新建招式' }}</h3>
            <button v-if="canCloneSelected" type="button" class="secondary-btn" :disabled="saving" @click="beginClone">
              克隆为新招式
            </button>
          </header>
          <div class="skill-provenance">
            <label v-if="selectedSkill && selectedSkill.creationSource == null" class="field">
              <span class="field-label">创建来源</span>
              <select v-model="chosenCreationSource" class="field-input" aria-label="创建来源">
                <option value="">待选择</option>
                <option value="nanoka">取自 Nanoka</option>
                <option value="manual">自建</option>
              </select>
            </label>
            <div v-else class="skill-info">
              <span class="field-label">创建来源</span>
              <strong>{{ cloneDraftSource ? '克隆于招式' : selectedSkill ? creationSourceLabel(selectedSkill) : '自建' }}</strong>
            </div>
            <div v-if="!cloneDraftSource" class="skill-info">
              <span class="field-label">关联关系</span>
              <strong>{{ relationModeLabels[selectedSkill?.cloneRelationMode ?? 'none'] }}</strong>
            </div>
            <div v-if="!cloneDraftSource && (selectedSkill?.creationSource === 'nanoka' || chosenCreationSource === 'nanoka')" class="skill-info">
              <span class="field-label">参数状态</span>
              <strong>{{ selectedSkill?.skillParameters ? parameterStatus[selectedSkill.skillParameters.status] : '暂无记录' }}</strong>
            </div>
            <label v-if="!cloneDraftSource && (selectedSkill?.creationSource === 'nanoka' || chosenCreationSource === 'nanoka')" class="skill-info">
              <span class="field-label">采集保护</span>
              <span><input v-model="form.nanokaProtected" type="checkbox" aria-label="禁止 Nanoka 覆盖" /> 禁止 Nanoka 覆盖</span>
            </label>
            <div v-if="sourceId" class="skill-info skill-source-info">
              <span class="field-label">源招式</span>
              <strong v-if="sourceSkill || cloneDraftSource">{{ sourceSkill?.name ?? cloneDraftSource?.name }}</strong>
              <code>{{ sourceId }}</code>
            </div>
          </div>
          <p v-if="selectedSkill?.creationSource === 'nanoka'" class="field-hint">
            {{ form.nanokaProtected ? '保存后，网页和命令行采集都会跳过此招式。仍可手动编辑。' : '未开启保护。手动修改的倍率、失衡与回复参数也可被后续采集覆盖。' }}
          </p>
          <p v-if="selectedSkill?.clonedFromSkillId && (!sourceSkill || !isFollowing)" class="skill-relation-status" :class="{ 'skill-relation-warning': !sourceSkill }" role="status">
            {{ isFollowing && !sourceSkill ? '源招式缺失，暂不可用' : relationStateLabel(selectedSkill) }}
          </p>
          <fieldset v-if="cloneDraftSource" class="clone-mode">
            <legend class="field-label">关联关系</legend>
            <label class="clone-mode-option" :class="{ 'clone-mode-selected': draftRelationMode === 'follow' }">
              <input v-model="draftRelationMode" type="radio" name="clone-relation" value="follow" />
              <span><strong>持续跟随</strong><small>继承源招式当前的属性，只编辑副本名称。</small></span>
            </label>
            <label class="clone-mode-option" :class="{ 'clone-mode-selected': draftRelationMode === 'snapshot' }">
              <input v-model="draftRelationMode" type="radio" name="clone-relation" value="snapshot" />
              <span><strong>一次克隆</strong><small>复制当前属性，保存后的副本可独立编辑。</small></span>
            </label>
          </fieldset>
          <div class="field-row skill-name-row">
            <label class="field">
              <span class="field-label">招式名称 *</span>
              <input v-model="form.name" class="field-input" placeholder="显示名称" />
            </label>
            <label v-if="form.id" class="field">
              <span class="field-label">ID（自动）</span>
              <input :value="form.id" class="field-input" readonly />
            </label>
          </div>
          <fieldset v-if="!isFollowing || followingDefinition" class="skill-definition-fields" :disabled="isFollowing">
            <div class="field-row">
              <label class="field">
                <span class="field-label">角色</span>
                <AgentFuzzySelect v-model="form.agentId" :agents="agents" empty-label="公共招式" />
              </label>
              <label class="field">
                <span class="field-label">伤害类型 *</span>
                <select
                  :value="form.damageType"
                  class="field-input"
                  @change="onDamageTypeUserChange"
                >
                  <option v-for="opt in DAMAGE_EVENT_KIND_OPTIONS" :key="opt.id" :value="opt.id">
                    {{ opt.label }}
                  </option>
                </select>
              </label>
            </div>
            <div class="field-row">
              <label class="field">
                <span class="field-label">备注</span>
                <input
                  v-model="form.note"
                  class="field-input"
                  type="text"
                  maxlength="80"
                  placeholder="计算页行上悬停可见"
                />
              </label>
              <label class="field">
                <span class="field-label">元素</span>
                <select v-model="form.element" class="field-input">
                  <option value="">不限定</option>
                  <option v-for="el in PUBLIC_ANOMALY_ELEMENTS" :key="el" :value="el">
                    {{ el }}
                  </option>
                </select>
              </label>
            </div>
            <div v-if="!skillNeedsDualAgents(form.damageType)" class="type-checks">
              <span class="field-label">招式类型（可多选，可空）</span>
              <label v-for="opt in SKILL_TYPE_OPTIONS" :key="opt.id" class="check">
                <input
                  type="checkbox"
                  :checked="form.skillTypes.includes(opt.id)"
                  @change="toggleSkillType(opt.id)"
                />
                {{ opt.label }}
              </label>
            </div>
            <div class="field-row skill-multiplier-settings">
              <label class="field">
                <span class="field-label">倍率模式</span>
                <output v-if="form.damageType === 'additionalDamage'" class="field-input">{{ SKILL_MULTIPLIER_MODE_LABELS.fixed }}</output>
                <select v-else v-model="form.multiplierMode" class="field-input" @change="onMultiplierModeChange">
                  <option value="fixed">{{ SKILL_MULTIPLIER_MODE_LABELS.fixed }}</option>
                  <option v-if="growthSupported" value="growth">{{ SKILL_MULTIPLIER_MODE_LABELS.growth }}</option>
                  <option value="event">{{ SKILL_MULTIPLIER_MODE_LABELS.event }}</option>
                </select>
              </label>
              <label v-if="form.multiplierMode === 'fixed'" class="field">
                <span class="field-label">{{ finalMultiplierInput ? '最终倍率%' : '基础倍率%' }}</span>
                <input v-model.number="form.baseMult" class="field-input" type="number" step="any" />
              </label>
              <label v-else-if="form.multiplierMode === 'growth'" class="field">
                <span class="field-label">技能等级类别</span>
                <select v-model="form.multiplierTalentLevelKey" class="field-input">
                  <option value="">请选择</option>
                  <option v-for="key in SKILL_TALENT_LEVEL_KEYS" :key="key" :value="key">
                    {{ SKILL_TALENT_LEVEL_LABELS[key] }}
                  </option>
                </select>
              </label>
              <div v-else class="field">
                <span class="field-label">基础倍率</span>
                <output class="skill-event-source" aria-label="基础倍率取值">{{ skillEventMultiplierSource(form.damageType) }}</output>
              </div>
            </div>
            <div v-if="form.multiplierMode === 'growth'" class="field-row">
              <label class="field">
                <span class="field-label">一级倍率%</span>
                <input v-model.number="form.firstLevelPercent" type="number" step="any" class="field-input" />
              </label>
              <label class="field">
                <span class="field-label">每级增量（百分点）</span>
                <input v-model.number="form.levelGrowthPercent" type="number" step="any" class="field-input" />
              </label>
            </div>
            <section v-if="growthPreview.length" class="skill-growth-preview" aria-label="各等级基础倍率">
              <header>
                <h4>各等级基础倍率</h4>
                <span>Lv.12 · {{ form.firstLevelPercent }}% + {{ form.levelGrowthPercent }} 个百分点 × (12 − 1) = {{ growthPreview[11]?.percent }}%</span>
              </header>
              <ol class="skill-growth-levels">
                <li
                  v-for="{ level, percent } in growthPreview"
                  :key="level"
                  :class="{ 'growth-reference-level': level === 12 }"
                  :title="form.firstLevelPercent + '% + ' + form.levelGrowthPercent + ' 个百分点 × (' + level + ' − 1) = ' + percent + '%'"
                >
                  <span>Lv.{{ level }}</span>
                  <strong>{{ percent }}%</strong>
                </li>
              </ol>
              <p v-if="growthPreview.some(item => item.percent === 0)" class="skill-growth-zero-note">
                该等级的基础倍率是 0%，结算仍应用准备项的倍率加值和招式的倍率修正。
              </p>
            </section>
            <div class="field-row">
              <label class="field">
                <span class="field-label">倍率修正%</span>
                <input
                  v-model.number="form.multiplierCorrectionPercent"
                  class="field-input"
                  type="number"
                  step="any"
                  placeholder="100"
                />
              </label>
              <label v-if="form.damageType === 'disorder'" class="skill-polar-field">
                <input v-model="form.isPolarDisorder" type="checkbox" />
                <span class="field-label">极性紊乱</span>
              </label>
              <label v-if="(form.damageType === 'normal' || form.damageType === 'pierce')" class="field">
                <span class="field-label">决算倍率%</span>
                <input
                  v-model.number="form.settlementMult"
                  class="field-input"
                  type="number"
                  step="any"
                  placeholder="可不填"
                />
              </label>
            </div>
            <section class="parameter-panel">
              <strong>失衡与能量回复 · 原始值</strong>
              <p v-if="collectionIssues[form.parameters.status]" class="skill-relation-warning">
                {{ collectionIssues[form.parameters.status] }}
              </p>
              <small>按 Nanoka 原始单位保存，空白表示未知。暂不参与计算。</small>
              <div v-for="[label, base, growth] in parameterRows" :key="base" class="field-row">
                <label v-for="key in [base, growth]" :key="key" class="field">
                  <span class="field-label">{{ label }} · {{ key === base ? '一级值' : '每级增量' }}</span>
                  <input v-model.number="form.parameters[key]" class="field-input" type="number" step="any" placeholder="未知" />
                </label>
              </div>
            </section>
            <SkillIntrinsicMultipliersFields v-model="form.intrinsicMultipliers" />
</fieldset>
        </section>

        <p v-if="message" class="form-ok">{{ message }}</p>
        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
        <div class="form-actions">
          <button type="submit" class="primary-btn" :disabled="saving || Boolean(cloneDraftSource && !draftRelationMode)">
            {{ saving ? '保存中…' : cloneDraftSource ? '创建副本' : selectedId ? '保存修改' : '创建招式' }}
          </button>
          <button v-if="cloneDraftSource" type="button" class="secondary-btn" :disabled="saving" @click="cancelClone">
            取消克隆
          </button>
          <button v-else type="button" class="secondary-btn" :disabled="saving" @click="resetForm">
            清空表单
          </button>
          <button
            type="button"
            class="danger-btn"
            :disabled="!selectedId || saving"
            @click="removeItem"
          >
            删除
          </button>
        </div>
      </form>

      <form v-else class="editor-form" @submit.prevent="saveGroup">
        <section class="mindscape-section">
          <header class="mindscape-header">
            <h3>{{ selectedId ? '编辑技能组' : '新建技能组' }}</h3>
          </header>
          <div class="field-row">
            <label class="field">
              <span class="field-label">角色</span>
              <AgentFuzzySelect
                v-model="groupForm.agentId"
                :agents="agents"
                empty-label="公共组"
              />
            </label>
            <label class="field">
              <span class="field-label">组名称 *</span>
              <input v-model="groupForm.name" class="field-input" placeholder="如：血华誓·锻星" />
            </label>
          </div>
          <label class="field">
            <span class="field-label">备注</span>
            <input v-model="groupForm.note" class="field-input" placeholder="可选" />
          </label>
          <label v-if="groupForm.id" class="field">
            <span class="field-label">ID</span>
            <input :value="groupForm.id" class="field-input" readonly />
          </label>

          <div class="members-head">
            <h4>成员（{{ groupForm.members.length }}）</h4>
            <button type="button" class="secondary-btn" @click="memberModalOpen = true">
              编辑成员
            </button>
          </div>
          <ul v-if="groupForm.members.length" class="member-preview">
            <li v-for="(m, i) in groupForm.members" :key="`${m.order}-${m.skillId}`">
              <span class="member-preview-line">
                {{ i + 1 }}. {{ memberSkillName(m.skillId) }} · ×{{ m.count }}
              </span>
              <span v-if="memberSkillNote(m.skillId)" class="member-preview-note">
                {{ memberSkillNote(m.skillId) }}
              </span>
            </li>
          </ul>
          <p v-else class="field-hint">尚未添加成员。可点「编辑成员」引用招式或创建组内招式。</p>
        </section>

        <p v-if="message" class="form-ok">{{ message }}</p>
        <p v-if="error" class="form-error">{{ error }}</p>
        <div class="form-actions">
          <button type="submit" class="primary-btn" :disabled="saving">
            {{ saving ? '保存中…' : selectedId ? '保存技能组' : '创建技能组' }}
          </button>
          <button
            type="button"
            class="secondary-btn"
            :disabled="saving"
            @click="resetGroupForm"
          >
            清空表单
          </button>
          <button
            type="button"
            class="danger-btn"
            :disabled="!selectedId || saving"
            @click="removeItem"
          >
            删除
          </button>
        </div>
      </form>
    </div>

    <div
      v-if="memberModalOpen"
      class="modal-mask"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
    >
      <div class="modal-card member-picker" role="dialog" aria-label="编辑技能组成员">
        <header class="modal-head">
          <h3>编辑成员 · {{ groupForm.name || '未命名组' }}</h3>
          <div class="modal-head-actions">
            <button type="button" class="secondary-btn" @click="createPrivateSkillInGroup">
              组内新建
            </button>
            <button type="button" class="secondary-btn" @click="memberModalOpen = false">完成</button>
          </div>
        </header>
        <p class="member-picker-hint">
          仅可选管理端预设招式（不含计算页自建）。同一招式可多次加入；公共属性异常只显示本角色属性。右侧调次数与顺序。
        </p>
        <div class="member-picker-grid">
          <section class="member-col">
            <header class="member-col-head">
              <h4>普通招式</h4>
              <input
                v-model="memberLibraryQuery"
                class="field-input"
                type="search"
                placeholder="搜索招式名 / 备注"
              />
              <p class="member-col-desc">点加入进组；组内私有可直接删除。</p>
            </header>
            <ul class="member-card-list">
              <li v-for="sk in groupSelectableSkills" :key="sk.id" class="member-card">
                <div class="member-card-main">
                  <span class="member-card-name" :title="sk.name">{{ sk.name }}</span>
                  <span v-if="sk.note?.trim()" class="member-card-note" :title="sk.note.trim()">
                    {{ sk.note.trim() }}
                  </span>
                  <span class="member-card-meta">
                    {{ damageTypeLabel(sk.damageType)
                    }}{{ sk.ownerGroupId ? ' · 组内私有' : '' }}{{ sk.element ? ` · ${sk.element}` : '' }}
                  </span>
                </div>
                <div class="member-card-actions">
                  <button type="button" class="mini-btn" @click="addMemberSkill(sk)">
                    {{ groupMemberSkillIds.has(sk.id) ? '再加一条' : '加入' }}
                  </button>
                  <button
                    v-if="memberIsPrivate(sk.id)"
                    type="button"
                    class="mini-btn danger"
                    @click="deletePrivateMemberSkill(sk.id)"
                  >
                    删除
                  </button>
                </div>
              </li>
              <li v-if="!groupSelectableSkills.length" class="member-empty">
                {{
                  !groupForm.agentId
                    ? '请先为技能组选择角色。'
                    : memberLibraryQuery.trim()
                      ? '当前筛选没有可加入的招式。'
                      : '没有可加入的管理端招式。'
                }}
              </li>
            </ul>
          </section>

          <section class="member-col">
            <header class="member-col-head">
              <h4>技能组内（{{ groupForm.members.length }}）</h4>
              <p class="member-col-desc">组内顺序即结算展开顺序；同一招式可出现多段。</p>
            </header>
            <ul class="member-card-list">
              <li
                v-for="(m, index) in groupForm.members"
                :key="`${m.skillId}-${index}`"
                class="member-card member-card--in-group"
              >
                <div class="member-card-main">
                  <span class="member-card-name" :title="memberSkillName(m.skillId)">
                    {{ index + 1 }}. {{ memberSkillName(m.skillId) }}
                  </span>
                  <span
                    v-if="memberSkillNote(m.skillId)"
                    class="member-card-note"
                    :title="memberSkillNote(m.skillId)"
                  >
                    {{ memberSkillNote(m.skillId) }}
                  </span>
                  <label class="inline-field">
                    次数
                    <input
                      v-model.number="m.count"
                      class="field-input narrow"
                      type="number"
                      min="0"
                      step="1"
                    />
                  </label>
                </div>
                <div class="member-card-actions">
                  <button
                    type="button"
                    class="order-btn"
                    title="上移"
                    :disabled="index === 0"
                    @click="moveMember(index, -1)"
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    class="order-btn"
                    title="下移"
                    :disabled="index === groupForm.members.length - 1"
                    @click="moveMember(index, 1)"
                  >
                    ▼
                  </button>
                  <button type="button" class="mini-btn danger" @click="removeMember(index)">
                    移除
                  </button>
                  <button
                    v-if="memberIsPrivate(m.skillId)"
                    type="button"
                    class="mini-btn danger"
                    @click="deletePrivateMemberSkill(m.skillId)"
                  >
                    删除招式
                  </button>
                </div>
              </li>
              <li v-if="!groupForm.members.length" class="member-empty">还没有成员。从左侧加入。</li>
            </ul>
          </section>
        </div>
      </div>
    </div>

    <div
      v-if="privateSkillFormOpen"
      class="modal-mask"
      @pointerdown="onPrivateSkillFormMaskPointerDown"
      @click="onPrivateSkillFormMaskClick"
    >
      <div class="modal-card" role="dialog" aria-label="组内新建招式">
        <header class="modal-head">
          <h3>组内新建招式</h3>
          <button type="button" class="secondary-btn" @click="privateSkillFormOpen = false">
            取消
          </button>
        </header>
        <p class="member-picker-hint">与普通招式新建相同；保存后自动加入本组并标记为组内私有。</p>
        <div class="private-skill-body">
          <SkillDefinitionForm
            v-model="privateSkillDraft"
            appearance="light"
          />
        </div>
        <div class="private-skill-foot">
          <button type="button" class="primary-btn private-skill-save" @click="savePrivateSkillInGroup">
            保存并加入组
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped src="./adminCalculatorPanel.css"></style>
<style scoped>
.protection-label {
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--color-primary);
}
.parameter-panel {
  display: grid;
  gap: 0.65rem;
  margin: 0.75rem 0;
  padding: 0.9rem;
  border: 1px solid var(--color-border);
  border-radius: 0.65rem;
}
.parameter-panel p { margin: 0; }

.skill-event-source {
  display: grid;
  align-items: center;
  min-height: 2.4rem;
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--color-border);
  border-radius: 7px;
  background: var(--color-background-soft);
  color: var(--color-text);
  line-height: 1.4;
}
.skill-polar-field {
  display: flex;
  align-items: center;
  align-self: end;
  gap: 0.4rem;
  min-height: 2.4rem;
}
.skill-polar-field input {
  margin: 0;
}
.type-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.8rem;
  margin: 0.5rem 0 0.75rem;
}
.check {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.82rem;
}
.skill-editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
}
.skill-list-provenance {
  display: block;
  margin-top: 0.2rem;
  color: var(--color-text);
  overflow-wrap: anywhere;
  font-size: 0.76rem;
}
.skill-provenance {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.65rem 1.1rem;
  margin: 0.75rem 0;
  padding: 0.65rem 0.8rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-background);
}
.skill-provenance .field {
  margin: 0;
}
.skill-info {
  display: grid;
  gap: 0.16rem;
  min-width: 0;
  font-size: 0.88rem;
}
.skill-info code {
  color: var(--color-text);
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}
.skill-relation-status {
  margin: 0.05rem 0 0.75rem;
  color: var(--color-text);
  font-size: 0.86rem;
}
.skill-relation-warning {
  color: #a35c19;
}
.skill-definition-fields,
.clone-mode {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.clone-mode {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: 0.45rem;
  margin-bottom: 0.8rem;
}
.clone-mode-option {
  display: flex;
  align-items: flex-start;
  gap: 0.45rem;
  padding: 0.55rem 0.65rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  cursor: pointer;
}
.clone-mode-option input {
  accent-color: #008661;
}
.clone-mode-option small {
  display: block;
  margin-top: 0.15rem;
  color: var(--color-text);
  font-size: 0.78rem;
}
.clone-mode-selected {
  border-color: color-mix(in srgb, #00a474 60%, var(--color-border));
  background: color-mix(in srgb, #00a474 9%, var(--color-background));
}
.skill-definition-fields .field-row,
.skill-name-row {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.skill-growth-preview {
  margin: 0.75rem 0;
  padding: 0.65rem 0.75rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-background);
}
.skill-growth-preview header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.3rem 0.6rem;
}
.skill-growth-preview h4,
.skill-growth-zero-note {
  margin: 0;
  font-size: 0.86rem;
}
.skill-growth-preview header span,
.skill-growth-zero-note {
  color: var(--color-text);
  font-size: 0.8rem;
}
.skill-growth-levels {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6.1rem, 1fr));
  gap: 0.3rem;
  margin: 0.5rem 0;
  padding: 0;
  list-style: none;
}
.skill-growth-levels li {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.2rem;
  padding: 0.28rem 0.43rem;
  border: 1px solid var(--color-border);
  border-radius: 5px;
  background: var(--color-background-soft);
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
}
.skill-growth-levels .growth-reference-level {
  border-color: color-mix(in srgb, #00a474 35%, var(--color-border));
  background: color-mix(in srgb, #00a474 10%, var(--color-background-soft));
}
.field-hint {
  margin: 0.35rem 0 0.6rem;
  font-size: 0.8rem;
  color: #8b919c;
}
.tab-row {
  display: flex;
  gap: 0.35rem;
  align-items: end;
}
.tab-btn {
  border: 1px solid #d0d4dc;
  background: #fff;
  border-radius: 6px;
  padding: 0.35rem 0.75rem;
  cursor: pointer;
}
.tab-btn.active {
  border-color: #3d7eff;
  color: #1a4fb8;
  background: #eef4ff;
}
.admin-skill-head {
  text-align: left;
  margin-bottom: 0.85rem;
}
.admin-skill-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  margin-bottom: 0.55rem;
}
.admin-skill-head .panel-title {
  margin: 0;
  font-size: 1.35rem;
}
.admin-skill-toolbar {
  display: grid;
  grid-template-columns: minmax(12rem, 16rem) minmax(0, 1fr);
  gap: 0.65rem 0.85rem;
  align-items: end;
}
.admin-skill-filter,
.admin-skill-search {
  margin: 0;
}
@media (max-width: 620px) {
  .admin-skill-toolbar,
  .skill-definition-fields .field-row,
  .skill-name-row {
    grid-template-columns: minmax(0, 1fr);
  }
  .editor-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .item-list {
    min-height: 0;
  }
  .list-scroll {
    max-height: 12rem;
  }
}
.list-empty-hint {
  margin: 0.55rem 0.2rem;
  font-size: 0.8rem;
  color: #8b919c;
  text-align: center;
}
.group-badge {
  display: inline-block;
  margin-right: 0.35rem;
  padding: 0 0.3rem;
  border-radius: 4px;
  font-size: 0.7rem;
  background: #e8f0ff;
  color: #2a5db0;
  vertical-align: middle;
}
.members-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0.75rem 0 0.35rem;
}
.members-head h4 {
  margin: 0;
  font-size: 0.95rem;
}
.member-preview {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.85rem;
  color: #4a5060;
}
.member-preview li {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  padding: 0.2rem 0;
}
.member-preview-line {
  color: #1f2937;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}
.member-preview-note {
  font-size: 0.76rem;
  color: #8b919c;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}
.member-preview li {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  padding: 0.2rem 0;
}
.member-preview-line {
  color: #1f2937;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}
.member-preview-note {
  font-size: 0.76rem;
  color: #8b919c;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}
.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(20, 24, 32, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 80;
}
.modal-card {
  width: min(1100px, 96vw);
  max-height: 88vh;
  overflow: auto;
  background: #fff;
  border-radius: 10px;
  padding: 1rem 1.1rem;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.18);
}
.modal-head,
.modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.modal-head-actions {
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
}
.modal-head h3 {
  margin: 0;
  font-size: 1rem;
}
.member-picker-hint {
  margin: 0.45rem 0 0.75rem;
  font-size: 0.8rem;
  color: #6b7280;
}
.member-picker-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.85rem;
  align-items: stretch;
  min-height: 420px;
}
.member-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid #e6e8ee;
  border-radius: 10px;
  background: #f7f8fa;
  overflow: hidden;
}
.member-col-head {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.7rem 0.75rem 0.55rem;
  border-bottom: 1px solid #e6e8ee;
  background: #fff;
}
.member-col-head h4 {
  margin: 0;
  font-size: 0.92rem;
  color: #1f2937;
}
.member-col-desc {
  margin: 0;
  font-size: 0.75rem;
  color: #8b919c;
}
.member-card-list {
  list-style: none;
  margin: 0;
  padding: 0.55rem;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  overflow-y: auto;
  max-height: min(56vh, 520px);
}
.member-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.55rem;
  padding: 0.55rem 0.6rem;
  border: 1px solid #e6e8ee;
  border-radius: 8px;
  background: #fff;
}
.member-card--in-group {
  flex-direction: row;
  align-items: flex-start;
  flex-wrap: nowrap;
}
.member-card-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.2rem;
}
.member-card-name {
  display: block;
  width: 100%;
  font-size: 0.86rem;
  font-weight: 600;
  color: #1f2937;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}
.member-card-note {
  display: block;
  width: 100%;
  font-size: 0.76rem;
  font-weight: 400;
  color: #8b919c;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}
.member-card-meta {
  font-size: 0.72rem;
  color: #8b919c;
}
.member-card--in-group .inline-field {
  margin-top: 0.15rem;
}
.member-card-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem 0.75rem;
  align-items: center;
}
.member-card-actions {
  display: flex;
  flex-wrap: nowrap;
  gap: 0.3rem;
  flex-shrink: 0;
  align-items: center;
}
.member-card--in-group .member-card-actions {
  justify-content: flex-end;
  padding-top: 0;
  border-top: none;
}
.inline-field {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.78rem;
  color: #4b5563;
}
.inline-check {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.78rem;
  color: #4b5563;
}
.mini-btn {
  border: 1px solid #d0d4dc;
  background: #fff;
  border-radius: 6px;
  padding: 0.22rem 0.5rem;
  font-size: 0.78rem;
  cursor: pointer;
  color: #1f2937;
}
.mini-btn:hover {
  border-color: #3d7eff;
  color: #1a4fb8;
}
.mini-btn.danger {
  color: #b42318;
  border-color: #f0c2bd;
}
.order-btn {
  border: 1px solid #d0d4dc;
  background: #fff;
  border-radius: 6px;
  width: 1.7rem;
  height: 1.5rem;
  line-height: 1;
  cursor: pointer;
  font-size: 0.7rem;
}
.order-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.member-empty {
  margin: 0.35rem 0.2rem;
  padding: 0.75rem 0.4rem;
  text-align: center;
  font-size: 0.8rem;
  color: #8b919c;
}
.narrow {
  width: 2.75rem;
  min-height: 1.55rem;
  padding: 0.12rem 0.28rem;
  font-size: 0.78rem;
  line-height: 1.2;
}
.private-skill-body {
  max-height: min(58vh, 520px);
  overflow: auto;
  padding-right: 0.15rem;
}
.private-skill-foot {
  margin-top: 0.85rem;
  padding-top: 0.75rem;
  border-top: 1px solid #e6e8ee;
}
.private-skill-save {
  width: 100%;
  min-height: 2.2rem;
  font-weight: 600;
  font-size: 0.88rem;
  border: 1px solid #c9d4b8;
  background: #f3f7ee;
  color: #3d4f2f;
  border-radius: 8px;
}
.private-skill-save:hover {
  border-color: #c9a55c;
  background: #fff8eb;
  color: #5c4818;
}
@media (max-width: 800px) {
  .member-picker-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
