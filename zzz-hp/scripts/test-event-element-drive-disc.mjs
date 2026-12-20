import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BUFFS_JSON } from './_paths.mjs'
import { AGENT_ELEMENTS } from '../src/constants/agentElements.ts'
import { buildAllocationRows } from '../src/utils/affixOptimizer.ts'
import { buildEventValueTips } from '../src/utils/eventDamageSourceTips.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { computeExternalPanelFromTeamSlot, restoreAffixPanelPrecision } from '../src/utils/affixPanelCalc.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { solveTheoryLoadout } from '../src/utils/theoryLoadout.ts'
import { buildTheoryEquipment } from '../src/utils/theoryEquipment.ts'
import { buildDiscTeam } from '../src/utils/discTrial.ts'
import { prepareFixedDamageComparison } from '../src/utils/fixedDamageComparison.ts'
import { optimizeDamageComparisonRow } from '../src/utils/damageComparisonOptimization.ts'
import { createBuffCalculationRuntime, evaluateSkillFlowHit } from '../src/utils/skillFlowCalculation.ts'
import { buildOptimalEvalContext, evaluateAffixCountsWithCacheInfo } from '../src/utils/optimalAffixAlloc.ts'
import { resolveEventElement } from '../src/utils/resolvedHit.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { roundCalc } from '../src/utils/calcNumberFormat.ts'
import { pairDamageBonus } from '../src/utils/discElementBonus.ts'
import {
  collectAllBuffEffects, createEmptyMultiSlotBuffSelection, ensureSlotSelfBuffSelection,
} from '../src/utils/panelBuffCalc.ts'

const { agents, skills, driveDiscs } = JSON.parse(readFileSync(BUFFS_JSON, 'utf8'))
const id = name => driveDiscs.find(d => d.name === name).id
const star = id('星之碑')
const wind = id('呼啸沙龙')
const fire = id('炎狱重金属')
const ice = id('极地重金属')
const phys = id('獠牙重金属')
const slot = (two, four = star, discBuild) => ({
  agentId: 'sunbringer', rank: 0, wengineId: 'none', wengineRefine: 1,
  twoPieceDriveDiscId: two, fourPieceDriveDiscId: four, discBuild,
})
const mains = { slot4MainStat: 'critDmg', slot5MainStat: 'dmgBonus', slot6MainStat: 'externalDefPercent' }
const counts = { ...createEmptyAffixCounts(), defPercent: 9 }
const input = gear => ({
  agents, driveDiscs, wengines: [], slot: gear,
  overrideAffix: { affixCounts: counts, affixDriveDiscMainStats: mains },
})
const panel = gear => computeExternalPanelFromTeamSlot(input(gear))
const restricted = new Map([
  ['呼啸沙龙', '风'], ['囚徒手记', '冰'], ['拂晓行纪', '以太'], ['极地重金属', '冰'],
  ['沧浪行歌', '物理'], ['流光咏叹', '以太'], ['混沌重金属', '以太'], ['炎狱重金属', '火'],
  ['獠牙重金属', '物理'], ['雷暴重金属', '电'],
])
for (const [name, element] of restricted) {
  for (const agent of agents.filter(a => ['火', '物理', '电', '冰', '风', '以太', '流明'].includes(a.element))) {
    const base = panel({ ...slot('none'), agentId: agent.id })
    const next = panel({ ...slot(id(name)), agentId: agent.id })
    assert.equal(next.dmgBonus - base.dmgBonus, element === agent.element ? 10 : 0, name + agent.name)
  }
}
assert.deepEqual(['none', wind, fire, ice].map(two => panel(slot(two)).dmgBonus), [30, 30, 40, 30])
assert.equal(panel(slot('none', wind)).dmgBonus, 30)
{
  const common = createEmptyBuffEffect({ stat: 'dmgBonus', value: 4 })
  const limited = createEmptyBuffEffect({ stat: 'dmgBonus', value: 10, elementFilter: ['风', '冰'] })
  const legacy = { twoPieceMods: { dmgBonus: 14 } }
  const flat = { ...legacy, twoPieceEffects: [common, limited] }
  const blocks = { ...flat, twoPieceEffects: [common], twoPieceEffectBlocks: [{ effects: [common, limited] }] }
  for (const disc of [flat, blocks]) {
    assert.deepEqual(['风', '冰', '物理', '流明', undefined].map(el => pairDamageBonus(disc, el)), [14, 14, 4, 4, 4])
  }
  assert.equal(pairDamageBonus(legacy, '电'), 14)
}
assert.equal(panel(slot(fire, fire)).dmgBonus, 40, '同套装不能计算两次')
const summary = { individual: false, pieces: [], extraPairs: [fire, ice] }
assert.equal(panel(slot(wind, 'none', summary)).dmgBonus, 40)
const skill = skills.find(s => s.agentId === 'sunbringer' && s.name === '普通攻击：斩棘·一段')
const automatic = s => resolveEventElement({ skill: s, ownerAgentId: s.agentId }, agents)
assert.equal(automatic(skills.find(s => s.name === '普通攻击：热身火花·一段')), '物理')
for (const n of ['一', '二', '三', '四']) {
  assert.equal(automatic(skills.find(s => s.name === '普通攻击：伏特速攻·' + n + '段')), n === '四' ? '电' : '物理')
}
function setup(gear, imported = false, definition = skill, effects = []) {
  const owner = testAgent('owner', { ...agents.find(a => a.id === 'sunbringer'), id: 'owner' })
  const fixture = eventFixture({
    agents: [owner, testAgent('power', { element: '冰' })], damageType: definition.damageType, effects,
    panels: { owner: panel(gear), power: makePanel({ atk: 1500, mastery: 190 }) },
    skillDefinition: { ...definition, agentId: 'owner', source: 'custom' },
  })
  fixture.teamSlots[0] = { ...gear, agentId: 'owner', usesImportedPanel: imported }
  const args = eventRuntimeInput(fixture, { contextInput: { driveDiscs, driveDiscMainStats: mains, isFengYu: true } })
  return { args, ctx: buildOptimalEvalContext(args.contextInput), hit: fixture.hits[0] }
}

{
  const samples = ['none', wind, fire, ice].map(two => {
    const { args, hit } = setup(slot(two))
    const runtime = createBuffCalculationRuntime(args)
    return [null, '物理'].map(elementOverride => runtime.getHitNumbers({ ...hit, elementOverride }).perHit)
  })
  const [base, air, flame, frost] = samples
  assert.ok(base[0] > 0 && base[1] > 0)
  assert.deepEqual(air, base)
  assert.deepEqual(frost, base)
  assert.equal(flame[1], base[1])
  assert.ok(flame[0] > base[0])
}
for (const [gear, expected] of [
  // 旧汇总档有五号增伤但没写元素，挽昼的五号盘只对火生效。
  [slot(wind), [30, 10, 0, 0]],
  [slot(fire), [40, 0, 0, 0]],
  [slot('none', wind), [30, 10, 0, 0]],
  [slot(wind, 'none', summary), [40, 10, 10, 0]],
  [slot(fire, star, { ...summary, extraPairs: [], element: '冰' }), [10, 0, 30, 0]],
  [slot(fire, wind, { ...summary, extraPairs: [], element: '火' }), [40, 10, 0, 0]],
]) {
  const { args, hit } = setup(gear)
  const runtime = createBuffCalculationRuntime(args)
  const original = args.contextInput.activeSlotPanels.owner.dmgBonus
  for (const [index, elementOverride] of [null, '风', '冰', '物理'].entries()) {
    const event = { ...hit, elementOverride }
    const numbers = runtime.getHitNumbers(event)
    const detail = runtime.getHitDetail(event).evaluation
    assert.equal(detail.external.dmgBonus, expected[index])
    assert.equal(detail.bonusExternalPanel.dmgBonus, expected[index])
    // 呼啸沙龙四件套另有独立的全属性 18% 增伤，不能随两件套一起过滤。
    const fourBonus = gear.fourPieceDriveDiscId === wind ? 18 : 0
    assert.equal(detail.finalPanel.dmgBonus, expected[index] + fourBonus)
    assert.equal(Object.values(detail.viewSnapshots).find(v => v.slotIndex === 0).externalPanel.dmgBonus, expected[index])
    assert.equal(numbers.perHit, detail.perHit)
    assert.equal(runtime.getHitNumbers(event).perHit, detail.perHit)
  }
  assert.equal(args.contextInput.activeSlotPanels.owner.dmgBonus, original)
}
{
  const { args, hit } = setup(slot(wind), true)
  const manual = createBuffCalculationRuntime(args)
  assert.equal(manual.getHitDetail({ ...hit, elementOverride: '风' }).evaluation.external.dmgBonus, 30)
  const dual = setup(slot(ice), false, { damageType: 'anomalyRelease', element: '物理' })
  const release = evaluateSkillFlowHit(dual.ctx, null, dual.hit, true)
  assert.equal(release.eventElement, '冰')
  assert.equal(release.bonusExternalPanel.dmgBonus, 10)
  assert.equal(evaluateSkillFlowHit(dual.ctx, null, { ...dual.hit, elementOverride: '火' }).bonusExternalPanel.dmgBonus, 30)
}
{
  const { ctx, hit } = setup(slot(phys), false, { ...skill, element: '物理' }, [
    createEmptyBuffEffect({ id: 'physical', stat: 'dmgBonus', value: 7, elementFilter: ['物理'], enabledDefault: true }),
  ])
  ctx.hits = [hit]
  const first = evaluateAffixCountsWithCacheInfo(ctx, createEmptyAffixCounts())
  assert.equal(evaluateSkillFlowHit(ctx, null, hit).finalPanel.dmgBonus, 17)
  assert.equal(evaluateAffixCountsWithCacheInfo(ctx, createEmptyAffixCounts()).cacheHit, true)
  hit.skill.element = '火'
  const second = evaluateAffixCountsWithCacheInfo(ctx, createEmptyAffixCounts())
  assert.equal(second.cacheHit, false)
  assert.ok(first.value.grandTotal < second.value.grandTotal)
  assert.equal(evaluateSkillFlowHit(ctx, null, hit).finalPanel.dmgBonus, 30)
}
{
  const { args, hit } = setup(slot(wind))
  const pieces = [wind, wind, fire, fire, ice, ice].map((setId, i) => ({
    id: 'disc-' + i, slot: i + 1, setId, rank: 'S', level: 15,
    subs: ['critDmg', 'atkPercent', 'mastery', 'pen'].map(key => ({ key, upgrades: 1 })),
    main: ['hpFlat', 'atkFlat', 'defFlat', 'critRate', 'dmgBonus', 'externalDefPercent'][i],
    element: i === 4 ? '冰' : undefined,
  }))
  const contextInput = buildDiscTeam(args.contextInput,
    [{ index: 0, build: { individual: true, extraPairs: [], pieces } }], () => {})
  const runtime = createBuffCalculationRuntime({ ...args, contextInput })
  for (const [elementOverride, expected] of [['风', 10], ['火', 10], ['冰', 40], ['物理', 0]]) {
    assert.equal(runtime.getHitDetail({ ...hit, elementOverride }).evaluation.external.dmgBonus, expected)
  }
}

{
  // 旧存档曾手动勾选过同一条两件增伤。界面切换面板来源后不应重复计入或丢失勾选。
  const manual = setup(slot(fire), true)
  const pair = collectAllBuffEffects(manual.ctx.panelContext).find(e => e.effect.stat === 'dmgBonus')
  const selection = createEmptyMultiSlotBuffSelection()
  ensureSlotSelfBuffSelection(selection, 0).enabledIds[pair.effect.id] = true
  for (const imported of [true, false, true]) {
    const { args, hit } = setup(slot(fire), imported)
    args.contextInput.slotBuffSelections = selection
    if (imported) args.contextInput.activeSlotPanels.owner.dmgBonus = 21
    const runtime = createBuffCalculationRuntime(args)
    assert.deepEqual([null, '冰'].map(elementOverride =>
      runtime.getHitDetail({ ...hit, elementOverride }).evaluation.finalPanel.dmgBonus),
      imported ? [31, 21] : [40, 0])
    const pairs = runtime.getHitDetail(hit).evaluation.dmgBonusSources.filter(s => s.kind === 'twoPiece')
    assert.deepEqual(pairs.map(s => [s.stage, s.discId, s.element, s.amount]),
      [[imported ? 'combat' : 'external', fire, '火', 10]])
  }
}
{
  // 流明队友的异化与转模来源也按同一事件取面板，不能显示另一份未筛过的局外值。
  const { args, hit } = setup(slot('none'))
  args.contextInput.agents[1].element = '流明'
  args.contextInput.teamSlots[1].twoPieceDriveDiscId = fire
  const runtime = createBuffCalculationRuntime(args)
  for (const [elementOverride, expected] of [[null, 10], ['流明', 0]]) {
    const row = runtime.getHitDetail({ ...hit, elementOverride }).evaluation
    assert.equal(row.mutationExternalPanel.dmgBonus, expected)
    assert.equal(row.mutationFinalPanel.dmgBonus, expected)
    const views = Object.values(row.viewSnapshots).filter(item => item.slotIndex === 1)
    assert.ok(views.length > 0)
    for (const view of views) assert.equal(view.externalPanel.dmgBonus, expected)
  }
}

const current = panel(slot(wind))
const old = { ...current, dmgBonus: 40 }
for (const value of [old, Object.fromEntries(Object.entries(old).map(([key, v]) => [key, v == null ? v : roundCalc(v, 2)]))]) {
  assert.deepEqual(restoreAffixPanelPrecision(input(slot(wind)), value), current)
}
assert.equal(old.dmgBonus, 40)
for (const [gear, legacyValue] of [[slot(wind, 'none', summary), 60], [slot(ice, wind), 50]]) {
  const corrected = panel(gear)
  const restored = restoreAffixPanelPrecision(input(gear), { ...corrected, dmgBonus: legacyValue })
  assert.deepEqual(restored, corrected)
  assert.equal(restoreAffixPanelPrecision(input(gear), restored), restored)
}
const altered = { ...old, atk: old.atk + 1 }
assert.equal(restoreAffixPanelPrecision(input(slot(wind)), altered), altered)
assert.equal(restoreAffixPanelPrecision(input(slot(wind)), current), current)
assert.equal(restoreAffixPanelPrecision({ ...input(slot(wind)), driveDiscs: [] }, old), old)

const entries = createGameAffixLibraryEntries().filter(e => [
  'main:slot4:critDmg', 'main:slot5:dmgBonus', 'main:slot6:externalDefPercent', 'substat:critRate',
].includes(e.id))
const options = { entries, extraCost: 1, searchPreset: 'fine', maxTotalRolls: 8, fourId: star, twoIds: [wind, ice, fire] }
for (const order of [[wind, ice, fire], [fire, ice, wind]]) {
  const { ctx } = setup(slot(wind))
  ctx.driveDiscs = ctx.panelContext.driveDiscs = [star, ...order].map(key => driveDiscs.find(d => d.id === key))
  const best = await solveTheoryLoadout({ ...options, ctx })
  assert.equal(best.pair.twoPieceDriveDiscId, fire)
  assert.equal(best.panels.after.dmgBonus, 40)
  const applied = buildTheoryEquipment({ ...best, mode: 'rebuild', after: best.panels.after })
  assert.equal(applied.gear.twoPieceDriveDiscId, fire)
  assert.equal(applied.sources.affixDerivedPanel.dmgBonus, 40)
}
{
  const { args, hit } = setup(slot(wind))
  const context = args.contextInput
  context.activeSlotPanels.owner = old
  const inputs = {
    context, panelSources: { owner: { active: 'affixDerived', affixDerivedPanel: old, affixCounts: counts, affixDriveDiscMainStats: mains } },
    skills: { [hit.skill.id]: hit.skill }, skillGroups: {},
    flows: [{ id: 'flow', name: '挽昼', slots: [{
      prepared: [{ id: 'p', skillId: hit.skill.id, skillSource: 'custom' }],
      flow: [{ id: 'A', ownerAgentId: 'owner', preparedId: 'p', count: 1, staggerPhase: 'stagger', critMode: 'expected' }],
    }, { prepared: [], flow: [] }] }],
  }
  const row = { id: '1', rank: 0, refine: 1, flowId: 'flow', wengineId: 'none' }
  const fixed = prepareFixedDamageComparison(inputs, 0, row)
  assert.equal(fixed.runtime.getHitDetail(fixed.hits[0]).evaluation.external.dmgBonus, 30)
  assert.equal(context.activeSlotPanels.owner.dmgBonus, 40)
  const optimized = await optimizeDamageComparisonRow(inputs, 0, row, {
    ...options, startFrom: 'rebuild', budget: 8,
  }, { signal: new AbortController().signal })
  assert.equal(optimized.sets, '星之碑 / 炎狱重金属')
  assert.equal(optimized.detail('A').evaluation.external.dmgBonus, 40)
}
// 五号盘按招式元素独立竞争。保留词条库总开关，结果行与求解上下文必须能还原同一块盘。
for (const element of AGENT_ELEMENTS) {
  const { ctx, hit } = setup(slot(fire))
  ctx.hits = [{ ...hit, elementOverride: element, count: 5 }]
  const best = await solveTheoryLoadout({ ...options, ctx, twoIds: [fire] })
  assert.equal(best.ctx.driveDiscSelection.discBuild.element, element)
  assert.equal(best.ctx.panelContext.teamSlots[0].discBuild.element, element)
  assert.equal(best.rolls['main:slot5:dmgBonus:' + element], 1)
  const fifth = buildAllocationRows(entries, best.rolls).filter(r => r.entry.group === '5号位')
  assert.deepEqual(fifth.map(r => [r.entry.label, r.totalValue]), [[element + '增伤 30%', 30]])
  assert.equal(ctx.driveDiscSelection.discBuild.element, '火', '候选不能污染原配置')
  if (element === '冰') {
    const selection = best.ctx.driveDiscSelection
    const request = { ...best, mode: 'rebuild', after: best.panels.after }
    const withBuild = discBuild => buildTheoryEquipment({ ...request,
      ctx: { ...best.ctx, driveDiscSelection: { ...selection, discBuild } } })
    assert.equal(withBuild(undefined).gear.discBuild.element, '冰', '可从胜出行恢复元素')
    assert.throws(() => withBuild({ ...selection.discBuild, element: '火' }), /增伤元素与求解结果不一致/)
  }
}
{
  const { ctx } = setup(slot(fire))
  const allowed = [...entries.filter(e => e.group !== '5号位'),
    createGameAffixLibraryEntries().find(e => e.id === 'main:slot5:penRate')]
  const best = await solveTheoryLoadout({ ...options, ctx, entries: allowed, twoIds: [fire] })
  assert.equal(best.ctx.driveDiscMainStats.slot5MainStat, 'penRate')
  assert.equal(best.ctx.driveDiscSelection.discBuild?.element, undefined)
  assert.equal(best.panels.after.dmgBonus, 10)
}
{
  const { args, hit } = setup(slot(fire, star, { ...summary, extraPairs: [], element: '冰' }))
  const runtime = createBuffCalculationRuntime(args)
  const rows = ['火', '冰', '电'].map(elementOverride => runtime.getHitDetail({ ...hit, elementOverride }).evaluation)
  assert.deepEqual(rows.map(r => r.result.dmgMultiplier), [1.1, 1.3, 1])
  assert.deepEqual(rows.map(r => r.dmgBonusSources.map(s => [s.kind, s.amount, s.element])),
    [[['twoPiece', 10, '火']], [['slot5', 30, '冰']], []])
}
{
  const gear = slot(fire, wind, { ...summary, extraPairs: [], element: '火' })
  const effects = [['dmgBonus', 15], ['skillDmgBonus', 5], ['dmgPenalty', 2]].map(([stat, value]) =>
    createEmptyBuffEffect({ id: 'test-' + stat, stat, kind: 'fixed', value, enabledDefault: true }))
  const { args, hit } = setup(gear, false, skill, effects)
  const runtime = createBuffCalculationRuntime(args)
  const detail = runtime.getHitDetail(hit)
  const { result, dmgBonusSources: sources } = detail.evaluation
  assert.equal(result.dmgMultiplier, 1.76)
  assert.equal(sources.reduce((sum, s) => sum + s.amount, 0), 76)
  assert.deepEqual(sources.filter(s => s.stage === 'external').map(s => [s.kind, s.amount, s.discId, s.fromFourPiece]),
    [['slot5', 30, undefined, undefined], ['twoPiece', 10, fire, false]])
  assert.deepEqual(sources.filter(s => s.kind === 'agent').map(s => [s.stat, s.amount]).sort(),
    [['dmgBonus', 15], ['dmgPenalty', -2], ['skillDmgBonus', 5]])
  assert.deepEqual(sources.filter(s => s.kind === 'fourPiece').map(s => [s.discId, s.amount]), [[wind, 18]])
  const tips = buildEventValueTips(detail).dmgMultiplier
  assert.deepEqual(tips.find(g => g.label.includes('5 号盘')).items, ['增伤% +30'])
  assert.deepEqual(tips.find(g => g.label.includes('炎狱重金属')).items, ['增伤% +10'])
  assert.ok(!tips.some(g => g.label.includes('局外面板')))
  const prepared = runtime.getHitDetail({ ...hit, panelMods: { dmgBonus: 9 } }).evaluation
  assert.deepEqual(prepared.dmgBonusSources.filter(s => s.kind === 'prepared').map(s => s.amount), [9])
  assert.equal(prepared.dmgBonusSources.reduce((sum, s) => sum + s.amount, 0), 85)
  const air = runtime.getHitDetail({ ...hit, elementOverride: '风' }).evaluation
  assert.deepEqual(air.dmgBonusSources.filter(s => s.kind === 'twoPiece').map(s => [s.discId, s.fromFourPiece, s.amount]),
    [[wind, true, 10]])
  const dual = setup(gear, false, { damageType: 'anomalyRelease', element: '物理' }, effects)
  dual.args.contextInput.teamSlots[1].discBuild = { ...summary, extraPairs: [], element: '冰' }
  dual.args.contextInput.activeSlotPanels.power.dmgBonus = 30
  const release = createBuffCalculationRuntime(dual.args).getHitDetail(dual.hit).evaluation
  assert.deepEqual(release.dmgBonusSources.map(s => [s.slotIndex, s.kind, s.amount]), [[1, 'slot5', 30]])
  const manual = setup(slot(fire), true)
  manual.args.contextInput.activeSlotPanels.owner.dmgBonus = 21
  const imported = createBuffCalculationRuntime(manual.args).getHitDetail(manual.hit).evaluation
  assert.deepEqual(imported.dmgBonusSources.map(s => [s.kind, s.amount]), [['imported', 21]])
}
console.log('PASS 七种五号盘与来源、招式元素、10 套限定增伤、逐盘和 2+2+2、旧方案、详情、缓存、求解与伤害对比')
