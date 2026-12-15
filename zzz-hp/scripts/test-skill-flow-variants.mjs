import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { CALCULATOR_STORAGE_SCHEMA, createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import {
  decodeLegacyWorkingDraft, exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage, schemeStats,
} from '../src/utils/damageCalcHistory.ts'
import { resolveDraftWriteMode } from '../src/utils/draftWriteMode.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { collectSchemeRefs, rewriteScheme } from '../src/utils/schemePack.ts'
import {
  activeFlowVariant, duplicateFlowSlots, flowArchiveForStorage, flowVariantRecoveryFile,
  normalizeFlowVariantArchive, normalizeLegacyFlowSlots, slotsWithSharedPreparation, splitSharedPreparation,
} from '../src/utils/skillFlowVariants.ts'

const teamSlots = [{ agentId: 'alice', rank: 0, wengineId: '', wengineRefine: 1 }]
const base = {
  id: 's:/测试', name: '测试', savedAt: 1, teamSlots, activeSlot: 0,
  selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel', panelState: {},
  folder: '', order: 0,
}
const flow = (id, skillId, count = 1) => ({
  id, name: id, kind: 'editable', slots: [{
    prepared: [{ id: 'prep', skillSource: 'custom', skillId }],
    flow: [{ id: 'hit', preparedId: 'prep', ownerAgentId: 'alice', count, critMode: 'expected',
      staggerPhase: 'normal', buffOverrides: { disabledEffectIds: ['a'] } }],
  }],
})
const a = flow('A', 'one')
const c = flow('C', 'three', 3)
const malformed = { ...flow('B', 'two'), slots: [{ prepared: [], flow: [null] }], anomalyMult: 9 }
const archive = normalizeFlowVariantArchive({ activeId: 'C', variants: [a, malformed, c] })
const recovered = JSON.parse(flowVariantRecoveryFile(archive.variants[1]))
assert.deepEqual(recovered.raw, malformed)
assert.equal(archive.activeId, 'C')
assert.deepEqual(archive.variants.map(v => v.kind), ['editable', 'isolated', 'editable'])
assert.deepEqual(normalizeFlowVariantArchive(archive), archive)
assert.equal(normalizeFlowVariantArchive({ activeId: 'B', variants: archive.variants }).activeId, 'A')
assert.equal(normalizeFlowVariantArchive({ activeId: 'B', variants: [malformed] }).activeId, null)

function withRowCount(count, isGroup = false) {
  const variant = flow('B', 'two')
  const slot = variant.slots[0]
  if (isGroup) slot.prepared = [{ id: 'prep', skillGroupId: 'group' }]
  if (count === undefined) delete slot.flow[0].count
  else slot.flow[0].count = count
  return variant
}

for (const isGroup of [false, true]) {
  for (const count of [undefined, null, '3', { toString: null }, Infinity, NaN]) {
    const bad = withRowCount(count, isGroup)
    const parsed = normalizeFlowVariantArchive({ activeId: 'B', variants: [a, bad, c] })
    assert.equal(parsed.activeId, 'A')
    assert.deepEqual(parsed.variants.map(v => v.kind), ['editable', 'isolated', 'editable'])
    assert.deepEqual(JSON.parse(flowVariantRecoveryFile(parsed.variants[1])).raw, JSON.parse(JSON.stringify(bad)))
  }
  for (const count of [0, 3]) {
    const parsed = normalizeFlowVariantArchive({ activeId: 'B', variants: [a, withRowCount(count, isGroup), c] })
    assert.equal(activeFlowVariant(parsed).slots[0].flow[0].count, count)
  }
}

const groupSkill = { id: 'two', name: 'two', baseMult: 100, multiplierMode: 'fixed', damageType: 'direct', skillTypes: ['basic'] }
for (const count of [undefined, null, 0, 4, '3', { toString: null }, Infinity, NaN]) {
  const groupFlow = withRowCount(2, true)
  const slot = groupFlow.slots[0]
  slot.prepared[0].memberAgents = [{ memberKey: '1:two', skillId: 'two' }]
  slot.flow[0].memberOverrides = [{ memberKey: '1:two', skillId: 'two', ...(count === undefined ? {} : { count }) }]
  const parsed = normalizeFlowVariantArchive({ activeId: 'B', variants: [a, groupFlow, c] })
  if (count != null && !Number.isFinite(count)) {
    assert.equal(parsed.variants[1].kind, 'isolated')
    continue
  }
  const hits = resolveFlow({
    slots: activeFlowVariant(parsed).slots, teamSlots, findSkill: () => groupSkill,
    findSkillGroup: () => ({ id: 'group', name: 'group', members: [{ skillId: 'two', order: 1, count: 3 }] }),
  }).hits
  assert.equal(hits.reduce((sum, hit) => sum + hit.count, 0), 2 * (count ?? 3))
}

const badOptions = [
  ['staggerPhase', '失衡状态', ['staggered', {}, [], 1, false]],
  ['elementOverride', '元素指定', ['无效元素', { toString: null }, [], 1, false]],
  ['critMode', '暴击模式', ['critical', {}, [], 1, false]],
]
function optionVariant(field, value, isMember) {
  const variant = withRowCount(1, isMember)
  const row = variant.slots[0].flow[0]
  if (isMember) row.memberOverrides = [{ memberKey: '1:two', skillId: 'two', [field]: value }]
  else row[field] = value
  return variant
}
// 覆盖记录按编辑顺序追加，可能只改第三招，也可能先改第五招。
for (const earlier of [[], [{ memberKey: '5:other', skillId: 'other', elementOverride: '火' }]]) {
  const variant = optionVariant('elementOverride', '火', true)
  const row = variant.slots[0].flow[0]
  for (const [identity, expected] of [
    [{ memberKey: '3:slash', skillId: 'slash' }, '技能组招式（3:slash）'],
    [{ skillId: 'slash' }, '技能组招式（slash）'],
    [{}, '技能组招式'],
  ]) {
    row.memberOverrides = [...earlier, { ...identity, elementOverride: { toString: null } }]
    const [bad] = normalizeFlowVariantArchive({ activeId: 'B', variants: [variant] }).variants
    assert.equal(bad.reason, '槽位 1 第 1 行' + expected + '的元素指定无效')
    assert.deepEqual(JSON.parse(bad.rawJson), variant)
  }
}
for (const [field, label, invalidValues] of badOptions) {
  for (const isMember of [false, true]) {
    for (const value of invalidValues) {
      const b = optionVariant(field, value, isMember)
      const checked = normalizeFlowVariantArchive({ activeId: 'B', variants: [a, b, c] })
      assert.equal(checked.activeId, 'A')
      assert.deepEqual(checked.variants.map(v => v.kind), ['editable', 'isolated', 'editable'])
      const savedBad = JSON.parse(flowVariantRecoveryFile(checked.variants[1]))
      assert.ok(savedBad.reason.includes(label))
      assert.equal(savedBad.reason.includes('技能组'), isMember)
      assert.deepEqual(savedBad.raw, b)
      const split = splitSharedPreparation(checked)
      assert.deepEqual(split.prepared[0].map(item => item.skillId), ['one', 'three'])
      assert.deepEqual(JSON.parse(flowVariantRecoveryFile(normalizeLegacyFlowSlots(b.slots).variants[0])).raw.slots, b.slots)
    }
    for (const value of [undefined, null]) {
      const b = optionVariant(field, value, isMember)
      const checked = normalizeFlowVariantArchive({ activeId: 'B', variants: [b] })
      assert.equal(checked.activeId, 'B')
      assert.deepEqual(checked.variants[0], b)
    }
  }
}
console.log('普通行/技能组逐项校验：30 个坏值、缺省和 null、原样追溯与共享准备隔离通过')

for (const key of ['baseMult', 'settlementMult', 'dmgBonus', 'critRate', 'critDmg']) {
  for (const value of [{ toString: null }, '1', [], Infinity, NaN, undefined, null, 0, -0.25, 1.5]) {
    for (const activeId of ['B', 'C']) {
      const b = flow('B', 'two')
      b.slots[0].prepared[0].extraMods = { [key]: value }
      b.slots[0].flow = [] // 未引用的准备项一样不能污染健康流程
      const parsed = normalizeFlowVariantArchive({ activeId, variants: [a, b, c] })
      const invalid = value != null && !Number.isFinite(value)
      assert.equal(parsed.activeId, invalid && activeId === 'B' ? 'A' : activeId)
      const { archive: split, prepared } = splitSharedPreparation(parsed)
      const reverted = flowArchiveForStorage(split, prepared)
      assert.deepEqual(normalizeFlowVariantArchive(reverted), reverted)
      if (invalid) {
        assert.deepEqual(parsed.variants.map(v => v.kind), ['editable', 'isolated', 'editable'])
        assert.deepEqual(JSON.parse(flowVariantRecoveryFile(parsed.variants[1])).raw, JSON.parse(JSON.stringify(b)))
        assert.deepEqual(prepared[0].map(item => item.skillId), ['one', 'three'])
      } else {
        assert.equal(parsed.variants[1].slots[0].prepared[0].extraMods[key], value)
      }
    }
  }
}
for (const count of [2, 0, { toString: null }, '2', null, undefined]) {
  const legacySlots = withRowCount(count).slots
  const parsed = normalizeLegacyFlowSlots(legacySlots)
  if (typeof count === 'number') {
    assert.equal(activeFlowVariant(parsed).slots[0].flow[0].count, count)
  } else {
    assert.equal(parsed.activeId, null)
    assert.deepEqual(JSON.parse(flowVariantRecoveryFile(parsed.variants[0])).raw.slots, legacySlots)
  }
}
assert.equal(activeFlowVariant(normalizeLegacyFlowSlots([])).slots.length, 0)
assert.deepEqual(activeFlowVariant(normalizeLegacyFlowSlots([{ flow: [] }])).slots, [{ prepared: [], flow: [] }])

const copy = duplicateFlowSlots(a.slots)
copy[0].flow[0].buffOverrides.disabledEffectIds.push('only-copy')
copy[0].prepared[0].id = 'copy-prep'
assert.equal(a.slots[0].prepared[0].id, 'prep')
assert.deepEqual(a.slots[0].flow[0].buffOverrides.disabledEffectIds, ['a'])


const duplicate = flow('copy-of-a', 'one', 7)
const dangling = { ...flow('unresolved', 'one'), slots: [{
  prepared: [{ id: 'prep~2', skillId: 'other', skillSource: 'custom' }],
  flow: [flow('dummy', 'one').slots[0].flow[0]],
}] }
const legacy = normalizeFlowVariantArchive({
  activeId: 'C', variants: [a, malformed, c, duplicate, dangling],
})
const shared = splitSharedPreparation(legacy)
const prep0 = shared.prepared[0]
assert.deepEqual(prep0.map(row => [row.id, row.skillId]), [
  ['prep', 'one'], ['prep~3', 'three'], ['prep~2', 'other'],
])
assert.equal(shared.archive.activeId, 'C')
assert.equal(shared.archive.variants[1].rawJson, legacy.variants[1].rawJson)
const live = id => slotsWithSharedPreparation(shared.archive.variants.find(row => row.id === id).slots, shared.prepared)
assert.equal(live('A')[0].prepared, live('C')[0].prepared)
assert.equal(live('C')[0].flow[0].preparedId, 'prep~3')
assert.equal(live('C')[0].flow[0].count, 3)
assert.equal(live('copy-of-a')[0].flow[0].preparedId, 'prep')
assert.equal(live('copy-of-a')[0].flow[0].count, 7)
assert.ok(!prep0.some(row => row.id === live('unresolved')[0].flow[0].preparedId))
assert.equal(legacy.variants[2].slots[0].flow[0].preparedId, 'prep')
prep0[0].alias = '全方案共用的新名字'
assert.equal(live('C')[0].prepared[0].alias, '全方案共用的新名字')
const savedShared = JSON.parse(JSON.stringify(flowArchiveForStorage(shared.archive, shared.prepared)))
assert.deepEqual(splitSharedPreparation(normalizeFlowVariantArchive(savedShared)), shared)
assert.deepEqual([...collectSchemeRefs({ shared: { ...base, flowVariants: savedShared } }).skillIds],
  ['one', 'three', 'other'])
assert.equal(savedShared.variants[1].rawJson, legacy.variants[1].rawJson)

const scheme = { ...base, flowVariants: archive }
assert.equal(schemeStats(scheme).skillN, 1)
assert.deepEqual([...collectSchemeRefs({ a: scheme }).skillIds], ['one', 'three'])
const rewritten = rewriteScheme(scheme, { three: 'new-three', two: 'should-not-rewrite' }, {})
assert.equal(activeFlowVariant(rewritten.flowVariants).slots[0].prepared[0].skillId, 'new-three')
assert.equal(rewritten.flowVariants.variants[1].rawJson, archive.variants[1].rawJson)
assert.equal(Object.hasOwn(rewritten, 'slots'), false)

const missing = normalizeFlowVariantArchive({ activeId: 'B', variants: [flow('B', 'missing')] })
assert.equal(missing.activeId, 'B')
const resolve = slots => resolveFlow({
  teamSlots, slots,
  findSkill: id => id === 'missing' ? null : { id, name: id, baseMult: 100, multiplierMode: 'fixed', damageType: 'direct', skillTypes: ['basic'] },
})
assert.deepEqual(resolve(activeFlowVariant(missing).slots).missingSkillIds, ['missing'])
for (const id of ['A', 'C', 'copy-of-a']) {
  const before = legacy.variants.find(row => row.id === id).slots
  const shape = slots => resolve(slots).hits.map(hit => [hit.skillId, hit.count])
  assert.deepEqual(shape(live(id)), shape(before))
}
assert.equal(resolve(live('unresolved')).hits.length, 0)
for (const count of [2, 10, 30]) {
  const pool = normalizeFlowVariantArchive({
    activeId: 'C',
    variants: [a, c, ...Array.from({ length: count - 2 }, (_, i) => flow(`rest-${i}`, 'missing'))],
  })
  const result = resolve(activeFlowVariant(pool).slots)
  assert.equal(result.hits.length, 1)
  assert.deepEqual(result.missingSkillIds, [])
  assert.equal(result.hits[0].count, 3)
}

const hitFixture = eventFixture({ mode: 'ordinary', damageType: 'direct', effects: [] })
const aDamageFlow = flow('first', hitFixture.skill.id, 1)
const bDamageFlow = flow('second', hitFixture.skill.id, 2)
const damageFor = (activeId) => {
  const selected = activeFlowVariant(normalizeFlowVariantArchive({ activeId, variants: [aDamageFlow, bDamageFlow] }))
  const status = resolveFlow({ slots: selected.slots, teamSlots: hitFixture.teamSlots, findSkill: () => hitFixture.skill })
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(hitFixture, { contextInput: { hits: status.hits } }))
  return status.hits.reduce((sum, hit) => sum + runtime.getHitNumbers(hit).total, 0)
}
const aDamage = damageFor('first')
assert.ok(aDamage > 0)
assert.equal(damageFor('second'), aDamage * 2)
assert.equal(damageFor('first'), aDamage)

const flatSkill = { ...hitFixture.skill, baseMult: 100, multiplierMode: 'fixed' }
const grouped = optionVariant('staggerPhase', null, true)
const row = grouped.slots[0].flow[0]
row.count = 2
row.staggerPhase = 'stagger'
row.elementOverride = '火'
row.memberOverrides = [
  { memberKey: '1:two', skillId: 'two', staggerPhase: 'normal', elementOverride: '冰', critMode: 'expected' },
  { memberKey: '2:three', skillId: 'three', staggerPhase: null, elementOverride: null, critMode: null },
]
const members = [{ skillId: 'two', order: 1, count: 1 }, { skillId: 'three', order: 2, count: 2 }]
const flat = { id: 'flat', name: 'flat', kind: 'editable', slots: [{
  prepared: [{ id: 'p1', skillId: 'two' }, { id: 'p2', skillId: 'three' }],
  flow: [
    { ...row, id: 'direct-1', preparedId: 'p1', count: 2, staggerPhase: 'normal', elementOverride: '冰', memberOverrides: undefined },
    { ...row, id: 'direct-2', preparedId: 'p2', count: 4, staggerPhase: 'stagger', elementOverride: '火', memberOverrides: undefined },
  ],
}] }
const comparison = normalizeFlowVariantArchive({ activeId: 'B', variants: [grouped, flat] })
assert.deepEqual(comparison.variants.map(item => item.kind), ['editable', 'editable'])
function eventResults(variant) {
  const { hits } = resolveFlow({ slots: variant.slots, teamSlots: hitFixture.teamSlots,
    findSkill: id => ({ ...flatSkill, id }), findSkillGroup: () => ({ id: 'group', name: 'group', members }),
  })
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(hitFixture, { contextInput: { hits } }))
  return hits.map(hit => ({
    skill: hit.skill.id, count: hit.count, stagger: hit.staggerPhase,
    element: hit.elementOverride, crit: hit.critMode, damage: runtime.getHitNumbers(hit).total,
  }))
}
const [groupedEvents, flatEvents] = comparison.variants.map(eventResults)
assert.deepEqual(groupedEvents, flatEvents)
assert.deepEqual(groupedEvents.map(({ count, stagger, element }) => [count, stagger, element]), [[2, 'normal', '冰'], [4, 'stagger', '火']])
assert.ok(groupedEvents.every(event => event.damage > 0))
const totalDamage = events => events.reduce((sum, event) => sum + event.damage, 0)
assert.equal(totalDamage(groupedEvents), totalDamage(flatEvents))
console.log('分组/平铺两事件的顺序、次数、有效元素、失衡、暴击与伤害逐项一致')

const factory = new IDBFactory()
const storage = createCalculatorStorage({ factory, databaseName: 'skill-flow-variants' })
const { id: _id, folder: _folder, name: _name, order: _order, ...draftBody } = base
const draft = { ...draftBody, loadedSchemeId: base.id, flowVariants: archive }
await storage.saveWorkingDraftV4({ draft, expectedDraftRevision: (await storage.readWorkingDraft()).revision })
const switched = { ...draft, savedAt: 2, flowVariants: { ...archive, activeId: 'A' } }
assert.equal(resolveDraftWriteMode(switched, draft), 'slots-only')
await storage.saveWorkingDraftV4({ draft: switched, expectedDraftRevision: (await storage.readWorkingDraft()).revision, writeMode: 'slots-only' })
const reopened = createCalculatorStorage({ factory, databaseName: 'skill-flow-variants' })
assert.deepEqual((await reopened.readWorkingDraft()).draft.flowVariants, switched.flowVariants)
const body = { ...switched, savedAt: 3, bangbooRefine: 5 }
assert.equal(resolveDraftWriteMode(body, switched), 'body-only')
await reopened.saveWorkingDraftV4({ draft: body, expectedDraftRevision: (await reopened.readWorkingDraft()).revision, writeMode: 'body-only' })
assert.deepEqual((await reopened.readWorkingDraft()).draft.flowVariants, switched.flowVariants)
await storage.createSchemeV4({ entry: scheme })
const exported = await exportDamageCalcHistoryFromStorage([], { storage })
assert.equal(JSON.parse(exported).version, 5)
const dest = createCalculatorStorage({ factory, databaseName: 'skill-flow-pack-round-trip' })
const imported = await importDamageCalcHistoryIntoStorage(exported, { storage: dest, mode: 'replace' })
assert.equal(imported.added, 1)
const roundTrip = Object.values((await dest.readFullSnapshot()).store.schemes)[0]
assert.deepEqual(roundTrip.flowVariants, archive)
const mixed = JSON.stringify({ ...JSON.parse(exported), schemes: {
  [base.id]: { ...base, flowVariants: { activeId: 'C', variants: [a, malformed, c] } },
} })
assert.equal((await importDamageCalcHistoryIntoStorage(mixed, { storage: dest, mode: 'replace' })).added, 1)
assert.deepEqual(Object.values((await dest.readFullSnapshot()).store.schemes)[0].flowVariants, archive)
assert.match((await importDamageCalcHistoryIntoStorage(JSON.stringify(recovered), { storage: dest })).errors[0], /追溯/)
const badCount = withRowCount({ toString: null })
for (const mode of ['merge', 'replace']) {
  const countDest = createCalculatorStorage({ factory, databaseName: 'skill-flow-count-' + mode })
  const raw = { activeId: mode === 'merge' ? 'B' : 'C', variants: [a, badCount, c] }
  const pack = JSON.stringify({ ...JSON.parse(exported), schemes: {
    [base.id]: { ...base, flowVariants: raw },
  } })
  assert.equal((await importDamageCalcHistoryIntoStorage(pack, { storage: countDest, mode })).added, 1)
  countDest.close()
  const opened = createCalculatorStorage({ factory, databaseName: 'skill-flow-count-' + mode })
  const stored = Object.values((await opened.readFullSnapshot()).store.schemes)[0].flowVariants
  assert.equal(stored.activeId, mode === 'merge' ? 'A' : 'C')
  assert.deepEqual(stored.variants.map(v => v.kind), ['editable', 'isolated', 'editable'])
  assert.deepEqual(JSON.parse(flowVariantRecoveryFile(stored.variants[1])).raw, badCount)
}
for (const [field, value] of [['staggerPhase', 'staggered'], ['elementOverride', { toString: null }]]) {
  const badGroup = optionVariant(field, value, true)
  const incoming = { activeId: 'B', variants: [a, badGroup, c] }
  const rawDraft = { ...draftBody, loadedSchemeId: base.id, flowVariants: incoming }
  const caseFactory = new IDBFactory()
  const caseDb = createCalculatorStorage({ factory: caseFactory, databaseName: field })
  await caseDb.saveWorkingDraftV4({ draft: rawDraft, expectedDraftRevision: (await caseDb.readWorkingDraft()).revision })
  caseDb.close()
  const reloadedDb = createCalculatorStorage({ factory: caseFactory, databaseName: field })
  const restored = normalizeFlowVariantArchive((await reloadedDb.readWorkingDraft()).draft.flowVariants)
  assert.deepEqual(restored.variants.map(v => v.kind), ['editable', 'isolated', 'editable'])
  assert.deepEqual(JSON.parse(flowVariantRecoveryFile(restored.variants[1])).raw, badGroup)
  assert.equal(restored.activeId, 'A')
  for (const id of ['A', 'C']) {
    const healthy = restored.variants.find(v => v.id === id)
    healthy.slots[0].flow[0].count += 1
    assert.equal(resolve(healthy.slots).hits[0].count, healthy.slots[0].flow[0].count)
  }
  await reloadedDb.saveWorkingDraftV4({ draft: { ...rawDraft, flowVariants: restored }, expectedDraftRevision: (await reloadedDb.readWorkingDraft()).revision })
  reloadedDb.close()
  const verifyDb = createCalculatorStorage({ factory: caseFactory, databaseName: field })
  assert.deepEqual((await verifyDb.readWorkingDraft()).draft.flowVariants, restored)
  verifyDb.close()

  const legacyDraft = decodeLegacyWorkingDraft(JSON.stringify({ ...draftBody, slots: badGroup.slots }))
  assert.equal(legacyDraft.flowVariants.activeId, null)
  assert.deepEqual(JSON.parse(flowVariantRecoveryFile(legacyDraft.flowVariants.variants[0])).raw.slots, badGroup.slots)
  for (const mode of ['merge', 'replace']) {
    const importedDb = createCalculatorStorage({ factory: caseFactory, databaseName: field + mode })
    for (const version of [4, 5]) {
      const body = version === 4 ? { slots: badGroup.slots } : { flowVariants: incoming }
      const schemeFile = JSON.stringify({ ...JSON.parse(exported), version, schemes: { [base.id]: { ...base, ...body } } })
      assert.equal((await importDamageCalcHistoryIntoStorage(schemeFile, { storage: importedDb, mode })).added, 1)
      const records = Object.values((await importedDb.readFullSnapshot()).store.schemes)
      const variants = records.find(entry => entry.flowVariants?.variants.length === (version === 4 ? 1 : 3)).flowVariants.variants
      const raw = JSON.parse(flowVariantRecoveryFile(variants.find(v => v.kind === 'isolated'))).raw
      if (version === 4) assert.deepEqual(raw.slots, badGroup.slots)
      else assert.deepEqual(raw, badGroup)
    }
    importedDb.close()
  }
}
console.log('两种现场问题：合并与覆盖导入 v4/v5、旧草稿恢复、健康套路编辑保存与重开、原始 JSON 保留通过')

const factoryV2 = new IDBFactory()
const dbName = 'skill-flow-v2'
let v2Closed = false
const oldDb = await new Promise((resolve, reject) => {
  const request = factoryV2.open(dbName, 2)
  request.onupgradeneeded = () => {
    for (const [name, opts] of Object.entries(CALCULATOR_STORAGE_SCHEMA.stores)) request.result.createObjectStore(name, opts)
    request.transaction.objectStore('draft').put({ part: 'body', body: draftBody })
    request.transaction.objectStore('draft').put({ part: 'slots', present: true, slots: a.slots })
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})
oldDb.onversionchange = () => { v2Closed = true; oldDb.close() }
const upgraded = createCalculatorStorage({ factory: factoryV2, databaseName: dbName })
const oldDraft = await upgraded.readWorkingDraft()
assert.equal(v2Closed, true)
assert.deepEqual(oldDraft.draft.slots, a.slots)
const firstWrite = await upgraded.saveWorkingDraftV4({ draft, expectedDraftRevision: (await upgraded.readWorkingDraft()).revision })
await assert.rejects(
  upgraded.saveWorkingDraftV4({ draft: switched, expectedDraftRevision: firstWrite.draftRevision - 1 }),
  /版本冲突/,
)
const put = IDBObjectStore.prototype.put
try {
  IDBObjectStore.prototype.put = function (record, ...args) {
    if (this.name === 'draft' && record.part === 'meta') throw new DOMException('模拟写入失败', 'QuotaExceededError')
    return put.call(this, record, ...args)
  }
  await assert.rejects(upgraded.saveWorkingDraftV4({ draft: switched, expectedDraftRevision: (await upgraded.readWorkingDraft()).revision, writeMode: 'slots-only' }))
} finally {
  IDBObjectStore.prototype.put = put
}
assert.deepEqual((await upgraded.readWorkingDraft()).draft.flowVariants, draft.flowVariants)
upgraded.close()
const reopenedAfterFailure = createCalculatorStorage({ factory: factoryV2, databaseName: dbName })
assert.deepEqual((await reopenedAfterFailure.readWorkingDraft()).draft.flowVariants, draft.flowVariants)
await reopenedAfterFailure.saveWorkingDraftV4({ draft: switched, expectedDraftRevision: (await reopenedAfterFailure.readWorkingDraft()).revision, writeMode: 'slots-only' })
assert.deepEqual((await reopenedAfterFailure.readWorkingDraft()).draft.flowVariants, switched.flowVariants)
console.log('多流程：隔离原文、复制、活动套计算、草稿分区、方案包往返通过')
