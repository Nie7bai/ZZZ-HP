/** 后端 scripts/compare-affix-solvers.mjs 的离线对照入口。两版只比较共同支持的单流程副词条。 */
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { solveOptimalAffixAllocation as beam } from '../../zzz-hp-backend/scripts/affix-reference/beam-00910d36.ts'
import { solveOptimalAffixAllocation as current } from '../src/utils/affixOptimizer.ts'
import { clearAffixEvalCache, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { rollsToEvalInput } from '../src/utils/affixBenefitAnalysis.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { makeSchemeFixture } from './_affixOptimizerFixture.mjs'
import { recoveryCase, rate, physical, flame } from './_affixRecoveryFixture.mjs'
import { readJson } from './_paths.mjs'

const { values } = parseArgs({ options: {
  scheme: { type: 'string' }, index: { type: 'string' }, rounds: { type: 'string' },
  rolls: { type: 'string' }, fine: { type: 'boolean' },
} })
function positive(value, max) {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error('请输入 1 到 ' + max + ' 之间的整数')
  return n
}
const rounds = positive(values.rounds ?? 3, 100)
const searchPreset = values.fine ? 'fine' : 'balanced'
function measure(input, solve) {
  clearAffixEvalCache()
  const start = performance.now()
  const r = solve(input)
  const ms = performance.now() - start
  const v = rollsToEvalInput(input.entries, r.rollsByEntryId, createEmptyAffixCounts())
  const score = evaluateAffixCounts(input.ctx, v.counts, v.panelDeltas, v.valuePerCount, v.extraGains)
  assert.equal(score.grandTotal, r.totalDamage, '返回的分配无法回算')
  assert.ok(r.usedRolls <= input.maxTotalRolls)
  return { ms, 总伤: r.totalDamage, 已用: r.usedRolls, 分配: r.rollsByEntryId, 实算: r.engineCalls, 截断: r.truncated }
}
function compare(name, input) {
  input.searchPreset = searchPreset
  input.maxTotalRolls = positive(values.rolls ?? input.maxTotalRolls, 60)
  const results = { Beam: [], 当前: [] }
  const solvers = [['Beam', beam], ['当前', current]]
  for (let i = 0; i <= rounds; i++) {
    for (const [key, solve] of solvers) {
      const result = measure(input, solve)
      if (i) results[key].push(result)
    }
    solvers.reverse()
  }
  function summary(samples) {
    const times = samples.map(s => s.ms).sort((a, b) => a - b)
    const middle = (times[Math.floor((rounds - 1) / 2)] + times[Math.floor(rounds / 2)]) / 2
    const { ms: _ms, ...result } = samples[0]
    for (const s of samples) {
      assert.deepEqual(s.分配, result.分配, '同一输入重复求解结果不稳定')
      assert.equal(s.总伤, result.总伤)
    }
    return { ...result, 中位毫秒: +middle.toFixed(2) }
  }
  const old = summary(results.Beam)
  const next = summary(results.当前)
  console.log(JSON.stringify({ 样本: name, 预设: searchPreset, 预算: input.maxTotalRolls, 轮数: rounds,
    Beam: old, 当前: next, 伤害差: next.总伤 - old.总伤, 节省档数: old.已用 - next.已用 }))
}
if (values.scheme) {
  const pack = readJson(values.scheme)
  const schemes = Object.values(pack.schemes ?? {})
  if (!schemes.length) throw new Error('文件中没有可用方案')
  const scheme = schemes[positive(values.index ?? 1, schemes.length) - 1]
  const { fixtureCtx } = makeSchemeFixture(pack, scheme)
  if (!fixtureCtx.hits?.length) throw new Error('未解析到出手，请核对方案及本地预设')
  compare(scheme.name, { ctx: fixtureCtx, maxTotalRolls: 30,
    entries: createGameAffixLibraryEntries().filter(e => e.group === '副词条') })
} else {
  if (values.index) throw new Error('--index 需要和 --scheme 一起使用')
  compare('纯暴击', recoveryCase().fixed(flame))
  for (const defense of [180, 165]) {
    const { fixed } = recoveryCase(defense)
    for (const id of [rate, flame, physical]) compare('防御 ' + defense + ' · ' + id, fixed(id))
  }
}
