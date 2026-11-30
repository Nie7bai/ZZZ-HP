/**
 * 卡池轨道：日期归一 + 期数覆盖比例与分道
 *
 * 运行：npx vite-node scripts/test-banner-spans.mjs
 */
import {
  BANNER_PHASES,
  formatBannerAgentLabel,
  normalizeBannerDate,
  resolveBannerSpans,
  STANDARD_AGENTS,
} from '../src/data/bannerSchedule.ts'

let failed = 0
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`}`)
}

console.log('=== 日期归一 ===')
check('点分日期补零', normalizeBannerDate('2026.6.26'), '2026-06-26')
check('已是标准格式', normalizeBannerDate('2026-06-26'), '2026-06-26')
check('待更新占位', normalizeBannerDate('日期待更新'), null)
check('空值', normalizeBannerDate(''), null)

console.log('\n=== 覆盖判定（按日期重叠天数）===')
const oneColumn = [{ start: '2026.10.21', end: '2026.11.04' }]
check(
  '3.3 上半覆盖单期',
  resolveBannerSpans(oneColumn, BANNER_PHASES).map((span) => [span.title, span.firstIndex, span.lastIndex]),
  [['3.3 上半', 0, 0]],
)

const twoColumns = [
  { start: '2025.12.30', end: '2026.01.13' },
  { start: '2026.01.13', end: '2026.01.27' },
]
check(
  '2.5 上半跨两期',
  resolveBannerSpans(twoColumns, BANNER_PHASES).map((span) => [span.title, span.firstIndex, span.lastIndex]),
  [
    ['2.5 上半', 0, 1],
    ['2.5 独家重映', 1, 1],
  ],
)

console.log('\n=== 只压到相邻期几天也按天数占比 ===')
const partialColumns = [
  { start: '2026.06.19', end: '2026.07.03' },
  { start: '2026.07.03', end: '2026.07.17' },
]
check(
  '3.0 上半在第二期只占 5/14',
  resolveBannerSpans(partialColumns, BANNER_PHASES)
    .filter((span) => span.title === '3.0 上半')
    .map((span) => [span.firstIndex, span.lastIndex, Number(span.endRatio.toFixed(4))]),
  [[0, 1, 0.3571]],
)

console.log('\n=== 相邻卡池首尾相接，同一期按天分界 ===')
const boundaryColumns = [
  { start: '2026.10.21', end: '2026.11.04' },
  { start: '2026.11.07', end: '2026.11.19' },
]
check(
  '3.3 上下半共享第二期但互不重叠',
  resolveBannerSpans(boundaryColumns, BANNER_PHASES)
    .filter((span) => span.title.startsWith('3.3'))
    .map((span) => [
      span.title,
      span.firstIndex,
      span.lastIndex,
      Number(span.startRatio.toFixed(4)),
      Number(span.endRatio.toFixed(4)),
      span.lane,
    ]),
  [
    ['3.3 上半', 0, 1, 0, 0.3333, 0],
    ['3.3 下半', 1, 1, 0.3333, 1, 0],
  ],
)

console.log('\n=== 同时进行的卡池分道 ===')
const overlapColumns = [
  { start: '2026.01.23', end: '2026.02.06' },
  { start: '2026.02.06', end: '2026.02.20' },
]
const overlapSpans = resolveBannerSpans(overlapColumns, BANNER_PHASES).filter(
  (span) => span.title.startsWith('2.5') || span.title.startsWith('2.6'),
)
check(
  '2.5 上半与独家重映不同道',
  overlapSpans.map((span) => [span.title, span.lane]),
  [
    ['2.5 上半', 0],
    ['2.5 独家重映', 1],
    ['2.6 上半', 0],
  ],
)

console.log('\n=== 边界 ===')
check('无期数', resolveBannerSpans([], BANNER_PHASES), [])
check(
  '期数缺日期跳过',
  resolveBannerSpans([{ start: '日期待更新', end: '' }], BANNER_PHASES).length,
  0,
)
check(
  '分道上限截断',
  resolveBannerSpans(
    [{ start: '2026.07.24', end: '2026.08.07' }],
    BANNER_PHASES.filter((record) => record.version === '3.1'),
    2,
  ).map((span) => span.lane),
  [0, 1],
)

console.log('\n=== 标签 ===')
const agents = BANNER_PHASES.find((record) => record.version === '3.3' && record.phase === '1').agents
check('新角色与复刻标记', agents.map(formatBannerAgentLabel), ['菲欧妮(新)', '维琳娜①'])

if (failed) {
  console.error(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nall passed')
