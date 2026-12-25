import assert from 'node:assert/strict'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { rollsToEvalInput } from '../src/utils/affixBenefitAnalysis.ts'
import { solveOptimalAffixAllocation } from '../src/utils/affixOptimizer.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { clearAffixEvalCache, evaluateAffixCounts, evaluateAffixExternalPanel } from '../src/utils/optimalAffixAlloc.ts'
import { solveTheoryLoadout, theoryContext, withTheoryMains } from '../src/utils/theoryLoadout.ts'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { eventFixture } from './_eventElementHarness.mjs'
import { BUFFS_JSON, readJson } from './_paths.mjs'

const defaults = createGameAffixLibraryEntries()
const ids = ['substat:pen', 'substat:critRate', 'substat:critDmg']
const amounts = rolls => ids.map(id => rolls[id] ?? 0)
const effect = (id, stat, value) => createEmptyBuffEffect({ id, stat, value, enabledDefault: true, applyTarget: 'team' })
const misses = []

// 首行禁用原减防，次行启用。两行都按期望暴击，新增减防同时作用于两行。
function events(owner, defense, penRate, reduction, counts, panels) {
  const { context } = eventFixture({
    agents: [owner, testAgent('power')], panels, damageType: 'normal', enemyInput: { defense },
    effects: [effect('rate', 'penRate', penRate), effect('fixed', 'reduceDefense', reduction)],
    skillDefinition: { multiplierMode: 'fixed', baseMult: 850 },
  })
  context.hits = context.hits.map((hit, i) => ({ ...hit, count: counts[i] }))
  return context
}

function replay(ctx, entries, rolls, total, panel) {
  clearAffixEvalCache()
  const values = rollsToEvalInput(entries, rolls, createEmptyAffixCounts())
  const actual = evaluateAffixCounts(ctx, values.counts, values.panelDeltas, values.valuePerCount, values.extraGains)
  assert.equal(actual.grandTotal, total)
  assert.equal(actual.eventLines.reduce((sum, event) => sum + event.total, 0), total)
  assert.deepEqual(actual.external, panel)
}

async function checkSetAndMain() {
  const owner = testAgent('owner')
  Object.assign(owner.basePanel, { atk: 1461, critRate: 53, critDmg: 155 })
  const ctx = events(owner, 973, 53, 39, [5, 1])
  const fourIds = ['SuitPufferElectro', 'hormone', 'SuitThunderMetal', 'SuitBranch&BladeSong',
    'Monument_of_the_Star', 'woodpecker', 'SuitWutheringSalon']
  const twoIds = fourIds.filter(id => id !== 'Monument_of_the_Star')
  ctx.panelContext.driveDiscs = ctx.driveDiscs = readJson(BUFFS_JSON).driveDiscs.filter(d => fourIds.includes(d.id))
  assert.equal(ctx.driveDiscs.length, 7)
  const fourth = ['main:slot4:externalAtkPercent', 'main:slot4:critRate', 'main:slot4:critDmg']
  const fifth = ['main:slot5:penRate', 'main:slot5:dmgBonus']
  const sixth = 'main:slot6:externalAtkPercent'
  const input = {
    ctx, fourIds, twoIds, entries: defaults.filter(e => [...fourth, ...fifth, sixth, ...ids].includes(e.id)),
    maxTotalRolls: 18, extraCost: 1, searchPreset: 'fine',
    rollLimits: ids.map((entryId, i) => ({ entryId, mode: 'max', count: [11, 6, 8][i] })),
    attributeLimits: [{ key: 'critRate', mode: 'min', threshold: 65 }, { key: 'critRate', mode: 'max', threshold: 101 },
      { key: 'critDmg', mode: 'min', threshold: 204 }, { key: 'atk', mode: 'min', threshold: 2359 }],
  }
  // 四、六号位共占两档。固定穿透不改变这三项局外属性，先检查双暴及攻击，再枚举每个合法穿透档。
  const pairs = []
  let best = 0, feasible = 0
  for (const four of fourIds) for (const two of twoIds) {
    if (four === two) continue
    const pair = { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two }
    pairs.push(pair)
    for (const main of fourth) for (const element of [fifth[0], fifth[1] + ':电']) {
      const plan = withTheoryMains(theoryContext(ctx, pair), { [main]: 1, [element]: 1, [sixth]: 1 })
      for (let critRate = 0; critRate <= 6; critRate++) for (let critDmg = 0; critDmg <= 8; critDmg++) {
        const counts = { ...createEmptyAffixCounts(), critRate, critDmg }
        const panel = evaluateAffixExternalPanel(plan, counts)
        if (panel.critRate < 65 || panel.critRate > 101 || panel.critDmg < 204 || panel.atk < 2359) continue
        for (let pen = 0; pen <= 11 && pen + critRate + critDmg <= 16; pen++) {
          best = Math.max(best, evaluateAffixCounts(plan, { ...counts, pen }).grandTotal)
          feasible++
        }
      }
    }
  }
  assert.deepEqual([pairs.length, feasible, best], [36, 4324, 774198])
  for (const initial of pairs) {
    clearAffixEvalCache()
    const result = await solveTheoryLoadout({ ...input, ctx: { ...ctx, driveDiscSelection: initial } })
    assert.ok(!result.exhaustive && !result.truncated && result.comparison.passed)
    assert.ok(result.searchStats.jointRefits <= 4)
    replay(result.ctx, input.entries.filter(e => ids.includes(e.id)), result.rolls, result.total, result.panels.after)
    if (result.total !== best) misses.push({ test: '换套和四号位', initial, actual: result.total, best })
    else {
      assert.equal(result.pair.fourPieceDriveDiscId, 'SuitThunderMetal')
      assert.equal(result.pair.twoPieceDriveDiscId, 'SuitBranch&BladeSong')
      assert.equal(result.rolls[fourth[0]], 1)
      assert.deepEqual([result.used, ...amounts(result.rolls)], [18, 2, 6, 8])
    }
  }
  console.log('换套和四号位', { starts: pairs.length, best, missed: misses.length })
}

function checkReductionAndCrit() {
  const ctx = events(testAgent('owner'), 905, 13, 59, [6, 4],
    { owner: makePanel({ atk: 3150, critRate: 77, critDmg: 146 }), power: makePanel() })
  const custom = { id: 'trial', group: '副词条', target: 'gain:reduceDefense', label: '减防', perRoll: 2.5, cap: 30, rollCost: 1 }
  const entries = [...defaults.filter(e => ids.includes(e.id)), custom]
  let visited = 0, best = 0, bestCapped = 0
  for (let trial = 0; trial <= 21; trial++) {
    const { extraGains } = rollsToEvalInput([custom], { trial }, createEmptyAffixCounts())
    for (let pen = 0; pen + trial <= 21; pen++) for (let critRate = 0; pen + trial + critRate <= 21; critRate++) {
      for (let critDmg = 0; pen + trial + critRate + critDmg <= 21; critDmg++) {
        const counts = { ...createEmptyAffixCounts(), pen, critRate, critDmg }
        const total = evaluateAffixCounts(ctx, counts, undefined, undefined, extraGains).grandTotal
        best = Math.max(best, total)
        if (trial <= 14) bestCapped = Math.max(bestCapped, total)
        visited++
      }
    }
  }
  assert.deepEqual([visited, best], [12650, 956140])
  const solve = (options = {}) => {
    clearAffixEvalCache()
    const result = solveOptimalAffixAllocation({ ctx, entries, maxTotalRolls: 21, searchPreset: 'fine', ...options })
    replay(ctx, options.entries ?? entries, result.rollsByEntryId, result.totalDamage, result.panels.after)
    return result
  }
  const result = solve()
  assert.ok(!result.exhaustive && !result.truncated && result.phasesCompleted.includes('逐档搜索'))
  console.log('自定义减防和双暴', { actual: result.totalDamage, best, engineCalls: result.engineCalls })
  if (result.totalDamage !== best) misses.push({ test: '自定义减防和双暴', actual: result.totalDamage, best })
  else assert.deepEqual([...amounts(result.rollsByEntryId), result.rollsByEntryId.trial], [0, 2, 3, 16])

  // 撤掉固定穿透后仍须读到各行的防御值。把减防放在双暴之前，不能依赖条目顺序。
  const withoutPen = solve({ entries: entries.filter(e => e.id !== ids[0]).reverse() })
  assert.ok(!withoutPen.exhaustive && !withoutPen.truncated)
  assert.equal(withoutPen.totalDamage, best)
  const reserved = solve({
    rollLimits: [{ entryId: 'trial', mode: 'min', count: 1 }, { entryId: 'trial', mode: 'max', count: 18 }],
    attributeLimits: [{ key: 'critRate', mode: 'min', threshold: 79 }, { key: 'critDmg', mode: 'min', threshold: 155 }],
  })
  assert.ok(reserved.comparison.passed && !reserved.exhaustive && !reserved.truncated)
  assert.equal(reserved.totalDamage, best)
  const capped = solve({ rollLimits: [{ entryId: 'trial', mode: 'max', count: 14 }] })
  assert.equal(capped.totalDamage, bestCapped)
  assert.equal(capped.rollsByEntryId.trial, 14)
  const limited = solve({ maxEngineCalls: result.engineCalls - 1 })
  assert.ok(limited.truncated && limited.totalDamage <= best)
  assert.equal(limited.engineCalls, result.engineCalls - 1)
}

await checkSetAndMain()
checkReductionAndCrit()
assert.deepEqual(misses, [], '精细档遗漏了更高伤害的合法分配')
