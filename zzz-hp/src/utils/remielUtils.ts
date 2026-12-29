import type { DamageEventKind } from '@/types/calculator'
import type { PanelStats } from '@/types/calculatorPanel'
import { multFactorPercentToRatio } from '@/utils/multFactorPercent'

/** 流明属性：当前仅蕾米埃尔 */
export const LUMINOUS_ELEMENT = '流明'

export function isLuminousElement(element: string | null | undefined): boolean {
  return element === LUMINOUS_ELEMENT
}

export function isLuminousAgent(
  agent: { element?: string | null } | null | undefined,
): boolean {
  return isLuminousElement(agent?.element ?? null)
}

/** 非耀变异常事件（旧四类 + 附加伤害） */
export function isLegacyAnomalyEventKind(kind: DamageEventKind): boolean {
  return kind === 'attributeAnomaly' || kind === 'disorder' || kind === 'turbulence' || kind === 'anomalyRelease' || kind === 'additionalDamage'
}

/**
 * 流明「视作下一位非流明队友属性」：仅用于抗性区敌方抗性基准（1→2→3→1；中间空槽顺延）。
 * 不参与属性增伤、异常增伤等 Buff 白名单匹配。
 */
export function resolveLuminousEquivalentElement(
  teamSlots: Array<{ agentId: string }>,
  agents: Array<{ id: string; element: string }>,
  luminousSlotIndex: number,
): string | undefined {
  const order = [
    (luminousSlotIndex + 1) % teamSlots.length,
    (luminousSlotIndex + 2) % teamSlots.length,
  ]
  for (const index of order) {
    const slot = teamSlots[index]
    if (!slot?.agentId) continue
    const agent = agents.find((item) => item.id === slot.agentId)
    const element = agent?.element?.trim()
    if (element && !isLuminousElement(element)) return element
  }
  return undefined
}

/** 某槽位角色在抗性区所参照的属性（流明则取下一位非流明队友属性） */
export function resolveAgentResistanceElement(
  teamSlots: Array<{ agentId: string }>,
  agents: Array<{ id: string; element: string }>,
  slotIndex: number,
): string | null {
  const agentId = teamSlots[slotIndex]?.agentId
  if (!agentId) return null
  const agent = agents.find((item) => item.id === agentId)
  const element = agent?.element?.trim()
  if (!element) return null
  if (isLuminousElement(element)) {
    return resolveLuminousEquivalentElement(teamSlots, agents, slotIndex) ?? null
  }
  return element
}

export function resolveAgentResistanceElementByAgentId(
  teamSlots: Array<{ agentId: string }>,
  agents: Array<{ id: string; element: string }>,
  agentId: string | null | undefined,
): string | null {
  if (!agentId) return null
  const slotIndex = teamSlots.findIndex((slot) => slot.agentId === agentId)
  if (slotIndex >= 0) return resolveAgentResistanceElement(teamSlots, agents, slotIndex)
  const element = agents.find((item) => item.id === agentId)?.element?.trim()
  if (!element) return null
  return isLuminousElement(element) ? null : element
}

/** 事件已经定位到槽位，流明等效属性从当前强度槽（直伤为出手槽）向后查。 */
export function resolveEventResistanceElements(
  teamSlots: Array<{ agentId: string }>,
  agents: Array<{ id: string; element: string }>,
  ownerSlotIndex: number,
  powerSlotIndex: number | null,
  eventElement: string | undefined,
) {
  if (!eventElement) {
    return {
      mainAgentResistanceElement: resolveAgentResistanceElement(teamSlots, agents, ownerSlotIndex),
      triggerAgentResistanceElement: powerSlotIndex == null
        ? undefined : resolveAgentResistanceElement(teamSlots, agents, powerSlotIndex),
    }
  }
  const element = isLuminousElement(eventElement)
    ? resolveLuminousEquivalentElement(teamSlots, agents, powerSlotIndex ?? ownerSlotIndex) ?? null
    : eventElement
  return { mainAgentResistanceElement: element, triggerAgentResistanceElement: element }
}

/** 无招式的面板试算仅提供角色引用。 */
export function resolveDamageCalcResistanceElements(
  teamSlots: Array<{ agentId: string }>,
  agents: Array<{ id: string; element: string }>,
  mainSlotIndex: number,
  triggerAgentId?: string | null,
): {
  mainAgentResistanceElement: string | null
  triggerAgentResistanceElement?: string | null
} {
  return {
    mainAgentResistanceElement: resolveAgentResistanceElement(teamSlots, agents, mainSlotIndex),
    triggerAgentResistanceElement: triggerAgentId
      ? resolveAgentResistanceElementByAgentId(teamSlots, agents, triggerAgentId)
      : undefined,
  }
}

export function findLuminousAgentInTeam(
  teamSlots: Array<{ agentId: string }>,
  agents: Array<{ id: string; element: string }>,
): { id: string; element: string; slotIndex: number } | null {
  for (let index = 0; index < teamSlots.length; index += 1) {
    const agentId = teamSlots[index]?.agentId
    if (!agentId) continue
    const agent = agents.find((item) => item.id === agentId)
    if (isLuminousAgent(agent)) {
      return { id: agent!.id, element: agent!.element, slotIndex: index }
    }
  }
  return null
}

/** 产生角色候选：旧四类不可选流明；耀变异常产生角色可为全队（含蕾米埃尔） */
export function canAgentBeAnomalyProducerForKind(
  agent: { element?: string | null } | null | undefined,
  kind: DamageEventKind,
): boolean {
  if (!agent) return false
  if (kind === 'radiance') return true
  if (isLuminousAgent(agent)) return false
  return isLegacyAnomalyEventKind(kind)
}

export function computeMutationZone(
  panel: Pick<PanelStats, 'mutationCoeff' | 'mutationCoeffFactor'>,
): number {
  const coeff = Number(panel.mutationCoeff)
  const safeCoeff = Number.isFinite(coeff) ? coeff : 0
  const ratio = multFactorPercentToRatio(panel.mutationCoeffFactor) || 1
  return Math.max(0, 1 + safeCoeff / 100) * ratio
}

export function computeRadianceMultZone(
  panel: Pick<PanelStats, 'radianceMult' | 'radianceMultFactor'>,
): number {
  const ratio = multFactorPercentToRatio(panel.radianceMultFactor) || 1
  return Math.max(0, panel.radianceMult / 100) * ratio
}

export function computeSpecialMultZone(
  panel: Pick<PanelStats, 'specialMult' | 'specialMultFactor'>,
): number {
  const ratio = multFactorPercentToRatio(panel.specialMultFactor) || 1
  return Math.max(0, (panel.specialMult ?? 100) / 100) * ratio
}

export interface RemielSelfRadianceCalcInput {
  agentLevel: number
  inCombatAtk: number
  inCombatMastery: number
  mutationZone: number
  penRate: number
  pen: number
  resPen: number
  radianceResPen: number
  /** @deprecated 耀变综合增伤的耀变/异常增伤均取异常类触发者面板；保留字段供旧调用兼容 */
  radianceDmgBonus: number
  /** @deprecated 同上 */
  attributeAnomalyDmgBonus: number
  /** 下一位非流明队友属性，用于敌方抗性基准 */
  resistanceElement: string | null
  isMb: boolean
}

function clampRemielLevel(level: number): number {
  return Math.min(60, Math.max(1, Math.round(level)))
}

/** 特殊等级区 = 1 + 0.025 × 等级 */
export function computeRemielSelfRadianceSpecialLevelZone(level: number): number {
  return 1 + 0.025 * clampRemielLevel(level)
}

/** 标准等级区 = 1 + (等级 - 1) / 59 */
export function computeRemielSelfRadianceStandardLevelZone(level: number): number {
  const safeLevel = clampRemielLevel(level)
  return 1 + (safeLevel - 1) / 59
}

/** 蕾米埃尔异常基础 = 局内攻 × 局内精通区 × 特殊等级区 × 异化系数 × 标准等级区
 * 局内攻 = 局外攻 + 自身攻击转模；局内精通 = 局外精通 + 四件套/音擎全局精通（÷100 为区）
 */
export function computeRemielSelfAnomalyBase(
  input: Pick<
    RemielSelfRadianceCalcInput,
    'inCombatAtk' | 'inCombatMastery' | 'mutationZone' | 'agentLevel'
  >,
): number {
  const atk = Math.max(0, input.inCombatAtk)
  const masteryZone = Math.max(0, input.inCombatMastery) / 100
  const specialLevelZone = computeRemielSelfRadianceSpecialLevelZone(input.agentLevel)
  const levelZone = computeRemielSelfRadianceStandardLevelZone(input.agentLevel)
  const mutationZone = Math.max(0, input.mutationZone)
  return atk * masteryZone * specialLevelZone * mutationZone * levelZone
}

/** 本人耀变特殊攻/精公式：仅当异常强度提供者为蕾米埃尔时启用 */
export function isRemielSelfRadiancePowerProvider(
  anomalyPowerAgentId: string | null | undefined,
  remielId: string | null | undefined,
): boolean {
  return Boolean(remielId && anomalyPowerAgentId && anomalyPowerAgentId === remielId)
}

