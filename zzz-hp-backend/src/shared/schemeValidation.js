import { normalizePersonalSkill, invalidPrivateOwner, skillDefinitionFingerprint, stableJson } from './personalSkill.js'
import { containsRetiredSkillData } from './skillTargets.js'
import { buildSkillDirectory, inspectSchemeFlows, collectSchemeRefs, definitionId, groupMemberCount, groupMemberSkillId, normalizeSchemeDefinitions } from './skillFlowArchive.js'
import { validSlotDiscs, uniqueEquippedDiscs } from './driveDiscRules.js'

export const isSchemeRecord = value => value != null && typeof value === 'object' && !Array.isArray(value)

export const SCHEME_PACK_VERSION = 8
export const INCOMPATIBLE_SCHEME = '不兼容，请按新版规范自行重建'

export function schemeVersionIssue(version, source = '方案文件') {
  if (version === SCHEME_PACK_VERSION) return ''
  if (version === 7) return source + '（版本 7）请从方案库「更多」升级副本，原件保留。'
  if (version === 6) return `${source}（版本 6）与新版不兼容。请从方案库「更多」转换 v6 文件副本，原件保留在原位置。`
  const label = version == null ? '未标版本' : '版本 ' + String(version)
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

function schemeDependenciesIssue(data) {
  if (data == null) return ''
  if (!isSchemeRecord(data)) return '方案依赖格式错误'
  for (const [field, label] of [['customSkills', '自建招式'], ['skillGroups', '技能组']]) {
    const rows = data[field]
    if (rows === undefined) continue
    if (!Array.isArray(rows) || rows.some(row => !isSchemeRecord(row) || !definitionId(row.id))) {
      return label + '数据格式错误'
    }
  }
  for (const group of data.skillGroups ?? []) {
    if (typeof group.name !== 'string' || !group.name.trim() || !Array.isArray(group.members) ||
        group.members.some(member => !isSchemeRecord(member) || !groupMemberSkillId(member.skillId))) {
      return '技能组或成员无效 ' + group.id
    }
  }
  return ''
}

/** 只判断整包能否解析，不在这里清洗、丢弃条目或改写追溯原文。 */
export function schemePackFormatError(data) {
  const issue = schemeVersionIssue(data?.version)
  if (issue) return issue
  if (isSchemeRecord(data) && ('customSkills' in data || 'skillGroups' in data)) return '新版方案禁止顶层共享招式或技能组'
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

export function groupFingerprint(group) {
  const members = normalizedGroupMembers(group.members)
  return stableJson({
    name: String(group.name ?? '').trim(), agentId: String(group.agentId ?? '').trim(),
    note: String(group.note ?? '').trim(), members,
  })
}

// 文件、浏览器升级、共用方案和数据库预检在检查引用前使用相同的编号与定义。
// 冲突的招式不选边，发布器按实际使用的流程隔离，其余入口在写入前停止。
function collapseDefinitions(rows, fingerprint) {
  const originalIndices = new Map()
  const conflicts = new Set()
  for (const [index, row] of (rows ?? []).entries()) {
    const first = originalIndices.get(row.id)
    if (first === undefined) originalIndices.set(row.id, index)
    else if (fingerprint(rows[first]) !== fingerprint(row)) conflicts.add(row.id)
  }
  // 去重后的位置已改变，追溯始终按规范编号取首次出现的原文。
  const items = rows && !conflicts.size && originalIndices.size < rows.length
    ? [...originalIndices.values()].map(index => rows[index]) : rows
  return { items, originalIndices, conflicts: [...conflicts] }
}

/** 预设招式只通过引用使用。包内允许携带预设组的等价副本。 */
export function schemePresetIndex(skills = [], groups = []) {
  return {
    definitions: skills,
    skills: new Set(skills.map(skill => definitionId(skill.id))),
    groups: new Map(groups.map(group => [definitionId(group.id), group])),
  }
}

export function presetDefinitionConflicts(definitions, presets) {
  const skills = new Set()
  const groups = new Set()
  for (const skill of definitions?.customSkills ?? []) {
    const id = definitionId(skill.id)
    if (presets.skills.has(id)) skills.add(id)
  }
  for (const group of definitions?.skillGroups ?? []) {
    const id = definitionId(group.id)
    const preset = presets.groups.get(id)
    if (preset && groupFingerprint(preset) !== groupFingerprint(group)) groups.add(id)
  }
  const issue = [
    skills.size && '自建招式与预设招式编号冲突：' + [...skills].join('、'),
    groups.size && '与当前预设技能组定义冲突：' + [...groups].join('、'),
  ].filter(Boolean).join('。')
  return { skills, groups, issue }
}

const invalidOwnerIssue = skill => `私有招式 ${skill.id} 所属技能组编号无效，请核对原文件`

function invalidDefinitions(issue) {
  return { issue, skillConflict: '', customSkills: undefined, skillGroups: undefined,
    originalGroupIndices: new Map(), originalSkillIndices: new Map() }
}

export function inspectSchemeDefinitions(data) {
  if (Array.isArray(data?.customSkills)) {
    const invalid = data.customSkills.find(skill => invalidPrivateOwner(skill?.ownerGroupId))
    if (invalid) return invalidDefinitions(invalidOwnerIssue(invalid))
  }
  if (containsRetiredSkillData(data?.customSkills) || containsRetiredSkillData(data?.skillGroups)) {
    return invalidDefinitions('方案依赖包含已退役的招式条件，请保留原件并重新创建')
  }
  const issue = schemeDependenciesIssue(data)
  if (issue) return invalidDefinitions(issue)
  const normalized = normalizeSchemeDefinitions(data)
  const groups = collapseDefinitions(normalized.skillGroups, groupFingerprint)
  const skills = collapseDefinitions(normalized.customSkills, skillDefinitionFingerprint)
  return {
    customSkills: skills.items,
    skillGroups: groups.items,
    originalSkillIndices: skills.originalIndices,
    originalGroupIndices: groups.originalIndices,
    issue: groups.conflicts.length ? '技能组 ID 冲突：' + groups.conflicts.join('、') : '',
    skillConflict: skills.conflicts.length ? '自建招式 ID 冲突：' + skills.conflicts.join('、') : '',
  }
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
  if (!validPreparation(value.preparation)) return '准备列表含无效或重复招式'
  const field = retiredConversionField(value)
  if (field) return '含旧字段 ' + field + '，' + INCOMPATIBLE_SCHEME
  if (value.envBuffChecks != null && !validSlotChecks(value.envBuffChecks, validEnvironmentChecks)) return '环境增益勾选记录格式无效'
  if (value.multiSlotBuffSelection != null && !validSlotChecks(value.multiSlotBuffSelection, validSelection)) return '队伍增益勾选记录格式无效'
  return ''
}

/** 方案外层只在这里定义。多流程按套隔离，单流程允许省略空数组。 */
export function schemeStructureIssue(value) {
  if (!isSchemeRecord(value)) return '方案记录不是对象'
  const retired = retiredExecutionField(value)
  if (retired) return '含旧字段 ' + retired + '，' + INCOMPATIBLE_SCHEME
  const selectionIssue = selectionStructureIssue(value)
  if (selectionIssue) return selectionIssue
  if (value.slots !== undefined && value.flowVariants !== undefined) return '方案不能同时携带单套与多套流程'
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return '方案编号或名称格式无效'
  if (!Number.isFinite(value.savedAt)) return '方案保存时间无效'
  if (value.folder != null && typeof value.folder !== 'string') return '方案目录格式无效'
  if (!Array.isArray(value.teamSlots) || invalidObjects(value.teamSlots)) return '队伍槽位格式无效'
  if (!value.teamSlots.every(validSlotDiscs) || !uniqueEquippedDiscs(value.teamSlots)) return '队伍驱动盘配置无效'
  if (!isSchemeRecord(value.panelState)) return '面板配置格式无效'
  if (value.flowVariants === undefined && !validSingleSlots(value.slots)) return '招式流程格式无效'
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

/** 只解析一份正文。调用者负责整包路径及目录冲突。 */
export function localSkillDefinitions(entry, presetSkills = []) {
  if (!Array.isArray(entry?.customSkills) || 'skillGroups' in entry || 'dependencies' in entry) throw new Error('缺少本方案自建招式列表或含旧组库')
  const ids = new Set(presetSkills.map(s => s.id))
  return entry.customSkills.map(raw => {
    if (!isSchemeRecord(raw) || raw.source !== 'custom' || raw.ownerGroupId || containsRetiredSkillData(raw)) {
      throw new Error('自建招式定义无效 ' + String(raw?.id))
    }
    const skill = normalizePersonalSkill(raw, null, true)
    if (ids.has(skill.id)) throw new Error('招式编号重复或与官方冲突 ' + skill.id)
    ids.add(skill.id)
    return skill
  })
}

export function requireUsableFlows(report, entry) {
  if (report.blockingReason) throw new Error(report.blockingReason)
  for (const [index, row] of report.reports.entries()) {
    if (row.reason && entry.flowVariants?.variants[index]?.kind !== 'isolated') throw new Error(row.reason)
  }
}

export function inspectLocalScheme(entry, presetSkills, options = {}) {
  const customSkills = localSkillDefinitions(entry, presetSkills)
  const directory = buildSkillDirectory(presetSkills, customSkills)
  const report = inspectSchemeFlows({ ...entry, customSkills }, directory, options)
  if (options.publish) {
    requireUsableFlows(report, entry)
    const variants = report.entry.flowVariants
    if (variants) variants.variants = variants.variants.filter(v => v.kind === 'editable')
    const refs = collectSchemeRefs([report.entry], true)
    report.entry.customSkills = customSkills.filter(s => refs.skillIds.has(s.id))
    const privateKeys = new Set(['rawJson', 'fingerprint', 'backup', 'quarantine', 'dependencies', 'skillGroups', 'customGroups'])
    function checkPublicFields(value) {
      if (!value || typeof value !== 'object') return
      for (const [key, child] of Object.entries(value)) {
        if (privateKeys.has(key) || (key === 'customSkills' && value !== report.entry)) {
          throw new Error('共用方案不能包含历史原文或私人备份 ' + key)
        }
        checkPublicFields(child)
      }
    }
    checkPublicFields(report.entry)
  }
  return { ...report, directory }
}
