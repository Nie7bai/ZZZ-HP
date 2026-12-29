import type { DamageCalcTeamSlotSnapshot } from '@/types/damageCalcHistory'
import { normalizeAffixDriveDiscMainStats, fillPanelStatsDefaults, resetSchemeExcludedPanelFields } from '@/types/calculatorPanel'
import { missingStoredPanelInputs } from '@shared/slotConfiguration.js'
import { inspectSavedAffixPanel } from './affixPanelCalc'
import { resolveActivePanelSourceKind } from './agentPanelSources'
import { discInputs, restoreFifthElement } from './driveDiscBuild'
import { backfillImportedConvertBaked, type ImportedConvertBakedBackfillInput } from './panelImportConvertBaked'
import { fillSkillTalentLevels } from './skillTalentLevels'

// team 是刚从快照深拷贝出的三槽副本。先补齐各槽技能，再按原队伍核对折算。
export function restoreSlotConfiguration(
  team: DamageCalcTeamSlotSnapshot[],
  catalog: Omit<ImportedConvertBakedBackfillInput, 'teamSlots'>,
) {
  const context = { ...catalog, teamSlots: team }
  const notices: string[] = []
  for (const [index, slot] of team.entries()) {
    for (const panel of [slot.panelSources?.importedPanel, slot.panelSources?.affixDerivedPanel]) {
      const missing = panel && missingStoredPanelInputs(panel)
      if (missing?.length) throw new Error('槽位 ' + (index + 1) + ' 面板缺少' + missing.join('、'))
    }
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
    if (slot.discBuild?.individual) {
      sources.affixDriveDiscMainStats = discInputs(slot.discBuild.pieces)
    } else if (sources.affixDriveDiscMainStats || (sources.affixDerivedPanel && sources.affixCounts)) {
      sources.affixDriveDiscMainStats = normalizeAffixDriveDiscMainStats(sources.affixDriveDiscMainStats)
    }
    if (!sources.affixDerivedPanel) continue
    const owner = catalog.agents.find(agent => agent.id === slot.agentId)
    slot.discBuild = restoreFifthElement(slot.discBuild, sources.affixDriveDiscMainStats?.slot5MainStat, owner?.element)
    const checked = inspectSavedAffixPanel({
      slot, ...context,
      overrideAffix: { affixCounts: sources.affixCounts, affixDriveDiscMainStats: normalizeAffixDriveDiscMainStats(sources.affixDriveDiscMainStats) },
    }, sources.affixDerivedPanel)
    const label = '槽位 ' + (index + 1) + ' 的词条面板'
    if (!checked) {
      notices.push(label + '缺少完整档数或装备资料，沿用原值，未重算。')
      continue
    }
    // 旧版直录换装备不会刷新备用的词条缓存。生效中的原配装仍须通过试算一致性校验。
    if (checked.mismatch && resolveActivePanelSourceKind(sources) !== 'imported') {
      notices.push(label + '与当前配装不一致，保留原值，请核对装备和词条后重新确认。')
      continue
    }
    sources.affixDerivedPanel = checked.panel
    if (checked.mismatch) notices.push(label + '与原记录不一致，已按当前配装重算，请核对。')
  }
  return notices
}
