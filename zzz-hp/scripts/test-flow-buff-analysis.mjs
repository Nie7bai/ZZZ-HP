import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { loadVueSetupImports, mountVueSetup } from './_vueSetupHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { buildSkillFlowDamageAnalysis } from '../src/utils/skillFlowDamageAnalysis.ts'
import { analyzeBuffCoverage, buffContributionRatio, buffSourceCategory, simulateEffectRemoval } from '../src/utils/flowBuffAnalysis.ts'

const signal = new AbortController().signal
const effect = (id, stat, value, rest = {}) => createEmptyBuffEffect({ id, stat, value, enabledDefault: true, applyTarget: 'team', ...rest })
const converted = effect('conversion', 'dmgBonus', 0, { kind: 'convert',
  convert: { from: 'atk', panelSource: 'final', ratioPercent: 10, initialBase: 0, cap: null } })
const fixed = effect('fixed', 'atk', 500)
function setup(mode, effects) {
  const f = eventFixture({ mode, damageType: 'normal', effects, skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
  const hits = [f.hits[0], { ...f.hits[1], count: 3 }, { ...f.hits[1], id: 'C', ownerAgentId: 'power' }]
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(f))
  const hitDamages = Object.fromEntries(hits.map(hit => [hit.id, runtime.getHitNumbers(hit).total]))
  const analysis = buildSkillFlowDamageAnalysis({ slotCount: 2, slots: [{ flow: hits.slice(0,2) }, { flow: [hits[2]] }],
    hits, hitDamages: { ...hitDamages, preview: 9999999 } })
  assert.equal(analysis.lines.length, 3)
  return { runtime, analysis, hits, items: f.items, scope: { lines: analysis.lines, single: false } }
}
for (const mode of ['ordinary', 'extra-team']) {
  for (const [stat, zone] of [
    ['custom:emberMarkRatio', 'custom:emberMark'],
    ['custom:finalDamageRatio', 'custom:finalDamage'],
    ['custom:bangbooMightRatio', 'custom:bangbooMight'],
  ]) {
    const { runtime, hits, items, scope } = setup(mode, [effect('product', stat, 60)])
    const id = items.find(item => item.effect.stat === stat).effect.id
    const detail = runtime.getHitDetail(hits[0]).evaluation
    assert.equal(detail.total, 1491)
    assert.equal(detail.zoneContributions[zone][0].effectId, id)
    const single = { ...scope, lines: [scope.lines[0]] }
    assert.equal(await simulateEffectRemoval(single, runtime, [id], signal), 932)
    const coverage = await analyzeBuffCoverage(single, runtime, signal)
    assert.deepEqual(coverage.rows.map(r => [r.effectId, r.coverage]), [[id, 1]], mode + ' ' + stat)
    const disabled = { ...hits[0], id: 'disabled', buffOverride: { disabledEffectIds: [id] } }
    const report = await analyzeBuffCoverage({ ...single, lines: [{ hit: disabled, total: 932 }] }, runtime, signal)
    assert.deepEqual(report.rows, [])
  }
}
for (const mode of ['ordinary', 'extra-team', 'extra-slot']) {
  const { runtime, analysis, hits, items, scope } = setup(mode, [fixed, converted, effect('unused', 'def', 50)])
  const before = JSON.stringify(hits)
  const id = items.find(item => item.effect.id.endsWith('fixed')).effect.id
  const report = await analyzeBuffCoverage(scope, runtime, signal)
  const row = report.rows.find(r => r.effectId === id)
  assert.equal(report.count, 5)
  assert.equal(report.total, analysis.total)
  assert.equal(row.count, mode === 'extra-slot' ? 3 : 4, mode)
  const covered = analysis.lines[1].total + (mode === 'extra-slot' ? 0 : analysis.lines[2].total)
  assert.equal(row.damage, covered)
  assert.deepEqual([row.minAmount, row.maxAmount], [500, 500], mode)
  assert.equal(row.coverage, covered / analysis.total)
  assert.ok(!report.rows.some(r => r.effectId.endsWith('unused')))
  const without = await simulateEffectRemoval(scope, runtime, [id], signal)
  const fresh = setup(mode, [converted, effect('unused', 'def', 50)])
  assert.equal(without, fresh.analysis.total, mode + ' removal must recalculate conversions and teammates')
  assert.ok(without < report.total)
  const convertedId = items.find(item => item.effect.id.endsWith('conversion')).effect.id
  const removedTogether = await simulateEffectRemoval(scope, runtime, [id, convertedId, id], signal)
  const neither = setup(mode, [effect('unused', 'def', 50)])
  assert.equal(removedTogether, neither.analysis.total, mode + ' simultaneous removal must match fresh evaluation')
  const removedConversion = await simulateEffectRemoval(scope, runtime, [convertedId], signal)
  assert.notEqual(report.total - removedTogether, (report.total - without) + (report.total - removedConversion))
  assert.equal(JSON.stringify(hits), before)
  assert.equal(runtime.getHitNumbers(hits[1]).total, analysis.lines[1].total)
  const single = { single: true, lines: [analysis.lines[1]] }
  const one = await analyzeBuffCoverage(single, runtime, signal)
  assert.equal(one.count, 1)
  assert.equal(one.total, analysis.lines[1].perHit)
  assert.equal(await simulateEffectRemoval(single, runtime, [id], signal), fresh.analysis.lines[1].perHit)
  const double = { getHitDetail(hit) {
    const evaluation = runtime.getHitDetail(hit).evaluation
    return { evaluation: { ...evaluation, effectRecords: [...evaluation.effectRecords, ...evaluation.effectRecords] } }
  } }
  assert.deepEqual(await analyzeBuffCoverage(scope, double, signal), report)
  if (mode === 'ordinary') {
    const varied = {
      getHitDetail(hit) {
        const evaluation = runtime.getHitDetail(hit).evaluation
        return { evaluation: { ...evaluation, effectRecords: evaluation.effectRecords.map(record =>
          record.effectId === id && record.status === 'applied'
            ? { ...record, amount: hit.id === hits[1].id ? 500 : -25 }
            : record) } }
      },
    }
    const ranged = (await analyzeBuffCoverage(scope, varied, signal)).rows.find(row => row.effectId === id)
    assert.deepEqual([ranged.minAmount, ranged.maxAmount], [-25, 500])
    const exact = (await analyzeBuffCoverage(single, varied, signal)).rows.find(row => row.effectId === id)
    assert.deepEqual([exact.minAmount, exact.maxAmount], [500, 500])
  }
}
assert.equal(buffSourceCategory('drive-disc-1-4set-2pc'), '驱动盘套装')
assert.equal(buffSourceCategory('wengine-0-refine'), '音擎')
assert.equal(buffSourceCategory('agent-2-0'), '角色增益')
assert.equal(buffSourceCategory('agent-2-6'), '影画')
assert.equal(buffSourceCategory('extra-2-0'), '其他')
assert.equal(buffContributionRatio(100, 80, 'remove'), -0.2)
assert.equal(buffContributionRatio(100, 80, 'restore'), 0.25)
assert.equal(buffContributionRatio(100, 0, 'restore'), null)
assert.equal(buffContributionRatio(0, 80, 'remove'), null)
assert.equal(buffContributionRatio(80, 100, 'remove'), 0.25)
assert.equal(buffContributionRatio(80, 100, 'restore'), -0.2)

const { runtime, analysis, items, scope } = setup('ordinary', [fixed, converted])
const line = scope.lines[1]
const zero = await analyzeBuffCoverage({ lines: [{ ...line, total: 0 }], single: false }, {
  getHitDetail: hit => ({ evaluation: { ...runtime.getHitDetail(hit).evaluation, total: 0 } }),
}, signal)
assert.equal(zero.rows[0].coverage, null)
await assert.rejects(analyzeBuffCoverage(scope, { getHitDetail: () => null }, signal), /未同步/)
await assert.rejects(simulateEffectRemoval(scope, { getHitNumbers: () => null }, ['unknown'], signal), /无法结算/)
const url = new URL('../src/components/calculator/FlowBuffAnalysis.vue', import.meta.url)
let reads = 0, removals = 0
const mounted = mountVueSetup(url, { imports: await loadVueSetupImports(url), props: { analysis, effects: items, runtime: {
  getHitDetail(hit) { reads++; return runtime.getHitDetail(hit) },
  getHitNumbers(hit) { removals++; return runtime.getHitNumbers(hit) },
} }, expose: ['open', 'report', 'run', 'hitId', 'without', 'pending', 'selected', 'toggleSelection', 'setSource', 'visibleRows', 'damageChange'] })
const { vm } = mounted
async function settle() {
  await nextTick()
  for (let i = 0; vm.pending && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(vm.pending, '')
}
try {
  assert.equal(reads, 0)
  vm.open = true
  await settle()
  assert.equal(reads, 3)
  assert.equal(removals, 0)
  for (const row of vm.report.rows) vm.toggleSelection(row.effectId)
  assert.equal(vm.selected.length, 2)
  vm.setSource('other')
  assert.equal(vm.selected.length, 2)
  await settle()
  assert.equal(removals, 6, 'each selection change calculates automatically')
  assert.ok(vm.without > 0)
  assert.equal(vm.damageChange.remove, buffContributionRatio(vm.report.total, vm.without, 'remove'))
  assert.equal(vm.damageChange.restore, buffContributionRatio(vm.report.total, vm.without, 'restore'))
  assert.equal(removals, 6, 'both percentages must use the same simulation')
  vm.toggleSelection(vm.report.rows[0].effectId)
  await settle()
  assert.equal(removals, 9, 'deselecting also recalculates')
  assert.equal(vm.without, await simulateEffectRemoval(scope, runtime, vm.selected, signal))
  vm.hitId = line.hit.id
  await settle()
  assert.equal(vm.report.count, 1)
  assert.equal(vm.without, undefined)
  assert.deepEqual(vm.selected, [])
  vm.open = false
  await settle()
  assert.equal(vm.report, undefined)
} finally { mounted.unmount() }
console.log('PASS 全队与单击覆盖、行级禁用、转模、移除复算、按需读取与切换')
