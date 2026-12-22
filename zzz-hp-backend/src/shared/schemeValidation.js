import { invalidPrivateOwner, normalizePersonalSkill, personalSkillFingerprint, readOptionalCloneFields, stableJson } from './personalSkill.js'
import { findRetiredSkillField } from './skillTargets.js'
import { definitionId, groupMemberCount, groupMemberSkillId, isLegacyGroupPreparation, normalizeSchemeDefinitions } from './skillFlowArchive.js'
import { validSlotDiscs, uniqueEquippedDiscs } from './driveDiscRules.js'

const isSchemeRecord = value => value != null && typeof value === 'object' && !Array.isArray(value)

export const MULTI_FLOW_SCHEME_PACK_VERSION = 5

function schemeDependenciesIssue(data, allowUnnamedGroups) {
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
    if ((!allowUnnamedGroups && (typeof group.name !== 'string' || !group.name.trim())) || !Array.isArray(group.members) ||
        group.members.some(member => !isSchemeRecord(member) || !groupMemberSkillId(member.skillId))) {
      return '技能组或成员无效 ' + group.id
    }
  }
  return ''
}

/** 只判断整包能否解析，不在这里清洗、丢弃条目或改写追溯原文。 */
function schemePackFormatError(data) {
  if (!isSchemeRecord(data)) return '文件不是 JSON 对象'
  if (data.type === 'zzz-hp-scheme-recovery' || data.type === 'zzz-hp-skill-flow-recovery') return '追溯文件不能作为方案库导入'
  if (Object.hasOwn(data, 'type') && data.type !== 'zzz-hp-schemes') return '文件类型错误：不是 zzz-hp-schemes 方案库文件'
  if (Object.hasOwn(data, 'version') && (!Number.isInteger(data.version) || data.version < 1 ||
    data.version > MULTI_FLOW_SCHEME_PACK_VERSION)) return '不支持这个方案库文件版本'
  if (data.entries !== undefined && data.schemes !== undefined) return '方案列表重复，无法确定要导入的内容'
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

export function skillDefinitionFingerprint(row) {
  // 不能先折叠掉一条待迁移定义，让发布校验的结果取决于输入顺序。
  const original = () => stableJson({ multSource: null, ...row })
  if (findRetiredSkillField(row)) return original()
  // 旧直伤尚未转换，不能用当前默认值覆盖原始定义。
  try {
    const skill = normalizePersonalSkill(row, null, true)
    return stableJson([personalSkillFingerprint(skill), skill.ownerGroupId ?? '', readOptionalCloneFields(row)])
  } catch {
    return original()
  }
}

/** 预设招式只通过引用使用。包内允许携带预设组的等价副本。 */
export function schemePresetIndex(skills = [], groups = []) {
  return {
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

export function presetDefinitionIssue(definitions, presets) {
  return presetDefinitionConflicts(definitions, presets).issue
}

const invalidOwnerIssue = skill => `私有招式 ${skill.id} 所属技能组编号无效，请核对原文件`

/** 只在同一来源的目录内核对。已被过滤的组与同号预设均不能证明归属。 */
export function privateSkillOwnerConflicts(customSkills, skillGroups, presetGroups) {
  const skills = new Map()
  const groups = new Map()
  const owners = new Map()
  for (const skill of customSkills) {
    const id = definitionId(skill.id)
    if (invalidPrivateOwner(skill.ownerGroupId)) skills.set(id, invalidOwnerIssue(skill))
    const owner = definitionId(skill.ownerGroupId)
    if (owner) owners.set(id, owner)
  }
  const available = new Set()
  for (const group of skillGroups) {
    const id = definitionId(group.id)
    if (presetGroups?.has(id)) continue
    for (const member of group.members ?? []) {
      const skill = definitionId(member.skillId)
      const owner = owners.get(skill)
      if (skills.has(skill) || (owner && owner !== id)) {
        groups.set(id, skills.get(skill) || `私有招式 ${skill} 属于技能组 ${owner}，不能挂到 ${id}`)
        break
      }
    }
    if (!groups.has(id)) available.add(id)
  }
  for (const [id, owner] of owners) {
    if (!available.has(owner)) skills.set(id, `私有招式 ${id} 缺少所属技能组 ${owner} 的定义，请核对原文件`)
  }
  return { skills, groups, issue: groups.values().next().value || skills.values().next().value || '' }
}

export function privateSkillOwnerIssue(customSkills, skillGroups, presetGroups) {
  return privateSkillOwnerConflicts(customSkills, skillGroups, presetGroups).issue
}

function invalidDefinitions(issue) {
  return { issue, skillConflict: '', customSkills: undefined, skillGroups: undefined,
    originalGroupIndices: new Map(), originalSkillIndices: new Map() }
}

export function inspectSchemeDefinitions(data, options = {}) {
  if (Array.isArray(data?.customSkills)) {
    const invalid = data.customSkills.find(skill => invalidPrivateOwner(skill?.ownerGroupId))
    if (invalid) return invalidDefinitions(invalidOwnerIssue(invalid))
  }
  return inspectStoredSchemeDefinitions(data, options)
}

/** 本机旧库先排除结构与同号冲突，再由 legacyFormulaBatch 按条隔离错误归属。 */
export function inspectStoredSchemeDefinitions(data, { allowUnnamedGroups = false } = {}) {
  const issue = schemeDependenciesIssue(data, allowUnnamedGroups)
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

export function inspectSchemePack(data) {
  const issue = schemePackFormatError(data)
  return issue ? invalidDefinitions(issue) : inspectSchemeDefinitions(data)
}

export function schemeEntryForVersion(raw, version) {
  return version == null || Number(version) < 4 ? normalizeLegacyEmptyTeamSlots(raw) : raw
}

/** 仅显式旧格式的空角色槽还原为空位，不能压缩/挪动后续角色。 */
export function normalizeLegacyEmptyTeamSlots(raw) {
  if (!isSchemeRecord(raw) || !Array.isArray(raw.teamSlots) ||
    !raw.teamSlots.some(slot => slot === null)) return raw
  return {
    ...raw,
    teamSlots: raw.teamSlots.map(slot => slot === null ? {
      agentId: '', rank: 0, wengineId: 'none', wengineRefine: 1,
      twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none',
    } : slot),
  }
}

function invalidObjects(value) {
  return value != null && (!Array.isArray(value) || value.some((item) => !isSchemeRecord(item)))
}

function usableLegacyFlowSlots(value) {
  // 非空 memberOverrides（包括类型损坏的值）在流程层连同原行隔离。
  return !invalidObjects(value) && (!Array.isArray(value) || value.every(slot =>
    !invalidObjects(slot.prepared) && !invalidObjects(slot.flow)
    && (!Array.isArray(slot.prepared) || slot.prepared.every((item) =>
      isLegacyGroupPreparation(item) || !invalidObjects(item.memberAgents)))))
}

/** 方案外层只在这里定义。多流程按套隔离，旧单流程允许省略空数组。 */
export function schemeStructureIssue(value) {
  if (!isSchemeRecord(value)) return '方案记录不是对象'
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return '方案编号或名称格式无效'
  if (!Number.isFinite(value.savedAt)) return '方案保存时间无效'
  if (value.folder != null && typeof value.folder !== 'string') return '方案目录格式无效'
  if (!Array.isArray(value.teamSlots) || invalidObjects(value.teamSlots)) return '队伍槽位格式无效'
  if (!value.teamSlots.every(validSlotDiscs) || !uniqueEquippedDiscs(value.teamSlots)) return '队伍驱动盘配置无效'
  if (!isSchemeRecord(value.panelState)) return '面板配置格式无效'
  if (value.flowVariants === undefined && !usableLegacyFlowSlots(value.slots)) return '招式流程格式无效'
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
