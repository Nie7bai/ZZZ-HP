import type { BuffApplyTarget } from '@/types/calculator'
import type { BuffSelectionState, CollectedEffect } from './panelBuffCalc'
import { isEffectEnabled } from './buffEffect'
import { recipientSlot, type RecipientSelection } from './singleBuffRecipient'

type Team = readonly { agentId?: string | null }[]
type SlotTarget = Pick<CollectedEffect, 'effect' | 'applicableSlots' | 'providerSlot'>

/** 目录只绑定潜在受益槽位。未指定人选的单角色增益仍须能从选择器中找到。 */
export function createBuffSlotScope(team: Team) {
  const all = team.map((_, index) => index)
  const occupied = all.filter(index => team[index]?.agentId)
  return (target: BuffApplyTarget, ownSlot: number | null): number[] => {
    switch (target) {
      case 'single': return occupied
      case 'teammates': return ownSlot == null ? [] : occupied.filter(index => index !== ownSlot)
      case 'team': return all
      case 'self': return ownSlot == null ? all : [ownSlot]
      default: return []
    }
  }
}

export function singleBuffTargetSlot(item: SlotTarget, team: Team, selection?: RecipientSelection | null): number | null {
  const selected = recipientSlot(item.effect, selection, team, item.providerSlot)
  return selected != null && item.applicableSlots.includes(selected) ? selected : null
}

/** 手动指定只收窄绑定范围。行禁用、招式条件和实际贡献由求值阶段决定。 */
export function buffRecipientSlots(item: SlotTarget, team: Team, selection?: RecipientSelection | null): number[] {
  if (item.effect.applyTarget !== 'single') return item.applicableSlots
  const selected = singleBuffTargetSlot(item, team, selection)
  return selected == null ? [] : [selected]
}

/** 只记录已通过身份和范围校验的选择。共用一组选择的不同效果也各自检查队友限制。 */
export function bindSingleBuffRecipients(items: readonly SlotTarget[], team: Team, selection: RecipientSelection) {
  const slots: Record<string, number> = Object.create(null)
  if (!selection.singleRecipients) return slots
  for (const item of items) {
    if (item.effect.applyTarget !== 'single') continue
    const slot = singleBuffTargetSlot(item, team, selection)
    if (slot != null) slots[item.effect.id] = slot
  }
  return slots
}

export function isBuffEnabledForSlot(
  item: SlotTarget,
  slot: number,
  team: Team,
  selection?: BuffSelectionState | null,
): boolean {
  return buffRecipientSlots(item, team, selection).includes(slot) && isEffectEnabled(item.effect, selection)
}
