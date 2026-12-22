import { containsRetiredSkillData } from './skillTargets.js'
import { AGENT_ELEMENTS } from './agentElements.js'

const record = (value) =>
  value != null && typeof value === 'object' && !Array.isArray(value)
const stringFields = (value, fields) =>
  fields.every(key => value[key] == null || typeof value[key] === 'string')
const list = (value, check) =>
  value == null || (Array.isArray(value) && value.every(item => record(item) && check(item)))

function usableBuffOverride(value) {
  if (value == null) return true
  if (!record(value)) return false
  return ['disabledBlockIds', 'disabledEffectIds'].every(key =>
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

/** 普通行和组内段使用同一合法值口径；不把非法值悄悄降级成继承。 */
export function invalidFlowOption(slots) {
  if (!Array.isArray(slots)) return undefined
  for (const [slotIndex, slot] of slots.entries()) {
    if (!record(slot) || !Array.isArray(slot.flow)) continue
    for (const [rowIndex, row] of slot.flow.entries()) {
      if (!record(row)) continue
      const position = `槽位 ${slotIndex + 1} 第 ${rowIndex + 1} 行`
      const option = invalidFlowRowOption(row)
      if (option) return `${position}的${option}无效`
      if (!Array.isArray(row.memberOverrides)) continue
      for (const member of row.memberOverrides) {
        if (!record(member)) continue
        const memberOption = invalidFlowRowOption(member)
        if (!memberOption) continue
        const identity = [member.memberKey, member.skillId].find(key => typeof key === 'string' && key.trim())
        return `${position}技能组招式${identity ? `（${identity}）` : ''}的${memberOption}无效`
      }
    }
  }
  return undefined
}

const agentKeys = ['anomalyPowerAgentId', 'triggerAgentId']
const validMember = (row) =>
  stringFields(row, ['memberKey', 'skillId', ...agentKeys])

/** 校验编辑器会直接使用的结构，缺失的招式引用仍是可以在编辑器里处理的。 */
function usableSlots(value) {
  return Array.isArray(value) && value.length <= 3 && value.every(slot =>
    record(slot) &&
    Array.isArray(slot.prepared) &&
    Array.isArray(slot.flow) &&
    list(slot.prepared, row =>
      typeof row.id === 'string' && stringFields(row, ['skillId', 'skillGroupId', 'alias', 'skillSource', ...agentKeys])
      && usablePreparedExtraMods(row.extraMods) && list(row.memberAgents, validMember),
    ) &&
    list(slot.flow, row =>
      typeof row.id === 'string' && typeof row.preparedId === 'string' && finiteNumber(row.count) &&
      stringFields(row, ['ownerAgentId', ...agentKeys])
      && usableBuffOverride(row.buffOverrides)
      && list(row.memberOverrides, member => validMember(member)
        && (member.count == null || finiteNumber(member.count)) && usableBuffOverride(member.buffOverrides)),
    ) &&
    new Set(slot.prepared.map(row => row.id)).size === slot.prepared.length &&
    new Set(slot.flow.map(row => row.id)).size === slot.flow.length,
  ) && new Set(value.flatMap(slot => slot.flow.map((row) => row.id))).size
    === value.reduce((count, slot) => count + slot.flow.length, 0)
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
    let id = preferredId
    if (!id || ids.has(id)) {
      let suffix = index + 1
      while (reserved.has(`isolated-${suffix}`) || ids.has(`isolated-${suffix}`)) suffix++
      id = `isolated-${suffix}`
      ids.add(id)
      return isolated(raw, id, name, preferredId ? '流程编号重复' : '缺少流程编号')
    }
    ids.add(id)
    if (item?.kind === 'isolated' && typeof item.rawJson === 'string' && typeof item.reason === 'string') {
      return { id, name, kind: 'isolated', rawJson: item.rawJson, reason: item.reason }
    }
    const invalidOption = item?.kind === 'editable' ? invalidFlowOption(item.slots) : undefined
    if (invalidOption) return isolated(raw, id, name, invalidOption)
    if (item?.kind !== 'editable' || !usableSlots(item.slots)) {
      return isolated(raw, id, name, '准备阶段或流程结构无效')
    }
    if (containsRetiredSkillData(item.slots)) return isolated(raw, id, name, '使用已退役的招式数据')
    if (item.blankRows != null && !usableBlankRows(item.blankRows, item.slots)) {
      return isolated(raw, id, name, '流程空白行格式无效')
    }
    return { id, name, kind: 'editable', slots: item.slots,
      ...(item.blankRows?.length ? { blankRows: item.blankRows } : {}) }
  })
  const editable = variants.filter(row => row.kind === 'editable')
  return { activeId: editable.find(row => row.id === value.activeId)?.id ?? editable[0]?.id ?? null, variants }
}

/** 老存档允许略去空数组，仍按同一套编排规则校验；损坏时保留补齐前的原文。 */
export function normalizeLegacyFlowSlots(slots) {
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

export function skillGroupMemberKey(member) {
  return `${Number(member.order) || 0}:${skillReferenceId(member.skillId)}`
}

// 顺序由组定义提供。旧档没有键时按招式匹配，不能凭空指定第 0 段。
function memberReferenceKey(value, skillIdMap) {
  const key = skillReferenceId(value)
  const split = key.indexOf(':')
  const order = key.slice(0, split).trim()
  const skillId = mappedId(key.slice(split + 1), skillIdMap)
  if (split <= 0 || !order || !Number.isFinite(Number(order)) || !skillId) return key
  return skillGroupMemberKey({ order, skillId })
}

function normalizeReference(row, maps) {
  if (!record(row)) return row
  let result = row
  for (const key of ['skillId', 'skillGroupId']) {
    if (typeof row[key] !== 'string') continue
    const id = mappedId(row[key], key === 'skillId' ? maps?.skillIdMap : maps?.groupIdMap)
    if (id !== row[key]) result = { ...result, [key]: id }
  }
  if (typeof row.memberKey === 'string') {
    const memberKey = memberReferenceKey(row.memberKey, maps?.skillIdMap)
    if (memberKey !== row.memberKey) result = { ...result, memberKey }
  }
  return result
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

function withNormalizedMembers(row, key, maps, groupId) {
  let members = mapChanged(row?.[key], item => {
    if (key === 'members' && record(item) && Number.isSafeInteger(item.skillId)) {
      return { ...item, skillId: groupMemberSkillId(item.skillId) }
    }
    return normalizeReference(item, maps)
  })
  // 进入编辑器时才拿得到完整组定义。将旧的按招式配置展开到实际段，保留已有的逐段设置。
  if (groupId && maps?.findSkillGroup && Array.isArray(members) && members.some(m => m?.skillId && !m.memberKey)) {
    const definition = maps.findSkillGroup(groupId)?.members
    if (Array.isArray(definition)) {
      const taken = new Set(members.map(m => m?.memberKey).filter(Boolean))
      members = members.flatMap(item => {
        if (item?.memberKey || !item?.skillId) return [item]
        const matches = definition.filter(m => skillReferenceId(m.skillId) === item.skillId)
        if (!matches.length) return [item]
        return matches.flatMap(member => {
          const memberKey = skillGroupMemberKey(member)
          if (taken.has(memberKey)) return []
          taken.add(memberKey)
          return [{ ...item, memberKey }]
        })
      })
    }
  }
  return members === row?.[key] ? row : { ...row, [key]: members }
}

export function normalizeGroupSkillReferences(groups) {
  return mapChanged(groups, group => withNormalizedMembers(group, 'members'))
}

export function normalizeSlotSkillReferences(slots, maps) {
  return mapChanged(slots, slot => {
    const prepared = mapChanged(slot?.prepared, item => {
      const ref = normalizeReference(item, maps)
      return withNormalizedMembers(ref, 'memberAgents', maps, ref?.skillGroupId)
    })
    const flow = mapChanged(slot?.flow, row => {
      const groupId = maps?.findSkillGroup && row?.memberOverrides?.length && Array.isArray(prepared)
        ? prepared.find(item => item?.id === row.preparedId)?.skillGroupId : undefined
      return withNormalizedMembers(row, 'memberOverrides', maps, groupId)
    })
    return prepared === slot?.prepared && flow === slot?.flow ? slot : { ...slot, prepared, flow }
  })
}

const array = value => Array.isArray(value) ? value : []

/** 发布时保留可辨认的依赖供后续恢复，已隔离的原文不再解析。 */
function referenceSlots(entry) {
  return entry?.flowVariants === undefined ? array(entry?.slots)
    : array(entry.flowVariants?.variants).flatMap(row => row?.kind === 'editable' ? array(row.slots) : [])
}

/** 方案导出、共用发布和文件升级共用。旧档未标来源的引用也要尝试在个人定义中查找。 */
export function collectSchemeRefs(schemes, { includePresets = true } = {}) {
  const skillIds = new Set()
  const groupIds = new Set()
  function add(ids, value) {
    const id = skillReferenceId(value)
    if (id) ids.add(id)
  }
  for (const entry of Object.values(schemes)) {
    for (const slot of referenceSlots(entry)) {
      for (const item of array(slot?.prepared)) {
        if (includePresets || item?.skillSource !== 'preset') add(skillIds, item?.skillId)
        add(groupIds, item?.skillGroupId)
        for (const member of array(item?.memberAgents)) add(skillIds, member?.skillId)
      }
      for (const row of array(slot?.flow)) {
        for (const member of array(row?.memberOverrides)) add(skillIds, member?.skillId)
      }
    }
    for (const gain of array(entry?.panelState?.extraGains)) {
      for (const effect of array(gain?.effects)) {
        for (const target of array(effect?.skillTargets)) {
          if (target?.kind === 'skill') add(skillIds, target.skillId)
        }
      }
    }
  }
  return { skillIds, groupIds }
}

/** 个人库只取这一份内容实际引用的定义。技能组的成员也属于其依赖。 */
export function referencedSchemeDependencies(pack, entry) {
  const { skillIds, groupIds } = collectSchemeRefs({ entry }, { includePresets: false })
  const skillGroups = array(pack?.skillGroups).filter(group => groupIds.has(definitionId(group?.id)))
  for (const group of skillGroups) {
    for (const member of array(group.members)) {
      const id = groupMemberSkillId(member?.skillId)
      if (id) skillIds.add(id)
    }
  }
  const customSkills = array(pack?.customSkills).filter(skill => skillIds.has(definitionId(skill?.id)))
  return { customSkills, skillGroups }
}
