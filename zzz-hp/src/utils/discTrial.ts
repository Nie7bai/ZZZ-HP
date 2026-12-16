import { createBuffCalculationRuntime, type BuffCalculationRuntimeInput } from './skillFlowCalculation'
import { computeExternalPanelFromTeamSlot } from './affixPanelCalc'
import { discInputs, discSelection, discBuildError, type DiscBuild } from './driveDiscBuild'
import { uniqueEquippedDiscs } from './discInventory'
import { resolveBuffSelectionForSlot, type MultiSlotBuffSelection } from './panelBuffCalc'
import type { AgentPanelSources } from '@/types/damageCalcHistory'
import { createEmptyAffixCounts } from '@/types/calculatorPanel'
import {
  resolveActivePanelSourceKind,
  writeAffixInputsIntoSource,
  writePanelSource,
} from './agentPanelSources'
import { snapshotCalculationInput } from './reactiveUnwrap'

export type DiscTrial = (build: DiscBuild) => { before: number; after: number }
type Context = BuffCalculationRuntimeInput['contextInput']
export type DiscAssignment = { index: number; build: DiscBuild }
export type SyncDiscBuffs = (team: Context['teamSlots'], selections: MultiSlotBuffSelection) => void
export function buildDiscTeam(
  original: Context,
  assignments: DiscAssignment[],
  sync: SyncDiscBuffs,
): Context {
  const teamSlots = original.teamSlots.slice()
  const activeSlotPanels = { ...original.activeSlotPanels }
  let driveDiscMainStats = original.driveDiscMainStats
  for (const { index, build } of assignments) {
    const slot = teamSlots[index]
    if (!slot?.agentId || slot.usesImportedPanel || !build.individual) throw Error('请先确认词条配置')
    const error = discBuildError(build)
    if (error) throw Error(error)
    const { fourPieceDriveDiscId, twoPieceDriveDiscId } = discSelection(build.pieces)
    const next = { ...slot, discBuild: build, fourPieceDriveDiscId, twoPieceDriveDiscId }
    teamSlots[index] = next
    activeSlotPanels[slot.agentId] = computeExternalPanelFromTeamSlot({ ...original, slot: next })
    if (index === original.mainSlotIndex) driveDiscMainStats = discInputs(build.pieces)
  }
  if (!uniqueEquippedDiscs(teamSlots)) throw Error('该盘已由队友穿戴')
  const slotBuffSelections = snapshotCalculationInput(original.slotBuffSelections)
  if (slotBuffSelections) sync(teamSlots, slotBuffSelections)
  return {
    ...original,
    teamSlots,
    activeSlotPanels,
    driveDiscMainStats,
    slotBuffSelections,
    buffSelection: slotBuffSelections
      ? resolveBuffSelectionForSlot(slotBuffSelections, original.mainSlotIndex)
      : original.buffSelection,
  }
}
export function applyDiscTeam(
  original: Context,
  slotPanels: Record<string, AgentPanelSources>,
  assignments: DiscAssignment[],
  sync: SyncDiscBuffs,
) {
  const next = buildDiscTeam(original, assignments, sync)
  const importedAt = Date.now()
  // 整队校验和面板构造全部成功后，才同步更新各槽位。
  const updates = assignments.map(({ index, build }) => {
    const slot = next.teamSlots[index]!
    const id = slot.agentId
    if (resolveActivePanelSourceKind(slotPanels[id]) !== 'affixDerived')
      throw Error('角色配置已变化，请重新求解')
    const panel = writePanelSource(slotPanels[id], 'affixDerived', next.activeSlotPanels![id]!, {
      importedAt,
      source: 'affix',
    })
    const sources = writeAffixInputsIntoSource(panel, {
      affixCounts: createEmptyAffixCounts(),
      affixDriveDiscMainStats: discInputs(build.pieces),
    })
    return { index, id, slot, sources }
  })
  for (const { index, id, slot, sources } of updates) {
    Object.assign(original.teamSlots[index]!, {
      discBuild: slot.discBuild,
      twoPieceDriveDiscId: slot.twoPieceDriveDiscId,
      fourPieceDriveDiscId: slot.fourPieceDriveDiscId,
    })
    slotPanels[id] = sources
  }
}
export function compareEquippedDiscs(
  input: BuffCalculationRuntimeInput,
  index: number,
  build: DiscBuild,
  sync: (team: Context['teamSlots'], selections: MultiSlotBuffSelection) => void,
) {
  const original = input.contextInput
  const slot = original.teamSlots[index]
  if (!slot?.agentId || slot.usesImportedPanel || !slot.discBuild?.individual || !build.individual)
    throw Error('请先确定导入原有逐盘配置')
  if (!original.hits?.length) throw Error('当前流程没有可计算的出手')
  const next = buildDiscTeam(original, [{ index, build }], sync)
  function total(contextInput: Context) {
    const runtime = createBuffCalculationRuntime({
      ...input,
      contextInput,
      externalPanelPolicy: 'configured',
      mainExternal: null,
      sourceExtraGains: [],
    })
    let sum = 0
    for (const hit of contextInput.hits ?? []) {
      if (hit.count === 0) continue
      const n = runtime.getHitNumbers(hit)
      if (!n || !Number.isFinite(n.total)) throw Error('无法结算 ' + hit.skill.name)
      sum += n.total
    }
    return sum
  }
  return { before: total(original), after: total(next) }
}
