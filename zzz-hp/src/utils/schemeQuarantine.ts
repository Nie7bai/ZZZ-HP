import { uniqueEquippedDiscs } from './discInventory'
import { validSlotDiscs } from './driveDiscBuild'
import { normalizeFlowVariantArchive } from './skillFlowVariants'
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import { containsRetiredSkillData } from './retiredSkillFormat'

export type SchemeQuarantineReason = 'invalid-record' | 'retired-skill-data' | 'duplicate-path'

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

/** 仅显式旧格式的空角色槽还原为空位，不能压缩/挪动后续角色。 */
export function normalizeLegacyEmptyTeamSlots(raw: unknown): unknown {
  if (!isSchemeRecord(raw) || !Array.isArray(raw.teamSlots) ||
    !raw.teamSlots.some(slot => slot === null)) return raw
  return {
    ...raw,
    teamSlots: raw.teamSlots.map(slot => slot === null ? {
      agentId: '', rank: 0, wengineId: 'none', wengineRefine: 1,
      twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none',
    } : slot),
  }
}

function invalidObjects(value: unknown): boolean {
  return value != null && (!Array.isArray(value) || value.some((item) => !isSchemeRecord(item)))
}

function usableLegacyFlowSlots(value: unknown): boolean {
  return !invalidObjects(value) && (!Array.isArray(value) || value.every(slot =>
    !invalidObjects(slot.prepared) && !invalidObjects(slot.flow)
    && (!Array.isArray(slot.prepared) || slot.prepared.every((item: Record<string, unknown>) =>
      !invalidObjects(item.memberAgents)))
    && (!Array.isArray(slot.flow) || slot.flow.every((item: Record<string, unknown>) =>
      !invalidObjects(item.memberOverrides)))))
}

/** 只校验方案层；多流程档案由自己的逐条隔离逻辑处理。 */
export function isUsableScheme(value: unknown): value is DamageCalcHistoryEntry {
  return isSchemeRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && Number.isFinite(value.savedAt)
    && (value.folder == null || typeof value.folder === 'string')
    && Array.isArray(value.teamSlots)
    && !invalidObjects(value.teamSlots)
    && value.teamSlots.every(validSlotDiscs)
    && uniqueEquippedDiscs(value.teamSlots)
    && isSchemeRecord(value.panelState)
    && (value.flowVariants !== undefined || usableLegacyFlowSlots(value.slots))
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
  const skillIds = new Set<string>()
  const groupIds = new Set<string>()
  const readId = (value: unknown, ids: Set<string>) => {
    if (typeof value === 'string' && value.trim()) ids.add(value.trim())
  }
  const seen = new WeakSet<object>()
  const queue = [input.entry ?? input.raw]
  while (queue.length) {
    const node = queue.pop()
    if (node == null || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    if (Array.isArray(node)) {
      for (const item of node) queue.push(item)
    } else if (isSchemeRecord(node)) {
      readId(node.skillId, skillIds)
      readId(node.skillGroupId, groupIds)
      readId(node.groupId, groupIds)
      for (const child of Object.values(node)) queue.push(child)
    }
  }
  const records = (value: unknown) => Array.isArray(value) ? value.filter(isSchemeRecord) : []
  const groups = records(input.skillGroups).filter((item) => typeof item.id === 'string' && groupIds.has(item.id))
  for (const group of groups) {
    for (const member of records(group.members)) readId(member.skillId, skillIds)
  }
  const skills = records(input.customSkills).filter((item) => typeof item.id === 'string' && skillIds.has(item.id))
  const entry = input.entry ?? input.raw
  return {
    id: input.id,
    sourceKey: input.sourceKey,
    source: input.source,
    name: (isSchemeRecord(entry) && typeof entry.name === 'string' && entry.name.trim()) || input.sourceKey,
    reason: input.reason,
    raw: input.raw,
    dependencies: {
      referencedSkillIds: [...skillIds].sort(),
      referencedGroupIds: [...groupIds].sort(),
      customSkills: skills,
      skillGroups: groups,
    },
  }
}

export function schemeQuarantineReasonLabel(reason: SchemeQuarantineReason): string {
  switch (reason) {
    case 'duplicate-path': return '原始路径冲突'
    case 'retired-skill-data': return '含已退役的招式条件，需离线迁移'
    case 'invalid-record': return '方案结构损坏'
  }
}
