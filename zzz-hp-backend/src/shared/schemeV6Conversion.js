import { isSchemeRecord as record, nonempty as identifier, SCHEME_PACK_VERSION, schemePackFormatError, inspectSchemeDefinitions } from './schemeValidation.js'
import { bindEventOwner, reviewGainTargets, inspectFlowReferences, normalizeFlowVariantArchive, resolveSkillReference } from './skillFlowArchive.js'

const participants = ['anomalyPowerAgentId', 'triggerAgentId']
const oldPreparationKeys = new Set(['id', 'skillId', 'skillSource', 'alias', 'unboundReason',
  'skillGroupId', 'memberAgents', 'extraMods', ...participants])

function incompatiblePreparation(item) {
  if (item.skillGroupId != null && item.skillGroupId !== '') return '旧技能组 ' + item.skillGroupId
  if (item.memberAgents != null && (!Array.isArray(item.memberAgents) || item.memberAgents.length)) return '旧组成员配置'
  if (item.extraMods != null && (!record(item.extraMods) ||
      Object.values(item.extraMods).some(value => value != null && value !== 0))) return '无法等价转换 extraMods'
  const unknown = Object.keys(item).find(key => !oldPreparationKeys.has(key) && item[key] != null)
  if (unknown) return '未知准备字段 ' + unknown
  if (!identifier(item.skillId) || !['preset', 'custom'].includes(item.skillSource)) return '招式编号或来源无效'
  if (item.alias != null && typeof item.alias !== 'string') return '别名无效'
  return ''
}

function convertSlot(slot, position, owner) {
  if (!record(slot) || !Array.isArray(slot.flow) || !Array.isArray(slot.prepared)) throw new Error(position + ' 结构错误')
  const byId = new Map()
  for (const item of slot.prepared) {
    if (identifier(item?.id)) byId.set(item.id, byId.has(item.id) ? null : item)
  }
  const flow = slot.flow.map((row, index) => {
    const where = position + ' 第 ' + (index + 1) + ' 行「' + row?.id + '」准备项 ' + row?.preparedId
    const item = byId.get(row?.preparedId)
    if (!item) throw new Error(where + (item === null ? ' 编号重复' : ' 不存在'))
    const issue = incompatiblePreparation(item)
    if (issue || item.unboundReason != null) throw new Error(where + ' ' + (issue || '未绑定 ' + item.unboundReason))
    if (row.skillId != null || row.skillSource != null ||
        (row.memberOverrides != null && (!Array.isArray(row.memberOverrides) || row.memberOverrides.length))) {
      throw new Error(where + ' 混用新版招式或旧组成员覆盖')
    }
    const { preparedId, memberOverrides, ...event } = row
    for (const key of participants) {
      const values = [row[key], item[key]]
      if (values.some(value => value != null && typeof value !== 'string')) throw new Error(where + ' 角色编号无效')
      const specified = values.find(identifier)
      if (specified) event[key] = specified.trim()
      else delete event[key]
    }
    return bindEventOwner({ ...event, skillId: item.skillId.trim(), skillSource: item.skillSource }, owner)
  })
  return { flow }
}

function appendPreparation(list, item, where, notices, directory, owner) {
  if (!identifier(item?.id)) {
    notices.push(where + ' 编号无效，仅保留在原件')
    return
  }
  const issue = incompatiblePreparation(item)
  if (issue && !item.unboundReason) {
    notices.push(where + ' ' + issue + '，仅保留在原件')
    return
  }
  const skillId = typeof item.skillId === 'string' ? item.skillId.trim() : ''
  const { skillSource } = item
  const alias = typeof item.alias === 'string' ? item.alias : undefined
  const reason = item.unboundReason != null ? String(item.unboundReason) || '原件未绑定'
    : directory && resolveSkillReference(item, directory.lookup, owner).reason
  const previous = !reason && list.find(row => !row.unboundReason && row.skillId === skillId && row.skillSource === skillSource)
  if (previous) {
    if ((previous.alias || '') !== (alias || '')) notices.push(where + ' 别名冲突，保留首次出现的别名')
    return
  }
  if (reason) notices.push(where + ' 未绑定 ' + reason)
  let id = item.id
  for (let suffix = 2; list.some(row => row.id === id); suffix++) id = item.id + '-' + suffix
  list.push({ id, skillId, skillSource, ...(alias != null && { alias }), ...(reason && { unboundReason: reason }) })
}

/**
 * 只在明确的 v6 升级入口调用。每套解析成功后才可把备用项并入方案。
 * @param {object} entry
 * @param {{ notices?: string[], chooseFlow?: Function, directory?: ReturnType<typeof import('./skillFlowArchive.js').buildSkillDirectory> }} [options]
 */
export function convertV6Entry(entry, { notices = [], directory, chooseFlow } = {}) {
  if (!record(entry) || entry.preparation !== undefined ||
      (entry.slots !== undefined && entry.flowVariants !== undefined)) throw new Error('v6 方案结构冲突')
  const { slots, flowVariants, ...body } = entry
  if (directory && body.panelState) {
    const blockers = []
    body.panelState = reviewGainTargets(body.panelState, directory, notices, blockers)
    if (blockers.length) throw new Error(blockers.join('；'))
  }
  if (slots === undefined && flowVariants === undefined) return body
  const single = flowVariants === undefined
  const archive = single ? { activeId: 'initial', variants: [{ id: 'initial', kind: 'editable', name: '流程 1', slots }] } : flowVariants
  if (!Array.isArray(archive?.variants) || !archive.variants.length) throw new Error('v6 流程列表无效')
  const preparation = []
  const variants = archive.variants.map(raw => {
    if (raw?.kind !== 'editable') return raw
    const label = [entry.name || entry.id || '草稿', raw.name, raw.id].join(' / ')
    try {
      if (!Array.isArray(raw.slots)) throw new Error('槽位列表无效')
      const converted = raw.slots.map((slot, i) => convertSlot(single && record(slot)
        ? { prepared: slot.prepared ?? [], flow: slot.flow ?? [] } : slot, '槽位 ' + (i + 1), entry.teamSlots?.[i]?.agentId))
      const candidate = { ...raw, slots: converted }
      const checked = normalizeFlowVariantArchive({ activeId: raw.id, variants: [candidate] }).variants[0]
      if (checked.kind === 'isolated') throw new Error(checked.reason)
      if (directory) {
        const report = inspectFlowReferences(converted, entry.teamSlots, directory.lookup)
        if (report.reason) throw new Error(report.reason)
      }
      return candidate
    } catch (error) {
      return { id: raw.id, name: raw.name, kind: 'isolated', rawJson: JSON.stringify(raw), reason: label + ' ' + error.message }
    }
  })
  const normalized = normalizeFlowVariantArchive({ activeId: archive.activeId, variants })
  normalized.variants.forEach((variant, index) => {
    const raw = archive.variants[index]
    const label = [entry.name || entry.id || '草稿', variant.name].join(' / ')
    if (variant.kind === 'isolated') {
      if (raw?.kind !== 'isolated') variant.rawJson = JSON.stringify(raw)
      notices.push(label + ' 已隔离 ' + variant.reason)
      return
    }
    raw.slots.forEach((slot, i) => {
      while (preparation.length <= i) preparation.push([])
      const seen = new Set()
      for (const item of slot.prepared ?? []) {
        if (identifier(item?.id) && seen.has(item.id)) notices.push(label + ' 槽位 ' + (i + 1) + ' 备用项编号重复 ' + item.id + '，请核对原件')
        seen.add(item?.id)
        appendPreparation(preparation[i], item, label + ' 槽位 ' + (i + 1) + ' 准备项 ' + item?.id,
          notices, directory, entry.teamSlots?.[i]?.agentId)
      }
    })
  })
  if (!normalized.activeId && chooseFlow) {
    const options = normalized.variants.filter(v => v.kind === 'editable').map(({ id, name }) => ({ id, name }))
    if (options.length) {
      const selected = chooseFlow({ name: entry.name || entry.id || '草稿', options })
      if (!options.some(option => option.id === selected)) throw new Error('尚未选择可用流程')
      normalized.activeId = selected
      notices.push((entry.name || '草稿') + ' 已选择流程 ' + selected)
    }
  }
  return single && normalized.activeId
    ? { ...body, preparation, slots: normalized.variants[0].slots }
    : { ...body, preparation, flowVariants: normalized }
}

export function convertV6SchemePack(pack, options = {}) {
  if (pack?.version !== 6 || !record(pack.schemes)) throw new Error('请提供明确标注版本 6 的方案包')
  const next = { ...pack, version: SCHEME_PACK_VERSION, schemes: {} }
  const definitions = inspectSchemeDefinitions(next)
  const issue = schemePackFormatError(next) || definitions.issue || definitions.skillConflict
  if (issue) throw new Error(issue)
  next.schemes = Object.fromEntries(Object.entries(pack.schemes).map(([key, entry]) => {
    try { return [key, convertV6Entry(entry, options)] }
    catch (error) {
      if (error.constructor !== Error) throw error
      throw new Error('方案 ' + key + ' ' + error.message, { cause: error })
    }
  }))
  return next
}
