import { buildOptimalEvalContext } from './optimalAffixAlloc'
import { loadoutProblem } from './theoryLoadout'
import { skillReferenceId } from '@shared/skillFlowArchive.js'
import { restoreFifthElement } from './driveDiscBuild'
import type { AgentPanelSources, FlowBuffOverride, SchemeSlot } from '@/types/damageCalcHistory'
import { normalizeAffixDriveDiscMainStats } from '@/types/calculatorPanel'
import { computeExternalPanelFromTeamSlot, restoreAffixPanelPrecision } from '@/utils/affixPanelCalc'
import { isWengineProfessionMatch } from '@/utils/calculatorUi'
import { AGENT_PANEL_SOURCE_LABELS, normalizeBlankAffixCounts, resolveActivePanelSourceKind } from '@/utils/agentPanelSources'
import {
  blockKeyOfCollected, buildDefaultBuffSelection, collectAllBuffEffects, createEmptyMultiSlotBuffSelection,
  mergeDefaultBuffSelectionIntoMulti, resolveBuffSelectionForSlot, syncTeamProfessionAutoEnabled,
} from '@/utils/panelBuffCalc'
import { snapshotCalculationInput } from '@/utils/reactiveUnwrap'
import { type ResolveFlowOptions, buildGenericPanelSkillContext, checkResolvedFlow, resolveFlow } from '@/utils/resolvedHit'
import { createBuffCalculationRuntime, type BuffCalculationRuntimeInput } from '@/utils/skillFlowCalculation'
import { buildSkillFlowDamageAnalysis } from '@/utils/skillFlowDamageAnalysis'
import { clampSkillTalentLevel, fillSkillTalentLevels, SKILL_TALENT_LEVEL_KEYS, skillTalentLevelBoundsForRank } from '@/utils/skillTalentLevels'

export interface FixedDamageComparisonRow {
  id: string
  comparisonMode: 'rank' | 'wengine' | 'refine'
  rank: number
  wengineId: string
  refine: number
  flowId: string
}

export interface FixedDamageComparisonFlow {
  id: string
  name: string
  slots: SchemeSlot[]
  // Only the flow whose inputs proved this result valid can reuse the captured override.
  panelOverride?: Pick<BuffCalculationRuntimeInput, 'mainExternal' | 'sourceExtraGains'>
  panelNotice?: string
}

export interface FixedDamageComparisonInputs {
  context: Omit<BuffCalculationRuntimeInput['contextInput'], 'hits'>
  panelSources: Record<string, AgentPanelSources>
  flows: FixedDamageComparisonFlow[]
  staggerPhase: BuffCalculationRuntimeInput['staggerPhase']
  globalDamageKind: BuffCalculationRuntimeInput['globalDamageKind']
  skills: Record<string, NonNullable<ReturnType<Parameters<typeof resolveFlow>[0]['findSkill']>>>
  skillGroups: Record<string, NonNullable<ReturnType<NonNullable<Parameters<typeof resolveFlow>[0]['findSkillGroup']>>>>
}

export function captureComparisonSkills(
  flows: FixedDamageComparisonFlow[],
  directory: Required<Pick<ResolveFlowOptions, 'findSkill' | 'findSkillGroup'>>,
) {
  const skills: FixedDamageComparisonInputs['skills'] = Object.create(null)
  const skillGroups: FixedDamageComparisonInputs['skillGroups'] = Object.create(null)
  function captureSkill(value: string | null | undefined) {
    const id = skillReferenceId(value)
    if (!id || Object.hasOwn(skills, id)) return
    const skill = directory.findSkill(id)
    if (skill) skills[id] = skill
  }
  for (const flow of flows) for (const slot of flow.slots) for (const prepared of slot.prepared) {
    captureSkill(prepared.skillId)
    const groupId = skillReferenceId(prepared.skillGroupId)
    if (!groupId || Object.hasOwn(skillGroups, groupId)) continue
    const group = directory.findSkillGroup(groupId)
    if (!group) continue
    skillGroups[group.id] = group
    for (const member of group.members) captureSkill(member.skillId)
  }
  return { skills, skillGroups }
}

export function prepareFixedDamageComparison(
  inputs: FixedDamageComparisonInputs, testSlotIndex: number, row: FixedDamageComparisonRow,
  mode: 'fixed' | 'append' | 'reallocate' | 'rebuild' = 'fixed',
  attributeLabels?: Record<string, string>,
) {
  const context = {
    ...inputs.context, teamSlots: snapshotCalculationInput(inputs.context.teamSlots),
    slotBuffSelections: snapshotCalculationInput(inputs.context.slotBuffSelections),
  }
  // 独立对比可直接读取未在计算页打开过的旧方案。先按原装备核对副本，再换音擎或试算。
  for (const member of context.teamSlots) {
    const source = inputs.panelSources[member.agentId]
    const kind = resolveActivePanelSourceKind(source)
    if (kind) member.usesImportedPanel = kind === 'imported'
    if (kind === 'affixDerived') {
      const owner = context.agents.find(agent => agent.id === member.agentId)
      member.discBuild = restoreFifthElement(member.discBuild, source?.affixDriveDiscMainStats?.slot5MainStat, owner?.element)
    }
    const saved = context.activeSlotPanels?.[member.agentId]
    if (kind !== 'affixDerived' || !saved || !source) continue
    const restored = restoreAffixPanelPrecision({
      ...context, slot: member, overrideAffix: {
        affixCounts: source.affixCounts,
        affixDriveDiscMainStats: normalizeAffixDriveDiscMainStats(source.affixDriveDiscMainStats),
      },
    }, saved)
    if (restored !== saved) context.activeSlotPanels = { ...context.activeSlotPanels, [member.agentId]: restored }
  }
  const slot = context.teamSlots[testSlotIndex]
  const originalId = slot?.agentId
  const testedAgent = context.agents.find(agent => agent.id === originalId)
  if (!slot || !originalId || !testedAgent) throw new Error('测试角色不存在，请重新选择')
  const flow = inputs.flows.find(candidate => candidate.id === row.flowId)
  if (!flow) throw new Error('绑定的流程已不可用，请重新选择')
  if (!Number.isInteger(row.rank) || row.rank < 0 || row.rank > 6) throw new Error('无效影画档位')
  const weaponId = row.wengineId || 'none'
  const selectedWeapon = context.wengines.find(weapon => weapon.id === weaponId)
  if (weaponId !== 'none' && !selectedWeapon) throw new Error('所选音擎不可用')
  if (weaponId !== 'none' && (!Number.isInteger(row.refine) || row.refine < 1 || row.refine > 5)) throw new Error('无效精炼档位')
  const rankChanged = slot.rank !== row.rank
  const weaponChanged = (slot.wengineId || 'none') !== weaponId
  const source = inputs.panelSources[originalId]
  const baseSourceKind = resolveActivePanelSourceKind(source)
  const mains = normalizeAffixDriveDiscMainStats(source?.affixDriveDiscMainStats)
  // 换音擎和重配都先用原装备核对已存面板。只改影画、精炼或追加词条无需重建原配装。
  if (weaponChanged || mode === 'reallocate' || mode === 'rebuild') {
    const original = buildOptimalEvalContext({ ...context, mainSlotIndex: testSlotIndex, driveDiscMainStats: mains })
    const problem = loadoutProblem(original, source, key => attributeLabels?.[key] ?? key)
    if (problem) throw new Error(weaponChanged ? problem + '本次无法换音擎。' : problem)
  }
  const newRefine = weaponId === 'none' ? 1 : row.refine
  const refineChanged = weaponId !== 'none' && slot.wengineRefine !== newRefine
  const levels = fillSkillTalentLevels(context.skillTalentLevelsByAgent?.[originalId], slot.rank)
  const offset = skillTalentLevelBoundsForRank(row.rank).min - skillTalentLevelBoundsForRank(slot.rank).min
  for (const key of SKILL_TALENT_LEVEL_KEYS) levels[key] = clampSkillTalentLevel(levels[key] + offset, row.rank)
  context.skillTalentLevelsByAgent = { ...context.skillTalentLevelsByAgent, [originalId]: levels }
  const replacedWeaponEffects = new Set<string>()
  const replacedWeaponBlocks = new Set<string>()
  if (weaponChanged) {
    context.teamSlots.forEach((member, index) => {
      if (!member.agentId) return
      for (const item of collectAllBuffEffects({ ...context, mainSlotIndex: index })) {
        if (!item.sourceKey.startsWith(`wengine-${testSlotIndex}-`)) continue
        replacedWeaponEffects.add(item.effect.id)
        replacedWeaponBlocks.add(blockKeyOfCollected(item))
      }
    })
    const selections = context.slotBuffSelections
    if (selections) {
      for (const state of [selections.team, ...Object.values(selections.bySlot)]) {
        for (const id of replacedWeaponEffects) {
          delete state.enabledIds[id]
          delete state.stacksByEffectId[id]
          if (state.manualTouchedIds) delete state.manualTouchedIds[id]
        }
      }
    }
  }
  Object.assign(slot, { rank: row.rank, wengineId: weaponId, wengineRefine: newRefine })

  // 固定配装和精炼对比始终从角色配置开始。精炼试算只优化测试角色。
  const useFlowCandidate = mode !== 'fixed' && row.comparisonMode !== 'refine'
  const candidate = useFlowCandidate ? flow.panelOverride : undefined
  let panelNotice = useFlowCandidate ? flow.panelNotice || '' : ''
  let mainExternal = candidate?.mainExternal ?? null
  let sourceExtraGains = candidate?.sourceExtraGains ?? []
  if (weaponChanged) {
    const counts = normalizeBlankAffixCounts(source!.affixCounts!)
    const changedPanel = computeExternalPanelFromTeamSlot({
      slot, agents: context.agents, wengines: context.wengines, driveDiscs: context.driveDiscs,
      overrideAffix: { affixCounts: counts, affixDriveDiscMainStats: mains },
    })
    context.activeSlotPanels = { ...context.activeSlotPanels, [originalId]: changedPanel }
  }

  if (mainExternal && context.mainSlotIndex === testSlotIndex && (rankChanged || refineChanged)) {
    // Existing optimized input is valid for the original formal run only.
    mainExternal = null
    sourceExtraGains = []
    panelNotice = '候选条件已变化，使用角色配置面板'
  }

  if (rankChanged || weaponChanged || refineChanged) {
    const selections = context.slotBuffSelections ?? createEmptyMultiSlotBuffSelection()
    context.teamSlots.forEach((member, index) => {
      if (!member.agentId) return
      const agent = context.agents.find(item => item.id === member.agentId)
      const effects = collectAllBuffEffects({
        ...context, mainSlotIndex: index,
        skillContext: buildGenericPanelSkillContext({ element: agent?.element, staggerPhase: inputs.staggerPhase ?? 'stagger' }),
      })
      mergeDefaultBuffSelectionIntoMulti(selections, index, effects, buildDefaultBuffSelection(effects))
      syncTeamProfessionAutoEnabled(selections, index, effects, context.teamSlots, context.agents)
    })
    context.slotBuffSelections = selections
    context.buffSelection = resolveBuffSelectionForSlot(selections, context.mainSlotIndex)
  }

  const flowOptions = {
    slots: flow.slots, teamSlots: context.teamSlots, skillTalentLevelsByAgent: context.skillTalentLevelsByAgent,
    findSkill: (id: string) => inputs.skills[id] ?? null, findSkillGroup: (id: string) => inputs.skillGroups[id] ?? null,
  }
  const resolved = resolveFlow(flowOptions)
  const problem = checkResolvedFlow(flowOptions, resolved)
  if (problem) throw new Error(problem)
  const { hits } = resolved
  if (replacedWeaponEffects.size > 0 || replacedWeaponBlocks.size > 0) {
    for (const hit of hits) {
      const override = hit.buffOverride
      if (!override) continue
      const removeReplacedValues = (entries: Record<string, number> | null | undefined) => entries
        ? Object.fromEntries(Object.entries(entries).filter(([id]) => !replacedWeaponEffects.has(id))) : entries
      // 实例 ID 含槽位而非装备 ID；不能把旧音擎的手填参数带到同 ID 的新音擎。
      hit.buffOverride = {
        ...override,
        disabledBlockIds: override.disabledBlockIds?.filter(id => !replacedWeaponBlocks.has(id)) ?? override.disabledBlockIds,
        disabledEffectIds: override.disabledEffectIds?.filter(id => !replacedWeaponEffects.has(id)) ?? override.disabledEffectIds,
        stacksByEffectId: removeReplacedValues(override.stacksByEffectId),
      } satisfies FlowBuffOverride
    }
  }
  const runtime = createBuffCalculationRuntime({
    contextInput: { ...context, hits }, externalPanelPolicy: 'configured', mainExternal, sourceExtraGains,
    staggerPhase: inputs.staggerPhase, globalDamageKind: inputs.globalDamageKind,
  })
  if (selectedWeapon && weaponId !== 'none' && !isWengineProfessionMatch(testedAgent.profession, selectedWeapon.profession)) {
    panelNotice = [panelNotice, '职业不匹配：只结算音擎基础与高级属性，不启用音擎增益'].filter(Boolean).join(' · ')
  }
  return {
    context, flow, hits, runtime, panelNotice, mainExternal, sourceExtraGains,
    sourceLabel: mainExternal && context.mainSlotIndex === testSlotIndex
      ? '当前词条结果'
      : baseSourceKind ? AGENT_PANEL_SOURCE_LABELS[baseSourceKind] : '角色配置',
  }
}

function* evaluateFixedDamageEvents(prepared: ReturnType<typeof prepareFixedDamageComparison>) {
  const { context, flow, hits, runtime } = prepared
  const totals: Record<string, number> = Object.create(null)
  const perHits: Record<string, number> = Object.create(null)
  const eventDetails = new Map<string, NonNullable<ReturnType<typeof runtime.getHitDetail>>>()
  for (const hit of hits) {
    yield
    if (hit.count === 0) { totals[hit.id] = 0; perHits[hit.id] = 0; continue }
    const nums = runtime.getHitNumbers(hit)
    if (!nums || !Number.isFinite(nums.total) || !Number.isFinite(nums.perHit) || nums.total < 0 || nums.perHit < 0) {
      throw new Error(`事件「${hit.skill.name}」未能结算，请检查面板和招式`)
    }
    totals[hit.id] = nums.total
    perHits[hit.id] = nums.perHit
    const detail = runtime.getHitDetail(hit)
    if (!detail || Math.abs(detail.evaluation.total - nums.total) > 1e-9 * Math.max(1, nums.total)) {
      throw new Error(`事件「${hit.skill.name}」的统计和详情不一致`)
    }
    eventDetails.set(hit.id, detail)
  }
  const analysis = buildSkillFlowDamageAnalysis({ slotCount: context.teamSlots.length, slots: flow.slots, hits, hitDamages: totals })
  if (analysis.lines.length !== hits.length) throw new Error('部分事件无法归入报告，未发布不完整合计')
  function detail(hitId: string) { return eventDetails.get(hitId) ?? null }
  return { flowName: flow.name, analysis, perHits, detail, sourceLabel: prepared.sourceLabel, panelNotice: prepared.panelNotice }
}

export function calculateFixedDamageComparisonRow(inputs: FixedDamageComparisonInputs, testSlotIndex: number, row: FixedDamageComparisonRow) {
  const events = evaluateFixedDamageEvents(prepareFixedDamageComparison(inputs, testSlotIndex, row))
  for (;;) {
    const step = events.next()
    if (step.done) return step.value
  }
}

export type FixedDamageComparisonResult = ReturnType<typeof calculateFixedDamageComparisonRow>

export async function calculateFixedDamageComparisonRowAsync(
  inputs: FixedDamageComparisonInputs, testSlotIndex: number, row: FixedDamageComparisonRow, signal: AbortSignal,
): Promise<FixedDamageComparisonResult | null> {
  if (signal.aborted) return null
  return calculatePreparedDamageComparisonAsync(prepareFixedDamageComparison(inputs, testSlotIndex, row), signal)
}

export async function calculatePreparedDamageComparisonAsync(
  prepared: ReturnType<typeof prepareFixedDamageComparison>, signal: AbortSignal,
): Promise<FixedDamageComparisonResult | null> {
  const events = evaluateFixedDamageEvents(prepared)
  let slice = performance.now()
  try {
    while (!signal.aborted) {
      const step = events.next()
      if (step.done) return step.value
      if (performance.now() - slice >= 8) {
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        slice = performance.now()
      }
    }
    return null
  } finally {
    events.return?.(undefined as never)
  }
}

export function damageComparisonDelta(current: number, baseline: number): string {
  if (baseline === 0) return current > 0 ? '从 0 增加' : '0.00%'
  const delta = (current - baseline) / baseline * 100
  return `${delta > 0 ? '+' : ''}${delta.toFixed(2)}%`
}
