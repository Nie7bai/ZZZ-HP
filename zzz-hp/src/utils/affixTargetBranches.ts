import { groupAttributes, type AttributeCategory } from './attributeCategories'
import {
  AFFIX_GAIN_FIELDS,
  AFFIX_PANEL_DELTA_FIELD_LABELS,
  AFFIX_SUBSTAT_KEY_LABELS,
  affixTargetLabel,
  gainTarget,
  isAffixPanelTargetHiddenFromPicker,
  panelTarget,
  type AffixLibraryEntryTarget,
  type AffixPanelDeltaField,
} from '@/utils/affixLibrary'
import type { AffixCounts } from '@/types/calculatorPanel'

export type AffixTargetTiming = 'panel' | 'gain'

export interface AffixTargetBranchOption {
  id: AffixLibraryEntryTarget
  label: string
}

export type AffixTargetBranchGroup = AttributeCategory<AffixTargetBranchOption>

export const AFFIX_TARGET_TIMING_OPTIONS: readonly { id: AffixTargetTiming; label: string }[] = [
  { id: 'panel', label: '局外' },
  { id: 'gain', label: '局内' },
]

function opt(id: AffixLibraryEntryTarget): AffixTargetBranchOption {
  return { id, label: affixTargetLabel(id) }
}

const panelIds = new Set([
  ...(Object.keys(AFFIX_SUBSTAT_KEY_LABELS) as (keyof AffixCounts)[]).map(key => panelTarget(key)),
  ...(Object.keys(AFFIX_PANEL_DELTA_FIELD_LABELS) as AffixPanelDeltaField[]).map(key => panelTarget(key)),
])

export const AFFIX_TARGET_BRANCH_GROUPS = groupAttributes([
  ...[...panelIds].filter(id => !isAffixPanelTargetHiddenFromPicker(id)).map(opt),
  ...AFFIX_GAIN_FIELDS.map(field => opt(gainTarget(field))),
])

export const AFFIX_KNOWN_TARGET_IDS: ReadonlySet<string> = new Set(
  AFFIX_TARGET_BRANCH_GROUPS.flatMap((item) => item.options.map((option) => option.id)),
)

export function affixTargetTiming(target: string): AffixTargetTiming {
  return target.startsWith('gain:') ? 'gain' : 'panel'
}

export function findAffixTargetBranchGroup(target: string): AffixTargetBranchGroup | undefined {
  return AFFIX_TARGET_BRANCH_GROUPS.find((item) =>
    item.options.some((option) => option.id === target),
  )
}

export function groupsForAffixTargetTiming(timing: AffixTargetTiming): AffixTargetBranchGroup[] {
  return AFFIX_TARGET_BRANCH_GROUPS.map((item) => ({
    ...item,
    options: item.options.filter((option) => option.id.startsWith(`${timing}:`)),
  })).filter((item) => item.options.length > 0)
}

function fieldOfTarget(target: string): string {
  const index = target.indexOf(':')
  return index === -1 ? target : target.slice(index + 1)
}

/** 切时机：尽量留在同一 2 级组；字段名对得上就切到对应叶子。 */
export function pickAffixTargetForTiming(
  current: string,
  timing: AffixTargetTiming,
): AffixLibraryEntryTarget {
  const groups = groupsForAffixTargetTiming(timing)
  const defaultLeaf = groups[0]?.options[0]
  if (!defaultLeaf) {
    return (current.startsWith(`${timing}:`) ? current : 'panel:atkPercent') as AffixLibraryEntryTarget
  }
  const currentGroup = findAffixTargetBranchGroup(current)
  const pool =
    (currentGroup && groups.find((item) => item.id === currentGroup.id)?.options) ||
    groups[0]?.options ||
    [defaultLeaf]
  const field = fieldOfTarget(current)
  return pool.find((option) => fieldOfTarget(option.id) === field)?.id ?? defaultLeaf.id
}

/** 表内只读摘要：时机 · 2 级组 · 叶子 */
export function affixTargetPickerSummary(target: string): string {
  const timingLabel =
    AFFIX_TARGET_TIMING_OPTIONS.find((item) => item.id === affixTargetTiming(target))?.label ?? ''
  const groupLabel = findAffixTargetBranchGroup(target)?.label ?? ''
  const leafLabel = affixTargetLabel(target as AffixLibraryEntryTarget)
  return [timingLabel, groupLabel, leafLabel].filter(Boolean).join(' · ')
}
