import { definitionId, groupMemberSkillId } from './skillFlowArchive.js'
import { validSlotDiscs, uniqueEquippedDiscs } from './driveDiscRules.js'

const isSchemeRecord = value => value != null && typeof value === 'object' && !Array.isArray(value)

export const MULTI_FLOW_SCHEME_PACK_VERSION = 5

export function schemeDependenciesIssue(data) {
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
  if (!isSchemeRecord(data)) return '文件不是 JSON 对象'
  if (data.type === 'zzz-hp-scheme-recovery' || data.type === 'zzz-hp-skill-flow-recovery') return '追溯文件不能作为方案库导入'
  if (Object.hasOwn(data, 'type') && data.type !== 'zzz-hp-schemes') return '文件类型错误：不是 zzz-hp-schemes 方案库文件'
  if (Object.hasOwn(data, 'version') && (!Number.isInteger(data.version) || data.version < 1 ||
    data.version > MULTI_FLOW_SCHEME_PACK_VERSION)) return '不支持这个方案库文件版本'
  if (data.entries !== undefined && data.schemes !== undefined) return '方案列表重复，无法确定要导入的内容'
  if (data.dirs != null && (!isSchemeRecord(data.dirs) || !Object.values(data.dirs).every(isSchemeRecord))) {
    return '文件目录结构损坏'
  }
  return schemeDependenciesIssue(data)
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
  return !invalidObjects(value) && (!Array.isArray(value) || value.every(slot =>
    !invalidObjects(slot.prepared) && !invalidObjects(slot.flow)
    && (!Array.isArray(slot.prepared) || slot.prepared.every((item) =>
      !invalidObjects(item.memberAgents)))
    && (!Array.isArray(slot.flow) || slot.flow.every((item) =>
      !invalidObjects(item.memberOverrides)))))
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
      readId(node.skillId, skillIds)
      readId(node.skillGroupId, groupIds)
      readId(node.groupId, groupIds)
      for (const child of Object.values(node)) queue.push(child)
    }
  }
  const records = (value) => Array.isArray(value) ? value.filter(isSchemeRecord) : []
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
