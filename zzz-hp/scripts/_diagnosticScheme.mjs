import { inspectLocalScheme, schemePackFormatError } from '../../zzz-hp-backend/src/shared/schemeValidation.js'

export function diagnosticSchemes(pack) {
  const issue = schemePackFormatError(pack)
  if (issue) throw new Error(issue)
  return Object.values(pack.schemes)
}

export function resolveDiagnosticScheme(entry, buffs) {
  if (!entry) throw new Error('文件中没有可用方案')
  const result = inspectLocalScheme(entry, buffs.skills ?? [])
  if (result.blockingReason) throw new Error(result.blockingReason)
  const active = result.healthy.find(variant => variant.id === result.activeId)
  return { scheme: { ...result.entry, slots: active.slots }, skillById: result.directory.available }
}
