<script setup lang="ts">
import AdminActionPrompt from './AdminActionPrompt.vue'
import { computed, nextTick, onBeforeUnmount, provide, ref, useId, watch } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import {
  applyNanokaBuffs,
  nanokaLearning,
  type NanokaPrefillResult,
  extractNanokaBuffs,
  fetchNanokaEmptyTargets,
  fetchNanokaRules,
  isNanokaBuffsAuthError,
  parseNanokaBuffs,
  simplifyNanokaBuffs,
  type NanokaApplyResult,
  type NanokaApplyRow,
  type NanokaBuffItem,
  type NanokaBuffKind,
  type NanokaBuffSentence,
  type NanokaEmptyTarget,
  type NanokaEmptyTargets,
  type NanokaExtractResult,
  type NanokaExtractorMeta,
  type NanokaKeywordAnchors,
  type NanokaKeywordConvert,
  type NanokaKeywordEffect,
  type NanokaKeywordSlots,
  type NanokaLayerCEffect,
  type NanokaParseConflict,
  type NanokaParseResultRow,
  type NanokaPendingSkillTarget,
  type NanokaRulesTable,
} from '@/api/nanokaBuffs'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import AdminConfirmDialog from '@/components/admin/AdminConfirmDialog.vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { useMaskClose } from '@/composables/useMaskClose'
import { clearAdminAuthenticated } from '@/utils/adminAuth'
import NanokaBuffLearning from './NanokaBuffLearning.vue'
import { availableForPrefill, prefillRows, stalePrefill } from '@/utils/nanokaBuffPrefill'
import { predictionIdentity, reconcileKeywords, type LinkedKeyword } from '@/utils/nanokaBuffSource'
import AdminBuffEffectEditor from '@/components/admin/calculator/AdminBuffEffectEditor.vue'
import AdminBuffSkillTargets from '@/components/admin/calculator/AdminBuffSkillTargets.vue'
import NanokaSkillTypePicker from './NanokaSkillTypePicker.vue'
import AgentFuzzySelect from '@/components/admin/calculator/AgentFuzzySelect.vue'
import type { BuffEffect, BuffEffectBlock, BuffSkillTarget } from '@/types/calculator'
import { BUFF_APPLY_TARGET_LABELS } from '@/types/calculator'
import { normalizeBuffEffect } from '@/utils/buffEffect'
import { validateEffectGroups } from '@/utils/buffEffectRows'
import { createNanokaBuffDraft, nanokaDraftApplyRows, refreshNanokaBuffDraft, rememberNanokaDraftEdits, replaceNanokaKeywordSkillTargets, setNanokaConvertNumber, type NanokaDraftSlots } from '@/utils/nanokaBuffDraft'

/**
 * nanoka 增益：阶段一校对原文/关键字，阶段二复用正式库的效果块编辑器。
 * 来源信息只用于重解析与写入定位；阶段二允许合并、拆分和人工增删效果。
 * 写库仍只在准备结果确认后发生。规格见开发手册的 2026-10-21 对齐记录。
 */

const router = useRouter()
const store = useCalculatorBuffStore()
const { agents, wengines, skills } = storeToRefs(store)
const skillNames = computed(() => new Map(skills.value.map((skill) => [skill.id, skill.name])))
const manualSkillIds = computed(() => skills.value
  .filter((skill) => kind.value !== 'agent' || skill.agentId === selectedId.value)
  .map((skill) => skill.id))
/** nanoka 静态站：响应带 `Access-Control-Allow-Origin: *`，浏览器可直接 fetch */
const NANOKA_STATIC = 'https://static.nanoka.cc'
const INDEX_TIMEOUT_MS = 25000
const DETAIL_TIMEOUT_MS = 20000
const NANOKA_NETWORK_HINT =
  '浏览器访问不到 static.nanoka.cc；如果你靠代理上网，请确认代理已开（服务端不抓 nanoka，抓取一律在浏览器里）'

const UNABLE = '无法提取'
const NONE = '无'

type Page = 'catalog' | 'stage1' | 'stage2'

/** 一条「关键字 ↔ 增益」行（一对一；两页共用同一份状态） */
interface KeywordRow extends LinkedKeyword {
  key: string
  itemKey: string
  itemSlot: string
  itemSlotLabel: string
  source: string
  containerIndex: number | null
  blockHint: string
  title: string
  rawText: string
  origin: string
  sentence: string
  /** 该关键字所属的**句序号**（按句配对用；切句口径 = 阶段1 的 `。；\n`） */
  sentenceIndex: number
  slots: NanokaKeywordSlots
  convert: NanokaKeywordConvert | null
  stackMax: number | null
  durationSeconds: number | null
  anchors: NanokaKeywordAnchors
  pendingSkillChoices: string[]
  /** 指代来源提示（界面用）：`依赖上一句 · 增伤`，没有则 null */
  inherited: { from: string; fields: string[]; label: string } | null
  /** 同义反复被忽略的条件原文（界面标淡色提示，不入库） */
  tautologyDropped: string[]
  reviewReasons: string[]
  /** 合集扇出来源（**界面提示用，不入库**）：{ id, title, note, targetStat } */
  collection?: { id: string; title: string; note: string; targetStat: string }
  /** 槽位取值来源（`default-team` / `default-team-enemy-status` = 目标按规则兜底成全队） */
  sources: Record<string, string>
  recorded: boolean
  dropReason: string
  unableSlots: string[]
  skillDesc: NanokaBuffItem['skillDesc']
  /** 阶段二：是否加入（默认加入；取消勾选 → 标灰、不参与写入准备） */
  included: boolean
  keywordDirty: boolean
  keywordRevision: number
  /** 阶段二：实际增益（增益块全字段） */
  gain: BuffEffect | null
  dirty: Record<string, boolean>
  conflicts: NanokaParseConflict[]
  stale: boolean
  blocked: boolean
  blockReason: string
  added: boolean
  writeLabel: string
}

/** 「增益块」全字段（阶段二右栏的控件直接绑这些） */
/** 底部「废原文」区（按来源块 · 整段原文；解析不出的句子只做淡色/下划线标记） */

// ---------------------------------------------------------------- 顶部选择 / 状态

const kind = ref<NanokaBuffKind>('agent')
const selectedId = ref('')
const localSelectorId = useId()

provide('adminSkillTypePicker', NanokaSkillTypePicker)
const page = ref<Page>('catalog')
const meta = ref<NanokaExtractorMeta | null>(null)
const items = ref<NanokaBuffItem[]>([])
const rows = ref<KeywordRow[]>([])
const localName = ref('')
const nanokaName = ref('')
const nanokaId = ref('')
const buildTag = ref('')

const fetching = ref(false)
const extracting = ref(false)
const simplifying = ref(false)
const parsing = ref(false)
const writing = ref(false)
const filling = ref(false)
const byLearning = computed(() => rows.value.filter((r) => r.learning && r.included))
const busy = computed(() => filling.value || fetching.value || extracting.value || simplifying.value || parsing.value || writing.value)

const message = ref('')
const messageKind = ref<'ok' | 'err'>('ok')
const statusLine = ref('')
const authDialogVisible = ref(false)

const writePlan = ref<NanokaApplyResult | null>(null)
const writeMessage = ref('')
const confirmVisible = ref(false)

const kindLabel = computed(() => (kind.value === 'agent' ? '角色' : '音擎'))

// 目录、搜索和空增益名单共用一份本地计数，备注不算增益。
const localOptions = computed(() => {
  const docs = kind.value === 'agent' ? agents.value : wengines.value
  return docs.map(doc => {
    const isAgent = 'mindscapeBuffs' in doc
    const containers = isAgent ? doc.mindscapeBuffs : [doc.fixedBuffs, ...doc.refinementBuffs]
    const element = isAgent ? doc.element : ''
    const rarity = isAgent ? null : doc.rarity
    const profession = doc.profession ?? ''
    return {
      id: doc.id, name: doc.name, profession, element, rarity, avatar: doc.avatar_image,
      meta: [element, rarity, profession].filter(Boolean).join(' · '),
      effectCount: containers.reduce((sum, container) => sum + countLocalEffects(container), 0),
    }
  })
})

const selectedLocal = computed(
  () => localOptions.value.find((option) => option.id === selectedId.value) ?? null,
)

// ---------------------------------------------------------------- 字典（下拉选项唯一来源在后端）

const FALLBACK_SLOT_OPTIONS: Record<string, string[]> = {
  stat: ['增伤', '招式增伤', '属性异常增伤', '属性异常暴击率', '属性异常暴击伤害', '异常精通', '异常掌控', '暴击率', '暴击伤害', '攻击力（局外）', '攻击力（固定）', '生命值', '防御力', '减防', '抗性穿透', '穿透率', '穿透', '失衡易伤', '失衡易伤（全局）', '能量自动回复', NONE, UNABLE],
  elements: ['物理', '火', '冰', '电', '以太', '风', NONE],
  action: ['提升', '降低', '无视', '转化', UNABLE],
  unit: ['%', '点', NONE],
  target: [...Object.values(BUFF_APPLY_TARGET_LABELS), NONE, UNABLE],
  conditions: [NONE, '攻击失衡敌人时', '攻击非失衡敌人时', '队伍中存在与自身属性或阵营相同的角色时', '队伍中存在其他异常角色或同阵营角色时', UNABLE],
  scope: [NONE, '锐化', '属性异常', '紊乱', '乱流', '异放', '耀变', '异化系数'],
  stacks: [NONE, UNABLE],
  duration: [NONE, UNABLE],
  object: ['当前招式', '装备者', '敌人', NONE, UNABLE],
  convertFrom: ['hp', 'atk', 'def', 'critRate', 'critDmg', 'mastery', 'anomalyControl', 'energyRegen', 'penRate', 'impact', 'pierce', 'level', UNABLE],
  convertPanelSource: ['external', 'final'],
}

const SLOT_ORDER = [
  'stat',
  'elements',
  'action',
  'value',
  'unit',
  'target',
  'conditions',
  'teammateProfessions',
  'scope',
  'stacks',
  'enabledDefault',
] as const

/** 允许复数的槽位（用户 2026-10-16：复数白名单 = 条件 / 元素） */
const MULTI_SLOT_IDS = ['conditions', 'elements']

const SLOT_LABELS: Record<string, string> = {
  stat: '属性',
  elements: '元素',
  action: '动作',
  value: '数值',
  unit: '单位',
  target: '目标',
  conditions: '条件',
  teammateProfessions: '队友职业（满足任一）',
  stacks: '层数',
  enabledDefault: '默认启用',
  duration: '时长',
  object: '对象',
  // 转模文案定稿（用户 2026-10-16；括号里是它对应的 normalizeConvert 字段）
  convertFrom: '读取属性', // convert.from
  convertPanelSource: '取哪一层', // convert.panelSource
  convertRatio: '折算比例', // convert.ratioPercent
  convertInitialBase: '折算门槛',
  convertCap: '上限', // convert.cap
}

const CONVERT_SLOT_ORDER = [
  'convertFrom',
  'convertPanelSource',
  'convertRatio',
  'convertInitialBase',
  'convertCap',
] as const

/** 转模槽位悬浮提示（后端 meta 优先，下面这份是兜底） */
const FALLBACK_CONVERT_HINTS: Record<string, string> = {
  convertFrom: '读取属性：超过折算门槛的部分 × 折算比例 = 本条增益',
  convertPanelSource: '取哪一层：局外面板 / 局内转模前面板',
  convertRatio: '折算比例：百分数填法（150 = 150%）',
  convertInitialBase: '只有超出门槛的部分参与折算',
  convertCap: '上限：折算结果的绝对值上限',
}

const CONVERT_FROM_LABELS: Record<string, string> = {
  hp: '生命值',
  atk: '攻击力',
  def: '防御力',
  critRate: '暴击率',
  critDmg: '暴击伤害',
  mastery: '异常精通',
  anomalyControl: '异常掌控',
  energyRegen: '能量自动回复',
  penRate: '穿透率',
  impact: '冲击力',
  pierce: '穿透值',
  level: '角色等级',
  skillLevelSpecial: '技能等级（特殊技）',
  skillLevelBasic: '技能等级（普通攻击）',
  skillLevelDodge: '技能等级（闪避）',
  skillLevelAssist: '技能等级（支援技）',
  skillLevelChainUltimate: '技能等级（连携技/终结技）',
}

const CONVERT_PANEL_SOURCE_LABELS: Record<string, string> = {
  external: '进战外面板',
  final: '最终面板',
}

function optionsOf(slotId: string): string[] {
  const fromMeta = meta.value?.slotOptions?.[slotId]
  const options = Array.isArray(fromMeta) && fromMeta.length ? fromMeta : FALLBACK_SLOT_OPTIONS[slotId] ?? []
  return slotId === 'scope' ? options.filter((option) => option !== '招式') : options
}

function slotLabel(slotId: string): string {
  if (slotId === 'scope') return '伤害类型'
  return (
    meta.value?.convertSlotLabels?.[slotId] ??
    meta.value?.slotLabels?.[slotId] ??
    SLOT_LABELS[slotId] ??
    slotId
  )
}

function slotHint(slotId: string): string {
  return meta.value?.convertSlotHints?.[slotId] ?? FALLBACK_CONVERT_HINTS[slotId] ?? ''
}

/** 槽位取值的展示文案（转模的读取属性 / 取哪一层要翻成中文） */
function displaySlotValue(slotId: string, value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  if (slotId === 'convertFrom') {
    return meta.value?.convertFromLabels?.[text] ?? CONVERT_FROM_LABELS[text] ?? text
  }
  if (slotId === 'convertPanelSource') {
    return meta.value?.convertPanelSourceLabels?.[text] ?? CONVERT_PANEL_SOURCE_LABELS[text] ?? text
  }
  return text
}

function formatKeywordSummary(row: KeywordRow): string {
  const { stat, action, value, unit } = row.slots
  const amount = isEmptySlotValue(value) ? '' : `${value}${unit === NONE ? '' : unit ?? ''}`
  const change = action === '转化' ? '转模' : [action, amount].filter(part => !isEmptySlotValue(part)).join(' ')
  return [displaySlotValue('stat', stat), change].filter(Boolean).join(' · ')
}

function sourceTitle(item: NanokaBuffItem) {
  const title = item.title?.trim()
  if (!title || title.startsWith(item.slotLabel)) return title || item.slotLabel
  return `${item.slotLabel} · ${title}`
}

function landingTitle({ container, index, label }: NonNullable<NanokaBuffItem['landing']>) {
  if (container === 'fixedBuffs') return '基础效果'
  if (container === 'refinementBuffs' && index !== null) return `精炼 ${index + 1}`
  if (container === 'mindscapeBuffs' && index !== null) return index ? `影画 ${index}` : '0 影（核心被动 / 额外能力）'
  return label
}

/** 该槽位是不是「无值」（`无` / 空）——`无` 默认隐藏（v3.1） */
function isEmptySlotValue(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (Array.isArray(value)) return value.every((entry) => isEmptySlotValue(entry))
  const text = String(value).trim()
  return !text || text === NONE
}

function isEmptyKeywordSkillSlot(row: KeywordRow): boolean {
  return row.anchors.ok && row.anchors.skillTargets.length === 0
}

/** 数字槽位（渲染成 `type=number`，不走下拉） */
const NUMBER_SLOT_IDS = ['value', 'convertRatio', 'convertInitialBase', 'convertCap']

/** 单值文本槽位（下拉 / 输入框直接写回 `row.slots[id]`） */
const SINGLE_TEXT_SLOT_IDS = ['stat', 'action', 'unit', 'target', 'scope', 'stacks', 'enabledDefault']

function isNumberSlot(slotId: string): boolean {
  return NUMBER_SLOT_IDS.includes(slotId)
}

/** 这些槽位**永远**要能选到 `无` / `无法提取`（后端词表已含，这里兜底，防止旧数据没得选） */
const SLOT_ALWAYS_OPTIONS: Record<string, string[]> = {
  conditions: [NONE, UNABLE],
  scope: [NONE],
}

/**
 * 下拉选项 = 白名单（后端 meta 唯一来源）+ **当前值兼容**（用户 2026-10-21 报的 bug）。
 *
 * 当前值可能是 `无法提取`、`无`、或者历史遗留的旧 scope 字符串（例如条件里存过 `异放`），
 * 这些**不在词表里也不许显示成「请选择…」**：一律补进选项，用户改得动、也看得见原值。
 */
function slotOptionsFor(slotId: string, ...current: unknown[]): string[] {
  const list = [...optionsOf(slotId)]
  for (const extra of SLOT_ALWAYS_OPTIONS[slotId] ?? []) {
    if (!list.includes(extra)) list.push(extra)
  }
  for (const item of current) {
    for (const raw of Array.isArray(item) ? item : [item]) {
      const text = raw === null || raw === undefined ? '' : String(raw).trim()
      if (text && !list.includes(text)) list.push(text)
    }
  }
  return list
}

/** 单值槽位控件的当前值（数组 → `a + b` 展示；空 → `无`，保证下拉永远有选中项） */
function slotEditValue(entry: SlotEntry): string {
  if (Array.isArray(entry.value)) return entry.value.map((item) => String(item)).join(' + ')
  const text = entry.value === null || entry.value === undefined ? '' : String(entry.value)
  return text || NONE
}

/**
 * 该槽位是不是**锁定**（用户 2026-10-21）：
 * - 招式目标待确认时锁定全部槽位；
 * - 该条被阻断（属性 / 动作 / 数值标了 `无法提取`）→ 软槽位先锁，硬槽位仍可改（补完自动解锁）。
 * 锁定态显示**当前值 + 禁用**，而不是一个空的「请选择…」。
 */
function slotLockReason(row: KeywordRow, slotId: string): string {
  if (!row.recorded) {
    return `锁定：${row.dropReason || '请先确认招式目标'}`
  }
  if (row.blocked && !isHardUnable(slotId)) {
    return '请先补齐属性、动作、数值或转模字段'
  }
  return ''
}

function isSlotLocked(row: KeywordRow, slotId: string): boolean {
  return Boolean(slotLockReason(row, slotId))
}

/** 关键字行要显示的槽位（只显示有值；`无` 进 hidden；`无法提取` 进 unable） */
function slotBuckets(row: KeywordRow) {
  const visible: { id: string; label: string; value: unknown; unable: boolean }[] = []
  const hidden: { id: string; label: string; value: unknown; unable: boolean }[] = []
  const unable: { id: string; label: string; value: unknown; unable: boolean }[] = []
  for (const id of SLOT_ORDER) {
    if (row.slots.action === '转化' && id === 'value') continue
    const value = row.slots[id]
    const entry = { id, label: slotLabel(id), value, unable: isUnableValue(value) }
    if (entry.unable) unable.push(entry)
    else if (isEmptySlotValue(value)) hidden.push(entry)
    else visible.push(entry)
  }
  if (row.slots.action === '转化') {
    for (const id of CONVERT_SLOT_ORDER) {
      const value = row.convert?.[id as keyof NanokaKeywordConvert] ?? null
      const entry = { id, label: SLOT_LABELS[id] ?? id, value, unable: isUnableValue(value) }
      if (entry.unable) unable.push(entry)
      else if (isEmptySlotValue(value)) hidden.push(entry)
      else visible.push(entry)
    }
  }
  return { visible, hidden, unable }
}

/** 一行里要渲染的槽位（`无法提取` 优先 → 有值 → 无值（仅 [详情] 展开时）） */
interface SlotEntry {
  id: string
  label: string
  value: unknown
  unable: boolean
  hidden: boolean
}

function slotEntries(row: KeywordRow): SlotEntry[] {
  const buckets = slotBuckets(row)
  const entries: SlotEntry[] = [
    ...buckets.unable.map((entry) => ({ ...entry, hidden: false })),
    ...buckets.visible.map((entry) => ({ ...entry, hidden: false })),
  ]
  if (detailKey.value === row.key) {
    entries.push(...buckets.hidden.map((entry) => ({ ...entry, hidden: true })))
  }
  return entries
}

/** 槽位值是不是槽位级 `无法提取`（详情里要标 ⚠X，别当普通值） */
function isUnableValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.includes(UNABLE)
  return String(value ?? '').trim() === UNABLE
}

/**
 * `无法提取` 分软硬（用户 2026-10-16）：`属性 / 动作 / 数值` 缺失 → **阻断待补**；
 * 转模依赖字段缺失也要补齐。其余槽位按「无」处理。
 */
const HARD_UNABLE_SLOT_IDS = ['stat', 'action', 'value']

function isHardUnable(slotId: string): boolean {
  return HARD_UNABLE_SLOT_IDS.includes(slotId) || slotId.startsWith('convert')
}

// ---------------------------------------------------------------- 按句配对（v3.24）

/** 左侧主视图只显示**产出过关键字**的句子（用户 2026-10-16） */
function keywordSentences(item: NanokaBuffItem): NanokaBuffSentence[] {
  return (item.sentences ?? []).filter((sentence) => hasKeywords(item, sentence))
}

function hasKeywords(item: NanokaBuffItem, sentence: NanokaBuffSentence) {
  return sentence.hasKeywords || rowsForSentence(item.slot, sentence.sentenceIndex)
    .some((row) => row.included && !row.needsReview && row.gain)
}

/** 某句（某来源块内）的关键字行 —— 左右按句配对 */
function rowsForSentence(itemKey: string, sentenceIndex: number): KeywordRow[] {
  return rows.value.filter(
    (row) => row.itemKey === itemKey && row.sentenceIndex === sentenceIndex,
  )
}

/** 左侧要显示哪些来源块（整块抽不出关键字 → 不显示，只在废原文区出现） */
const visibleItems = computed(() => items.value.filter((item) => keywordSentences(item).length > 0))

type SourceDialog =
  | { view: 'keywords' | 'original'; item: NanokaBuffItem }
  | { view: 'comparison'; item: NanokaBuffItem; sentence: NanokaBuffSentence }

const sourceDialog = ref<SourceDialog | null>(null)
const sourceDialogTitles = {
  keywords: '关键字一览',
  original: '展示原文',
  comparison: '对比原文',
}

const keywordOverview = computed(() => {
  const dialog = sourceDialog.value
  if (dialog?.view !== 'keywords') return []
  return dialog.item.sentences.map(({ sentenceIndex, rawSentence }) => ({
    sentenceIndex,
    rawSentence,
    keywordCount: rowsForSentence(dialog.item.slot, sentenceIndex).length,
  }))
})

const comparisonKeywordRows = computed(() => {
  const dialog = sourceDialog.value
  return dialog?.view === 'comparison'
    ? rowsForSentence(dialog.item.slot, dialog.sentence.sentenceIndex)
    : []
})

/** 按已返回的句序对齐整段原文，取回切句时省略的标点和换行。 */
const originalComparisonSentence = computed(() => {
  const dialog = sourceDialog.value
  if (dialog?.view !== 'comparison') return null
  const { rawText, sentences } = dialog.item
  const characters = [...rawText.matchAll(/[^\s。；]/g)]
  const sourceText = characters.map(([character]) => character).join('')
  let offset = 0
  for (const sentence of sentences) {
    const text = sentence.rawSentence.replace(/[\s。；]/g, '')
    if (!sourceText.startsWith(text, offset)) return null
    const start = characters[offset]?.index
    offset += text.length
    if (sentence.sentenceIndex !== dialog.sentence.sentenceIndex) continue
    return start === undefined ? null : rawText.slice(start, characters[offset]?.index).trimEnd()
  }
  return null
})

/** 「解析规则」弹窗（只读；数据来自后端 `/rules`，界面不手写规则） */
const rulesVisible = ref(false)
const rulesLoading = ref(false)
const rules = ref<NanokaRulesTable | null>(null)
const rulesMessage = ref('')

async function openRules() {
  rulesQuery.value = ''
  rulesVisible.value = true
  if (rules.value || rulesLoading.value) return
  rulesLoading.value = true
  try {
    const { result, message: serverMessage } = await fetchNanokaRules()
    rules.value = result
    rulesMessage.value = serverMessage
  } catch (err) {
    rulesMessage.value = describeError(err)
  } finally {
    rulesLoading.value = false
  }
}

/** 「找空活干」：0 增益的角色 / 音擎（只读查询；点一项 = 直接选中，**不自动抓取**，避免误触） */
const emptyVisible = ref(false)
const emptyLoading = ref(false)
const emptyData = ref<NanokaEmptyTargets | null>(null)
const emptyMessage = ref('')
const emptyQuery = ref('')

/** 本地兜底口径（与后端 `listEmptyBuffTargets` 同一条规则）：数 `effectBlocks[].effects` 条数 */
function countLocalEffects(container: unknown): number {
  const blocks = (container as { effectBlocks?: { effects?: unknown[] }[] } | null)?.effectBlocks
  if (!Array.isArray(blocks)) return 0
  return blocks.reduce(
    (total, block) => total + (Array.isArray(block?.effects) ? block.effects.length : 0),
    0,
  )
}

const localEmptyTargets = computed(() => localOptions.value.filter(doc => !doc.effectCount))

const emptyButtonLabel = computed(() => {
  if (emptyLoading.value) return '查询中…'
  const count = (emptyData.value?.empty ?? localEmptyTargets.value).length
  return `0 增益${kindLabel.value}（${count}）`
})

function matchesTarget(row: { name: string; id: string }) {
  const query = emptyQuery.value.trim().toLowerCase()
  return !query || row.name.toLowerCase().includes(query) || row.id.toLowerCase().includes(query)
}

const emptyRows = computed(() => (emptyData.value?.empty ?? localEmptyTargets.value).filter(matchesTarget))
const emptyFewRows = computed(() => (emptyData.value?.few ?? []).filter(matchesTarget))

/** 拉一次 0 增益列表（**只读**；每次打开都重新查，处理完（写入后）的条目自然会消失） */
async function loadEmptyTargets() {
  const requestedKind = kind.value
  emptyLoading.value = true
  try {
    const { result, message: serverMessage } = await fetchNanokaEmptyTargets(requestedKind)
    if (kind.value !== requestedKind) return
    emptyData.value = result
    emptyMessage.value = serverMessage
  } catch (err) {
    if (kind.value !== requestedKind) return
    // 后端不可用时退回本地口径（同一规则，界面照常能用）
    emptyData.value = null
    emptyMessage.value = `${describeError(err)}（已退回本地口径：${localEmptyTargets.value.length} 条）`
  } finally {
    emptyLoading.value = false
  }
}

async function openEmptyTargets() {
  emptyVisible.value = true
  emptyQuery.value = ''
  await loadEmptyTargets()
}

/** 点一项 = 等价于在「本地角色 / 本地音擎」下拉里选中它（停在可点 [抓取增益] 的状态） */
function pickEmptyTarget(row: NanokaEmptyTarget) {
  selectedId.value = row.id
  emptyVisible.value = false
}

function closeSourceDialog() {
  sourceDialog.value = null
  auxiliary.value = null
}

// 遮罩点击关闭：只有「按下 + 松开都在遮罩上」才关，拖选文字出界松手不误关。
// 本组件有三个遮罩弹窗，各用一个独立实例，按下态不会互相串。
const { onMaskPointerDown, onMaskClick } = useMaskClose(closeSourceDialog)
const { onMaskPointerDown: onRulesMaskPointerDown, onMaskClick: onRulesMaskClick } = useMaskClose(
  () => {
    rulesVisible.value = false
  },
)
const { onMaskPointerDown: onEmptyMaskPointerDown, onMaskClick: onEmptyMaskClick } = useMaskClose(
  () => {
    emptyVisible.value = false
  },
)

// ---------------------------------------------------------------- 废原文（按来源块 · 整段原文）

/**
 * 底部「废原文」区（用户 2026-10-16 改造）：**按来源块展示原封不动的整块原文**，
 * 不删字、不逐句拆条；解析不出的句子只做**淡色 / 下划线**标记，可切「整段 / 仅废句」。
 * 排序与主视图一致（核心被动 → 额外能力 → 招式文本 → 影画 1..6；音擎：基础 → 精炼 1..5）。
 */
const wasteOnlySentences = ref(false) // false = 整段（默认）；true = 只看废句

interface WasteBlockRow {
  itemKey: string
  sourceTag: string
  rawText: string
  wasteSentences: { sentenceIndex: number; text: string; reasons: string[] }[]
  segments: { text: string; waste: boolean }[]
}

const wasteBlocks = computed<WasteBlockRow[]>(() => {
  const blocks: WasteBlockRow[] = []
  for (const item of items.value) {
    // **整块 0 条关键字 → 直接不显示**（既不在主视图、也不在废原文区）：
    // 例「招式文本（支援技）· 快速支援：急救」整块都是机制描述，一条增益都产不出。
    if (!keywordSentences(item).length) continue
    const wasteSentences = (item.sentences ?? [])
      .filter((sentence) => !hasKeywords(item, sentence))
      .map((sentence) => ({
        sentenceIndex: sentence.sentenceIndex,
        text: sentence.rawSentence,
        reasons: [...new Set(sentence.waste.map((entry) => entry.reason))],
      }))
    if (!wasteSentences.length) continue
    // 在整块原文里给「废句」打标（顺序扫描，避免重复文本错位）
    const segments: { text: string; waste: boolean }[] = []
    let cursor = 0
    for (const sentence of wasteSentences) {
      const index = item.rawText.indexOf(sentence.text, cursor)
      if (index < 0) continue
      if (index > cursor) segments.push({ text: item.rawText.slice(cursor, index), waste: false })
      segments.push({ text: sentence.text, waste: true })
      cursor = index + sentence.text.length
    }
    if (cursor < item.rawText.length) segments.push({ text: item.rawText.slice(cursor), waste: false })
    blocks.push({
      itemKey: item.slot,
      sourceTag: item.title ? `${item.slotLabel} · ${item.title}` : item.slotLabel,
      rawText: item.rawText,
      wasteSentences,
      segments: segments.length ? segments : [{ text: item.rawText, waste: false }],
    })
  }
  return blocks.sort((left, right) => {
    const a = slotSortKey(left.itemKey)
    const b = slotSortKey(right.itemKey)
    if (a[0] !== b[0]) return a[0] - b[0]
    if (a[1] !== b[1]) return a[1] - b[1]
    return a[2].localeCompare(b[2])
  })
})

const originalSourceSegments = computed(() => {
  const dialog = sourceDialog.value
  if (dialog?.view !== 'original') return []
  const block = wasteBlocks.value.find((entry) => entry.itemKey === dialog.item.slot)
  return block?.segments ?? [{ text: dialog.item.rawText, waste: false }]
})

// ---------------------------------------------------------------- Row 组装

function defaultGain(effect: NanokaLayerCEffect): BuffEffect | null {
  return normalizeBuffEffect(effect)
}

let nextRow = 0
const removedPredictions = new Set<string>()
// 只留在当前面板内。切回原对象并重新抓取时，依照新原文重新核对，不能把旧草稿交给另一个对象。
const parked = new Map<string, { rows: KeywordRow[]; slots: NanokaDraftSlots }>()
const owner = computed(() => kind.value + '/' + selectedId.value)
function rememberDraft() {
  rememberNanokaDraftEdits(draftSlots.value, rows.value)
  for (const row of rows.value) if (!row.included) removedPredictions.add(row.identity)
}
function toRow(effect: NanokaKeywordEffect, item: NanokaBuffItem): KeywordRow {
  const key = item.slot + '#' + ++nextRow
  const conditionValues = Array.isArray(effect.slots.conditions) ? effect.slots.conditions : []
  const legacyManualState = conditionValues.includes('状态需手动启用')
  const conditions = conditionValues.filter((condition) => condition !== '状态需手动启用')
  return {
    key,
    ...predictionIdentity(kind.value + '/' + selectedId.value, item, effect),
    prediction: effect.layerC ? defaultGain(effect.layerC) : null,
    itemKey: item.slot,
    itemSlot: item.slot,
    itemSlotLabel: item.slotLabel,
    source: item.source,
    containerIndex: item.containerIndex,
    blockHint: item.landing?.blockHint ?? '',
    title: item.title,
    rawText: item.rawText,
    origin: effect.origin,
    sentence: effect.sentence,
    sentenceIndex: Number(effect.unitIndex ?? 0),
    slots: {
      stat: String(effect.slots.stat ?? NONE),
      elements: Array.isArray(effect.slots.elements) ? [...effect.slots.elements] : [NONE],
      action: String(effect.slots.action ?? NONE),
      value: effect.slots.value,
      unit: String(effect.slots.unit ?? NONE),
      target: String(effect.slots.target ?? NONE),
      conditions: conditions.length ? conditions : [NONE],
      teammateProfessions: [...(effect.slots.teammateProfessions ?? [NONE])],
      scope: effect.slots.scope === '招式' ? NONE : String(effect.slots.scope ?? NONE),
      stacks: String(effect.slots.stacks ?? NONE),
      enabledDefault: effect.slots.enabledDefault ?? (legacyManualState ? '关闭' : NONE),
      duration: String(effect.slots.duration ?? NONE),
      object: String(effect.slots.object ?? NONE),
    },
    convert: effect.convert ? { ...effect.convert } : null,
    stackMax: effect.stackMax,
    durationSeconds: effect.durationSeconds,
    anchors: effect.anchors,
    pendingSkillChoices: [],
    inherited: effect.inherited ?? null,
    tautologyDropped: Array.isArray(effect.tautologyDropped) ? [...effect.tautologyDropped] : [],
    reviewReasons: effect.reviewReasons ?? [],
    collection: effect.collection ? { ...effect.collection } : undefined,
    sources: { ...effect.sources },
    recorded: effect.recorded,
    dropReason: effect.dropReason,
    unableSlots: [...(effect.unableSlots ?? [])],
    skillDesc: item.skillDesc,
    // 默认全部加入（可写条目全勾选）；用户可在阶段二把不想加入的去掉
    included: true,
    keywordDirty: false,
    keywordRevision: 0,
    gain: effect.layerC ? defaultGain(effect.layerC) : null,
    dirty: {},
    conflicts: [],
    stale: false,
    blocked: false,
    blockReason: '',
    added: false,
    writeLabel: '',
  }
}

async function prefill() {
  if (busy.value || !selectedId.value) return
  const candidates = availableForPrefill(items.value, rows.value, draftSlots.value)
  const original = new Map(candidates.map((i) => [i.slot, i.rawText]))
  const identity = owner.value
  filling.value = true
  try {
    const result = await nanokaLearning<NanokaPrefillResult>('prefill', {
      kind: kind.value, objectId: selectedId.value, name: localName.value || selectedLocal.value?.name,
      items: candidates.map((i) => ({ slot: i.slot, raw: i.rawText })),
    })
    if (owner.value !== identity) return
    const extra = prefillRows(original, result, items.value, rows.value, draftSlots.value, removedPredictions, toRow)
    if (extra.length) {
      // 仅追加独立新块，不能用自动更新其它行的方式覆盖编辑器中的未提交值。
      const additions = createNanokaBuffDraft(kind.value, extra)
      for (const [slot, blocks] of Object.entries(additions)) {
        const existing = (draftSlots.value[slot] ??= [])
        existing.push(...blocks)
      }
      rows.value.push(...extra)
    }
    messageKind.value = 'ok'
    message.value = extra.length ? '已预填 ' + extra.length + ' 条漏提，仍需到阶段二核对。'
      : result.message || '本批没有可安全补齐的已启用关系，草稿未变。'
  } catch (err) {
    handleError(err, '预填不可用，手工录入仍可用')
  } finally { filling.value = false }
}

async function manualReview(row: KeywordRow) {
  if (busy.value || !await actionPrompt.value?.ask('保留人工核实结果', '已手动核实这条效果及其全部拆分项？后续按手工编辑处理。', '核实并保留', false)) return
  if (busy.value || !byLearning.value.includes(row)) return
  rememberDraft()
  row.learning = undefined
  row.keywordRevision++
  row.keywordDirty = false
  row.needsReview = false
  row.blocked = false
  writePlan.value = null
  confirmVisible.value = false
}

function keepFixedBatch(previous: KeywordRow[], fresh: KeywordRow[]) {
  // 同一批次重算不换规则。旧原文不再对应时仍交给 reconcileKeywords 保护手工修改。
  for (const row of previous) {
    if (row.learning && row.included && !row.needsReview && !fresh.some((r) => r.itemSlot === row.itemSlot) &&
        items.value.some((i) => i.slot === row.itemSlot && !i.effects.length && i.rawText === row.rawText)) {
      fresh.push(row)
    }
  }
}

function applyExtractResult(result: NanokaExtractResult) {
  const saved = parked.get(owner.value)
  if (saved) {
    rows.value = saved.rows
    draftSlots.value = saved.slots
    parked.delete(owner.value)
  }
  selectedSentence.value = ''
  if (sentenceList.value) sentenceList.value.scrollTop = 0
  items.value = result.items
  meta.value = result.meta
  localName.value = result.localName
  nanokaName.value = result.name
  nanokaId.value = result.nanokaId
  const fresh = result.items.flatMap((item) => item.effects.map((effect) => toRow(effect, item)))
  if (rows.value.length || Object.keys(draftSlots.value).length) {
    rememberDraft()
    keepFixedBatch(rows.value, fresh)
    rows.value = reconcileKeywords(rows.value, fresh, draftSlots.value, removedPredictions)
    refreshNanokaBuffDraft(kind.value, draftSlots.value, rows.value)
  } else {
    rows.value = fresh.filter((row) => !removedPredictions.has(row.identity))
    draftSlots.value = createNanokaBuffDraft(kind.value, rows.value)
  }
  activeDraftSlot.value = kind.value === 'agent' ? '0' : 'fixed'
  page.value = items.value.length ? 'stage1' : 'catalog'
  writePlan.value = null
  writeMessage.value = ''
}

function resetAll() {
  if (autoParseTimer) clearTimeout(autoParseTimer)
  draftSlots.value = {}
  confirmVisible.value = false
  items.value = []
  rows.value = []
  meta.value = null
  localName.value = ''
  nanokaName.value = ''
  nanokaId.value = ''
  writePlan.value = null
  writeMessage.value = ''
  page.value = 'catalog'
  message.value = ''
  statusLine.value = ''
}

// ---------------------------------------------------------------- 错误 / 会话

function handleAuthError() {
  authDialogVisible.value = true
  messageKind.value = 'err'
  message.value = '管理员会话无效或已过期，请重新登录后再抓取 / 写入'
}

function handleError(err: unknown, fallback: string) {
  if (isNanokaBuffsAuthError(err)) {
    handleAuthError()
    return
  }
  messageKind.value = 'err'
  message.value = err instanceof Error ? err.message : fallback
}

function goRelogin() {
  authDialogVisible.value = false
  clearAdminAuthenticated()
  void router.push({
    path: '/admin/login',
    query: { redirect: router.currentRoute.value.fullPath },
  })
}

// ---------------------------------------------------------------- 浏览器抓 nanoka

interface IndexEntry {
  code?: string
  zh?: string
  en?: string
}

let indexMap: Record<string, IndexEntry> = {}
let indexKind: NanokaBuffKind | '' = ''
let nounIndex: { tag: string; entries: Record<string, { name?: unknown }> } | null = null

function nanokaUrl(path: string) {
  return `${NANOKA_STATIC}${path}`
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError') return '请求超时'
    return err.message
  }
  return String(err)
}

async function fetchNanokaJson(url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' })
    if (!response.ok) throw new Error(`HTTP ${response.status}（${url}）`)
    const text = await response.text()
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new Error(`${url} 返回的不是合法 JSON`)
    }
  } finally {
    window.clearTimeout(timer)
  }
}

async function loadNanokaTermNames(tag: string, detail: unknown): Promise<Record<string, string>> {
  const detailText = JSON.stringify(detail) ?? ''
  const termIds = new Set<string>()
  for (const [, id] of detailText.matchAll(/<Term:(\d+)>/g)) {
    if (id) termIds.add(id)
  }
  if (!termIds.size) return {}

  if (nounIndex?.tag !== tag) {
    const raw = await fetchNanokaJson(nanokaUrl(`/zzz/${tag}/zh/noun.json`), DETAIL_TIMEOUT_MS)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Nanoka 术语表格式错误')
    nounIndex = { tag, entries: raw as Record<string, { name?: unknown }> }
  }

  const names: Record<string, string> = {}
  for (const id of termIds) {
    const name = nounIndex.entries[id]?.name
    if (typeof name === 'string' && name.trim()) names[id] = name
  }
  return names
}

function readBuildTag(manifest: unknown): string {
  if (!manifest || typeof manifest !== 'object') return ''
  const zzz = (manifest as { zzz?: unknown }).zzz
  if (!zzz || typeof zzz !== 'object') return ''
  const latest = (zzz as { latest?: unknown }).latest
  return typeof latest === 'string' ? latest : ''
}

function normName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[「」\s·:：]/g, '')
    .toLowerCase()
}

function normKey(raw: unknown): string {
  return normName(raw).replace(/[_\-‐-―]/g, '')
}

async function loadIndex(): Promise<string> {
  if (indexKind === kind.value && Object.keys(indexMap).length) return buildTag.value
  const manifest = await fetchNanokaJson(nanokaUrl('/manifest.json'), INDEX_TIMEOUT_MS)
  const tag = readBuildTag(manifest)
  if (!tag) throw new Error('manifest.json 里没有 zzz.latest，拿不到 build tag')
  const file = kind.value === 'agent' ? 'character.json' : 'weapon.json'
  const raw = await fetchNanokaJson(nanokaUrl(`/zzz/${tag}/${file}`), INDEX_TIMEOUT_MS)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${file} 不是对象，拿不到索引`)
  }
  indexMap = raw as Record<string, IndexEntry>
  indexKind = kind.value
  buildTag.value = tag
  return tag
}

function resolveNanokaRef(): { nanokaId: string; meta: IndexEntry } {
  const wantId = kind.value === 'agent' ? normName(selectedId.value) : normKey(selectedId.value)
  const wantName = normName(selectedLocal.value?.name ?? '')
  const entries = Object.entries(indexMap)
  const hit =
    kind.value === 'agent'
      ? (entries.find(([, item]) => wantId && normName(item.code) === wantId) ??
        entries.find(([, item]) => wantName && normName(item.zh) === wantName))
      : (entries.find(([, item]) => wantName && normName(item.zh) === wantName) ??
        entries.find(([, item]) => wantId && normKey(item.en) === wantId))
  if (!hit) {
    throw new Error(
      `nanoka 索引里没有这个${kindLabel.value}（${kind.value === 'agent' ? 'code / zh' : 'zh / en'} 都没对上）；先在「nanoka 采集」面板确认本地名与 nanoka 名是否一致`,
    )
  }
  return { nanokaId: hit[0], meta: hit[1] }
}

async function fetchAndExtract() {
  if (busy.value) return
  if (!selectedId.value) {
    messageKind.value = 'err'
    message.value = `请先选一个本地${kindLabel.value}`
    return
  }
  const requestedOwner = owner.value
  fetching.value = true
  message.value = ''
  statusLine.value = ''
  writePlan.value = null
  try {
    const tag = await loadIndex()
    const resolved = resolveNanokaRef()
    statusLine.value = `build ${tag} · nanoka #${resolved.nanokaId} · 正在抓详情…`
    const detail = await fetchNanokaJson(
      nanokaUrl(`/zzz/${tag}/zh/${kind.value === 'agent' ? 'character' : 'weapon'}/${resolved.nanokaId}.json`),
      DETAIL_TIMEOUT_MS,
    )
    let termNames: Record<string, string> | undefined
    let termWarning = ''
    try {
      termNames = await loadNanokaTermNames(tag, detail)
    } catch {
      termWarning = '。Nanoka 术语表暂不可用，缺失的术语可手动补填'
    }
    fetching.value = false
    extracting.value = true
    statusLine.value = `build ${tag} · nanoka #${resolved.nanokaId} · 已抓到详情，正在抽取关键字…`
    const { result, message: serverMessage } = await extractNanokaBuffs({
      kind: kind.value,
      nanokaId: resolved.nanokaId,
      meta: resolved.meta,
      detail,
      termNames,
    })
    if (requestedOwner !== owner.value) return
    applyExtractResult(result)
    messageKind.value = 'ok'
    message.value = serverMessage + termWarning
    statusLine.value = `build ${tag} · nanoka #${resolved.nanokaId}（${result.name}）→ 本地 ${result.localId}`
  } catch (err) {
    if (isNanokaBuffsAuthError(err)) {
      handleAuthError()
      return
    }
    messageKind.value = 'err'
    message.value = `${NANOKA_NETWORK_HINT}（${describeError(err)}）`
    statusLine.value = ''
  } finally {
    fetching.value = false
    extracting.value = false
  }
}

function switchKind(next: NanokaBuffKind) {
  if (kind.value === next || busy.value) return
  kind.value = next
  selectedId.value = ''
  indexMap = {}
  indexKind = ''
  buildTag.value = ''
}

// ---------------------------------------------------------------- [化简]（阶段一）

function mergeSimplified(
  slot: string,
  simplified: {
    effects: NanokaKeywordEffect[]
    sentences: NanokaBuffSentence[]
    waste: { sentenceIndex?: number; text: string; reason: string }[]
  },
) {
  const item = items.value.find((entry) => entry.slot === slot)
  if (!item) return
  item.effects = simplified.effects
  item.waste = simplified.waste
  item.verdict = simplified.effects.some((effect) => effect.recorded) ? 'buff' : 'waste'
  item.sentences = simplified.sentences ?? []
  rememberDraft()
  const previous = rows.value.filter((row) => row.itemKey === slot)
  const incoming = simplified.effects.map((effect) => toRow(effect, item))
  keepFixedBatch(previous, incoming)
  const reconciled = reconcileKeywords(previous, incoming, draftSlots.value, removedPredictions)
  rows.value = [...rows.value.filter((row) => row.itemKey !== slot), ...reconciled]
  refreshNanokaBuffDraft(kind.value, draftSlots.value, rows.value)
}

async function simplifyOne(slot: string) {
  if (busy.value) return
  const item = items.value.find((entry) => entry.slot === slot)
  if (!item) return
  const requestedText = item.rawText
  simplifying.value = true
  message.value = ''
  try {
    const { result, message: serverMessage } = await simplifyNanokaBuffs({
      kind: kind.value,
      nanokaId: nanokaId.value,
      corePassiveText: items.value.find((entry) => entry.slot === 'core')?.rawText,
      extraPassiveText: items.value.find((entry) => entry.slot === 'extra')?.rawText,
      items: [
        {
          slot: item.slot,
          slotLabel: item.slotLabel,
          source: item.source,
          containerIndex: item.containerIndex,
          rawText: item.rawText,
          origin: `nanoka:${nanokaId.value}:resimplify:${item.slot}`,
          agentId: kind.value === 'agent' ? selectedId.value : '',
          landing: item.landing,
          skillDesc: item.skillDesc,
        },
      ],
    })
    if (!items.value.includes(item) || requestedText !== item.rawText) return
    const simplified = result.items[0]
    if (simplified) {
      mergeSimplified(slot, {
        effects: simplified.effects,
        sentences: simplified.sentences ?? [],
        waste: simplified.waste,
      })
      messageKind.value = 'ok'
      message.value = `${item.slotLabel}：${serverMessage}`
    }
  } catch (err) {
    handleError(err, '化简失败')
  } finally {
    simplifying.value = false
  }
}

async function simplifyAll() {
  if (busy.value || !items.value.length) return
  const requestedItems = items.value
  const texts = requestedItems.map((item) => item.rawText)
  simplifying.value = true
  message.value = ''
  try {
    const { result, message: serverMessage } = await simplifyNanokaBuffs({
      kind: kind.value,
      nanokaId: nanokaId.value,
      items: items.value.map((item) => ({
        slot: item.slot,
        slotLabel: item.slotLabel,
        source: item.source,
        containerIndex: item.containerIndex,
        rawText: item.rawText,
        origin: `nanoka:${nanokaId.value}:resimplify:${item.slot}`,
        agentId: kind.value === 'agent' ? selectedId.value : '',
        landing: item.landing,
        skillDesc: item.skillDesc,
      })),
    })
    if (requestedItems !== items.value || requestedItems.some((item, i) => item.rawText !== texts[i])) return
    for (const simplified of result.items) {
      mergeSimplified(simplified.slot, {
        effects: simplified.effects,
        sentences: simplified.sentences ?? [],
        waste: simplified.waste,
      })
    }
    messageKind.value = 'ok'
    message.value = `全部化简完成：${serverMessage}`
  } catch (err) {
    handleError(err, '全部化简失败')
  } finally {
    simplifying.value = false
  }
}

// ---------------------------------------------------------------- 关键字编辑

/**
 * 阶段一改动批量重算，250ms 内的连续操作共用一份请求。
 */
let autoParseTimer: ReturnType<typeof setTimeout> | undefined
function scheduleAutoParse() {
  if (autoParseTimer) clearTimeout(autoParseTimer)
  autoParseTimer = setTimeout(() => {
    autoParseTimer = undefined
    void runParse()
  }, 250)
}

function markKeywordDirty(row: KeywordRow) {
  row.keywordDirty = true
  row.keywordRevision += 1
  row.writeLabel = ''
  writePlan.value = null
  writeMessage.value = ''
  confirmVisible.value = false
  scheduleAutoParse()
}

function pendingKeywordSkillTargets(row: KeywordRow): NanokaPendingSkillTarget[] {
  if (row.anchors.ok) return []
  if (row.anchors.pendingTargets?.length) return row.anchors.pendingTargets
  return [{ name: row.anchors.labels.join('、') || '原文限定的招式', candidateSkillIds: [] }]
}

function candidateSkillIds(target: NanokaPendingSkillTarget): string[] {
  return target.candidateSkillIds.length ? target.candidateSkillIds : manualSkillIds.value
}

function canConfirmKeywordSkillTargets(row: KeywordRow): boolean {
  const pending = pendingKeywordSkillTargets(row)
  return pending.length > 0 && pending.every((target, index) =>
    candidateSkillIds(target).includes(row.pendingSkillChoices[index] ?? ''),
  )
}

function setKeywordSkillTargets(row: KeywordRow, targets: BuffSkillTarget[], confirmPending = false) {
  replaceNanokaKeywordSkillTargets(row, targets, skillNames.value, confirmPending)
  row.dropReason = ''
  markKeywordDirty(row)
}

function confirmKeywordSkillTargets(row: KeywordRow) {
  if (!canConfirmKeywordSkillTargets(row)) return
  const targets = [...row.anchors.skillTargets]
  const ids = new Set(targets.flatMap((target) => target.kind === 'skill' ? [target.skillId] : []))
  for (const [index] of pendingKeywordSkillTargets(row).entries()) {
    const skillId = row.pendingSkillChoices[index]!
    if (ids.has(skillId)) continue
    ids.add(skillId)
    targets.push({ kind: 'skill', skillId })
  }
  row.pendingSkillChoices = []
  setKeywordSkillTargets(row, targets, true)
}

function addKeywordSkillTargets(row: KeywordRow, targets: BuffSkillTarget[]) {
  const next = [...row.anchors.skillTargets]
  for (const target of targets) {
    const alreadySelected = next.some(
      (item) => target.kind === 'skill'
        ? item.kind === 'skill' && item.skillId === target.skillId
        : item.kind === 'skillType' && item.skillType === target.skillType,
    )
    if (!alreadySelected) next.push(target)
  }
  if (next.length !== row.anchors.skillTargets.length) setKeywordSkillTargets(row, next)
}

function setSlot(row: KeywordRow, slotId: string, value: unknown) {
  if (isNumberSlot(slotId)) {
    if (slotId === 'value') {
      const num = Number(value)
      row.slots.value = Number.isFinite(num) ? num : String(value)
    } else if (row.convert) setNanokaConvertNumber(row.convert, slotId, value)
  } else if (slotId === 'convertFrom' && row.convert) {
    row.convert.convertFrom = String(value)
  } else if (slotId === 'convertPanelSource' && row.convert) {
    row.convert.convertPanelSource = String(value)
  } else if (slotId === 'conditions') {
    // 多值槽位也能整槽写入（条件下拉在「无法提取」态走这里，别再静默丢掉）
    row.slots.conditions = Array.isArray(value) ? value.map((item) => String(item)) : [String(value)]
  } else if (slotId === 'elements') {
    row.slots.elements = Array.isArray(value) ? value.map((item) => String(item)) : [String(value)]
  } else if (slotId === 'teammateProfessions') {
    row.slots.teammateProfessions = Array.isArray(value) ? value.map(String) : [String(value)]
  } else if (SINGLE_TEXT_SLOT_IDS.includes(slotId)) {
    ;(row.slots as unknown as Record<string, string>)[slotId] = String(value)
  } else {
    // 没接的槽位 id **必须炸出来**：用户 2026-10-21 报的「条件改了不保存」就是这里少了分支、被静默吞掉
    throw new Error(`setSlot: 槽位 ${slotId} 没有写入分支`)
  }
  const slots = slotId.startsWith('convert') ? row.convert : row.slots
  syncUnableSlot(row, slotId, (slots as unknown as Record<string, unknown> | null)?.[slotId])
  markKeywordDirty(row)
}

/**
 * 槽位改完同步 `unableSlots`：值里还有 `无法提取` → 记上（阶段二的「按无处理」提示才准）；
 * 改成真值 / `无` 了 → 摘掉（不然提示会残留成假话）。
 */
function syncUnableSlot(row: KeywordRow, slotId: string, value: unknown) {
  const hasUnable = Array.isArray(value) ? value.includes(UNABLE) : String(value ?? '').trim() === UNABLE
  const listed = row.unableSlots.includes(slotId)
  if (hasUnable && !listed) row.unableSlots = [...row.unableSlots, slotId]
  if (!hasUnable && listed) row.unableSlots = row.unableSlots.filter((id) => id !== slotId)
}

function multiValues(row: KeywordRow, slotId: string): string[] {
  if (slotId === 'conditions') return row.slots.conditions
  if (slotId === 'elements') return row.slots.elements
  return []
}

function setKeywordTeammateProfession(row: KeywordRow, profession: string, checked: boolean) {
  const choices = optionsOf('teammateProfessions').filter((option) => option !== NONE && option !== UNABLE)
  const next = choices.filter((option) =>
    option === profession ? checked : row.slots.teammateProfessions?.includes(option),
  )
  setSlot(row, 'teammateProfessions', next.length ? next : [NONE])
}

function addMulti(row: KeywordRow, slotId: string) {
  const list = multiValues(row, slotId).filter((item) => item !== NONE && item !== '')
  list.push('')
  if (slotId === 'conditions') row.slots.conditions = list.length ? list : [NONE]
  else row.slots.elements = list.length ? list : [NONE]
  syncUnableSlot(row, slotId, multiValues(row, slotId))
  markKeywordDirty(row)
}

function setMulti(row: KeywordRow, slotId: string, index: number, value: string) {
  const list = [...multiValues(row, slotId)]
  list[index] = value
  if (slotId === 'conditions') row.slots.conditions = list
  else row.slots.elements = list
  syncUnableSlot(row, slotId, list)
  markKeywordDirty(row)
}

function removeMulti(row: KeywordRow, slotId: string, index: number) {
  const list = multiValues(row, slotId).filter((_, i) => i !== index)
  const next = list.length ? list : [NONE]
  if (slotId === 'conditions') row.slots.conditions = next
  else row.slots.elements = next
  syncUnableSlot(row, slotId, next)
  markKeywordDirty(row)
}

function removeRow(row: KeywordRow) {
  removedPredictions.add(row.identity)
  if (detailKey.value === row.key) toggleDetail('')
  rows.value = rows.value.filter((entry) => entry.key !== row.key)
  for (const blocks of Object.values(draftSlots.value)) {
    for (const block of blocks) block.effects = block.effects.filter((effect) => effect.origin !== row.key)
  }
  messageKind.value = 'ok'
  message.value = `已删除该条关键字及其待录入效果`
}

// ---------------------------------------------------------------- 增益编辑（阶段二）

// ---------------------------------------------------------------- [解析]（智能覆盖）

function keywordPayload() {
  return rows.value.map((row) => ({
    key: row.key,
    slots: {
      ...row.slots,
      conditions: [...row.slots.conditions],
      teammateProfessions: [...(row.slots.teammateProfessions ?? [])],
    },
    convert: row.convert ? { ...row.convert } : null,
    stackMax: row.stackMax,
    durationSeconds: row.durationSeconds,
    anchors: row.anchors,
    rawText: row.sentence,
    origin: row.origin,
  }))
}

function mergeParseRows(parsed: NanokaParseResultRow[]) {
  const byKey = new Map(parsed.map((row) => [row.key, row]))
  const next: KeywordRow[] = []
  const usedKeys = new Set<string>()
  for (const row of rows.value) {
    const result = byKey.get(row.key)
    if (!result) {
      next.push(row)
      continue
    }
    usedKeys.add(row.key)
    next.push({
      ...row,
      gain:
        result.effect == null
          ? row.gain
          : defaultGain(result.effect as NanokaLayerCEffect),
      conflicts: result.conflicts ?? [],
      stale: Boolean(result.stale),
      blocked: Boolean(result.blocked),
      blockReason: result.blockReason ?? '',
      added: Boolean(result.added),
      keywordDirty: false,
    })
  }
  // 关键字新增 → 追加新行
  for (const result of parsed) {
    if (usedKeys.has(result.key)) continue
    const keyword = rows.value.find((row) => row.key === result.key)
    if (result.effect == null || !keyword) continue
    next.push({
      ...keyword,
      gain: defaultGain(result.effect as NanokaLayerCEffect),
      conflicts: result.conflicts ?? [],
      added: true,
      stale: false,
      blocked: false,
    })
  }
  rows.value = next
}

async function runParse() {
  if (busy.value) return
  const selectedRows = rows.value.filter((row) => row.keywordDirty && !row.needsReview)
  if (!selectedRows.length) return
  const revisions = new Map(selectedRows.map((row) => [row.key, row.keywordRevision]))
  rememberDraft()
  parsing.value = true
  message.value = ''
  try {
    const { result, message: serverMessage } = await parseNanokaBuffs({
      rows: selectedRows.map((row) => ({
        key: row.key,
        effect: row.gain ? ({ ...row.gain } as Partial<NanokaLayerCEffect>) : null,
        dirty: { ...row.dirty },
      })),
      keywords: keywordPayload().filter((keyword) => revisions.has(keyword.key)),
      agentId: kind.value === 'agent' ? selectedId.value : '',
    })
    const currentKeys = new Set(rows.value.filter((row) => revisions.get(row.key) === row.keywordRevision).map((row) => row.key))
    mergeParseRows(result.rows.filter((row) => currentKeys.has(row.key)))
    refreshNanokaBuffDraft(kind.value, draftSlots.value, rows.value)
    messageKind.value = 'ok'
    message.value = serverMessage
    // 切页**只能由用户点页签**（用户 2026-10-21 报的 bug：改完条件下拉就被甩到阶段二）：
    // 这里以前有一句 `if (page === 'stage1') page = 'stage2'`，而「关键字一改就自动重算」走的也是
    // 这个函数 —— 于是任何一次编辑都会顺手把用户踢到阶段二。去掉它：编辑不换页、重算不换页。
  } catch (err) {
    handleError(err, '解析失败')
  } finally {
    parsing.value = false
    if (rows.value.some((row) => row.keywordDirty && revisions.get(row.key) !== row.keywordRevision)) {
      scheduleAutoParse()
    }
  }
}

/**
 * 切页（用户 2026-10-17）：切到阶段二时**自动重算**，不再单独放一个「全部解析」按钮 ——
 * 这点计算量不值得多按一次。只有关键字被改过（`keywordDirty`）才重算，没改就是纯切页。
 */
async function switchPage(next: Page) {
  page.value = next
  if (next === 'catalog') {
    await nextTick()
    revealSelection(catalogList.value, '[aria-pressed="true"]')
    return
  }
  if (next !== 'stage2') return
  if (rows.value.some((row) => row.keywordDirty)) await runParse()
}

function resolveConflict(row: KeywordRow, conflict: NanokaParseConflict, choice: 'mine' | 'theirs') {
  if (!row.gain) return
  if (choice === 'theirs') {
    const field = conflict.field as keyof BuffEffect
    row.gain = { ...row.gain, [field]: conflict.theirs } as BuffEffect
    row.dirty = { ...row.dirty, [conflict.field]: false }
  } else {
    row.dirty = { ...row.dirty, [conflict.field]: true }
  }
  row.conflicts = row.conflicts.filter((item) => item.field !== conflict.field)
  if (choice === 'theirs') {
    for (const blocks of Object.values(draftSlots.value)) {
      for (const block of blocks) {
        for (const effect of block.effects) {
          if (effect.origin === row.key && (effect.id === row.key || row.children?.length === 1)) {
            Object.assign(effect, { [conflict.field]: conflict.theirs })
            const child = row.children?.find((item) => item.effect.id === effect.id)
            if (child) child.dirty = child.dirty.filter((field) => field !== conflict.field)
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------- 阶段二：左选右看（主从布局）

/**
 * **清单排序**（用户 2026-10-16）：`核心被动 → 额外能力 → 招式文本（按类别 / 招式）→ 影画 1..6`；
 * 音擎 = `基础(fixed) → 精炼 1..5`。**影画固定最后**，不许混在中间。下拉选项顺序与清单一致。
 */
const SLOT_SORT_GROUPS: Record<string, number> = { core: 0, extra: 1, fixed: 0 }
const SKILL_CATEGORY_ORDER = ['basic', 'dodge', 'assist', 'special', 'chain', 'ultimate', 'other']

function slotSortKey(slot: string): [number, number, string] {
  if (slot in SLOT_SORT_GROUPS) return [SLOT_SORT_GROUPS[slot] ?? 0, 0, slot]
  if (slot.startsWith('skill-')) {
    const category = slot.split('-')[1] ?? ''
    const index = SKILL_CATEGORY_ORDER.indexOf(category)
    return [2, index < 0 ? 99 : index, slot]
  }
  const talent = /^talent-(\d+)$/.exec(slot)
  if (talent) return [3, Number(talent[1]), slot] // 影画 1..6 固定最后
  const refinement = /^refinement-(\d+)$/.exec(slot)
  if (refinement) return [1, Number(refinement[1]), slot] // 音擎：基础 → 精炼 1..5
  return [9, 0, slot]
}

/** 阶段二清单 / 下拉都用这个顺序（影画最后） */
const orderedRows = computed(() =>
  [...rows.value].sort((left, right) => {
    const a = slotSortKey(left.itemSlot)
    const b = slotSortKey(right.itemSlot)
    if (a[0] !== b[0]) return a[0] - b[0]
    if (a[1] !== b[1]) return a[1] - b[1]
    if (a[2] !== b[2]) return a[2].localeCompare(b[2])
    return left.sentenceIndex - right.sentenceIndex || left.key.localeCompare(right.key)
  }),
)

const draftSlots = ref<NanokaDraftSlots>({})
const activeDraftSlot = ref('0')
const draftEditor = ref<InstanceType<typeof AdminBuffEffectEditor>>()
watch([page, draftSlots], () => draftEditor.value?.clearRemoval())
const draftSlotOptions = computed(() => kind.value === 'agent'
  ? Array.from({ length: 7 }, (_, index) => ({ id: String(index), label: `${index}影` }))
  : [{ id: 'fixed', label: '基础' }, ...Array.from({ length: 5 }, (_, index) => ({ id: String(index), label: `精${index + 1}` }))])
const activeDraftBlocks = computed<BuffEffectBlock[]>({
  get: () => draftSlots.value[activeDraftSlot.value] ?? [],
  set: (blocks) => { draftSlots.value[activeDraftSlot.value] = blocks },
})
const conflictRows = computed(() => orderedRows.value.filter((row) => row.conflicts.length || row.blocked))
watch(draftSlots, () => {
  writePlan.value = null
  writeMessage.value = ''
  confirmVisible.value = false
}, { deep: true })
watch(() => items.value.map((item) => item.rawText), () => {
  if (byLearning.value.length) {
    writePlan.value = null
    confirmVisible.value = false
  }
})
watch(owner, (_, previous) => {
  if (items.value.length) {
    rememberDraft()
    parked.set(previous, { rows: rows.value, slots: draftSlots.value })
  }
  resetAll()
})
onBeforeUnmount(() => { if (autoParseTimer) clearTimeout(autoParseTimer) })

// ---------------------------------------------------------------- 写入（准备 → 确认写入）

function buildApplyRows(): NanokaApplyRow[] {
  return nanokaDraftApplyRows(kind.value, draftSlots.value, rows.value)
}

async function runApply(dryRun: boolean) {
  if (busy.value || rows.value.some((row) => row.keywordDirty)) return
  if (!selectedId.value) {
    messageKind.value = 'err'
    message.value = `请先选一个本地${kindLabel.value}`
    return
  }
  rememberDraft()
  const stale = stalePrefill(items.value, rows.value)
  if (stale) {
    messageKind.value = 'err'
    message.value = stale.itemSlotLabel + '原文已变化，请重新化简或核实后转为手动。'
    confirmVisible.value = false
    return
  }
  const validation = Object.values(draftSlots.value).flatMap((blocks) => validateEffectGroups(blocks).errors)
  if (validation.length || conflictRows.value.some((row) => row.conflicts.length)) {
    messageKind.value = 'err'
    message.value = validation.join('；') || '请先处理解析冲突，再准备写入'
    return
  }
  if (!buildApplyRows().length) {
    messageKind.value = 'err'
    message.value = '没有可写入的增益行，请确认招式目标或补齐关键字。'
    return
  }
  writing.value = true
  message.value = ''
  try {
    const { result, message: serverMessage } = await applyNanokaBuffs({
      kind: kind.value,
      id: selectedId.value,
      rows: buildApplyRows(),
      dryRun,
      learningPreview: dryRun ? undefined : writePlan.value?.learningPreview,
    })
    writePlan.value = result
    const labelByKey = new Map<string, string>()
    for (const detail of result.details) {
      for (const effect of detail.effects) labelByKey.set(String(effect.id), effect.writeLabel)
    }
    for (const row of rows.value) {
      const label = labelByKey.get(row.key)
      if (label) row.writeLabel = label
    }
    messageKind.value = result.writeError ? 'err' : 'ok'
    message.value = serverMessage
    writeMessage.value = serverMessage
    if (dryRun) confirmVisible.value = true
    else {
      confirmVisible.value = false
      // 真的写进去了 → 0 增益列表要重新查（处理完的条目从列表消失；只读查询）
      if (!result.writeError) {
        await store.loadAll(true)
        void loadEmptyTargets()
      }
    }
  } catch (err) {
    if (byLearning.value.length) {
      confirmVisible.value = false
      writePlan.value = null
    }
    handleError(err, '写入失败')
  } finally {
    writing.value = false
  }
}

function closeConfirm() {
  if (writing.value) return
  confirmVisible.value = false
}

const confirmMessage = computed(() => {
  const plan = writePlan.value
  if (!plan) return '还没有写入准备结果。'
  const blocks = plan.details
    .filter((detail) => detail.ok)
    .map(
      (detail) =>
        `${writeDestination(detail)} · 块「${detail.blockName ?? ''}」：新增 ${detail.added} / 重复跳过 ${detail.duplicates}`,
    )
  const skills = plan.skillDescs.map(
    (item) =>
      `招式「${item.skillName}」描述：${item.appended ? '追加' : item.duplicate ? '已含' : '未改'}${item.reason ? `（${item.reason}）` : ''}`,
  )
  return [`将新增 ${plan.updated} 条增益 / 重复跳过 ${plan.skipped}`, ...blocks, ...skills]
    .filter(Boolean)
    .join('\n')
})

const canWrite = computed(() => !busy.value && !rows.value.some((row) => row.keywordDirty) && applyCount.value > 0)

function writeDestination({ container, containerIndex }: { container: string; containerIndex: number | null }) {
  return landingTitle({ container, index: containerIndex, label: containerIndex === null ? container : `${container}[${containerIndex}]` })
}

const wasteCount = computed(() =>
  wasteBlocks.value.reduce((total, block) => total + block.wasteSentences.length, 0),
)

// 只记录查阅位置。提取、重解析和写入仍处理全部来源，不受当前句影响。
const profession = ref('')
const professions = computed(() => [...new Set(localOptions.value.map(option => option.profession).filter(Boolean))])
const catalog = computed(() => localOptions.value.filter(option => !profession.value || option.profession === profession.value))
const selectedSentence = ref('')
const detailKey = ref('')
const sentenceList = ref<HTMLElement>()
const keywordList = ref<HTMLElement>()
const originalText = ref<HTMLElement>()
const catalogList = ref<HTMLElement>()
let keywordTop = 0

const review = computed(() => visibleItems.value.flatMap(item =>
  keywordSentences(item).map((sentence, index) => {
    const entries = rowsForSentence(item.slot, sentence.sentenceIndex)
    const attention = entries.some(row => !row.anchors.ok || row.blocked || row.reviewReasons.length || row.conflicts.length
      || row.unableSlots.some(isHardUnable))
    return {
      item, sentence, entries, attention, first: index === 0,
      id: item.slot + '/' + sentence.sentenceIndex,
    }
  }),
))
const currentIndex = computed(() => Math.max(0, review.value.findIndex(line => line.id === selectedSentence.value)))
const current = computed(() => review.value[currentIndex.value])
const activeItem = computed(() => current.value?.item)
const activeSentence = computed(() => current.value?.sentence)
const needsReview = computed(() => review.value.filter(line => line.attention))
const applyCount = computed(() => buildApplyRows().length)

function revealSelection(list: HTMLElement | undefined, selector: string) {
  const button = list?.querySelector(selector)
  if (!list || !button) return
  const area = list.getBoundingClientRect()
  const target = button.getBoundingClientRect()
  if (target.top < area.top || target.bottom > area.bottom) {
    list.scrollTop += target.top - area.top - (list.clientHeight - target.height) / 2
  }
}

watch(selectedId, (id) => {
  if (profession.value && !catalog.value.some(option => option.id === id)) profession.value = ''
  void nextTick(() => revealSelection(catalogList.value, '[aria-pressed="true"]'))
})

function goToSentence(index: number) {
  const line = review.value[index]
  if (!line) return
  selectedSentence.value = line.id
  detailKey.value = ''
  void nextTick(() => revealSelection(sentenceList.value, '[aria-current="true"]'))
}

function nextIssue() {
  const later = review.value.findIndex((line, index) => index > currentIndex.value && line.attention)
  goToSentence(later < 0 ? review.value.findIndex(line => line.attention) : later)
}

function toggleDetail(key: string) {
  if (key) keywordTop = keywordList.value?.scrollTop ?? 0
  detailKey.value = key
  void nextTick(() => {
    if (keywordList.value) keywordList.value.scrollTop = key ? 0 : keywordTop
  })
}

watch(() => current.value?.sentence, () => {
  detailKey.value = ''
  if (keywordList.value) keywordList.value.scrollTop = 0
  if (originalText.value) originalText.value.scrollTop = 0
})
watch([kind, profession], () => {
  if (catalogList.value) catalogList.value.scrollTop = 0
})
watch(kind, () => {
  profession.value = ''
  emptyData.value = null
  emptyMessage.value = ''
})

// 原生 dialog 负责焦点约束和返回，按下与抬起都在遮罩上才关闭。
const vNbfModal = {
  mounted: (el: HTMLDialogElement) => el.showModal(),
  beforeUnmount: (el: HTMLDialogElement) => el.close(),
}
const auxiliary = ref<'learning' | 'waste' | 'conflicts' | 'plan' | 'status' | null>(null)
const auxiliaryTitle = computed(() => {
  if (auxiliary.value === 'learning') return '增益学习与复核'
  if (auxiliary.value === 'waste') return '废原文'
  if (auxiliary.value === 'conflicts') return '解析校对'
  if (auxiliary.value === 'plan') return writePlan.value?.dryRun ? '写入预览' : '写入结果'
  return '操作信息'
})
const statusText = computed(() => {
  if (busy.value) {
    if (fetching.value || extracting.value) return statusLine.value || '正在抓取 Nanoka 资料…'
    if (simplifying.value) return '正在化简关键字…'
    if (parsing.value) return '正在按修改后的关键字解析…'
    return '正在处理写入请求…'
  }
  if (messageKind.value === 'err' && message.value) return message.value
  if (page.value === 'catalog' && items.value.length) return '当前草稿已保留，切回校对或编辑即可继续。更换对象或重新抓取会重置草稿。'
  if (message.value) return message.value
  if (items.value.length) return statusLine.value
  if (selectedLocal.value) return '已选中' + kindLabel.value + '「' + selectedLocal.value.name + '」，点击「抓取增益」开始校对'
  return '选择本地' + kindLabel.value + '后点击「抓取增益」，确认写入前不会修改增益库'
})

const rulesQuery = ref('')
const ruleGroups = computed(() => {
  const query = rulesQuery.value.trim().toLowerCase()
  const groups = rules.value?.groups ?? []
  if (!query) return groups
  return groups.map(group => ({
    ...group,
    items: group.items.filter(rule => [group.title, rule.game, rule.slot, rule.field, rule.note]
      .some(value => value?.toLowerCase().includes(query))),
  })).filter(group => group.items.length)
})

const actionPrompt = ref<InstanceType<typeof AdminActionPrompt>>()
</script>

<template>
  <section class="nanoka-buff-panel" aria-label="Nanoka 增益">
    <header class="nbf-top">
      <h2><i><ArcadeIcon name="buff" :size="23" /></i>Nanoka 增益</h2>
      <nav class="nbf-page-tabs" aria-label="增益录入阶段">
        <button type="button" :aria-pressed="page === 'catalog'" @click="switchPage('catalog')">
          <ArcadeIcon name="grid" :size="16" />本地目录
        </button>
        <button type="button" :aria-pressed="page === 'stage1'" :disabled="!items.length" @click="switchPage('stage1')">
          <em>01</em> 关键字校对
        </button>
        <button type="button" :aria-pressed="page === 'stage2'" :disabled="!items.length"
          @click="switchPage('stage2')"><em>02</em> 增益编辑</button>
      </nav>
      <button type="button" class="nbf-guide" @click="openRules"><ArcadeIcon name="book" :size="18" />解析规则</button>
    </header>

    <div class="nbf-toolbar">
      <div class="nbf-kind-tabs">
        <button v-for="(label, id) in { agent: '角色', wengine: '音擎' }" :key="id" type="button"
          :disabled="busy" :aria-pressed="kind === id" @click="switchKind(id)">{{ label }}</button>
      </div>
      <div class="nbf-selector">
        <label :for="localSelectorId">本地{{ kindLabel }}</label>
        <AgentFuzzySelect :key="kind" v-model="selectedId" :agents="localOptions" :input-id="localSelectorId"
          :empty-label="'搜索' + kindLabel + '名称或 ID'" placeholder="输入名称或 ID" :no-match-label="'无匹配' + kindLabel" :disabled="busy" />
      </div>
      <button type="button" class="nbf-fetch" :class="{ 'is-secondary': page === 'stage2' }" :disabled="busy || !selectedId" @click="fetchAndExtract">
        <ArcadeIcon name="swap" :size="16" />{{ fetching ? '抓取中…' : extracting ? '抽取中…' : '抓取增益' }}
      </button>
      <button type="button" class="nbf-empty-btn" :disabled="busy || emptyLoading" @click="openEmptyTargets">
        {{ emptyButtonLabel }}
      </button>
      <div class="nbf-actions">
        <template v-if="page !== 'stage2'">
          <button type="button" :disabled="page === 'catalog' || busy" @click="auxiliary = 'waste'">废原文 {{ wasteCount }}</button>
          <button type="button" :disabled="page === 'catalog' || busy" @click="simplifyAll">{{ simplifying ? '化简中…' : '全部化简' }}</button>
        </template>
        <template v-else>
          <button type="button" :class="{ 'nbf-warning': conflictRows.length }" :disabled="!conflictRows.length"
            @click="auxiliary = 'conflicts'">解析校对 {{ conflictRows.length }}</button>
          <button type="button" class="nbf-fetch" :disabled="!canWrite" @click="runApply(true)">
            {{ writing ? '处理中…' : '预览写入' }}
          </button>
        </template>
      </div>
    </div>

    <section v-if="page === 'catalog'" class="nbf-card nbf-catalog">
      <header class="nbf-card-head">
        <h3><ArcadeIcon name="grid" :size="18" />本地{{ kindLabel }}<span class="nbf-number">{{ catalog.length }}</span></h3>
        <div class="nbf-professions">
          <button v-for="value in ['', ...professions]" :key="value" type="button" :aria-pressed="profession === value"
            @click="profession = profession === value ? '' : value">{{ value || '全部' }}</button>
        </div>
      </header>
      <div ref="catalogList" class="nbf-catalog-list nbf-scroll">
        <button v-for="option in catalog" :key="option.id" type="button" class="nbf-object" :disabled="busy"
          :title="option.name + ' · ' + option.id" :aria-pressed="option.id === selectedId" @click="selectedId = option.id">
          <CalculatorAvatar :name="option.name" :avatar-image="option.avatar" />
          <span><strong>{{ option.name }}</strong><small>{{ option.meta }}</small></span>
          <b :class="{ 'is-zero': !option.effectCount }">{{ option.effectCount }} 条</b>
        </button>
        <p v-if="!catalog.length" class="empty-hint">暂无匹配的{{ kindLabel }}</p>
      </div>
    </section>

    <div v-if="items.length" v-show="page === 'stage1'" class="nbf-review">
      <aside class="nbf-card nbf-directory">
        <header class="nbf-card-head">
          <h3><ArcadeIcon name="list" :size="18" />原句<span class="nbf-number">{{ review.length }}</span></h3>
          <button type="button" :disabled="!needsReview.length" :class="{ 'nbf-warning': needsReview.length }"
            title="定位下一条待核对的原句" @click="nextIssue">待核对 {{ needsReview.length }}</button>
        </header>
        <div ref="sentenceList" class="nbf-scroll">
          <template v-for="(line, index) in review" :key="line.id">
            <h4 v-if="line.first" :title="sourceTitle(line.item)">{{ sourceTitle(line.item) }}</h4>
            <button type="button" class="nbf-sentence" :aria-current="index === currentIndex"
              :title="line.sentence.rawSentence" @click="goToSentence(index)">
              <b>{{ String(line.sentence.sentenceIndex + 1).padStart(2, '0') }}</b>
              <span>{{ line.sentence.rawSentence }}</span>
              <small :class="{ 'nbf-warning': line.attention }">{{ line.attention ? '!' : line.entries.length }}</small>
            </button>
          </template>
          <p v-if="!review.length" class="empty-hint">没有提取出关键字</p>
        </div>
      </aside>

      <section v-if="current && activeItem && activeSentence" class="nbf-card nbf-item">
        <header class="nbf-card-head">
          <label class="nbf-jump-box">
            <span aria-hidden="true">{{ sourceTitle(activeItem) }}</span>
            <ArcadeIcon name="go" :size="15" />
            <select class="nbf-jump" aria-label="选择原句" :value="currentIndex"
              @change="goToSentence(Number(($event.target as HTMLSelectElement).value))">
              <option v-for="(line, index) in review" :key="line.id" :value="index">
                {{ line.attention ? '待核对 · ' : '' }}{{ line.item.slotLabel }} · 第 {{ line.sentence.sentenceIndex + 1 }} 句 · {{ line.sentence.rawSentence.slice(0, 26) }}
              </option>
            </select>
          </label>
          <h3 class="nbf-item-title" :title="sourceTitle(activeItem)">{{ sourceTitle(activeItem) }}</h3>
          <div class="nbf-paging">
            <button aria-label="上一句" type="button" :disabled="!currentIndex" @click="goToSentence(currentIndex - 1)">
              <ArcadeIcon name="go" :size="17" />
            </button>
            <span>{{ currentIndex + 1 }} / {{ review.length }}</span>
            <button aria-label="下一句" type="button" :disabled="currentIndex + 1 === review.length" @click="goToSentence(currentIndex + 1)">
              <ArcadeIcon name="go" :size="17" />
            </button>
          </div>
        </header>
        <div class="nbf-source-bar">
          <b>第 {{ activeSentence.sentenceIndex + 1 }} 句</b>
          <button type="button" @click="sourceDialog = { view: 'comparison', item: activeItem, sentence: activeSentence }">对比原文</button>
          <button type="button" @click="sourceDialog = { view: 'original', item: activeItem }">展示原文</button>
          <button type="button" @click="sourceDialog = { view: 'keywords', item: activeItem }">关键字一览</button>
          <button type="button" :disabled="busy" @click="simplifyOne(activeItem.slot)">化简本块</button>
        </div>
        <div ref="originalText" class="nbf-raw-text">{{ activeSentence.rawSentence }}</div>
        <div class="nbf-landing">
          <b>关键字 {{ current.entries.length }}</b>
          <span v-if="activeItem.landing" :title="activeItem.landing.label">写入 {{ landingTitle(activeItem.landing) }}</span>
          <span v-if="activeItem.skillDesc" :title="activeItem.skillDesc.skillName">招式描述 · {{ activeItem.skillDesc.skillName }}</span>
        </div>
        <div ref="keywordList" class="nbf-scroll nbf-keys" @keydown.esc="detailKey && toggleDetail('')">
          <div v-for="(row, rowIndex) in current.entries" v-show="!detailKey || detailKey === row.key"
            :key="row.key" class="nbf-kw-row" :class="{ 'nbf-kw-row-off': !row.recorded && row.anchors.ok }">
            <p v-if="row.reviewReasons.length" class="nbf-warning">{{ row.reviewReasons.join(' · ') }}</p>
            <header class="nbf-kw-head">
              <span class="nbf-kw-index" :class="{ 'is-pending': row.keywordDirty }" :title="row.keywordDirty ? '待重解析' : undefined">B{{ rowIndex + 1 }}</span>
              <span class="nbf-kw-summary">{{ formatKeywordSummary(row) }}</span>
              <span v-if="row.tautologyDropped.length" class="nbf-badge nbf-badge-muted">
                同义反复已忽略
              </span>
              <!-- 合集扇出：只标来源（抽取层），不入库、不进结算 -->
              <span
                v-if="row.collection"
                class="nbf-badge nbf-badge-collection"
                :title="row.collection.note"
              >
                合集：{{ row.collection.title }}
              </span>
              <span v-if="row.inherited" class="nbf-badge nbf-badge-inherit">
                {{ row.inherited.label }}
              </span>
              <span v-if="!row.anchors.ok" class="nbf-badge nbf-badge-warn">
                招式目标待确认
              </span>
              <span v-else-if="!row.recorded" class="nbf-badge nbf-badge-drop">
                这条不录 · {{ row.dropReason }}
              </span>
              <button type="button" class="nbf-mini-btn" @click="toggleDetail(detailKey ? '' : row.key)">
                {{ detailKey ? '返回' : '详情' }}
              </button>
              <button type="button" class="nbf-mini-btn nbf-danger" @click="removeRow(row)" :disabled="busy">删除</button>
            </header>

            <div class="nbf-slots">
              <!--
                槽位格子（用户 2026-10-21 报的 bug 修法）：
                `无法提取` / `无` / 遗留旧值**一律有下拉**，选项里包含当前值 → 不再出现「请选择…」；
                不录 / 被阻断的条显示**锁定态（禁用 + 当前值）**。
                `无值` 槽位仍默认隐藏，[详情] 才铺开。
              -->
              <div
                v-for="entry in slotEntries(row)"
                :key="`s-${entry.id}`"
                class="nbf-slot" :data-slot="entry.id"
                :class="{
                  'nbf-slot-unable': entry.unable,
                  'nbf-slot-empty': entry.hidden,
                  'nbf-slot-locked': isSlotLocked(row, entry.id),
                }"
                :title="isSlotLocked(row, entry.id) ? slotLockReason(row, entry.id) : slotHint(entry.id)"
              >
                <span class="nbf-slot-label" :title="slotHint(entry.id)">
                  <template v-if="entry.unable">{{ entry.label }}</template>
                  <template v-else>{{ entry.label }}</template>
                  <!-- 敌人削弱族的目标默认值是「全队」（原文没写明给谁）→ 淡色「默认」提示，方便一眼改 -->
                  <em
                    v-if="!entry.unable && String(row.sources[entry.id] ?? '').startsWith('default-team')"
                    class="nbf-default-mark"
                    >默认</em
                  >
                </span>
                <em v-if="entry.unable" class="nbf-unable-tag" :class="isHardUnable(entry.id) ? 'is-hard' : 'is-soft'">
                  {{ isHardUnable(entry.id) ? '待补（阻断）' : '按无处理' }}
                </em>

                <!-- 锁定态：禁用下拉，只显示当前值（不是「请选择…」） -->
                <select
                  v-if="isSlotLocked(row, entry.id)"
                  class="nbf-slot-input" :aria-label="entry.label"
                  disabled
                  :title="slotLockReason(row, entry.id)"
                >
                  <option :value="slotEditValue(entry)">{{ displaySlotValue(entry.id, slotEditValue(entry)) }}</option>
                </select>

                <div v-else-if="entry.id === 'teammateProfessions'" class="nbf-teammate-options">
                  <label
                    v-for="profession in optionsOf(entry.id).filter((option) => option !== NONE && option !== UNABLE)"
                    :key="profession"
                    class="nbf-chip"
                  >
                    <input
                      type="checkbox"
                      :checked="row.slots.teammateProfessions?.includes(profession)"
                      @change="setKeywordTeammateProfession(row, profession, ($event.target as HTMLInputElement).checked)"
                    />
                    {{ profession }}
                  </label>
                </div>

                <!-- 条件与元素按各自的合法选项编辑。 -->
                <template v-else-if="MULTI_SLOT_IDS.includes(entry.id)">
                  <div class="nbf-conditions">
                    <div
                      v-for="(value, valueIndex) in multiValues(row, entry.id)"
                      :key="`m-${valueIndex}`"
                      class="nbf-condition"
                    >
                      <select
                        class="nbf-slot-input" :aria-label="entry.label"
                        :value="value"
                        @change="setMulti(row, entry.id, valueIndex, ($event.target as HTMLSelectElement).value)"
                      >
                        <option v-for="option in slotOptionsFor(entry.id, value)" :key="option" :value="option">
                          {{ displaySlotValue(entry.id, option) }}
                        </option>
                      </select>
                      <button
                        type="button"
                        class="nbf-mini-btn nbf-danger"
                        @click="removeMulti(row, entry.id, valueIndex)"
                      >
                        ×
                      </button>
                    </div>
                    <button type="button" class="nbf-multi-add" @click="addMulti(row, entry.id)">
                      ＋ 添加{{ entry.label }}
                    </button>
                  </div>
                </template>

                <!-- 数字槽位 -->
                <input
                  v-else-if="isNumberSlot(entry.id)"
                  type="number"
                  class="nbf-slot-input" :aria-label="entry.label"
                  :value="entry.value"
                  @change="setSlot(row, entry.id, ($event.target as HTMLInputElement).value)"
                />

                <!-- 单值下拉：选项 = 白名单 + 当前值（`无法提取` / `无` / 遗留旧值都能显示、能改） -->
                <select
                  v-else
                  class="nbf-slot-input" :aria-label="entry.label"
                  :value="slotEditValue(entry)"
                  @change="setSlot(row, entry.id, ($event.target as HTMLSelectElement).value)"
                >
                  <option
                    v-for="option in slotOptionsFor(entry.id, entry.value)"
                    :key="option"
                    :value="option"
                  >
                    {{ displaySlotValue(entry.id, option) }}
                  </option>
                </select>
              </div>
            </div>
            <div
              v-if="detailKey === row.key || !isEmptyKeywordSkillSlot(row)"
              class="nbf-slot nbf-skill-slot"
              :class="{ 'nbf-slot-empty': isEmptyKeywordSkillSlot(row) }"
            >
              <span class="nbf-slot-label">限定招式</span>
              <div v-if="!row.anchors.ok" class="nbf-skill-confirm">
                <p v-if="row.anchors.reason" class="nbf-sub">{{ row.anchors.reason }}</p>
                <AdminBuffSkillTargets v-if="row.anchors.skillTargets.length" :targets="row.anchors.skillTargets" disabled />
                <label
                  v-for="(target, targetIndex) in pendingKeywordSkillTargets(row)"
                  :key="targetIndex"
                  class="nbf-skill-candidate"
                >
                  <span>{{ target.name }}</span>
                  <select
                    v-if="candidateSkillIds(target).length"
                    v-model="row.pendingSkillChoices[targetIndex]"
                    class="nbf-slot-input"
                    :disabled="busy"
                  >
                    <option value="">请选择招式</option>
                    <option v-for="id in candidateSkillIds(target)" :key="id" :value="id">
                      {{ skillNames.has(id) ? skillNames.get(id) + ' · ' : '' }}{{ id }}
                    </option>
                  </select>
                  <span v-else class="nbf-sub">当前无可选招式</span>
                </label>
                <button
                  type="button"
                  class="nbf-mini-btn"
                  :disabled="busy || !canConfirmKeywordSkillTargets(row)"
                  @click="confirmKeywordSkillTargets(row)"
                >确认招式目标</button>
              </div>
              <AdminBuffSkillTargets
                v-else
                :targets="row.anchors.skillTargets"
                :agent-id="kind === 'agent' ? selectedId : undefined"
                :disabled="busy"
                @add="addKeywordSkillTargets(row, $event)"
                @remove="setKeywordSkillTargets(row, row.anchors.skillTargets.filter((_, index) => index !== $event))"
                @clear="setKeywordSkillTargets(row, [])"
              />
            </div>
            <p v-if="!isEmptySlotValue(row.slots.duration) && row.slots.duration !== UNABLE" class="nbf-sub">
              增益备注记录时长 {{ row.slots.duration }}
            </p>
          </div>
          <p v-if="!current.entries.length" class="empty-hint">这句的关键字已删除，可重新化简本块。</p>
        </div>
      </section>
      <p v-else class="nbf-card empty-hint">当前没有带关键字的原句，可重新抓取或切到增益编辑。</p>
    </div>

    <section v-if="items.length" v-show="page === 'stage2'" class="editor-panel nbf-edit">
      <div class="nbf-draft-bar">
        <div class="mindscape-tabs">
          <button v-for="slot in draftSlotOptions" :key="slot.id" type="button" class="mindscape-tab"
            :aria-pressed="activeDraftSlot === slot.id" @click="activeDraftSlot = slot.id">{{ slot.label }}<small>{{ draftSlots[slot.id]?.length || 0 }}</small></button>
        </div>
        <span>数字为效果块数 · 仅编辑本次录入</span>
        <button type="button" class="nbf-undo" title="撤销本档上一次移除" :disabled="busy || !draftEditor?.restoreRemoval"
          @click="draftEditor?.restoreRemoval?.()">撤销<span>移除</span></button>
      </div>
      <AdminBuffEffectEditor ref="draftEditor" single-detail staging hint="移除仅影响本次录入，已入库的增益会保留。"
        :key="`${kind}-${selectedId}-${activeDraftSlot}`"
        v-model="activeDraftBlocks"
        :agent-id="kind === 'agent' ? selectedId : undefined"
        :owner-kind="kind"
        :owner-label="localName || selectedLocal?.name"
        :default-first-block-name="kind === 'agent' ? `${activeDraftSlot} 影` : activeDraftSlot === 'fixed' ? '基础效果' : `精炼 ${Number(activeDraftSlot) + 1}`"
        :save-state="writing ? 'saving' : writePlan && !writePlan.dryRun && !writePlan.writeError ? 'saved' : 'dirty'"
      />
    </section>

    <NanokaBuffLearning v-if="auxiliary === 'learning'" @close="closeSourceDialog" :key="kind + '/' + selectedId" :kind="kind" :owner-id="selectedId"
      :name="localName || selectedLocal?.name || ''" :items="items" :rows="rows" :draft="draftSlots"
      :busy="busy" @reject="(key) => { const row = rows.find((r) => r.key === key); if (row) removeRow(row) }">
      <section class="nbf-conflicts">
        <button type="button" class="nbf-mini-btn" :disabled="busy || !items.length" @click="prefill">按已启用规则补齐漏提</button>
        <div v-for="row in byLearning" :key="'auto-' + row.key">
          已验证预填 · {{ row.itemSlotLabel }} · {{ row.sentence }} · {{ row.learning?.terms.join(' → ') }}
          · 版本 {{ row.learning?.version.slice(0, 10) }}
          <button type="button" class="nbf-mini-btn" :disabled="busy" @click="manualReview(row)">核实后保留为人工录入</button>
          <button type="button" class="nbf-mini-btn" :disabled="busy" @click="removeRow(row)">移除预填</button>
        </div>
        <div v-for="row in rows.filter((r) => r.needsReview)" :key="row.key" class="form-error">
          原文有变化或对应不唯一，旧效果已暂停录入。{{ row.sentence }}
          <button type="button" class="nbf-mini-btn" @click="row.needsReview = false; row.blocked = false; row.keywordDirty = false">保留手动效果</button>
          <button type="button" class="nbf-mini-btn" @click="removeRow(row)">移除旧效果</button>
        </div>
      </section>
    </NanokaBuffLearning>

    <footer class="nbf-footer">
      <button type="button" class="nbf-status" :class="{ 'is-error': messageKind === 'err' && message && !busy }"
        :title="statusText" @click="auxiliary = 'status'">
        <span role="status">{{ statusText }}</span><ArcadeIcon name="upRight" :size="14" />
      </button>
      <button v-if="writePlan" class="nbf-plan-btn" type="button" @click="auxiliary = 'plan'">{{ writePlan.dryRun ? '查看预览' : '写入结果' }}</button>
      <button type="button" class="nbf-plan-btn" @click="auxiliary = 'learning'">学习与复核 {{ rows.filter(r => r.needsReview || r.learning).length || '' }}</button>
      <span v-if="items.length" class="nbf-count">关键字 <b>{{ rows.length }}</b>　待录入 <b>{{ applyCount }}</b></span>
    </footer>

    <Teleport to="body">
      <dialog v-if="sourceDialog || (auxiliary && auxiliary !== 'learning')" v-nbf-modal aria-labelledby="nbf-source-title" class="nbf-modal-mask"
        @cancel.prevent="closeSourceDialog" @pointerdown="onMaskPointerDown" @click="onMaskClick">
        <div class="nbf-modal">
          <header class="nbf-modal-head">
            <h4 id="nbf-source-title">{{ sourceDialog ? sourceDialogTitles[sourceDialog.view] : auxiliaryTitle }}</h4>
            <button type="button" aria-label="关闭" @click="closeSourceDialog"><ArcadeIcon name="x" /></button>
          </header>
          <div class="nbf-scroll nbf-modal-body">
            <template v-if="sourceDialog">
              <h5>{{ sourceTitle(sourceDialog.item) }}
                <template v-if="sourceDialog.view === 'comparison'"> · 第 {{ sourceDialog.sentence.sentenceIndex + 1 }} 句</template>
              </h5>
              <template v-if="sourceDialog.view === 'keywords'">
                <p class="nbf-sub">
                  写入槽位 {{ sourceDialog.item.landing ? landingTitle(sourceDialog.item.landing) : '—' }} ·
                  共 {{ keywordOverview.length }} 句，淡色为无关键字的句子
                </p>
                <ol class="nbf-original-list">
                  <li
                    v-for="sentence in keywordOverview"
                    :key="sentence.sentenceIndex"
                    :class="{
                      'nbf-original-current': sentence.sentenceIndex === activeSentence?.sentenceIndex,
                      'nbf-original-nokw': sentence.keywordCount === 0,
                    }"
                  >
                    <span class="nbf-chip">第 {{ sentence.sentenceIndex + 1 }} 句</span>
                    <span class="nbf-original-text">{{ sentence.rawSentence }}</span>
                    <span class="nbf-sub">
                      {{ sentence.keywordCount > 0 ? `${sentence.keywordCount} 条关键字` : '无关键字' }}
                    </span>
                  </li>
                </ol>
              </template>
              <div v-else-if="sourceDialog.view === 'comparison'" class="nbf-source-comparison">
                <section>
                  <h5>{{ originalComparisonSentence === null ? '整段原文' : '原文' }}</h5>
                  <p class="nbf-source-text">{{ originalComparisonSentence ?? sourceDialog.item.rawText }}</p>
                </section>
                <section>
                  <h5>提取出的关键字</h5>
                  <ul v-if="comparisonKeywordRows.length" class="nbf-source-text nbf-source-keywords">
                    <li v-for="(row, rowIndex) in comparisonKeywordRows" :key="row.key">
                      <span class="nbf-kw-index">B{{ rowIndex + 1 }}</span>
                      <span>{{ formatKeywordSummary(row) }}</span>
                    </li>
                  </ul>
                  <p v-else class="nbf-source-text">这句话目前没有关键字。</p>
                </section>
              </div>
              <p v-else class="nbf-source-text">
                <span
                  v-for="(segment, index) in originalSourceSegments"
                  :key="index"
                  :class="{ 'nbf-waste-mark': segment.waste }"
                >{{ segment.text }}</span>
              </p>

            </template>
            <section v-if="auxiliary === 'status'" class="nbf-details">
              <h5>当前状态</h5>
              <p>{{ statusText }}</p>
              <p v-if="statusLine && statusLine !== statusText">{{ statusLine }}</p>
              <h5>关键字校对</h5>
              <p>抓取在本机浏览器中完成。按原句检查关键字，用「详情」补齐隐藏字段。缺少属性、动作或数值的条目需先补齐。「废原文」可查看未单独提取为增益的句子。</p>
              <h5>增益编辑</h5>
              <p>切换影画或精炼编辑各档效果。预览涵盖全部档位，只有点击「确认写入」才会写入增益库。</p>
            </section>
            <section v-if="auxiliary === 'waste'" class="nbf-waste">
              <header class="nbf-stage-head">
                <h3>
                  {{ wasteCount }} 句 · 来自 {{ wasteBlocks.length }} 个来源块 · 不入库
                </h3>
                <div class="nbf-waste-actions">
                  <div class="nbf-toggle">
                    <button
                      type="button"
                      class="nbf-mini-btn"
                      :class="{ active: !wasteOnlySentences }"
                      @click="wasteOnlySentences = false"
                    >
                      整段
                    </button>
                    <button
                      type="button"
                      class="nbf-mini-btn"
                      :class="{ active: wasteOnlySentences }"
                      @click="wasteOnlySentences = true"
                    >
                      只看废句
                    </button>
                  </div>

                </div>
              </header>
              <div class="nbf-waste-blocks">
                <article v-for="block in wasteBlocks" :key="`wb-${block.itemKey}`" class="nbf-waste-block">
                  <header class="nbf-waste-block-head">
                    <span class="nbf-chip">{{ block.sourceTag }}</span>
                    <span class="nbf-sub">{{ block.wasteSentences.length }} 句解析不出</span>
                  </header>
                  <!-- 整段：原封不动；解析不出的句子只做淡色 + 下划线标记（不删字、不拆条） -->
                  <p v-if="!wasteOnlySentences" class="nbf-waste-raw">
                    <template v-for="(segment, index) in block.segments" :key="`seg-${index}`">
                      <span :class="{ 'nbf-waste-mark': segment.waste }">{{ segment.text }}</span>
                    </template>
                  </p>
                  <!-- 只看废句：逐句列出（默认折叠原因） -->
                  <ul v-else class="nbf-waste-lines">
                    <li v-for="sentence in block.wasteSentences" :key="`wl-${sentence.sentenceIndex}`">
                      <span class="nbf-chip">第 {{ sentence.sentenceIndex + 1 }} 句</span>
                      <span class="nbf-waste-mark">{{ sentence.text }}</span>
                    </li>
                  </ul>
                  <details v-if="block.wasteSentences.some((sentence) => sentence.reasons.length)" class="nbf-waste-reasons">
                    <summary>丢弃原因（{{ block.wasteSentences.length }} 句）</summary>
                    <ul>
                      <li v-for="sentence in block.wasteSentences" :key="`wr-${sentence.sentenceIndex}`">
                        <span class="nbf-sub">第 {{ sentence.sentenceIndex + 1 }} 句</span>
                        <span class="nbf-waste-reason">{{ sentence.reasons.join(' / ') || '没抓到可量的增益' }}</span>
                      </li>
                    </ul>
                  </details>
                </article>
              </div>
              <p v-if="!wasteBlocks.length" class="empty-hint">没有废原文。</p>
            </section>

            <section v-if="auxiliary === 'conflicts'" class="nbf-conflicts">
              <p v-if="!conflictRows.length" class="empty-hint">已完成校对</p>
              <div v-for="row in conflictRows" :key="row.key">
                <p>{{ row.itemSlotLabel }} · {{ row.sentence }}</p>
                <p v-if="row.blocked" class="form-error">{{ row.blockReason }}</p>
                <div v-for="conflict in row.conflicts" :key="conflict.field" class="nbf-conflict">
                  <span>{{ conflict.label }}：我的 {{ conflict.mine ?? '（空）' }} · 新解析 {{ conflict.theirs ?? '（空）' }}</span>
                  <button type="button" class="nbf-mini-btn" @click="resolveConflict(row, conflict, 'mine')">保留我的</button>
                  <button type="button" class="nbf-mini-btn" @click="resolveConflict(row, conflict, 'theirs')">用新解析</button>
                </div>
              </div>
            </section>

            <section v-if="auxiliary === 'plan' && writePlan" class="nbf-plan">
              <h4 class="nbf-col-title">{{ writePlan.dryRun ? '准备完成 · 尚未写入' : writePlan.writeError ? '写入未完成' : '已写入' }}</h4>
              <ul class="nbf-plan-list">
                <li v-for="(detail, index) in writePlan.details" :key="`d-${index}`">
                  <span class="nbf-chip">{{ detail.slotLabel }}</span>
                  <span>{{ writeDestination(detail) }} · 块「{{ detail.blockName }}」</span>
                  <span class="nbf-sub">新增 {{ detail.added }} / 重复跳过 {{ detail.duplicates }}</span>
                  <span v-if="detail.reason" class="nbf-waste-reason">{{ detail.reason }}</span>
                </li>
                <li v-for="(item, index) in writePlan.invalid" :key="`invalid-${index}`">
                  <span class="nbf-chip">未写入</span>
                  <span>{{ item.key }}</span>
                  <span class="nbf-waste-reason">{{ item.reason }}</span>
                </li>
                <li v-for="(skill, index) in writePlan.skillDescs" :key="`sd-${index}`">
                  <span class="nbf-chip">技能描述</span>
                  <span>{{ skill.skillName }}：{{ skill.appended ? '追加' : skill.duplicate ? '已含' : '未改' }}</span>
                  <span v-if="skill.reason" class="nbf-waste-reason">{{ skill.reason }}</span>
                </li>
              </ul>
              <p v-if="writeMessage" class="nbf-status">{{ writeMessage }}</p>
            </section>

          </div>
        </div>
      </dialog>

      <dialog v-if="rulesVisible" v-nbf-modal aria-labelledby="nbf-rules-title" class="nbf-modal-mask"
        @cancel.prevent="rulesVisible = false" @pointerdown="onRulesMaskPointerDown" @click="onRulesMaskClick">
        <div class="nbf-modal nbf-rules-modal">
          <header class="nbf-modal-head">
            <h4 id="nbf-rules-title">解析规则{{ rules ? ' · v' + rules.version : '' }}</h4>
            <button type="button" aria-label="关闭" @click="rulesVisible = false"><ArcadeIcon name="x" /></button>
          </header>
          <div class="nbf-modal-find">
            <input v-model="rulesQuery" type="search" autofocus aria-label="搜索规则" placeholder="搜索原文、关键字或字段" />
            <span>{{ rulesLoading ? '读取中…' : rulesMessage || '当前提取器词表' }}</span>
          </div>
          <div :key="rulesQuery" class="nbf-scroll nbf-modal-body">
            <section v-for="group in ruleGroups" :key="group.id" class="nbf-rules-group">
              <h5>{{ group.title.replaceAll('**', '') }} · {{ group.items.length }} 条</h5>
              <ul class="nbf-rules-list">
                <li v-for="(item, index) in group.items" :key="index">
                  <code>{{ item.game }}</code><ArcadeIcon name="go" :size="14" /><span>{{ item.slot }}</span>
                  <code v-if="item.field">{{ item.field }}</code>
                  <span v-if="item.note" class="nbf-sub">{{ item.note }}</span>
                </li>
              </ul>
            </section>
            <p v-if="!rulesLoading && !ruleGroups.length" class="empty-hint">{{ rules ? '没有匹配的规则' : rulesMessage }}</p>
          </div>
        </div>
      </dialog>

      <dialog v-if="emptyVisible" v-nbf-modal class="nbf-modal-mask" aria-labelledby="nbf-empty-title"
        @cancel.prevent="emptyVisible = false" @pointerdown="onEmptyMaskPointerDown" @click="onEmptyMaskClick">
        <div class="nbf-modal nbf-empty-modal">
          <header class="nbf-modal-head">
            <h4 id="nbf-empty-title">0 增益{{ kindLabel }} · {{ emptyRows.length }} / {{ emptyData?.empty.length ?? localEmptyTargets.length }}</h4>
            <button type="button" aria-label="关闭" @click="emptyVisible = false"><ArcadeIcon name="x" /></button>
          </header>
          <div class="nbf-modal-find">
            <input v-model="emptyQuery" type="search" autofocus aria-label="筛选零增益名单" placeholder="搜索名称或 ID" />
            <span>只统计增益条目。选择后不会自动抓取。</span>
          </div>
          <div class="nbf-scroll nbf-modal-body">
            <p v-if="emptyLoading || emptyMessage" class="nbf-sub">{{ emptyLoading ? '查询中…' : emptyMessage }}</p>
            <ul v-if="emptyRows.length" class="nbf-empty-list">
              <li v-for="row in emptyRows" :key="`et-${row.id}`">
                <button type="button" class="nbf-empty-item" @click="pickEmptyTarget(row)">
                  <span class="nbf-empty-name">{{ row.name }}</span>
                  <span class="nbf-chip">ID {{ row.id }}</span>
                  <span v-if="row.element || row.profession" class="nbf-sub">
                    {{ [row.element, row.profession].filter(Boolean).join(' · ') }}
                  </span>
                  <span v-if="row.rarity" class="nbf-sub">{{ row.rarity }}</span>
                </button>
              </li>
            </ul>
            <p v-else class="empty-hint">
              {{ emptyLoading ? '查询中…' : emptyQuery ? '没有匹配的空增益对象' : '没有 0 增益的' + kindLabel }}
            </p>
            <details v-if="emptyFewRows.length" class="nbf-empty-few">
              <summary>增益较少（≤ {{ emptyData?.fewThreshold ?? 2 }} 条） · {{ emptyFewRows.length }} 个</summary>
              <ul class="nbf-empty-list">
                <li v-for="row in emptyFewRows" :key="`ef-${row.id}`">
                  <button type="button" class="nbf-empty-item" @click="pickEmptyTarget(row)">
                    <span class="nbf-empty-name">{{ row.name }}</span>
                    <span class="nbf-chip">ID {{ row.id }}</span>
                    <span class="nbf-sub">现有 {{ row.effectCount }} 条增益</span>
                  </button>
                </li>
              </ul>
            </details>
          </div>
        </div>
      </dialog>
    </Teleport>

    <AdminConfirmDialog
      :visible="confirmVisible"
      title="确认写入 Nanoka 增益"
      :message="confirmMessage"
      confirm-text="确认写入"
      :danger="true"
      :loading="writing"
      @confirm="runApply(false)"
      @cancel="closeConfirm"
    />
    <AdminConfirmDialog
      :visible="authDialogVisible"
      title="需要重新登录"
      message="当前后台会话无效或已过期，无法抓取 / 写入。请重新登录管理员账号后再试。"
      confirm-text="去登录"
      cancel-text="稍后"
      @confirm="goRelogin"
      @cancel="authDialogVisible = false"
    />
    <AdminActionPrompt ref="actionPrompt" />
  </section>
</template>

<style scoped src="./adminNanokaBuff.css"></style>
