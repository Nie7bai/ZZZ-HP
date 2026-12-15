import { defaultDirectSkillType, isSkillDamageType } from './skillDefinition.js'

/** 仅供旧文件、离线切换和浏览器版本升级。运行时不按职业推导。 */
export function migrateSkillFormula(skill, professions) {
  if (isSkillDamageType(skill?.damageType)) return skill
  const id = skill?.id || 'skills[].damageType'
  if (skill?.damageType !== 'direct') throw new Error(id + ' 伤害类型无效：' + String(skill?.damageType))
  const agent = skill.agentId
  const profession = professions.get(agent)
  if (agent !== '' && (!agent || !profession)) throw new Error(id + ' 缺少所属角色或职业：' + String(agent))
  return { ...skill, damageType: defaultDirectSkillType(profession) }
}

export function migrateSkillCatalogue(skills, professions) {
  const byId = new Map()
  for (const skill of skills) {
    if (!skill.id || byId.has(skill.id)) throw new Error('招式 ID 缺失或重复：' + skill.id)
    byId.set(skill.id, migrateSkillFormula(skill, professions))
  }
  return skills.map(skill => {
    const item = byId.get(skill.id)
    if (item.cloneRelationMode !== 'follow') return item
    const source = byId.get(item.clonedFromSkillId)
    if (!source) return item // 保留断链
    if (source.cloneRelationMode === 'follow' || source.agentId !== item.agentId ||
        (skill.damageType !== 'direct' && item.damageType !== source.damageType)) {
      throw new Error('跟随定义冲突：' + item.id)
    }
    return source.damageType === item.damageType ? item : { ...item, damageType: source.damageType }
  })
}
