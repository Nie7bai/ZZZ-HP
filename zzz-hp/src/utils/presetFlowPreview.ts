import type { Skill, SkillGroup } from '@/types/calculator'

export const PRESET_FLOW_PREVIEW_ROW_LIMIT = 200

export interface PresetFlowPreviewRow {
  key: string
  name: string
  invalid: boolean
  skill: Skill | null
}

export interface PresetFlowPreview {
  totalRows: number
  invalidMembers: number
  rows: PresetFlowPreviewRow[]
  truncated: boolean
}

export function buildPresetFlowPreview(
  group: SkillGroup,
  findSkill: (id: string) => Skill | null | undefined,
  ownerAgentId: string,
  limit = PRESET_FLOW_PREVIEW_ROW_LIMIT,
): PresetFlowPreview {
  const members = Array.isArray(group.members)
    ? [...group.members].filter(member => member && typeof member === 'object')
      .sort((left, right) => (Number(left.order) || 0) - (Number(right.order) || 0))
    : []
  let totalRows = 0
  let invalidMembers = 0
  const rows: PresetFlowPreviewRow[] = []
  for (const [memberIndex, member] of members.entries()) {
    const skillId = typeof member.skillId === 'string' ? member.skillId : ''
    const validCount = Number.isSafeInteger(member.count) && member.count > 0
    const repeat = validCount ? member.count : 1
    const skill = skillId ? findSkill(skillId) ?? null : null
    const invalid = !skill || !validCount || Boolean(skill.ownerGroupId) ||
      (skill.source !== undefined && skill.source !== 'preset') ||
      Boolean(skill.agentId && skill.agentId !== ownerAgentId)
    if (invalid) invalidMembers += 1
    totalRows += repeat
    for (let index = 0; index < repeat && rows.length < limit; index++) {
      rows.push({
        key: `${memberIndex}-${skillId}-${index}`,
        name: skill?.name || skillId || '缺少招式编号',
        invalid,
        skill,
      })
    }
  }
  return { totalRows, invalidMembers, rows, truncated: totalRows > rows.length }
}
