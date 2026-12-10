/**
 * 方案列表摘要（纯函数，不依赖任何存储实现）。
 *
 * 从 `damageCalcHistory.ts` 移出：共享存档模块需要按方案生成统计投影，
 * 而 `damageCalcHistory.ts` 仍读写 localStorage，直接复用会造成循环依赖。
 * `damageCalcHistory.ts` 继续以同名重新导出，保持原有调用点不变。
 */
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import { activeSchemeSlots } from './skillFlowVariants'

/** 方案卡片上的两项统计：有效角色数与流程事件数 */
export function schemeStats(entry: DamageCalcHistoryEntry): {
  charN: number
  skillN: number
} {
  const charN = entry.teamSlots.filter((slot) => !!slot?.agentId).length
  const slots = activeSchemeSlots(entry)
  const flowCount = Array.isArray(slots)
    ? slots.reduce(
        (total, slot) => total + (Array.isArray(slot?.flow) ? slot.flow.length : 0),
        0,
      )
    : undefined
  const legacyEventCount = (entry.directEvents?.length ?? 0) + (entry.anomalyEvents?.length ?? 0)
  const skillN = flowCount ?? legacyEventCount
  return { charN, skillN }
}
