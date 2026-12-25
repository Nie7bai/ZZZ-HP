import type { BuffApplyTarget } from '@/types/calculator'
import type { EnvironmentBuffEntry } from '@/utils/environmentBuffCalc'
import { collectBlockEntriesFromPack, effectInstanceId } from '@/utils/buffEffect'
import {
  setBuffEffectEnabled, setBuffEffectStacks, usesSharedSelection,
  type BuffSelectionState, type MultiSlotBuffSelection,
} from '@/utils/panelBuffCalc'

interface SchemeEnvironmentBuffCheck {
  sourceKey: string
  effects: Array<{ id: string; enabled?: boolean; stacks?: number; manual: boolean }>
}

export interface SchemeEnvironmentBuffChecks {
  team: SchemeEnvironmentBuffCheck[]
  bySlot: Record<string, SchemeEnvironmentBuffCheck[]>
}

export interface SchemeEnvironmentBuffApplyResult {
  applied: number
  missing: number
  cards: number
  missingCards: number
}

/** 实例编号已经包含作用对象。环境来源可自带分隔符，按目录查表而不拆编号。 */
function environmentEffects(catalog: readonly EnvironmentBuffEntry[]) {
  const cards = new Map<string, Map<string, BuffApplyTarget>>()
  for (const entry of catalog) {
    const effects = new Map<string, BuffApplyTarget>()
    for (const { blockId, effects: block } of collectBlockEntriesFromPack(entry)) {
      for (const effect of block) {
        effects.set(effectInstanceId(entry.sourceKey, blockId, effect), effect.applyTarget)
      }
    }
    cards.set(entry.sourceKey, effects)
  }
  return cards
}

export function captureSchemeEnvironmentBuffChecks(
  selection: MultiSlotBuffSelection,
  catalog: readonly EnvironmentBuffEntry[],
): SchemeEnvironmentBuffChecks {
  const cards = environmentEffects(catalog)
  function capture(store: BuffSelectionState, shared: boolean) {
    const checks: SchemeEnvironmentBuffCheck[] = []
    for (const [sourceKey, card] of cards) {
      const effects: SchemeEnvironmentBuffCheck['effects'] = []
      for (const [id, target] of card) {
        if (usesSharedSelection(target) !== shared) continue
        const enabled = store.enabledIds[id]
        const stacks = store.stacksByEffectId[id]
        const manual = Boolean(store.manualTouchedIds?.[id])
        if (enabled || manual || stacks != null) effects.push({ id, enabled, stacks, manual })
      }
      if (effects.length) checks.push({ sourceKey, effects })
    }
    return checks
  }
  const bySlot: SchemeEnvironmentBuffChecks['bySlot'] = {}
  for (const [slot, store] of Object.entries(selection.bySlot)) {
    const checks = capture(store, false)
    if (checks.length) bySlot[slot] = checks
  }
  return { team: capture(selection.team, true), bySlot }
}

/** 只恢复当前期数目录中身份及选择范围一致的记录。 */
export function applySchemeEnvironmentBuffChecks(
  selection: MultiSlotBuffSelection,
  checks: SchemeEnvironmentBuffChecks | null | undefined,
  catalog: readonly EnvironmentBuffEntry[],
): SchemeEnvironmentBuffApplyResult {
  const result = { applied: 0, missing: 0, cards: 0, missingCards: 0 }
  if (!checks) return result
  const cards = environmentEffects(catalog)
  function restore(list: SchemeEnvironmentBuffCheck[], slot: number | null) {
    for (const { sourceKey, effects } of list) {
      const card = cards.get(sourceKey)
      if (!card) {
        result.missingCards++
        result.missing += effects.length
        continue
      }
      result.cards++
      for (const { id, enabled, stacks, manual } of effects) {
        const target = card.get(id)
        if (!target || usesSharedSelection(target) !== (slot == null)) {
          result.missing++
          continue
        }
        if (enabled != null) setBuffEffectEnabled(selection, slot ?? 0, id, target, enabled, { manual })
        if (stacks != null) setBuffEffectStacks(selection, slot ?? 0, id, target, stacks)
        result.applied++
      }
    }
  }
  restore(checks.team, null)
  for (const [slot, list] of Object.entries(checks.bySlot)) {
    const index = Number(slot)
    if (Number.isFinite(index)) restore(list, index)
  }
  return result
}
