import type { DamageCalcTeamSlotSnapshot } from '@/types/damageCalcHistory'
import { normalizeAffixDriveDiscMainStats, fillPanelStatsDefaults, resetSchemeExcludedPanelFields } from '@/types/calculatorPanel'
import { restoreAffixPanelPrecision } from './affixPanelCalc'
import { restoreFifthElement } from './driveDiscBuild'
import { backfillImportedConvertBaked, type ImportedConvertBakedBackfillInput } from './panelImportConvertBaked'
import { fillSkillTalentLevels } from './skillTalentLevels'

// team 是刚从快照深拷贝出的三槽副本。先补齐各槽技能，再按原队伍核对折算。
export function restoreSlotConfiguration(
  team: DamageCalcTeamSlotSnapshot[],
  catalog: Omit<ImportedConvertBakedBackfillInput, 'teamSlots'>,
) {
  const context = { ...catalog, teamSlots: team }
  for (const slot of team) {
    if (slot.skillTalentLevels) slot.skillTalentLevels = fillSkillTalentLevels(slot.skillTalentLevels, slot.rank)
  }
  for (const [index, slot] of team.entries()) {
    const sources = backfillImportedConvertBaked(context, index)
    if (!sources) continue
    slot.panelSources = sources
    for (const key of ['importedPanel', 'affixDerivedPanel'] as const) {
      const panel = sources[key]
      if (panel) sources[key] = resetSchemeExcludedPanelFields(fillPanelStatsDefaults(panel))
    }
    if (sources.affixDriveDiscMainStats || (sources.affixDerivedPanel && sources.affixCounts)) {
      sources.affixDriveDiscMainStats = normalizeAffixDriveDiscMainStats(sources.affixDriveDiscMainStats)
    }
    if (!sources.affixDerivedPanel) continue
    const owner = catalog.agents.find(agent => agent.id === slot.agentId)
    slot.discBuild = restoreFifthElement(slot.discBuild, sources.affixDriveDiscMainStats?.slot5MainStat, owner?.element)
    sources.affixDerivedPanel = restoreAffixPanelPrecision({
      slot, ...context,
      overrideAffix: { affixCounts: sources.affixCounts, affixDriveDiscMainStats: normalizeAffixDriveDiscMainStats(sources.affixDriveDiscMainStats) },
    }, sources.affixDerivedPanel)
  }
}
