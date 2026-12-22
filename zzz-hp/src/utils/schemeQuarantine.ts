import { definitionId } from '@shared/skillFlowArchive.js'
import { collectRecoveryDependencies, schemeStructureIssue } from '@shared/schemeValidation.js'
export { normalizeLegacyEmptyTeamSlots } from '@shared/schemeValidation.js'
import { normalizeFlowVariantArchive } from './skillFlowVariants'
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import { containsRetiredSkillData } from './retiredSkillFormat'

export type SchemeQuarantineReason = 'invalid-record' | 'retired-skill-data' | 'duplicate-path' | 'skill-group-conflict'

export interface SchemeQuarantineSummary {
  id: string
  sourceKey: string
  source: 'import' | 'storage'
  name: string
  reason: SchemeQuarantineReason
}

export interface SchemeQuarantineRecord extends SchemeQuarantineSummary {
  raw: unknown
  dependencies: {
    referencedSkillIds: string[]
    referencedGroupIds: string[]
    customSkills: unknown[]
    skillGroups: unknown[]
  }
}

export function isSchemeRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

/** 留档优先保存输入原文。仅在输入未提供该编号时才补入实际参与检查的定义。 */
export function recoveryDefinitions(original: unknown, fallback: unknown[]) {
  const records = Array.isArray(original) ? original.filter(isSchemeRecord) : []
  const ids = new Set(records.map(record => definitionId(record.id)))
  return [...records, ...fallback.filter(row => isSchemeRecord(row) && !ids.has(definitionId(row.id)))]
}

export function isUsableScheme(value: unknown): value is DamageCalcHistoryEntry {
  return !schemeStructureIssue(value)
}

export function schemeQuarantineReason(value: unknown): SchemeQuarantineReason | null {
  if (!isUsableScheme(value)) return 'invalid-record'
  const { slots: _slots, flowVariants, ...scheme } = value
  const live = flowVariants === undefined ? value : { ...scheme, flowVariants: normalizeFlowVariantArchive(flowVariants) }
  return containsRetiredSkillData(live) ? 'retired-skill-data' : null
}

export function summarizeQuarantine(record: SchemeQuarantineRecord): SchemeQuarantineSummary {
  const { id, sourceKey, source, name, reason } = record
  return { id, sourceKey, source, name, reason }
}

/** 从损坏结构尽力抓取可识别引用；可能缺失的依赖仍通过 ID 追踪。 */
export function makeQuarantineRecord(input: {
  id: string
  sourceKey: string
  source: SchemeQuarantineSummary['source']
  reason: SchemeQuarantineReason
  raw: unknown
  entry?: unknown
  customSkills?: unknown
  skillGroups?: unknown
}): SchemeQuarantineRecord {
  const entry = input.entry ?? input.raw
  return {
    id: input.id,
    sourceKey: input.sourceKey,
    source: input.source,
    name: (isSchemeRecord(entry) && typeof entry.name === 'string' && entry.name.trim()) || input.sourceKey,
    reason: input.reason,
    raw: input.raw,
    dependencies: collectRecoveryDependencies(input, entry),
  }
}

export function schemeQuarantineReasonLabel(reason: SchemeQuarantineReason): string {
  switch (reason) {
    case 'skill-group-conflict': return '同号技能组与招式定义冲突，需补回原技能组'
    case 'duplicate-path': return '原始路径冲突'
    case 'retired-skill-data': return '含已退役的招式条件，需离线迁移'
    case 'invalid-record': return '方案结构损坏'
  }
}
