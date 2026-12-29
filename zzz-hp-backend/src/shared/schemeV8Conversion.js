import { CalculatorInputError } from './calculatorInputError.js'
import {
  SCHEME_PACK_VERSION, teamSlotStructureIssue, inspectLocalScheme, isSchemeRecord, schemeEnvelopeIssue, legacySchemeStructureIssue,
  chooseAvailableUpgradeFlow,
} from './schemeValidation.js'

// 运行环境暂时不能转换编号时，调用方必须停止整批升级，不能把合法原件列为坏记录。
export class PresetIdConversionError extends DOMException {}

// 旧发布编号由旧表生成。升级后仍可识别同一来源，是否复用另由方案内容比较决定。
export async function upgradedPresetId(id, sourceVersion) {
  if (typeof id !== 'string' || !id.trim()) throw new CalculatorInputError('旧共用方案编号无效')
  const prefix = 'schv' + SCHEME_PACK_VERSION + '-'
  if (/^schv[78]-[a-zA-Z0-9_-]{1,52}$/.test(id)) return prefix + id
  // 服务端只提供 v7、v8 来源。更早的本机副本没有可对应的新发布记录。
  if (sourceVersion !== 7 && sourceVersion !== 8) return id
  if (!globalThis.crypto?.subtle) throw new PresetIdConversionError('旧共用方案编号需要在 HTTPS 或本机环境中升级', 'NotSupportedError')
  const bytes = new TextEncoder().encode('v' + sourceVersion + '/' + id)
  let digest
  try {
    digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  } catch {
    throw new PresetIdConversionError('旧共用方案编号转换失败，请稍后重试', 'OperationError')
  }
  return prefix + Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
}

function sourceTable(raw, name) {
  if (raw === undefined) return {}
  if (!isSchemeRecord(raw) || Object.values(raw).some(value => !isSchemeRecord(value))) {
    throw new CalculatorInputError(name + '格式无效')
  }
  return raw
}

function mergeLegacyField(sources, key, value) {
  if (value === undefined) return
  if (Object.hasOwn(sources, key)) throw new CalculatorInputError('重复的旧面板字段 ' + key)
  sources[key] = value
}

/** 原件先按旧版规则检查。离队记录只留在原件，不能分配给空槽或同名角色。 */
function convertEntry(raw, notices) {
  const issue = legacySchemeStructureIssue(raw, 8)
  if (issue) throw new CalculatorInputError(issue)

  const entry = structuredClone(raw)
  const panels = sourceTable(entry.slotPanels, '角色面板')
  const legacy = sourceTable(entry.anomalySlotPanels, '旧面板')
  const levels = sourceTable(entry.panelState.skillTalentLevelsByAgent, '技能等级')
  const unmatched = new Set([...Object.keys(panels), ...Object.keys(legacy), ...Object.keys(levels)])
  const legacyKind = entry.panelCalcMode === 'affix' ? 'affixDerived' : 'imported'
  for (const [index, slot] of entry.teamSlots.entries()) {
    if ('panelSources' in slot || 'skillTalentLevels' in slot) throw new CalculatorInputError('混用新旧槽位配置')
    const id = slot.agentId
    if (!id) continue
    unmatched.delete(id)
    const sources = Object.hasOwn(panels, id) ? panels[id] : { active: legacyKind }
    if (Object.hasOwn(legacy, id)) {
      if (!['panel', 'affix', 'optimal'].includes(entry.panelCalcMode)) {
        throw new CalculatorInputError('槽位 ' + (index + 1) + ' 旧面板来源无效，请核对原件')
      }
      mergeLegacyField(sources, legacyKind + 'Panel', legacy[id])
    }
    for (const key of ['affixCounts', 'affixDriveDiscMainStats']) {
      mergeLegacyField(sources, key, slot[key])
      delete slot[key]
    }
    if (Object.hasOwn(panels, id) || Object.keys(sources).length > 1) slot.panelSources = sources
    if (Object.hasOwn(levels, id)) slot.skillTalentLevels = levels[id]
  }
  delete entry.slotPanels
  delete entry.anomalySlotPanels
  delete entry.panelState.skillTalentLevelsByAgent
  const problem = teamSlotStructureIssue(entry)
  if (problem) throw new CalculatorInputError(problem)
  if (unmatched.size) notices.push('离队角色的配置仅保留在原件中 ' + [...unmatched].join('、'))
  return entry
}

/**
 * @param {any} input
 * @param {{presetSkills?: any[], chooseFlow?: Function, sourceVersion?: number}} [options]
 */
export async function convertV8SchemePack(input, { presetSkills = [], chooseFlow, sourceVersion = 8 } = {}) {
  if (input?.version !== 8) throw new CalculatorInputError('需要版本 8 的方案文件')
  const issue = schemeEnvelopeIssue(input)
  if (issue || 'customSkills' in input || 'skillGroups' in input || 'customGroups' in input) {
    throw new CalculatorInputError(issue || 'v8 方案包混入旧共享定义')
  }
  const notices = []
  const rejected = []
  const schemes = Object.create(null)
  for (const [key, raw] of Object.entries(input.schemes)) {
    try {
      const changes = []
      const entry = convertEntry(raw, changes)
      if (entry.origin === 'preset' && entry.sharedPresetId != null) {
        entry.sharedPresetId = await upgradedPresetId(entry.sharedPresetId, sourceVersion)
      }
      const report = inspectLocalScheme(entry, presetSkills)
      if (report.blockingReason) {
        const archive = report.entry.flowVariants
        if (!archive || !report.healthy.length || !chooseFlow) throw new CalculatorInputError(report.blockingReason)
        chooseAvailableUpgradeFlow(entry, archive, chooseFlow, changes)
      }
      schemes[key] = report.entry
      for (const change of [...changes, ...report.notices]) notices.push(key + ' ' + change)
    } catch (error) {
      if (!(error instanceof CalculatorInputError)) throw error
      const reason = error.message
      rejected.push({ key, reason, entry: raw })
      notices.push(key + ' 保留原件待处理 ' + reason)
    }
  }
  const pack = { ...input, version: SCHEME_PACK_VERSION, schemes }
  if (pack.currentId && !Object.hasOwn(schemes, pack.currentId)) pack.currentId = null
  return { pack, notices, rejected }
}
