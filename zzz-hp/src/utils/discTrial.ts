import { createBuffCalculationRuntime, type BuffCalculationRuntimeInput } from './skillFlowCalculation'
import { computeExternalPanelFromTeamSlot } from './affixPanelCalc'
import { discInputs, discSelection, discBuildError, type DiscBuild } from './driveDiscBuild'
import { uniqueEquippedDiscs } from './discInventory'
import { resolveBuffSelectionForSlot, type MultiSlotBuffSelection } from './panelBuffCalc'
import { snapshotCalculationInput } from './reactiveUnwrap'

export type DiscTrial = (build: DiscBuild) => { before: number; after: number }
type Context = BuffCalculationRuntimeInput['contextInput']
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
  const error = discBuildError(build)
  if (error) throw Error(error)
  if (!original.hits?.length) throw Error('当前流程没有可计算的出手')
  const { fourPieceDriveDiscId, twoPieceDriveDiscId } = discSelection(build.pieces)
  const candidate = { ...slot, discBuild: build, fourPieceDriveDiscId, twoPieceDriveDiscId }
  const teamSlots = original.teamSlots.map((s, i) => (i === index ? candidate : s))
  if (!uniqueEquippedDiscs(teamSlots)) throw Error('该盘已由队友穿戴')
  const mains = discInputs(build.pieces)
  const external = computeExternalPanelFromTeamSlot({ ...original, slot: candidate })
  const slotBuffSelections = snapshotCalculationInput(original.slotBuffSelections)
  if (slotBuffSelections) sync(teamSlots, slotBuffSelections)
  const next = {
    ...original,
    teamSlots,
    slotBuffSelections,
    driveDiscMainStats: index === original.mainSlotIndex ? mains : original.driveDiscMainStats,
    activeSlotPanels: { ...original.activeSlotPanels, [slot.agentId]: external },
    buffSelection: slotBuffSelections
      ? resolveBuffSelectionForSlot(slotBuffSelections, original.mainSlotIndex)
      : original.buffSelection,
  }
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
