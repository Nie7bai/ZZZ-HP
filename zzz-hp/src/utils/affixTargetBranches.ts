import { attributeTiming, attributeTimings, groupsForTiming, groupAttributes, type AttributeTiming, type AttributeCategory } from './attributeCategories'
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

export type AffixTargetTiming = AttributeTiming

export interface AffixTargetBranchOption {
  id: AffixLibraryEntryTarget
  label: string
}

export type AffixTargetBranchGroup = AttributeCategory<AffixTargetBranchOption>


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


export function findAffixTargetBranchGroup(target: string): AffixTargetBranchGroup | undefined {
  return AFFIX_TARGET_BRANCH_GROUPS.find((item) =>
    item.options.some((option) => option.id === target),
  )
}

export function groupsForAffixTargetTiming(timing: AffixTargetTiming): AffixTargetBranchGroup[] {
  return groupsForTiming(AFFIX_TARGET_BRANCH_GROUPS, timing)
}

/** 表内只读摘要：时机 · 2 级组 · 叶子 */
export function affixTargetPickerSummary(target: string): string {
  const timingLabel =
    attributeTimings.find((item) => item.id === attributeTiming(target))?.label ?? ''
  const groupLabel = findAffixTargetBranchGroup(target)?.label ?? ''
  const leafLabel = affixTargetLabel(target as AffixLibraryEntryTarget)
  return [timingLabel, groupLabel, leafLabel].filter(Boolean).join(' · ')
}
