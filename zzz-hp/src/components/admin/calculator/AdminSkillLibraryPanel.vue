<script setup lang="ts">
import AdminWorkDialog from './AdminWorkDialog.vue'
import AdminSkillMark from './AdminSkillMark.vue'
import { catalogMultiplier, catalogSections, finalMultiplier, levelPreview } from '@/components/admin/calculator/adminSkillPresentation'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import type { SkillParameters } from '@/types/calculator'
import { parameterSignature } from '@shared/skillParameters.js'
import { defaultDirectSkillType } from '@shared/skillDefinition.js'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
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
import { AGENT_ELEMENTS } from '@/constants/agentElements'
import { skillNeedsDualAgents } from '@/utils/resolvedHit'

import { isCustomSkillGroup, sortSkillGroupMembers } from '@/utils/skillGroup'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'
import { SKILL_MULTIPLIER_MODE_LABELS, skillEventMultiplierSource } from '@/utils/skillMultiplierDisplay'
import { SKILL_TALENT_LEVEL_KEYS, SKILL_TALENT_LEVEL_LABELS } from '@/utils/skillTalentLevels'
import {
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
  return levelPreview(damagePercentage, damagePercentageGrowth)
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

function definitionFields(item: Skill): Omit<SkillDraft, 'id' | 'name'> {
  const settings = resolveSkillMultiplierSettings(item)
  return {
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
  }
}

function fillDefinition(item: Skill) {
  Object.assign(form.value, definitionFields(item))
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

const vShowDialog = {
  mounted(dialog: HTMLDialogElement) { dialog.showModal() },
  beforeUnmount(dialog: HTMLDialogElement) { dialog.close() },
}

const memberModalOpen = ref(false)
const memberLibraryQuery = ref('')
const privateSkillFormOpen = ref(false)
const privateSkillPrerequisite = computed(() => {
  if (!groupForm.value.agentId) return '选择角色并保存技能组后，可在组内新建招式。'
  if (!selectedId.value) return '保存技能组后，可在组内新建招式。'
  return ''
})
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
  if (!busyPrivate.value) privateSkillFormOpen.value = false
})

function filterSkills(agent: string, query: string) {
  const q = query.trim().toLowerCase()
  return [...presetSkills.value]
    .filter((item) => !item.ownerGroupId)
    .filter((item) => {
      if (!agent) return true
      if (agent === '__common__') return !item.agentId
      return item.agentId === agent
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
}

function filterGroups(agent: string, query: string) {
  const q = query.trim().toLowerCase()
  return [...presetSkillGroups.value]
    .filter((item) => {
      if (!agent) return true
      if (agent === '__common__') return !item.agentId
      return item.agentId === agent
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
}

const sortedList = computed(() => filterSkills(filterAgentId.value, listQuery.value))
const sortedGroups = computed(() => filterGroups(filterAgentId.value, listQuery.value))
const pickerSkills = computed(() => filterSkills(pickerAgent.value, pickerQuery.value))
const pickerGroups = computed(() => filterGroups(pickerAgent.value, pickerQuery.value))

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

function agentName(id: string) {
  if (!id) return '公共'
  return agents.value.find((item) => item.id === id)?.name ?? id
}

function damageTypeLabel(id: string) {
  return DAMAGE_EVENT_KIND_OPTIONS.find((item) => item.id === id)?.label ?? id
}

const detailPages = ['倍率', '基础资料', '失衡与回复', '决算'] as const
const detailPage = ref<typeof detailPages[number]>('基础资料')
const previewLevel = ref(12)
const comparing = ref(false)
const referenceId = ref('')
const briefOpen = ref(false)
const levelsOpen = ref(false)
const reference = computed(() => presetSkills.value.find(item => item.id === referenceId.value && !item.ownerGroupId))
const editScroll = ref<HTMLElement>()
const memberScroll = ref<HTMLElement>()
const showPool = ref(false)
const groupInfoOpen = ref(false)
const groupInfo = ref({ agentId: '', name: '', note: '' })
const pickerTarget = ref<'current' | 'reference' | 'group'>('current')
const pickerQuery = ref('')
const pickerAgent = ref('')
const pickerSearch = ref<HTMLInputElement>()
const filterAgents = computed(() => [{ id: '__common__', name: '公共' }, ...agents.value])
const catalog = computed(() => catalogSections(sortedList.value, store.findSkill))
const confirmation = ref<{ text: string; destructive: boolean; done: (accepted: boolean) => void }>()
const busyPrivate = ref(false)
const formState = computed(() => JSON.stringify(libraryTab.value === 'skills'
  ? [form.value, chosenCreationSource.value, draftRelationMode.value]
  : groupForm.value))
const cleanState = ref(formState.value)
const dirty = computed(() => cleanState.value !== formState.value
  || (libraryTab.value === 'skills' && !!cloneDraftSource.value))

function confirmAction(text: string, destructive = true): Promise<boolean> {
  if (!window.HTMLDialogElement?.prototype.showModal) return Promise.resolve(window.confirm(text))
  return new Promise(resolve => {
    confirmation.value = { text, destructive, done(accepted) {
      confirmation.value = undefined
      resolve(accepted)
    } }
  })
}

async function changeDraft(action: () => void) {
  if (saving.value || busyPrivate.value) return
  if (dirty.value && !await confirmAction('当前编辑尚未保存，继续将放弃这些改动。', false)) return
  action()
}

function openPicker(target: typeof pickerTarget.value) {
  pickerTarget.value = target
  pickerQuery.value = target === 'reference' ? '' : listQuery.value
  pickerAgent.value = target === 'reference' ? reference.value?.agentId ?? form.value.agentId : filterAgentId.value
  memberModalOpen.value = true
  void nextTick(() => pickerSearch.value?.focus())
}

function pickSkill(item: Skill, asReference = false) {
  if (asReference) {
    referenceId.value = item.id
    memberModalOpen.value = false
    return
  }
  if (item.id === selectedId.value) {
    memberModalOpen.value = false
    return
  }
  void changeDraft(() => {
    const currentPage = selectedId.value ? detailPage.value : '倍率'
    if (item.id === referenceId.value) referenceId.value = selectedId.value
    selectItem(item)
    detailPage.value = currentPage
    memberModalOpen.value = false
  })
}

function toggleCompare() {
  comparing.value = !comparing.value
  if (!comparing.value) {
    void nextTick(() => directory.value?.querySelector('.active')?.scrollIntoView?.({ block: 'nearest' }))
    return
  }
  if (reference.value && referenceId.value !== selectedId.value) return
  const candidates = sortedList.value.filter(item => item.id !== selectedId.value && item.agentId === form.value.agentId)
  const source = presetSkills.value.find(item => item.id === sourceId.value && !item.ownerGroupId)
  const related = selectedId.value ? candidates.find(item => item.clonedFromSkillId === selectedId.value) : undefined
  const similar = candidates.find(item => item.damageType === form.value.damageType
    && item.skillTypes[0] === form.value.skillTypes[0])
  referenceId.value = (source ?? related ?? similar ?? candidates[0])?.id ?? ''
}

const directory = ref<HTMLElement>()
const referenceData = computed(() => {
  const item = reference.value
  if (!item) return null
  const effective = store.findSkill(item.id)
  if (!effective && item.cloneRelationMode === 'follow') return null
  return { ...createSkillForm(), ...definitionFields(effective ?? item), id: item.id, name: item.name }
})

// 两栏只共享页签和预览等级。右栏从已保存的定义读取，不参与提交。
type SkillDraft = ReturnType<typeof createSkillForm>
function paneInfo(data: SkillDraft, item: Skill | undefined, readonly: boolean, missing: boolean) {
  const levels = readonly
    ? data.multiplierMode === 'growth' && !missing && data.storedDamagePercentage != null
      ? levelPreview(data.storedDamagePercentage, data.storedDamagePercentageGrowth ?? 0) : []
    : growthPreview.value
  const percent = missing ? undefined : data.multiplierMode === 'growth'
    ? levels[previewLevel.value - 1]?.percent
    : data.multiplierMode === 'fixed' && data.baseMult !== '' ? data.baseMult : undefined
  return { data, item, readonly, missing, levels, percent, final: finalMultiplier(data.damageType) }
}

const panes = computed(() => {
  const left = paneInfo(form.value, selectedSkill.value, false, isFollowing.value && !followingDefinition.value)
  if (!comparing.value || !reference.value) return [left]
  const data = referenceData.value
  return [left, paneInfo(data ?? { ...createSkillForm(), name: reference.value.name, id: reference.value.id },
    reference.value, true, !data)]
})
// 小屏优先展示段数。只省略两招相同的类型前缀，保留全称供悬停和宽屏查看。
const comparePrefix = computed(() => {
  const names = panes.value.map(pane => pane.data.name)
  const prefix = names[0]?.match(/^[^：:]+[：:]\s*/)?.[0]
  return prefix && names.length === 2 && names.every(name => name.startsWith(prefix) && name.length > prefix.length)
    ? prefix : ''
})
const difference = computed(() => {
  const [left, right] = panes.value
  if (!left || !right || left.percent == null || right.percent == null || left.final !== right.final) return ''
  const delta = Number((left.percent - right.percent).toFixed(8))
  return (left.final ? '最终倍率' : '基础倍率') + '差 ' + (delta > 0 ? '+' : '') + delta + ' 个百分点'
})
function differs(key: keyof SkillDraft) {
  const other = comparing.value && referenceData.value
  return !!other && JSON.stringify(form.value[key]) !== JSON.stringify(other[key])
}

watch([detailPage, selectedId], () => {
  if (editScroll.value) editScroll.value.scrollTop = 0
})
// 表单变动立刻清除上一次操作的反馈，保存完成后设置的新提示不受影响。
watch(formState, () => {
  message.value = ''
  error.value = ''
}, { flush: 'sync' })

function editGroupInfo() {
  const { agentId, name, note } = groupForm.value
  groupInfo.value = { agentId, name, note }
  groupInfoOpen.value = true
}
function applyGroupInfo() {
  Object.assign(groupForm.value, groupInfo.value)
  groupInfoOpen.value = false
  memberLibraryQuery.value = ''
  error.value = ''
}
function newDraft() {
  if (libraryTab.value === 'skills') resetForm()
  else {
    resetGroupForm()
    editGroupInfo()
  }
}
function pickGroup(item: SkillGroup) {
  if (item.id === selectedId.value) memberModalOpen.value = false
  else void changeDraft(() => selectGroup(item))
}

function revealNewMember() {
  void nextTick(() => {
    if (memberScroll.value) memberScroll.value.scrollTop = memberScroll.value.scrollHeight
  })
}
function stepCount(member: SkillGroupMember, delta: number) {
  member.count = Math.max(0, (Number(member.count) || 0) + delta)
}

function resetForm() {
  detailPage.value = '基础资料'
  form.value = createSkillForm(filterAgentId.value === '__common__' ? '' : filterAgentId.value)
  cloneDraftSource.value = null
  chosenCreationSource.value = ''
  draftRelationMode.value = ''
  selectedId.value = ''
  message.value = ''
  error.value = ''
  cleanState.value = formState.value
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
  showPool.value = false
  memberLibraryQuery.value = ''
  message.value = ''
  error.value = ''
  cleanState.value = formState.value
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
  detailPage.value = '倍率'
  form.value.id = item.id
  form.value.name = item.name
  fillDefinition(store.findSkill(item.id) ?? item)
  cleanState.value = formState.value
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
  memberModalOpen.value = false
  memberLibraryQuery.value = ''
  message.value = ''
  error.value = ''
  showPool.value = false
  selectedId.value = item.id
  groupForm.value = {
    id: item.id,
    agentId: item.agentId,
    name: item.name,
    note: item.note ?? '',
    members: sortSkillGroupMembers(item.members.map((m) => ({ ...m }))),
  }
  cleanState.value = formState.value
  if (memberScroll.value) memberScroll.value.scrollTop = 0
}

function toggleSkillType(id: SkillTypeId) {
  const index = form.value.skillTypes.indexOf(id)
  if (index >= 0) form.value.skillTypes.splice(index, 1)
  else form.value.skillTypes.push(id)
}

function selectFirstResult() {
  if (libraryTab.value === 'skills') {
    const first = catalog.value[0]?.items[0]
    if (first) selectItem(first)
    else resetForm()
  } else {
    const first = sortedGroups.value[0]
    if (first) selectGroup(first)
    else resetGroupForm()
  }
}

function switchTab(tab: 'skills' | 'groups') {
  if (tab === libraryTab.value) return
  void changeDraft(() => {
    libraryTab.value = tab
    listQuery.value = ''
    comparing.value = false
    cloneDraftSource.value = null
    selectFirstResult()
  })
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
  if (saving.value || !store.findSkill(skill.id)) return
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
  revealNewMember()
}

function createPrivateSkillInGroup() {
  if (privateSkillPrerequisite.value) return
  error.value = ''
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
  if (!groupForm.value.agentId || !selectedId.value || busyPrivate.value) return
  busyPrivate.value = true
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
    error.value = ''
    revealNewMember()
    message.value = `已创建组内招式「${saved.name}」`
  } catch (err) {
    error.value = err instanceof Error ? err.message : '创建组内招式失败'
  } finally {
    busyPrivate.value = false
  }
}

async function deletePrivateMemberSkill(skillId: string) {
  const skill = presetSkills.value.find((item) => item.id === skillId)
  if (!skill?.ownerGroupId || skill.ownerGroupId !== selectedId.value) return
  if (!await confirmAction(`确认删除组内招式「${skill.name}」？定义会一并删除。`)) return
  saving.value = true
  try {
    await store.removePresetSkillDoc(skillId)
    groupForm.value.members = groupForm.value.members
      .filter((item) => item.skillId !== skillId)
      .map((item, i) => ({ ...item, order: i }))
    message.value = `已删除「${skill.name}」`
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  } finally {
    saving.value = false
  }
}

function memberIsPrivate(skillId: string) {
  const skill = store.findSkillRecord(skillId)
  return Boolean(skill?.ownerGroupId && skill.ownerGroupId === selectedId.value)
}

async function saveItem() {
  message.value = ''
  error.value = ''
  const name = form.value.name.trim()
  if (!name) {
    detailPage.value = '基础资料'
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
    detailPage.value = '倍率'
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
    const previousPage = detailPage.value
    selectItem(saved)
    detailPage.value = previousPage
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
    cleanState.value = formState.value
    message.value = '已保存技能组'
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function removeItem() {
  if (!selectedId.value || saving.value) return
  if (libraryTab.value === 'groups') {
    if (!await confirmAction(`确认删除技能组「${groupForm.value.name || selectedId.value}」？组内私有招式也会删除。`))
      return
    saving.value = true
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
    } finally {
      saving.value = false
    }
    return
  }
  const dependents = presetSkills.value.filter(item => item.clonedFromSkillId === selectedId.value)
  const consequences = dependents.map(item => {
    const outcome = item.cloneRelationMode === 'follow' ? '暂不可用' : '可继续使用'
    return `${relationModeLabels[item.cloneRelationMode ?? 'none']}「${item.name}」将提示源招式缺失，${outcome}。`
  })
  const confirmation = [`确认删除招式「${form.value.name || selectedId.value}」？`, ...consequences].join('\n')
  if (!await confirmAction(confirmation)) return
  saving.value = true
  try {
    await store.removePresetSkillDoc(selectedId.value)
    resetForm()
    message.value = '已删除'
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  } finally {
    saving.value = false
  }
}

async function saveCurrent() {
  if (saving.value || busyPrivate.value) return
  if (libraryTab.value === 'groups') return saveGroup()
  return saveItem()
}

// 初次加载后直接展示一条可维护的招式，不覆盖已经填写的新建草稿。
watch(() => catalog.value[0]?.items[0], item => {
  if (item && libraryTab.value === 'skills' && !selectedId.value && !dirty.value && !message.value) selectItem(item)
}, { once: true, immediate: Boolean(sortedList.value.length) })

// 角色切换只在草稿干净且原条目已经不在结果中时自动定位。
watch(filterAgentId, () => {
  if (dirty.value || saving.value) return
  const list = libraryTab.value === 'skills' ? sortedList.value : sortedGroups.value
  if (!list.some(item => item.id === selectedId.value)) selectFirstResult()
})

defineExpose({
  selectedId,
  saving,
  saveItem: saveCurrent,
  removeItem,
})
</script>

<template>
  <div class="editor-panel skill-library">
    <header class="admin-heading">
      <h1><i><ArcadeIcon name="flow" :size="22" /></i>招式库</h1>
      <div class="admin-sections" aria-label="招式库分区">
        <button type="button" :aria-pressed="libraryTab === 'skills'" @click="switchTab('skills')">招式</button>
        <button type="button" :aria-pressed="libraryTab === 'groups'" @click="switchTab('groups')">技能组</button>
      </div>
      <div class="admin-actions">
        <button v-if="libraryTab === 'skills'" type="button" class="secondary-btn" :aria-pressed="comparing" @click="toggleCompare">
          <ArcadeIcon :name="comparing ? 'list' : 'swap'" :size="16" />{{ comparing ? '返回目录' : '对照模式' }}
        </button>
        <button type="button" class="primary-btn" :disabled="saving" @click="changeDraft(newDraft)">
          <ArcadeIcon name="plus" :size="16" />新建{{ libraryTab === 'skills' ? '招式' : '技能组' }}
        </button>
      </div>
    </header>
    <div class="admin-tools admin-skill-toolbar">
      <template v-if="!comparing">
        <AgentFuzzySelect v-model="filterAgentId" :agents="filterAgents" empty-label="全部角色" placeholder="角色名 / ID" />
        <input v-model="listQuery" class="field-input" type="search" aria-label="搜索目录"
          :placeholder="libraryTab === 'skills' ? '招式名 / 备注 / 伤害类型 / ID' : '技能组名 / 备注 / ID'"
          @keydown.enter.prevent="openPicker(libraryTab === 'skills' ? 'current' : 'group')" />
        <strong>{{ libraryTab === 'skills' ? sortedList.length + ' 条招式' : sortedGroups.length + ' 个技能组' }}</strong>
        <button v-if="libraryTab === 'groups'" type="button" class="secondary-btn group-switch" :disabled="saving" @click="openPicker('group')">
          <ArcadeIcon name="folder" :size="17" />切换技能组<ArcadeIcon name="down" :size="14" />
        </button>
        <button v-else type="button" class="secondary-btn compact-catalog" @click="openPicker('current')">目录</button>
      </template>
      <template v-else>
        <button type="button" class="skill-select" :disabled="saving" aria-label="切换编辑招式" @click="openPicker('current')">
          <b>编辑</b><span class="compare-name" :title="form.name"><bdi>{{ form.name || '新建招式' }}</bdi></span><ArcadeIcon name="down" :size="15" />
        </button>
        <button type="button" class="secondary-btn swap" :disabled="!selectedId || !reference || selectedId === referenceId || saving"
          aria-label="互换编辑和对照招式" title="互换编辑和对照招式" @click="reference && pickSkill(reference)">
          <ArcadeIcon name="swap" :size="18" /><span>互换</span>
        </button>
        <button type="button" class="skill-select" aria-label="切换对照招式" @click="openPicker('reference')">
          <b>只读</b><span class="compare-name" :title="reference?.name"><bdi>{{ reference?.name || '选择对照招式' }}</bdi></span><ArcadeIcon name="down" :size="15" />
        </button>
      </template>
      <div v-if="libraryTab === 'skills'" class="level-control">
        <span>预览等级</span>
        <button type="button" aria-label="降低预览等级" :disabled="previewLevel <= 1" @click="previewLevel--">−</button>
        <select v-model.number="previewLevel" aria-label="预览等级">
          <option v-for="level in 16" :key="level" :value="level">Lv.{{ level }}</option>
        </select>
        <button type="button" aria-label="提高预览等级" :disabled="previewLevel >= 16" @click="previewLevel++">＋</button>
      </div>
    </div>
    <p v-if="localArchiveStatus === 'needs-confirmation'" class="form-error" role="alert">
      本机还有旧版招式 / 技能组存档，需先到
      <RouterLink to="/character-calculator">计算页</RouterLink>
      确认迁移后才能在这里管理自建数据。
    </p>
    <p v-else-if="localArchiveStatus === 'failed'" class="form-error" role="alert">
      本机招式 / 技能组存档读取失败：{{ localArchiveError }}
      <button type="button" class="secondary-btn" @click="retryLocalArchive">重试</button>
    </p>

    <div v-if="libraryTab === 'skills'" class="admin-page-body skill-work" :class="{ comparing }">
      <aside v-show="!comparing" class="admin-sheet skill-catalog">
        <header class="admin-card-title"><ArcadeIcon name="list" />招式目录<small>Lv.{{ previewLevel }} 倍率</small></header>
        <div ref="directory" class="skill-scroll">
          <section v-for="section in catalog" :key="section.id" v-memo="[section, selectedId, previewLevel, agents]">
            <h3>{{ section.label }}<small>{{ section.items.length }}</small></h3>
            <button v-for="item in section.items" :key="item.id" type="button" class="list-item"
              :class="{ active: selectedId === item.id }" :aria-pressed="selectedId === item.id"
              :title="[item.name, item.note, item.id].filter(Boolean).join('\n')" @click="pickSkill(item)">
              <AdminSkillMark :skill="store.findSkill(item.id) ?? item" />
              <span class="skill-line">
                <span class="list-name">{{ item.name }}</span>
                <small>
                  {{ agentName(item.agentId) }} · {{ creationSourceLabel(item) }}
                  <em v-if="item.nanokaProtected">已保护</em>
                  <em v-if="item.skillParameters && collectionIssues[item.skillParameters.status]" class="warn">{{ parameterStatus[item.skillParameters.status] }}</em>
                  <em v-if="item.clonedFromSkillId">{{ relationStateLabel(item) }}</em>
                </small>
              </span>
              <strong>{{ catalogMultiplier(store.findSkill(item.id), previewLevel) }}</strong>
            </button>
          </section>
          <p v-if="!sortedList.length" class="empty">没有匹配的招式</p>
        </div>
      </aside>

      <form class="admin-sheet editor-form" :inert="saving" @submit.prevent="saveItem">
        <header class="admin-card-title">
          <AdminSkillMark v-if="!comparing" :skill="form" />
          <ArcadeIcon v-else name="swap" />
          <h2 :title="form.name">{{ comparing ? '招式对照' : form.name || '新建招式' }}</h2>
          <button v-if="comparing && panes.some(pane => pane.levels.length)" type="button" class="dark-action" @click="levelsOpen = true">
            <ArcadeIcon name="grid" :size="16" />16 级预览
          </button>
          <button v-if="canCloneSelected" type="button" class="dark-action" :disabled="saving" @click="changeDraft(beginClone)">克隆为新招式</button>
          <button v-if="cloneDraftSource" type="button" class="dark-action" @click="briefOpen = true">克隆说明</button>
        </header>
        <div class="skill-provenance">
          <template v-if="cloneDraftSource">
            <label :class="{ chosen: draftRelationMode === 'follow' }">
              <input v-model="draftRelationMode" type="radio" name="clone-relation" value="follow" />持续跟随
            </label>
            <label :class="{ chosen: draftRelationMode === 'snapshot' }">
              <input v-model="draftRelationMode" type="radio" name="clone-relation" value="snapshot" />一次克隆
            </label>
            <small>{{ draftRelationMode === 'follow' ? '继承源招式属性，只编辑副本名称' : draftRelationMode === 'snapshot' ? '复制当前属性，可独立编辑' : '请选择关联方式' }}</small>
          </template>
          <template v-else>
            <select v-if="selectedSkill && !selectedSkill.creationSource" v-model="chosenCreationSource" aria-label="创建来源">
              <option value="">待选择来源</option>
              <option value="nanoka">取自 Nanoka</option>
              <option value="manual">自建</option>
            </select>
            <strong v-else>{{ selectedSkill ? creationSourceLabel(selectedSkill) : '自建' }}</strong>
            <template v-if="selectedSkill?.creationSource === 'nanoka' || chosenCreationSource === 'nanoka'">
              <span :class="{ warn: selectedSkill?.skillParameters && collectionIssues[selectedSkill.skillParameters.status] }">
                {{ selectedSkill?.skillParameters ? parameterStatus[selectedSkill.skillParameters.status] : '暂无记录' }}
              </span>
              <label><input v-model="form.nanokaProtected" type="checkbox" aria-label="禁止 Nanoka 覆盖" />禁止 Nanoka 覆盖</label>
            </template>
            <span v-if="selectedSkill?.clonedFromSkillId" :class="{ warn: !sourceSkill }">
              {{ isFollowing && !sourceSkill ? '源招式缺失，暂不可用' : relationStateLabel(selectedSkill) }}
            </span>
            <button type="button" class="text-action" @click="briefOpen = true">来源详情<ArcadeIcon name="upRight" :size="14" /></button>
          </template>
        </div>
        <nav class="skill-tabs" aria-label="招式定义">
          <button v-for="page in detailPages" :key="page" type="button" :aria-pressed="page === detailPage" @click="detailPage = page">{{ page }}</button>
          <strong v-if="comparing && detailPage === '倍率'" title="当前编辑值减去右侧对照值">{{ difference }}</strong>
        </nav>
        <div ref="editScroll" class="skill-scroll skill-panes">
          <section v-for="pane in panes" :key="pane.readonly ? 'reference' : 'current'"
            class="skill-pane" :class="{ readonly: pane.readonly }">
            <div v-if="comparing" class="pane-caption">
              <b>{{ pane.readonly ? '对照 · 只读' : '当前编辑' }}</b>
              <AdminSkillMark :skill="pane.data" />
              <button type="button" class="text-action" :title="pane.data.name"
                @click="openPicker(pane.readonly ? 'reference' : 'current')">
                <span>{{ pane.data.name || '新建招式' }}</span><ArcadeIcon name="down" :size="15" />
              </button>
            </div>
            <div v-show="detailPage === '基础资料'" class="field-row">
              <label class="field" :class="{ different: differs('name') }">
                <span class="field-label">招式名称 *</span>
                <input v-model="pane.data.name" class="field-input" placeholder="显示名称" :readonly="pane.readonly" />
              </label>
              <label class="field">
                <span class="field-label">ID（自动）</span>
                <input :value="pane.data.id" placeholder="创建后生成" class="field-input" readonly />
              </label>
            </div>
            <p v-if="pane.missing" class="warn">源招式缺失，暂不可用</p>
            <fieldset v-else class="skill-definition-fields" :disabled="pane.readonly || isFollowing">
              <div v-show="detailPage === '基础资料'" class="skill-fields">
                <div class="field-row">
                  <div class="field" :class="{ different: differs('agentId') }">
                    <span>角色</span>
                    <AgentFuzzySelect v-model="pane.data.agentId" :agents="agents" empty-label="公共招式" :disabled="pane.readonly || isFollowing" />
                  </div>
                  <label class="field" :class="{ different: differs('damageType') }">
                    <span>伤害类型 *</span>
                    <select :value="pane.data.damageType" class="field-input" @change="onDamageTypeUserChange">
                      <option v-for="opt in DAMAGE_EVENT_KIND_OPTIONS" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
                    </select>
                  </label>
                </div>
                <div class="field-row">
                  <label class="field" :class="{ different: differs('note') }">
                    <span>备注</span>
                    <input v-model="pane.data.note" class="field-input" maxlength="80" placeholder="计算页行上悬停可见" />
                  </label>
                  <label class="field" :class="{ different: differs('element') }">
                    <span>元素</span>
                    <select v-model="pane.data.element" class="field-input">
                      <option value="">{{ skillNeedsDualAgents(pane.data.damageType) ? '不限定' : '跟随角色' }}</option>
                      <option v-for="el in skillNeedsDualAgents(pane.data.damageType) ? PUBLIC_ANOMALY_ELEMENTS : AGENT_ELEMENTS" :key="el" :value="el">{{ el }}</option>
                    </select>
                  </label>
                </div>
                <div v-if="!skillNeedsDualAgents(pane.data.damageType)" class="type-checks" :class="{ different: differs('skillTypes') }">
                  <h3>招式类型<small>可多选，可留空</small></h3>
                  <label v-for="opt in SKILL_TYPE_OPTIONS" :key="opt.id" class="check">
                    <input type="checkbox" :checked="pane.data.skillTypes.includes(opt.id)" @change="toggleSkillType(opt.id)" />
                    {{ opt.label }}
                  </label>
                </div>
              </div>
              <div v-show="detailPage === '倍率'" class="skill-fields">
                <div class="rate-banner">
                  <div>
                    <span>{{ pane.data.multiplierMode === 'growth' ? 'Lv.' + previewLevel + ' · ' : '' }}{{ pane.final ? '最终倍率' : '基础倍率' }}</span>
                    <strong>{{ pane.data.multiplierMode === 'event' ? '按事件计算' : pane.percent == null ? '待填写' : pane.percent + '%' }}</strong>
                  </div>
                  <b v-if="comparing && difference && !pane.readonly" class="rate-difference" title="当前编辑值减去对照值">
                    <small>对照 {{ panes[1]?.percent }}%</small>{{ difference }}
                  </b>
                  <span>{{ agentName(pane.data.agentId) }} · {{ damageTypeLabel(pane.data.damageType) }}{{ pane.data.element ? ' · ' + pane.data.element : '' }}</span>
                </div>
                <div class="rate-settings">
                  <div class="skill-multiplier-settings">
                    <label class="field" :class="{ different: differs('multiplierMode') }">
                      <span>倍率模式</span>
                      <output v-if="pane.data.damageType === 'additionalDamage'" class="field-input">{{ SKILL_MULTIPLIER_MODE_LABELS.fixed }}</output>
                      <select v-else v-model="pane.data.multiplierMode" class="field-input" @change="onMultiplierModeChange">
                        <option value="fixed">{{ SKILL_MULTIPLIER_MODE_LABELS.fixed }}</option>
                        <option v-if="supportsSkillGrowth(pane.data.damageType)" value="growth">{{ SKILL_MULTIPLIER_MODE_LABELS.growth }}</option>
                        <option value="event">{{ SKILL_MULTIPLIER_MODE_LABELS.event }}</option>
                      </select>
                    </label>
                    <label v-if="pane.data.multiplierMode === 'fixed'" class="field" :class="{ different: differs('baseMult') }">
                      <span>{{ pane.final ? '最终倍率%' : '基础倍率%' }}</span>
                      <input v-model.number="pane.data.baseMult" class="field-input" type="number" step="any" />
                    </label>
                    <label v-else-if="pane.data.multiplierMode === 'growth'" class="field" :class="{ different: differs('multiplierTalentLevelKey') }">
                      <span>技能等级类别</span>
                      <select v-model="pane.data.multiplierTalentLevelKey" class="field-input">
                        <option value="">请选择</option>
                        <option v-for="key in SKILL_TALENT_LEVEL_KEYS" :key="key" :value="key">{{ SKILL_TALENT_LEVEL_LABELS[key] }}</option>
                      </select>
                    </label>
                    <div v-else class="field">
                      <span>基础倍率</span>
                      <output class="field-input skill-event-source" aria-label="基础倍率取值">{{ skillEventMultiplierSource(pane.data.damageType) }}</output>
                    </div>
                  </div>
                  <label class="field" :class="{ different: differs('multiplierCorrectionPercent') }">
                    <span>倍率修正%</span>
                    <input v-model.number="pane.data.multiplierCorrectionPercent" class="field-input" type="number" step="any" placeholder="100" />
                  </label>
                </div>
                <div v-if="pane.data.multiplierMode === 'growth'" class="field-row">
                  <label class="field" :class="{ different: differs('firstLevelPercent') }">
                    <span>一级倍率%</span>
                    <input v-model.number="pane.data.firstLevelPercent" type="number" step="any" class="field-input" />
                  </label>
                  <label class="field" :class="{ different: differs('levelGrowthPercent') }">
                    <span>每级增量（百分点）</span>
                    <input v-model.number="pane.data.levelGrowthPercent" type="number" step="any" class="field-input" />
                  </label>
                </div>
              </div>
              <section v-show="detailPage === '失衡与回复'" class="parameter-panel skill-fields">
                <h3>失衡与能量回复<small>{{ parameterStatus[pane.data.parameters.status] }}</small></h3>
                <small>按 Nanoka 原始单位保存，空白表示未知。暂不参与计算。</small>
                <div v-for="[label, base, growth] in parameterRows" :key="base" class="field-row">
                  <label v-for="key in [base, growth]" :key="key" class="field"
                    :class="{ different: comparing && referenceData && form.parameters[key] !== referenceData.parameters[key] }">
                    <span>{{ label }} · {{ key === base ? '一级值' : '每级增量' }}</span>
                    <input v-model.number="pane.data.parameters[key]" class="field-input" type="number" step="any" placeholder="未知" />
                  </label>
                </div>
                <p v-if="collectionIssues[pane.data.parameters.status]" class="warn">{{ collectionIssues[pane.data.parameters.status] }}</p>
              </section>
              <div v-show="detailPage === '决算'" class="skill-fields">
                <label v-if="pane.data.damageType === 'normal' || pane.data.damageType === 'pierce'" class="field" :class="{ different: differs('settlementMult') }">
                  <span>决算倍率%</span>
                  <input v-model.number="pane.data.settlementMult" class="field-input" type="number" step="any" placeholder="可不填" />
                </label>
                <label v-else-if="pane.data.damageType === 'disorder'" class="check" :class="{ different: differs('isPolarDisorder') }">
                  <input v-model="pane.data.isPolarDisorder" type="checkbox" />极性紊乱
                </label>
                <SkillIntrinsicMultipliersFields v-model="pane.data.intrinsicMultipliers" :readonly="pane.readonly"
                  :class="{ different: differs('intrinsicMultipliers') }" />
              </div>
            </fieldset>
            <section v-if="pane.levels.length" v-show="detailPage === '倍率'" class="skill-growth-preview" aria-label="各等级基础倍率">
              <header>
                <h3>{{ comparing ? '倍率预览' : '各等级基础倍率' }}</h3>
                <small>Lv.{{ previewLevel }} · {{ pane.data.firstLevelPercent }}% + {{ pane.data.levelGrowthPercent }} 个百分点 × ({{ previewLevel }} − 1) = {{ pane.percent }}%</small>
              </header>
              <ol v-if="!comparing" class="skill-growth-levels">
                <li v-for="{ level, percent } in pane.levels" :key="level">
                  <button type="button" :aria-pressed="level === previewLevel" @click="previewLevel = level">
                    <span>Lv.{{ level }}</span><strong>{{ percent }}%</strong>
                  </button>
                </li>
              </ol>
              <p v-if="pane.levels.some(item => item.percent === 0)" class="skill-growth-zero-note">
                该等级的基础倍率是 0%，结算仍应用准备项的倍率加值和招式的倍率修正。
              </p>
            </section>
            <small v-if="comparing && pane.item" class="pane-origin">
              {{ creationSourceLabel(pane.item) }} · {{ pane.item.id }}
              {{ pane.item.clonedFromSkillId ? ' · ' + relationStateLabel(pane.item) : '' }}
              {{ pane.item.nanokaProtected ? ' · 已保护' : '' }}
            </small>
          </section>
          <section v-if="comparing && !reference" class="empty">
            <button type="button" class="secondary-btn" @click="openPicker('reference')">选择对照招式</button>
          </section>
        </div>
        <footer class="skill-foot">
          <span class="skill-feedback" role="status">
            <span v-if="error" class="warn" role="alert">{{ error }}</span>
            <span v-else-if="message">{{ message }}</span>
            <span v-else-if="localArchiveStatus === 'checking'">正在读取本机招式存档…</span>
            <span v-else>{{ cloneDraftSource ? '克隆招式' : selectedId ? '编辑招式' : '新建招式' }}{{ dirty ? ' · 未保存' : '' }}</span>
          </span>
          <button type="button" class="danger-btn" :disabled="!selectedId || saving" @click="removeItem">删除</button>
          <button v-if="cloneDraftSource" type="button" class="secondary-btn" :disabled="saving" @click="cancelClone">取消克隆</button>
          <button v-else type="button" class="secondary-btn" :disabled="saving" @click="changeDraft(resetForm)">清空表单</button>
          <button type="submit" class="primary-btn" :disabled="saving || !!(cloneDraftSource && !draftRelationMode)">
            {{ saving ? '保存中…' : cloneDraftSource ? '创建副本' : selectedId ? '保存修改' : '创建招式' }}
          </button>
        </footer>
      </form>
    </div>

    <form v-else class="admin-page-body skill-work groups" :inert="saving" :class="{ 'show-pool': showPool }" @submit.prevent="saveGroup">
      <section class="admin-sheet skill-pool">
        <header class="admin-card-title">
          <ArcadeIcon name="book" /><h2>可加入招式</h2><small>{{ groupSelectableSkills.length }} 条</small>
          <button type="button" class="dark-action mobile-only" @click="showPool = false">返回组内 · {{ groupForm.members.length }}</button>
        </header>
        <div class="pool-tools">
          <input v-model="memberLibraryQuery" type="search" class="field-input" placeholder="招式名 / 备注 / 伤害类型 / ID" aria-label="搜索可加入招式" @keydown.enter.prevent />
        </div>
        <ul class="skill-scroll">
          <li v-for="skill in groupSelectableSkills" :key="skill.id" class="member-row">
            <AdminSkillMark :skill="skill" />
            <div class="skill-line" :title="[skill.name, skill.note, skill.id].filter(Boolean).join('\n')">
              <strong>{{ skill.name }}</strong>
              <small>{{ skill.ownerGroupId ? '组内私有' : agentName(skill.agentId) }} · {{ damageTypeLabel(skill.damageType) }}{{ skill.element ? ' · ' + skill.element : '' }}{{ skill.note ? ' · ' + skill.note : '' }}</small>
            </div>
            <button v-if="memberIsPrivate(skill.id)" type="button" class="text-action warn" :disabled="saving"
              title="删除组内私有招式及其定义" @click="deletePrivateMemberSkill(skill.id)">删除定义</button>
            <button type="button" class="primary-btn" :disabled="saving" @click="addMemberSkill(skill)">
              {{ groupMemberSkillIds.has(skill.id) ? '＋ 再加' : '＋ 加入' }}
            </button>
          </li>
          <li v-if="!groupSelectableSkills.length" class="empty">{{ memberLibraryQuery.trim() ? '没有匹配的招式' : '暂无可加入的招式' }}</li>
        </ul>
        <footer class="pool-foot">同一招式可多次加入，公共属性异常按角色属性筛选。</footer>
      </section>
      <section class="admin-sheet skill-order">
        <header class="admin-card-title">
          <ArcadeIcon name="flow" />
          <h2 :title="groupForm.name">{{ groupForm.name || '新建技能组' }}</h2>
          <button type="button" class="dark-action" :disabled="saving" @click="editGroupInfo">组资料</button>
          <button type="button" class="dark-action" :disabled="!!privateSkillPrerequisite || saving"
            :title="privateSkillPrerequisite" @click="createPrivateSkillInGroup">组内新建</button>
        </header>
        <div class="order-tools">
          <strong>{{ agentName(groupForm.agentId) }} · {{ groupForm.members.length }} 段</strong>
          <span :title="privateSkillPrerequisite || groupForm.note">{{ privateSkillPrerequisite || groupForm.note || '按以下顺序展开' }}</span>
          <button type="button" class="primary-btn mobile-only" @click="showPool = true">＋ 加入招式</button>
        </div>
        <ol ref="memberScroll" class="skill-scroll">
          <li v-for="(member, index) in groupForm.members" :key="member.skillId + '-' + index" class="member-row">
            <b>{{ String(index + 1).padStart(2, '0') }}</b>
            <AdminSkillMark :skill="store.findSkill(member.skillId)" />
            <div class="skill-line" :title="[memberSkillName(member.skillId), memberSkillNote(member.skillId), member.skillId].filter(Boolean).join('\n')">
              <strong>{{ memberSkillName(member.skillId) }}</strong>
              <small v-if="memberIsPrivate(member.skillId) || memberSkillNote(member.skillId)">
                <em v-if="memberIsPrivate(member.skillId)">组内私有</em>{{ memberSkillNote(member.skillId) }}
              </small>
            </div>
            <div class="member-actions">
              <div class="skill-stepper">
                <button type="button" aria-label="减少次数" :disabled="!member.count || saving" @click="stepCount(member, -1)">−</button>
                <input v-model.number="member.count" :aria-label="'第' + (index + 1) + '段次数'" type="number" min="0" step="1" :disabled="saving" />
                <button type="button" aria-label="增加次数" :disabled="saving" @click="stepCount(member, 1)">＋</button>
              </div>
              <button type="button" aria-label="上移" title="上移" :disabled="index === 0 || saving" @click="moveMember(index, -1)">
                <ArcadeIcon class="up" name="down" :size="18" />
              </button>
              <button type="button" aria-label="下移" title="下移" :disabled="index === groupForm.members.length - 1 || saving" @click="moveMember(index, 1)">
                <ArcadeIcon name="down" :size="18" />
              </button>
              <button type="button" class="warn" title="仅移除此段，保留招式定义" aria-label="移除本段" :disabled="saving" @click="removeMember(index)">
                <ArcadeIcon name="x" :size="17" />
              </button>
            </div>
          </li>
          <li v-if="!groupForm.members.length" class="empty">
            <p>还没有成员，可从招式库加入。</p>
            <button v-if="!groupForm.name" type="button" class="secondary-btn" @click="editGroupInfo">填写组资料</button>
          </li>
        </ol>
        <footer class="skill-foot">
          <span class="skill-feedback" role="status">
            <span v-if="error" class="warn" role="alert">{{ error }}</span>
            <span v-else-if="message">{{ message }}</span>
            <span v-else-if="localArchiveStatus === 'checking'">正在读取本机招式存档…</span>
            <span v-else>{{ selectedId ? '编辑技能组' : '新建技能组' }}{{ dirty ? ' · 未保存' : '' }}</span>
          </span>
          <button type="button" class="danger-btn" :disabled="!selectedId || saving" @click="removeItem">删除</button>
          <button type="button" class="secondary-btn" :disabled="saving" @click="changeDraft(resetGroupForm)">清空表单</button>
          <button type="submit" class="primary-btn" :disabled="saving">{{ saving ? '保存中…' : selectedId ? '保存技能组' : '创建技能组' }}</button>
        </footer>
      </section>
    </form>

    <dialog v-if="memberModalOpen" v-show-dialog class="admin-work-dialog skill-picker"
      aria-label="选择目录条目" @cancel.prevent="memberModalOpen = false"
      @pointerdown="onMaskPointerDown" @click="onMaskClick">
      <section>
        <header class="admin-card-title">
          <ArcadeIcon name="folder" />{{ pickerTarget === 'group' ? '切换技能组' : pickerTarget === 'reference' ? '选择对照招式' : '切换编辑招式' }}
          <button type="button" aria-label="关闭" @click="memberModalOpen = false"><ArcadeIcon name="x" /></button>
        </header>
        <div class="picker-tools">
          <AgentFuzzySelect v-model="pickerAgent" :agents="filterAgents" empty-label="全部角色" />
          <input ref="pickerSearch" v-model="pickerQuery" type="search" class="field-input" aria-label="搜索条目" placeholder="名称 / 备注 / ID" />
        </div>
        <div class="skill-scroll">
          <template v-if="pickerTarget === 'group'">
            <button v-for="group in pickerGroups" :key="group.id" type="button" class="list-item"
              :class="{ active: selectedId === group.id }" :title="group.name + '\n' + group.id" @click="pickGroup(group)">
              <ArcadeIcon name="flow" />
              <span class="skill-line">
                <strong>{{ group.name }}</strong><small>{{ agentName(group.agentId) }} · {{ group.note || group.id }}</small>
              </span>
              <strong>{{ group.members.length }} 段</strong>
            </button>
            <p v-if="!pickerGroups.length" class="empty">没有匹配的技能组</p>
          </template>
          <template v-else>
            <button v-for="item in pickerSkills" :key="item.id" type="button" class="list-item"
              :class="{ active: item.id === (pickerTarget === 'reference' ? referenceId : selectedId) }"
              :title="[item.name, item.note, item.id].filter(Boolean).join('\n')"
              @click="pickSkill(item, pickerTarget === 'reference')">
              <AdminSkillMark :skill="store.findSkill(item.id) ?? item" />
              <span class="skill-line">
                <strong>{{ item.name }}</strong>
                <small>{{ agentName(item.agentId) }} · {{ creationSourceLabel(item) }} · {{ item.id }}</small>
              </span>
              <strong>{{ catalogMultiplier(store.findSkill(item.id), previewLevel) }}</strong>
            </button>
            <p v-if="!pickerSkills.length" class="empty">没有匹配的招式</p>
          </template>
        </div>
      </section>
    </dialog>

    <AdminWorkDialog v-if="groupInfoOpen" title="技能组资料" class="skill-info-dialog" @close="groupInfoOpen = false">
      <form class="skill-fields" @submit.prevent="applyGroupInfo">
        <div class="field">
          <span>角色</span>
          <AgentFuzzySelect v-model="groupInfo.agentId" :agents="agents" empty-label="公共组" />
        </div>
        <label class="field"><span>组名称 *</span>
          <input v-model="groupInfo.name" class="field-input" placeholder="如：血华誓·锻星" required />
        </label>
        <label class="field"><span>备注</span><input v-model="groupInfo.note" class="field-input" placeholder="可选" /></label>
        <label v-if="groupForm.id" class="field"><span>ID</span><input :value="groupForm.id" class="field-input" readonly /></label>
        <div class="dialog-actions">
          <button type="button" class="secondary-btn" @click="groupInfoOpen = false">取消</button>
          <button type="submit" class="primary-btn">应用到草稿</button>
        </div>
      </form>
    </AdminWorkDialog>

    <dialog v-if="privateSkillFormOpen" v-show-dialog class="admin-work-dialog private-skill"
      aria-label="组内新建招式" @cancel.prevent="!busyPrivate && (privateSkillFormOpen = false)"
      @pointerdown="onPrivateSkillFormMaskPointerDown" @click="onPrivateSkillFormMaskClick">
      <section>
        <header class="admin-card-title">
          <ArcadeIcon name="plus" />组内新建招式
          <button type="button" aria-label="关闭" :disabled="busyPrivate" @click="privateSkillFormOpen = false"><ArcadeIcon name="x" /></button>
        </header>
        <div class="admin-dialog-body" :inert="busyPrivate">
          <SkillDefinitionForm v-model="privateSkillDraft" appearance="light" />
        </div>
        <footer class="skill-foot">
          <span class="skill-feedback" :class="{ warn: error }" role="status">{{ error || '立即保存为本组私有招式，组内顺序另行保存。' }}</span>
          <button type="button" class="secondary-btn" :disabled="busyPrivate" @click="privateSkillFormOpen = false">取消</button>
          <button type="button" class="primary-btn" :disabled="busyPrivate" @click="savePrivateSkillInGroup">保存并加入组</button>
        </footer>
      </section>
    </dialog>

    <AdminWorkDialog v-if="levelsOpen" title="16 级倍率对照" class="skill-level-dialog" @close="levelsOpen = false">
      <div class="level-table">
        <header>
          <b>等级</b>
          <div v-for="pane in panes" :key="pane.readonly ? 'reference' : 'current'" :title="pane.data.name">
            <small>{{ pane.readonly ? '对照 · 只读' : '当前编辑' }}</small>
            <strong class="compare-name"><bdi><span v-if="comparePrefix" class="compare-prefix">{{ comparePrefix }}</span>{{ pane.data.name.slice(comparePrefix.length) || '新建招式' }}</bdi></strong>
          </div>
        </header>
        <button v-for="level in 16" :key="level" type="button" :aria-pressed="level === previewLevel" @click="previewLevel = level">
          <span>Lv.{{ level }}</span>
          <strong v-for="pane in panes" :key="pane.readonly ? 'reference' : 'current'">
            {{ pane.missing ? '不可用' : pane.data.multiplierMode === 'event' ? '按事件计算'
              : pane.data.multiplierMode === 'fixed' && pane.percent != null ? pane.percent + '%'
                : pane.levels[level - 1] ? pane.levels[level - 1]?.percent + '%' : '待填写' }}
          </strong>
        </button>
      </div>
    </AdminWorkDialog>

    <AdminWorkDialog v-if="briefOpen" :title="cloneDraftSource ? '克隆说明' : '来源详情'" class="skill-info-dialog" @close="briefOpen = false">
      <div class="skill-fields">
        <strong>{{ form.name || '新建招式' }}</strong>
        <code v-if="form.id">{{ form.id }}</code>
        <span v-if="!cloneDraftSource">创建来源 · {{ chosenCreationSource ? creationSourceLabels[chosenCreationSource] : selectedSkill ? creationSourceLabel(selectedSkill) : '自建' }}</span>
        <template v-if="sourceId">
          <span>源招式 · {{ sourceSkill?.name ?? cloneDraftSource?.name ?? '源招式缺失' }}</span>
          <code>{{ sourceId }}</code>
        </template>
        <template v-if="cloneDraftSource">
          <p><b>持续跟随</b>　继承源招式当前的属性，只编辑副本名称。源招式缺失时暂不可用。</p>
          <p><b>一次克隆</b>　复制当前属性，保存后的副本可独立编辑。</p>
        </template>
        <span v-else>关联关系 · {{ relationModeLabels[selectedSkill?.cloneRelationMode ?? 'none'] }}</span>
        <template v-if="selectedSkill?.creationSource === 'nanoka' || chosenCreationSource === 'nanoka'">
          <span>参数状态 · {{ selectedSkill?.skillParameters ? parameterStatus[selectedSkill.skillParameters.status] : '暂无记录' }}</span>
          <p v-if="collectionIssues[form.parameters.status]" class="warn">{{ collectionIssues[form.parameters.status] }}</p>
          <p>{{ form.nanokaProtected ? '保存后，网页和命令行采集都会跳过此招式。仍可手动编辑。' : '未开启保护。手动修改的倍率、失衡与回复参数也可被后续采集覆盖。' }}</p>
        </template>
      </div>
    </AdminWorkDialog>

    <AdminWorkDialog v-if="confirmation" :title="confirmation.destructive ? '确认删除' : '放弃未保存的修改？'"
      class="skill-info-dialog" @close="confirmation?.done(false)">
      <p class="confirmation-copy">{{ confirmation.text }}</p>
      <div class="dialog-actions">
        <button type="button" class="secondary-btn" @click="confirmation.done(false)">取消</button>
        <button type="button" :class="confirmation.destructive ? 'danger-btn' : 'primary-btn'" @click="confirmation.done(true)">
          {{ confirmation.destructive ? '确认删除' : '放弃修改' }}
        </button>
      </div>
    </AdminWorkDialog>
  </div>
</template>
