import assert from 'node:assert/strict'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { inventoryRule, solveInventory } from '../src/utils/inventoryOptimizer.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'
import { discInputs, discSelection } from '../src/utils/driveDiscBuild.ts'
import { buildDiscTeam } from '../src/utils/discTrial.ts'

const agents = ['owner', 'power', 'third'].map((id) => testAgent(id))
const effect = createEmptyBuffEffect({
  id: 'support',
  stat: 'dmgBonus',
  kind: 'convert',
  enabledDefault: true,
  applyTarget: 'team',
  convert: { from: 'atk', panelSource: 'external', ratioPercent: 100, initialBase: 2000, cap: null },
})
const f = eventFixture({ agents, damageType: 'normal', effects: [effect], sourceSlot: 1 })
const driveDiscs = ['A', 'B'].map((id) => ({
  id,
  name: id,
  twoPieceMods: { ...createEmptyBuffStatModifiers(), externalAtkPercent: id === 'A' ? 10 : 0 },
}))
const empty = () => ({ individual: true, pieces: [], extraPairs: [] })
function build(pieces) {
  const discBuild = { ...empty(), pieces }
  const { twoPieceDriveDiscId, fourPieceDriveDiscId } = discSelection(pieces)
  return { discBuild, twoPieceDriveDiscId, fourPieceDriveDiscId }
}
function real(sets) {
  const teamSlots = f.teamSlots.map((s, i) => ({ ...s, ...build(sets[i]) }))
  const activeSlotPanels = Object.fromEntries(
    teamSlots.map((slot) => [
      slot.agentId,
      computeExternalPanelFromTeamSlot({ slot, driveDiscs, agents, wengines: [] }),
    ]),
  )
  return eventRuntimeInput(f, {
    contextInput: { teamSlots, activeSlotPanels, driveDiscs, driveDiscMainStats: discInputs(sets[0]) },
  })
}
const input = real([[], [], []])
const flow = { id: 'a', name: 'A', weight: 1, hits: f.hits }
const rules = agents.map((a, i) => inventoryRule(i))
const sets = rules.map((r, i) =>
  r.positions.map((pos) => {
    const slot = pos.slot
    const main = ['hpFlat', 'atkFlat', 'defFlat', 'critDmg', 'penRate', 'energyRegen'][slot - 1]
    const key = ['pen', 'mastery', 'critRate'][i]
    if (slot !== 2) pos.sub = key
    return {
      id: i + '-' + slot,
      rank: 'B',
      slot,
      level: 0,
      main,
      mainValue: slot === 2 ? [10, 30, 90][i] : 1,
      setId: slot <= 4 ? 'A' : 'B',
      subs: [{ key: slot === 2 ? 'pen' : key, upgrades: 0 }],
    }
  }),
)
const request = { input, rules, pieces: sets.flat(), sync: () => {}, flows: [flow], excluded: [] }
const run = (changes = {}, budget) =>
  solveInventory({ ...request, ...changes }, new AbortController().signal, undefined, budget)
const before = JSON.stringify(input.contextInput.teamSlots)
const result = await run()
assert.equal(result.exact, true)
assert.equal(result.count, 6)
const reference = []
for (const i of [0, 1, 2])
  for (const j of [0, 1, 2]) {
    if (i === j) continue
    const order = [i, j, 3 - i - j]
    const runtime = createBuffCalculationRuntime(
      real(sets.map((set, k) => set.map((p) => (p.slot === 2 ? sets[order[k]][1] : p)))),
    )
    reference.push(flow.hits.reduce((n, h) => n + runtime.getHitDetail(h).evaluation.total, 0))
  }
assert.deepEqual(
  result.results.map((t) => t.damage),
  reference.sort((a, b) => b - a),
)
const top = result.results[0]
assert.equal(new Set(top.assignments.flatMap((a) => a.build.pieces.map((p) => p.id))).size, 18)
assert.equal(top.assignments[1].build.pieces[1].mainValue, 90, 'support should get best disc')
assert.equal(JSON.stringify(input.contextInput.teamSlots), before)
const worn = buildDiscTeam(input.contextInput, top.assignments, request.sync)
const runtime = createBuffCalculationRuntime({ ...input, contextInput: worn })
assert.equal(
  top.damage,
  f.hits.reduce((n, h) => n + runtime.getHitDetail(h).evaluation.total, 0),
)
const restricted = structuredClone(rules)
restricted[0].limits = [{ key: 'atk', mode: 'min', threshold: 2290, eventId: f.hits[0].id }]
restricted[1].limits = [{ key: 'atk', mode: 'maintain', threshold: '' }]
restricted[2].four = 'A'
restricted[2].two = 'B'
const alternate = { ...flow, id: 'b', weight: 3, hits: [{ ...f.hits[0], count: 0 }, f.hits[1]] }
const multi = await run({
  rules: restricted,
  flows: [flow, alternate],
})
assert.equal(multi.results.length, 2)
assert.equal(multi.results[0].assignments[0].build.pieces[1].mainValue, 90)
const [one, two] = multi.results[0].flowScore.rows
assert.equal(multi.results[0].score, (one.improvement + 3 * two.improvement) / 4)
const chosen = multi.results[0].assignments
const equipped = buildDiscTeam(input.contextInput, chosen, request.sync)
const equippedRuntime = createBuffCalculationRuntime({ ...input, contextInput: equipped })
const [firstHit, secondHit] = f.hits.map(hit => equippedRuntime.getHitNumbers(hit).total)
assert.deepEqual([one.damage, two.damage], [firstHit + secondHit, secondHit])
restricted[0].limits[0].eventId = f.hits[1].id
const swapped = await run({ rules: restricted, flows: [alternate, flow] })
assert.deepEqual(swapped.results[0].flowScore.rows, [two, one])
restricted[0].limits[0].eventId = 'gone'
assert.equal((await run({ rules: restricted })).unknown, true)
const fixed = structuredClone(rules.slice(0, 2))
fixed[0].positions[1].fixed = true
const pair = await run({ input: { ...input, contextInput: worn }, rules: fixed })
assert.equal(pair.count, 1)
assert.equal(pair.results[0].assignments[0].build.pieces[1].id, top.assignments[0].build.pieces[1].id)
assert.equal((await run({ excluded: ['0-2'] })).results.length, 0)
assert.equal((await run({ input: { ...input, contextInput: worn }, rules: [rules[0]] })).count, 1)
const approx = await run({}, 3)
assert.equal(approx.exact, false)
assert.ok(approx.results.length && approx.count <= 3)
await assert.rejects(solveInventory(request, AbortSignal.abort()))
console.log('joint inventory OK', reference)

const many = structuredClone(rules)
for (const rule of many) for (const position of rule.positions) position.sub = ''
const wide = await run({ rules: many }, 40)
assert.equal(wide.exact, false)
assert.equal(wide.results.length, 10)
for (const row of wide.results)
  assert.equal(new Set(row.assignments.flatMap((a) => a.build.pieces.map((p) => p.id))).size, 18)
const frozen = structuredClone(rules)
frozen[0].positions[0].fixed = true
const original = real(sets)
const fromTemporary = await run({
  input: original,
  rules: frozen,
  pieces: request.pieces.filter((p) => p.id !== '0-1'),
})
assert.equal(fromTemporary.results[0].assignments[0].build.pieces[0].inventory, undefined)
assert.equal(fromTemporary.results[0].assignments[0].build.pieces[0].id, '0-1')
const config = structuredClone(rules)
config[0].positions[5].mains = ['impact']
await assert.rejects(run({ rules: config }), /6 号位/)
console.log('limited search OK', wide.count)

const { applyDiscTeam } = await import('../src/utils/discTrial.ts')
const { isUsableScheme } = await import('../src/utils/schemeQuarantine.ts')
const { resolveActivePanel } = await import('../src/utils/agentPanelSources.ts')
const ctx = input.contextInput
const panels = Object.fromEntries(
  agents.map(({ id }) => [id, { active: 'affixDerived', affixDerivedPanel: ctx.activeSlotPanels[id] }]),
)
const originalGear = ctx.teamSlots.map((s) => [s.wengineId, s.wengineRefine])
assert.throws(() => applyDiscTeam(ctx, { ...panels, third: undefined }, top.assignments, request.sync))
assert.equal(JSON.stringify(ctx.teamSlots), before)
applyDiscTeam(ctx, panels, top.assignments, request.sync)
const reopened = JSON.parse(
  JSON.stringify({
    id: 'joint',
    name: 'test',
    savedAt: 123,
    teamSlots: ctx.teamSlots,
    panelState: { slotPanels: panels },
    slots: [],
  }),
)
assert.equal(isUsableScheme(reopened), true)
assert.deepEqual(
  reopened.teamSlots.map((s) => [s.wengineId, s.wengineRefine]),
  originalGear,
)
const restored = reopened.panelState.slotPanels
const final = createBuffCalculationRuntime({
  ...input,
  contextInput: {
    ...ctx,
    teamSlots: reopened.teamSlots,
    activeSlotPanels: Object.fromEntries(agents.map(({ id }) => [id, resolveActivePanel(restored[id])])),
    driveDiscMainStats: restored.owner.affixDriveDiscMainStats,
  },
})
assert.equal(
  f.hits.reduce((n, h) => n + final.getHitDetail(h).evaluation.total, 0),
  top.damage,
)
console.log('application and reload OK', top.damage)
