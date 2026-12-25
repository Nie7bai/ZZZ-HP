import assert from 'node:assert/strict'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { computeExternalPanelFromAffixes } from '../src/utils/affixPanelCalc.ts'
import { resolveActivePanel } from '../src/utils/agentPanelSources.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { loadoutProblem, solveReallocation, solveTheoryLoadout } from '../src/utils/theoryLoadout.ts'
import { CALC_NUMBER_PRECISION, formatCalcDecimal, sameCalcValue } from '../src/utils/calcNumberFormat.ts'
import { formatStat } from '../src/utils/teamPanelPreview.ts'
import { deficit } from '../src/utils/affixAttributeLimits.ts'
import { buildAllocationRows, solveOptimalAffixAllocationAsync } from '../src/utils/affixOptimizer.ts'
import { buildTheoryEquipment } from '../src/utils/theoryEquipment.ts'
import { eventFixture } from './_eventElementHarness.mjs'
import { mindscapeWithEffects } from './_effectPipelineHarness.mjs'

// 确认求解器实际返回的档数、主属性和套装能写回词条表单，不断言伤害数值。
const { context: ctx } = eventFixture({ effects: [], damageType: 'normal',
  skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
ctx.panelContext.driveDiscs = ctx.driveDiscs = ['A', 'B'].map(id => ({
  id, name: id, twoPieceMods: createEmptyBuffStatModifiers(),
  twoPieceEffects: [], fourPieceBuffs: mindscapeWithEffects([])[0],
}))
const original = { active: 'affixDerived', affixDriveDiscMainStats: { ...ctx.driveDiscMainStats },
  affixCounts: { ...createEmptyAffixCounts(), mastery: 2, atkPercent: 3 },
  importedPanel: { ...ctx.mainBaseExternalPanel } }
original.affixDerivedPanel = ctx.mainBaseExternalPanel =
  computeExternalPanelFromAffixes({ ...ctx, affixCounts: original.affixCounts })
const before = structuredClone(original)
const entries = createGameAffixLibraryEntries()
const input = { ctx, entries, extraCost: 1, maxTotalRolls: 8, fitRounds: 1, polishPasses: 0 }
const subs = entries.filter(entry => entry.group === '副词条')
const append = await solveOptimalAffixAllocationAsync({ ...input, entries: subs })
const extra = { ctx, mode: 'append', rows: buildAllocationRows(subs, append.rollsByEntryId), after: append.panels.after }
// 使用真实追加求解结果，缺档时不能把原配装当成零档再写回。
for (const missing of [undefined, { ...original.affixCounts, hpFlat: undefined }]) {
  const source = { ...original, affixCounts: missing }
  assert.throws(() => buildTheoryEquipment(extra, source), /补齐|缺少/)
  assert.equal(source.affixCounts?.hpFlat, undefined)
}
const blank = { ...original, affixCounts: { ...original.affixCounts, hpFlat: '' } }
assert.deepEqual(buildTheoryEquipment(extra, blank).sources.affixCounts, buildTheoryEquipment(extra, original).sources.affixCounts)
assert.equal(blank.affixCounts.hpFlat, '')
const reallocated = await solveReallocation({ ...input, entries: subs })
const rebuilt = await solveTheoryLoadout({ ...input, fourId: 'B', twoId: 'A' })
const cases = [extra, ...[reallocated, rebuilt].map((result, index) => ({
  ...result, mode: index ? 'rebuild' : 'reallocate', after: result.panels.after,
}))]
for (const selection of cases) {
  const { gear, sources } = buildTheoryEquipment(selection, original)
  const expected = selection.mode === 'append' ? { ...before.affixCounts } : createEmptyAffixCounts()
  for (const { entry, rolls } of selection.rows) {
    if (entry.group === '副词条') expected[entry.target.slice(6)] += rolls
  }
  assert.deepEqual(sources.affixCounts, expected)
  assert.deepEqual(sources.affixDriveDiscMainStats, selection.ctx.driveDiscMainStats)
  assert.equal(gear.fourPieceDriveDiscId, selection.mode === 'rebuild' ? 'B' : ctx.driveDiscSelection.fourPieceDriveDiscId)
  assert.equal(gear.twoPieceDriveDiscId, selection.mode === 'rebuild' ? 'A' : ctx.driveDiscSelection.twoPieceDriveDiscId)
  assert.deepEqual(sources.importedPanel, original.importedPanel)
  assert.deepEqual(resolveActivePanel(sources), selection.after)
  assert.deepEqual(original, before)
}
const imported = { ...original, active: 'imported', importedConvertBaked: { critRate: 4 },
  importedPanel: { ...original.importedPanel, critRate: 10, critDmg: 80 } }
const byPanel = buildTheoryEquipment(extra, imported)
// 逐盘来源转为汇总词条时，副词条的初始一档要计入，不得带走库存引用。
const pieces = [
  'hpFlat', 'atkFlat', 'defFlat', 'critDmg', 'externalAtkPercent', 'externalHpPercent',
].map((main, i) => ({
  slot: i + 1, id: 'piece' + i, inventory: true, setId: 'A', rank: 'S', level: 15, main,
  subs: i === 0 ? [{ key: 'mastery', upgrades: 1 }, { key: 'atkPercent', upgrades: 2 }] : [],
}))
const individual = { individual: true, pieces, extraPairs: [] }
const converted = buildTheoryEquipment({
  ...extra, ctx: { ...ctx, driveDiscSelection: { ...ctx.driveDiscSelection, discBuild: individual } },
}, { ...original, affixCounts: createEmptyAffixCounts() })
assert.equal(converted.gear.discBuild.individual, false)
assert.deepEqual(converted.gear.discBuild.pieces, [])
assert.equal(individual.pieces[0].inventory, true)
assert.deepEqual(converted.sources.affixCounts, buildTheoryEquipment(extra, original).sources.affixCounts)
const unit = 10 ** -CALC_NUMBER_PRECISION
assert.equal(sameCalcValue(67.4, 67.39999999999999), true)
assert.equal(sameCalcValue(null, 0), false)
assert.equal(sameCalcValue(0.49 * unit, 0.51 * unit), false)
assert.equal(sameCalcValue(NaN, NaN), false)
for (const delta of [0.1 * unit, unit]) {
  const baseline = { ...ctx.mainBaseExternalPanel, critRate: ctx.mainBaseExternalPanel.critRate + delta }
  const saved = { ...original, affixDerivedPanel: baseline }
  const problem = loadoutProblem({ ...ctx, mainBaseExternalPanel: baseline }, saved)
  const same = formatCalcDecimal(baseline.critRate) === formatCalcDecimal(ctx.mainBaseExternalPanel.critRate)
  assert.equal(!problem, same, problem)
  assert.equal(deficit('min', baseline.critRate, ctx.mainBaseExternalPanel.critRate) === 0, same)
  assert.equal(formatStat('critRate', baseline.critRate), formatCalcDecimal(baseline.critRate))
}
const rounded = buildTheoryEquipment({ ...extra, after: { ...extra.after, critRate: extra.after.critRate + 0.1 * unit } }, original)
assert.equal(rounded.sources.affixDerivedPanel.critRate, extra.after.critRate)
assert.throws(() => buildTheoryEquipment({ ...extra, after: { ...extra.after, critRate: extra.after.critRate + unit } }, original), /完整还原/)
assert.deepEqual(byPanel.gear, {})
assert.equal(byPanel.sources.active, 'imported')
assert.deepEqual(resolveActivePanel(byPanel.sources), extra.after)
assert.deepEqual(byPanel.sources.affixCounts, original.affixCounts)
assert.throws(() => buildTheoryEquipment({ ...extra, rows: [{ rolls: 1, entry: {
  ...subs[0], target: 'gain:atk' } }] }, original), /无法按游戏词条写入/)
assert.throws(() => buildTheoryEquipment({ ...extra, after: { ...extra.after, atk: -1 } }, original), /完整还原/)
assert.throws(() => buildTheoryEquipment({ ...cases[2], ctx: { ...rebuilt.ctx, driveDiscSelection: {
  ...rebuilt.ctx.driveDiscSelection, fourPieceDriveDiscId: 'none' } } }, original), /假设套装/)
console.log('PASS 理论配装三模式写回、原配置隔离、面板来源、不可表达的词条与套装')
