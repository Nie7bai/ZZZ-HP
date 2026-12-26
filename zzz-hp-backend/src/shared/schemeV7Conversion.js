import { inspectLocalScheme, requireUsableFlows, schemeEnvelopeIssue, schemeStructureIssue, SCHEME_PACK_VERSION } from './schemeValidation.js'
import { definitionId } from './personalSkill.js'

/** 共享库只用于识别不可安全升级的引用，不向方案分配定义。
 * @param {any} input
 * @param {{presetSkills?: any[]}} [options]
 */
export function convertV7SchemePack(input, { presetSkills = [] } = {}) {
  if (input?.version !== 7) throw new Error('需要版本 7 的方案文件')
  const { customSkills = [], skillGroups = [], ...body } = input
  const issue = schemeEnvelopeIssue(body)
  if (issue || !Array.isArray(customSkills) || !Array.isArray(skillGroups)) throw new Error(issue || '旧招式目录格式错误')
  const legacyIds = new Set(customSkills.map(skill => definitionId(skill?.id)).filter(Boolean))
  const notices = []
  const rejected = []
  const schemes = Object.create(null)
  function convertSavedEntry(raw, path) {
    if ('customSkills' in raw || 'skillGroups' in raw) throw new Error('混用新旧定义')
    const entry = structuredClone(raw)
    entry.customSkills = []
    const flows = entry.flowVariants?.variants ?? [entry]
    for (const flow of flows) {
      if (flow.kind === 'isolated') continue
      for (const slot of flow.slots ?? []) {
        for (const row of slot.flow ?? []) {
          if (row.skillSource === 'custom') throw new Error('出招依赖旧自建招式 ' + row.skillId + '，请自行重建')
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
      const error = schemeStructureIssue(entry)
      if (error) throw new Error(error)
      schemes[key] = convertSavedEntry(entry, key)
    } catch (error) {
      const reason = String(error)
      rejected.push({ key, reason, entry })
      notices.push(key + ' 保留原件待处理 ' + reason)
    }
  }
  const unassigned = customSkills
  if (unassigned.length || skillGroups.length) notices.push('仅留档的招式 ' + unassigned.length + '，历史组 ' + skillGroups.length)
  const pack = { ...body, version:SCHEME_PACK_VERSION, schemes }
  if (pack.currentId && !schemes[pack.currentId]) pack.currentId = null
  return { pack, unassigned, skillGroups, notices, rejected }
}
