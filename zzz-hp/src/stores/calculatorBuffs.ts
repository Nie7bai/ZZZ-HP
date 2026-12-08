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
  BuffEffect,
  DamageEvent,
  DamageEventMode,
  DriveDiscBuffDoc,
  Skill,
  SkillGroup,
  SkillCategoryId,
  SupportStatNeed,
  WengineBuffDoc,
} from '@/types/calculator'
import {
  isCustomSkillMigrationRequiredError,
  loadCustomSkills,
  migrateLegacyCustomSkills,
  removeCustomSkill,
  upsertCustomSkill,
} from '@/utils/skillLibrary'
import { mergePublicAnomalyPresets } from '@/utils/publicAnomalySkills'
import { inheritSkillDefinition, isSkillCloneSource } from '@shared/skillDefinition.js'
import { normalizeSkillGroup, loadCustomSkillGroups, upsertCustomSkillGroup, removeCustomSkillGroup } from '@/utils/skillGroup'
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
  const customSkillGroups = ref<SkillGroup[]>(loadCustomSkillGroups())
  const customSkills = ref<Skill[]>([])
  const skillTargetCatalogReady = ref(false)
  const skillGroups = computed(() => [...presetSkillGroups.value, ...customSkillGroups.value])
  const loading = ref(true)
  const loaded = ref(false)
  const error = ref('')

  let loadPromise: Promise<void> | null = null

  function applyLocalAgent(doc: AgentBuffDoc) {
    const index = agents.value.findIndex((item) => item.id === doc.id)
    if (index >= 0) {
      agents.value[index] = doc
    } else {
      agents.value.push(doc)
    }
    invalidateBuffCatalogCache()
  }

  function applyLocalWengine(doc: WengineBuffDoc) {
    const index = wengines.value.findIndex((item) => item.id === doc.id)
    if (index >= 0) {
      wengines.value[index] = doc
    } else {
      wengines.value.push(doc)
    }
    invalidateBuffCatalogCache()
  }

  function applyLocalBangboo(doc: BangbooBuffDoc) {
    const index = bangboos.value.findIndex((item) => item.id === doc.id)
    if (index >= 0) {
      bangboos.value[index] = doc
    } else {
      bangboos.value.push(doc)
    }
    invalidateBuffCatalogCache()
  }

  function applyLocalDriveDisc(doc: DriveDiscBuffDoc) {
    const index = driveDiscs.value.findIndex((item) => item.id === doc.id)
    if (index >= 0) {
      driveDiscs.value[index] = doc
    } else {
      driveDiscs.value.push(doc)
    }
    invalidateBuffCatalogCache()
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
        customSkillGroups.value = loadCustomSkillGroups()
        // 个人招式存储若是迁移前格式，先做一次性迁移（原始字节已备份），再读目录
        const customSkillMigration = migrateLegacyCustomSkills()
        if (customSkillMigration.migrated > 0) {
          console.info(
            `[计算器] 已迁移 ${customSkillMigration.migrated} 条旧个人招式，原始数据备份在 ${customSkillMigration.backupKey}`,
          )
        } else if (customSkillMigration.blocked.length > 0) {
          console.warn(
            '[计算器] 个人招式存在无法自动迁移的旧记录：',
            customSkillMigration.blocked,
          )
        }
        customSkills.value = loadCustomSkills()
        invalidateBuffCatalogCache()
        loaded.value = true
        error.value = ''
      } catch (err) {
        error.value = err instanceof Error ? err.message : '加载计算器数据失败'
        if (
          isSkillLibraryMigrationRequiredError(err) ||
          isCustomSkillMigrationRequiredError(err)
        ) {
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

  async function upsertAgent(doc: AgentBuffDoc) {
    // 乐观锁：把「加载该行时拿到的 updatedAt」作为 baseUpdatedAt 发给后端；
    // 库里的行已变 → 后端回 409（StaleWriteError），这里原样抛给面板，绝不静默覆盖。
    const payload: AgentBuffSavePayload = { ...doc }
    if (doc.updatedAt) payload.baseUpdatedAt = doc.updatedAt
    const saved = await saveAgentBuff(payload)
    const normalized = normalizeAgent(saved as unknown as Record<string, unknown>)
    applyLocalAgent(normalized)
    return normalized
  }

  async function deleteAgent(id: string) {
    await deleteAgentBuff(id)
    agents.value = agents.value.filter((item) => item.id !== id)
    invalidateBuffCatalogCache()
  }

  async function upsertWengine(doc: WengineBuffDoc) {
    const saved = await saveWengineBuff(doc)
    applyLocalWengine(normalizeWengine(saved as unknown as Record<string, unknown>))
    return saved
  }

  async function deleteWengine(id: string) {
    await deleteWengineBuff(id)
    wengines.value = wengines.value.filter((item) => item.id !== id)
    invalidateBuffCatalogCache()
  }

  async function upsertBangboo(doc: BangbooBuffDoc) {
    const saved = await saveBangbooBuff(doc)
    applyLocalBangboo(normalizeBangboo(saved as unknown as Record<string, unknown>))
    return saved
  }

  async function deleteBangboo(id: string) {
    await deleteBangbooBuff(id)
    bangboos.value = bangboos.value.filter((item) => item.id !== id)
    invalidateBuffCatalogCache()
  }

  async function upsertDriveDisc(doc: DriveDiscBuffDoc) {
    const payload: DriveDiscBuffDoc = {
      ...doc,
      twoPieceMods: normalizeTwoPieceMods(doc.twoPieceMods),
    }
    const saved = await saveDriveDiscBuff(payload)
    applyLocalDriveDisc(normalizeDriveDisc(saved as unknown as Record<string, unknown>))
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

  function skillGroupsForAgent(agentId: string): SkillGroup[] {
    return skillGroups.value
      .filter((item) => !item.agentId || item.agentId === agentId)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id))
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

  function upsertCustomSkillGroupDoc(doc: SkillGroup) {
    customSkillGroups.value = upsertCustomSkillGroup(doc)
    return customSkillGroups.value.find((item) => item.id === doc.id) ?? doc
  }

  function removeCustomSkillGroupDoc(id: string) {
    customSkillGroups.value = removeCustomSkillGroup(id)
    // 组内自建招式一并清掉
    const orphanIds = customSkills.value
      .filter((item) => item.ownerGroupId === id)
      .map((item) => item.id)
    for (const skillId of orphanIds) removeCustomSkill(skillId)
    replaceLoadedCustomSkills(loadCustomSkills())
  }

  function replaceLoadedCustomSkills(skills: Skill[]) {
    customSkills.value = skills
  }

  function upsertCustomSkillDoc(doc: Skill) {
    replaceLoadedCustomSkills(upsertCustomSkill(doc))
    return doc
  }

  function removeCustomSkillDoc(id: string) {
    replaceLoadedCustomSkills(removeCustomSkill(id))
  }

  function reloadCustomSkillsFromStorage() {
    replaceLoadedCustomSkills(loadCustomSkills())
    customSkillGroups.value = loadCustomSkillGroups()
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
    skillGroupsForAgent,
    skillsSelectableForGroup,
    upsertPresetSkillDoc,
    removePresetSkillDoc,
    upsertPresetSkillGroupDoc,
    removePresetSkillGroupDoc,
    upsertCustomSkillGroupDoc,
    removeCustomSkillGroupDoc,
    upsertCustomSkillDoc,
    removeCustomSkillDoc,
    reloadCustomSkillsFromStorage,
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
