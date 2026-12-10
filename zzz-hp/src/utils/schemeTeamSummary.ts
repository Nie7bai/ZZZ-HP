import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'

interface SchemeTeamNames {
  agents: ReadonlyMap<string, string>
  wengines: ReadonlyMap<string, string>
  driveDiscs: ReadonlyMap<string, string>
}

/** 只用目录投影，不为打开方案库或查看详情额外读取方案正文。 */
export function summarizeSchemeTeam(slots: DamageCalcHistoryEntry['teamSlots'], names: SchemeTeamNames) {
  return slots.slice(0, 3).flatMap((slot, index) => {
    if (!slot?.agentId || slot.agentId === 'none') return []
    const character = names.agents.get(slot.agentId) || '未知角色'
    const rank = Number.isInteger(slot.rank) && slot.rank >= 0 && slot.rank <= 6 ? slot.rank + '影' : ''
    const wengine = names.wengines.get(slot.wengineId)
    const refine = wengine && slot.wengineRefine >= 1 && slot.wengineRefine <= 5 && Number.isInteger(slot.wengineRefine)
      ? ' · 精' + slot.wengineRefine
      : ''
    const engineDetail = wengine ? wengine + refine : slot.wengineId && slot.wengineId !== 'none' ? '资料缺失' : '未装备'
    const four = names.driveDiscs.get(slot.fourPieceDriveDiscId)
    const two = names.driveDiscs.get(slot.twoPieceDriveDiscId)
    const sets = four && two && slot.fourPieceDriveDiscId !== slot.twoPieceDriveDiscId
      ? '4件套 ' + four + ' + 2件套 ' + two
      : ''
    const label = [character, rank].filter(Boolean).join(' · ')
    return [{ index, label, wengine, detail: [label, '音擎：' + engineDetail, sets].filter(Boolean).join('｜') }]
  })
}
