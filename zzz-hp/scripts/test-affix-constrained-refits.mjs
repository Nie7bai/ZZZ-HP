import assert from 'node:assert/strict'
import { eventFixture } from './_eventElementHarness.mjs'
import { mindscapeWithEffects, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { clearAffixEvalCache, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { solveTheoryLoadout, theoryContext, withTheoryMains } from '../src/utils/theoryLoadout.ts'

const pen = 'substat:pen'
const crit = 'substat:critRate'
const mains = { 'main:slot4:externalAtkPercent': 1, 'main:slot5:penRate': 1, 'main:slot6:externalAtkPercent': 1 }
const entries = createGameAffixLibraryEntries().filter(e => e.id in mains || e.id === pen || e.id === crit)
function disc(id, mods, effects = []) {
  return { id, name: id, twoPieceMods: { ...createEmptyBuffStatModifiers(), ...mods },
    twoPieceEffects: [], fourPieceBuffs: mindscapeWithEffects(effects)[0] }
}
function makeCase(critRate, threshold, discs, critDmg) {
  clearAffixEvalCache()
  const owner = testAgent('owner')
  Object.assign(owner.basePanel, { atk: 1439, critRate, critDmg })
  const { context: ctx } = eventFixture({
    agents: [owner, testAgent('power')], effects: [], damageType: 'normal',
    skillDefinition: { multiplierMode: 'fixed', baseMult: 850 }, enemyInput: { defense: 939 },
  })
  ctx.panelContext.driveDiscs = ctx.driveDiscs = discs
  return { ctx, entries, maxTotalRolls: 30, extraCost: 1, searchPreset: 'fine',
    fourIds: [discs[0].id], twoIds: discs.slice(1).map(d => d.id),
    attributeLimits: [{ key: 'critRate', mode: 'min', threshold }] }
}

// 固定 4、6 号位攻击，各占 1 档。连未用满的预算一起枚举，不用求解器的候选或排序。
function enumerate(input) {
  const candidates = []
  const threshold = input.attributeLimits[0].threshold
  for (const four of input.fourIds) for (const two of input.twoIds) {
    const pair = { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two }
    const plan = withTheoryMains(theoryContext(input.ctx, pair), mains)
    for (let p = 0; p <= 28; p++) for (let c = 0; c <= 28 - p; c++) {
      const value = evaluateAffixCounts(plan, { ...createEmptyAffixCounts(), pen: p, critRate: c })
      candidates.push({ four, two, p, c, total: value.grandTotal, rate: value.external.critRate })
    }
  }
  const best = candidates.filter(row => row.rate >= threshold).sort((a, b) => b.total - a.total)[0]
  const full = (two, p) => candidates.find(r => r.four === best.four && r.two === two && r.p === p && r.c === 28 - p)
  return { best, full, candidates }
}

async function solve(input) {
  clearAffixEvalCache()
  const r = await solveTheoryLoadout(input)
  assert.equal(r.truncated, false)
  assert.equal(r.comparison.passed, true)
  assert.equal(r.used, 30)
  return { four: r.four, two: r.two, p: r.rolls[pen] ?? 0, c: r.rolls[crit] ?? 0,
    total: r.total, rate: r.panels.after.critRate }
}

// 不含任何防御区套装。沿用原分配时，六个暴击套都会排在暂不达标的暴伤套前面。
const setCase = makeCase(81, 97, [
  disc('base', {}), ...Array.from({ length: 6 }, (_, i) => disc('crit' + i, { critRate: 8 })),
  disc('damage', { critDmg: 16 }),
], 156)
const setTruth = enumerate(setCase)
assert.equal(setTruth.best.two, 'damage')
assert.ok(setTruth.full('crit0', 23).rate >= 97)
assert.ok(setTruth.full('damage', 23).rate < 97)
assert.ok(setTruth.best.total > setTruth.full('crit0', 23).total)

// 只交叉首名。原四件套配暴击两件更强，新四件套与穿透两件只能由防御区补算找到。
const defenseCase = makeCase(5, 55, [
  disc('base', { critDmg: 120 }), disc('crit', { critRate: 8 }), disc('pen', { penRate: 8 }),
  disc('boost', {}, [createEmptyBuffEffect({ id: 'up', stat: 'dmgBonus', value: 100, enabledDefault: true })]),
], 20)
Object.assign(defenseCase, { fourIds: ['base', 'boost'], twoIds: ['crit', 'pen'], setRounds: 1, setTop: 1, setRefits: 1 })
const defenseTruth = enumerate(defenseCase)
assert.deepEqual([defenseTruth.best.four, defenseTruth.best.two, defenseTruth.best.p, defenseTruth.best.c], ['boost', 'pen', 7, 21])
assert.equal(defenseTruth.best.rate, 55.4)
assert.ok(defenseTruth.full('pen', 8).rate < 55)
assert.ok(defenseTruth.full('pen', 1).total > defenseTruth.full('pen', 0).total)

assert.deepEqual({ sets: await solve(setCase), defense: await solve(defenseCase) },
  { sets: setTruth.best, defense: defenseTruth.best })
// 暴击率达标之后依然可能值得从穿透换回几档。单独减一档会降伤，必须按相同预算比较。
const exchangeCase = makeCase(46, 85, defenseCase.ctx.driveDiscs, 156)
Object.assign(exchangeCase, { fourIds: ['base', 'boost'], twoIds: ['crit', 'pen'], setRounds: 1, setTop: 1, setRefits: 1 })
const exchangeTruth = enumerate(exchangeCase)
assert.equal(exchangeTruth.best.p, 5)
assert.ok(exchangeTruth.full('pen', 9).rate >= 85)
assert.deepEqual(await solve(exchangeCase), exchangeTruth.best)

// 穿透上限和暴击保底同时生效，补算不能借走锁住的档数。
const limited = await solve({ ...defenseCase, rollLimits: [
  { entryId: pen, mode: 'max', count: 6 }, { entryId: crit, mode: 'min', count: 22 },
] })
const feasible = defenseTruth.candidates.filter(r => r.rate >= 55 && r.p <= 6 && r.c >= 22)
assert.deepEqual(limited, feasible.sort((a, b) => b.total - a.total)[0])
const eventId = defenseCase.ctx.hits[0].id
const eventRule = { ...defenseCase.attributeLimits[0], eventId }
assert.deepEqual(await solve({ ...defenseCase, attributeLimits: [eventRule] }), defenseTruth.best)
const impossible = await solveTheoryLoadout({ ...defenseCase, attributeLimits: [{ ...eventRule, threshold: 180 }] })
assert.equal(impossible.comparison.passed, false)
assert.ok(impossible.comparison.rows[0].after < 180)

const cancel = new AbortController()
await assert.rejects(solveTheoryLoadout({ ...defenseCase, rateFlows(value) {
  if (value.grandTotal === defenseTruth.best.total) cancel.abort()
} }, { signal: cancel.signal }), { name: 'AbortError' })
console.log('通过换套后重分配与暴击率下限处固定穿透交换的双事件穷举对照')
