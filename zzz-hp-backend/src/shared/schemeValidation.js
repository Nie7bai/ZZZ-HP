import { groupMemberSkillId } from './skillFlowArchive.js'
import { validSlotDiscs, uniqueEquippedDiscs } from './driveDiscRules.js'

const isSchemeRecord = value => value != null && typeof value === 'object' && !Array.isArray(value)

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
  const groups = records(pack.skillGroups).filter((item) => typeof item.id === 'string' && groupIds.has(item.id.trim()))
  for (const group of groups) {
    for (const member of records(group.members)) readId(groupMemberSkillId(member.skillId), skillIds)
  }
  const skills = records(pack.customSkills).filter((item) => typeof item.id === 'string' && skillIds.has(item.id.trim()))
  return {
    referencedSkillIds: [...skillIds].sort(), referencedGroupIds: [...groupIds].sort(),
    customSkills: skills, skillGroups: groups,
  }
}
