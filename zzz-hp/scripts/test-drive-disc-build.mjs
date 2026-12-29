import assert from 'node:assert/strict'
import { discSelection, discBuildError, discInputs, allPairIds } from '../src/utils/driveDiscBuild'
import { computeExternalPanelFromAffixes } from '../src/utils/affixPanelCalc'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel'

const mains = ['hpFlat', 'atkFlat', 'defFlat', 'mastery', 'penRate', 'anomalyControl']
const pieces = mains.map((main, i) => ({
  id: 'p' + i,
  slot: i + 1,
  main,
  rank: 'S',
  level: 15,
  setId: 'abc'[Math.floor(i / 2)],
  subs: ['critRate', 'critDmg', 'atkPercent', 'pen'].map((key) => ({ key, upgrades: 1 })),
}))
const discBuild = { individual: true, pieces, extraPairs: [] }
const selection = discSelection(pieces)
assert.equal(discBuildError(discBuild), '')
assert.deepEqual(allPairIds('none', 'a', discBuild), ['a', 'b', 'c'])
const counts = { ...createEmptyAffixCounts(), critRate: 12, critDmg: 12, atkPercent: 12, pen: 12 }
const base = {
  agentBase: {
    hp: 10000,
    def: 700,
    atk: 900,
    critRate: 5,
    critDmg: 50,
    dmgBonus: 0,
    pen: 0,
    penRate: 0,
    mastery: 80,
    anomalyControl: 100,
  },
  wengineBaseAtk: 100,
  driveDiscs: [],
  driveDiscMainStats: discInputs(pieces),
}
const calc = (pieces) =>
  computeExternalPanelFromAffixes({
    ...base,
    driveDiscMainStats: discInputs(pieces),
    affixCounts: createEmptyAffixCounts(),
    driveDiscSelection: { ...discSelection(pieces), discBuild: { ...discBuild, pieces } },
  })
assert.deepEqual(
  calc(pieces),
  computeExternalPanelFromAffixes({ ...base, affixCounts: counts, driveDiscSelection: selection }),
)
assert.equal(calc([]).atk, 1000)
assert.equal(calc([]).hp, 10000)
const lower = {
  ...pieces[1],
  rank: 'A',
  level: 3,
  mainValue: 93,
  subs: [
    { key: 'pen', upgrades: 0 },
    { key: 'critDmg', upgrades: 0 },
    { key: 'critRate', upgrades: 0 },
  ],
}
const errorFor = (...pieces) => discBuildError({ ...discBuild, pieces })
assert.equal(errorFor(lower), '')
assert.equal(calc([lower]).atk, 1093)
assert.equal(calc([lower]).pen, 6)
assert.equal(
  calc([{ ...lower, rank: 'B', level: 9, subs: pieces[0].subs.map((s) => ({ ...s, upgrades: 0 })) }])
    .atk,
  1114,
)
for (const invalid of [
  { mainValue: 0 },
  { level: 99 },
  { main: 'mastery' },
  { subs: [] },
  { subs: [...lower.subs, { key: 'atkFlat', upgrades: 0 }] },
]) {
  assert.ok(errorFor({ ...lower, ...invalid }))
}
assert.ok(errorFor(lower, lower))
assert.ok(errorFor(lower, { ...pieces[0], id: lower.id }))
const four = pieces.map((p, i) => (i < 4 ? { ...p, setId: 'a' } : p))
assert.deepEqual(discSelection(four), {
  fourPieceDriveDiscId: 'a',
  twoPieceDriveDiscId: 'c',
  extraPairs: [],
})
assert.deepEqual(discSelection(four.slice(0, 3)), {
  fourPieceDriveDiscId: 'none',
  twoPieceDriveDiscId: 'a',
  extraPairs: [],
})
const { createEmptyBuffStatModifiers } = await import('../src/utils/calculatorUi.ts')
const sets = ['a', 'b', 'c'].map((id, i) => ({
  id,
  twoPieceMods: { ...createEmptyBuffStatModifiers(), critRate: 1 << i },
}))
const compare = (b) =>
  computeExternalPanelFromAffixes({
    ...base,
    driveDiscs: sets,
    affixCounts: b.individual ? createEmptyAffixCounts() : counts,
    driveDiscSelection: { ...selection, discBuild: b },
  })
const summary = { individual: false, pieces: [], extraPairs: ['b', 'c'] }
assert.deepEqual(compare(summary), compare(discBuild))
assert.equal(compare(summary).critRate, calc(pieces).critRate + 7)
const { buildOptimalEvalContext } = await import('../src/utils/optimalAffixAlloc.ts')
const { eventFixture, eventRuntimeInput } = await import('./_eventElementHarness.mjs')
const { makePanel } = await import('./_effectPipelineHarness.mjs')
const { evaluateSkillFlowHit, resolveSkillFlowCalculationDetail } =
  await import('../src/utils/skillFlowCalculation.ts')
const { theoryContext } = await import('../src/utils/theoryLoadout.ts')
const { withoutDiscSubs, hypotheticalDiscBuild } = await import('../src/utils/driveDiscBuild.ts')
const equipped = eventFixture({ damageType: 'normal', effects: [] })
Object.assign(equipped.teamSlots[0], selection, { discBuild })
const equippedContext = buildOptimalEvalContext(eventRuntimeInput(equipped).contextInput)
const theory = theoryContext(equippedContext, { fourPieceDriveDiscId: 'b', twoPieceDriveDiscId: 'a' })
assert.equal(theory.driveDiscSelection.discBuild, undefined)
assert.equal(theory.panelContext.teamSlots[0].discBuild, undefined)
assert.equal(theory.panelContext.teamSlots[0].fourPieceDriveDiscId, 'b')
assert.equal(equippedContext.panelContext.teamSlots[0].discBuild.pieces.length, 6)
assert.equal(compare(withoutDiscSubs(discBuild)).critRate, 12)
assert.equal(compare(discBuild).critRate, 40.8)
const fifth = { ...pieces[4], main: 'dmgBonus', element: '火' }
const changed = hypotheticalDiscBuild({ ...discBuild, pieces: [fifth] }, 'penRate')
assert.equal(changed.pieces[0].element, undefined)
assert.equal(fifth.element, '火')
for (const build of [
  { ...discBuild, pieces: [fifth] },
  { ...summary, extraPairs: [], element: '火' },
]) {
  const fixture = eventFixture({
    damageType: 'normal',
    effects: [],
    panels: {
      owner: makePanel({ atk: 1000, directDmgMult: 100, dmgBonus: 30, critRate: 0 }),
      power: makePanel({ atk: 2000 }),
    },
  })
  fixture.teamSlots[0].discBuild = build
  fixture.context = buildOptimalEvalContext(eventRuntimeInput(fixture).contextInput)
  const hit = fixture.hits[0]
  hit.elementOverride = '火'
  const fire = evaluateSkillFlowHit(fixture.context, null, hit, true)
  hit.elementOverride = '冰'
  const ice = resolveSkillFlowCalculationDetail(fixture.context, null, hit)?.evaluation
  assert.ok(
    ice.perHit > 0 && Math.abs(fire.perHit - ice.perHit * 1.3) <= 2,
    JSON.stringify([fire.perHit, ice.perHit]),
  )
  assert.equal(fixture.panels.owner.dmgBonus, 30)
  assert.equal(ice.finalPanel.dmgBonus, 0)
  assert.equal(fire.finalPanel.dmgBonus, 30)
  fixture.teamSlots[0].usesImportedPanel = true
  const manual = buildOptimalEvalContext(eventRuntimeInput(fixture).contextInput)
  assert.equal(evaluateSkillFlowHit(manual, null, hit, false).perHit, fire.perHit)
}
const { IDBFactory } = await import('fake-indexeddb')
const { createCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
const { importDamageCalcHistoryIntoStorage, exportDamageCalcHistoryFromStorage } =
  await import('../src/utils/damageCalcHistory.ts')
const { isUsableScheme } = await import('../src/utils/schemeQuarantine.ts')
const store = () => createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'disc-test' })
const storage = store()
const entry = {
  customSkills: [], id: '/disc',
  name: 'disc',
  savedAt: 1,
  activeSlot: 0,
  panelState: {},
  slots: [{ flow: [] }],
  teamSlots: [{ agentId: 'owner', ...selection, discBuild,
    panelSources: {
      active: 'affixDerived',
      affixDerivedPanel: calc(pieces),
      affixCounts: createEmptyAffixCounts(),
      affixDriveDiscMainStats: discInputs(pieces),
    },
  }],
}
const { schemeStructureIssue } = await import('@shared/schemeValidation.js')
assert.equal(schemeStructureIssue(entry), '')
assert.equal(isUsableScheme(entry), true)
const bad = structuredClone(entry)
bad.teamSlots[0].discBuild.pieces[0].level = 30
assert.equal(isUsableScheme(bad), false)
const pack = JSON.stringify({
  type: 'zzz-hp-schemes',
  version: 9,
  exportedAt: 1,
  dirs: {},
  schemes: { 's:/disc': { ...entry, customSkills: [] } },
  currentId: null,
})
const imported = await importDamageCalcHistoryIntoStorage(pack, { mode: 'replace', storage })
assert.deepEqual(imported.errors, [])
const exported = await exportDamageCalcHistoryFromStorage({ storage })
const restored = store()
await importDamageCalcHistoryIntoStorage(exported, { mode: 'replace', storage: restored })
const [row] = await restored.readSchemeList()
assert.deepEqual(row.teamSlots[0].discBuild, discBuild)
const saved = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage: restored })).schemes[
  's:/disc'
]
assert.deepEqual(saved.teamSlots[0].discBuild, discBuild)
assert.deepEqual(saved.teamSlots[0].panelSources.affixDriveDiscMainStats, discInputs(pieces))
await storage.saveWorkingDraftV4({
  expectedDraftRevision: (await storage.readWorkingDraft()).revision,
  draft: entry,
  writeMode: 'slots-only',
})
assert.deepEqual((await storage.readWorkingDraft()).draft.teamSlots[0].discBuild, discBuild)
const mixed = JSON.parse(pack)
mixed.schemes['s:/broken'] = { ...bad, id: '/broken', name: 'broken' }
const old = { ...entry, name: 'old', id: '/old', teamSlots: [{ agentId: 'owner' }] }
mixed.schemes['s:/old'] = old
const target = store()
const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(mixed), {
  mode: 'replace',
  storage: target,
})
assert.ok(result.errors.length)
assert.equal((await target.readSchemeList()).length,0)
delete mixed.schemes['s:/broken']
assert.deepEqual((await importDamageCalcHistoryIntoStorage(JSON.stringify(mixed),{mode:'replace',storage:target})).errors,[])
assert.equal((await target.readSchemeList()).length, 2)
const clean = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage: target })).schemes
assert.ok(!clean['s:/old'].teamSlots[0].discBuild)
assert.deepEqual(clean['s:/disc'].teamSlots[0].discBuild, discBuild)
const { computeExternalPanelFromTeamSlot } = await import('../src/utils/affixPanelCalc.ts')
const partial = computeExternalPanelFromTeamSlot({
  slot: { agentId: 'owner', discBuild: { ...discBuild, pieces: [lower] }, affixCounts: counts },
  agents: [{ id: 'owner', basePanel: base.agentBase }],
  wengines: [],
  driveDiscs: [],
})
assert.equal(partial.atk, 993)
assert.equal(partial.critRate, 6.6)
console.log('drive disc build OK')
