import { CalculatorInputError } from './calculatorInputError.js'
import { inspectLocalScheme, requireUsableFlows, schemeEnvelopeIssue, legacySchemeStructureIssue } from './schemeValidation.js'
import { definitionId } from './personalSkill.js'
import { flowRowPosition } from './skillFlowArchive.js'

export function v7SkillDirectoryIssue({ customSkills, skillGroups }) {
  return Array.isArray(customSkills) && Array.isArray(skillGroups) ? '' : '旧招式目录格式错误'
}

/** 共享库只用于识别不可安全升级的引用，不向方案分配定义。
 * @param {any} input
 * @param {{presetSkills?: any[]}} [options]
 */
export function convertV7SchemePack(input, { presetSkills = [] } = {}) {
  if (input?.version !== 7) throw new CalculatorInputError('需要版本 7 的方案文件')
  const { customSkills = [], skillGroups = [], ...body } = input
  const issue = schemeEnvelopeIssue(body) || v7SkillDirectoryIssue({ customSkills, skillGroups })
  if (issue) throw new CalculatorInputError(issue)
  const legacyIds = new Set(customSkills.map(skill => definitionId(skill?.id)).filter(Boolean))
  const notices = []
  const rejected = []
  const schemes = Object.create(null)
  function convertSavedEntry(raw, path) {
    const entry = structuredClone(raw)
    entry.customSkills = []
    const flows = Array.isArray(entry.flowVariants?.variants) ? entry.flowVariants.variants : [entry]
    for (const [flowIndex, flow] of flows.entries()) {
      if (flow?.kind === 'isolated' || !Array.isArray(flow?.slots)) continue
      for (const [slotIndex, slot] of flow.slots.entries()) {
        if (!Array.isArray(slot?.flow)) continue
        for (const [rowIndex, row] of slot.flow.entries()) {
          if (row?.skillSource === 'custom') {
            const id = definitionId(row.skillId) || '（编号无效）'
            const flowLabel = flows.length > 1 ? '流程 ' + (flowIndex + 1) + ' ' : ''
            throw new CalculatorInputError(flowLabel + flowRowPosition(slotIndex, rowIndex) + ' 出招依赖旧自建招式 ' + id + '，请自行重建')
          }
        }
      }
    }
    const report = inspectLocalScheme(entry, presetSkills, { legacyCustomIds: legacyIds })
    requireUsableFlows(report, entry)
    for (const notice of report.notices) notices.push(path + ' ' + notice)
    return report.entry
  }
  for (const [key, entry] of Object.entries(body.schemes)) {
    try {
      const error = legacySchemeStructureIssue(entry, 7)
      if (error) throw new CalculatorInputError(error)
      schemes[key] = convertSavedEntry(entry, key)
    } catch (error) {
      if (!(error instanceof CalculatorInputError)) throw error
      const reason = error.message
      rejected.push({ key, reason, entry })
      notices.push(key + ' 保留原件待处理 ' + reason)
    }
  }
  const unassigned = customSkills
  if (unassigned.length || skillGroups.length) notices.push('仅留档的招式 ' + unassigned.length + '，历史组 ' + skillGroups.length)
  const pack = { ...body, version:8, schemes }
  if (pack.currentId && !schemes[pack.currentId]) pack.currentId = null
  return { pack, unassigned, skillGroups, notices, rejected }
}
