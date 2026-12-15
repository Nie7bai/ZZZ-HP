import { damageZoneRegistry } from '@shared/damageZoneRegistry.js'

export function resolveCurtainCap(
  skill: { agentId: string; name: string },
  team: readonly { agentId: string; rank?: number | null }[],
): number | null {
  const rule = damageZoneRegistry.nodes.staggerMultiplier!.curtain!
  if (skill.agentId !== rule.agentId) return null
  if (!skill.name.includes(rule.keyword) && !rule.names.includes(skill.name)) return null
  const rank = Number(team.find(slot => slot.agentId === skill.agentId)?.rank)
  return Number.isFinite(rank) && Math.round(rank) >= rule.threshold ? rule.highCap : rule.lowCap
}
