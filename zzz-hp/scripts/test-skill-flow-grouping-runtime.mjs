import assert from 'node:assert/strict'
import { ref } from 'vue'
import test from 'node:test'
import { captureSkillFlowDamageSnapshot, normalizeSkillFlowDamageSnapshot } from '../src/utils/skillFlowDamageRecordComparison.ts'
import { resolveFlow, resolveSkillPreviews, checkResolvedFlow, flowReferenceProblem, summarizeFlowHit } from '../src/utils/resolvedHit.ts'
import { sumHitDamagesForEntry, buildSkillFlowDamageAnalysis } from '../src/utils/skillFlowDamageAnalysis.ts'
import { compareSkillFlowDamageSegments } from '../src/utils/skillFlowDamageRecordSegments.ts'
import { buildFlowBuffTableRows, buildFlowBuffTableStates, buildFlowBuffTableColumns } from '../src/utils/flowBuffTable.ts'
import { editFlowBuffRange } from '../src/utils/flowBuffEditing.ts'
import { captureComparisonSkills, calculateFixedDamageComparisonRow } from '../src/utils/fixedDamageComparison.ts'
import { createBuffCalculationRuntime, evaluateFlowHitMaps } from '../src/utils/skillFlowCalculation.ts'
import { splitSharedPreparation, flowArchiveForStorage } from '../src/utils/skillFlowVariants.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { testAgent, makePanel } from './_effectPipelineHarness.mjs'

const base = { ownerAgentId: 'owner', preparedId: 'A', count: 1, staggerPhase: 'normal', critMode: 'expected' }
const first = { ...base, id: 'r', editorGroupId: 'g' }
const second = { ...base, id: 'r#0:y', preparedId: 'B', editorGroupId: 'g', staggerPhase: 'stagger' }
const prepared = [{ id: 'A', skillId: 'x', skillSource: 'custom' }, { id: 'B', skillId: 'y', skillSource: 'custom' }, { id: 'old', skillGroupId: 'legacy' }]
const plain = flow => flow.map(row => { const copy = { ...row }; delete copy.editorGroupId; return copy })
const fixture = eventFixture({ damageType: 'normal', effects: [], skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
const skills = { x: { ...fixture.skill, id: 'x' }, y: { ...fixture.skill, id: 'y', baseMult: 200 } }
skills.zero = { ...skills.x, id: 'zero', baseMult: 0 }
function input(flow, items = prepared) {
  return { slots: [{ prepared: items, flow }], teamSlots: fixture.teamSlots,
    findSkill: id => skills[id] ?? null,
    findSkillGroup: () => assert.fail('不得查询旧组定义') }
}
const amounts = { r: 10, 'r#0:y': 20 }
for (const [id, phase] of [['legacy', undefined], ['hasOwnProperty', 'normal'], ['__proto__', 'normal'],
  ['constructor', 'normal'], ['__v_raw', 'normal']]) {
  await test('从伤害上报到统计和记录重开 ' + id, () => {
    const options = input([{ ...first, id, staggerPhase: phase }, { ...first, id: 'ordinary' }])
    const { hits } = resolveFlow(options)
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, { contextInput: { hits } }))
    const maps = ref(evaluateFlowHitMaps(runtime, hits)).value
    assert.ok(Object.isFrozen(maps.map) && Object.isFrozen(maps.results))
    const stats = buildSkillFlowDamageAnalysis({ slots: options.slots, slotCount: 2, hits, hitDamages: maps.map })
    assert.equal(stats.total, phase ? 932 : 1398)
    assert.deepEqual(maps.results[id], runtime.getHitNumbers(hits[0]).result)
    const saved = captureSkillFlowDamageSnapshot(stats, fixture.teamSlots.map(s => s.agentId))
    const reopened = normalizeSkillFlowDamageSnapshot(JSON.parse(JSON.stringify(saved)), stats.total)
    assert.deepEqual(reopened?.lines.map(line => line.staggerPhase), [phase ?? 'stagger', 'normal'])
    assert.deepEqual(reopened.lines.map(line => [line.context.flowEntryId, line.context.hitId, line.total]),
      [[id, id, phase ? 466 : 932], ['ordinary', 'ordinary', 466]])
  })
}
assert.equal(sumHitDamagesForEntry(amounts, 'r'), 10, '短编号不能计入另一行的伤害')
assert.equal(sumHitDamagesForEntry(amounts, second.id), 20)
assert.equal(sumHitDamagesForEntry({ r: 0 }, 'r'), 0)
assert.equal(sumHitDamagesForEntry({ 'r#0:y': 20 }, 'r'), null)
const pair = input([first, second])
for (const source of ['preset', 'custom']) {
  await test('正式出招和预览都不能用同号的其他来源招式 ' + source, () => {
    const options = input([first], [{ ...prepared[0], skillSource: source }])
    options.findSkill = () => ({ ...skills.x, source: source === 'custom' ? 'preset' : 'custom', baseMult: 999 })
    const resolved = resolveFlow(options)
    assert.equal(resolved.hits.length, 0)
    assert.match(flowReferenceProblem(options, resolved), /x/)
    assert.equal(resolveSkillPreviews(options).length, 0)
    options.findSkill = () => ({ ...skills.x, source })
    assert.equal(resolveFlow(options).hits[0].effectiveBaseMult, 100)
  })
}
for (const options of [pair, input(plain([first, second]))]) {
  const analysis = buildSkillFlowDamageAnalysis({ ...options, slotCount: 1, hits: resolveFlow(options).hits, hitDamages: amounts })
  assert.equal(analysis.total, 30)
  assert.deepEqual(analysis.lines.map(line => [line.flowEntryId, line.flowEntryIndex, line.total]), [['r', 0, 10], [second.id, 1, 20]])
  const saved = captureSkillFlowDamageSnapshot(analysis, ['owner'])
  const reopened = normalizeSkillFlowDamageSnapshot(JSON.parse(JSON.stringify(saved)), 30)
  assert.deepEqual(reopened.lines.map(line => [line.context.flowEntryId, line.context.hitId, line.total]),
    [['r', 'r', 10], [second.id, second.id, 20]])
}
const snapshot = (flowEntryId, hitId) => ({ context: { flowEntryId, hitId }, total: 10, count: 1 })
const current = [snapshot('r','r'), snapshot(second.id, second.id)]
const compared = compareSkillFlowDamageSegments([current[0], snapshot('r', second.id)], current)
assert.deepEqual(compared.map(row => [!!row.baseline, !!row.comparison]), [[true,true],[true,false],[false,true]])
assert.equal(compareSkillFlowDamageSegments([current[0], current[0]], current).some(row => row.baseline && row.comparison), false)
for (const incomplete of [snapshot('', 'r'), snapshot('r', ' '), snapshot('r', undefined)]) {
  const history = [incomplete, current[1]]
  const segments = compareSkillFlowDamageSegments(history, history)
  assert.deepEqual(segments.map(row => [row.baseline?.index, row.comparison?.index]), [[0, undefined], [1, 1], [undefined, 0]])
}
console.log('PASS K4/K8 编号碰撞、逐行归属、唯一历史编号对')

function compare(f, options) {
  const flows = [{ id: 'flow', name: '测试', slots: options.slots }]
  const capture = captureComparisonSkills(flows, options)
  assert.deepEqual(Object.keys(capture), ['skills'])
  return calculateFixedDamageComparisonRow({
    context: eventRuntimeInput(f).contextInput, flows, ...capture,
    panelSources: { owner: { active: 'imported', importedPanel: f.panels.owner } },
  }, 0, { id: 'row', rank: 0, comparisonMode: 'rank', wengineId: 'none', refine: 1, flowId: 'flow' })
}
for (const [row, reason] of [
  [{ preparedId: 'old' }, /旧技能组.*自行重建.*legacy/],
  [{ preparedId: 'both' }, /旧技能组.*自行重建.*legacy/],
  [{ memberOverrides: [{ skillId: 'x' }] }, /旧技能组.*自行重建/],
  [{ preparedId: 'absent' }, /准备项.*absent.*不存在/],
  [{ preparedId: 'bad' }, /missing/],
]) {
  const options = input([first, { ...base, id: 'broken', ...row }],
    [...prepared, { id: 'both', skillId: 'x', skillSource: 'custom', skillGroupId: 'legacy' }, { id: 'bad', skillId: 'missing', skillSource: 'custom' }])
  const resolved = resolveFlow(options)
  assert.deepEqual(resolved.hits.map(hit => hit.id), ['r'])
  assert.match(flowReferenceProblem(options, resolved), reason)
  assert.match(checkResolvedFlow(options, resolved), reason)
  assert.throws(() => compare(fixture, options), reason)
}
for (const memberOverrides of [null, [], undefined]) {
  const options = input([{ ...first, memberOverrides }])
  assert.equal(checkResolvedFlow(options, resolveFlow(options)), '')
}
assert.deepEqual(resolveSkillPreviews(pair).map(hit => hit.id), ['A', 'B'])
assert.deepEqual(resolveSkillPreviews(pair), resolveSkillPreviews(input(plain([first, second]))))
console.log('PASS K4/K8/K9/K10 预览忽略旧准备项，残缺输入阻断固定比较和求解')

const noDamage = input([{ ...base, id: 'valid-zero' }], [{ id: 'A', skillId: 'zero', skillSource: 'custom' }])
const zeroReport = compare(fixture, noDamage)
assert.equal(zeroReport.analysis.total, 0)
assert.equal(zeroReport.analysis.lines.length, 1)
assert.equal(zeroReport.detail('valid-zero').evaluation.total, 0)
console.log('PASS K8 有效零伤保留明细且固定比较为 0')

for (const mode of ['ordinary', 'extra-team']) {
  const effects = ['stack','attack','bonus'].map((id, index) => createEmptyBuffEffect({
    id, enabledDefault: true, stat: index === 2 ? 'dmgBonus' : 'atk', value: 50,
    ...(index === 0 ? { kind: 'stacked', valuePerStack: 50, maxStacks: 5, defaultStacks: 1 } : {}),
  }))
  const f = eventFixture({ mode, effects, damageType: 'normal' })
  const [stack, attack, bonus] = effects.map(({ id }) => f.items.find(item => item.effect.id.endsWith(id)).effect.id)
  const flow = [first, second, { ...base, id: 'A3', buffOverrides: { disabledEffectIds: [attack] } },
    { ...base, id: 'zero', count: 0 }, { ...base, id: 'twice', count: 2 }]
  function evaluate(rows) {
    const options = input(rows)
    const { hits } = resolveFlow(options)
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(f, { contextInput: { hits } }))
    const values = hits.map(hit => runtime.getHitNumbers(hit)?.total ?? null)
    const report = compare(f, options)
    const detail = hits.map(hit => runtime.getHitDetail(hit)?.evaluation.total ?? null)
    assert.deepEqual(values, detail)
    assert.equal(report.analysis.total, values.reduce((sum, n) => sum + (n ?? 0), 0))
    return { hits, values, detail, report: report.analysis.lines.map(line => [line.flowEntryId, line.total]) }
  }
  const before = evaluate(flow)
  assert.deepEqual(before, evaluate(plain(flow)))
  assert.deepEqual(before.hits.map(hit => hit.count), [1,1,1,0,2])
  assert.ok(before.values[0] > 0)
  const maps = evaluateFlowHitMaps(createBuffCalculationRuntime(eventRuntimeInput(f, { contextInput: { hits: before.hits } })), before.hits)
  assert.equal(Object.hasOwn(maps.map, 'zero'), false)
  assert.equal(Object.hasOwn(maps.results, 'zero'), false)
  assert.deepEqual(before.report.map(line => line[0]), ['r', second.id, 'A3', 'twice'])
  assert.equal(before.values[4], 2 * before.values[0])
  assert.equal(summarizeFlowHit({}, skills.x, 0), null)
  assert.ok(before.values[2] < before.values[0])
  const repeated = flow.slice(0, 3).map(row => ({ ...row, preparedId: 'A' }))
  const columns = buildFlowBuffTableColumns({ items: f.items, teamSlots: f.teamSlots, slotLabels: ['甲', '乙'] })
  const rowsOf = flow => buildFlowBuffTableRows({ flow, preparedName: row => row.preparedId })
  const rows = rowsOf(repeated)
  assert.deepEqual(rows.map(row => row.key), ['r', second.id, 'A3'])
  assert.deepEqual(rows, rowsOf(plain(repeated)))
  const board = { rows, columns, editable: true, parameters: () => ({ stacks: 1, amount: 0 }), entries: new Map(repeated.map(row => [row.id, row])),
    effects: new Map(f.items.map(item => [item.effect.id, item])) }
  function change(ids, effect, action) {
    board.states = buildFlowBuffTableStates({ rows, columns, enabledBySlot: new Map([[0, new Set(board.effects.keys())]]), flow: [...board.entries.values()],
      beneficiarySlotsOf: () => [0] })
    const edits = editFlowBuffRange(board, ids, effect, action)
    assert.deepEqual([...edits.keys()], ids)
    for (const [id, row] of edits) board.entries.set(id, row)
  }
  change(['r'], stack, { key: 'stacksByEffectId', value: 4 })
  change([second.id], attack, 'off')
  change([second.id,'A3'], bonus, 'off')
  const edited = [...board.entries.values()]
  assert.equal(edited[0].buffOverrides.stacksByEffectId[stack], 4)
  assert.deepEqual(edited[0].buffOverrides.disabledEffectIds, [])
  assert.deepEqual(edited.slice(1).map(row => row.buffOverrides.disabledEffectIds), [[attack,bonus],[attack,bonus]])
  assert.deepEqual(repeated[2].buffOverrides.disabledEffectIds, [attack])
  const after = evaluate(edited)
  assert.deepEqual(after, evaluate(plain(edited)))
  assert.ok(after.values[0] > before.values[0])
  assert.ok(after.values[2] < before.values[2])
  assert.deepEqual(after.hits.map(hit => hit.buffOverride), edited.map(row => row.buffOverrides))
  const archive = { activeId: 'f', variants: [{ kind: 'editable', name: '例外', id: 'f',
    slots: [{ prepared, flow: edited }, { prepared: [], flow: [] }, { prepared: [], flow: [] }] }] }
  const page = splitSharedPreparation(archive)
  const stored = flowArchiveForStorage(page.archive, page.prepared)
  const restored = splitSharedPreparation(JSON.parse(JSON.stringify(stored)))
  const restoredRows = restored.archive.variants[0].slots[0].flow
  assert.deepEqual(restoredRows, edited)
  assert.deepEqual(evaluate(restoredRows), after)
  console.log('PASS K1/K3/K4/K7 逐行、零次、多次、增益表、范围、实际伤害和固定对比', mode)
}

const dual = eventFixture({ effects: [], agents: ['owner','power','trigger'].map(id => testAgent(id)),
  panels: { owner: makePanel({ atk: 1000, anomalyReleaseMult: 40 }), power: makePanel({ atk: 1500, anomalyReleaseMult: 30 }), trigger: makePanel({ atk: 1200, anomalyReleaseMult: 50 }) } })
const defaults = { skillId: dual.skill.id, skillSource: dual.skill.source, anomalyPowerAgentId: 'owner', triggerAgentId: 'owner' }
const instances = [{ id: 'A', ...defaults, alias: '甲' }, { id: 'B', ...defaults, alias: '乙', triggerAgentId: 'power' }]
const actors = { anomalyPowerAgentId: 'power', triggerAgentId: 'trigger' }
const mixed = [{ ...first, ...actors }, { ...second, ...actors }, { ...base, id: 'W' }, { ...base, id: 'V', preparedId: 'B' }]
function dualHits(flow) {
  return resolveFlow({ slots: [{ prepared: instances, flow }], teamSlots: dual.teamSlots, findSkill: () => dual.skill }).hits
}
const hits = dualHits(mixed)
assert.deepEqual(hits, dualHits(plain(mixed)))
assert.deepEqual(hits.map(hit => [hit.anomalyPowerAgentId, hit.triggerAgentId]),
  [['power','trigger'],['power','trigger'],['owner','owner'],['owner','power']])
const runtime = createBuffCalculationRuntime(eventRuntimeInput(dual, { contextInput: { hits } }))
for (const hit of hits) assert.ok(runtime.getHitDetail(hit)?.evaluation.total > 0)
instances[0].triggerAgentId = 'trigger'
assert.deepEqual(dualHits([{ ...first, triggerAgentId: null }, second]).map(hit => hit.triggerAgentId), ['trigger','power'])
console.log('PASS K2/K7 不同准备实例和独立代理人默认值')
