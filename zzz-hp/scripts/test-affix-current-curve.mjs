import assert from 'node:assert/strict'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture } from './_eventElementHarness.mjs'
import { makePanel } from './_effectPipelineHarness.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { addCustomAffixLibraryEntry } from '../src/utils/affixLibrary.ts'
import { analysisLibraryStorage, entryCap, resolveAnalysisLibrary } from '../src/utils/analysisLibrary.ts'
import { computeAffixBenefitTable, computeCurrentAffixBenefitSeriesForTable } from '../src/utils/affixBenefitAnalysis.ts'
import { evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'

const set = analysisLibraryStorage.initial().sets[1]
for (const [group, perRoll] of [['副词条', 1.2], ['4号位', 6], ['4件套', 12], ['2件套', 18], ['副词条', 6], ['副词条', 1]]) {
  set.state = addCustomAffixLibraryEntry(set.state, {
    group, label: group + perRoll, target: 'panel:atkPercent', perRoll,
    cap: entryCap(group), rollCost: 1, enabledByDefault: true,
  })
}
const library = resolveAnalysisLibrary(set, [])
const { context: ctx } = eventFixture({
  damageType: 'normal', effects: [], panels: { owner: makePanel({ atk: 2060 }) },
  skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
})
const input = {
  ctx, baseCounts: createEmptyAffixCounts(), entries: library.benefits, includeSeries: false,
  currentCounts: { ...createEmptyAffixCounts(), atkPercent: 1 }, currentMainStats: ctx.driveDiscMainStats,
}
const table = computeAffixBenefitTable(input)
assert.deepEqual(table.series, [])
assert.equal(table.currentTotal.rolls, 1)
assert.deepEqual(table.currentTotal, computeAffixBenefitTable({ ...input, entries: library.defaults }).currentTotal)
const custom = id => table.rows.find(row => row.entryId === 'custom:' + id)
assert.deepEqual([1, 2, 3, 4, 5, 6].map(id => custom(id).currentRolls), [2.5, 0, 0, 0, 0.5, 3])
assert.ok(custom(2).damageDelta > 0, '假设主属性仍可分析新增收益')
const damage = removed => evaluateAffixCounts(ctx, input.baseCounts, { atkPercent: -removed }).grandTotal
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + ' vs ' + b)
const [now, lessOne, lessHalf, zero] = [0, 1.2, 0.6, 3].map(damage)
assert.ok(now > lessHalf && lessHalf > lessOne && lessOne > zero)
close(custom(1).currentDamageDelta, now - lessOne)
close(custom(1).currentPercentDelta, (now - lessOne) / lessOne * 100)
close(custom(1).currentTotalPercentDelta, (now - zero) / zero * 100)
close(custom(1).percentDelta, (damage(-1.2) - now) / now * 100)
const onlySubs = computeAffixBenefitTable({ ...input, currentMainStats: undefined })
close(onlySubs.currentTotal.percentDelta, (now - zero) / zero * 100)
close(custom(5).currentDamageDelta, now - zero)
const rows = [custom(1), custom(5), custom(6)]
const series = computeCurrentAffixBenefitSeriesForTable(input, { rows })
const curve = series.find(s => s.key === custom(1).entryId)
close(curve.marginalPercent.at(-1), (now - lessHalf) / lessHalf * 100)
close(curve.cumulativePercent.at(-1), (now - zero) / zero * 100)
close(custom(1).currentTotalPercentDelta, curve.cumulativePercent.at(-1))
assert.equal(curve.cumulativePercent.length, 4)

const { context: zeroStart } = eventFixture({
  damageType: 'normal', effects: [], panels: { owner: makePanel({ atk: 60 }) },
  skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
})
const fromZero = computeAffixBenefitTable({ ...input, ctx: zeroStart, currentMainStats: undefined })
assert.ok(fromZero.baselineDamage > 0)
close(fromZero.currentTotal.damageDelta, fromZero.baselineDamage)
assert.equal(fromZero.currentTotal.percentDelta, 0)
const attack = fromZero.rows.find(row => row.entryId === 'substat:atkPercent')
close(attack.currentDamageDelta, fromZero.baselineDamage)
assert.equal(attack.currentPercentDelta, 0)
assert.equal(attack.currentTotalPercentDelta, 0)

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} }
let chart
try {
  chart = await mountCalculatorComponent('BenefitCurvePanel', {
    series, maxAdded: 3, mode: 'marginal', showMaxAddedOptions: false, tipLabel: '累计', cappedLabel: '最后一词',
  })
  const hits = chart.all('rect.hit')
  const ticks = chart.all('.axis-label').map(t => t.textContent.trim()).filter(t => !t.includes('%'))
  assert.deepEqual(ticks.map(Number), [0.5, 1, 2, 2.5, 3])
  for (const [i, roll, label] of [[0, 0.5, '副词条6'], [3, 2.5, '副词条1.2'], [4, 3, '副词条1']]) {
    hits[i].dispatchEvent(new MouseEvent('mouseenter'))
    await chart.settle()
    const tip = chart.one('.line-tip')
    assert.equal(parseFloat(tip.querySelector('.line-tip__label').textContent.split(' ')[1]), roll)
    assert.equal(tip.querySelectorAll('.line-tip__row').length, 1)
    assert.ok(tip.textContent.includes(label) && tip.textContent.includes('最后一词'))
  }
  const dense = {
    ...curve, endRoll: 49.95, cumulativePercent: Array(51).fill(1),
    marginalPercent: Array(51).fill(1), cappedAt: Array(51).fill(false),
  }
  await chart.setProps({ series: [dense], maxAdded: 50 })
  const labels = chart.all('.axis-label').map(t => t.textContent.trim()).filter(t => !t.includes('%'))
  assert.equal(labels.at(-1), '49.95')
  assert.ok(labels.length < 50)
  assert.equal(chart.all('rect.hit').length, 50)
  assert.equal(chart.all('circle').length, 50)
} finally {
  chart?.unmount()
  await disposeStatsDomHarness()
}
console.log('当前投入归属、收益区间和混合档位曲线通过')
