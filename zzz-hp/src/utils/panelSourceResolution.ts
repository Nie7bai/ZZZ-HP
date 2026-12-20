import type { TeamSlot } from '@/components/calculator/DamageCalcPage.vue'
import type { CharacterAttrKey } from '@/types/calculator'
import { createEmptyExternalPanel, type PanelStats } from '@/types/calculatorPanel'
import { panelToConvertAttrValues } from '@/utils/panelBuffCalc'

/** 来源槽位只读已激活的角色面板，缺少面板时使用空面板。 */

export interface SlotExternalPanelInput {
  slotIndex: number
  teamSlots: readonly TeamSlot[]
  /**
   * 已解析的激活局外面板（每人一份，按角色 id；调用方先用 `resolveActivePanel` 解完来源）。
   * 引擎侧就是 `PanelCalcContext.activeSlotPanels` 的同一语义。
   */
  activeSlotPanels?: Record<string, PanelStats> | null
}

/** 某槽位的局外面板：激活面板 → 空面板。 */
export function resolveSlotExternalPanel(input: SlotExternalPanelInput): PanelStats {
  const { slotIndex, teamSlots, activeSlotPanels } = input
  const agentId = slotIndex >= 0 && slotIndex < teamSlots.length ? teamSlots[slotIndex]?.agentId : undefined
  if (!agentId) return createEmptyExternalPanel()
  const active = activeSlotPanels?.[agentId]
  if (active) return active
  return createEmptyExternalPanel()
}

export interface SlotAttrValuesInput {
  slotIndex: number
  teamSlots: readonly TeamSlot[]
  /** 已解析的该槽局面板（`resolveSlotExternalPanel` 的结果） */
  external: PanelStats
  agentLevel: number
}

export function resolveSlotAttrValues(input: SlotAttrValuesInput): Partial<Record<CharacterAttrKey, number>> {
  return panelToConvertAttrValues(input.external, { level: input.agentLevel, pierceMod: 0 })
}
