import type { Skill, SkillGroup } from '@/types/calculator'
import { schemeStructureIssue } from '@shared/schemeValidation.js'
import { migrateLegacyPanelsToSources } from './agentPanelSources'

type Obj = Record<string, unknown>

const isObj = (value: unknown): value is Obj =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export interface LegacyAgentOption {
  id: string
  profession?: string | null
}

export interface LegacyConversionOptions {
  presetSkills?: Skill[]
  presetGroups?: SkillGroup[]
  presetAgents?: LegacyAgentOption[]
}

export interface LegacyConversionResult {
  converted: boolean
  pack?: Record<string, unknown>
  notices: string[]
  error?: string
}

interface LegacyGroupMember {
  skillId: string
  order: number
  count: number
  includeInFlow: boolean
}

interface LegacyGroup {
  id: string
  members: LegacyGroupMember[]
}

const PREPARED_FIELDS = [
  'id', 'skillId', 'skillSource', 'alias', 'anomalyPowerAgentId', 'triggerAgentId', 'extraMods', 'unboundReason',
]
const FLOW_FIELDS = [
  'elementOverride', 'id', 'editorGroupId', 'ownerAgentId', 'preparedId', 'count', 'staggerPhase',
  'critMode', 'buffOverrides', 'anomalyPowerAgentId', 'triggerAgentId',
]

function parseLocalStorageValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function recoveryToLegacyPack(raw: Obj): Obj | null {
  const storage = isObj(raw.localStorage) ? raw.localStorage : null
  if (!storage) return null
  const history = parseLocalStorageValue(storage['zzz-hp-damage-calc-history'])
  if (!isObj(history) || !isObj(history.schemes)) return null
  const loaded = parseLocalStorageValue(storage['zzz-hp-scheme-loaded'])
  const customSkills = parseLocalStorageValue(storage['zzz-hp-skill-library-custom'])
  const skillGroups = parseLocalStorageValue(storage['zzz-hp-skill-groups-custom'])
  return {
    type: 'zzz-hp-schemes',
    version: Number(history.version) || 4,
    dirs: isObj(history.dirs) ? history.dirs : {},
    schemes: history.schemes,
    currentId: typeof loaded === 'string' ? loaded : null,
    customSkills: Array.isArray(customSkills) ? customSkills : [],
    skillGroups: Array.isArray(skillGroups) ? skillGroups : [],
  }
}

/** 是否是导入入口应当先转换的旧版文件：旧版本方案包或浏览器旧档原件。 */
export function isLegacySchemeDocument(raw: unknown): boolean {
  if (!isObj(raw)) return false
  if (raw.type === 'zzz-hp-scheme-recovery') return true
  if (raw.type !== 'zzz-hp-schemes') return false
  const version = Number(raw.version)
  return !Number.isFinite(version) || version < 6
}

function normalizeGroups(groups: unknown): Map<string, LegacyGroup> {
  const map = new Map<string, LegacyGroup>()
  for (const group of arr(groups)) {
    if (!isObj(group)) continue
    const id = text(group.id).trim()
    if (!id) continue
    const members: LegacyGroupMember[] = []
    arr(group.members).forEach((member, index) => {
      if (!isObj(member)) return
      const skillId = text(member.skillId).trim()
      if (!skillId) return
      const order = Number.isFinite(Number(member.order)) ? Number(member.order) : index
      const countRaw = Number(member.count)
      const count = Number.isFinite(countRaw) && countRaw > 0 ? countRaw : 1
      members.push({ skillId, order, count, includeInFlow: member.includeInFlow !== false })
    })
    map.set(id, { id, members })
  }
  return map
}

function cleanBuffOverride(value: unknown): Obj | null {
  if (!isObj(value)) return null
  const next: Obj = {}
  const disabled = arr(value.disabledEffectIds).filter((id): id is string => typeof id === 'string' && id.length > 0)
  if (disabled.length) next.disabledEffectIds = disabled
  if (isObj(value.stacksByEffectId)) {
    const stacks: Record<string, number> = {}
    for (const [key, raw] of Object.entries(value.stacksByEffectId)) {
      const count = Number(raw)
      if (Number.isFinite(count) && count >= 0) stacks[key] = count
    }
    if (Object.keys(stacks).length) next.stacksByEffectId = stacks
  }
  return Object.keys(next).length ? next : null
}

function cleanSelection(value: unknown): Obj | undefined {
  if (!isObj(value)) return undefined
  const cleanEntry = (entry: unknown): unknown => {
    if (!isObj(entry)) return entry
    const { convertInputs: _convertInputs, ...rest } = entry
    return rest
  }
  const next = { ...value }
  if (next.team !== undefined) next.team = cleanEntry(next.team)
  if (isObj(next.bySlot)) {
    next.bySlot = Object.fromEntries(
      Object.entries(next.bySlot).map(([key, entry]) => [key, cleanEntry(entry)]),
    )
  }
  return next
}

function cleanEnvBuffChecks(value: unknown): Obj | undefined {
  if (!isObj(value)) return undefined
  const cleanList = (list: unknown): unknown[] =>
    arr(list).flatMap((rawEntry) => {
      if (!isObj(rawEntry)) return []
      const sourceKey = text(rawEntry.sourceKey)
      if (!sourceKey) return []
      const effects = arr(rawEntry.effects).flatMap((rawEffect) => {
        if (!isObj(rawEffect)) return []
        const id = text(rawEffect.id)
        if (!id) return []
        if (typeof rawEffect.manual === 'boolean') {
          return [{
            id,
            manual: rawEffect.manual,
            ...(typeof rawEffect.enabled === 'boolean' ? { enabled: rawEffect.enabled } : {}),
            ...(typeof rawEffect.stacks === 'number' && Number.isFinite(rawEffect.stacks) ? { stacks: rawEffect.stacks } : {}),
          }]
        }
        // 旧格式只记录已启用的效果，没有 manual 标记。
        return [{ id, enabled: true, manual: false }]
      })
      if (!effects.length) return []
      return [{ sourceKey, effects }]
    })
  const bySlot: Record<string, unknown[]> = {}
  if (isObj(value.bySlot)) {
    for (const [slot, list] of Object.entries(value.bySlot)) {
      const cleaned = cleanList(list)
      if (cleaned.length) bySlot[slot] = cleaned
    }
  }
  return { team: cleanList(value.team), bySlot }
}

interface SlotConversion {
  slots: Obj[]
  expandedRows: number
  expandedGroups: number
}

function convertSlots(
  rawSlots: unknown,
  context: {
    groups: Map<string, LegacyGroup>
    sourceOf: (skillId: string) => 'preset' | 'custom'
    teamSlots: unknown[]
  },
): SlotConversion {
  let expandedRows = 0
  let expandedGroups = 0
  const slots = arr(rawSlots).map((rawSlot, slotIndex) => {
    if (!isObj(rawSlot)) throw new Error('流程槽位不是对象')
    const preparedRaw = arr(rawSlot.prepared).filter(isObj)
    const flowRaw = arr(rawSlot.flow).filter(isObj)
    const preparedById = new Map<string, Obj>()
    for (const item of preparedRaw) preparedById.set(text(item.id), item)
    const prepared: Obj[] = []
    for (const item of preparedRaw) {
      if (text(item.skillGroupId).trim()) continue
      const next: Obj = {}
      for (const field of PREPARED_FIELDS) {
        if (item[field] !== undefined) next[field] = item[field]
      }
      isObj(item.extraMods) ? (next.extraMods = item.extraMods) : delete next.extraMods
      if (!text(next.skillSource) || !['preset', 'custom'].includes(text(next.skillSource))) {
        next.skillSource = context.sourceOf(text(next.skillId))
      }
      prepared.push(next)
    }
    const flow: Obj[] = []
    for (const row of flowRaw) {
      const prep = preparedById.get(text(row.preparedId))
      if (prep && text(prep.skillGroupId).trim()) {
        const groupId = text(prep.skillGroupId).trim()
        const group = context.groups.get(groupId)
        if (!group) throw new Error(`旧技能组 ${groupId} 缺少定义，无法展开`)
        const members = group.members.filter((member) => member.includeInFlow)
        if (!members.length) throw new Error(`旧技能组 ${groupId} 没有可出招成员`)
        const agentByKey = new Map<string, Obj>()
        for (const entry of arr(prep.memberAgents)) {
          if (isObj(entry)) agentByKey.set(text(entry.memberKey), entry)
        }
        const overrideByKey = new Map<string, Obj>()
        for (const entry of arr(row.memberOverrides)) {
          if (isObj(entry)) overrideByKey.set(text(entry.memberKey), entry)
        }
        const baseId = text(row.id) || `${text(row.preparedId)}~row`
        const expanded: Obj[] = []
        members.forEach((member, memberIndex) => {
          const memberKey = `${member.order}:${member.skillId}`
          const agents = agentByKey.get(memberKey) ?? {}
          const override = overrideByKey.get(memberKey) ?? {}
          const countRaw = override.count ?? member.count
          const count = Number.isFinite(Number(countRaw)) && Number(countRaw) > 0 ? Number(countRaw) : 1
          const staggerPhase = override.staggerPhase ?? row.staggerPhase ?? 'stagger'
          const critMode = override.critMode ?? row.critMode ?? 'expected'
          const anomalyPowerAgentId = override.anomalyPowerAgentId ?? agents.anomalyPowerAgentId ?? row.anomalyPowerAgentId ?? null
          const triggerAgentId = override.triggerAgentId ?? agents.triggerAgentId ?? row.triggerAgentId ?? null
          const buffOverrides = cleanBuffOverride(override.buffOverrides ?? row.buffOverrides)
          const preparedId = `${baseId}~m${memberIndex}`
          prepared.push({
            id: preparedId,
            skillId: member.skillId,
            skillSource: context.sourceOf(member.skillId),
            anomalyPowerAgentId,
            triggerAgentId,
          })
          const nextRow: Obj = {
            id: preparedId,
            ownerAgentId: text(row.ownerAgentId),
            preparedId,
            count,
            staggerPhase,
            critMode,
            anomalyPowerAgentId,
            triggerAgentId,
          }
          if (buffOverrides) nextRow.buffOverrides = buffOverrides
          expanded.push(nextRow)
        })
        if (expanded.length > 1 && expanded.every((entry) => entry.count === 1)) {
          const groupIdForRows = `eg-${baseId}`
          for (const entry of expanded) entry.editorGroupId = groupIdForRows
        }
        flow.push(...expanded)
        expandedRows += expanded.length
        expandedGroups += 1
        continue
      }
      const nextRow: Obj = {}
      for (const field of FLOW_FIELDS) {
        if (row[field] !== undefined) nextRow[field] = row[field]
      }
      nextRow.id = text(nextRow.id)
      nextRow.ownerAgentId = text(nextRow.ownerAgentId) || text(isObj(context.teamSlots[slotIndex]) ? context.teamSlots[slotIndex].agentId : '')
      nextRow.preparedId = text(nextRow.preparedId)
      const count = Number(nextRow.count)
      nextRow.count = Number.isFinite(count) ? count : 0
      nextRow.staggerPhase = typeof nextRow.staggerPhase === 'string' ? nextRow.staggerPhase : 'stagger'
      nextRow.critMode = typeof nextRow.critMode === 'string' ? nextRow.critMode : 'expected'
      const buffOverrides = cleanBuffOverride(nextRow.buffOverrides)
      if (buffOverrides) nextRow.buffOverrides = buffOverrides
      else delete nextRow.buffOverrides
      flow.push(nextRow)
    }
    return { prepared, flow }
  })
  return { slots, expandedRows, expandedGroups }
}

function cleanExtraGains(panelState: Obj, notices: { removedManualConvert: number }): void {
  if (!Array.isArray(panelState.extraGains)) return
  const next: unknown[] = []
  for (const card of panelState.extraGains) {
    if (!isObj(card) || !Array.isArray(card.effects)) {
      next.push(card)
      continue
    }
    const effects = card.effects.filter((effect) => {
      if (!isObj(effect) || effect.kind !== 'convert' || !isObj(effect.convert)) return true
      const retired = effect.convert.panelSource === 'manual' || effect.convert.defaultBase != null
      if (retired) notices.removedManualConvert += 1
      return !retired
    })
    if (effects.length) next.push({ ...card, effects })
    else if (card.effects.length === 0) next.push(card)
  }
  panelState.extraGains = next
}

function convertScheme(
  raw: Obj,
  context: {
    groups: Map<string, LegacyGroup>
    sourceOf: (skillId: string) => 'preset' | 'custom'
  },
): {
  scheme: Obj
  stats: {
    expandedRows: number
    expandedGroups: number
    droppedConvertPanels: boolean
    convertedEnvChecks: boolean
    removedManualConvert: number
  }
} {
  const scheme = clone(raw)
  delete scheme.convertSlotPanels
  const droppedConvertPanels = isObj(raw.convertSlotPanels) && Object.keys(raw.convertSlotPanels).length > 0
  if (scheme.multiSlotBuffSelection !== undefined) {
    scheme.multiSlotBuffSelection = cleanSelection(scheme.multiSlotBuffSelection)
    if (scheme.multiSlotBuffSelection === undefined) delete scheme.multiSlotBuffSelection
  }
  let convertedEnvChecks = false
  if (scheme.envBuffChecks !== undefined) {
    scheme.envBuffChecks = cleanEnvBuffChecks(scheme.envBuffChecks)
    convertedEnvChecks = scheme.envBuffChecks !== undefined
    if (scheme.envBuffChecks === undefined) delete scheme.envBuffChecks
  }
  const teamSlots = Array.isArray(scheme.teamSlots) ? scheme.teamSlots : []
  let migratedPanels: Record<string, unknown> | undefined
  if (isObj(scheme.slotPanels) || isObj(scheme.anomalySlotPanels)) {
    migratedPanels = migrateLegacyPanelsToSources({
      slotPanels: isObj(scheme.slotPanels) ? (scheme.slotPanels as never) : undefined,
      legacyPanels: isObj(scheme.anomalySlotPanels) ? (scheme.anomalySlotPanels as never) : undefined,
      panelCalcMode: typeof scheme.panelCalcMode === 'string' ? scheme.panelCalcMode : null,
      teamSlots: teamSlots as never,
    }) as Record<string, unknown>
    scheme.slotPanels = migratedPanels
    delete scheme.anomalySlotPanels
  } else if (isObj(scheme.slotPanels)) {
    scheme.slotPanels = migrateLegacyPanelsToSources({
      slotPanels: scheme.slotPanels as never,
      panelCalcMode: typeof scheme.panelCalcMode === 'string' ? scheme.panelCalcMode : null,
      teamSlots: teamSlots as never,
    }) as Record<string, unknown>
  }

  let expandedRows = 0
  let expandedGroups = 0
  const convertVariantSlots = (slots: unknown) => {
    const converted = convertSlots(slots, { groups: context.groups, sourceOf: context.sourceOf, teamSlots })
    expandedRows += converted.expandedRows
    expandedGroups += converted.expandedGroups
    return converted.slots
  }
  if (scheme.flowVariants !== undefined) {
    if (!isObj(scheme.flowVariants) || !Array.isArray(scheme.flowVariants.variants)) {
      throw new Error('多流程结构无效')
    }
    scheme.flowVariants = {
      ...scheme.flowVariants,
      variants: scheme.flowVariants.variants.map((variant) => {
        if (!isObj(variant)) throw new Error('流程条目不是对象')
        if (variant.kind === 'isolated') return variant
        if (variant.kind !== 'editable') throw new Error('流程类型无效')
        return { ...variant, slots: convertVariantSlots(variant.slots) }
      }),
    }
  } else {
    scheme.slots = convertVariantSlots(scheme.slots)
  }

  const removedManualConvert = { removedManualConvert: 0 }
  if (isObj(scheme.panelState)) cleanExtraGains(scheme.panelState, removedManualConvert)
  return {
    scheme,
    stats: {
      expandedRows,
      expandedGroups,
      droppedConvertPanels,
      convertedEnvChecks,
      removedManualConvert: removedManualConvert.removedManualConvert,
    },
  }
}

/**
 * 把旧版方案包 / 浏览器旧档原件转换为现行 v6 方案包（内存内转换，原文件不改写）。
 * 只在显式启用旧版兼容的入口调用；返回前每个方案都经过现行结构校验。
 */
export function convertLegacySchemeInput(
  raw: unknown,
  options: LegacyConversionOptions = {},
): LegacyConversionResult {
  if (!isObj(raw)) return { converted: false, notices: [] }
  const isRecovery = raw.type === 'zzz-hp-scheme-recovery'
  if (!isLegacySchemeDocument(raw)) return { converted: false, notices: [] }
  const legacy = isRecovery ? recoveryToLegacyPack(raw) : raw
  if (!legacy) {
    return { converted: false, notices: [], error: '旧版原件里没有可转换的方案库记录' }
  }
  if (legacy.type !== 'zzz-hp-schemes' || !isObj(legacy.schemes)) {
    return { converted: false, notices: [], error: '旧版方案包缺少方案列表，无法转换' }
  }
  const version = Number(legacy.version)
  if (Number.isFinite(version) && version > 6) return { converted: false, notices: [] }
  const presetGroups = options.presetGroups ?? []
  const presetSkills = options.presetSkills ?? []
  const agentProfession = new Map(
    (options.presetAgents ?? []).map((agent) => [String(agent.id), String(agent.profession ?? '')]),
  )
  const presetSkillIds = new Set(presetSkills.map((skill) => String(skill.id)))
  const presetGroupIds = new Set(presetGroups.map((group) => String(group.id)))

  const customSkills = arr(legacy.customSkills).filter(isObj).map((rawSkill) => {
    const skill = clone(rawSkill)
    if (skill.damageType === 'direct') {
      const profession = agentProfession.get(text(skill.agentId)) ?? ''
      skill.damageType = profession === '命破' ? 'pierce' : profession === '锋御' ? 'sharpen' : 'normal'
    }
    return skill
  })
  const convertedDirectSkills = arr(legacy.customSkills).filter(
    (skill) => isObj(skill) && skill.damageType === 'direct',
  ).length
  const customSkillIds = new Set(customSkills.map((skill) => text(skill.id)))
  const sourceOf = (skillId: string): 'preset' | 'custom' => (customSkillIds.has(skillId) ? 'custom' : 'preset')
  const rawGroups = arr(legacy.skillGroups).filter(isObj)
  const groups = normalizeGroups([...presetGroups, ...rawGroups])
  // 旧包里重复携带的预设组交给新版预设目录，不再作为自建组写入；自定义组保留。
  const customGroups = rawGroups.filter((group) => !presetGroupIds.has(text(group.id)))

  const schemes: Record<string, unknown> = {}
  const skipped: string[] = []
  let expandedRows = 0
  let expandedGroups = 0
  let droppedConvertPanels = 0
  let convertedEnvChecks = 0
  let removedManualConvert = 0
  const rawSchemes = legacy.schemes
  for (const [key, rawScheme] of Object.entries(rawSchemes)) {
    if (!isObj(rawScheme)) {
      skipped.push(`${key}（方案记录不是对象）`)
      continue
    }
    const name = text(rawScheme.name) || key
    let converted: ReturnType<typeof convertScheme>
    try {
      converted = convertScheme(rawScheme, { groups, sourceOf })
    } catch (error) {
      skipped.push(`${name}（${error instanceof Error ? error.message : String(error)}）`)
      continue
    }
    let issue = schemeStructureIssue(converted.scheme)
    if (issue) {
      // 旧版勾选格式无法复原时丢弃该字段，保留方案本体。
      if (converted.scheme.multiSlotBuffSelection !== undefined) {
        delete converted.scheme.multiSlotBuffSelection
        issue = schemeStructureIssue(converted.scheme)
      }
      if (issue && converted.scheme.envBuffChecks !== undefined) {
        delete converted.scheme.envBuffChecks
        issue = schemeStructureIssue(converted.scheme)
      }
    }
    if (issue) {
      skipped.push(`${name}（${issue}）`)
      continue
    }
    schemes[key] = converted.scheme
    expandedRows += converted.stats.expandedRows
    expandedGroups += converted.stats.expandedGroups
    if (converted.stats.droppedConvertPanels) droppedConvertPanels += 1
    if (converted.stats.convertedEnvChecks) convertedEnvChecks += 1
    removedManualConvert += converted.stats.removedManualConvert
  }
  if (!Object.keys(schemes).length) {
    const detail = skipped.length ? '：' + skipped.slice(0, 4).join('；') : ''
    return { converted: false, notices: [], error: `旧版方案包无法转换为新版格式${detail}` }
  }

  const pack: Record<string, unknown> = {
    type: 'zzz-hp-schemes',
    version: 6,
    exportedAt: Date.now(),
    dirs: isObj(legacy.dirs) ? legacy.dirs : {},
    schemes,
    currentId: typeof legacy.currentId === 'string' && Object.hasOwn(schemes, legacy.currentId)
      ? legacy.currentId
      : null,
    customSkills: customSkills as unknown as Skill[],
    skillGroups: customGroups as unknown as SkillGroup[],
    warnings: [],
  }
  const notices: string[] = []
  notices.push(
    `检测到${isRecovery ? '旧版浏览器原件' : `旧版方案包（版本 ${Number.isFinite(version) ? version : '未标版本'}）`}，已转换为新版格式：${Object.keys(schemes).length} 个方案、${customSkills.length} 个自建招式。`,
  )
  if (expandedRows) notices.push(`旧技能组准备项已展开为普通出招行：${expandedGroups} 处、共 ${expandedRows} 行。`)
  if (droppedConvertPanels) notices.push(`已丢弃 ${droppedConvertPanels} 个方案的手工转模基数（新版改用实际面板）。`)
  if (removedManualConvert) notices.push(`已移除 ${removedManualConvert} 条旧手填转模基数增益（新版改用实际面板）。`)
  if (convertedEnvChecks) notices.push(`已转换 ${convertedEnvChecks} 个方案的旧环境增益勾选记录。`)
  if (convertedDirectSkills) notices.push(`自建招式旧伤害类型 direct 已按角色职业转换：${convertedDirectSkills} 条。`)
  if (skipped.length) {
    notices.push(`以下旧方案无法自动转换，已跳过：${skipped.slice(0, 5).join('；')}${skipped.length > 5 ? ' 等' : ''}`)
  }
  return { converted: true, pack, notices }
}
