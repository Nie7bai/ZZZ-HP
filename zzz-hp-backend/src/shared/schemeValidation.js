import { CalculatorInputError } from './calculatorInputError.js'
import { normalizePersonalSkill } from './personalSkill.js'
import { SkillMultiplierValidationError } from './skillDefinition.js'
import { containsRetiredSkillData } from './skillTargets.js'
import { activeFlowIssue, buildSkillDirectory, inspectSchemeFlows, schemeFlowArchive, definitionId, groupMemberCount, groupMemberSkillId } from './skillFlowArchive.js'
import { duplicateAgentIssue, slotConfigurationIssue } from './slotConfiguration.js'
import { validSlotDiscs, uniqueEquippedDiscs } from './driveDiscRules.js'

export const isSchemeRecord = value => value != null && typeof value === 'object' && !Array.isArray(value)

export const SCHEME_PACK_VERSION = 9
export const INCOMPATIBLE_SCHEME = '不兼容，请按新版规范自行重建'

export function schemeVersionIssue(version, source = '方案文件') {
  if (version === SCHEME_PACK_VERSION) return ''
  if (version === 7 || version === 8) return source + '（版本 ' + version + '）请从方案库「更多」升级副本，原件保留。'
  if (version === 6) return `${source}（版本 6）与新版不兼容。请从方案库「更多」转换 v6 文件副本，原件保留在原位置。`
  const label = version == null ? '未标版本'
    : typeof version === 'object' ? '版本格式无效' : '版本 ' + String(version)
  return `${source}（${label}）${INCOMPATIBLE_SCHEME}。原件保留在原位置。`
}

export function retiredExecutionField(value) {
  if (!value || typeof value !== 'object') return ''
  for (const [key, field] of Object.entries(value)) {
    if (field == null) continue
    if (['disabledBlockIds','memberOverrides','memberAgents'].includes(key) &&
        (!Array.isArray(field) || field.length)) return key
    if (key === 'skillGroupId' && field !== '') return key
    const nested = retiredExecutionField(field)
    if (nested) return nested
  }
  return ''
}

function hasGroupDirectory(value) {
  return 'skillGroups' in value || 'customGroups' in value
}

/** 只判断整包能否解析，不在这里清洗、丢弃条目或改写追溯原文。 */
export function schemePackFormatError(data) {
  const issue = schemeVersionIssue(data?.version)
  if (issue) return issue
  if (isSchemeRecord(data) && ('customSkills' in data || hasGroupDirectory(data))) return '新版方案禁止顶层共享招式或技能组'
  return schemeEnvelopeIssue(data)
}

export function schemeEnvelopeIssue(data) {
  if (!isSchemeRecord(data) || data.type !== 'zzz-hp-schemes' || data.entries !== undefined ||
    !isSchemeRecord(data.schemes)) return '方案文件类型或方案列表错误，' + INCOMPATIBLE_SCHEME + '。请保留原文件。'
  for (const [key,entry] of Object.entries(data.schemes)) {
    const field = retiredExecutionField(entry)
    if (field) return `方案「${key}」含旧字段 ${field}，${INCOMPATIBLE_SCHEME}。请保留原文件。`
  }
  if (data.dirs != null && (!isSchemeRecord(data.dirs) || !Object.values(data.dirs).every(isSchemeRecord))) {
    return '文件目录结构损坏'
  }
  return ''
}

export function compareGroupMembers(a, b) {
  return a.order - b.order || a.skillId.localeCompare(b.skillId)
}

export function normalizedGroupMembers(rows, preserveIncludeInFlow = false) {
  if (!Array.isArray(rows)) return []
  return rows.flatMap((member, index) => {
    const skillId = groupMemberSkillId(member?.skillId)
    if (!skillId) return []
    return [{ skillId, order: Number.isFinite(Number(member.order)) ? Number(member.order) : index,
      count: groupMemberCount(member.count), ...(preserveIncludeInFlow && { includeInFlow: member.includeInFlow !== false }) }]
  }).sort(compareGroupMembers)
}

function invalidObjects(value) {
  return value != null && (!Array.isArray(value) || value.some((item) => !isSchemeRecord(item)))
}

function validSingleSlots(value) {
  return !invalidObjects(value) && (!Array.isArray(value) || value.every(slot =>
    !('prepared' in slot) && !invalidObjects(slot.flow)))
}

export function validPreparation(value) {
  if (value === undefined) return true
  return Array.isArray(value) && value.length <= 3 && value.every(items => {
    if (!Array.isArray(items)) return false
    const ids = new Set()
    const keys = new Set()
    for (const item of items) {
      if (!isSchemeRecord(item) || !nonempty(item.id) || ids.has(item.id) ||
          Object.keys(item).some(k => !['id','skillId','skillSource','alias','unboundReason'].includes(k)) ||
          (item.alias != null && typeof item.alias !== 'string')) return false
      ids.add(item.id)
      if (item.unboundReason !== undefined) {
        if (!nonempty(item.unboundReason)) return false
        continue
      }
      if (!nonempty(item.skillId) || !['custom','preset'].includes(item.skillSource)) return false
      const key = item.skillSource + ':' + item.skillId.trim()
      if (keys.has(key)) return false
      keys.add(key)
    }
    return true
  })
}

function validSlotChecks(state, validList) {
  return isSchemeRecord(state) && validList(state.team) && isSchemeRecord(state.bySlot) &&
    Object.entries(state.bySlot).every(([slot, list]) => /^[012]$/.test(slot) && validList(list))
}

export const nonempty = value => typeof value === 'string' && value.trim() !== ''
const isStacks = value => Number.isFinite(value) && value >= 0
const isBoolean = value => typeof value === 'boolean'
const validEnvironmentChecks = entries => Array.isArray(entries) && entries.every(entry =>
  isSchemeRecord(entry) && nonempty(entry.sourceKey) && Array.isArray(entry.effects) &&
  entry.effects.every(effect => isSchemeRecord(effect) && nonempty(effect.id) && isBoolean(effect.manual) &&
    (effect.enabled === undefined || isBoolean(effect.enabled)) &&
    (effect.stacks === undefined || isStacks(effect.stacks))))

function validSelection(state) {
  const dictionary = (map, valid) => isSchemeRecord(map) && Object.values(map).every(valid)
  return isSchemeRecord(state) && dictionary(state.enabledIds, isBoolean) &&
    dictionary(state.stacksByEffectId, isStacks) &&
    (state.manualTouchedIds === undefined || dictionary(state.manualTouchedIds, isBoolean)) &&
    (state.singleRecipients === undefined || dictionary(state.singleRecipients, isSchemeRecord))
}

// 只看现行正文内的转模位置，不能把自建名称、效果 ID 或隔离原文当作旧字段。
function retiredConversionField(value) {
  if (value.convertSlotPanels != null) return 'convertSlotPanels'
  const selection = value.multiSlotBuffSelection
  if (selection?.team?.convertInputs != null ||
      Object.values(selection?.bySlot ?? {}).some(slot => slot?.convertInputs != null)) return 'convertInputs'
  const list = items => Array.isArray(items) ? items : []
  for (const card of list(value.panelState?.extraGains)) {
    for (const effect of list(card?.effects)) {
      if (effect?.convert?.panelSource === 'manual') return 'panelSource'
      if (effect?.convert?.defaultBase != null) return 'defaultBase'
    }
  }
  const hasRowInput = slots => list(slots).some(slot =>
    list(slot?.flow).some(row => row?.buffOverrides?.convertInputsByEffectId != null))
  if (hasRowInput(value.slots) || list(value.flowVariants?.variants).some(v => hasRowInput(v?.slots))) {
    return 'convertInputsByEffectId'
  }
  return ''
}

export function selectionStructureIssue(value) {
  if (hasGroupDirectory(value)) return '新版方案禁止旧组库'
  if (value.panelState !== undefined && !isSchemeRecord(value.panelState)) return '面板配置格式无效'
  if (value.slots !== undefined && value.flowVariants !== undefined) return '方案不能同时携带单套与多套流程'
  if (value.flowVariants === undefined && !validSingleSlots(value.slots)) return '招式流程格式无效'
  if (!validPreparation(value.preparation)) return '准备列表含无效或重复招式'
  const field = retiredConversionField(value)
  if (field) return '含旧字段 ' + field + '，' + INCOMPATIBLE_SCHEME
  if (value.envBuffChecks != null && !validSlotChecks(value.envBuffChecks, validEnvironmentChecks)) return '环境增益勾选记录格式无效'
  if (value.multiSlotBuffSelection != null && !validSlotChecks(value.multiSlotBuffSelection, validSelection)) return '队伍增益勾选记录格式无效'
  return ''
}

/** 工作区有三个槽位。空数组和短队伍合法，损坏的容器及槽位不能被补成空队。 */
export function teamIdentityAndDiscIssue({ teamSlots: slots, activeSlot }) {
  if (activeSlot !== undefined && (!Number.isInteger(activeSlot) || activeSlot < 0 || activeSlot > 2)) return '查看槽位无效'
  if (!Array.isArray(slots) || slots.length > 3 || invalidObjects(Array.from(slots))) return '队伍槽位格式无效'
  if (slots.some(slot => slot.agentId != null && typeof slot.agentId !== 'string')) return '队伍槽位的角色编号格式无效'
  const duplicate = duplicateAgentIssue(slots)
  if (duplicate) return duplicate
  if (!slots.every(validSlotDiscs) || !uniqueEquippedDiscs(slots)) return '队伍驱动盘配置无效'
  return ''
}

export function teamSlotStructureIssue(entry) {
  return teamIdentityAndDiscIssue(entry) || slotConfigurationIssue(entry)
}

/** 正式写入和外部方案共用正文校验。本机编号及目录由事务分配。 */
function contentIssue(value, checkTeam) {
  if (!isSchemeRecord(value)) return '方案记录不是对象'
  const retired = retiredExecutionField(value)
  if (retired) return '含旧字段 ' + retired + '，' + INCOMPATIBLE_SCHEME
  return selectionStructureIssue(value) || checkTeam(value) ||
    (value.panelState === undefined ? '面板配置格式无效' : '')
}

export function schemeContentIssue(value) {
  return contentIssue(value, teamSlotStructureIssue)
}

function localSkillListStructureIssue(entry) {
  if (!Array.isArray(entry?.customSkills) || hasGroupDirectory(entry) || 'dependencies' in entry) {
    return '缺少本方案自建招式列表或含旧组库'
  }
  for (const [index, raw] of entry.customSkills.entries()) {
    const issue = schemeSkillStructureIssue(raw, index)
    if (issue) return issue
  }
  return ''
}

function localSkillDefinitionIssue(entry) {
  try {
    // 查目录前即可判定本方案的定义错误。与官方同号的检查仍在取得目录后执行。
    localSkillDefinitions(entry)
    return ''
  } catch (error) {
    if (!(error instanceof CalculatorInputError)) throw error
    return error.message
  }
}

function legacyPanelIssue(entry) {
  for (const [table, name] of [
    [entry.slotPanels, '角色面板'],
    [entry.anomalySlotPanels, '旧面板'],
    [entry.panelState.skillTalentLevelsByAgent, '技能等级'],
  ]) {
    if (table !== undefined && (!isSchemeRecord(table) || Object.values(table).some(value => !isSchemeRecord(value)))) {
      return name + '格式无效'
    }
  }
  if (entry.teamSlots.some(slot => 'panelSources' in slot || 'skillTalentLevels' in slot)) return '混用新旧槽位配置'
  return ''
}

export function legacySchemeStructureIssue(value, version) {
  const issue = structureIssue(value, teamIdentityAndDiscIssue)
  if (issue) return issue
  if (version === 7) return 'customSkills' in value || 'dependencies' in value ? '混用新旧定义' : ''
  return localSkillDefinitionIssue(value) || legacyPanelIssue(value)
}

export function schemeStructureIssue(value) {
  return structureIssue(value, teamSlotStructureIssue)
}

/** 每份共用方案各自预检。查询官方目录前后共用这次解析结果，不接受包内传入的校验标记。 */
export function prepareSharedScheme(entry, { publication = false } = {}) {
  const issue = schemeStructureIssue(entry)
  if (issue) throw new CalculatorInputError(issue)
  const customSkills = localSkillDefinitions(entry)
  const archive = schemeFlowArchive(entry)
  if (publication && entry.flowVariants !== undefined) {
    const reason = publicationFlowIssue(entry, archive)
    if (reason) throw new CalculatorInputError(reason)
  }
  return {
    entry, archive,
    inspect(presets) {
      return inspectDefinedScheme({ ...entry, customSkills }, presets, { publish: true }, archive)
    },
  }
}

/** 发布整包拒收新损坏的流程。读取和升级按各自的隔离范围处理。 */
function publicationFlowIssue(value, archive) {
  const currentIssue = activeFlowIssue(value.flowVariants, archive)
  if (currentIssue) return currentIssue
  for (const [index, flow] of archive.variants.entries()) {
    if (flow.kind === 'isolated' && value.flowVariants?.variants?.[index]?.kind !== 'isolated') {
      return flow.name + ' ' + flow.reason
    }
  }
  return ''
}

/** 方案外层只在这里定义。多流程按套隔离，单流程允许省略空数组。 */
function structureIssue(value, checkTeam) {
  const issue = contentIssue(value, checkTeam)
  if (issue) return issue
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return '方案编号或名称格式无效'
  if (!Number.isFinite(value.savedAt)) return '方案保存时间无效'
  if (value.order != null && typeof value.order === 'object') return '方案排序格式无效'
  if (value.folder != null && typeof value.folder !== 'string') return '方案目录格式无效'
  return ''
}

/** 仅用于只读追溯。不可用此结果生成公开依赖。 */
export function collectRecoveryDependencies(pack, raw) {
  const skillIds = new Set()
  const groupIds = new Set()
  const readId = (value, ids) => {
    if (typeof value === 'string' && value.trim()) ids.add(value.trim())
  }
  const seen = new WeakSet()
  const queue = [raw]
  while (queue.length) {
    const node = queue.pop()
    if (node == null || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    if (Array.isArray(node)) {
      for (const item of node) queue.push(item)
    } else if (isSchemeRecord(node)) {
      if (node.kind === 'isolated' && typeof node.rawJson === 'string') {
        try {
          queue.push(JSON.parse(node.rawJson))
        } catch {
          // 无法解析的原文仍完整留档。
        }
      }
      readId(groupMemberSkillId(node.skillId), skillIds)
      readId(definitionId(node.skillGroupId), groupIds)
      readId(node.groupId, groupIds)
      for (const child of Object.values(node)) queue.push(child)
    }
  }
  const records = (value) => Array.isArray(value) ? value.filter(isSchemeRecord) : []
  for (const skill of records(pack.customSkills)) {
    if (skillIds.has(definitionId(skill.id))) readId(definitionId(skill.ownerGroupId), groupIds)
  }
  const groups = records(pack.skillGroups).filter((item) => groupIds.has(definitionId(item.id)))
  for (const group of groups) {
    for (const member of records(group.members)) readId(groupMemberSkillId(member.skillId), skillIds)
  }
  const skills = records(pack.customSkills).filter((item) => skillIds.has(definitionId(item.id)))
  return {
    referencedSkillIds: [...skillIds].sort(), referencedGroupIds: [...groupIds].sort(),
    customSkills: skills, skillGroups: groups,
  }
}

function schemeSkillStructureIssue(raw, index) {
  const id = definitionId(raw?.id)
  if (!id) return '第 ' + (index + 1) + ' 条自建招式编号无效'
  if (!isSchemeRecord(raw) || raw.source !== 'custom' ||
    (raw.ownerGroupId != null && raw.ownerGroupId !== '') || containsRetiredSkillData(raw)) {
    return '自建招式定义无效 ' + id
  }
  // 兼容旧值的字符串和数值转换只适用于标量，不能把对象转换成招式内容。
  const label = '自建招式「' + id + '」'
  const isObject = value => value != null && typeof value === 'object'
  for (const key of ['name', 'agentId', 'damageType', 'element', 'settlementMult']) {
    if (isObject(raw[key])) return label + '字段 ' + key + ' 格式无效'
  }
  if (raw.skillTypes != null && (!Array.isArray(raw.skillTypes) || raw.skillTypes.some(isObject))) {
    return label + '招式类型 skillTypes 格式无效'
  }
  return ''
}

function normalizeSchemeSkill(raw) {
  try {
    return normalizePersonalSkill(raw, null, true)
  } catch (error) {
    // 仅将已知定义错误归入本方案，运行故障仍由整包调用方处理。
    if (!(error instanceof SkillMultiplierValidationError)) throw error
    throw new CalculatorInputError('自建招式「' + definitionId(raw.id) + '」' + error.message, { cause: error })
  }
}

/** 只解析一份正文。共用方案尚未取得官方目录时先核对内部编号。 */
export function localSkillDefinitions(entry, presetSkills = []) {
  const issue = localSkillListStructureIssue(entry)
  if (issue) throw new CalculatorInputError(issue)
  const ids = new Set(presetSkills.map(s => s.id))
  return entry.customSkills.map(raw => {
    const skill = normalizeSchemeSkill(raw)
    if (ids.has(skill.id)) throw new CalculatorInputError('招式编号重复或与官方冲突 ' + skill.id)
    ids.add(skill.id)
    return skill
  })
}

// 仅用于独立升级的副本。无交互入口时，原活动流程不可用仍须拒收，不能自动挑选。
export function chooseAvailableUpgradeFlow(entry, archive, chooseFlow, notices) {
  if (archive.activeId || !chooseFlow) return
  const options = archive.variants.filter(v => v.kind === 'editable').map(({ id, name }) => ({ id, name }))
  if (!options.length) return
  const name = entry.name || entry.id || '草稿'
  const selected = chooseFlow({ name, options })
  if (!options.some(option => option.id === selected)) throw new CalculatorInputError('尚未选择可用流程')
  archive.activeId = selected
  notices.push(name + ' 已选择流程 ' + selected)
}

export function requireUsableFlows(report, entry) {
  if (report.blockingReason) throw new CalculatorInputError(report.blockingReason)
  for (const [index, row] of report.reports.entries()) {
    if (row.reason && entry.flowVariants?.variants[index]?.kind !== 'isolated') throw new CalculatorInputError(row.reason)
  }
}

export function inspectLocalScheme(entry, presetSkills, options = {}) {
  return inspectDefinedScheme({ ...entry, customSkills: localSkillDefinitions(entry) }, presetSkills, options)
}

function inspectDefinedScheme(entry, presetSkills, options, archive) {
  const directory = buildSkillDirectory(presetSkills, entry.customSkills)
  for (const skill of entry.customSkills) {
    if (directory.isPreset(skill.id)) throw new CalculatorInputError('招式编号重复或与官方冲突 ' + skill.id)
  }
  const report = inspectSchemeFlows(entry, directory, options, archive)
  if (options.publish) {
    requireUsableFlows(report, entry)
    const variants = report.entry.flowVariants
    if (variants) variants.variants = variants.variants.filter(v => v.kind === 'editable')
    const privateKeys = new Set(['rawJson', 'fingerprint', 'backup', 'quarantine', 'dependencies', 'skillGroups', 'customGroups'])
    function checkPublicFields(value) {
      if (!value || typeof value !== 'object') return
      for (const [key, child] of Object.entries(value)) {
        if (privateKeys.has(key) || (key === 'customSkills' && value !== report.entry)) {
          throw new CalculatorInputError('共用方案不能包含历史原文或私人备份 ' + key)
        }
        checkPublicFields(child)
      }
    }
    checkPublicFields(report.entry)
  }
  return { ...report, directory }
}
