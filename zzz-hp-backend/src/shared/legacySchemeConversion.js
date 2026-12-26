import { schemeStructureIssue, inspectSchemeDefinitions, presetDefinitionConflicts, schemePresetIndex, normalizedGroupMembers } from './schemeValidation.js'
import { convertV6Entry } from './schemeV6Conversion.js'
import { buildSkillDirectory, definitionId } from './skillFlowArchive.js'

const isObj = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const arr = (value) => (Array.isArray(value) ? value : [])
const text = (value) => (typeof value === 'string' ? value : '')
const clone = (value) => JSON.parse(JSON.stringify(value))

const PREPARED_FIELDS = [
  'id', 'skillId', 'skillSource', 'alias', 'anomalyPowerAgentId', 'triggerAgentId', 'extraMods', 'unboundReason',
]
const FLOW_FIELDS = [
  'elementOverride', 'id', 'editorGroupId', 'ownerAgentId', 'preparedId', 'count', 'staggerPhase',
  'critMode', 'buffOverrides', 'anomalyPowerAgentId', 'triggerAgentId',
]

function parseLocalStorageValue(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function draftFromLocal(localStorage) {
  const raw = parseLocalStorageValue(localStorage['zzz-hp-damage-calc-draft'])
  return isObj(raw) ? raw : null
}

function draftFromStores(draftValues) {
  const list = Array.isArray(draftValues) ? draftValues : []
  const bodyRec = list.find((item) => isObj(item) && item.part === 'body' && isObj(item.body))
  if (!bodyRec) return null
  const draft = { ...bodyRec.body }
  const slotsRec = list.find((item) => isObj(item) && item.part === 'slots')
  if (slotsRec && slotsRec.present && Array.isArray(slotsRec.slots)) draft.slots = slotsRec.slots
  const metaRec = list.find((item) => isObj(item) && item.part === 'meta')
  if (metaRec && Number.isFinite(Number(metaRec.savedAt))) draft.savedAt = metaRec.savedAt
  return draft
}

/** 旧浏览器原件：优先 localStorage 的旧方案库；缺失时从旧 IndexedDB 记录还原；同时取回旧工作草稿。 */
function recoveryToLegacy(raw) {
  const localStorage = isObj(raw.localStorage) ? raw.localStorage : {}
  const stores = isObj(raw.database) && isObj(raw.database.stores) ? raw.database.stores : {}
  const storeValues = (name) => (isObj(stores[name]) && Array.isArray(stores[name].values) ? stores[name].values : [])
  const history = parseLocalStorageValue(localStorage['zzz-hp-damage-calc-history'])
  let schemes = {}
  let dirs = {}
  let customSkills = []
  let skillGroups = []
  let currentId = null
  let version = 4
  if (isObj(history) && isObj(history.schemes) && Object.keys(history.schemes).length) {
    schemes = history.schemes
    dirs = isObj(history.dirs) ? history.dirs : {}
    customSkills = arr(parseLocalStorageValue(localStorage['zzz-hp-skill-library-custom'])).filter(isObj)
    skillGroups = arr(parseLocalStorageValue(localStorage['zzz-hp-skill-groups-custom'])).filter(isObj)
    const loaded = parseLocalStorageValue(localStorage['zzz-hp-scheme-loaded'])
    currentId = typeof loaded === 'string' ? loaded : null
    version = Number(history.version) || 4
  } else if (storeValues('schemes').length) {
    for (const record of storeValues('schemes')) {
      if (isObj(record) && typeof record.id === 'string' && isObj(record.entry)) schemes[record.id] = record.entry
    }
    for (const directory of storeValues('directories')) {
      if (!isObj(directory) || typeof directory.path !== 'string') continue
      dirs[directory.path] = { createdAt: Number(directory.createdAt) || 0, order: Number(directory.order) || 0 }
    }
    customSkills = storeValues('customSkills').filter(isObj)
    skillGroups = storeValues('customGroups').filter(isObj)
    const meta = storeValues('meta').find((item) => isObj(item) && item.key === 'currentSchemeId')
    currentId = meta && typeof meta.value === 'string' ? meta.value : null
  }
  if (!Object.keys(schemes).length) return null
  const draft = draftFromLocal(localStorage) || draftFromStores(storeValues('draft'))
  return {
    legacy: { type: 'zzz-hp-schemes', version, dirs, schemes, currentId, customSkills, skillGroups },
    draft,
  }
}

const LEGACY_SCHEME_PACK_VERSIONS = new Set([3, 4, 5])
const LEGACY_ARCHIVE_SOURCE = 'zzz-hp-calculator-storage'

/** 是否是导入入口应当先转换的旧版文件：显式旧版本方案包或旧浏览器原件。 */
export function isLegacySchemeDocument(raw) {
  if (!isObj(raw)) return false
  // 隔离记录导出的 recovery 带 entries/tables，不是旧浏览器原件，不能当旧版转换。
  if (raw.type === 'zzz-hp-scheme-recovery') {
    // v6 原库备份走独立的 v6 升级入口，不按旧版浏览器原件处理。
    if (raw.version === 6 || raw.source === 'zzz-hp-calculator-schemes-v6') return false
    if (raw.entries !== undefined || raw.tables !== undefined) return false
    return raw.source === LEGACY_ARCHIVE_SOURCE && (isObj(raw.localStorage) || isObj(raw.database))
  }
  if (raw.type !== 'zzz-hp-schemes') return false
  return typeof raw.version === 'number' && LEGACY_SCHEME_PACK_VERSIONS.has(raw.version)
}

function legacyGroupMembersKey(group) {
  return JSON.stringify(normalizedGroupMembers(group.members, true))
}

function normalizeGroups(groups) {
  const map = new Map()
  for (const group of arr(groups)) {
    if (!isObj(group)) continue
    const id = text(group.id).trim()
    if (!id) continue
    const members = []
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

function cleanBuffOverride(value) {
  if (!isObj(value)) return null
  const next = {}
  const disabled = arr(value.disabledEffectIds).filter((id) => typeof id === 'string' && id.length > 0)
  if (disabled.length) next.disabledEffectIds = disabled
  if (isObj(value.stacksByEffectId)) {
    const stacks = {}
    for (const [key, raw] of Object.entries(value.stacksByEffectId)) {
      const count = Number(raw)
      if (Number.isFinite(count) && count >= 0) stacks[key] = count
    }
    if (Object.keys(stacks).length) next.stacksByEffectId = stacks
  }
  return Object.keys(next).length ? next : null
}

function cleanSelection(value) {
  if (!isObj(value)) return undefined
  const cleanEntry = (entry) => {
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

function cleanEnvBuffChecks(value) {
  if (!isObj(value)) return undefined
  const cleanList = (list) =>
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
  const bySlot = {}
  if (isObj(value.bySlot)) {
    for (const [slot, list] of Object.entries(value.bySlot)) {
      const cleaned = cleanList(list)
      if (cleaned.length) bySlot[slot] = cleaned
    }
  }
  return { team: cleanList(value.team), bySlot }
}

function convertSlots(rawSlots, context) {
  let expandedRows = 0
  let expandedGroups = 0
  const slots = arr(rawSlots).map((rawSlot, slotIndex) => {
    if (!isObj(rawSlot)) throw new Error('流程槽位不是对象')
    const preparedRaw = arr(rawSlot.prepared).filter(isObj)
    const flowRaw = arr(rawSlot.flow).filter(isObj)
    const preparedById = new Map()
    for (const item of preparedRaw) preparedById.set(text(item.id), item)
    const prepared = []
    for (const item of preparedRaw) {
      if (text(item.skillGroupId).trim()) continue
      const next = {}
      for (const field of PREPARED_FIELDS) {
        if (item[field] !== undefined) next[field] = item[field]
      }
      if (isObj(item.extraMods)) next.extraMods = item.extraMods
      else delete next.extraMods
      if (!text(next.skillSource) || !['preset', 'custom'].includes(text(next.skillSource))) {
        next.skillSource = context.sourceOf(text(next.skillId))
      }
      prepared.push(next)
    }
    const flow = []
    for (const row of flowRaw) {
      const prep = preparedById.get(text(row.preparedId))
      if (prep && text(prep.skillGroupId).trim()) {
        const groupId = text(prep.skillGroupId).trim()
        const group = context.groups.get(groupId)
        if (!group) throw new Error(`旧技能组 ${groupId} 缺少定义，无法展开`)
        const members = group.members.filter((member) => member.includeInFlow)
        if (!members.length) throw new Error(`旧技能组 ${groupId} 没有可出招成员`)
        const agentByKey = new Map()
        for (const entry of arr(prep.memberAgents)) {
          if (isObj(entry)) agentByKey.set(text(entry.memberKey), entry)
        }
        const overrideByKey = new Map()
        for (const entry of arr(row.memberOverrides)) {
          if (isObj(entry)) overrideByKey.set(text(entry.memberKey), entry)
        }
        const baseId = text(row.id) || `${text(row.preparedId)}~row`
        const expanded = []
        members.forEach((member, memberIndex) => {
          const memberKey = `${member.order}:${member.skillId}`
          const agents = agentByKey.get(memberKey) ?? {}
          const override = overrideByKey.get(memberKey) ?? {}
          const countRaw = override.count ?? member.count
          const count = countRaw != null && Number.isFinite(Number(countRaw)) ? Number(countRaw) : 1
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
          const nextRow = {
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
        if (expanded.length > 1) {
          const groupIdForRows = `eg-${baseId}`
          for (const entry of expanded) entry.editorGroupId = groupIdForRows
        }
        flow.push(...expanded)
        expandedRows += expanded.length
        expandedGroups += 1
        continue
      }
      const nextRow = {}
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

function cleanExtraGains(panelState, notices) {
  if (!Array.isArray(panelState.extraGains)) return
  const next = []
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

function normalizeBlankAffixCounts(counts) {
  if (!isObj(counts)) return null
  const next = {}
  for (const [key, value] of Object.entries(counts)) next[key] = value === '' ? 0 : value
  return next
}

function normalizeAffixMainStats(mains) {
  if (!isObj(mains)) return null
  return {
    slot4MainStat: text(mains.slot4MainStat),
    slot5MainStat: text(mains.slot5MainStat),
    slot6MainStat: text(mains.slot6MainStat),
  }
}

function migrateLegacyPanels(scheme) {
  const teamSlots = Array.isArray(scheme.teamSlots) ? scheme.teamSlots : []
  const next = isObj(scheme.slotPanels) ? { ...scheme.slotPanels } : {}
  const field = scheme.panelCalcMode === 'affix' ? 'affixDerivedPanel' : 'importedPanel'
  const kind = field === 'affixDerivedPanel' ? 'affixDerived' : 'imported'
  for (const [agentId, panel] of Object.entries(isObj(scheme.anomalySlotPanels) ? scheme.anomalySlotPanels : {})) {
    if (!isObj(panel)) continue
    const current = isObj(next[agentId]) ? next[agentId] : undefined
    if (current && current[field]) continue
    const legacy = {
      active: kind,
      [field]: panel,
      provenance: { source: kind === 'imported' ? 'manual' : 'affix' },
    }
    const hasAny = Boolean(current && (current.importedPanel || current.affixDerivedPanel))
    next[agentId] = {
      ...legacy,
      ...current,
      active: hasAny ? current.active : legacy.active,
    }
  }
  for (const slot of teamSlots) {
    if (!isObj(slot) || !text(slot.agentId)) continue
    const agentId = text(slot.agentId)
    if (!slot.affixCounts && !slot.affixDriveDiscMainStats) continue
    const current = isObj(next[agentId]) ? next[agentId] : { active: 'imported' }
    const affixCounts = current.affixCounts ?? normalizeBlankAffixCounts(slot.affixCounts)
    const mainStats = slot.affixDriveDiscMainStats
      ? normalizeAffixMainStats(slot.affixDriveDiscMainStats)
      : current.affixDriveDiscMainStats
    next[agentId] = {
      ...current,
      ...(affixCounts ? { affixCounts } : {}),
      ...(mainStats ? { affixDriveDiscMainStats: mainStats } : {}),
    }
  }
  if (Object.keys(next).length) scheme.slotPanels = next
  delete scheme.anomalySlotPanels
  for (const slot of teamSlots) {
    if (!isObj(slot)) continue
    delete slot.affixCounts
    delete slot.affixDriveDiscMainStats
  }
}

function convertScheme(raw, context) {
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
  if (isObj(scheme.slotPanels) || isObj(scheme.anomalySlotPanels) || Array.isArray(scheme.teamSlots)) {
    migrateLegacyPanels(scheme)
  }

  const teamSlots = Array.isArray(scheme.teamSlots) ? scheme.teamSlots : []
  let expandedRows = 0
  let expandedGroups = 0
  const convertVariantSlots = (slots) => {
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

function normalizeDraftScheme(draft, key, name) {
  const scheme = clone(draft)
  delete scheme.loadedSchemeId
  delete scheme.loadedSchemeRevision
  scheme.id = key
  scheme.name = name
  scheme.folder = ''
  scheme.order = 0
  scheme.savedAt = Number.isFinite(Number(scheme.savedAt)) ? Number(scheme.savedAt) : Date.now()
  if (!isObj(scheme.panelState)) scheme.panelState = {}
  return scheme
}

/**
 * 把旧版方案包 / 浏览器旧档原件转换为现行 v6 方案包（内存内转换，原文件不改写）。
 * 返回前每个方案都经过现行结构校验。options 可传 presetGroups / presetAgents。
 */
export function convertLegacySchemeInput(raw, options = {}) {
  if (!isObj(raw)) return { converted: false, notices: [] }
  const isRecovery = raw.type === 'zzz-hp-scheme-recovery'
  if (!isLegacySchemeDocument(raw)) return { converted: false, notices: [] }
  const recovered = isRecovery ? recoveryToLegacy(raw) : { legacy: raw, draft: null }
  if (!recovered) {
    return { converted: false, notices: [], error: '旧版原件里没有可转换的方案库记录' }
  }
  const legacy = recovered.legacy
  if (legacy.type !== 'zzz-hp-schemes' || !isObj(legacy.schemes)) {
    return { converted: false, notices: [], error: '旧版方案包缺少方案列表，无法转换' }
  }
  const version = Number(legacy.version)
  if (Number.isFinite(version) && version > 6) return { converted: false, notices: [] }
  const presetGroups = options.presetGroups ?? []
  const agentProfessionCandidate = options.presetAgents ?? []
  const agentProfession = new Map(
    agentProfessionCandidate.map((agent) => [String(agent.id), String(agent.profession ?? '')]),
  )
  const presetIndex = schemePresetIndex([], presetGroups)
  const presetGroupIds = new Set(presetIndex.groups.keys())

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
  const sourceOf = (skillId) => (customSkillIds.has(skillId) ? 'custom' : 'preset')
  // 提供当前预设招式目录时，v6→v7 转换同时核对流程与招式引用；
  // 管理端未提供目录时留给后续共用方案校验隔离/跳过。
  const directory = Array.isArray(options.presetSkills)
    ? buildSkillDirectory(options.presetSkills, customSkills)
    : undefined
  const rawGroups = arr(legacy.skillGroups).filter(isObj)
  const groupConflicts = new Set(presetDefinitionConflicts({ customSkills: [], skillGroups: rawGroups }, presetIndex).groups)
  for (const group of rawGroups) {
    const id = definitionId(group.id)
    const preset = presetIndex.groups.get(id)
    if (preset && legacyGroupMembersKey(group) !== legacyGroupMembersKey(preset)) groupConflicts.add(id)
  }
  if (groupConflicts.size) {
    return {
      converted: false,
      notices: [],
      error: '与当前预设技能组定义冲突：' + [...groupConflicts].join('、'),
    }
  }
  const customRawGroups = rawGroups.filter((group) => !presetGroupIds.has(definitionId(group.id)))
  const groups = normalizeGroups([...presetGroups, ...customRawGroups])
  // 旧包里重复携带的预设组交给新版预设目录，不再作为自建组写入；自定义组保留。
  const customGroups = customRawGroups

  const schemes = {}
  const skipped = []
  let expandedRows = 0
  let expandedGroups = 0
  let droppedConvertPanels = 0
  let convertedEnvChecks = 0
  let removedManualConvert = 0
  let draftConverted = false
  const upgradeNotices = []

  const addScheme = (key, rawScheme) => {
    if (!isObj(rawScheme)) {
      skipped.push(`${key}（方案记录不是对象）`)
      return false
    }
    const name = text(rawScheme.name) || key
    let converted
    try {
      converted = convertScheme(rawScheme, { groups, sourceOf })
    } catch (error) {
      skipped.push(`${name}（${error instanceof Error ? error.message : String(error)}）`)
      return false
    }
    const noticesForScheme = []
    let v7Scheme
    try {
      v7Scheme = convertV6Entry(converted.scheme, { notices: noticesForScheme, directory })
    } catch (error) {
      skipped.push(`${name}（${error instanceof Error ? error.message : String(error)}）`)
      return false
    }
    let issue = schemeStructureIssue(v7Scheme)
    if (issue) {
      // 旧版勾选格式无法复原时丢弃该字段，保留方案本体。
      if (v7Scheme.multiSlotBuffSelection !== undefined) {
        delete v7Scheme.multiSlotBuffSelection
        issue = schemeStructureIssue(v7Scheme)
      }
      if (issue && v7Scheme.envBuffChecks !== undefined) {
        delete v7Scheme.envBuffChecks
        issue = schemeStructureIssue(v7Scheme)
      }
    }
    if (issue) {
      skipped.push(`${name}（${issue}）`)
      return false
    }
    schemes[key] = v7Scheme
    for (const line of noticesForScheme) upgradeNotices.push(`${name}：${line}`)
    expandedRows += converted.stats.expandedRows
    expandedGroups += converted.stats.expandedGroups
    if (converted.stats.droppedConvertPanels) droppedConvertPanels += 1
    if (converted.stats.convertedEnvChecks) convertedEnvChecks += 1
    removedManualConvert += converted.stats.removedManualConvert
    return true
  }

  for (const [key, rawScheme] of Object.entries(legacy.schemes)) addScheme(key, rawScheme)

  if (isObj(recovered.draft)) {
    let key = 's:/旧工作草稿'
    let suffix = 2
    while (Object.hasOwn(schemes, key) || Object.hasOwn(legacy.schemes, key)) {
      key = `s:/旧工作草稿 ${suffix++}`
    }
    const draftName = key.replace(/^s:\//, '')
    let draftConvertedOk = false
    try {
      const draftScheme = normalizeDraftScheme(recovered.draft, key, draftName)
      draftConvertedOk = addScheme(key, draftScheme)
    } catch (error) {
      skipped.push(`${draftName}（${error instanceof Error ? error.message : String(error)}）`)
    }
    draftConverted = draftConvertedOk
  }

  if (!Object.keys(schemes).length) {
    const detail = skipped.length ? '：' + skipped.slice(0, 4).join('；') : ''
    return { converted: false, notices: [], error: `旧版方案包无法转换为新版格式${detail}` }
  }

  const pack = {
    type: 'zzz-hp-schemes',
    version: 7,
    exportedAt: Date.now(),
    dirs: isObj(legacy.dirs) ? legacy.dirs : {},
    schemes,
    currentId: typeof legacy.currentId === 'string' && Object.hasOwn(schemes, legacy.currentId)
      ? legacy.currentId
      : null,
    customSkills,
    skillGroups: customGroups,
    warnings: [],
  }
  const definitions = inspectSchemeDefinitions(pack)
  const definitionIssue = definitions.issue || definitions.skillConflict
  if (definitionIssue) return { converted: false, notices: [], error: definitionIssue }
  const notices = []
  notices.push(
    `检测到${isRecovery ? '旧版浏览器原件' : `旧版方案包（版本 ${Number.isFinite(version) ? version : '未标版本'}）`}，已转换为新版格式：${Object.keys(schemes).length} 个方案、${customSkills.length} 个自建招式。`,
  )
  if (draftConverted) notices.push('旧工作草稿已另存为新版方案「旧工作草稿」。')
  if (expandedRows) notices.push(`旧技能组准备项已展开为普通出招行并保留为可收起的编排组：${expandedGroups} 处、共 ${expandedRows} 行。`)
  if (droppedConvertPanels) notices.push(`已丢弃 ${droppedConvertPanels} 个方案的手工转模基数（新版改用实际面板）。`)
  if (removedManualConvert) notices.push(`已移除 ${removedManualConvert} 条旧手填转模基数增益（新版改用实际面板）。`)
  if (convertedEnvChecks) notices.push(`已转换 ${convertedEnvChecks} 个方案的旧环境增益勾选记录。`)
  if (convertedDirectSkills) notices.push(`自建招式旧伤害类型 direct 已按角色职业转换：${convertedDirectSkills} 条。`)
  if (upgradeNotices.length) {
    notices.push(`升级提示：${upgradeNotices.slice(0, 5).join('；')}${upgradeNotices.length > 5 ? ' 等' : ''}`)
  }
  if (skipped.length) {
    notices.push(`以下旧方案无法自动转换，已跳过：${skipped.slice(0, 5).join('；')}${skipped.length > 5 ? ' 等' : ''}`)
  }
  return { converted: true, pack, notices, skipped: [...skipped] }
}
