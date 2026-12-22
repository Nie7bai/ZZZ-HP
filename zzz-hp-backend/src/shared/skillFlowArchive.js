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
      typeof row.preparedId === 'string' && finiteNumber(row.count) &&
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
      isLegacyGroupPreparation(item) ? item : normalizeReference(item, maps))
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

/** 方案导出、共用发布和文件升级共用。旧档未标来源的引用也要尝试在个人定义中查找。 */
export function collectSchemeRefs(schemes, { includePresets = true, usedOnly = false } = {}) {
  const skillIds = new Set()
  const customSkillIds = new Set()
  const presetSkillIds = new Set()
  const usedSkills = new Map()
  const missingPreparations = []
  function add(ids, value) {
    const id = skillReferenceId(value)
    if (id) ids.add(id)
  }
  for (const entry of Object.values(schemes ?? {})) {
    for (const { slot, location } of referenceSlots(entry)) {
      const prepared = new Map(array(slot?.prepared).map(item => [item?.id, item]))
      const active = usedOnly ? new Set() : null
      for (const [line, row] of array(slot?.flow).entries()) {
        active?.add(row?.preparedId)
        const source = prepared.get(row?.preparedId)
        const id = skillReferenceId(source?.skillId)
        if (!id) {
          missingPreparations.push({ field: 'preparedId', id: row?.preparedId,
            reason: `${location} 行${line + 1} 准备项「${referenceLabel(row?.preparedId)}」${source ? '缺少招式编号' : '不存在'}` })
        } else if (!usedSkills.has(id)) {
          usedSkills.set(id, `${location} 行${line + 1}`)
        }
      }
      for (const item of array(slot?.prepared)) {
        if (active && !active.has(item?.id)) continue
        if (includePresets || item?.skillSource !== 'preset') add(skillIds, item?.skillId)
        if (item?.skillSource === 'custom') add(customSkillIds, item.skillId)
        if (item?.skillSource === 'preset') add(presetSkillIds, item.skillId)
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
  return { skillIds, customSkillIds, presetSkillIds, usedSkills, missingPreparations }
}

/** 先按原编号检查明确的来源，再允许对自建招式改号。未标来源的旧引用保留原语义。 */
export function skillReferenceSourceConflicts(refs, customSkills, presetIds = new Set(), { requireAvailable = false, requirePrepared = requireAvailable } = {}) {
  const conflicts = requirePrepared ? [...refs.missingPreparations] : []
  const customIds = new Set(customSkills.map(skill => definitionId(skill.id)))
  for (const id of refs.presetSkillIds) {
    if (customIds.has(id) || refs.customSkillIds.has(id)) {
      conflicts.push({ field: 'preset', id, reason: `招式 ${id} 来源冲突，不能用同号自建招式代替预设招式` })
    }
  }
  for (const id of refs.customSkillIds) {
    if (presetIds.has(id)) {
      conflicts.push({ field: 'customSkills', id, reason: `招式 ${id} 来源冲突，不能用同号预设招式代替自建招式` })
    }
  }
  if (requireAvailable) {
    for (const [id, location] of refs.usedSkills) {
      if (!customIds.has(id) && !presetIds.has(id)) {
        conflicts.push({ field: 'skillId', id, reason: `${location} 招式 ${id} 缺少定义，请核对原文件` })
      }
    }
  }
  return conflicts
}

/** 公开依赖只含普通准备项和额外增益目标。旧组和成员由只读追溯入口收集。 */
export function referencedSchemeDependencies(pack, entry, presets) {
  const refs = collectSchemeRefs({ entry }, { includePresets: false })
  const supplied = array(pack?.customSkills)
  const active = presets ? refs : collectSchemeRefs([entry], { usedOnly: true })
  const [conflict] = skillReferenceSourceConflicts(active, supplied, presets?.skills, { requireAvailable: !!presets, requirePrepared: true })
  if (conflict) throw new Error(conflict.reason)
  const customSkills = supplied.filter(skill => refs.skillIds.has(definitionId(skill?.id)))
  return { customSkills, skillGroups: [] }
}
