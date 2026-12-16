import type { ExtraBuffGain } from '@/types/extraBuff'
import { createEmptyBuffEffect } from '@/utils/buffEffect'
import { normalizeBuffScopes } from '@/utils/buffScope'
import type { BuffStatKey } from '@/types/calculator'
import type { AffixCounts, PanelStats } from '@/types/calculatorPanel'
import { createEmptyAffixCounts } from '@/types/calculatorPanel'
import type { EffectExecutionPlan, EffectInstance } from '@/types/effectSpec'
import { adaptAffixLibraryEntry, type AllocatedAffix } from '@/utils/effectAdapters'
import { compileCollectedBuffs, compileEffectPlan } from '@/utils/effectCompiler'
import {
  applyPanelDeltas,
  isPanelDeltaField,
  type AffixDeltaMap,
  type AffixLibraryEntry,
  type AffixPanelDeltaBases,
} from '@/utils/affixLibrary'
import {
  collectAllBuffEffects,
  computePanelStages,
  type PanelBuffBreakdown,
  type PanelCalcContext,
} from '@/utils/panelBuffCalc'
import { AFFIX_VALUE_PER_COUNT } from '@/utils/affixPanelCalc'

export interface PanelPipelineResult {
  externalPanel: PanelStats
  /** skipConvert 之后、转模之前 */
  preConvertPanel: PanelStats
  finalBreakdown: PanelBuffBreakdown
  plan: EffectExecutionPlan
}

/**
 * 分阶段编排：与 `computeFinalPanel` 同一入口 `computePanelStages`。
 * 目录 Buff 从 `collectAllBuffEffects` 编来源；本函数附上 EffectPlan。
 */
export function runPanelPipeline(
  rawExternalPanel: PanelStats,
  ctx: PanelCalcContext,
  options?: { includeDetails?: boolean },
): PanelPipelineResult {
  const stages = computePanelStages(rawExternalPanel, ctx, options)
  const plan = compileCollectedBuffs([...collectAllBuffEffects(ctx)])
  return {
    externalPanel: stages.externalPanel,
    preConvertPanel: stages.preConvertPanel,
    finalBreakdown: stages.finalBreakdown,
    plan,
  }
}

export interface PanelNumericSnapshot {
  atk: number
  hp: number
  def: number
  critRate: number
  critDmg: number
  dmgBonus: number
  penRate: number
  pen: number
  resPen: number
  reduceDefense: number
  mastery: number
  impact: number | null
  anomalyControl: number | null
  energyRegen: number | null
}

export function snapshotPanel(panel: PanelStats): PanelNumericSnapshot {
  return {
    atk: panel.atk,
    hp: panel.hp,
    def: panel.def,
    critRate: panel.critRate,
    critDmg: panel.critDmg,
    dmgBonus: panel.dmgBonus,
    penRate: panel.penRate,
    resPen: panel.resPen,
    reduceDefense: panel.reduceDefense,
    pen: panel.pen,
    mastery: panel.mastery,
    impact: panel.impact,
    anomalyControl: panel.anomalyControl,
    energyRegen: panel.energyRegen,
  }
}

export function diffSnapshots(
  a: PanelNumericSnapshot,
  b: PanelNumericSnapshot,
  eps = 1e-6,
): string[] {
  const diffs: string[] = []
  for (const key of Object.keys(a) as (keyof PanelNumericSnapshot)[]) {
    const left = a[key]
    const right = b[key]
    if (left == null || right == null ? left !== right : Math.abs(left - right) > eps) {
      diffs.push(`${key}: ${a[key]} vs ${b[key]}`)
    }
  }
  return diffs
}

export function allocateAffixEffects(
  entries: AffixLibraryEntry[],
  rollsByEntryId: Record<string, number>,
): AllocatedAffix[] {
  const allocated: AllocatedAffix[] = []
  for (const entry of entries) {
    const item = adaptAffixLibraryEntry(entry, rollsByEntryId[entry.id] ?? 0)
    if (item) allocated.push(item)
  }
  return allocated
}

export function applyAllocatedAffixEffects(
  baseExternal: PanelStats,
  allocated: AllocatedAffix[],
  bases: AffixPanelDeltaBases,
  applySlot: number,
): {
  counts: AffixCounts
  external: PanelStats
  extraGains: ExtraBuffGain[]
  plan: EffectExecutionPlan
} {
  const counts = createEmptyAffixCounts()
  const panelDeltas: AffixDeltaMap = {}
  const extraGains: ExtraBuffGain[] = []
  const effectInstances: EffectInstance[] = []

  for (const item of allocated) {
    if (item.type === 'count') {
      panelDeltas[item.statKey] =
        (panelDeltas[item.statKey] ?? 0) +
        item.equivalentRolls * AFFIX_VALUE_PER_COUNT[item.statKey]
      continue
    }
    const inst = item.instance
    effectInstances.push(inst)
    if (inst.stage === 'external' && isPanelDeltaField(inst.stat)) {
      const field = inst.stat
      panelDeltas[field] = (panelDeltas[field] ?? 0) + inst.magnitude
      continue
    }
    extraGains.push({
      id: inst.instanceId,
      name: inst.displayName ?? '词条增益',
      applySlot: applySlot as import('@/types/extraBuff').ExtraBuffApplySlot,
      sourceSlot: 0,
      effects: [
        createEmptyBuffEffect({
          stat: inst.stat as BuffStatKey,
          kind: 'fixed',
          value: inst.magnitude,
          applyTarget: 'self',
          applySituation: inst.conditions.applySituation ?? 'global',
          scope: normalizeBuffScopes(
            inst.conditions.scope ?? (inst.conditions.skillTargets?.length ? 'skill' : 'general'),
          ),
          skillTargets: inst.conditions.skillTargets ?? undefined,
          enabledDefault: true,
        }),
      ],
    })
  }

  return {
    counts,
    external: applyPanelDeltas(baseExternal, panelDeltas, bases),
    extraGains,
    plan: compileEffectPlan(effectInstances),
  }
}
