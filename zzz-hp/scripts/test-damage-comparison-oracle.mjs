import { createEmptyBuffEffect, packFromBlocks } from '../src/utils/buffEffect.ts'
import { blockKeyOfCollected, collectAllBuffEffects, createEmptyMultiSlotBuffSelection, setBuffEffectEnabled } from '../src/utils/panelBuffCalc.ts'
import { createEmptySelfTeamBuffs, createEmptyWengineAdvancedStats } from '../src/utils/calculatorUi.ts'
import { captureComparisonSkills, calculateFixedDamageComparisonRow, calculateFixedDamageComparisonRowAsync, damageComparisonDelta } from '../src/utils/fixedDamageComparison.ts'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'
import { createDefaultAffixDriveDiscMainStats, createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'

import assert from 'node:assert/strict'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { resolveFlow } from '../src/utils/resolvedHit.ts'

export const preparation = [{ id: 'shared', skillId: 'event-skill', skillSource: 'custom' }]
export const flowA = [{ id: 'strike', ownerAgentId: 'owner', preparedId: 'shared', count: 1, critMode: 'expected', staggerPhase: 'stagger' }]
export const flowB = [{ ...flowA[0], count: 2 }]
export const fixture = eventFixture({
  damageType: 'normal', effects: [], prepared: preparation, flow: flowA,
  skillDefinition: { multiplierMode: 'growth', multiplierTalentLevelKey: 'basic', damagePercentage: 10000, damagePercentageGrowth: 1000 },
})
export function formalResult(rank, count, overrides = {}) {
  const teamSlots = fixture.teamSlots.map((slot, index) => index === 0
    ? { ...slot, rank, ...overrides.slot } : { ...slot })
  const basic = [8, 8, 8, 10, 10, 12, 12][rank]
  const skillTalentLevelsByAgent = { owner: { basic }, power: { basic: 7 } }
  const { hits } = resolveFlow({
    teamSlots, slots: [{ prepared: preparation, flow: count === 1 ? flowA : flowB }],
    findSkill: id => id === fixture.skill.id ? fixture.skill : null, skillTalentLevelsByAgent,
  })
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, { contextInput: {
    teamSlots, skillTalentLevelsByAgent, hits, ...overrides.contextInput,
  } }))
  return hits.map(hit => {
    const numbers = runtime.getHitNumbers(hit)
    const detail = runtime.getHitDetail(hit)
    assert.ok(numbers && detail && numbers.total > 0)
    assert.equal(numbers.total, detail.evaluation.total)
    return { hitId: hit.id, count: hit.count, perHit: numbers.perHit, total: numbers.total }
  })
}

const oracle = Array.from({ length: 7 }, (_, rank) => formalResult(rank, rank === 6 ? 2 : 1))
assert.equal(oracle[1][0].total, oracle[0][0].total)
assert.ok(oracle[3][0].total > oracle[2][0].total)
assert.equal(oracle[6][0].total, oracle[5][0].total * 2)
for (let rank = 6; rank >= 0; rank--) assert.deepEqual(formalResult(rank, rank === 6 ? 2 : 1), oracle[rank])
console.log('PASS independent single-run baseline: all seven ranks, alternate flow, reversed order')

const makeSlots = flow => [{ prepared: preparation, flow }, { prepared: [], flow: [] }, { prepared: [], flow: [] }]
const context = eventRuntimeInput(fixture, { contextInput: {
  skillTalentLevelsByAgent: { owner: { basic: 8 }, power: { basic: 7 } },
} }).contextInput
const comparison = {
  context, skills: { [fixture.skill.id]: fixture.skill }, skillGroups: {},
  panelSources: { owner: { active: 'imported', importedPanel: fixture.panels.owner } },
  flows: [
    { id: 'a', name: '测试流程 A', slots: makeSlots(flowA) },
    { id: 'b', name: '测试流程 B', slots: makeSlots(flowB) },
    { id: 'bad', name: '坏流程', slots: makeSlots([{ ...flowA[0], preparedId: 'absent' }]) },
  ],
}
// 固定对比必须从页面引用找到招式与组，不能预填已解析的字典掩盖查找失败。
for (const reference of [{ skillId: ' event-skill ' }, { skillGroupId: ' group ' }]) {
  const group = { id: 'group', members: [{ order: 1, skillId: fixture.skill.id, count: 1 }] }
  const lookup = {
    findSkill: id => id === fixture.skill.id ? fixture.skill : null,
    findSkillGroup: id => id === group.id ? group : null,
  }
  const slots = [{ prepared: [{ id: 'shared', skillSource: 'preset', ...reference }], flow: flowA }]
  const flows = [{ id: 'a', name: 'A', slots }]
  const { hits } = resolveFlow({ slots, teamSlots: context.teamSlots, ...lookup })
  assert.equal(hits.length, 1)
  const captured = captureComparisonSkills(flows, lookup)
  const result = calculateFixedDamageComparisonRow({ ...comparison, ...captured, flows }, 0,
    { id: 'test', rank: 0, comparisonMode: 'rank', wengineId: 'none', refine: 1, flowId: 'a' })
  assert.equal(result.analysis.lines[0].total, oracle[0][0].total)
  assert.equal(result.detail(hits[0].id).evaluation.total, oracle[0][0].total)
}

const serialized = JSON.stringify(comparison)
for (const rank of [6, 0, 1, 2, 3, 4, 5, 6]) {
  const result = calculateFixedDamageComparisonRow(comparison, 0, {
    id: String(rank), rank, wengineId: 'none', refine: 1, flowId: rank === 6 ? 'b' : 'a',
  })
  assert.deepEqual(result.analysis.lines.map(({ hit, total }) => ({
    hitId: hit.id, count: hit.count, perHit: result.perHits[hit.id], total,
  })), oracle[rank])
  assert.equal(result.detail('strike').evaluation.total, oracle[rank][0].total)
}
assert.equal(JSON.stringify(comparison), serialized, 'does not mutate baseline, teammates, or flow')
assert.throws(() => calculateFixedDamageComparisonRow(comparison, 0, {
  id: 'bad', rank: 0, wengineId: 'none', refine: 1, flowId: 'bad',
}), /准备招式/)

const weapons = [
  { id: 'alpha', name: 'Alpha', profession: '强攻', baseAtk: 500, advancedStats: { ...createEmptyWengineAdvancedStats(), atkPercent: 20 }, fixedBuffs: createEmptySelfTeamBuffs(), refinementBuffs: [] },
  { id: 'bravo', name: 'Bravo', profession: '强攻', baseAtk: 750, advancedStats: { ...createEmptyWengineAdvancedStats(), critRate: 18 }, fixedBuffs: createEmptySelfTeamBuffs(), refinementBuffs: [] },
]
const driveDiscMainStats = createDefaultAffixDriveDiscMainStats()
const affixCounts = createEmptyAffixCounts()
affixCounts.critRate = 3
const originalSlot = { ...context.teamSlots[0], wengineId: 'alpha' }
const teamSlots = [originalSlot, ...context.teamSlots.slice(1)]
const takePanel = slot => computeExternalPanelFromTeamSlot({
  slot, agents: context.agents, wengines: weapons, driveDiscs: context.driveDiscs,
  overrideAffix: { affixCounts, affixDriveDiscMainStats: driveDiscMainStats },
})
const originalPanel = takePanel(originalSlot)
const weaponComparison = { ...comparison,
  context: { ...context, teamSlots, wengines: weapons, activeSlotPanels: { ...context.activeSlotPanels, owner: originalPanel } },
  panelSources: { owner: { active: 'affixDerived', affixDerivedPanel: originalPanel, affixCounts,
    affixDriveDiscMainStats: driveDiscMainStats } },
}
for (const [wengineId, refine] of [['alpha', 1], ['bravo', 5]]) {
  const targetSlot = { ...originalSlot, wengineId, wengineRefine: refine }
  const expected = formalResult(0, 1, { slot: targetSlot, contextInput: {
    wengines: weapons, activeSlotPanels: { ...context.activeSlotPanels, owner: takePanel(targetSlot) },
  } })[0]
  const report = calculateFixedDamageComparisonRow(weaponComparison, 0, { id: wengineId, rank: 0, wengineId, refine, flowId: 'a' })
  assert.equal(report.analysis.total, expected.total)
  assert.equal(report.perHits.strike, expected.perHit)
}
assert.throws(() => calculateFixedDamageComparisonRow({
  ...weaponComparison, panelSources: comparison.panelSources,
}, 0, { id: 'bravo', rank: 0, wengineId: 'bravo', refine: 5, flowId: 'a' }), /缺少当前生效的词条/)
const compareWeapon = hpFlat => calculateFixedDamageComparisonRow({
  ...weaponComparison, panelSources: { owner: { ...weaponComparison.panelSources.owner, affixCounts: { ...affixCounts, hpFlat, pen: 3 } } },
}, 0, { id: 'bravo', rank: 0, wengineId: 'bravo', refine: 5, flowId: 'a' })
assert.equal(compareWeapon('').analysis.total, compareWeapon(0).analysis.total)
const partialSource = structuredClone(weaponComparison.panelSources)
partialSource.owner.affixDerivedPanel.pen = 27
delete partialSource.owner.affixCounts.pen
assert.throws(() => calculateFixedDamageComparisonRow({
  ...weaponComparison, panelSources: partialSource,
}, 0, { id: 'bravo', rank: 0, wengineId: 'bravo', refine: 5, flowId: 'a' }), /副词条不完整/)
assert.equal(damageComparisonDelta(0, 0), '0.00%')
assert.equal(damageComparisonDelta(10, 0), '从 0 增加')
assert.equal(damageComparisonDelta(0, 10), '-100.00%')
console.log('PASS batch parity: 7 ranks, 2 weapons, retained formal details, invalid flow isolation, unchanged source')


{
  // 两把武器允许使用同一个原始效果/效果块 ID，换装不能沿用旧武器的禁用选项。
  const reusablePack = value => packFromBlocks([{ id: 'same-block', name: '同名效果块', effects: [
    createEmptyBuffEffect({ id: 'same-effect', applyTarget: 'self', stat: 'atk', value, enabledDefault: true }),
  ] }])
  const collidingWeapons = weapons.map((weapon, index) => ({
    ...weapon, fixedBuffs: reusablePack(100 + 100 * index),
    refinementBuffs: Array.from({ length: 5 }, (_, refine) => packFromBlocks([{ id: 'refine-only', name: '精炼',
      effects: [createEmptyBuffEffect({ id: 'refine-effect', applyTarget: 'self', stat: 'atk', value: 10 + 10 * refine, enabledDefault: true })],
    }])),
  }))
  const selections = createEmptyMultiSlotBuffSelection()
  const oldEffect = collectAllBuffEffects({ ...weaponComparison.context, wengines: collidingWeapons })
    .find(item => item.sourceKey === 'wengine-0-fixed')
  assert.ok(oldEffect)
  setBuffEffectEnabled(selections, 0, oldEffect.effect.id, oldEffect.effect.applyTarget, false)
  const variant = {
    ...weaponComparison,
    context: { ...weaponComparison.context, wengines: collidingWeapons, slotBuffSelections: selections },
    flows: [{ id: 'a', name: '测试流程 A', slots: makeSlots([
      { ...flowA[0], buffOverrides: { disabledEffectIds: [oldEffect.effect.id], disabledBlockIds: [blockKeyOfCollected(oldEffect)] } },
    ]) }],
  }
  const fixedRow = { id: 'a', rank: 0, wengineId: 'bravo', refine: 5, flowId: 'a' }
  const targetSlot = { ...originalSlot, wengineId: 'bravo', wengineRefine: 5 }
  const expected = formalResult(0, 1, { slot: targetSlot, contextInput: {
    wengines: collidingWeapons, activeSlotPanels: { ...context.activeSlotPanels, owner: takePanel(targetSlot) },
  } })[0].total
  assert.equal(calculateFixedDamageComparisonRow(variant, 0, fixedRow).analysis.total, expected)
  assert.ok(calculateFixedDamageComparisonRow(variant, 0, { ...fixedRow, refine: 1 }).analysis.total < expected)
  const controller = new AbortController()
  controller.abort()
  assert.equal(await calculateFixedDamageComparisonRowAsync(variant, 0, fixedRow, controller.signal), null)
  assert.equal((await calculateFixedDamageComparisonRowAsync(variant, 0, fixedRow, new AbortController().signal)).analysis.total, expected)
  const offProfession = { ...variant, context: { ...variant.context,
    wengines: collidingWeapons.map(weapon => weapon.id === 'bravo' ? { ...weapon, profession: '支援' } : weapon),
  } }
  const mismatched = calculateFixedDamageComparisonRow(offProfession, 0, fixedRow)
  assert.match(mismatched.panelNotice, /职业不匹配/)
  assert.ok(mismatched.analysis.total < expected)
  console.log('PASS weapon identity: reused IDs do not inherit old weapon state; refine level affects damage; abort safe')
}
