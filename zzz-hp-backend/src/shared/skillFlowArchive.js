import { CalculatorInputError } from './calculatorInputError.js'
import { isSkillCloneSource, inheritSkillDefinition, isSkillDamageType, resolveSkillDamageFormula } from './skillDefinition.js'
import { definitionId, skillReferenceId } from './personalSkill.js'
import { containsRetiredSkillData, normalizeNewBuffSkillTarget } from './skillTargets.js'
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

function hasRetiredFlowFields(row) {
  return 'preparedId' in row || 'extraMods' in row || 'skillGroupId' in row || 'memberOverrides' in row
}

function referenceLabel(value) {
  if (Number.isSafeInteger(value)) return String(value)
  if (typeof value !== 'string' || !value.trim()) return '编号缺失或无效'
  // 定位与原因可能各带一次编号，避免长编号挤掉中间的具体错误。
  return value.length <= 80 ? value : (value.slice(0, 48) + '…' + value.slice(-24)).toWellFormed()
}

function skillSourceLabel(value) {
  return value !== null && typeof value === 'object' ? '来源格式无效' : String(value)
}

/** 流程与历史片段都按原值配对，只用 trim 判断编号是否全为空白。 */
export function readFlowRowId(value) {
  return typeof value === 'string' && value.trim() ? value : null
}

export function flowRowPosition(slotIndex, rowIndex) {
  return `槽位 ${slotIndex + 1} 第 ${rowIndex + 1} 行`
}

/** 先以原始准备项和行识别退役引用，保留同一流程已有的逐项错误提示。 */
export function invalidFlowOption(slots) {
  if (!Array.isArray(slots)) return undefined
  const retired = []
  const rowPositions = new Map()
  let issue
  for (const [slotIndex, slot] of slots.entries()) {
    if (!record(slot) || !Array.isArray(slot.flow)) continue
    for (const [rowIndex, row] of slot.flow.entries()) {
      if (!record(row)) continue
      const rowId = readFlowRowId(row.id)
      if (rowId === null) {
        issue ??= flowRowPosition(slotIndex, rowIndex) + '的行号为空或无效，请导出原文核对'
      } else if (rowPositions.has(rowId)) {
        const first = rowPositions.get(rowId)
        issue ??= flowRowPosition(slotIndex, rowIndex) + '的行号「' + rowId + '」与' +
          flowRowPosition(first.slotIndex, first.rowIndex) + '重复，请导出原文核对'
      } else rowPositions.set(rowId, { slotIndex, rowIndex })
      if (hasRetiredFlowFields(row)) {
        const legacy = array(slot.prepared).find(item => item?.id === row.preparedId)?.skillGroupId
        retired.push(flowRowPosition(slotIndex, rowIndex) + '（行 ' + referenceLabel(row.id) + '，准备项 ' + referenceLabel(row.preparedId)
          + (legacy ? '，旧组 ' + referenceLabel(legacy) : '') + '）')
      }
      if (!skillReferenceId(row.skillId) || !['custom','preset'].includes(row.skillSource)) {
        issue ??= flowRowPosition(slotIndex, rowIndex) + ' 行「' + referenceLabel(row.id) + '」 招式编号或来源非法 ' + referenceLabel(row.skillId) + ' / ' + skillSourceLabel(row.skillSource)
      }
      if (!Number.isSafeInteger(row.count) || row.count < 0) {
        issue ??= flowRowPosition(slotIndex, rowIndex) + '（行 ' + referenceLabel(row.id) + '）的次数必须是非负整数'
      }
      if (row.editorGroupId !== undefined &&
          (typeof row.editorGroupId !== 'string' || !row.editorGroupId.trim())) {
        issue ??= flowRowPosition(slotIndex, rowIndex) + '（行 ' + referenceLabel(row.id) + '）的编排分组编号无效，请导出原文核对'
      }
      const option = invalidFlowRowOption(row)
      if (option) issue ??= `${flowRowPosition(slotIndex, rowIndex)}的${option}无效`
    }
  }
  if (retired.length) {
    return '新版无法直接使用旧准备引用或旧技能组，请导出流程原文并自行重建。' + retired.join('、') + (issue ? '。' + issue : '')
  }
  return issue
}

const agentKeys = ['anomalyPowerAgentId', 'triggerAgentId']
function usableSlots(value) {
  return Array.isArray(value) && value.length <= 3 && value.every(slot =>
    record(slot) && !('prepared' in slot) && Array.isArray(slot.flow) &&
    list(slot.flow, row => stringFields(row, ['skillId', 'skillSource', 'ownerAgentId', ...agentKeys])
      && usableBuffOverride(row.buffOverrides)))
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
  const reserved = new Set()
  const duplicates = new Set()
  for (const item of value.variants) {
    if (!record(item) || typeof item.id !== 'string') continue
    if (reserved.has(item.id)) duplicates.add(item.id)
    reserved.add(item.id)
  }
  const variants = value.variants.map((raw, index) => {
    const item = record(raw) ? raw : null
    const preferredId = typeof item?.id === 'string' && item.id.trim() ? item.id : null
    const name = typeof item?.name === 'string' && item.name.trim() ? item.name : `流程 ${index + 1}`
    const invalidOption = item?.kind === 'editable' ? invalidFlowOption(item.slots) : undefined
    let id = preferredId
    if (!id || duplicates.has(id)) {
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
    if (containsRetiredSkillData(item.slots)) return isolated(raw, id, name, '使用已退役的招式数据')
    if (item.blankRows != null && !usableBlankRows(item.blankRows, item.slots)) {
      return isolated(raw, id, name, '流程空白行格式无效')
    }
    return { id, name, kind: 'editable', slots: item.slots,
      ...(item.blankRows?.length ? { blankRows: item.blankRows } : {}) }
  })
  const editable = variants.filter(row => row.kind === 'editable')
  return { activeId: editable.find(row => row.id === value.activeId)?.id ?? null, variants }
}

/** 按原编号定位当前套，不能把隔离时生成的编号当作原选择。 */
export function activeFlowIssue(source, archive, details = '') {
  if (archive.activeId) return ''
  const originals = array(source?.variants)
  if (!originals.length) return archive.variants[0].reason
  const id = source.activeId
  const index = typeof id === 'string' && id.trim() ? originals.findIndex(row => row?.id === id) : -1
  const allIsolated = archive.variants.every(row => row.kind === 'isolated')
  if (index < 0) {
    if (!allIsolated) return '当前流程编号无效'
    const causes = details || archive.variants.map(row => row.name + ' ' + (row.reason || '已隔离')).join('；')
    return '当前流程编号无效，没有可用流程。' + causes
  }
  const flow = archive.variants[index]
  // 有效的原编号被重新分配，说明同号流程不唯一，不能将第一套的错误归给当前套。
  if (flow.id !== id) return '当前流程编号重复'
  return `当前流程「${flow.name}」已隔离` + (allIsolated ? '，没有可用流程' : '') + (flow.reason ? '。' + flow.reason : '')
}

/** 单套与多套使用同样的编排检查，隔离时保留原文。 */
export function normalizeSingleFlow(slots) {
  const variant = { id: 'initial', name: '流程 1', kind: 'editable', slots }
  const filled = slots == null ? [] : Array.isArray(slots)
    ? slots.map(slot => record(slot) ? { ...slot, flow: slot.flow ?? [] } : slot)
    : slots
  const normalized = normalizeFlowVariantArchive({
    activeId: variant.id,
    variants: [{ ...variant, slots: filled }],
  })
  const initial = normalized.variants[0]
  if (initial?.kind === 'isolated') initial.rawJson = JSON.stringify(variant)
  return normalized
}

export { definitionId, skillReferenceId }

export const groupMemberSkillId = definitionId

export function groupMemberCount(value) {
  const count = Number(value)
  return Number.isFinite(count) ? Math.max(0, count) : 0
}

function normalizeReference(row) {
  if (!record(row) || typeof row.skillId !== 'string') return row
  const skillId = skillReferenceId(row.skillId)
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

export function normalizeSlotSkillReferences(slots) {
  return mapChanged(slots, slot => {
    const flow = mapChanged(slot?.flow, normalizeReference)
    return flow === slot?.flow ? slot : { ...slot, flow }
  })
}

export function normalizePreparationReferences(preparation) {
  return mapChanged(preparation, items => mapChanged(items, normalizeReference))
}

export function schemeFlowArchive(entry) {
  return entry.flowVariants === undefined ? normalizeSingleFlow(entry.slots) : normalizeFlowVariantArchive(entry.flowVariants)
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
  return { records, available, relation, issues, conflicts, lookup, isPreset: id => sources.has(id) }
}

export function resolveSkillReference(item, findSkill, agentId = '') {
  const id = skillReferenceId(item?.skillId)
  const missing = reason => ({ reason, skill: null, id })
  if (!item) return missing('不存在')
  if (isLegacyGroupPreparation(item)) return missing('旧组不能直接出招，请自行重建')
  if (!id) return missing('缺少招式编号')
  if (item.unboundReason != null) {
    const reason = typeof item.unboundReason === 'string' && item.unboundReason ? item.unboundReason : id
    return missing('未绑定，请重新选择招式：' + reason)
  }
  if (!['custom','preset'].includes(item.skillSource)) return missing('来源非法 ' + skillSourceLabel(item.skillSource))
  const skill = findSkill(id)
  if (!skill) return missing('缺少可用招式 ' + referenceLabel(id))
  if (skill.unavailableReason) return missing(skill.unavailableReason)
  if (skill.id !== id || skill.source !== item.skillSource)
    return missing('来源冲突，需要' + (item.skillSource === 'custom' ? '自建' : '预设') + '招式 ' + referenceLabel(id))
  if (skill.ownerGroupId) return missing('私有招式不能用于普通出招 ' + referenceLabel(id))
  if (skill.agentId && agentId && skill.agentId !== agentId)
    return missing('专属招式属于 ' + skill.agentId + '，不能用于 ' + agentId)
  if (!isSkillDamageType(skill.damageType)) return { ...missing('伤害类型无效 ' + skill.name + ' ' + referenceLabel(id) + '（' + String(skill.damageType) + '）'), invalidType: true }
  return { skill, id, reason: '' }
}

export function bindEventOwner(row, owner) {
  return row.ownerAgentId || !owner ? row : { ...row, ownerAgentId: owner }
}

export function eventParticipants(row, owner) {
  const read = key => typeof row[key] === 'string' && row[key].trim() || owner
  return { anomalyPowerAgentId: read('anomalyPowerAgentId'), triggerAgentId: read('triggerAgentId') }
}

function eventReferenceIssue(row, ref, owner) {
  if (hasRetiredFlowFields(row)) return '不支持旧出招字段'
  if (!ref) return '不存在'
  if (ref.reason) return ref.reason
  if (!owner) return '缺少角色'
  if (row.ownerAgentId && row.ownerAgentId !== owner) return '出招角色 ' + row.ownerAgentId + ' 与当前槽位不符'
  return ''
}

function anomalyParticipantIssue(row, ref, owner, teamSlots) {
  if (row.count === 0 || resolveSkillDamageFormula(ref.skill.damageType).damageKind !== 'anomaly') return ''
  const { anomalyPowerAgentId, triggerAgentId } = eventParticipants(row, owner)
  if (!teamSlots.some(slot => slot?.agentId === anomalyPowerAgentId)) return '异常强度提供者 ' + anomalyPowerAgentId + ' 不在当前队伍'
  if (!teamSlots.some(slot => slot?.agentId === triggerAgentId)) return '异常类触发者 ' + triggerAgentId + ' 不在当前队伍'
  return ''
}

/** 准备、计伤和存档共用的引用判断。保留原行位置，不把备用项提升为必需依赖。 */
export function inspectFlowReferences(slots, teamSlots, findSkill, label = '') {
  const invalid = invalidFlowOption(slots)
  return collectFlowReferences(slots, teamSlots, findSkill, invalid ? [invalid] : [], label)
}

function collectFlowReferences(slots, teamSlots, findSkill, issues, label, variantName = '') {
  const required = []
  for (const [slotIndex,slot] of array(slots).entries()) {
    const owner = teamSlots?.[slotIndex]?.agentId
    for (const [rowIndex,row] of array(slot?.flow).entries()) {
      const ref = resolveSkillReference(row, findSkill, owner)
      const referenceIssue = eventReferenceIssue(row, ref, owner)
      const participantIssue = referenceIssue ? '' : anomalyParticipantIssue(row, ref, owner, teamSlots)
      const reason = referenceIssue || participantIssue
      let where = ''
      if (reason) {
        const name = [label, variantName].filter(Boolean).join(' / ')
        const position = (name + ' 槽位 ' + (slotIndex + 1)).trim()
        where = position + ' 行' + (rowIndex + 1) + '「' + referenceLabel(row?.id) + '」 招式 ' +
          referenceLabel(ref.id) + '（' + skillSourceLabel(row?.skillSource) + '）'
        issues.push(where + ' ' + reason)
      }
      required.push({ ...ref, slotIndex, row, rowIndex, where, reason, missingAnomalyParticipant: Boolean(participantIssue) })
    }
  }
  return { required, issues, reason: issues.join('；') }
}

export function inspectSchemeFlows(entry, directory, options = {}, archive = schemeFlowArchive(entry)) {
  const single = entry.flowVariants === undefined
  const reports = []
  const notices = []
  const variants = archive.variants.map((variant, index) => {
    if (variant.kind === 'isolated') {
      reports.push({ id: variant.id, reason: [entry.name,variant.name,variant.reason || '已隔离，请核对原文'].filter(Boolean).join(' / '), required: [] })
      return variant
    }
    // 可编辑套在解析流程结构时已检查行号、次数和编排，只需按本次目录核对引用。
    const report = collectFlowReferences(variant.slots, entry.teamSlots, directory.lookup, [], entry.name, variant.name)
    reports.push({ id: variant.id, ...report })
    if (report.reason) {
      const raw = single ? { ...variant, slots: entry.slots } : entry.flowVariants.variants[index]
      return isolated(raw, variant.id, variant.name, report.reason)
    }
    return variant
  })
  const preparation = entry.preparation?.map((items, index) => items.filter(item =>
    !resolveSkillReference(item, directory.lookup, entry.teamSlots?.[index]?.agentId).reason))
  const healthy = variants.filter(row => row.kind === 'editable')
  const activeId = healthy.find(row => row.id === archive.activeId)?.id ?? null
  const { slots, flowVariants, ...config } = entry
  if (preparation) config.preparation = preparation
  const projected = single && healthy.length
    ? (slots === undefined ? config : { ...config, slots: healthy[0].slots })
    : { ...config, flowVariants: {activeId, variants} }
  const reason = reports.filter(row => row.reason).map(row => row.reason).join('；')
  const targetNotices = []
  if (entry.panelState) projected.panelState = reviewGainTargets(entry.panelState, directory, targetNotices, options)
  notices.push(...targetNotices)
  const blockingReason = single ? reason : activeFlowIssue(flowVariants, { activeId, variants }, reason)
  // 草稿保留仍可修正的引用。对外交换时才把缺少必需依赖的套隔离。
  const editableArchive = { ...archive, variants: variants.map((variant, i) =>
    variant.kind === 'isolated' ? archive.variants[i] : variant) }
  return { reports, notices, targetNotices, healthy, entry: projected, editableArchive, activeId, reason, blockingReason }
}

function concreteTargets(effect) {
  return new Set([...array(effect?.skillTargets), ...array(effect?.effectTemplate?.spec?.conditions?.skillTargets)].filter(t => t?.kind === 'skill')
    .map(t => skillReferenceId(t.skillId)).filter(Boolean))
}

export function reservedSkillReferences(slots, gains) {
  const ids = new Set()
  for (const slot of slots) {
    for (const row of array(slot.flow)) ids.add(row.skillId)
  }
  for (const gain of array(gains)) {
    for (const effect of array(gain?.effects)) for (const id of concreteTargets(effect)) ids.add(id)
  }
  return ids
}

function boundTargetIds(effect) {
  return effect?.skillTargetsPendingReview === true
    ? new Set(array(effect.pendingCustomSkillRefs).map(ref => ref?.skillId).filter(Boolean))
    : concreteTargets(effect)
}

// 只接受效果本身或 effectTemplate.spec.conditions 上的限制。错层限制不能当作无限制。
function misplacedTarget(value) {
  return record(value) && ['skillTargets', 'skillTargetsPendingReview', 'pendingCustomSkillRefs']
    .some(key => value[key] !== undefined)
}

export function reviewGainTargets(panel, directory, notices, options = {}) {
  if (panel?.extraGains === undefined) return panel
  if (!Array.isArray(panel.extraGains)) throw new CalculatorInputError('额外增益列表无效')
  const extraGains = panel.extraGains.map((gain, gi) => {
    if (misplacedTarget(gain) || gain?.effectTemplate !== undefined || misplacedTarget(gain?.conditions)) {
      throw new CalculatorInputError('额外增益 ' + (gi + 1) + ' 招式限制必须写在效果内')
    }
    // 平铺旧条目保留到面板统一提示跳过，不把损坏的目标转换为全局。
    if (record(gain) && gain.effects === undefined && typeof gain.stat === 'string') return gain
    if (!record(gain) || !Array.isArray(gain.effects)) throw new CalculatorInputError('额外增益格式错误 ' + (gi + 1))
    if (gain.name != null && typeof gain.name === 'object') throw new CalculatorInputError('额外增益 ' + (gi + 1) + ' 名称格式无效')
    const effectLabel = id => '额外增益 ' + (gain.name || gi + 1) + ' 效果 ' + id
    const effects = gain.effects.map((effect, ei) => {
      if (effect?.id != null && typeof effect.id === 'object') {
        throw new CalculatorInputError(effectLabel(ei + 1) + ' 编号格式无效')
      }
      const fail = reason => { throw new CalculatorInputError(effectLabel(effect?.id || ei + 1) + ' ' + reason) }
      if (!record(effect)) fail('格式错误')
      const template = effect.effectTemplate
      if (template !== undefined && !record(template)) fail('模板格式错误')
      if (template?.spec !== undefined && !record(template.spec)) fail('模板规格格式错误')
      if ([effect.conditions, template, template?.conditions, template?.spec].some(misplacedTarget)) {
        fail('招式限制位置错误，请使用效果字段或模板规格中的条件')
      }
      const conditions = template?.spec?.conditions
      const prior = effect.pendingCustomSkillRefs
      if (options.legacyCustomIds && prior !== undefined) fail('增益含旧自建招式引用，请自行核对')
      const wasPending = effect.skillTargetsPendingReview === true || conditions?.skillTargetsPendingReview === true
      if (prior !== undefined && (!wasPending || !Array.isArray(prior))) fail('待补记录无效')
      if (effect.skillTargets === undefined && conditions === undefined && effect.skillTargetsPendingReview === undefined) return effect
      const confirmed = new Set()
      const ids = new Set()
      let missing = false
      function resolve(part) {
        if (part.skillTargetsPendingReview !== undefined && typeof part.skillTargetsPendingReview !== 'boolean') fail('待补标记无效')
        // 只有模板指定目标时，后续也会在效果副本上补写目标和待补证据。
        if (part.skillTargets === undefined) return { ...part }
        if (!Array.isArray(part.skillTargets)) fail('目标必须为数组')
        const skillTargets = part.skillTargets.map(raw => {
          const target = normalizeNewBuffSkillTarget(raw)
          if (!target) fail('招式目标无效')
          if (target.kind !== 'skill') return target
          const id = target.skillId
          ids.add(id)
          const known = directory?.available.has(id)
          const expected = directory?.isPreset(id) ? 'preset' : 'custom'
          let source = raw.skillSource
          if (options.legacyCustomIds) {
            if (source === 'custom' || (source === undefined && options.legacyCustomIds.has(id))) fail('增益涉及旧自建招式 ' + id + '，请自行重建')
            if (source === undefined) {
              if (!directory.isPreset(id)) fail('无法确认增益指定的招式 ' + id + '，请自行核对')
              source = 'preset'
            }
          }
          if (source === undefined && options.editing && known && !wasPending) source = expected
          if (source !== 'custom' && source !== 'preset') {
            if (source !== undefined || (!wasPending && !options.editing)) fail('缺少或无效的招式来源 ' + id)
            missing = true
            return target
          }
          if (source === 'preset' && (options.localIds?.has(id) || (known && expected === 'custom'))) fail('招式来源冲突 ' + id)
          // 目录未就绪的草稿仍须校验来源字段，只有存在性留到恢复时判断。
          if (!directory) return { ...target, skillSource:source }
          if (!known || expected !== source) missing = true
          else if (source === 'custom' && (!wasPending || prior?.some(r => r?.skillId === id))) confirmed.add(id)
          return { ...target, skillSource:source }
        })
        return { ...part, skillTargets }
      }
      const normalized = resolve(effect)
      if (conditions !== undefined) {
        if (!record(conditions)) fail('模板条件格式错误')
        const resolved = resolve(conditions)
        if (resolved.skillTargets !== undefined) {
          if (normalized.skillTargets !== undefined &&
              JSON.stringify(normalized.skillTargets) !== JSON.stringify(resolved.skillTargets)) fail('模板与效果的招式目标不一致')
          normalized.skillTargets = resolved.skillTargets
        }
        normalized.effectTemplate = { ...template, spec:{ ...template.spec, conditions:resolved } }
      }
      const seen = new Set()
      for (const ref of prior ?? []) {
        if (!ids.has(ref?.skillId) || seen.has(ref.skillId) || ref.skillSource !== 'custom' || 'fingerprint' in ref) fail('待补证据无效')
        seen.add(ref.skillId)
      }
      if (missing && !wasPending) notices.push(effectLabel(effect.id || ei + 1) + ' 招式不可用，已标记待补')
      if (missing || wasPending) {
        normalized.skillTargetsPendingReview = true
        delete normalized.pendingCustomSkillRefs
        if (confirmed.size) normalized.pendingCustomSkillRefs = [...confirmed].map(skillId => ({ skillId, skillSource:'custom' }))
      }
      return normalized
    })
    return { ...gain, effects }
  })
  return { ...panel, extraGains }
}

export function gainTargetSkillIds(gains, includePending = false) {
  const ids = new Set()
  for (const gain of array(gains)) {
    for (const effect of array(gain?.effects)) {
      if (!includePending && effect?.skillTargetsPendingReview === true) continue
      for (const id of boundTargetIds(effect)) ids.add(id)
    }
  }
  return ids
}

// 查询官方目录时也需要验证筛选项是否仍存在。查询范围不决定导出、发布或删除。
export function collectCatalogSkillIds(schemes) {
  const skillIds = new Set()
  for (const entry of Object.values(schemes ?? {})) {
    const variants = entry?.flowVariants === undefined
      ? (invalidFlowOption(entry?.slots) ? [] : [{ kind: 'editable', slots: array(entry?.slots) }])
      : normalizeFlowVariantArchive(entry.flowVariants).variants
    addCatalogSkillIds(skillIds, entry, variants)
  }
  return skillIds
}

export function addCatalogSkillIds(skillIds, entry, variants) {
  function collect(items) {
    for (const item of array(items)) {
      const id = skillReferenceId(item?.skillId)
      if (id && !item.unboundReason) skillIds.add(id)
    }
  }
  for (const items of array(entry?.preparation)) collect(items)
  for (const variant of variants) {
    if (variant.kind !== 'editable') continue
    for (const slot of variant.slots) collect(slot.flow)
  }
  // 待补证据可能来自损坏原件，目录查询只接收编号，原值仍交给 reviewGainTargets 校验。
  for (const value of gainTargetSkillIds(entry?.panelState?.extraGains, true)) {
    const id = skillReferenceId(value)
    if (id) skillIds.add(id)
  }
}
