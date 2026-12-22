import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import {
  deleteAgentBuff,
  deleteBangbooBuff,
  deleteDriveDiscBuff,
  deleteDamageEventMode,
  deletePresetSkill,
  deletePresetSkillGroup,
  deleteWengineBuff,
  fetchCalculatorBuffs,
  fetchDamageEventModes,
  fetchPresetSkills,
  isSkillLibraryMigrationRequiredError,
  fetchPresetSkillGroups,
  savePresetSkill,
  savePresetSkillGroup,
  saveAgentBuff,
  saveBangbooBuff,
  saveDamageEventMode,
  saveDriveDiscBuff,
  saveWengineBuff,
} from '@/api/calculatorBuffs'
import type { AgentBuffSavePayload } from '@/api/calculatorBuffs'
import { defaultAgentBuffDocs } from '@/data/calculatorBuffDefaults'
import type {
  AgentBuffDoc,
  AgentMindscapeRankBuffs,
  BangbooBuffDoc,
  DamageEvent,
  DamageEventMode,
  DriveDiscBuffDoc,
  Skill,
  SkillGroup,
  SkillCategoryId,
  SupportStatNeed,
  WengineBuffDoc,
} from '@/types/calculator'
import { normalizeSkillForWrite } from '@/utils/skillLibrary'
import { mergePublicAnomalyPresets } from '@/utils/publicAnomalySkills'
import { inheritSkillDefinition, isSkillCloneSource } from '@shared/skillDefinition.js'
import { normalizeSkillGroup } from '@/utils/skillGroup'
import {
  AGENT_MINDSCAPE_RANKS,
  createEmptyMindscapeBuffs,
  createEmptyRefinementMods,
  defaultDisorderStats,
  defaultTurbulenceStats,
  normalizeAgentBasePanel,
  normalizeBuffStatModifiers,
  normalizeMindscapeNotes,
  normalizeSelfTeamBuffs,
  normalizeTwoPieceMods,
  normalizeWengineAdvancedStats,
  normalizeWengineRarity,
  normalizeWengineRefinementBuffs,
  REFINEMENT_RANKS,
  SUPPORT_STAT_OPTIONS,
} from '@/utils/calculatorUi'
import {
  addStat,
  flatModsToEffects,
  flattenEffectBlocks,
  normalizeBuffEffectBlocks,
  normalizeBuffEffects,
  packFromBlocks,
  packFromEffects,
  registerSkillNameLookup,
} from '@/utils/buffEffect'
import { invalidateBuffCatalogCache } from '@/utils/panelBuffCalc'
import { presetDefinitionConflicts, privateSkillOwnerConflicts, schemePresetIndex } from '@shared/schemeValidation.js'
import { getDefaultCalculatorStorage, type CalculatorStorageChanges } from '@/utils/calculatorStorage'
import {
  checkCalculatorStorage,
  confirmCalculatorStorageMigration,
  LegacyStorageChangedError,
  type CalculatorLegacyStorageKey,
} from '@/utils/calculatorStorageMigration'
import { LegacyStorageDecodeError } from '@/utils/legacyStorageDecode'

export type CalculatorLocalArchiveStatus =
  | 'waiting'
  | 'checking'
  | 'needs-confirmation'
  | 'ready'
  | 'failed'

function normalizeSupportNeeds(value: unknown): SupportStatNeed[] {
  if (!Array.isArray(value)) return []
  const allowed = new Set(SUPPORT_STAT_OPTIONS.map((option) => option.id))
  return value.filter(
    (item): item is SupportStatNeed =>
      typeof item === 'string' && allowed.has(item as SupportStatNeed),
  )
}

function normalizeAvatarImage(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed
  }
  return null
}

function normalizeMindscapeBuffs(item: Record<string, unknown>) {
  if (Array.isArray(item.mindscapeBuffs)) {
    const ranks = item.mindscapeBuffs as unknown[]
    return AGENT_MINDSCAPE_RANKS.map((_, index) =>
      normalizeSelfTeamBuffs(ranks[index] ?? {}),
    )
  }

  const mindscapeBuffs = createEmptyMindscapeBuffs()
  mindscapeBuffs[0] = normalizeSelfTeamBuffs({
    selfMods: item.selfBuffs,
    teamMods: item.teamBuffs,
  })
  return mindscapeBuffs
}

function mergeMissingDefaultAgents(docs: AgentBuffDoc[]): AgentBuffDoc[] {
  // 历史错 id remielle 与正式 remiel 并存时合并为一条
  const byId = new Map<string, AgentBuffDoc>()
  for (const doc of docs) {
    const id = doc.id === 'remielle' ? 'remiel' : doc.id
    const normalized = id === doc.id ? doc : { ...doc, id }
    const existing = byId.get(id)
    if (!existing) {
      byId.set(id, normalized)
      continue
    }
    // 同 id：优先保留正式 remiel 行（而非仅改名的 remielle）
    if (doc.id === 'remiel') byId.set(id, doc)
  }
  const merged = [...byId.values()]
  const ids = new Set(merged.map((item) => item.id))
  const names = new Set(merged.map((item) => item.name.trim()).filter(Boolean))
  const hasLuminous = merged.some((item) => item.element === '流明')
  for (const placeholder of defaultAgentBuffDocs) {
    if (ids.has(placeholder.id)) continue
    if (names.has(String(placeholder.name ?? '').trim())) continue
    // 已有流明角色时不再塞占位蕾米埃尔
    if (placeholder.id === 'remiel' && hasLuminous) continue
    merged.push(normalizeAgent(placeholder as unknown as Record<string, unknown>))
    ids.add(placeholder.id)
  }
  return merged.sort((a, b) => a.id.localeCompare(b.id))
}

function normalizeAgent(item: Record<string, unknown>): AgentBuffDoc {
  const id = String(item.id ?? '')
  const element = String(item.element ?? '')
  const rawBase = item.basePanel
  let basePanel = normalizeAgentBasePanel(rawBase)
  if (rawBase && typeof rawBase === 'object' && !Array.isArray(rawBase)) {
    const entry = rawBase as Record<string, unknown>
    const disorder = defaultDisorderStats(element, id)
    const turbulence = defaultTurbulenceStats(element, id)
    if (entry.disorderBaseMult == null) {
      basePanel = { ...basePanel, disorderBaseMult: disorder.disorderBaseMult }
    }
    if (entry.anomalyDuration == null || Number(entry.anomalyDuration) === 0) {
      basePanel = { ...basePanel, anomalyDuration: disorder.anomalyDuration }
    }
    if (entry.disorderCompMult == null) {
      basePanel = { ...basePanel, disorderCompMult: disorder.disorderCompMult }
    }
    if (entry.turbulenceBaseMult == null) {
      basePanel = { ...basePanel, turbulenceBaseMult: turbulence.turbulenceBaseMult }
    }
    if (entry.turbulenceCompMult == null) {
      basePanel = { ...basePanel, turbulenceCompMult: turbulence.turbulenceCompMult }
    }
  } else {
    // 无 basePanel 时也按属性补默认异常时间 / 乱流补偿，避免全 0
    const disorder = defaultDisorderStats(element, id)
    const turbulence = defaultTurbulenceStats(element, id)
    basePanel = {
      ...basePanel,
      disorderBaseMult: disorder.disorderBaseMult,
      anomalyDuration: disorder.anomalyDuration,
      disorderCompMult: disorder.disorderCompMult,
      turbulenceBaseMult: turbulence.turbulenceBaseMult,
      turbulenceCompMult: turbulence.turbulenceCompMult,
    }
  }
  return {
    id,
    name: String(item.name ?? ''),
    profession: String(item.profession ?? item.role ?? ''),
    element,
    supportNeeds: normalizeSupportNeeds(item.supportNeeds),
    avatar_image:
      normalizeAvatarImage(item.avatar_image) ?? normalizeAvatarImage(item.avatar),
    note: typeof item.note === 'string' ? item.note : '',
    basePanel,
    mindscapeNotes: normalizeMindscapeNotes(item.mindscapeNotes),
    mindscapeBuffs: normalizeMindscapeBuffs(item),
    // 乐观锁基准不能被归一化丢掉：丢了就等于每次都「无保护整份覆盖」
    ...(typeof item.updatedAt === 'string' && item.updatedAt
      ? { updatedAt: item.updatedAt }
      : {}),
  }
}

function normalizeWengine(item: Record<string, unknown>): WengineBuffDoc {
  return {
    id: String(item.id ?? ''),
    name: String(item.name ?? ''),
    profession: String(item.profession ?? item.role ?? ''),
    rarity: normalizeWengineRarity(item.rarity),
    avatar_image:
      normalizeAvatarImage(item.avatar_image) ?? normalizeAvatarImage(item.avatar),
    note: typeof item.note === 'string' ? item.note : '',
    baseAtk: Number(item.baseAtk) || 0,
    baseDef: Number(item.baseDef) || 0,
    advancedStats: normalizeWengineAdvancedStats(item.advancedStats),
    fixedBuffs: normalizeSelfTeamBuffs(item.fixedBuffs),
    refinementBuffs: normalizeWengineRefinementBuffs(item.refinementBuffs).map(
      migrateWengineRefinementEnergyRegen,
    ),
  }
}

/** 音擎精炼能量回复统一为百分比：旧 energyRegenFlat 迁回 energyRegen（1.2 → 120） */
function migrateWengineRefinementEnergyRegen(
  pack: AgentMindscapeRankBuffs,
): AgentMindscapeRankBuffs {
  const migrateEffect = (effect: AgentMindscapeRankBuffs['effects'][number]) => {
    if (effect.stat !== 'energyRegenFlat') return effect
    const raw = Number(effect.value ?? effect.valuePerStack ?? 0)
    // 旧固定值若按 1.2 这类小数存，改为百分点 120；已是大数则视为已是百分点
    const asPercent = Number.isFinite(raw) && Math.abs(raw) > 0 && Math.abs(raw) < 10 ? raw * 100 : raw
    return {
      ...effect,
      stat: 'energyRegen' as const,
      value: effect.kind === 'stacked' ? effect.value : asPercent,
      valuePerStack: effect.kind === 'stacked' || effect.stackable ? asPercent : effect.valuePerStack,
    }
  }
  if (pack.effectBlocks?.length) {
    return packFromBlocks(
      pack.effectBlocks.map((block) => ({
        ...block,
        effects: block.effects.map(migrateEffect),
      })),
    )
  }
  return packFromEffects((pack.effects ?? []).map(migrateEffect))
}

function normalizeBangboo(item: Record<string, unknown>): BangbooBuffDoc {
  const bangbooId = String(item.id ?? '')
  const effectBlocks = Array.isArray(item.effectBlocks)
    ? normalizeBuffEffectBlocks(item.effectBlocks, false)
    : []

  let effects = effectBlocks.length
    ? flattenEffectBlocks(effectBlocks)
    : normalizeBuffEffects(item.effects ?? item.fixedEffects, false)
  const fixedMods = normalizeBuffStatModifiers(item.fixedMods ?? item.fixedBuffs)
  if (!effects.length && Object.values(fixedMods).some((v) => v !== 0)) {
    effects = flatModsToEffects(fixedMods, 'team', 'general', `${bangbooId || 'bangboo'}-fixed`)
  }

  let refinementEffectBlocks: ReturnType<typeof normalizeBuffEffectBlocks>[] | undefined
  if (Array.isArray(item.refinementEffectBlocks)) {
    const rawRanks = item.refinementEffectBlocks as unknown[]
    refinementEffectBlocks = REFINEMENT_RANKS.map((_, index) =>
      normalizeBuffEffectBlocks(rawRanks[index] ?? [], false),
    )
  }

  let refinementEffects: ReturnType<typeof normalizeBuffEffects>[] = []
  if (refinementEffectBlocks?.some((blocks) => blocks.length)) {
    refinementEffects = refinementEffectBlocks.map((blocks) => flattenEffectBlocks(blocks))
  } else if (Array.isArray(item.refinementEffects)) {
    refinementEffects = item.refinementEffects.map((list) => normalizeBuffEffects(list, false))
  } else {
    const refinementMods = Array.isArray(item.refinementMods)
      ? item.refinementMods
      : Array.isArray(item.refinementBuffs)
        ? item.refinementBuffs
        : createEmptyRefinementMods()
    refinementEffects = REFINEMENT_RANKS.map((_, index) => {
      const mods = normalizeBuffStatModifiers(refinementMods[index])
      return flatModsToEffects(
        mods,
        'team',
        'general',
        `${bangbooId || 'bangboo'}-r${index + 1}`,
      )
    })
  }

  while (refinementEffects.length < REFINEMENT_RANKS.length) {
    refinementEffects.push([])
  }

  let mergedFixed = normalizeBuffStatModifiers({})
  for (const effect of effects) {
    const amount = Number(effect.value ?? effect.valuePerStack) || 0
    if (amount) mergedFixed = addStat(mergedFixed, effect.stat, amount)
  }

  return {
    id: bangbooId,
    name: String(item.name ?? ''),
    avatar_image:
      normalizeAvatarImage(item.avatar_image) ?? normalizeAvatarImage(item.avatar),
    effectBlocks: effectBlocks.length ? effectBlocks : undefined,
    effects,
    refinementEffectBlocks: refinementEffectBlocks?.some((blocks) => blocks.length)
      ? refinementEffectBlocks
      : undefined,
    refinementEffects: refinementEffects.slice(0, REFINEMENT_RANKS.length),
    fixedMods: Object.values(mergedFixed).some((v) => v) ? mergedFixed : fixedMods,
    refinementMods: refinementEffects.slice(0, REFINEMENT_RANKS.length).map((list) => {
      let mods = normalizeBuffStatModifiers({})
      for (const effect of list) {
        const amount = Number(effect.value ?? effect.valuePerStack) || 0
        if (amount) mods = addStat(mods, effect.stat, amount)
      }
      return mods
    }),
  }
}

function normalizeDriveDisc(item: Record<string, unknown>): DriveDiscBuffDoc {
  const discId = String(item.id ?? '')
  const twoPieceEffectBlocks = Array.isArray(item.twoPieceEffectBlocks)
    ? normalizeBuffEffectBlocks(item.twoPieceEffectBlocks)
    : []

  let twoPieceEffects = twoPieceEffectBlocks.length
    ? flattenEffectBlocks(twoPieceEffectBlocks)
    : normalizeBuffEffects(item.twoPieceEffects)
  let twoPieceMods = normalizeTwoPieceMods(item.twoPieceMods ?? item.twoPiece)

  if (!twoPieceEffects.length && Object.values(twoPieceMods).some((v) => v !== 0)) {
    twoPieceEffects = flatModsToEffects(
      twoPieceMods,
      'self',
      'general',
      `${discId || 'disc'}-2pc`,
    )
  } else if (twoPieceEffects.length) {
    let mods = normalizeBuffStatModifiers({})
    for (const effect of twoPieceEffects) {
      const amount = Number(effect.value ?? effect.valuePerStack) || 0
      if (amount) mods = addStat(mods, effect.stat, amount)
    }
    twoPieceMods = normalizeTwoPieceMods(mods)
  }

  return {
    id: discId,
    name: String(item.name ?? ''),
    avatar_image:
      normalizeAvatarImage(item.avatar_image) ?? normalizeAvatarImage(item.avatar),
    twoPieceEffectBlocks: twoPieceEffectBlocks.length ? twoPieceEffectBlocks : undefined,
    twoPieceEffects,
    twoPieceMods,
    fourPieceBuffs: normalizeSelfTeamBuffs(
      item.fourPieceBuffs ?? item.fourPieceMods ?? item.fourPiece,
    ),
    twoPieceNote: typeof item.twoPieceNote === 'string' ? item.twoPieceNote : '',
    fourPieceNote:
      typeof item.fourPieceNote === 'string'
        ? item.fourPieceNote
        : typeof item.note === 'string'
          ? item.note
          : '',
  }
}

function normalizeDamageEventMode(item: Record<string, unknown>): DamageEventMode {
  const events = Array.isArray(item.events) ? item.events : []
  const rawModeType = String(item.modeType ?? '')
  const modeType =
    rawModeType === 'anomaly' ? 'anomaly' as const : 'direct' as const
  return {
    id: String(item.id ?? ''),
    agentId: String(item.agentId ?? ''),
    name: String(item.name ?? ''),
    modeType,
    events: events.map((raw, index) => {
      const entry = raw as Record<string, unknown>
      return {
        id: String(entry.id ?? `evt-${index}`),
        kind: (entry.kind as DamageEventMode['events'][number]['kind']) ?? 'direct',
        categoryId: (entry.categoryId as SkillCategoryId) || 'basic',
        count: Math.max(0, Number(entry.count) || 1),
        staggerPhase: entry.staggerPhase === 'normal' ? 'normal' : 'stagger',
        critMode:
          entry.critMode === 'noCrit' || entry.critMode === 'fullCrit'
            ? entry.critMode
            : 'expected',
        ownerAgentId:
          entry.ownerAgentId == null || entry.ownerAgentId === ''
            ? null
            : String(entry.ownerAgentId),
        triggerAgentId:
          entry.triggerAgentId == null || entry.triggerAgentId === ''
            ? null
            : String(entry.triggerAgentId),
        skillBound: entry.skillBound === false ? false : entry.skillBound === true ? true : undefined,
        multOverrides: (entry.multOverrides as DamageEvent['multOverrides']) ?? null,
      }
    }),
  }
}

export const useCalculatorBuffStore = defineStore('calculatorBuffs', () => {
  const agents = ref<AgentBuffDoc[]>([])
  const wengines = ref<WengineBuffDoc[]>([])
  const bangboos = ref<BangbooBuffDoc[]>([])
  const driveDiscs = ref<DriveDiscBuffDoc[]>([])
  const damageEventModes = ref<DamageEventMode[]>([])
  /** 招式库：预设来自后端，自定义来自浏览器，对外合成一份 */
  const presetSkills = ref<Skill[]>([])
  const presetSkillGroups = ref<SkillGroup[]>([])
  const customSkillGroups = ref<SkillGroup[]>([])
  const customSkills = ref<Skill[]>([])
  const skillTargetCatalogReady = ref(false)
  const loading = ref(true)
  const loaded = ref(false)
  const error = ref('')
  const localArchiveStatus = ref<CalculatorLocalArchiveStatus>('waiting')
  const localArchiveError = ref('')
  const localArchiveUpgradeBlocked = ref(false)
  const localArchiveRenames = ref<{ oldPath: string; newPath: string }[]>([])
  const localArchiveNeedsSchemeSelection = ref(false)
  const localArchiveLegacyKeys = ref<CalculatorLegacyStorageKey[]>([])
  // 预设和个人库可按任意顺序到达。合并前与已落盘数据使用同一套判断。
  const presets = computed(() => schemePresetIndex(presetSkills.value, presetSkillGroups.value))
  const conflicts = computed(() => {
    const catalog = { customSkills: customSkills.value, skillGroups: customSkillGroups.value }
    const conflicts = presetDefinitionConflicts(catalog, presets.value)
    const ownership = privateSkillOwnerConflicts(catalog.customSkills, catalog.skillGroups, presets.value.groups)
    for (const id of ownership.skills.keys()) conflicts.skills.add(id)
    for (const id of ownership.groups.keys()) conflicts.groups.add(id)
    return { ...conflicts, issue: [conflicts.issue, ownership.issue].filter(Boolean).join('。') }
  })
  const localArchiveConflict = computed(() => conflicts.value.issue)
  const localArchiveReady = computed(() => localArchiveStatus.value === 'ready')
  const skillGroups = computed(() => [
    ...presetSkillGroups.value.filter(group => !conflicts.value.groups.has(group.id)),
    ...customSkillGroups.value.filter(group => !presets.value.groups.has(group.id) && !conflicts.value.groups.has(group.id)),
  ])

  let loadPromise: Promise<void> | null = null
  let localArchiveTask: Promise<void> | null = null
  let localArchiveConfirmTask: Promise<void> | null = null
  let localArchiveGeneration = 0
  let customCatalogReloadGeneration = 0
  /** 当前页面目录对应的自建目录版本；旧读取不得覆盖更高版本 */
  let appliedCustomCatalogRevision = -1

  function applyLocalAgent(doc: AgentBuffDoc, previousId = doc.id) {
    const index = agents.value.findIndex((item) => item.id === previousId)
    if (index >= 0) {
      agents.value[index] = doc
    } else {
      agents.value.push(doc)
    }
    invalidateBuffCatalogCache()
  }

  function applyLocalWengine(doc: WengineBuffDoc, previousId = doc.id) {
    const index = wengines.value.findIndex((item) => item.id === previousId)
    if (index >= 0) {
      wengines.value[index] = doc
    } else {
      wengines.value.push(doc)
    }
    invalidateBuffCatalogCache()
  }

  function applyLocalBangboo(doc: BangbooBuffDoc, previousId = doc.id) {
    const index = bangboos.value.findIndex((item) => item.id === previousId)
    if (index >= 0) {
      bangboos.value[index] = doc
    } else {
      bangboos.value.push(doc)
    }
    invalidateBuffCatalogCache()
  }

  function applyLocalDriveDisc(doc: DriveDiscBuffDoc, previousId = doc.id) {
    const index = driveDiscs.value.findIndex((item) => item.id === previousId)
    if (index >= 0) {
      driveDiscs.value[index] = doc
    } else {
      driveDiscs.value.push(doc)
    }
    invalidateBuffCatalogCache()
  }

  function localArchiveFailureMessage(err: unknown): string {
    if (err instanceof LegacyStorageDecodeError) {
      const labels = {
        schemes: '方案库',
        draft: '工作草稿',
        customSkills: '自建招式',
        customSkillGroups: '自建技能组',
      }
      return err.message.replace(err.sourceKey, labels[err.source])
    }
    return err instanceof Error ? err.message : '本地存档准备失败'
  }

  function applyCustomCatalog(catalog: {
    customSkills: Skill[]
    customGroups: SkillGroup[]
    customCatalogRevision: number
  }) {
    // 目录版本单调递增；延迟返回的旧读取不能推翻已应用的新版本。
    if (catalog.customCatalogRevision < appliedCustomCatalogRevision) return
    appliedCustomCatalogRevision = catalog.customCatalogRevision
    customSkills.value = catalog.customSkills
    customSkillGroups.value = catalog.customGroups
    invalidateBuffCatalogCache()
  }

  async function readCustomCatalogFromIndexedDb() {
    return getDefaultCalculatorStorage().readCustomSkillsAndGroups()
  }

  /**
   * 首次进入损伤页时探测个人存档：已完成迁移时只读 IndexedDB，不再访问旧 localStorage 键。
   * 并发调用复用同一个任务；重试或确认会推进 generation，旧任务的结果不再落回状态。
   */
  async function initializeLocalArchive(force = false): Promise<void> {
    if (localArchiveTask) return localArchiveTask
    if (!force && localArchiveStatus.value !== 'waiting') return
    const generation = ++localArchiveGeneration
    localArchiveStatus.value = 'checking'
    localArchiveError.value = ''
    localArchiveLegacyKeys.value = []
    const unsubscribe = getDefaultCalculatorStorage().subscribeUpgradeBlocked((blocked) => {
      if (generation === localArchiveGeneration) localArchiveUpgradeBlocked.value = blocked
    })
    const task = (async () => {
      try {
        const result = await checkCalculatorStorage()
        if (generation !== localArchiveGeneration) return
        if (result.status === 'needs-confirmation') {
          localArchiveLegacyKeys.value = result.legacyKeysWithValues
          localArchiveStatus.value = 'needs-confirmation'
          return
        }
        const catalog = await readCustomCatalogFromIndexedDb()
        if (generation !== localArchiveGeneration) return
        applyCustomCatalog(catalog)
        localArchiveStatus.value = 'ready'
      } catch (err) {
        if (generation !== localArchiveGeneration) return
        localArchiveError.value = localArchiveFailureMessage(err)
        localArchiveStatus.value = 'failed'
      }
    })()
    localArchiveTask = task
    try {
      await task
    } finally {
      unsubscribe()
      if (localArchiveTask === task) localArchiveTask = null
    }
  }

  async function retryLocalArchive(): Promise<void> {
    await initializeLocalArchive(true)
  }

  async function confirmLocalArchiveMigration(): Promise<void> {
    if (localArchiveConfirmTask) return localArchiveConfirmTask
    const generation = ++localArchiveGeneration
    localArchiveStatus.value = 'checking'
    localArchiveError.value = ''
    const unsubscribe = getDefaultCalculatorStorage().subscribeUpgradeBlocked((blocked) => {
      if (generation === localArchiveGeneration) localArchiveUpgradeBlocked.value = blocked
    })
    const task = (async () => {
      try {
        const result = await confirmCalculatorStorageMigration()
        if (generation !== localArchiveGeneration) return
        const catalog = await readCustomCatalogFromIndexedDb()
        if (generation !== localArchiveGeneration) return
        applyCustomCatalog(catalog)
        localArchiveLegacyKeys.value = []
        localArchiveRenames.value = result.renamedSchemes
        localArchiveNeedsSchemeSelection.value = result.needsSchemeSelection
        localArchiveStatus.value = 'ready'
      } catch (err) {
        if (generation !== localArchiveGeneration) return
        localArchiveError.value = localArchiveFailureMessage(err)
        localArchiveStatus.value =
          err instanceof LegacyStorageChangedError ? 'needs-confirmation' : 'failed'
      }
    })()
    localArchiveConfirmTask = task
    try {
      await task
    } finally {
      unsubscribe()
      if (localArchiveConfirmTask === task) localArchiveConfirmTask = null
    }
  }

  async function loadAll(force = false) {
    if (loaded.value && !force) {
      loading.value = false
      return
    }
    if (loadPromise && !force) {
      await loadPromise
      loading.value = false
      return
    }

    loading.value = true
    error.value = ''

    loadPromise = (async () => {
      try {
        const data = await fetchCalculatorBuffs()
        skillTargetCatalogReady.value = false
        agents.value = mergeMissingDefaultAgents(
          (data.agents ?? []).map((item) =>
            normalizeAgent(item as unknown as Record<string, unknown>),
          ),
        )
        wengines.value = (data.wengines ?? []).map((item) =>
          normalizeWengine(item as unknown as Record<string, unknown>),
        )
        bangboos.value = (data.bangboos ?? []).map((item) =>
          normalizeBangboo(item as unknown as Record<string, unknown>),
        )
        driveDiscs.value = (data.driveDiscs ?? []).map((item) =>
          normalizeDriveDisc(item as unknown as Record<string, unknown>),
        )
        try {
          const modes = await fetchDamageEventModes()
          damageEventModes.value = modes.map((item) =>
            normalizeDamageEventMode(item as unknown as Record<string, unknown>),
          )
        } catch {
          damageEventModes.value = []
        }
        try {
          presetSkills.value = mergePublicAnomalyPresets(await fetchPresetSkills(), false)
          skillTargetCatalogReady.value = true
        } catch (err) {
          // 未切换的旧招式库是待迁移状态，不能当空目录继续计算；其它网络异常仍走公共回退。
          if (isSkillLibraryMigrationRequiredError(err)) throw err
          presetSkills.value = mergePublicAnomalyPresets([])
        }
        try {
          const groups = await fetchPresetSkillGroups()
          presetSkillGroups.value = groups
            .map((item) => normalizeSkillGroup(item as unknown as Record<string, unknown>))
            .filter((item): item is SkillGroup => item != null)
            .map((item) => ({ ...item, source: item.source ?? 'preset' }))
        } catch {
          presetSkillGroups.value = []
        }
        // 个人招式与技能组由本地存档初始化入口从 IndexedDB 恢复，后端资料加载不再读旧键。
        invalidateBuffCatalogCache()
        loaded.value = true
        error.value = ''
      } catch (err) {
        error.value = err instanceof Error ? err.message : '加载计算器数据失败'
        if (isSkillLibraryMigrationRequiredError(err)) {
          // 待迁移状态不能被当成已切换目录：刷新失败后同样拒绝继续使用旧目录。
          loaded.value = false
          skillTargetCatalogReady.value = false
        }
        throw err
      } finally {
        loading.value = false
        loadPromise = null
      }
    })()

    await loadPromise
  }

  async function ensureLoaded() {
    await loadAll(false)
  }

  async function upsertAgent(doc: AgentBuffDoc, previousId?: string | null) {
    // 乐观锁：把「加载该行时拿到的 updatedAt」作为 baseUpdatedAt 发给后端；
    // 库里的行已变 → 后端回 409（StaleWriteError），这里原样抛给面板，绝不静默覆盖。
    const payload: AgentBuffSavePayload = { ...doc }
    if (doc.updatedAt) payload.baseUpdatedAt = doc.updatedAt
    const saved = await saveAgentBuff(payload, previousId)
    const normalized = normalizeAgent(saved as unknown as Record<string, unknown>)
    applyLocalAgent(normalized, previousId ?? normalized.id)
    return normalized
  }

  async function deleteAgent(id: string) {
    await deleteAgentBuff(id)
    agents.value = agents.value.filter((item) => item.id !== id)
    invalidateBuffCatalogCache()
  }

  async function upsertWengine(doc: WengineBuffDoc, previousId?: string | null) {
    const saved = await saveWengineBuff(doc, previousId)
    applyLocalWengine(normalizeWengine(saved as unknown as Record<string, unknown>), previousId ?? saved.id)
    return saved
  }

  async function deleteWengine(id: string) {
    await deleteWengineBuff(id)
    wengines.value = wengines.value.filter((item) => item.id !== id)
    invalidateBuffCatalogCache()
  }

  async function upsertBangboo(doc: BangbooBuffDoc, previousId?: string | null) {
    const saved = await saveBangbooBuff(doc, previousId)
    applyLocalBangboo(normalizeBangboo(saved as unknown as Record<string, unknown>), previousId ?? saved.id)
    return saved
  }

  async function deleteBangboo(id: string) {
    await deleteBangbooBuff(id)
    bangboos.value = bangboos.value.filter((item) => item.id !== id)
    invalidateBuffCatalogCache()
  }

  async function upsertDriveDisc(doc: DriveDiscBuffDoc, previousId?: string | null) {
    const payload: DriveDiscBuffDoc = {
      ...doc,
      twoPieceMods: normalizeTwoPieceMods(doc.twoPieceMods),
    }
    const saved = await saveDriveDiscBuff(payload, previousId)
    applyLocalDriveDisc(normalizeDriveDisc(saved as unknown as Record<string, unknown>), previousId ?? saved.id)
    return saved
  }

  async function deleteDriveDisc(id: string) {
    await deleteDriveDiscBuff(id)
    driveDiscs.value = driveDiscs.value.filter((item) => item.id !== id)
    invalidateBuffCatalogCache()
  }

  const skillDirectory = computed(() => {
    const presetById = new Map(presetSkills.value.map(skill => [skill.id, skill]))
    const records = new Map<string, Skill>()
    const available = new Map<string, Skill>()
    const relation = new Map<string, 'none' | 'following' | 'current' | 'changed' | 'missing'>()
    for (const item of [...presetSkills.value, ...customSkills.value]) {
      if (records.has(item.id)) continue
      if (!item.clonedFromSkillId || item.cloneRelationMode === 'none') {
        records.set(item.id, item)
        available.set(item.id, item)
        continue
      }
      const source = presetById.get(item.clonedFromSkillId)
      const eligible = source && isSkillCloneSource(source) ? source : null
      if (item.cloneRelationMode === 'follow') {
        if (!eligible) {
          relation.set(item.id, 'missing')
          records.set(item.id, item)
          continue
        }
        const effective = inheritSkillDefinition(eligible, item) as Skill
        relation.set(item.id, 'following')
        records.set(item.id, effective)
        available.set(item.id, effective)
      } else {
        relation.set(item.id, !eligible
          ? 'missing'
          : eligible.definitionRevision === item.cloneSourceRevision ? 'current' : 'changed')
        records.set(item.id, item)
        available.set(item.id, item)
      }
    }
    // 仍可查看预设记录和导出原档，候选、事件和换装只能读无歧义的定义。
    for (const id of conflicts.value.skills) available.delete(id)
    return { records, available, relation }
  })
  const skills = computed<Skill[]>(() => [...skillDirectory.value.records.values()])
  /**
   * 角色增益行里的「指定招式」标签用：招式库加载/变化时注入 id → 名称查询。
   * 显示层不直接依赖 store（`buffEffect` 是纯工具），停在这里注册最省事。
   */
  watch(
    skillDirectory,
    (directory) => {
      registerSkillNameLookup((skillId) => directory.records.get(skillId)?.name)
    },
    { immediate: true },
  )
  const availableSkills = computed<Skill[]>(() => [...skillDirectory.value.available.values()])

  function findSkill(id: string): Skill | null {
    return skillDirectory.value.available.get(id) ?? null
  }

  function findSkillRecord(id: string): Skill | null {
    return skillDirectory.value.records.get(id) ?? null
  }

  function skillRelationState(id: string) {
    return skillDirectory.value.relation.get(id) ?? 'none'
  }

  /** 招式库对某角色可见的部分：该角色专属 + 公共（有 element 的只给同属性；属性未知时不藏）。排除组私有招式。 */
  function skillsForAgent(agentId: string, elementHint?: string): Skill[] {
    const element = (
      elementHint ||
      agents.value.find((item) => item.id === agentId)?.element ||
      ''
    ).trim()
    return availableSkills.value.filter((item) => {
      if (item.ownerGroupId) return false
      if (item.agentId) return item.agentId === agentId
      const skillEl = String(item.element ?? '').trim()
      if (!skillEl) return true
      if (!element) return true
      return skillEl === element
    })
  }

  /** 顶层列表用：不含组私有 */
  function librarySkillsForAgent(agentId: string, elementHint?: string): Skill[] {
    return skillsForAgent(agentId, elementHint)
  }

  function findSkillGroup(id: string): SkillGroup | null {
    return skillGroups.value.find((item) => item.id === id) ?? null
  }

  /**
   * 组编辑器用：仅管理端预设招式（不含计算页自建/方案缓存）。
   * 同角色顶层招式 + 本组私有；排除其他组私有。
   * 公共招式带 element 时（如属性异常）只给同属性角色，与计算页招式库一致。
   */
  function skillsSelectableForGroup(agentId: string, groupId: string): Skill[] {
    const element = (agents.value.find((item) => item.id === agentId)?.element || '').trim()
    return availableSkills.value.filter((item) => {
      if (item.source === 'custom') return false
      if (item.agentId && item.agentId !== agentId) return false
      if (item.ownerGroupId && item.ownerGroupId !== groupId) return false
      if (!item.agentId) {
        const skillEl = String(item.element ?? '').trim()
        if (skillEl && element && skillEl !== element) return false
      }
      return true
    })
  }

  async function upsertPresetSkillDoc(doc: Skill) {
    const saved = await savePresetSkill(doc)
    const oldFollowers = presetSkills.value.filter(item =>
      item.clonedFromSkillId === saved.id && item.cloneRelationMode === 'follow')
    const index = presetSkills.value.findIndex((item) => item.id === saved.id)
    if (index >= 0) presetSkills.value[index] = saved
    else presetSkills.value.push(saved)
    if (oldFollowers.length) {
      try {
        const updatedById = new Map((await fetchPresetSkills()).map(item => [item.id, item]))
        const originalById = new Map(oldFollowers.map(item => [item.id, item]))
        // 从同一读取补回后端写入的副本版本，避免覆盖刷新期间已保存的其他条目。
        if (presetSkills.value.find(item => item.id === saved.id)?.definitionRevision === saved.definitionRevision) {
          presetSkills.value = presetSkills.value.map(item => {
            const updated = updatedById.get(item.id)
            if (originalById.get(item.id) !== item || !updated) return item
            return updated
          })
        }
      } catch (err) {
        // 源已保存，当前目录仍可从新源求值。后续目录读取会更新版本。
        console.warn('读取持续跟随副本的版本失败', err)
      }
    }
    return saved
  }

  async function removePresetSkillDoc(id: string) {
    await deletePresetSkill(id)
    presetSkills.value = presetSkills.value.filter((item) => item.id !== id)
  }

  async function upsertPresetSkillGroupDoc(doc: SkillGroup) {
    const saved = await savePresetSkillGroup(doc)
    const normalized =
      normalizeSkillGroup(saved as unknown as Record<string, unknown>) ?? saved
    const withSource = { ...normalized, source: 'preset' as const }
    const index = presetSkillGroups.value.findIndex((item) => item.id === withSource.id)
    if (index >= 0) presetSkillGroups.value[index] = withSource
    else presetSkillGroups.value.push(withSource)
    presetSkillGroups.value.sort(
      (a, b) =>
        a.agentId.localeCompare(b.agentId) ||
        a.name.localeCompare(b.name, 'zh') ||
        a.id.localeCompare(b.id),
    )
    return withSource
  }

  async function removePresetSkillGroupDoc(id: string) {
    await deletePresetSkillGroup(id)
    presetSkillGroups.value = presetSkillGroups.value.filter((item) => item.id !== id)
    // 本地同步清掉已级联删除的组私有招式
    presetSkills.value = presetSkills.value.filter((item) => item.ownerGroupId !== id)
  }

  function toPlainStorageRecord<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T
  }

  function normalizeCustomSkillForWrite(
    doc: Skill,
    previous: Skill | null,
    index: number,
  ): Skill {
    return normalizeSkillForWrite(doc as unknown as Record<string, unknown>, previous, index)
  }

  function normalizeCustomGroupForWrite(doc: SkillGroup): SkillGroup | null {
    const normalized = normalizeSkillGroup({
      ...doc,
      source: 'custom',
    } as unknown as Record<string, unknown>)
    return normalized ? { ...normalized, source: 'custom' } : null
  }

  function sortCustomGroups(groups: SkillGroup[]): SkillGroup[] {
    return [...groups].sort(
      (a, b) => a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id),
    )
  }

  type CatalogSnapshot = Awaited<ReturnType<typeof readCustomCatalogFromIndexedDb>>
  type CatalogChange = Pick<CalculatorStorageChanges, 'customSkills' | 'customGroups' | 'quarantine'>

  function validateCatalogChange(previous: CatalogSnapshot, changes: CatalogChange) {
    function updated<T extends { id: string }>(rows: T[], edits?: { put?: T[]; delete?: string[] }) {
      const next = new Map(rows.map(row => [row.id, row]))
      for (const id of edits?.delete ?? []) next.delete(id)
      for (const item of edits?.put ?? []) next.set(item.id, item)
      return [...next.values()]
    }
    const skills = updated(previous.customSkills, changes.customSkills)
    const groups = updated(previous.customGroups, changes.customGroups)
    const before = privateSkillOwnerConflicts(previous.customSkills, previous.customGroups, presets.value.groups)
    const after = privateSkillOwnerConflicts(skills, groups, presets.value.groups)
    for (const skill of skills) {
      const prior = before.skills.get(skill.id)
      const current = after.skills.get(skill.id)
      if (prior !== current || (prior && changes.customSkills?.put?.some(item => item.id === skill.id))) {
        throw new Error(current || prior)
      }
    }
    for (const [id, reason] of after.groups) {
      if (!before.groups.has(id) || changes.customGroups?.put?.some(item => item.id === id)) throw new Error(reason)
    }
  }

  async function commitCustomCatalog(
    changes: CatalogChange,
    previous: CatalogSnapshot,
    committedDeletion?: { customSkills: Skill[]; customGroups: SkillGroup[] },
  ): Promise<void> {
    const storage = getDefaultCalculatorStorage()
    validateCatalogChange(previous, changes)
    const expectedCustomCatalogRevision = previous.customCatalogRevision
    const expected = { customCatalogRevision: expectedCustomCatalogRevision }
    await storage.commitCustomCatalogV4({ ...changes, expected })
    // 事务成功后才让进行中的只读刷新失效；失败的并发尝试不能使已提交删除的读回失效。
    customCatalogReloadGeneration += 1
    // 提交后按数据库实际内容刷新同一目录；版本比较保证旧回读不会覆盖新目录。
    const catalog = await readCustomCatalogFromIndexedDb().catch((error: unknown) => {
      // 版本核对及删除事务已提交；读取失败不等于删除失败，也不应再次删除。
      if (committedDeletion) {
        return {
          ...committedDeletion,
          customCatalogRevision: expectedCustomCatalogRevision + 1,
        }
      }
      throw error
    })
    applyCustomCatalog({
      customSkills: catalog.customSkills,
      customGroups: sortCustomGroups(catalog.customGroups),
      customCatalogRevision: catalog.customCatalogRevision,
    })
  }

  async function upsertCustomSkillGroupDoc(doc: SkillGroup): Promise<SkillGroup> {
    const normalized = normalizeCustomGroupForWrite(doc)
    const latest = await readCustomCatalogFromIndexedDb()
    if (!normalized) {
      customSkillGroups.value = sortCustomGroups(latest.customGroups)
      return doc
    }
    await commitCustomCatalog(
      { customGroups: { put: [toPlainStorageRecord(normalized)] } },
      latest,
    )
    return normalized
  }

  async function removeCustomSkillGroupDoc(id: string): Promise<string[]> {
    const latest = await readCustomCatalogFromIndexedDb()
    const removedSkillIds = latest.customSkills
      .filter((item) => item.ownerGroupId === id)
      .map((item) => item.id)
    await commitCustomCatalog(
      {
        customSkills: removedSkillIds.length ? { delete: removedSkillIds } : undefined,
        customGroups: { delete: [id] },
      },
      latest,
      {
        customSkills: latest.customSkills.filter(item => item.ownerGroupId !== id),
        customGroups: latest.customGroups.filter(item => item.id !== id),
      },
    )
    return removedSkillIds
  }

  async function upsertCustomSkillDoc(doc: Skill): Promise<Skill> {
    const latest = await readCustomCatalogFromIndexedDb()
    const index = latest.customSkills.findIndex((item) => item.id === doc.id)
    const previous = index >= 0 ? latest.customSkills[index]! : null
    const normalized = normalizeCustomSkillForWrite(
      doc,
      previous,
      index >= 0 ? index : latest.customSkills.length,
    )
    await commitCustomCatalog(
      { customSkills: { put: [toPlainStorageRecord(normalized)] } },
      latest,
    )
    return normalized
  }

  async function removeCustomSkillDoc(id: string): Promise<void> {
    const latest = await readCustomCatalogFromIndexedDb()
    await commitCustomCatalog(
      { customSkills: { delete: [id] } },
      latest,
    )
  }

  /** 组内新建招式：招式定义与组成员引用在同一事务提交 */
  async function upsertCustomSkillWithGroupMembership(
    doc: Skill,
    groupId: string,
  ): Promise<Skill> {
    const latest = await readCustomCatalogFromIndexedDb()
    const index = latest.customSkills.findIndex((item) => item.id === doc.id)
    const previous = index >= 0 ? latest.customSkills[index]! : null
    const normalized = normalizeCustomSkillForWrite(
      doc,
      previous,
      index >= 0 ? index : latest.customSkills.length,
    )
    const group = latest.customGroups.find((item) => item.id === groupId)
    let committedGroup: SkillGroup | null = null
    if (group) {
      const members = [
        ...group.members,
        {
          skillId: normalized.id,
          order: group.members.length,
          count: 1,
          includeInFlow: true,
        },
      ]
      committedGroup = normalizeCustomGroupForWrite({ ...group, members })
    }
    await commitCustomCatalog(
      {
        customSkills: { put: [toPlainStorageRecord(normalized)] },
        ...(committedGroup
          ? { customGroups: { put: [toPlainStorageRecord(committedGroup)] } }
          : {}),
      },
      latest,
    )
    return normalized
  }

  /** 删除组内专用招式：移除组成员引用与删除定义在同一事务提交 */
  async function removeCustomSkillWithGroupMembership(
    skillId: string,
    groupId: string,
  ): Promise<void> {
    const latest = await readCustomCatalogFromIndexedDb()
    const group = latest.customGroups.find((item) => item.id === groupId)
    let committedGroup: SkillGroup | null = null
    if (group) {
      const members = group.members
        .filter((item) => item.skillId !== skillId)
        .map((item, index) => ({ ...item, order: index }))
      committedGroup = normalizeCustomGroupForWrite({ ...group, members })
    }
    await commitCustomCatalog(
      {
        customSkills: { delete: [skillId] },
        ...(committedGroup
          ? { customGroups: { put: [toPlainStorageRecord(committedGroup)] } }
          : {}),
      },
      latest,
    )
  }
  async function reloadCustomSkillsFromStorage(): Promise<void> {
    const request = ++customCatalogReloadGeneration
    const catalog = await readCustomCatalogFromIndexedDb()
    if (request !== customCatalogReloadGeneration) return
    applyCustomCatalog(catalog)
  }

  async function upsertDamageEventModeDoc(doc: DamageEventMode) {
    const saved = await saveDamageEventMode(doc)
    const normalized = normalizeDamageEventMode(saved as unknown as Record<string, unknown>)
    const index = damageEventModes.value.findIndex((item) => item.id === normalized.id)
    if (index >= 0) damageEventModes.value[index] = normalized
    else damageEventModes.value.push(normalized)
    damageEventModes.value.sort(
      (a, b) => a.agentId.localeCompare(b.agentId) || a.name.localeCompare(b.name),
    )
    return normalized
  }

  async function removeDamageEventModeDoc(id: string) {
    await deleteDamageEventMode(id)
    damageEventModes.value = damageEventModes.value.filter((item) => item.id !== id)
  }

  return {
    agents,
    wengines,
    bangboos,
    driveDiscs,
    damageEventModes,
    presetSkills,
    presetSkillGroups,
    skillTargetCatalogReady,
    skillGroups,
    customSkills,
    skills,
    availableSkills,
    findSkill,
    findSkillRecord,
    skillRelationState,
    findSkillGroup,
    skillsForAgent,
    librarySkillsForAgent,
    skillsSelectableForGroup,
    upsertPresetSkillDoc,
    removePresetSkillDoc,
    upsertPresetSkillGroupDoc,
    removePresetSkillGroupDoc,
    upsertCustomSkillGroupDoc,
    removeCustomSkillGroupDoc,
    upsertCustomSkillDoc,
    removeCustomSkillDoc,
    upsertCustomSkillWithGroupMembership,
    removeCustomSkillWithGroupMembership,
    reloadCustomSkillsFromStorage,
    localArchiveStatus,
    localArchiveUpgradeBlocked,
    localArchiveReady,
    localArchiveConflict,
    localArchiveError,
    localArchiveRenames,
    localArchiveNeedsSchemeSelection,
    localArchiveLegacyKeys,
    initializeLocalArchive,
    retryLocalArchive,
    confirmLocalArchiveMigration,
    loading,
    loaded,
    error,
    loadAll,
    ensureLoaded,
    upsertAgent,
    deleteAgent,
    upsertWengine,
    deleteWengine,
    upsertBangboo,
    deleteBangboo,
    upsertDriveDisc,
    deleteDriveDisc,
    upsertDamageEventModeDoc,
    removeDamageEventModeDoc,
  }
})
