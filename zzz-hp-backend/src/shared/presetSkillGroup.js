/**
 * 校验原始成员，禁止先去除损坏项、补次数或重排。
 * @param {any} group
 * @param {((id: string) => any) | null} findSkill
 * @param {string} agentId
 */
export function presetGroupIssue(group, findSkill, agentId, element = '') {
  const label = '预设「' + (group?.name || group?.id || '未命名') + '」'
  if (group?.source && group.source !== 'preset') return label + '不是公开预设'
  if (group?.agentId && group.agentId !== agentId) return label + '不适用于当前角色'
  if (!Array.isArray(group?.members) || !group.members.length) return label + '成员列表为空或损坏'
  const orders = new Set()
  let total = 0
  for (const [index, member] of group.members.entries()) {
    const id = member?.skillId
    const location = label + '第 ' + (index + 1) + ' 个成员（' + (typeof id === 'string' ? id : '缺少编号') + '）'
    if (typeof id !== 'string' || !id.trim() || id !== id.trim()) return location + '招式编号无效'
    if (member.ownerGroupId || member.unboundReason || member.skillGroupId) return location + '必须引用普通公开招式'
    if (member.includeInFlow !== undefined && member.includeInFlow !== true) return location + '不能跳过，请移除或重新加入'
    if (!Number.isSafeInteger(member.count) || member.count < 1) return location + '次数必须为正整数'
    total += member.count
    if (total > 10000) return location + '展开超过一万行'
    if (!Number.isSafeInteger(member.order) || member.order < 0 || orders.has(member.order)) return location + '顺序无效或重复'
    orders.add(member.order)
    if ([member.skillSource, member.source].some(source => source !== undefined && source !== 'preset')) {
      return location + '必须是公开预设招式'
    }
    if (!findSkill) continue
    const skill = findSkill(id)
    if (!skill) return location + '招式不存在或不可用'
    if (skill.ownerGroupId || (skill.source !== undefined && skill.source !== 'preset')) return location + '必须是公开预设招式'
    if (skill.agentId ? skill.agentId !== group.agentId : element && skill.element && element !== skill.element) {
      return location + '不适用于该角色'
    }
  }
  return ''
}
