/**
 * 按原始位置校验，排序、展开和显示截断只发生在校验后。
 * @param {any} group
 * @param {((id: string) => any) | null} findSkill
 * @param {string} agentId
 */
export function inspectPresetGroup(group, findSkill, agentId, element = '') {
  const label = '预设「' + (group?.name || group?.id || '未命名') + '」'
  /** @type {Map<number, string>} */
  const memberIssues = new Map()
  let issue = ''
  if (group?.source && group.source !== 'preset') issue = label + '不是公开预设'
  else if (group?.agentId && group.agentId !== agentId) issue = label + '不适用于当前角色'
  const members = Array.isArray(group?.members) ? group.members : []
  if (!members.length) issue ||= label + '成员列表为空或损坏'

  const orders = new Set()
  let total = 0
  for (const [index, member] of members.entries()) {
    const id = member?.skillId
    const validCount = Number.isSafeInteger(member?.count) && member.count >= 1
    if (validCount) total += member.count
    const validOrder = Number.isSafeInteger(member?.order) && member.order >= 0 && !orders.has(member.order)
    if (validOrder) orders.add(member.order)

    let reason = ''
    if (typeof id !== 'string' || !id.trim() || id !== id.trim()) reason = '招式编号无效'
    else if (member.ownerGroupId || member.unboundReason || member.skillGroupId) reason = '必须引用普通公开招式'
    else if (member.includeInFlow !== undefined && member.includeInFlow !== true) reason = '不能跳过，请移除或重新加入'
    else if (!validCount) reason = '次数必须为正整数'
    else if (total > 10000) reason = '展开超过一万行'
    else if (!validOrder) reason = '顺序无效或重复'
    else if ([member.skillSource, member.source].some(source => source !== undefined && source !== 'preset')) {
      reason = '必须是公开预设招式'
    } else if (findSkill) {
      const skill = findSkill(id)
      if (!skill) reason = '招式不存在或不可用'
      else if (skill.ownerGroupId || (skill.source !== undefined && skill.source !== 'preset')) reason = '必须是公开预设招式'
      else if (skill.agentId ? skill.agentId !== group.agentId : element && skill.element && element !== skill.element) {
        reason = '不适用于该角色'
      }
    }
    if (!reason) continue
    memberIssues.set(index, reason)
    issue ||= label + '第 ' + (index + 1) + ' 个成员（' + (typeof id === 'string' ? id : '缺少编号') + '）' + reason
  }
  return { issue, memberIssues }
}

/** @param {any} group @param {((id: string) => any) | null} findSkill @param {string} agentId */
export function presetGroupIssue(group, findSkill, agentId, element = '') {
  return inspectPresetGroup(group, findSkill, agentId, element).issue
}
