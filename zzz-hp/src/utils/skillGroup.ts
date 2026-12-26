import { compareGroupMembers, normalizedGroupMembers } from '@shared/schemeValidation.js'
import { definitionId } from '@shared/skillFlowArchive.js'
import type { SkillGroup, SkillGroupMember, SkillSource } from '@/types/calculator'

export function sortSkillGroupMembers(members: SkillGroupMember[]): SkillGroupMember[] {
  return members.every(member => typeof member.skillId === 'string' && Number.isSafeInteger(member.order))
    ? [...members].sort(compareGroupMembers) : [...members]
}

export function normalizeSkillGroup(raw: Record<string, unknown>): SkillGroup | null {
  const id = definitionId(raw.id)
  const name = String(raw.name ?? '').trim()
  if (!id || !name) return null
  const members = normalizedGroupMembers(raw.members).map(member => ({ ...member, includeInFlow: true }))
  const sourceRaw = String(raw.source ?? 'preset')
  const source: SkillSource = sourceRaw === 'custom' ? 'custom' : 'preset'
  return {
    id,
    agentId: String(raw.agentId ?? '').trim(),
    name,
    note: raw.note == null ? '' : String(raw.note),
    source,
    members,
  }
}

export function createCustomSkillGroupId(agentId: string): string {
  const stamp = Date.now().toString(36)
  const prefix = agentId || 'all'
  return `sg-custom-${prefix}-${stamp}`.slice(0, 64)
}

/** 计算页自建组：source=custom，或历史 id 前缀 */
export function isCustomSkillGroup(group: Pick<SkillGroup, 'id' | 'source'>): boolean {
  if ((group.source ?? '') === 'custom') return true
  return String(group.id ?? '').startsWith('sg-custom-')
}
