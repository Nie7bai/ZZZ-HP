import { normalizeFlowVariantArchive, normalizeLegacyFlowSlots, normalizeSlotSkillReferences,
  normalizeGroupSkillReferences, referencedSchemeDependencies, definitionId } from './skillFlowArchive.js'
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

/** 旧文件、旧浏览器存档和数据库共用。只检查事件实际使用的旧定义，保留同方案内其他流程。 */
export function createLegacyFlowFormulaCheck({
  customSkills, skillGroups, converted, invalid = new Map(), professions, originals = { customSkills, skillGroups },
}) {
  const checkFormulas = converted.size > 0 || invalid.size > 0
  const members = new Map()
  for (const group of normalizeGroupSkillReferences(Array.isArray(skillGroups) ? skillGroups : [])) {
    const id = definitionId(group?.id)
    if (id && Array.isArray(group.members)) members.set(id, group.members.map(item => item?.skillId))
  }
  return (entry, label, groupIssue = (_id) => '') => {
    if (entry.flowVariants === undefined && entry.slots == null) return entry
    const legacy = entry.flowVariants === undefined
    const source = legacy ? normalizeLegacyFlowSlots(entry.slots) : normalizeFlowVariantArchive(entry.flowVariants)
    // 旧单流程允许缺省字段。无需核对旧公式时，保持原先的容错与原文，交给单流程读取端处理。
    if (legacy && !checkFormulas && source.variants[0].kind === 'isolated') return entry
    let changed = false
    const variants = source.variants.map((variant, index) => {
      if (variant.kind === 'isolated') {
        const prior = entry.flowVariants?.variants?.[index]
        if (prior?.kind !== 'isolated' || prior.rawJson !== variant.rawJson) changed = true
        return variant
      }
      const slots = normalizeSlotSkillReferences(variant.slots)
      const reasons = []
      // 先隔离损坏的流程，再检查可编辑流程。缺少组定义时无法验证旧公式，不能等补组后静默套用。
      const checkedGroups = new Set()
      slots.forEach((slot, index) => {
        const prepared = new Map((slot.prepared ?? []).map(item => [item.id, item]))
        const events = slot.flow ?? []
        events.forEach((row, line) => {
          const prep = prepared.get(row.preparedId)
          if (!prep) return
          const groupId = prep.skillGroupId
          if (groupId && !checkedGroups.has(groupId)) {
            checkedGroups.add(groupId)
            const issue = groupIssue(groupId)
            if (issue) reasons.push(issue)
            else if (checkFormulas && !members.has(groupId)) reasons.push('请同时提供技能组 ' + groupId + ' 以核对旧招式公式')
          }
          if (!checkFormulas) return
          const profession = professions.get(entry.teamSlots?.[index]?.agentId || row.ownerAgentId)
          const ids = prep.skillGroupId ? members.get(prep.skillGroupId) ?? [] : [prep.skillId]
          ids.forEach((id, member) => {
            if (!id) return
            const conflict = profession && converted.has(id) && converted.get(id) !== defaultDirectSkillType(profession)
            if (invalid.has(id) || conflict) reasons.push(
              label + ' / ' + variant.name + ' 槽' + (index + 1) + ' 行' + (line + 1) + ' 成员' + (member + 1) + ' ' +
              (invalid.get(id) ?? id + ' 跨持有者公式冲突'))
          })
        })
      })
      if (!reasons.length) {
        if (slots === variant.slots) return variant
        changed = true
        return { ...variant, slots }
      }
      changed = true
      return { id: variant.id, name: variant.name, kind: 'isolated', reason: reasons.join('、'),
        rawJson: JSON.stringify({ variant, ...referencedSchemeDependencies(originals, variant) }) }
    })
    if (!changed) return entry
    if (legacy && variants[0].kind === 'editable') return { ...entry, slots: variants[0].slots }
    const editable = variants.filter(item => item.kind === 'editable')
    const activeId = editable.find(item => item.id === source.activeId)?.id ?? editable[0]?.id ?? null
    const { slots: _slots, ...rest } = entry
    return { ...rest, flowVariants: { ...source, activeId, variants } }
  }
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
