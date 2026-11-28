import type { NanokaSkillPending, NanokaSkillPlan, NanokaSkillSelection } from '@/api/nanokaBasics'

export interface NanokaSkillReviewEntry extends NanokaSkillSelection {
  name: string
  current: number | null
  incoming: number
  checked: boolean
  written: boolean
}

export interface NanokaPendingSkillReviewEntry extends NanokaSkillPending {
  selectedId: string
  checked: boolean
  written: boolean
}

export function createNanokaPendingSkillReview(plan: NanokaSkillPlan): NanokaPendingSkillReviewEntry[] {
  return (plan.pending ?? []).map((item) => ({
    ...item,
    selectedId: '',
    checked: false,
    written: false,
  }))
}

export function isSelectableNanokaSkillCandidate(
  entry: NanokaSkillPending,
  candidate: NanokaSkillPending['candidates'][number],
  agentId: string,
): boolean {
  return candidate.agentId === agentId &&
    candidate.damageType === entry.damageType &&
    !!candidate.expect &&
    (entry.damageType === 'direct' || candidate.expect.multSource === 'nanoka')
}

/** 与面板字段一致：新增默认勾选，覆盖必须由用户明确勾选。 */
export function createNanokaSkillReview(plan: NanokaSkillPlan): NanokaSkillReviewEntry[] {
  return [
    ...plan.create.map((item) => ({
      id: item.id,
      action: 'create' as const,
      name: item.name,
      current: null,
      incoming: item.baseMult,
      checked: true,
      written: false,
    })),
    ...plan.overwrite.map((item) => ({
      id: item.id,
      action: 'overwrite' as const,
      name: item.name,
      current: item.from,
      incoming: item.to,
      expect: item.expect,
      checked: false,
      written: false,
    })),
  ]
}

export function selectedNanokaSkills(entries: NanokaSkillReviewEntry[]): NanokaSkillSelection[] {
  return entries
    .filter((entry) => entry.checked && !entry.written)
    .map(({ id, action, expect }) => ({
      id,
      action,
      ...(action === 'overwrite' ? { expect } : {}),
    }))
}

export function selectedPendingNanokaSkills(
  entries: NanokaPendingSkillReviewEntry[],
  agentId: string,
): NanokaSkillSelection[] {
  const selection: NanokaSkillSelection[] = []
  for (const entry of entries) {
    if (!entry.checked || entry.written) continue
    const candidate = entry.candidates.find((item) => item.id === entry.selectedId)
    if (!candidate || !isSelectableNanokaSkillCandidate(entry, candidate, agentId)) continue
    selection.push({
      id: candidate.id,
      action: 'overwrite',
      segmentKey: entry.key,
      expect: candidate.expect,
    })
  }
  return selection
}
