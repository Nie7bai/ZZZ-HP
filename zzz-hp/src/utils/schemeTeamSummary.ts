import { additionalPairs } from './driveDiscBuild'
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'

interface CatalogImageName {
  name: string
  avatar_image?: string | null
}

interface SchemeTeamCatalog {
  agents: ReadonlyMap<string, CatalogImageName>
  wengines: ReadonlyMap<string, CatalogImageName>
  driveDiscs: ReadonlyMap<string, CatalogImageName>
}

/** 只用目录投影，不为打开方案库或查看详情额外读取方案正文。 */
export function summarizeSchemeTeam(slots: DamageCalcHistoryEntry['teamSlots'], catalog: SchemeTeamCatalog) {
  return slots.slice(0, 3).flatMap((slot, index) => {
    if (!slot?.agentId || slot.agentId === 'none') return []
    const agent = catalog.agents.get(slot.agentId) ?? { name: '未知角色' }
    const rank = Number.isInteger(slot.rank) && slot.rank >= 0 && slot.rank <= 6 ? slot.rank : null
    const agentInitial = Array.from(agent.name.trim())[0] || '?'
    const equipped = !!slot.wengineId && slot.wengineId !== 'none'
    const engine = equipped ? catalog.wengines.get(slot.wengineId) : undefined
    const refine = equipped && Number.isInteger(slot.wengineRefine) && slot.wengineRefine >= 1 && slot.wengineRefine <= 5
      ? slot.wengineRefine : null
    const badge = `${rank ?? '–'}${refine ?? ''}${agentInitial}`
    const four = catalog.driveDiscs.get(slot.fourPieceDriveDiscId)
    const two = catalog.driveDiscs.get(slot.twoPieceDriveDiscId)
    const sets = four && two && slot.fourPieceDriveDiscId !== slot.twoPieceDriveDiscId ? { four, two } : null
    const otherSets = slot.discBuild && !sets
      ? [four && { ...four, count:4 }, two && { ...two, count:2 },
        ...additionalPairs(slot.discBuild).map(id => {
          const disc = catalog.driveDiscs.get(id)
          return disc && { ...disc, count:2 }
        })].filter(item => !!item)
      : []
    return [{ index, badge, agent, rank, engine, equipped, refine, sets, otherSets }]
  })
}

export type SchemeTeamMember = ReturnType<typeof summarizeSchemeTeam>[number]
