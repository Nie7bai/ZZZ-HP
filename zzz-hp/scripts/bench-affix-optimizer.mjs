/** npm run test:perf，使用 --calibrate 加跑四组真实长流程。 */
import {
  affixGroupCaps, createDefaultAffixLibraryState, resolveAffixLibrary,
  resolveAffixLibraryAll, setAffixLibraryEntryEnabled,
} from '../src/utils/affixLibrary.ts'
import { solveOptimalAffixAllocation } from '../src/utils/affixOptimizer.ts'
import { clearAffixEvalCache } from '../src/utils/optimalAffixAlloc.ts'
import { makeCtx, makeHits, makePenRateFixture } from './_affixOptimizerFixture.mjs'

const all = resolveAffixLibraryAll(createDefaultAffixLibraryState())
const hits8 = makeCtx({ hits: makeHits(8) })
// ---- 预设实测校准（只打印、不断言：这些数字用来定 AFFIX_SEARCH_PRESETS）----
// 关键结论：门槛按「单档边际 / 本路最佳单档边际」比较时，cap=1 的主属性条目
// （穿透率 24%、防御力 48% 这类一击就吃掉一大块）会占据分母，把「单档值小但能连吃
// 多档」的副词条一律筛掉，于是最优解根本花不完 46 档预算。门槛必须很小。
// 三组扫描包含同一个交点，保留各自的展示位置，只执行一次相同配置。
const measured = new Map()
const sweep = (label, extra) => {
  const settings = { initialCandidateThreshold: 0.005, routeRetentionRatio: 0.95, minRetainedRoutes: 1, maxRetainedRoutes: 8, ...extra }
  const key = JSON.stringify(settings)
  if (measured.has(key)) {
    console.log(`      ${label}：同「${measured.get(key)}」，复用该次测量`)
    return
  }
  measured.set(key, label)
  clearAffixEvalCache()
  const t0 = Date.now()
  const r = solveOptimalAffixAllocation({
    ctx: hits8, entries: all, maxTotalRolls: 46, ...settings,
  })
  console.log(
    `      ${label}：淘汰 ${r.initialDropped}／存活 ${r.survivedRoutes}（保底救回 ${r.routeFloorSaved}／上限截顶 ${r.routeCapDropped}）` +
    `／保留 ${r.searchParams.minRetainedRoutes}-${r.searchParams.maxRetainedRoutes}／用档 ${r.usedRolls}／计算量 ${Math.round(r.workUsed)}／${Date.now() - t0}ms／截断 ${r.truncated}／总伤 ${r.totalDamage.toFixed(1)}`,
  )
}
console.log('    [校准] 初始门槛扫描（比例 0.95、保留 1-8）')
for (const t of [0, 0.001, 0.002, 0.003, 0.005, 0.008, 0.01, 0.02, 0.05, 0.1, 0.2, 0.3]) {
  sweep(`门槛 ${t}`, { initialCandidateThreshold: t })
}
console.log('    [校准] 层内比例扫描（门槛 0.005、保留 1-8）')
for (const ratio of [1, 0.99, 0.95, 0.9, 0.8, 0.5, 0]) {
  sweep(`比例 ${ratio}`, { initialCandidateThreshold: 0.005, routeRetentionRatio: ratio })
}
console.log('    [校准] 最大保留路线扫描（门槛 0.005、比例 0.95）')
for (const b of [1, 2, 3, 5, 8, 16]) {
  sweep(`上限 ${b}`, { initialCandidateThreshold: 0.005, maxRetainedRoutes: b })
}

console.log(`共执行 ${measured.size} 组不同参数`)
const { fixtureCtx, flow } = makePenRateFixture()
let libState = createDefaultAffixLibraryState()
libState = setAffixLibraryEntryEnabled(libState, 'set:penRate:8', true)
const uiEntries = resolveAffixLibrary(libState)
const uiCaps = affixGroupCaps(libState)
clearAffixEvalCache()
const autoT0 = Date.now()
const fixtureAuto = solveOptimalAffixAllocation({
  ctx: fixtureCtx,
  entries: uiEntries,
  maxTotalRolls: 30,
  groupCaps: uiCaps,
})
const fixtureAutoMs = Date.now() - autoT0
console.log(
  `    [耗时] 求最优分配 均衡预设 全库+2件穿透 ${fixtureAutoMs}ms workUsed=${fixtureAuto.workUsed}/${fixtureAuto.workBudget} engine=${fixtureAuto.engineCalls} 存活=${fixtureAuto.survivedRoutes} path=${fixtureAuto.fitRounds}`,
)

if (process.argv.includes('--calibrate') || process.env.AFFIX_CALIBRATE === '1') {
  console.log(`[校准] 真实方案（${flow.hits.length} 命中）预设实测`)
  const candidates = [
    ['参考(门槛0/比例0/保留16)', { initialCandidateThreshold: 0, routeRetentionRatio: 0, minRetainedRoutes: 16, maxRetainedRoutes: 16 }],
    ['精细 fine', { searchPreset: 'fine' }],
    ['均衡 balanced', { searchPreset: 'balanced' }],
    ['快速 fast', { searchPreset: 'fast' }],
  ]
  let ref
  for (const [label, extra] of candidates) {
    clearAffixEvalCache()
    const t0 = Date.now()
    const r = solveOptimalAffixAllocation({
      ctx: fixtureCtx, entries: uiEntries, maxTotalRolls: 30,
      groupCaps: uiCaps, ...extra,
    })
    const ms = Date.now() - t0
    ref ??= r.totalDamage
    if (!Number.isFinite(ref) || ref <= 0) throw new Error('参考总伤无效，无法比较其他预设')
    console.log(
      `      ${label}：门槛 ${r.searchParams.initialCandidateThreshold}／比例 ${r.searchParams.routeRetentionRatio}／保留 ${r.searchParams.minRetainedRoutes}-${r.searchParams.maxRetainedRoutes}` +
      `｜淘汰 ${r.initialDropped}／存活 ${r.survivedRoutes}（保底救回 ${r.routeFloorSaved}／上限截顶 ${r.routeCapDropped}）／用档 ${r.usedRolls}` +
      `｜计算量 ${Math.round(r.workUsed)}／${ms}ms／截断 ${r.truncated}` +
      `／总伤 ${r.totalDamage.toFixed(1)}／相对参考 ${((r.totalDamage / ref) * 100).toFixed(3)}%`,
    )
  }
}
