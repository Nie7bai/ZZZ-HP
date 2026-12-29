import type { ResolvedHit } from './resolvedHit'

type Team = readonly { agentId?: string | null }[]

/** 只存在于已解析的事件中。异常强度和触发者可以来自不同槽位。 */
export interface HitActorSlots {
  owner: number | null
  powerProvider: number | null
  anomalyTrigger: number | null
}

export type HitActors = Pick<ResolvedHit, 'damageKind' | 'ownerAgentId' | 'anomalyPowerAgentId' | 'triggerAgentId' | 'actorSlots'>

/** 已知槽位须仍与当前角色相符。只有 ID 的引用必须能唯一定位。 */
function actorSlot(team: Team, id: string | null, known?: number | null): number | null {
  if (!id) return null
  if (known != null && Number.isInteger(known) && team[known]?.agentId === id) return known
  let found: number | null = null
  for (let index = 0; index < team.length; index++) {
    if (team[index]?.agentId !== id) continue
    if (found != null) return null
    found = index
  }
  return found
}

export function resolveHitActorSlots(hit: HitActors, team: Team): HitActorSlots {
  const bound = hit.actorSlots
  const owner = actorSlot(team, hit.ownerAgentId, bound?.owner)
  const dual = hit.damageKind === 'anomaly'
  const powerProvider = dual ? actorSlot(team, hit.anomalyPowerAgentId, bound?.powerProvider) : null
  const anomalyTrigger = dual ? actorSlot(team, hit.triggerAgentId, bound?.anomalyTrigger) : null
  if (bound && bound.owner === owner && bound.powerProvider === powerProvider && bound.anomalyTrigger === anomalyTrigger) {
    return bound
  }
  return { owner, powerProvider, anomalyTrigger }
}

/** 配置和流程表保留已定位的参与槽位。缺少异常角色时仍能查看参数，结算另由 getHitSkipReason 拦截。 */
export function hitParticipantSlots(hit: HitActors, team: Team): number[] {
  const { owner, powerProvider, anomalyTrigger } = resolveHitActorSlots(hit, team)
  if (owner == null) return []
  const result = [owner]
  if (powerProvider != null && powerProvider !== owner) result.push(powerProvider)
  if (anomalyTrigger != null && !result.includes(anomalyTrigger)) result.push(anomalyTrigger)
  return result
}
