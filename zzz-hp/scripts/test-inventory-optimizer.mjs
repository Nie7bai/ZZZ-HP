import assert from 'node:assert/strict'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect, packFromBlocks } from '../src/utils/buffEffect.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { inventoryRule, solveInventory } from '../src/utils/inventoryOptimizer.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'
import { discInputs, discSelection } from '../src/utils/driveDiscBuild.ts'
import { applyDiscTeam, buildDiscTeam, compareEquippedDiscs } from '../src/utils/discTrial.ts'
import {
  buildDefaultBuffSelection, collectAllBuffEffects, createEmptyMultiSlotBuffSelection,
  mergeDefaultBuffSelectionIntoMulti, setBuffEffectEnabled,
} from '../src/utils/panelBuffCalc.ts'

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

// 两套装备的块号、效果号均相同，试穿时同步勾选只操作临时副本。
{
  const catalog = driveDiscs.map(disc => ({
    ...disc, fourPieceBuffs: packFromBlocks([{ id: 'block', name: '套装', effects: [
      createEmptyBuffEffect({ id: 'atk', stat: 'atk', value: 500, applyTarget: 'self', enabledDefault: true }),
    ] }]),
  }))
  const selection = createEmptyMultiSlotBuffSelection()
  const wear = pieces => {
    const runtime = real([pieces, sets[1], sets[2]])
    return { ...runtime, contextInput: { ...runtime.contextInput, driveDiscs: catalog, slotBuffSelections: selection } }
  }
  const base = wear(sets[0])
  const items = teamSlots => collectAllBuffEffects({ ...base.contextInput, teamSlots })
  const { effect } = items(base.contextInput.teamSlots).find(item => item.sourceKey === 'drive-disc-0-4set')
  setBuffEffectEnabled(selection, 0, effect.id, effect.applyTarget, false)
  const sync = (team, multi) => {
    const all = items(team)
    mergeDefaultBuffSelectionIntoMulti(multi, 0, all, buildDefaultBuffSelection(all))
  }
  const swapped = sets[0].map(piece => ({ ...piece, setId: piece.setId === 'A' ? 'B' : 'A' }))
  const total = pieces => {
    const runtime = createBuffCalculationRuntime(wear(pieces))
    return f.hits.reduce((sum, hit) => sum + runtime.getHitDetail(hit).evaluation.total, 0)
  }
  const baseline = total(sets[0])
  const improved = total(swapped)
  assert.ok(improved > baseline)
  const snapshot = structuredClone(base.contextInput)
  for (const pieces of [swapped, sets[0], swapped]) {
    const trial = compareEquippedDiscs(base, 0, build(pieces).discBuild, sync)
    assert.deepEqual(trial, { before: baseline, after: total(pieces) })
  }
  const result = await run({ input: base, pieces: swapped, rules: [inventoryRule(0)], sync })
  assert.equal(result.results[0].damage, improved)
  assert.deepEqual(base.contextInput, snapshot, '连续试穿和取消不修改面板、装备与开关')
}

const { IDBFactory } = await import('fake-indexeddb')
const { createCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
const { buildDamageCalcHistoryPack, importDamageCalcHistoryIntoStorage } = await import('../src/utils/damageCalcHistory.ts')
const { resolveActivePanel } = await import('../src/utils/agentPanelSources.ts')
const ctx = input.contextInput
const originalGear = ctx.teamSlots.map((s) => [s.wengineId, s.wengineRefine])
for (const slot of ctx.teamSlots) {
  if (slot.agentId !== 'third') slot.panelSources = { active: 'affixDerived', affixDerivedPanel: ctx.activeSlotPanels[slot.agentId] }
}
const beforeInvalid = structuredClone(ctx.teamSlots)
assert.throws(() => applyDiscTeam(ctx, top.assignments, request.sync), /重新求解/)
assert.deepEqual(ctx.teamSlots, beforeInvalid)
ctx.teamSlots.find(slot=>slot.agentId==='third').panelSources = { active:'affixDerived', affixDerivedPanel:ctx.activeSlotPanels.third }
applyDiscTeam(ctx, top.assignments, request.sync)
const entry = {
  id: 'joint', name: 'test', savedAt: 123, teamSlots: ctx.teamSlots, panelState: {},
  slots: [{ flow: f.hits.map(hit => ({ id: hit.id, skillId: f.skill.id, skillSource: 'preset', count: hit.count, ownerAgentId: 'owner' })) }],
}
const pack = buildDamageCalcHistoryPack({
  store: { schemes: { [entry.id]: { ...entry, customSkills: [] } }, dirs: {} }, currentSchemeId: entry.id,
})
const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'joint' })
const report = await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), {
  storage, mode: 'merge', presetSkills: [{ ...f.skill, source: 'preset' }],
})
assert.deepEqual(report.errors, [])
assert.equal(report.added, 1)
storage.close()
const reopened = Object.values((await storage.readFullSnapshot()).store.schemes)[0]
storage.close()
assert.deepEqual(
  reopened.teamSlots.map((s) => [s.wengineId, s.wengineRefine]),
  originalGear,
)
const restored = Object.fromEntries(reopened.teamSlots.map(slot=>[slot.agentId,slot.panelSources]))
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
