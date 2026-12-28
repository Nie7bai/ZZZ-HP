import { inspectPresetGroup } from '@shared/presetSkillGroup.js'
import type { Skill, SkillGroup } from '@/types/calculator'

export const PRESET_FLOW_PREVIEW_ROW_LIMIT = 200

export interface PresetFlowPreviewRow {
  key: string
  name: string
  invalid: boolean
  reason?: string
  skill: Skill | null
}

export interface PresetFlowPreview {
  totalRows: number
  issue: string
  invalidMembers: number
  rows: PresetFlowPreviewRow[]
  truncated: boolean
}

export function buildPresetFlowPreview(
  group: SkillGroup,
  findSkill: (id: string) => Skill | null | undefined,
  ownerAgentId: string,
  element: string,
  limit = PRESET_FLOW_PREVIEW_ROW_LIMIT,
): PresetFlowPreview {
  const { issue, memberIssues } = inspectPresetGroup(group, findSkill, ownerAgentId, element)
  const members = Array.isArray(group.members)
    ? Array.from(group.members, (member, index) => ({ member, index }))
      .sort((left, right) => (Number(left.member?.order) || 0) - (Number(right.member?.order) || 0))
    : []
  let totalRows = 0
  const rows: PresetFlowPreviewRow[] = []
  for (const { member, index: memberIndex } of members) {
    const skillId = typeof member?.skillId === 'string' ? member.skillId : ''
    const repeat = Number.isSafeInteger(member?.count) && member.count > 0 ? member.count : 1
    totalRows += repeat
    if (rows.length >= limit) continue
    const skill = skillId ? findSkill(skillId) ?? null : null
    const reason = memberIssues.get(memberIndex)
    for (let index = 0; index < repeat && rows.length < limit; index++) {
      rows.push({
        key: `${memberIndex}-${skillId}-${index}`,
        name: skill?.name || skillId || '缺少招式编号',
        invalid: Boolean(reason),
        reason,
        skill,
      })
    }
  }
  return { totalRows, issue, invalidMembers: memberIssues.size, rows, truncated: totalRows > rows.length }
}
