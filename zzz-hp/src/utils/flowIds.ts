import type { FlowEntry } from '@/types/damageCalcHistory'
import type { Skill, SkillGroup } from '@/types/calculator'
import { presetGroupIssue } from '@shared/presetSkillGroup.js'
import { newLocalId } from '@/utils/resolvedHit'

/** 每次成功即占号。批量操作只在全部编号生成后写入流程。 */
export function reserveFlowId(prefix: string, occupied: Set<string>, generate = newLocalId): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const id = generate(prefix)
    if (id && !occupied.has(id)) {
      occupied.add(id)
      return id
    }
  }
  throw new Error('无法生成唯一编号，请重试。')
}

export function createFlowEntry(skill: Skill, ownerAgentId: string, occupied: Set<string>,
  editorGroupId?: string, generate = newLocalId): FlowEntry {
  return {
    id: reserveFlowId('flow', occupied, generate),
    ownerAgentId,
    skillId: skill.id,
    skillSource: skill.source === 'preset' ? 'preset' : 'custom',
    count: 1,
    staggerPhase: 'normal',
    critMode: 'expected',
    ...(editorGroupId ? { editorGroupId } : {}),
  }
}

export function createPresetFlowEntries(
  group: SkillGroup,
  findSkill: (id: string) => Skill | null | undefined,
  ownerAgentId: string,
  element: string,
  occupiedRows: Set<string>,
  occupiedGroups: Set<string>,
  generate = newLocalId,
): FlowEntry[] {
  const issue = presetGroupIssue(group, findSkill, ownerAgentId, element)
  if (issue) throw new Error(issue)
  const editorGroupId = reserveFlowId('group', occupiedGroups, generate)
  const rows: FlowEntry[] = []
  for (const member of [...group.members].sort((a, b) => a.order - b.order)) {
    const skill = findSkill(member.skillId)!
    for (let index = 0; index < member.count; index++) {
      rows.push(createFlowEntry(skill, ownerAgentId, occupiedRows, editorGroupId, generate))
    }
  }
  return rows
}
