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
  context, skills: { [fixture.skill.id]: fixture.skill },
  panelSources: { owner: { active: 'imported', importedPanel: fixture.panels.owner } },
  flows: [
    { id: 'a', name: '测试流程 A', slots: makeSlots(flowA) },
    { id: 'b', name: '测试流程 B', slots: makeSlots(flowB) },
    { id: 'bad', name: '坏流程', slots: makeSlots([{ ...flowA[0], preparedId: 'absent' }]) },
  ],
}
// 固定对比从普通准备项捕获定义。旧准备项即使同号定义存在仍不可用。
for (const reference of [{ skillId: ' event-skill ' }, { skillGroupId: ' group ' },
  { skillId: 'event-skill', skillSource: 'preset' }]) {
  const lookup = {
    findSkill: id => id === fixture.skill.id ? fixture.skill : null,
    findSkillGroup: () => assert.fail('固定比较不得访问旧组定义'),
  }
  const slots = [{ prepared: [{ id: 'shared', skillSource: fixture.skill.source, ...reference }], flow: flowA }]
  const flows = [{ id: 'a', name: 'A', slots }]
  const { hits } = resolveFlow({ slots, teamSlots: context.teamSlots, ...lookup })
  const captured = captureComparisonSkills(flows, lookup)
  const calculate = () => calculateFixedDamageComparisonRow({ ...comparison, ...captured, flows }, 0,
    { id: 'test', rank: 0, comparisonMode: 'rank', wengineId: 'none', refine: 1, flowId: 'a' })
  if (reference.skillGroupId) {
    assert.deepEqual(hits, [])
    assert.throws(calculate, /旧技能组.*自行重建.*group/)
    continue
  }
  if (reference.skillSource === 'preset') {
    assert.deepEqual(hits, [])
    assert.throws(calculate, /event-skill/)
    continue
  }
  assert.equal(hits.length, 1)
  const result = calculate()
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
  ...weaponComparison, panelSources: { owner: { ...weaponComparison.panelSources.owner, affixCounts: { ...affixCounts, hpFlat } } },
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

// 从真实存档和选择器确认路径进入，防止各处在测试前自行补齐档数。
const { default: test } = await import('node:test')
const { IDBFactory } = await import('fake-indexeddb')
const { createCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
const { importDamageCalcHistoryIntoStorage } = await import('../src/utils/damageCalcHistory.ts')
const { optimizeDamageComparisonRow } = await import('../src/utils/damageComparisonOptimization.ts')
const { createGameAffixLibraryEntries } = await import('../src/utils/gameAffixRules.ts')
const { mountVueSetup, loadVueSetupImports, bindVueFunctions } = await import('./_vueSetupHarness.mjs')
const { nextTick } = await import('vue')
const { restoreFifthElement } = await import('../src/utils/driveDiscBuild.ts')
const { fillPanelStatsDefaults, normalizeAffixDriveDiscMainStats, resetSchemeExcludedPanelFields } = await import('../src/types/calculatorPanel.ts')
const { restoreAffixPanelPrecision } = await import('../src/utils/affixPanelCalc.ts')
const { readFileSync } = await import('node:fs')
const { join } = await import('node:path')
const { REPO_ROOT } = await import('./_paths.mjs')
const catalogue = JSON.parse(readFileSync(join(REPO_ROOT, 'zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json'), 'utf8'))
const polar = catalogue.driveDiscs.filter(d => d.id === 'polar')
assert.equal(polar.length, 1)
const swap = { id: 'bravo', comparisonMode: 'wengine', rank: 0, wengineId: 'bravo', refine: 5, flowId: 'a' }
const append = input => optimizeDamageComparisonRow(input, 0, swap, { startFrom: 'append', budget: 1,
  entries: createGameAffixLibraryEntries().filter(e => e.id === 'substat:pen') }, { signal: new AbortController().signal })

async function restorePanel(panelSources, discs = [], singleSource = false, original = originalSlot) {
  const slots = comparison.flows[0].slots
  const owner = panelSources.owner
  const slot = { ...original, twoPieceDriveDiscId: discs[0]?.id ?? 'none' }
  if (singleSource) Object.assign(slot, { affixCounts: owner.affixCounts, affixDriveDiscMainStats: owner.affixDriveDiscMainStats })
  const entry = { id: 's:/A', name: 'A', folder: '', savedAt: 1, panelState: {}, teamSlots: [slot, teamSlots[1]], slots,
    ...(singleSource ? { panelCalcMode: 'affix', anomalySlotPanels: { owner: owner.affixDerivedPanel } } : { slotPanels: panelSources }) }
  const factory = new IDBFactory()
  const storage = createCalculatorStorage({ factory })
  const report = await importDamageCalcHistoryIntoStorage(JSON.stringify({ type: 'zzz-hp-schemes', version: 4,
    schemes: { a: entry } }), { mode: 'merge', storage })
  storage.close()
  assert.deepEqual(report.errors, [])
  const reopened = createCalculatorStorage({ factory })
  const loaded = Object.values((await reopened.readFullSnapshot()).store.schemes)[0]
  reopened.close()
  const slotPanels = {}
  const { applySlotPanels } = bindVueFunctions(new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
    ['applySlotPanels'], { slotPanels, teamSlots: loaded.teamSlots, fillPanelStatsDefaults, normalizeAffixDriveDiscMainStats,
      resetSchemeExcludedPanelFields, createEmptyAffixCounts, restoreFifthElement, restoreAffixPanelPrecision,
      agents: { value: context.agents }, wengines: { value: weapons }, driveDiscs: { value: discs } })
  applySlotPanels(loaded.slotPanels)
  const ctx = { ...weaponComparison.context, teamSlots: loaded.teamSlots, driveDiscs: discs,
    activeSlotPanels: { ...context.activeSlotPanels, owner: slotPanels.owner.affixDerivedPanel } }
  return { ...weaponComparison, panelSources: slotPanels, context: ctx, flows: [{ id: 'a', name: 'A', slots: loaded.slots }] }
}

await test('原配装与面板冲突时固定换装、异步对比和优化都要求核对，修正后可算', async () => {
  const source = structuredClone(partialSource)
  source.owner.affixCounts.pen = 0
  const input = await restorePanel(source)
  await assert.rejects(append(input), /面板不一致/)
  assert.throws(() => calculateFixedDamageComparisonRow(input, 0, swap), /面板不一致/)
  await assert.rejects(calculateFixedDamageComparisonRowAsync(input, 0, swap, new AbortController().signal), /面板不一致/)
  source.owner.affixCounts.pen = 3
  const valid = await restorePanel(source)
  assert.equal(calculateFixedDamageComparisonRow(valid, 0, swap).analysis.total, 7915)
  assert.equal((await append(valid)).analysis.total, 7956)
})

await test('双来源显式清空与零档在固定和优化中相同', async () => {
  for (const hpFlat of ['', 0]) {
    const source = structuredClone(weaponComparison.panelSources)
    source.owner.affixCounts.hpFlat = hpFlat
    const input = await restorePanel(source)
    assert.equal(calculateFixedDamageComparisonRow(input, 0, swap).analysis.total, 7792)
    assert.equal((await append(input)).analysis.total, 7833)
  }
})

for (const hpFlat of ['absent', undefined, '', 0]) {
  await test('旧冰套增伤只按事件计一次，生命档数=' + JSON.stringify(hpFlat), async () => {
    const source = structuredClone(weaponComparison.panelSources)
    Object.assign(source.owner.affixCounts, { hpFlat, pen: 3 })
    if (hpFlat === 'absent') delete source.owner.affixCounts
    Object.assign(source.owner.affixDerivedPanel, { pen: 27, dmgBonus: 10 })
    for (const single of [false, true]) {
      const input = await restorePanel(source, polar, single)
      const owner = input.panelSources.owner
      assert.equal(owner.affixDerivedPanel.pen, 27)
      if (hpFlat === 'absent') assert.equal(owner.affixCounts, undefined)
      if (hpFlat === undefined) assert.ok(!Object.hasOwn(owner.affixCounts, 'hpFlat'))
      for (const [elementOverride, expected] of [['电',6266], ['冰',6893]]) {
        const slots = input.flows[0].slots
        slots[0].flow[0].elementOverride = elementOverride
        const { hits } = resolveFlow({ slots, teamSlots: input.context.teamSlots, findSkill: () => fixture.skill,
          skillTalentLevelsByAgent: input.context.skillTalentLevelsByAgent })
        const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, { contextInput: { ...input.context, hits } }))
        const fixed = calculateFixedDamageComparisonRow(input, 0, { ...swap, wengineId: 'alpha', refine: 1 })
        assert.deepEqual([runtime.getHitNumbers(hits[0]).total, runtime.getHitDetail(hits[0]).evaluation.total,
          fixed.analysis.total], [expected, expected, expected])
      }
    }
  })
}

await test('旧词条存在缺档时仅改影画不能静默清零，补上原档可确认', async () => {
  const path = new URL('../src/components/calculator/UnifiedPresetPicker.vue', import.meta.url)
  let received
  const view = mountVueSetup(path, { imports: await loadVueSetupImports(path),
    expose: ['selected', 'draftAffixCounts', 'confirm', 'confirmHint'],
    props: { agents: context.agents, wengines: weapons, driveDiscs: [], teamSlots, activeSlot: 0,
      slotPanels: partialSource, open: false, onConfirm: value => { received = value } } })
  try {
    view.props.open = true
    await nextTick()
    view.vm.selected.rank = 1
    await nextTick()
    view.vm.confirm()
    assert.equal(received, undefined)
    assert.match(view.vm.confirmHint, /缺|不完整/)
    assert.equal(partialSource.owner.affixDerivedPanel.pen, 27)
    view.vm.draftAffixCounts.pen = 3
    await nextTick()
    view.vm.confirm()
    assert.deepEqual([received.rank, received.affixCounts.pen, received.externalPanel.pen], [1, 3, 27])
  } finally { view.unmount() }
})

await test('旧小数掌控不影响冰套增伤修正，单来源、双来源、固定、详情一致', async () => {
  const mains = { ...driveDiscMainStats, slot6MainStat: 'anomalyControl' }
  const counts = { ...affixCounts, pen: 3 }
  const expectedPanel = computeExternalPanelFromTeamSlot({
    slot: { ...originalSlot, twoPieceDriveDiscId: 'polar' }, agents: context.agents, wengines: weapons,
    driveDiscs: polar, overrideAffix: { affixCounts: counts, affixDriveDiscMainStats: mains },
  })
  assert.equal(expectedPanel.anomalyControl, 122)
  for (const [hpFlat, impact, anomalyControl] of [
    [0, null, 122.2], ['', null, 122.2], [undefined, null, 122.2], [0, 0, 122], [0, 0, 122.2],
  ]) for (const single of [true, false]) {
    const owner = { ...weaponComparison.panelSources.owner, affixCounts: { ...counts, hpFlat }, affixDriveDiscMainStats: mains,
      affixDerivedPanel: { ...expectedPanel, impact, anomalyControl, dmgBonus: 10 } }
    const input = await restorePanel({ owner }, polar, single)
    const restored = input.panelSources.owner.affixDerivedPanel
    assert.equal(restored.pen, 27)
    assert.equal(restored.anomalyControl, anomalyControl)
    for (const [elementOverride, expected] of [['电', 6266], ['冰', 6893]]) {
      const slots = input.flows[0].slots
      slots[0].flow[0].elementOverride = elementOverride
      const { hits } = resolveFlow({ slots, teamSlots: input.context.teamSlots, findSkill: () => fixture.skill,
        skillTalentLevelsByAgent: input.context.skillTalentLevelsByAgent })
      const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, { contextInput: { ...input.context, hits } }))
      const row = { ...swap, wengineId: 'alpha', refine: 1 }
      const fixed = calculateFixedDamageComparisonRow(input, 0, row)
      const asyncRow = await calculateFixedDamageComparisonRowAsync(input, 0, row, new AbortController().signal)
      assert.deepEqual([runtime.getHitNumbers(hits[0]).total, runtime.getHitDetail(hits[0]).evaluation.total,
        fixed.analysis.total, asyncRow.analysis.total], Array(4).fill(expected))
      if (impact === 0) {
        const result = await optimizeDamageComparisonRow(input, 0, row, { startFrom: 'append', budget: 1,
          entries: createGameAffixLibraryEntries().filter(e => e.id === 'substat:pen') }, { signal: new AbortController().signal })
        assert.equal(result.analysis.total, elementOverride === '电' ? 6299 : 6929)
      }
    }
  }
  for (const overrides of [{ atk: expectedPanel.atk + 1 }, { anomalyControl: 122.3 }]) {
    const inconsistent = { ...expectedPanel, anomalyControl: 122.2, dmgBonus: 10, ...overrides }
    assert.equal(restoreAffixPanelPrecision({ slot: { ...originalSlot, twoPieceDriveDiscId: 'polar' },
      agents: context.agents, wengines: weapons, driveDiscs: polar, overrideAffix: { affixCounts: counts, affixDriveDiscMainStats: mains } },
    inconsistent), inconsistent)
  }
  const different = { ...expectedPanel, anomalyControl: 122.2, dmgBonus: 14 }
  assert.deepEqual(restoreAffixPanelPrecision({ slot: { ...originalSlot, twoPieceDriveDiscId: 'polar' },
    agents: context.agents, wengines: weapons, driveDiscs: polar, overrideAffix: { affixCounts: counts, affixDriveDiscMainStats: mains } },
  different), different)
})

await test('未装备音擎的三种写法都可换装，真实缺少的型号仍拒绝', async () => {
  for (const wengineId of ['none', '', undefined, 'missing-engine']) {
    const source = structuredClone(weaponComparison.panelSources)
    source.owner.affixDerivedPanel = takePanel({ ...originalSlot, wengineId: 'none' })
    const input = await restorePanel(source, [], false, { ...originalSlot, wengineId })
    const sync = () => calculateFixedDamageComparisonRow(input, 0, swap)
    const asyncRow = () => calculateFixedDamageComparisonRowAsync(input, 0, swap, new AbortController().signal)
    if (wengineId === 'missing-engine') {
      assert.throws(sync, /缺失/)
      await assert.rejects(asyncRow(), /缺失/)
      await assert.rejects(append(input), /缺失/)
    } else {
      assert.deepEqual([sync().analysis.total, (await asyncRow()).analysis.total, (await append(input)).analysis.total],
        [7792, 7792, 7833])
    }
  }
})

await test('缺少穿透档数打开即提示并停用预览，补齐后立即恢复', async () => {
  const path = new URL('../src/components/calculator/UnifiedPresetPicker.vue', import.meta.url)
  const view = mountVueSetup(path, { imports: await loadVueSetupImports(path),
    expose: ['draftAffixCounts', 'confirm', 'confirmHint', 'liveFinalPanel'],
    props: { agents: context.agents, wengines: weapons, driveDiscs: [], teamSlots, activeSlot: 0,
      slotPanels: partialSource, open: false, resolveFinalPanel: p => p } })
  try {
    view.props.open = true
    await nextTick()
    assert.equal(view.vm.liveFinalPanel, null)
    assert.match(view.vm.confirmHint, /穿透/)
    view.vm.confirm()
    view.vm.draftAffixCounts.pen = 3
    await nextTick()
    assert.equal(view.vm.liveFinalPanel.pen, 27)
    assert.equal(view.vm.confirmHint, '')
    assert.equal(partialSource.owner.affixDerivedPanel.pen, 27)
  } finally { view.unmount() }
})

await test('角色配置不可把缺失型号默认为未装备，主动卸下可恢复预览和保存', async () => {
  const path = new URL('../src/components/calculator/UnifiedPresetPicker.vue', import.meta.url)
  const slot = { ...originalSlot, wengineId: 'missing-engine' }
  for (const single of [true, false]) {
    let received
    const input = await restorePanel(weaponComparison.panelSources, [], single, slot)
    const view = mountVueSetup(path, { imports: await loadVueSetupImports(path),
      expose: ['selected', 'confirm', 'confirmHint', 'liveFinalPanel', 'summary'],
      props: { agents: context.agents, wengines: weapons, driveDiscs: [], teamSlots: input.context.teamSlots,
        activeSlot: 0, slotPanels: input.panelSources, open: false, resolveFinalPanel: p => p, onConfirm: v => { received = v } } })
    try {
      view.props.open = true
      await nextTick()
      view.vm.selected.rank = 1
      await nextTick()
      view.vm.confirm()
      assert.equal(received?.externalPanel?.atk, undefined)
      assert.equal(view.vm.liveFinalPanel, null)
      assert.match(view.vm.confirmHint, /音擎/)
      assert.match(view.vm.summary.character, /missing-engine/)
      view.vm.selected.wengineId = 'none'
      await nextTick()
      view.vm.confirm()
      assert.equal(received.wengineId, 'none')
      assert.equal(received.externalPanel.atk, takePanel({ ...slot, wengineId: 'none' }).atk)
    } finally { view.unmount() }
  }
})
