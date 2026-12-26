import { inspectLocalScheme, requireUsableFlows, schemeEnvelopeIssue, schemeStructureIssue, SCHEME_PACK_VERSION } from './schemeValidation.js'
import { collectSchemeRefs } from './skillFlowArchive.js'
import { skillDefinitionFingerprint } from './personalSkill.js'

/** 只在显式升级中读取 v7 共享定义和旧待补证据。 */
/**
 * @param {any} input
 * @param {{presetSkills?: any[], draft?: any}} [options]
 */
export function convertV7SchemePack(input, { presetSkills = [], draft = null } = {}) {
  if (input?.version !== 7) throw new Error('需要版本 7 的方案文件')
  const { customSkills = [], skillGroups = [], ...body } = input
  const issue = schemeEnvelopeIssue(body)
  if (issue || !Array.isArray(customSkills) || !Array.isArray(skillGroups)) throw new Error(issue || '旧招式目录格式错误')
  const presets = new Set(presetSkills.map(s => s.id))
  const assigned = new Set()
  const notices = []
  const rejected = []
  const schemes = Object.create(null)
  function allocate(raw, path) {
    if ('customSkills' in raw || 'skillGroups' in raw) throw new Error('混用新旧定义')
    const entry = structuredClone(raw)
    for (const gain of entry.panelState?.extraGains ?? []) {
      for (const effect of gain.effects ?? []) {
        const previous = effect.pendingCustomSkillRefs
        if (previous !== undefined) {
          if (!effect.skillTargetsPendingReview || !Array.isArray(previous)) throw new Error('待补记录无效')
          effect.pendingCustomSkillRefs = previous.flatMap(ref => {
            const matches = customSkills.filter(s => s?.id === ref?.skillId)
            if (matches.length !== 1 || skillDefinitionFingerprint(matches[0]) !== ref.fingerprint) return []
            return [{ skillId:ref.skillId, skillSource:'custom' }]
          })
        }
        const confirmed = new Set()
        const pending = effect.skillTargetsPendingReview || effect.effectTemplate?.spec?.conditions?.skillTargetsPendingReview
        for (const part of [effect, effect.effectTemplate?.spec?.conditions]) {
          if (!part || !Array.isArray(part.skillTargets)) continue
          for (const target of part.skillTargets) {
            if (target?.kind !== 'skill') continue
            const id = target.skillId.trim()
            if (target.skillSource !== undefined) {
              if (target.skillSource === 'custom' && !pending && customSkills.some(s => s?.id === id)) confirmed.add(id)
              continue
            }
            if (customSkills.some(s => s?.id === id)) {
              target.skillSource = 'custom'
              if (!pending) confirmed.add(id)
            }
            else if (presets.has(id) && !pending) target.skillSource = 'preset'
            else effect.skillTargetsPendingReview = true
          }
        }
        if (effect.skillTargetsPendingReview && confirmed.size) {
          effect.pendingCustomSkillRefs = [...confirmed].map(skillId => ({ skillId, skillSource:'custom' }))
        }
      }
    }
    const refs = collectSchemeRefs([entry], true)
    entry.customSkills = customSkills.filter(s => s && refs.skillIds.has(s.id))
    const report = inspectLocalScheme(entry, presetSkills)
    requireUsableFlows(report, entry)
    for (const s of entry.customSkills) assigned.add(s)
    for (const notice of report.notices) notices.push(path + ' ' + notice)
    return report.entry
  }
  for (const [key, entry] of Object.entries(body.schemes)) {
    try {
      const error = schemeStructureIssue(entry)
      if (error) throw new Error(error)
      schemes[key] = allocate(entry, key)
    } catch (error) {
      const reason = String(error)
      rejected.push({ key, reason, entry })
      notices.push(key + ' 保留原件待处理 ' + reason)
    }
  }
  let convertedDraft = null
  if (draft) {
    try { convertedDraft = allocate(draft, '草稿') }
    catch (error) { notices.push('草稿保留原件待处理 ' + String(error)) }
  }
  const unassigned = customSkills.filter(s => !assigned.has(s))
  if (unassigned.length || skillGroups.length) notices.push('仅留档的招式 ' + unassigned.length + '，历史组 ' + skillGroups.length)
  const pack = { ...body, version:SCHEME_PACK_VERSION, schemes }
  if (pack.currentId && !schemes[pack.currentId]) pack.currentId = null
  return { pack, draft:convertedDraft, unassigned, skillGroups, notices, rejected }
}
