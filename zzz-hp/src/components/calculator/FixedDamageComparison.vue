<script setup lang="ts">
import { theoryModeNames } from '@/utils/theoryLoadout'
import { rollLimitLabels } from '@/utils/affixRollLimits'
import { visibleAttributeWarnings } from '@/components/calculator/attributeNotices'
import { AFFIX_PHASE_LABELS, AFFIX_SEARCH_PRESET_LABELS } from '@/utils/affixOptimizer'
import { additionalPairs } from '@/utils/driveDiscBuild'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import EquipPickerModal from '@/components/calculator/EquipPickerModal.vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import AffixSearchAdvancedModal from '@/components/calculator/AffixSearchAdvancedModal.vue'
import GearLimits from '@/components/calculator/GearLimits.vue'
import SolverLimitBadge from '@/components/calculator/SolverLimitBadge.vue'
import { rollLimitScope, solverLimitSharing } from '@/components/calculator/solverHelp'
import InfoTip from '@/components/common/InfoTip.vue'
import type OptimalAffixAllocSection from '@/components/calculator/OptimalAffixAllocSection.vue'
import ArcadeLayer from '@/components/calculator/ArcadeLayer.vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import DiscSetText from './DiscSetText.vue'
import FlowCalculationDetail from '@/components/calculator/FlowCalculationDetail.vue'
import { AGENT_ROLES, WENGINE_RARITIES } from '@/utils/calculatorUi'
import {
  calculateFixedDamageComparisonRowAsync, damageComparisonDelta,
  type FixedDamageComparisonInputs, type FixedDamageComparisonResult, type FixedDamageComparisonRow,
} from '@/utils/fixedDamageComparison'
import type { SkillFlowCalculationDetail } from '@/utils/skillFlowCalculation'
import { skillFlowDamageSlices, skillFlowSkillContributions } from '@/utils/skillFlowDamageAnalysis'
import {
  optimizeDamageComparisonRow,
  type DamageComparisonOptimizationSettings, type OptimizedDamageComparisonResult,
} from '@/utils/damageComparisonOptimization'
import { snapshotCalculationInput } from '@/utils/reactiveUnwrap'

type ReportResult = FixedDamageComparisonResult | OptimizedDamageComparisonResult

const props = defineProps<{
  arcade?: boolean
  open: boolean
  session: number
  suspended: boolean
  activeSlot: number
  activeFlow: string
  roles: { slot: number; id: string; name: string; rank: number; wengineId: string; refine: number; profession?: string }[]
  wengines: { id: string; name: string; profession: string; rarity?: string; avatar_image?: string | null }[]
  flows: { id: string; name: string }[]
  capture: (flowIds: readonly string[], contextSlot: number) => FixedDamageComparisonInputs
  fingerprint: (flowIds: readonly string[], contextSlot: number) => string
  affixPreset?: (agentId: string, mode: DamageComparisonOptimizationSettings['startFrom']) => Omit<DamageComparisonOptimizationSettings, 'startFrom'>
  searchEditor?: InstanceType<typeof OptimalAffixAllocSection>['comparisonSearchEditor']
}>()
const emit = defineEmits<{ close: [] }>()
type Status = { kind: 'done'; result: ReportResult } | { kind: 'failed'; reason: string } | { kind: 'stopped' }
const mode = ref<'rank' | 'wengine' | 'refine'>('rank')
const weaponPickerOpen = ref(false)
const weaponRoleFilter = ref('')
const weaponRarityFilter = ref('')
const weaponItems = computed(() => props.wengines.filter(weapon => weapon.id !== 'none'))
const addedWeaponIds = computed(() => rows.value.map(row => row.wengineId))
const weaponCards = computed(() => rows.value.map(row => {
  const weapon = weaponItems.value.find(item => item.id === row.wengineId)
  return { row, avatar: weapon?.avatar_image, name: row.wengineId === 'none' ? '无音擎' : weapon?.name || row.wengineId }
}))
const weaponChipGroups = computed(() => [
  { label: '特性', chips: AGENT_ROLES.map(profession => ({
    id: 'role-' + profession, label: profession, active: weaponRoleFilter.value === profession,
    highlight: testRole.value?.profession === profession,
  })) },
  { label: '稀有度', chips: WENGINE_RARITIES.map(rarity => ({
    id: 'rarity-' + rarity, label: rarity, active: weaponRarityFilter.value === rarity,
  })) },
])
const optimizationOpen = ref(false)
const optStart = ref<DamageComparisonOptimizationSettings['startFrom']>('reallocate')
const addedBudget = ref<number | ''>(1)
const totalBudget = ref<number | ''>('')
const optBudget = computed({
  get: () => optStart.value === 'append' ? addedBudget.value : totalBudget.value,
  set(value: number | '') {
    if (optStart.value === 'append') addedBudget.value = value
    else totalBudget.value = value
  },
})
const modeHelp = {
  append: '保留现有配装，只分配新增的副词条。适合估算继续刷盘的收益。',
  reallocate: '保留套装和主属性，替换原有副词条。适合比较相同预算下调整副词条的收益。',
  rebuild: '按套装设置重选套装、4～6 号位主属性和副词条。适合比较各项独立配装后的表现。',
}
function budgetLabel(mode: keyof typeof modeHelp) {
  return mode === 'append' ? '新增有效词条数' : '总词条预算'
}
const optimizationProgress = ref('')
const useOptimization = computed(() => optimizationOpen.value)
const optionPreset = computed(() => useOptimization.value ? props.affixPreset?.(selectedAgent.value, optStart.value) : null)
const solverHelp = computed(() => [
  modeHelp[optStart.value],
  optStart.value === 'append'
    ? '只填新增词条数，主副冲突不扣预算。'
    : `按${optStart.value === 'reallocate' ? '原有' : '重选的'}主属性计算冲突，每处从总预算扣除 ${optionPreset.value?.extraCost ?? 1} 条。`,
  `面板约束检查试算后的局外面板。选定副词条后，可限制${rollLimitScope[optStart.value]}。`,
  '每项只调整对比角色，以所选流程的全队总伤害为目标。结果仅用于本次报告。',
  '词条库和搜索设置与配装共享，修改自动保存。',
  solverLimitSharing,
  '切换当前流程或载入方案后清空约束。',
])
const validBudget = computed(() => {
  const value = optBudget.value
  return value !== '' && Number.isInteger(value) && value >= 1 && value <= 60
})
const presetName = computed(() => AFFIX_SEARCH_PRESET_LABELS[optionPreset.value?.searchPreset ?? 'balanced'])
const savedOptimizationLabels = shallowRef(new Map<string, string>())
const reportSettings = shallowRef<DamageComparisonOptimizationSettings | null>(null)

function conditionSummary(item: OptimizedDamageComparisonResult | null) {
  if (!item) return ''
  const { comparison, warnings } = item.allocation
  const limits = comparison?.rows ?? []
  const drops = visibleAttributeWarnings(warnings, limits)
  return [...limits, ...drops].map(r => {
    const label = reportSettings.value?.attributeLabels?.[r.key] ?? r.key
    const state = drops.includes(r) ? r.unknown ? '无法比较' : '下降' : '达标'
    return (r.eventId ? '出手' : '局外') + label + ' ' + (r.before ?? '未知') + ' → ' + (r.after ?? '未知') + '（' + state + '）'
  }).join(' · ')
}
const selectedSlot = ref<number | null>(null)
const selectedAgent = ref('')
const rows = ref<FixedDamageComparisonRow[]>([])
const baseline = ref('')
const defaultFlow = ref('')
const baselineRow = computed(() => (ranRows.value.length ? ranRows.value : rows.value).find(row => row.id === baseline.value))
const scope = ref<number[]>([])
const sortByDamage = ref(false)
const configOpen = ref(true)
const settingsOpen = ref(false)
const contextOpen = ref(false)
const reportHost = ref<HTMLElement | null>(null)
const detailTab = ref('事件明细')
function closeDetails() {
  expanded.value = []
  eventDetail.value = null
  detailTab.value = '事件明细'
}
const statuses = shallowRef<Record<string, Status>>({})
const ranRows = shallowRef<FixedDamageComparisonRow[]>([])
const changeBasis = shallowRef<{ flowIds: string[]; slot: number; key: string } | null>(null)
const stale = ref(false)
const running = ref(false)
const elapsed = ref(0)
watch(running, (active, _, cleanup) => {
  if (!active) return
  const started = performance.now()
  elapsed.value = 0
  const timer = setInterval(() => { elapsed.value = (performance.now() - started) / 1000 }, 200)
  cleanup(() => clearInterval(timer))
})
const currentRowId = ref('')
const expanded = ref<string[]>([])
const eventDetail = shallowRef<SkillFlowCalculationDetail | null>(null)
const detailRowId = ref('')
const reportContext = shallowRef<{ enemy: string; roles: { name: string; rank: number; weapon: string; discs: string[]; tested: boolean }[] } | null>(null)
let runToken = 0
let runController: AbortController | null = null
let nextId = 0
const testRole = computed(() => props.roles.find(role => role.slot === selectedSlot.value && role.id === selectedAgent.value))
const rollEditor = computed(() => props.arcade && testRole.value && useOptimization.value
  ? props.searchEditor?.rollEditorFor(selectedAgent.value, optStart.value, optBudget.value)
  : undefined)
const equippedComparisonWeapon = computed(() => props.wengines.find(weapon =>
  weapon.id !== 'none' && weapon.id === testRole.value?.wengineId))
const canStart = computed(() => !!rows.value.length && !!testRole.value && !props.suspended && !!props.flows.length
  && (mode.value !== 'refine' || (!!equippedComparisonWeapon.value && props.flows.some(flow => flow.id === defaultFlow.value)))
  && (!useOptimization.value || (!!optionPreset.value && validBudget.value && !rollEditor.value?.issue)))
const teamNames = shallowRef(new Map<number, string>())
const weaponNames = shallowRef(new Map<string, string>())
const heading = ref<HTMLElement | null>(null)
const roleControl = computed({
  get: () => testRole.value?.slot ?? '',
  set: (slot) => changeRole(typeof slot === 'number' ? slot : Number(slot)),
})
const completedCount = computed(() => Object.values(statuses.value).filter(status => status.kind !== 'stopped').length)
const comparisonStatus = computed(() => {
  const total = ranRows.value.length
  const progress = completedCount.value + ' / ' + total
  if (running.value) {
    return '正在结算第 ' + (completedCount.value + 1) + ' 项 · 已完成 ' + progress + ' · ' + elapsed.value.toFixed(1) + ' 秒'
      + (optimizationProgress.value ? ' · ' + optimizationProgress.value : '')
  }
  if (stale.value) return '条件已改变 · 请重新计算'
  if (!total) return '仅试算，不修改当前配装'
  const rows = Object.values(statuses.value)
  if (rows.some(row => row.kind === 'stopped')) return '已停止 · 已完成 ' + progress + ' 项'
  const failed = rows.filter(row => row.kind === 'failed').length
  if (failed) return '试算结束 · ' + failed + ' 项失败，请查看报告'
  return '本次试算已完成 ' + progress + ' 项'
})
const formatNumber = (n: number) => Math.round(n).toLocaleString('zh-CN')
const displayRows = computed(() => {
  const source = ranRows.value.length > 0 ? ranRows.value : rows.value
  if (mode.value !== 'wengine' || !sortByDamage.value) return source
  return source.slice().sort((a, b) => (totalFor(b.id) ?? -1) - (totalFor(a.id) ?? -1))
})

function init() {
  if (selectedSlot.value !== null || !props.roles.length || !props.flows.length) return
  changeRole(props.roles.find(role => role.slot === props.activeSlot)?.slot ?? props.roles[0]!.slot)
}

function changeRole(slot: number) {
  const role = props.roles.find(candidate => candidate.slot === slot)
  if (!role) return
  selectedSlot.value = slot
  selectedAgent.value = role.id
  defaultFlow.value = props.flows.find(flow => flow.id === props.activeFlow)?.id ?? props.flows[0]?.id ?? ''
  resetRows()
}

function resetRows() {
  weaponPickerOpen.value = false
  clearResults()
  const role = testRole.value
  if (!role) { rows.value = []; return }
  if (mode.value === 'rank') {
    rows.value = Array.from({ length: 7 }, (_, rank) => newRow(rank, role.wengineId || 'none', role.refine))
  } else if (mode.value === 'refine') {
    rows.value = Array.from({ length: 5 }, (_, i) => newRow(role.rank, role.wengineId || 'none', i + 1))
  } else {
    rows.value = [newRow(role.rank, role.wengineId || 'none', role.refine)]
  }
  baseline.value = rows.value[0]?.id ?? ''
}

function newRow(rank: number, wengineId: string, refine: number): FixedDamageComparisonRow {
  return { id: String(++nextId), rank, wengineId, refine, flowId: defaultFlow.value }
}

function stop() {
  if (!running.value) return
  runToken++
  runController?.abort()
  runController = null
  optimizationProgress.value = ''
  running.value = false
  currentRowId.value = ''
  statuses.value = Object.fromEntries(ranRows.value.map(row => [row.id, statuses.value[row.id] ?? { kind: 'stopped' }]))
}

function clearResults() {
  stop()
  statuses.value = {}
  ranRows.value = []
  stale.value = false
  changeBasis.value = null
  expanded.value = []
  eventDetail.value = null
  reportContext.value = null
  reportSettings.value = null
  savedOptimizationLabels.value = new Map()
}

function clearSession() {
  weaponPickerOpen.value = false
  selectedSlot.value = null
  selectedAgent.value = ''
  mode.value = 'rank'
  scope.value = []
  sortByDamage.value = false
  configOpen.value = true
  optimizationOpen.value = false
  totalBudget.value = ''
  addedBudget.value = 1
  optStart.value = 'reallocate'
  defaultFlow.value = ''
  rows.value = []
  baseline.value = ''
  clearResults()
}

function removeRow(id: string) {
  rows.value = rows.value.filter(row => row.id !== id)
  if (baseline.value === id) baseline.value = rows.value[0]?.id ?? ''
}

// 位置固定，勾选状态和流程直接取自已有试算行。
const rankChoices = computed(() => Array.from({ length: 7 }, (_, rank) => ({
  rank,
  row: rows.value.find(item => item.rank === rank),
})))

function setRank(rank: number, checked: boolean) {
  const existing = rows.value.find(row => row.rank === rank)
  if (!checked && existing) removeRow(existing.id)
  const role = testRole.value
  if (!checked || existing || !role) return
  rows.value = [...rows.value, newRow(rank, role.wengineId || 'none', role.refine)].sort((a, b) => a.rank - b.rank)
  if (!baseline.value) baseline.value = rows.value[0]?.id ?? ''
}

function filterWeaponItem(item: Record<string, unknown>) {
  return (!weaponRoleFilter.value || item.profession === weaponRoleFilter.value)
    && (!weaponRarityFilter.value || item.rarity === weaponRarityFilter.value)
}

function onWeaponChip(id: string) {
  const [kind, value] = id.split('-')
  if (!value) return
  const filter = kind === 'role' ? weaponRoleFilter : weaponRarityFilter
  filter.value = filter.value === value ? '' : value
}

watch(weaponPickerOpen, open => {
  if (!open) return
  const profession = testRole.value?.profession
  weaponRoleFilter.value = weaponItems.value.some(item => item.profession === profession) ? profession ?? '' : ''
  weaponRarityFilter.value = ''
})
watch(() => [props.suspended, testRole.value?.id], ([suspended, id]) => {
  if (suspended || !id) {
    weaponPickerOpen.value = false
    settingsOpen.value = false
  }
})

function addWeapons(ids: readonly string[]) {
  const role = testRole.value
  if (mode.value !== 'wengine' || !props.open || !role || props.suspended || running.value) return
  const known = new Set(weaponItems.value.map(item => item.id))
  const taken = new Set(addedWeaponIds.value)
  const additions: FixedDamageComparisonRow[] = []
  for (const id of ids) {
    if (taken.has(id) || (id !== 'none' && !known.has(id))) continue
    taken.add(id)
    additions.push(newRow(role.rank, id, id === role.wengineId && id !== 'none' ? role.refine : 1))
  }
  if (!additions.length) return
  rows.value = [...rows.value, ...additions]
  if (!baseline.value) baseline.value = rows.value[0]?.id ?? ''
}

function rowName(row: FixedDamageComparisonRow, captured = false) {
  if (mode.value === 'rank') return `${row.rank} 影`
  if (mode.value === 'refine') return `精 ${row.refine}`
  const name = captured ? weaponNames.value.get(row.wengineId) : props.wengines.find(item => item.id === row.wengineId)?.name
  return row.wengineId === 'none' ? '无音擎' : `${name || row.wengineId} · ${row.refine} 精`
}

const inputKey = computed(() => JSON.stringify({
  rows: rows.value,
  refinementFlow: mode.value === 'refine' ? defaultFlow.value : null,
  optimization: useOptimization.value ? [optStart.value, optBudget.value, { ...optionPreset.value, budget: optBudget.value }] : null,
}))
watch(inputKey, () => {
  if (ranRows.value.length) {
    stop()
    stale.value = true
  }
})
const currentFingerprint = computed(() => !props.suspended && changeBasis.value
  ? props.fingerprint(changeBasis.value.flowIds, changeBasis.value.slot) : null)
watch(currentFingerprint, key => {
  if (key !== null && changeBasis.value?.key !== key) {
    stop()
    stale.value = true
  }
})
watch(() => props.session, () => { clearSession(); if (props.open && !props.suspended) init() })
watch(() => [props.open, props.suspended, props.roles.length, props.flows.length], async () => {
  if (!props.open) {
    weaponPickerOpen.value = false
    stop()
    eventDetail.value = null
    if (props.arcade) {
      settingsOpen.value = contextOpen.value = false
      closeDetails()
    }
    return
  }
  if (props.suspended) return
  init()
}, { immediate: true })
watch(() => props.open, async open => {
  if (open) { await nextTick(); heading.value?.focus({ preventScroll: true }) }
})
onBeforeUnmount(stop)

function paint() {
  return new Promise<void>(resolve => setTimeout(resolve, 0))
}

async function start() {
  const role = testRole.value
  if (!role || !canStart.value || running.value) return
  const preset = optionPreset.value
  const budget = optBudget.value
  const settings: DamageComparisonOptimizationSettings | null = preset && budget !== '' ? snapshotCalculationInput({
    ...preset, startFrom: optStart.value, budget,
  }) : null
  clearResults()
  if (props.arcade) configOpen.value = false
  reportSettings.value = settings
  savedOptimizationLabels.value = new Map([...settings?.entries ?? [], ...settings?.custom ?? []].map(entry => [entry.id, entry.label]))
  const mine = ++runToken
  const controller = new AbortController()
  runController = controller
  const slot = role.slot
  const contextSlot = props.activeSlot
  const refinementOnly = mode.value === 'refine'
  const pending = rows.value.map(row => {
    if (refinementOnly) return { ...row, rank: role.rank, wengineId: role.wengineId, flowId: defaultFlow.value }
    if (mode.value === 'rank') return { ...row, wengineId: role.wengineId || 'none', refine: role.refine }
    return { ...row, rank: role.rank }
  })
  const flowIds = [...new Set(pending.map(row => row.flowId))]
  const key = props.fingerprint(flowIds, contextSlot)
  const current = props.capture(flowIds, contextSlot)
  // A cached affix result may be reusable only for the originally equipped refinement.
  // All five rows must use the same configured panels, including the unchanged refinement.
  const captured = refinementOnly ? {
    ...current,
    flows: current.flows.map(flow => ({ ...flow, panelOverride: undefined, panelNotice: undefined })),
  } : current
  const enemy = captured.context.enemyInput
  reportContext.value = {
    enemy: [enemy.bossName || `敌人 Lv.${enemy.level}`, ...(captured.context.environmentBuffs ?? []).map(buff => buff.name)].join(' · '),
    roles: props.roles.map(member => {
      const memberSlot = captured.context.teamSlots[member.slot]
      const discs = [memberSlot?.fourPieceDriveDiscId, memberSlot?.twoPieceDriveDiscId, ...additionalPairs(memberSlot?.discBuild)]
        .map(id => captured.context.driveDiscs.find(disc => disc.id === id)?.name).filter((name): name is string => Boolean(name))
      const weapon = props.wengines.find(item => item.id === member.wengineId)?.name ?? '无音擎'
      const weaponLabel = refinementOnly && member.slot === slot ? `${weapon} · 精 1～5`
        : member.wengineId === 'none' ? weapon : `${weapon} · ${member.refine} 精`
      return { name: member.name, rank: member.rank, weapon: weaponLabel, discs, tested: member.slot === slot }
    }),
  }
  const initialStatus: Record<string, Status> = {}
  ranRows.value = pending
  running.value = true
  teamNames.value = new Map(props.roles.map(role => [role.slot, role.name]))
  weaponNames.value = new Map(props.wengines.map(item => [item.id, item.name]))
  changeBasis.value = { key, flowIds, slot: contextSlot }
  for (const row of pending) {
    if (mine !== runToken) return
    currentRowId.value = row.id
    optimizationProgress.value = ''
    await paint()
    if (mine !== runToken) return
    try {
      let lastProgressAt = 0
      const result = settings
        ? await optimizeDamageComparisonRow(captured, slot, row, settings, {
          signal: controller.signal,
          onProgress: progress => {
            const now = performance.now()
            if (mine !== runToken || now - lastProgressAt < 120) return
            optimizationProgress.value = progress.phase === 'done' ? '核对候选配装' :
              AFFIX_PHASE_LABELS[progress.phase] + ' · 本轮已试算 ' + progress.engineCalls + ' 次'
            lastProgressAt = now
          },
        })
        : await calculateFixedDamageComparisonRowAsync(captured, slot, row, controller.signal)
      if (!result) return
      initialStatus[row.id] = { kind: 'done', result }
    } catch (error) {
      const reason = error instanceof Error ? error.message : '结算失败'
      const conflict = /^预算不足，主属性冲突占用 (\d+) 档$/.exec(reason)
      initialStatus[row.id] = { kind: 'failed', reason: settings && conflict
        ? `总预算 ${settings.budget} 条，主副属性冲突需占用 ${conflict[1]} 条。请增加总词条预算。` : reason }
    }
    if (mine !== runToken) return
    statuses.value = { ...initialStatus }
  }
  if (mine === runToken) {
    runController = null
    optimizationProgress.value = ''
    currentRowId.value = ''
    running.value = false
  }
}

function totalFor(id: string | undefined): number | null {
  const status = id ? statuses.value[id] : null
  if (status?.kind !== 'done') return null
  const analysis = status.result.analysis
  return analysis.slots.filter(part => includesSlot(part.slotIndex)).reduce((sum, part) => sum + part.total, 0)
}

function deltaFrom(rowId: string, fromId: string | undefined): string {
  if (rowId === fromId || displayRows.value.length < 2) return '—'
  const current = totalFor(rowId)
  const base = totalFor(fromId)
  return current == null || base == null ? '—' : damageComparisonDelta(current, base)
}

const maxTotal = computed(() => Math.max(1, ...displayRows.value.map(row => totalFor(row.id) ?? 0)))
const segmentColors = ['#70a9b5', '#a987bd', '#83a881']
function barSegments(result: FixedDamageComparisonResult) {
  return result.analysis.slots.filter(slot => slot.total > 0 && includesSlot(slot.slotIndex))
}

function report(id: string) {
  const status = statuses.value[id]
  return status?.kind === 'done' ? status.result : undefined
}
function includesSlot(slot: number) {
  return scope.value.length === 0 || scope.value.includes(slot)
}
function toggleSlot(slot: number) {
  scope.value = scope.value.includes(slot) ? scope.value.filter(item => item !== slot) : [...scope.value, slot]
}
function allocationFor(id: string): OptimizedDamageComparisonResult | null {
  const item = report(id)
  return item && 'allocation' in item ? item as OptimizedDamageComparisonResult : null
}
function budgetSummary(id: string) {
  const result = allocationFor(id)
  const settings = reportSettings.value
  if (!result || !settings) return ''
  const { allocation, startFrom, totalBudget, fixedMainExtraCost } = result
  const entries = [...settings.entries, ...settings.custom ?? []]
  const subs = entries.filter(entry => entry.group === '副词条')
  const count = subs.reduce((sum, entry) => sum + (allocation.rollsByEntryId[entry.id] ?? 0), 0)
  if (startFrom === 'append') return `新增预算 ${totalBudget} 条 · 实际追加 ${count} 条 · 已用预算 ${allocation.usedRolls} 条`
  // 重建的已用预算包含主副冲突，重新分配则单独返回该成本。
  const used = allocation.usedRolls + fixedMainExtraCost
  const subCost = subs.reduce((sum, entry) => sum +
    (allocation.rollsByEntryId[entry.id] ?? 0) * Math.max(1, entry.rollCost), 0)
  const conflict = startFrom === 'rebuild' ? used - subCost : fixedMainExtraCost
  return `总预算 ${totalBudget} 条 · 冲突占用 ${conflict} 条 · 实际分配副词条 ${count} 条` +
    (used < totalBudget ? ` · 未用预算 ${totalBudget - used} 条` : '')
}
function allocationNames(id: string) {
  const result = allocationFor(id)
  return result ? Object.entries(result.allocation.rollsByEntryId).filter(([, count]) => count > 0)
    .map(([entry, count]) => `${savedOptimizationLabels.value.get(entry) ?? entry} × ${count}`).join('、') : ''
}
function toggleExpanded(id: string) {
  expanded.value = expanded.value.includes(id) ? expanded.value.filter(item => item !== id) : [...expanded.value, id]
  if (detailRowId.value === id && !expanded.value.includes(id)) eventDetail.value = null
}
function showEvent(rowId: string, hitId: string) {
  detailRowId.value = rowId
  eventDetail.value = report(rowId)?.detail(hitId) ?? null
}
function damageTypes(rowId: string) {
  return skillFlowDamageSlices(report(rowId)?.analysis.lines.filter(line => includesSlot(line.slotIndex)) ?? [], 'type')
}
function skillSummary(rowId: string) {
  const current = report(rowId)
  if (!current) return []
  const reference = report(baseline.value)
  const lines = skillFlowSkillContributions(current.analysis, null).filter(item => includesSlot(item.slotIndex))
  const baseLines = reference ? skillFlowSkillContributions(reference.analysis, null).filter(item => includesSlot(item.slotIndex)) : []
  const base = new Map(baseLines.map(item => [item.id, item]))
  const currentIds = new Set(lines.map(item => item.id))
  const scopedTotal = totalFor(rowId) ?? 0
  return [
    ...lines.map(item => {
      const other = base.get(item.id)
      return { ...item, fraction: scopedTotal > 0 ? `${(item.total / scopedTotal * 100).toFixed(2)}%` : '—',
        difference: rowId === baseline.value || !reference ? '—' : other ? damageComparisonDelta(item.total, other.total) : '新增' }
    }),
    ...baseLines.filter(item => !currentIds.has(item.id)).map(item => ({ ...item, count: 0, total: 0, fraction: '—', difference: '移除' })),
  ]
}
</script>

<template>
  <section v-show="open" class="fixed-comparison" :class="{ 'trial-show-report': arcade && ranRows.length && !configOpen }" aria-label="伤害对比">
    <header class="comparison-head">
      <h4 ref="heading" tabindex="-1">
        <ArcadeIcon v-if="arcade" name="stat" />
        {{ arcade ? '影画与音擎试算' : '伤害对比' }}
        <small>{{ useOptimization ? theoryModeNames[optStart] : '固定配装' }}</small>
        <SolverLimitBadge v-if="arcade && optionPreset && rollEditor" placement="report"
          :limits="optionPreset.attributeLimits" :editor="rollEditor" :stale="stale" />
      </h4>
      <button v-if="arcade && ranRows.length" class="arc-trial-switch" type="button" @click="configOpen = !configOpen">
        {{ configOpen ? '查看报告' : '调整配置' }}
      </button>
      <button type="button" @click="stop(); emit('close')">{{ arcade ? '返回流程伤害' : '返回伤害统计' }}</button>
    </header>
    <div class="arc-trial-setup">
      <p v-if="!roles.length">请先在计算页配队。</p>
      <p v-else-if="selectedSlot !== null && !testRole" class="notice">原测试角色已不在该槽位，请重选角色。</p>
      <button v-if="!arcade" type="button" class="config-toggle" :aria-expanded="configOpen" @click="configOpen = !configOpen">{{ configOpen ? '收起对比配置' : '展开对比配置' }}</button>
      <fieldset v-show="arcade || configOpen" :disabled="running || suspended" class="comparison-controls">
        <label>对比角色
          <select v-model="roleControl">
            <option value="" disabled>请选择角色</option>
            <option v-for="role in roles" :key="role.slot" :value="role.slot">{{ role.name }}</option>
          </select>
        </label>
        <label>对比项目
          <select v-model="mode" @change="resetRows">
            <option value="rank">影画对比</option><option value="wengine">音擎对比</option><option value="refine">音擎提升</option>
          </select>
        </label>
        <label>{{ mode === 'refine' ? '流程' : '默认流程' }}
          <select v-model="defaultFlow">
            <option value="" disabled>请选择流程</option>
            <option v-if="defaultFlow && !flows.some(flow => flow.id === defaultFlow)" :value="defaultFlow" disabled>原流程不可用</option>
            <option v-for="flow in flows" :key="flow.id" :value="flow.id">{{ flow.name }}</option>
          </select>
        </label>
        <button v-if="mode !== 'refine'" type="button" :disabled="!flows.some(flow => flow.id === defaultFlow)" @click="rows.forEach(row => { row.flowId = defaultFlow })">应用到全部</button>
        <div v-if="mode === 'rank' && testRole" class="rank-selector">
          <template v-if="arcade">
            <h5>影画与流程 <small>已选 {{ rows.length }} / 7</small></h5>
            <div class="arc-rank-options">
              <div v-for="{ rank, row } in rankChoices" :key="rank" class="arc-rank-choice" :class="{ selected: row }">
                <label>
                  <input type="checkbox" :checked="!!row" @change="setRank(rank, ($event.target as HTMLInputElement).checked)">
                  {{ rank }} 影
                </label>
                <select v-if="row" v-model="row.flowId" :aria-label="`${rank} 影的流程`"
                  :title="flows.find(flow => flow.id === row.flowId)?.name"
                  :class="{ notice: !flows.some(flow => flow.id === row.flowId) }">
                  <option value="" disabled>请选择流程</option>
                  <option v-if="row.flowId && !flows.some(flow => flow.id === row.flowId)" :value="row.flowId" disabled>原流程不可用</option>
                  <option v-for="flow in flows" :key="flow.id" :value="flow.id">{{ flow.name }}</option>
                </select>
                <select v-else disabled :aria-label="`${rank} 影的流程`">
                  <option>{{ flows.find(flow => flow.id === defaultFlow)?.name || '未选择' }}</option>
                </select>
              </div>
            </div>
          </template>
          <template v-else>
            <label v-for="rank in 7" :key="rank">
              <input type="checkbox" :checked="rows.some(row => row.rank === rank - 1)" @change="setRank(rank - 1, ($event.target as HTMLInputElement).checked)">
              {{ rank - 1 }} 影
            </label>
          </template>
          <button type="button" @click="Array.from({ length: 7 }, (_, rank) => setRank(rank, true))">全选</button>
          <button type="button" @click="rows = []; baseline = ''">清空选择</button>
        </div>
        <div v-else-if="testRole && mode === 'wengine'" :class="arcade ? 'arc-engine-setup' : 'classic-picker-wrap'">
          <h5 v-if="arcade">音擎与流程 <small>已选 {{ rows.length }} 项</small></h5>
          <EquipPickerModal
            v-model:open="weaponPickerOpen"
            :arcade="arcade"
            title="添加音擎"
            trigger-label="添加音擎"
            search-placeholder="搜索音擎…"
            empty-text="无匹配音擎"
            :items="weaponItems"
            :item-filter="filterWeaponItem"
            :chip-groups="weaponChipGroups"
            :disabled-ids="addedWeaponIds"
            allow-none
            none-label="无音擎"
            multi-select
            @chip-click="onWeaponChip"
            @select-many="addWeapons"
          />
          <div v-if="arcade && rows.length" class="arc-engine-grid">
            <div v-for="{ row, avatar, name } in weaponCards" :key="row.id" class="arc-engine-card">
              <div class="arc-engine-name">
                <CalculatorAvatar v-if="avatar" :avatar-image="avatar" :name="name" />
                <strong :title="name">{{ name }}</strong>
                <button type="button" :aria-label="'移除' + name" @click="removeRow(row.id)">×</button>
              </div>
              <label v-if="row.wengineId !== 'none'">精炼
                <select v-model.number="row.refine" :aria-label="name + '的精炼'">
                  <option v-for="level in 5" :key="level" :value="level">{{ level }} 精</option>
                </select>
              </label>
              <label>流程
                <select v-model="row.flowId" :aria-label="name + '的流程'">
                  <option value="" disabled>请选择流程</option>
                  <option v-if="row.flowId && !flows.some(flow => flow.id === row.flowId)" :value="row.flowId" disabled>原流程不可用</option>
                  <option v-for="flow in flows" :key="flow.id" :value="flow.id">{{ flow.name }}</option>
                </select>
              </label>
            </div>
          </div>
        </div>
        <div v-if="arcade && mode === 'refine'" class="arc-engine-setup">
          <template v-if="equippedComparisonWeapon">
            <h5>精炼提升</h5>
            <div class="arc-engine-name">
              <CalculatorAvatar v-if="equippedComparisonWeapon.avatar_image" :avatar-image="equippedComparisonWeapon.avatar_image" :name="equippedComparisonWeapon.name" />
              <strong>{{ equippedComparisonWeapon.name }}</strong>当前 {{ testRole?.refine }} 精
            </div>
            <div class="arc-refine-grid">
              <div v-for="level in 5" :key="level"><strong>{{ level }} 精</strong>{{ level === 1 ? '基准' : '对比' }}</div>
            </div>
          </template>
          <span v-else class="notice">请先给对比角色装备可用音擎。</span>
        </div>
        <div v-else-if="mode === 'refine'" class="comparison-row">
          <span v-if="equippedComparisonWeapon">{{ equippedComparisonWeapon.name }} · 精 1～5 · 使用角色配置面板</span>
          <span v-else class="notice">请先给对比角色装备可用音擎。</span>
        </div>
        <div v-for="row in (!arcade && mode !== 'refine' ? rows : [])" :key="row.id" class="comparison-row">
          <strong>{{ rowName(row) }}</strong>
          <label v-if="mode === 'wengine' && row.wengineId !== 'none'">精炼
            <select v-model.number="row.refine">
              <option v-for="refine in 5" :key="refine" :value="refine">{{ refine }} 精</option>
            </select>
          </label>
          <label :aria-label="`${rowName(row)}的流程`">流程
            <select v-model="row.flowId">
              <option value="" disabled>请选择流程</option>
              <option v-if="row.flowId && !flows.some(flow => flow.id === row.flowId)" :value="row.flowId" disabled>原流程不可用</option>
              <option v-for="flow in flows" :key="flow.id" :value="flow.id">{{ flow.name }}</option>
            </select>
          </label>
          <button v-if="mode === 'wengine'" type="button" @click="removeRow(row.id)">移除</button>
        </div>
        <div v-if="affixPreset" class="comparison-affix-options">
          <label>
            <input v-model="optimizationOpen" type="checkbox">
            逐项优化配装（试算）
          </label>
          <span v-if="!optimizationOpen && !arcade">沿用当前配装，不重新分配词条。</span>
          <template v-if="optimizationOpen">
            <label>求解方式
              <select v-model="optStart"><option value="append">追加词条</option><option value="reallocate">重新分配</option><option value="rebuild">重建配装</option></select>
            </label>
            <label>{{ budgetLabel(optStart) }} <input v-model.number="optBudget" type="number" :aria-invalid="!validBudget" placeholder="1～60" required min="1" max="60" step="1"></label>
            <span v-if="!validBudget" class="notice" role="alert">{{ arcade ? '请输入 1～60 的整数' : '请填写' + budgetLabel(optStart) + '（1～60 的整数）。' }}</span>
            <span v-else-if="rollEditor?.issue" class="notice roll-issue" role="alert">请调整词条数量</span>
            <button v-if="arcade && optionPreset" type="button" class="arc-solver-btn" :disabled="!testRole"
              :aria-label="rollEditor?.issue ? '求解设置，请调整词条数量' : undefined"
              aria-haspopup="dialog" @click="settingsOpen = true">
              <template v-if="rollEditor?.issue && validBudget"><b class="roll-alert">!</b>调整约束</template>
              <template v-else><ArcadeIcon name="gear" :size="15" />求解设置</template>
            </button>
            <ArcadeLayer :inline="!arcade" :open="settingsOpen" kind="sheet" title="求解设置" icon="gear" @close="settingsOpen = false">
              <div v-if="arcade && searchEditor && optionPreset" class="arc-search-editor">
                <div class="arc-search-summary">
                  <strong>{{ testRole?.name }} · {{ theoryModeNames[optStart] }}</strong>
                  <InfoTip label="求解设置说明" title="本次试算" :items="solverHelp" />
                  <span>{{ budgetLabel(optStart) }} {{ optBudget || '—' }} · {{ rows.length }} 项</span>
                </div>
                <div v-if="optStart === 'rebuild'" class="arc-search-locks">四件套 / 两件套 · <DiscSetText :text="optionPreset.locks ?? '自动 / 自动'" /></div>
                <fieldset :disabled="searchEditor.busy">
                  <GearLimits v-if="testRole" :key="selectedAgent"
                    :agent-name="testRole.name" :fields="searchEditor.limitFields" :stale="stale"
                    :roll-editor="rollEditor" @update:roll-limits="searchEditor.setRollLimits(selectedAgent, optStart, $event)"
                    :model-value="optionPreset.attributeLimits ?? []"
                    @update:model-value="searchEditor.setAttributeLimits(selectedAgent, $event)" />
                  <div class="arc-search-controls">
                    <label>词条库
                      <select :value="searchEditor.libraryId" @change="searchEditor.selectLibrary">
                        <option v-for="lib in searchEditor.libraries" :key="lib.id" :value="lib.id">{{ lib.name }}</option>
                      </select>
                    </label>
                    <label>搜索预设
                      <select :value="searchEditor.preset" @change="searchEditor.changePreset">
                        <option v-for="id in searchEditor.presets" :key="id" :value="id">{{ AFFIX_SEARCH_PRESET_LABELS[id] }}</option>
                      </select>
                    </label>
                    <label v-if="optStart !== 'append'">每处冲突占用
                      <input type="number" min="0" max="20" :value="optionPreset.extraCost" @change="searchEditor.setGameExtraCost(($event.target as HTMLInputElement).valueAsNumber)">
                    </label>
                  </div>
                  <span v-if="searchEditor.error" role="alert">{{ searchEditor.error }}</span>
                  <AffixSearchAdvancedModal inline open :mode="optStart" :preset="searchEditor.preset" :params="searchEditor.params" @update="searchEditor.update" />
                </fieldset>
              </div>
              <span v-else-if="optionPreset" class="solver-preset">{{ optionPreset.libraryName }} · {{ presetName }} · 属性约束 {{ optionPreset.attributeLimits?.length || 0 }} 项</span>
              <div v-if="!arcade || !searchEditor" class="mode-guidance" aria-live="polite">
                <h4 v-if="arcade">{{ theoryModeNames[optStart] }} · {{ budgetLabel(optStart) }} {{ optBudget || '—' }}</h4>
                  <div>{{ modeHelp[optStart] }}<template v-if="optStart === 'rebuild'"> 四件套 / 两件套 · {{ optionPreset?.locks }}</template></div>
                  <div v-if="optStart !== 'append'">先从总预算扣除主副属性冲突占用，每处 {{ optionPreset?.extraCost ?? 1 }} 条<template v-if="!arcade">，可在配装分析中调整</template>。</div>
                  <div>共 {{ rows.length }} 项。每项只调整对比角色，以所选流程的全队总伤害为目标。结果仅用于本次报告。</div>
                </div>
              <details v-if="optionPreset && !(arcade && searchEditor)" class="report-breakdown">
                <summary>查看求解设置</summary>
                <p>在配装分析中修改。初筛 {{ optionPreset.initialCandidateThreshold }}，每组保底 {{ optionPreset.initialCandidateFloor }}，路线保留比例 {{ optionPreset.routeRetentionRatio }}，保留 {{ optionPreset.minRetainedRoutes }}～{{ optionPreset.maxRetainedRoutes }} 条。</p>
                <p>拟合 {{ optionPreset.fitRounds }} 轮，精修 {{ optionPreset.polishPasses }} 轮。<template v-if="optionPreset.beamWidth">逐档搜索每档最多保留 {{ optionPreset.beamWidth }} 条。</template><template v-if="optStart !== 'append'">每个冲突占用 {{ optionPreset.extraCost }} 档。</template></p>
                <p v-if="optStart === 'rebuild'">套装优化 {{ optionPreset.setRounds }} 轮，交叉比较前 {{ optionPreset.setTop }} 名，试分配 {{ optionPreset.setRefits }} 组。</p>
              </details>
            </ArcadeLayer>
          </template>
        </div>
      </fieldset>

      <div class="comparison-actions">
        <button v-if="!running" type="button" class="primary" :disabled="!canStart" @click="start">
          {{ ranRows.length ? '重新计算' : '开始计算' }}
        </button>
        <button v-else type="button" @click="stop">停止计算</button>
        <span v-if="mode === 'refine'">基准：精 1</span>
        <label v-else-if="rows.length">基准
          <select v-model="baseline">
            <option v-for="row in rows" :key="row.id" :value="row.id">{{ rowName(row) }}</option>
          </select>
        </label>
        <label v-if="(arcade || ranRows.length) && mode === 'wengine'" :style="!ranRows.length ? { visibility: 'hidden' } : undefined">排序
          <select v-model="sortByDamage"><option :value="false">加入顺序</option><option :value="true">伤害从高到低</option></select>
        </label>
        <span v-if="arcade || running || stale" role="status" :class="{ notice: stale && !running }"
          :title="arcade ? comparisonStatus : undefined">{{ comparisonStatus }}</span>
      </div>
    </div>
    <div v-if="arcade && !ranRows.length" class="arc-trial-empty">
      <ArcadeIcon name="stat" :size="46" />
      <h4>试算报告</h4>
      <p>{{ mode === 'rank' ? '勾选要比较的影画' : mode === 'wengine' ? '添加音擎，选择精炼等级' : '比较当前音擎从精 1 到精 5 的提升' }}，点击「开始计算」查看各项伤害和差值。</p>
      <p>试算保留当前方案的配装和流程。</p>
    </div>

    <div v-if="ranRows.length" class="comparison-report" aria-label="伤害对比报告">
      <ArcadeLayer v-if="reportContext" :inline="!arcade" :open="contextOpen" title="本次试算配置" kind="sheet" icon="gear" @close="contextOpen = false">
        <div class="report-context">
          <strong>{{ reportContext.enemy }}</strong><span v-if="reportSettings"> · 各项独立求优（试算） · {{ theoryModeNames[reportSettings.startFrom] }} · {{ reportSettings.libraryName }} · {{ budgetLabel(reportSettings.startFrom) }} {{ reportSettings.budget }} 条</span>
          <div v-if="reportSettings">各项分别按全队总伤害优化。较基准的变化包含配装调整的影响。切换查看范围只改变统计结果。</div>
          <div v-if="reportSettings?.rollLimits?.length">
            {{ reportSettings.startFrom === 'append' ? '新增副词条' : '副词条总数' }} ·
            {{ reportSettings.rollLimits.map(rule =>
              (savedOptimizationLabels.get(rule.entryId) ?? rule.entryId) + ' ' + rollLimitLabels[rule.mode] + ' ' + rule.count + ' 档').join('、') }}
          </div>
          <ul>
            <li v-for="role in reportContext.roles" :key="role.name">
              {{ role.name }}{{ role.tested ? '（对比角色）' : '' }} · {{ role.tested && mode === 'rank' ? '影画按项' : `${role.rank} 影` }}
              · {{ role.tested && mode === 'wengine' ? '音擎按项' : role.weapon }}
              <template v-if="role.tested && reportSettings?.startFrom === 'rebuild'"> · 套装按项</template>
              <template v-else-if="role.discs.length"> ·
                <DiscSetText v-if="arcade" :text="role.discs.join(' / ')" />
                <template v-else>{{ role.discs.join(' / ') }}</template>
              </template>
            </li>
          </ul>
        </div>
      </ArcadeLayer>
      <div class="comparison-actions" aria-label="报告查看范围">
        <span :class="{ 'arc-stale-label': arcade && stale }">{{ arcade && stale ? '上次结果' : '查看范围' }}</span>
        <button type="button" :aria-pressed="scope.length === 0" @click="scope = []">全队</button>
        <button v-for="[slot, name] in teamNames" :key="slot" type="button" :aria-pressed="scope.includes(slot)" @click="toggleSlot(slot)">{{ name }}</button>
        <button v-if="arcade && reportContext" type="button" @click="contextOpen = true">试算配置</button>
        <button :disabled="arcade && !completedCount" type="button" @click="expanded = ranRows.filter(row => report(row.id)).map(row => row.id)">{{ arcade ? '全部明细' : '全部展开' }}</button>
        <button v-if="!arcade" type="button" @click="expanded = []; eventDetail = null">全部收起</button>
      </div>
      <ArcadeLayer v-if="arcade" :open="!!expanded.length" title="试算明细" icon="list" @close="closeDetails">
        <nav class="arc-tabs" aria-label="试算内容">
          <button v-for="tab in ['事件明细', '伤害构成', '招式对比', ...(reportSettings ? ['词条分配'] : [])]"
            :key="tab" type="button" :aria-pressed="detailTab === tab" @click="detailTab = tab">{{ tab }}</button>
        </nav>
        <div ref="reportHost" class="arc-trial-details" />
      </ArcadeLayer>
      <article v-for="(row, index) in displayRows" :key="row.id" class="result-card" :class="{ 'arc-baseline': arcade && row.id === baseline }">
        <header class="result-head">
          <strong>{{ rowName(row, true) }}</strong>
          <span>{{ report(row.id)?.flowName || flows.find(flow => flow.id === row.flowId)?.name || '流程不可用' }}</span>
          <span v-if="baselineRow && row.flowId !== baselineRow.flowId">与基准流程不同</span>
          <span v-if="row.id === baseline">基准</span>
        </header>
        <template v-if="report(row.id)">
          <div class="result-numbers">
            <strong>{{ formatNumber(totalFor(row.id) ?? 0) }}</strong>
            <span>较基准 {{ deltaFrom(row.id, baseline) }}</span>
            <span v-if="mode === 'rank' && index">较 {{ displayRows[index - 1]?.rank }} 影 {{ deltaFrom(row.id, displayRows[index - 1]?.id) }}</span>
          </div>
          <div class="damage-bar" aria-hidden="true">
            <span v-for="part in barSegments(report(row.id)!)" :key="part.slotIndex" :style="{ width: `${100 * part.total / maxTotal}%`, backgroundColor: segmentColors[part.slotIndex % segmentColors.length] }"></span>
          </div>
          <span v-if="report(row.id)?.panelNotice" class="notice">{{ report(row.id)?.panelNotice }}</span>
          <div v-if="allocationFor(row.id)" class="budget-summary">{{ budgetSummary(row.id) }}</div>
          <button type="button" :aria-expanded="expanded.includes(row.id)" @click="toggleExpanded(row.id)">{{ expanded.includes(row.id) ? '收起' : '查看' }}事件详情</button>
          <Teleport v-if="expanded.includes(row.id)" :disabled="!arcade" :to="reportHost || 'body'">
            <h4 v-if="arcade">{{ rowName(row, true) }} · {{ report(row.id)?.flowName }} · {{ formatNumber(totalFor(row.id) ?? 0) }}</h4>
            <p>面板：{{ report(row.id)?.sourceLabel }}<template v-if="!allocationFor(row.id)"> · 未求优</template></p>
            <details v-if="allocationFor(row.id) && (!arcade || detailTab === '词条分配')" :open="arcade || undefined" class="report-breakdown">
              <summary>词条分配</summary>
              <p v-if="conditionSummary(allocationFor(row.id))">{{ conditionSummary(allocationFor(row.id)) }}</p>
              <p v-if="allocationFor(row.id)?.sets">
                <DiscSetText v-if="arcade" :text="allocationFor(row.id)?.sets ?? ''" />
                <template v-else>{{ allocationFor(row.id)?.sets }}</template>
              </p>
              <p>{{ allocationNames(row.id) || '未分配副词条' }}</p>
            </details>
            <details v-if="!arcade || detailTab === '伤害构成'" :open="arcade || undefined" class="report-breakdown">
              <summary>伤害构成</summary>
              <ul>
                <li v-for="slice in damageTypes(row.id)" :key="slice.id">
                  <span>{{ slice.name }}</span> · <b>{{ formatNumber(slice.total) }}</b> · {{ (slice.ratio * 100).toFixed(2) }}%
                </li>
              </ul>
              <p v-if="!damageTypes(row.id).length">暂无非零贡献。</p>
            </details>
            <details v-if="!arcade || detailTab === '招式对比'" :open="arcade || undefined" class="report-breakdown">
              <summary>招式对比</summary>
              <ul>
                <li v-for="skill in skillSummary(row.id)" :key="skill.id">
                  {{ teamNames.get(skill.slotIndex) }} · {{ skill.name }} × {{ skill.count }}
                  · {{ formatNumber(skill.total) }} · 占比 {{ skill.fraction }} · 较基准 {{ skill.difference }}
                </li>
              </ul>
            </details>
            <ul v-if="!arcade || detailTab === '事件明细'" class="event-list">
              <li v-for="slot in report(row.id)?.analysis.slots.filter(slot => slot.lines.length && includesSlot(slot.slotIndex))" :key="slot.slotIndex">
                <strong>{{ teamNames.get(slot.slotIndex) }} · {{ formatNumber(slot.total) }}</strong>
                <ul>
                  <li v-for="line in slot.lines" :key="line.hit.id">
                    <span v-if="arcade">
                      <b>{{ line.hit.skill.name }}</b>
                      {{ formatNumber(report(row.id)?.perHits[line.hit.id] ?? 0) }} × {{ line.hit.count }} = <strong>{{ formatNumber(line.total) }}</strong>
                    </span>
                    <template v-else>{{ line.hit.skill.name }} · {{ formatNumber(report(row.id)?.perHits[line.hit.id] ?? 0) }} × {{ line.hit.count }} = {{ formatNumber(line.total) }}</template>
                    <button v-if="line.hit.count > 0" type="button" @click="showEvent(row.id, line.hit.id)">查看结算</button>
                  </li>
                </ul>
              </li>
            </ul>
            <ArcadeLayer v-if="eventDetail && detailRowId === row.id" :inline="!arcade" open
              kind="sheet" :title="'计算过程 · ' + rowName(row, true)" icon="stat" @close="eventDetail = null">
              <button v-if="!arcade" type="button" @click="eventDetail = null">收起结算</button>
              <FlowCalculationDetail :calculation="eventDetail" :arcade="arcade" />
            </ArcadeLayer>
          </Teleport>
        </template>
        <p v-else-if="statuses[row.id]?.kind === 'failed'" class="notice">{{ (statuses[row.id] as { reason: string }).reason }}</p>
        <p v-else>{{ statuses[row.id]?.kind === 'stopped' ? '已停止' : currentRowId === row.id ? '正在结算' : '待计算' }}</p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.arc-trial-setup { display: contents }
.fixed-comparison { display: grid; gap: 0.85rem; padding: 0.8rem 0; }
.comparison-head, .comparison-controls, .comparison-actions, .rank-selector, .comparison-row, .result-head, .result-numbers {
  display: flex; flex-wrap: wrap; align-items: center; gap: 0.45rem 0.8rem;
}
.comparison-head { justify-content: space-between; }
.comparison-head h4 { margin: 0; font-size: 1rem; }
.comparison-head small, .result-head span { opacity: 0.76; font-size: 0.85em; margin-inline-start: 0.3em; }
.comparison-controls { border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 0.5rem; padding: 0.7rem; min-width: 0; margin: 0; }
.comparison-controls label, .comparison-actions label { display: inline-flex; gap: 0.3rem; align-items: center; max-width: 100%; }
.classic-picker-wrap { display: contents; }
.rank-selector, .comparison-row { width: 100%; }
.comparison-affix-options { display: flex; align-items: center; flex-wrap: wrap; width: 100%; gap: 0.5em; padding-top: 0.5em; }
.mode-guidance { flex-basis: 100%; line-height: 1.6; }
.arc-search-summary {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; margin-bottom: 12px;
  font-size: 15px; font-weight: 800; color: var(--arc-ink);
}
.arc-search-summary > span:last-child {
  margin-left: auto; color: var(--arc-secondary); font-size: 13px; font-weight: 750;
}
.arc-search-locks { font-size: 13px; margin-bottom: 12px; overflow-wrap: anywhere }
.budget-summary { font-size: 0.92em; line-height: 1.6; }
.comparison-affix-options input[type='number'] { max-width: 5em; }
.roll-alert {
  display: inline-grid; place-items: center; width: 15px; height: 15px;
  border-radius: 50%; background: #ffe327; color: #191a1c; font: 950 12px/1 sans-serif;
}
@container trial (max-width: 398px) {
  /* 窄屏由求解设置按钮原位提示，避免错误额外占一行。 */
  .comparison-affix-options .roll-issue { display: none }
}
.comparison-row strong { min-width: 3em; overflow-wrap: anywhere; }
.fixed-comparison select, .fixed-comparison button { font: inherit; color: inherit; background: transparent; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: 0.3rem; padding: 0.25rem 0.5rem; max-width: 100%; }
.fixed-comparison select { color-scheme: light dark; }
.fixed-comparison button:not(:disabled) { cursor: pointer; }
.fixed-comparison button:disabled { opacity: 0.5; }
.fixed-comparison .primary { background: #315b6d; border-color: #315b6d; color: white; }
.comparison-report { display: grid; gap: 0.55rem; }
.config-toggle { justify-self: start; }
.report-context { font-size: 0.88em; }
.report-context ul, .report-breakdown ul { margin-block: 0.3em; padding-inline-start: 1.25rem; }
.report-breakdown summary { cursor: pointer; }
.fixed-comparison button[aria-pressed='true'] { border-color: currentColor; font-weight: 600; }
.result-card { border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 0.5rem; padding: 0.65rem; display: grid; gap: 0.35rem; min-width: 0; overflow-wrap: anywhere; }
.result-card button { justify-self: start; }
.result-numbers { font-variant-numeric: tabular-nums; }
.damage-bar { height: 0.4rem; display: flex; overflow: hidden; border-radius: 0.25rem; background: color-mix(in srgb, currentColor 12%, transparent); }
.notice { color: light-dark(#7a530c, #f3c573); }
.event-list, .event-list ul { padding-inline-start: 1.25rem; }
.event-list li { padding-block: 0.15rem; }
</style>
