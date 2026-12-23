import { isSkillCloneSource, inheritSkillDefinition, isSkillDamageType, resolveSkillDamageFormula } from './skillDefinition.js'
import { containsRetiredSkillData } from './skillTargets.js'
import { AGENT_ELEMENTS } from './agentElements.js'

const record = (value) =>
  value != null && typeof value === 'object' && !Array.isArray(value)
const array = value => Array.isArray(value) ? value : []
const stringFields = (value, fields) =>
  fields.every(key => value[key] == null || typeof value[key] === 'string')
const list = (value, check) =>
  value == null || (Array.isArray(value) && value.every(item => record(item) && check(item)))

function usableBuffOverride(value) {
  if (value == null) return true
  if (!record(value)) return false
  return (value.disabledBlockIds == null || (Array.isArray(value.disabledBlockIds) && !value.disabledBlockIds.length)) && ['disabledEffectIds'].every(key =>
    value[key] == null || (Array.isArray(value[key]) && value[key].every(id => typeof id === 'string')),
  ) && (value.stacksByEffectId == null || (record(value.stacksByEffectId)
    && Object.values(value.stacksByEffectId).every(finiteNumber)))
}

const finiteNumber = (value) => typeof value === 'number' && Number.isFinite(value)
function usablePreparedExtraMods(value) {
  if (value == null) return true
  if (!record(value)) return false
  const fields = ['baseMult', 'settlementMult', 'dmgBonus', 'critRate', 'critDmg']
  return fields.every(key => value[key] == null || finiteNumber(value[key]))
}

const flowRowOptions = [
  ['staggerPhase', '失衡状态', ['normal', 'stagger']],
  ['elementOverride', '元素指定', AGENT_ELEMENTS],
  ['critMode', '暴击模式', ['expected', 'noCrit', 'fullCrit']],
]

function invalidFlowRowOption(row) {
  if (!record(row)) return undefined
  for (const [key, title, allowed] of flowRowOptions) {
    const value = row[key]
    if (value != null && !allowed.includes(value)) return title
  }
  return undefined
}

/** 旧字段即使类型损坏也不能回退成普通招式。准备实例编号始终精确匹配。 */
export function isLegacyGroupPreparation(item) {
  return item?.skillGroupId != null && item.skillGroupId !== ''
}

export function hasLegacyMemberOverrides(row) {
  const value = row?.memberOverrides
  return value != null && (!Array.isArray(value) || value.length !== 0)
}

function referenceLabel(value) {
  return typeof value === 'string' && value.trim() ? value : Number.isSafeInteger(value) ? String(value) : '编号缺失或无效'
}

/** 流程与历史片段都按原值配对，只用 trim 判断编号是否全为空白。 */
export function readFlowRowId(value) {
  return typeof value === 'string' && value.trim() ? value : null
}

/** 先以原始准备项和行识别退役引用，保留同一流程已有的逐项错误提示。 */
export function invalidFlowOption(slots) {
  if (!Array.isArray(slots)) return undefined
  const retired = []
  const rowPositions = new Map()
  let issue
  for (const [slotIndex, slot] of slots.entries()) {
    if (!record(slot) || !Array.isArray(slot.flow)) continue
    const groups = new Map(array(slot.prepared).filter(isLegacyGroupPreparation).map(item => [item.id, item]))
    for (const [rowIndex, row] of slot.flow.entries()) {
      if (!record(row)) continue
      const position = `槽位 ${slotIndex + 1} 第 ${rowIndex + 1} 行`
      const rowId = readFlowRowId(row.id)
      if (rowId === null) {
        issue ??= `${position}的行号为空或无效，请导出原文核对`
      } else if (rowPositions.has(rowId)) {
        issue ??= `${position}的行号「${rowId}」与${rowPositions.get(rowId)}重复，请导出原文核对`
      } else rowPositions.set(rowId, position)
      const group = groups.get(row.preparedId)
      if (group || hasLegacyMemberOverrides(row)) {
        const ids = [`行 ${referenceLabel(row.id)}`, `准备项 ${referenceLabel(row.preparedId)}`]
        if (group?.skillId != null) ids.push('招式 ' + referenceLabel(group.skillId))
        ids.push(group ? '旧组 ' + referenceLabel(group.skillGroupId) : '旧成员覆盖，组编号未知')
        const overrides = Array.isArray(row.memberOverrides) ? row.memberOverrides : [row.memberOverrides]
        const members = overrides.flatMap(member => [member?.memberKey, member?.skillId])
          .filter(id => definitionId(id)).map(referenceLabel)
        if (members.length) ids.push('旧成员 ' + [...new Set(members)].join('、'))
        retired.push(position + '（' + ids.join('，') + '）')
      }
      if (!Number.isSafeInteger(row.count) || row.count < 0) {
        issue ??= position + '（行 ' + referenceLabel(row.id) + '）的次数必须是非负整数'
      }
      if (row.editorGroupId !== undefined) {
        if (typeof row.editorGroupId !== 'string' || !row.editorGroupId.trim()) {
          issue ??= position + '（行 ' + referenceLabel(row.id) + '）的编排分组编号无效，请导出原文核对'
        } else if (row.count !== 1) {
          issue ??= position + '（行 ' + referenceLabel(row.id) + '）的编排分组 ' + row.editorGroupId + ' 要求次数为 1，请导出原文核对'
        }
      }
      const option = invalidFlowRowOption(row)
      if (option) issue ??= `${position}的${option}无效`
      if (!Array.isArray(row.memberOverrides)) continue
      for (const member of row.memberOverrides) {
        if (!record(member)) continue
        const memberOption = invalidFlowRowOption(member)
        if (!memberOption) continue
        const identity = [member.memberKey, member.skillId].find(key => typeof key === 'string' && key.trim())
        issue ??= `${position}技能组招式${identity ? `（${identity}）` : ''}的${memberOption}无效`
      }
    }
  }
  if (retired.length) {
    return '新版无法直接使用旧技能组，请导出流程原文并自行重建。' + retired.join('、') + (issue ? '。' + issue : '')
  }
  return issue
}

const agentKeys = ['anomalyPowerAgentId', 'triggerAgentId']
const validMember = (row) =>
  stringFields(row, ['memberKey', 'skillId', ...agentKeys])

function usableSlots(value) {
  return Array.isArray(value) && value.length <= 3 && value.every(slot =>
    record(slot) &&
    Array.isArray(slot.prepared) &&
    Array.isArray(slot.flow) &&
    list(slot.prepared, row => typeof row.id === 'string' && (
      isLegacyGroupPreparation(row) || (
        stringFields(row, ['skillId', 'alias', 'skillSource', ...agentKeys]) &&
        usablePreparedExtraMods(row.extraMods) && list(row.memberAgents, validMember)
      )
    )) &&
    list(slot.flow, row =>
      typeof row.preparedId === 'string' &&
      stringFields(row, ['ownerAgentId', ...agentKeys])
      && usableBuffOverride(row.buffOverrides),
    ) &&
    new Set(slot.prepared.map(row => row.id)).size === slot.prepared.length,
  )
}

function usableBlankRows(value, slots) {
  if (!Array.isArray(value)) return false
  const ids = new Set(slots.flatMap(slot => slot.flow.map(entry => entry.id)))
  for (const item of value) {
    if (!record(item) || typeof item.id !== 'string' || !item.id || ids.has(item.id) ||
      typeof item.note !== 'string' || typeof item.slotIndex !== 'number' || !Number.isInteger(item.slotIndex) ||
      item.slotIndex < 0 || item.slotIndex >= 3 ||
      typeof item.after !== 'number' || !Number.isSafeInteger(item.after) || item.after < 0) return false
    ids.add(item.id)
  }
  return true
}

function isolated(raw, id, name, reason) {
  return { id, name, kind: 'isolated', reason, rawJson: JSON.stringify(raw) ?? 'null' }
}

/** 每条独立解析，隔离项的 JSON 字符串不受旧字段转换、导出清洗、合并映射影响。 */
export function normalizeFlowVariantArchive(value) {
  if (!record(value) || !Array.isArray(value.variants) || value.variants.length === 0) {
    return { activeId: null, variants: [isolated(value, 'isolated-1', '损坏的流程存档', '流程列表结构无效')] }
  }
  const ids = new Set()
  const reserved = new Set(value.variants.flatMap(item => record(item) && typeof item.id === 'string' ? [item.id] : []))
  const variants = value.variants.map((raw, index) => {
    const item = record(raw) ? raw : null
    const preferredId = typeof item?.id === 'string' && item.id.trim() ? item.id : null
    const name = typeof item?.name === 'string' && item.name.trim() ? item.name : `流程 ${index + 1}`
    const invalidOption = item?.kind === 'editable' ? invalidFlowOption(item.slots) : undefined
    let id = preferredId
    if (!id || ids.has(id)) {
      let suffix = index + 1
      while (reserved.has(`isolated-${suffix}`) || ids.has(`isolated-${suffix}`)) suffix++
      id = `isolated-${suffix}`
      ids.add(id)
      const issue = preferredId ? '流程编号重复' : '缺少流程编号'
      return isolated(raw, id, name, invalidOption ? issue + '。' + invalidOption : issue)
    }
    ids.add(id)
    if (item?.kind === 'isolated' && typeof item.rawJson === 'string' && typeof item.reason === 'string') {
      return { id, name, kind: 'isolated', rawJson: item.rawJson, reason: item.reason }
    }
    if (invalidOption) return isolated(raw, id, name, `流程「${name}」（${id}）${invalidOption}`)
    if (item?.kind !== 'editable' || !usableSlots(item.slots)) {
      return isolated(raw, id, name, '准备阶段或流程结构无效')
    }
    if (containsRetiredSkillData(ordinaryFlowSlots(item.slots))) return isolated(raw, id, name, '使用已退役的招式数据')
    if (item.blankRows != null && !usableBlankRows(item.blankRows, item.slots)) {
      return isolated(raw, id, name, '流程空白行格式无效')
    }
    return { id, name, kind: 'editable', slots: item.slots,
      ...(item.blankRows?.length ? { blankRows: item.blankRows } : {}) }
  })
  const editable = variants.filter(row => row.kind === 'editable')
  return { activeId: editable.find(row => row.id === value.activeId)?.id ?? null, variants }
}

/** 单套与多套使用同样的编排检查，隔离时保留原文。 */
export function normalizeSingleFlow(slots) {
  const variant = { id: 'initial', name: '流程 1', kind: 'editable', slots }
  const filled = slots == null ? [] : Array.isArray(slots)
    ? slots.map(slot => record(slot) ? { ...slot, prepared: slot.prepared ?? [], flow: slot.flow ?? [] } : slot)
    : slots
  const normalized = normalizeFlowVariantArchive({
    activeId: variant.id,
    variants: [{ ...variant, slots: filled }],
  })
  const initial = normalized.variants[0]
  if (initial?.kind === 'isolated') initial.rawJson = JSON.stringify(variant)
  return normalized
}

/** 只整理招式引用。准备项和事件的自身编号是原样匹配的，隔离原文不经过这里。 */
export function skillReferenceId(value) {
  return typeof value === 'string' ? value.trim() : ''
}

// 旧定义及组成员允许安全整数。普通事件与准备项自身的编号仍遵守字符串契约。
export function definitionId(value) {
  return Number.isSafeInteger(value) ? String(value) : skillReferenceId(value)
}

export const groupMemberSkillId = definitionId

export function groupMemberCount(value) {
  const count = Number(value)
  return Number.isFinite(count) ? Math.max(0, count) : 0
}

export function normalizeSchemeDefinitions(pack) {
  const normalizeId = item => {
    const id = definitionId(item?.id)
    return id && item.id !== id ? { ...item, id } : item
  }
  return {
    customSkills: mapChanged(pack?.customSkills, row => {
      const skill = normalizeId(row)
      const owner = definitionId(skill.ownerGroupId)
      const source = definitionId(skill.clonedFromSkillId)
      if ((!owner || owner === skill.ownerGroupId) && (!source || source === skill.clonedFromSkillId)) return skill
      return { ...skill, ...(owner && { ownerGroupId: owner }), ...(source && { clonedFromSkillId: source }) }
    }),
    skillGroups: normalizeGroupSkillReferences(mapChanged(pack?.skillGroups, normalizeId)),
  }
}

function mappedId(value, map) {
  const id = skillReferenceId(value)
  return id && map && Object.hasOwn(map, id) ? map[id] : id
}

function normalizeReference(row, maps) {
  if (!record(row) || typeof row.skillId !== 'string') return row
  const skillId = mappedId(row.skillId, row.skillSource === 'preset' ? undefined : maps?.skillIdMap)
  return skillId === row.skillId ? row : { ...row, skillId }
}

function mapChanged(rows, transform) {
  if (!Array.isArray(rows)) return rows
  let next = rows
  rows.forEach((row, index) => {
    const item = transform(row)
    if (item === row) return
    if (next === rows) next = rows.slice()
    next[index] = item
  })
  return next
}

export function normalizeGroupSkillReferences(groups) {
  return mapChanged(groups, group => {
    const members = mapChanged(group?.members, member => {
      const skillId = groupMemberSkillId(member?.skillId)
      return skillId && skillId !== member.skillId ? { ...member, skillId } : member
    })
    return members === group?.members ? group : { ...group, members }
  })
}

export function normalizeSlotSkillReferences(slots, maps) {
  return mapChanged(slots, slot => {
    const prepared = mapChanged(slot?.prepared, item =>
      isLegacyGroupPreparation(item) || item?.unboundReason ? item : normalizeReference(item, maps))
    return prepared === slot?.prepared ? slot : { ...slot, prepared }
  })
}

/** 未调用的旧准备资料只随原档保存，不能充当运行依赖或加入编排。 */
export function ordinaryFlowSlots(slots) {
  return mapChanged(slots, slot => Array.isArray(slot?.prepared) && slot.prepared.some(isLegacyGroupPreparation)
    ? { ...slot, prepared: slot.prepared.filter(item => !isLegacyGroupPreparation(item)) } : slot)
}

function* referenceSlots(entry) {
  const variants = entry?.flowVariants === undefined
    ? (invalidFlowOption(entry?.slots) ? [] : [{ kind: 'editable', slots: array(entry?.slots) }])
    : normalizeFlowVariantArchive(entry.flowVariants).variants
  for (const variant of variants) {
    if (variant.kind !== 'editable') continue
    const name = [entry?.name, variant.name].filter(Boolean).join(' / ')
    for (const [index, slot] of ordinaryFlowSlots(variant.slots).entries()) {
      yield { slot, location: `${name} 槽${index + 1}`.trim() }
    }
  }
}

/** 预设源只从预设库取。记录目录供管理与追溯，可用目录供出招。 */
export function buildSkillDirectory(presets, customs, blocked = new Set()) {
  const sources = new Map(presets.map(skill => [skill.id, skill]))
  const conflicts = new Set(blocked)
  const seen = new Set()
  for (const { id } of [...presets, ...customs]) {
    if (seen.has(id)) conflicts.add(id)
    seen.add(id)
  }
  const records = new Map()
  const available = new Map()
  const relation = new Map()
  const issues = new Map()
  for (const skill of [...presets, ...customs]) {
    const id = skill.id
    if (conflicts.has(id)) {
      if (!records.has(id)) records.set(id, skill)
      issues.set(id, '来源冲突或归属不明')
      available.delete(id)
      continue
    }
    records.set(id, skill)
    if (skill.ownerGroupId != null && skill.ownerGroupId !== '') {
      issues.set(id, '组私有招式不能用于普通出招')
      continue
    }
    const source = sources.get(skill.clonedFromSkillId)
    const eligible = source && !conflicts.has(source.id) && isSkillCloneSource(source)
    if (skill.cloneRelationMode === 'follow') {
      if (!eligible) {
        issues.set(id, '缺少可用的源招式 ' + (skill.clonedFromSkillId || '（空）'))
        relation.set(id, 'missing')
        continue
      }
      const current = inheritSkillDefinition(source, skill)
      records.set(id, current)
      available.set(id, current)
      relation.set(id, 'following')
    } else {
      if (skill.cloneRelationMode === 'snapshot') {
        relation.set(id, !eligible ? 'missing' : source.definitionRevision === skill.cloneSourceRevision ? 'current' : 'changed')
      }
      available.set(id, skill)
    }
  }
  function lookup(id) {
    const unavailableReason = issues.get(id)
    return unavailableReason ? { unavailableReason } : available.get(id) ?? null
  }
  return { records, available, relation, issues, lookup }
}

export function resolvePreparedReference(item, findSkill, agentId = '') {
  const id = skillReferenceId(item?.skillId)
  const missing = reason => ({ reason, skill: null, id })
  if (!item) return missing('不存在')
  if (isLegacyGroupPreparation(item)) return missing('旧组不能直接出招，请自行重建')
  if (!id) return missing('缺少招式编号')
  if (item.unboundReason != null) return missing('未绑定，请重新选择招式：' + (item.unboundReason || id))
  if (!['custom','preset'].includes(item.skillSource)) return missing('来源非法 ' + String(item.skillSource))
  const skill = findSkill(id)
  if (!skill) return missing('缺少可用招式 ' + id)
  if (skill.unavailableReason) return missing(skill.unavailableReason)
  if (skill.id !== id || skill.source !== item.skillSource)
    return missing('来源冲突，需要' + (item.skillSource === 'custom' ? '自建' : '预设') + '招式 ' + id)
  if (skill.ownerGroupId) return missing('私有招式不能用于普通出招 ' + id)
  if (skill.agentId && agentId && skill.agentId !== agentId)
    return missing('专属招式属于 ' + skill.agentId + '，不能用于 ' + agentId)
  if (!isSkillDamageType(skill.damageType)) return { ...missing('伤害类型无效 ' + skill.name + ' ' + id + '（' + String(skill.damageType) + '）'), invalidType: true }
  return { skill, id, reason: '' }
}

export function eventParticipants(row, prepared, owner) {
  const read = key => [row[key], prepared[key]].find(value => typeof value === 'string' && value.trim())?.trim() || owner
  return { anomalyPowerAgentId: read('anomalyPowerAgentId'), triggerAgentId: read('triggerAgentId') }
}

function eventReferenceIssue(row, ref, owner, teamSlots) {
  if (hasLegacyMemberOverrides(row)) return '不支持旧成员覆盖'
  if (!ref) return '不存在'
  if (ref.reason) return ref.reason
  if (!owner) return '缺少角色'
  if (row.count === 0 || resolveSkillDamageFormula(ref.skill.damageType).damageKind !== 'anomaly') return ''
  const { anomalyPowerAgentId, triggerAgentId } = eventParticipants(row, ref.item, owner)
  if (!teamSlots.some(slot => slot?.agentId === anomalyPowerAgentId)) return '异常强度提供者 ' + anomalyPowerAgentId + ' 不在当前队伍'
  if (!teamSlots.some(slot => slot?.agentId === triggerAgentId)) return '异常类触发者 ' + triggerAgentId + ' 不在当前队伍'
  return ''
}

/** 准备、计伤和存档共用的引用判断。保留原行位置，不把备用项提升为必需依赖。 */
export function inspectFlowReferences(slots, teamSlots, findSkill, label = '') {
  const issues = []
  const required = []
  const spare = []
  const invalid = invalidFlowOption(slots)
  if (invalid) issues.push(invalid)
  for (const [slotIndex,slot] of array(slots).entries()) {
    const byId = new Map()
    const owner = teamSlots?.[slotIndex]?.agentId
    const used = new Set()
    const position = (label + ' 槽位 ' + (slotIndex + 1)).trim()
    for (const item of array(slot?.prepared)) {
      if (!item?.id || byId.has(item.id)) issues.push(position + ' 准备项编号重复或无效 ' + String(item?.id))
      const ref = resolvePreparedReference(item, findSkill, owner)
      byId.set(item?.id, { ...ref, item, slotIndex })
    }
    for (const [rowIndex,row] of array(slot?.flow).entries()) {
      const ref = byId.get(row?.preparedId)
      used.add(row?.preparedId)
      const reason = eventReferenceIssue(row, ref, owner, teamSlots)
      const where = position + ' 行' + (rowIndex + 1) + '「' + referenceLabel(row?.id) + '」 准备项「' +
        referenceLabel(row?.preparedId) + '」' + (ref?.id ? ' 招式 ' + ref.id + '（' + String(ref.item.skillSource) + '）' : '')
      if (reason) issues.push(where + ' ' + reason)
      required.push({ ...ref, slotIndex, row, rowIndex, where, reason })
    }
    for (const [key,ref] of byId) if (!used.has(key)) spare.push({ ...ref, where: position + ' 准备项「' + key + '」' })
  }
  return { required, spare, issues, reason: issues.join('；') }
}

export function inspectSchemeFlows(entry, directory) {
  const single = entry.flowVariants === undefined
  const archive = single ? normalizeSingleFlow(entry.slots) : normalizeFlowVariantArchive(entry.flowVariants)
  const reports = []
  const notices = []
  const variants = archive.variants.map((variant, index) => {
    if (variant.kind === 'isolated') {
      reports.push({ id: variant.id, reason: [entry.name,variant.name,variant.reason || '已隔离，请核对原文'].filter(Boolean).join(' / '), required: [], spare: [] })
      return variant
    }
    const label = [entry.name, variant.name].filter(Boolean).join(' / ')
    const report = inspectFlowReferences(variant.slots, entry.teamSlots, directory.lookup, label)
    reports.push({ id: variant.id, ...report })
    if (report.reason) {
      const raw = single ? { ...variant, slots: entry.slots } : entry.flowVariants.variants[index]
      return isolated(raw, variant.id, variant.name, report.reason)
    }
    const unavailable = new Map()
    for (const ref of report.spare) if (ref.reason) {
      notices.push(ref.where + ' ' + ref.reason)
      if (!ref.item.unboundReason) unavailable.set(ref.item, ref.reason)
    }
    if (!unavailable.size) return variant
    return { ...variant, slots: variant.slots.map(slot => ({...slot, prepared: slot.prepared.map(item =>
      unavailable.has(item) ? {...item,unboundReason:unavailable.get(item)} : item) })) }
  })
  const healthy = variants.filter(row => row.kind === 'editable')
  const activeId = healthy.find(row => row.id === archive.activeId)?.id ?? null
  const { slots, flowVariants, ...config } = entry
  const projected = single && healthy.length
    ? (slots === undefined ? config : { ...config, slots: healthy[0].slots })
    : { ...config, flowVariants: {activeId, variants} }
  const reason = reports.filter(row => row.reason).map(row => row.reason).join('；')
  const privateTargets = []
  for (const gain of array(entry.panelState?.extraGains)) {
    for (const effect of array(gain?.effects)) for (const target of array(effect?.skillTargets)) {
      const id = target?.kind === 'skill' && skillReferenceId(target.skillId)
      const owner = id && directory.records.get(id)?.ownerGroupId
      if (owner) privateTargets.push('私有招式 ' + id + ' 属于组 ' + owner + '，不能独立用于增益')
    }
  }
  const blockingReason = privateTargets.join('；') || (activeId ? '' : reason || '当前流程编号无效，请先选择可用流程')
  // 草稿保留仍可修正的引用。对外交换时才把缺少必需依赖的套隔离。
  const editableArchive = { ...archive, variants: variants.map((variant, i) =>
    variant.kind === 'isolated' ? archive.variants[i] : variant) }
  return { reports, notices, healthy, entry: projected, editableArchive, activeId, reason, blockingReason }
}

/** 目录查询和打包需要实际存在的备用定义，但不允许用同号定义解除未绑定状态。 */
export function collectSchemeRefs(schemes) {
  const skillIds = new Set()
  const customSkillIds = new Set()
  const presetSkillIds = new Set()
  for (const entry of Object.values(schemes ?? {})) {
    for (const { slot } of referenceSlots(entry)) {
      for (const item of array(slot?.prepared)) {
        const id = skillReferenceId(item?.skillId)
        if (!id || item.unboundReason) continue
        skillIds.add(id)
        if (item.skillSource === 'custom') customSkillIds.add(id)
        if (item.skillSource === 'preset') presetSkillIds.add(id)
      }
    }
    for (const gain of array(entry?.panelState?.extraGains)) {
      for (const effect of array(gain?.effects)) {
        for (const target of array(effect?.skillTargets)) {
          if (target?.kind === 'skill' && skillReferenceId(target.skillId)) skillIds.add(skillReferenceId(target.skillId))
        }
      }
    }
  }
  return { skillIds, customSkillIds, presetSkillIds }
}

export function referencedSchemeDependencies(pack, entry) {
  const refs = collectSchemeRefs([entry])
  const customSkills = array(pack?.customSkills).filter(skill =>
    !skill.ownerGroupId && refs.skillIds.has(skill.id) && !refs.presetSkillIds.has(skill.id))
  return { customSkills, skillGroups: [] }
}
