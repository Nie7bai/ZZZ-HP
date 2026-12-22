import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { createCalculatorStorage, StorageVersionConflictError } from '../src/utils/calculatorStorage.ts'
import { decodeLegacyWorkingDraft, exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage,
  useSharedSchemeIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { collectSchemeRefs, countMissingCustomRefs, rewriteScheme } from '../src/utils/schemePack.ts'
import { duplicateFlowSlots, flowArchiveForStorage, flowVariantRecoveryFile, normalizeFlowVariantArchive,
  normalizeLegacyFlowSlots, normalizeStoredFlows, splitSharedPreparation } from '../src/utils/skillFlowVariants.ts'
import { resolveDraftWriteMode } from '../src/utils/draftWriteMode.ts'

const skill = { id: 'own', name: '普通', agentId: '', source: 'custom', damageType: 'normal',
  multiplierMode: 'fixed', baseMult: 100, skillTypes: [] }
const group = { id: 'old-g', name: '原组', source: 'custom', members: [{ skillId: 'private', order: 0, count: 1 }] }
const privateSkill = { ...skill, id: 'private', ownerGroupId: group.id }
const old = { id: 'unused', skillGroupId: ' old-g ', skillSource: 'custom', alias: '旧招式',
  memberAgents: [{ skillId: ' private ', triggerAgentId: 'agent' }], anomalyMult: 21,
  priorSettings: { kind: 'fixed', stat: 'atk', skillCategory: 'old' } }
const prepared = [{ id: 'p', skillId: 'own', skillSource: 'custom', alias: '招式一' }, old]
const row = (id, extra = {}) => ({ id, count: 1, preparedId: 'p', staggerPhase: 'normal', ...extra })
const variant = (id, flow, prep = prepared) => ({ kind: 'editable', name: '流程' + id, id,
  slots: [{ prepared: structuredClone(prep), flow }] })
const a = variant('A', [row('a')])
const b = variant('B', [row('normal'), row('old-row', { preparedId: 'unused', anomalyMult: 10 })])
const c = variant('C', [row('a'), row('c')])
const mixed = { activeId: 'B', variants: [a, b, c] }
const base = { id: 's:/示例', name: '示例', order: 1, folder: '', teamSlots: [{ agentId: 'agent' }], panelState: {}, savedAt: 1 }
const entry = { ...base, flowVariants: mixed }
const draft = { teamSlots: base.teamSlots, panelState: {}, savedAt: 1, loadedSchemeId: '', flowVariants: mixed }
const pack = (item, extra = {}) => JSON.stringify({ type: 'zzz-hp-schemes', version: 5, dirs: {},
  schemes: { [item.id]: item }, customSkills: [skill], ...extra })
const storageFactory = () => {
  const factory = new IDBFactory()
  return () => createCalculatorStorage({ factory, databaseName: 'grouping' })
}
function verifyMixed(archive, shared = false) {
  assert.deepEqual(archive.variants.map(v => v.kind), ['editable', 'isolated', 'editable'])
  assert.equal(archive.activeId, 'A')
  const isolated = archive.variants[1]
  for (const locator of ['旧', '自行重建', '槽位 1', '第 2 行', 'old-row', 'old-g']) assert.ok(isolated.reason.includes(locator), isolated.reason)
  assert.deepEqual(JSON.parse(flowVariantRecoveryFile(isolated)).raw, b)
  assert.deepEqual(archive.variants[2], shared ? { ...c, slots: [...c.slots,
    { prepared: [], flow: [] }, { prepared: [], flow: [] }] } : c)
}
verifyMixed(normalizeFlowVariantArchive(mixed))
verifyMixed(normalizeStoredFlows(entry).flowVariants)
verifyMixed(decodeLegacyWorkingDraft(JSON.stringify(draft)).flowVariants)
const split = splitSharedPreparation(mixed)
assert.deepEqual(split.prepared[0], [prepared[0]])
verifyMixed(flowArchiveForStorage(split.archive, split.prepared), true)
const colliding = variant('other', [row('r', { preparedId: 'unused' })], [{ id: 'unused', skillId: 'other' }])
const conflictPage = splitSharedPreparation({ activeId: 'A', variants: [a, colliding] })
const snapshot = flowArchiveForStorage(conflictPage.archive, conflictPage.prepared)
const sibling = snapshot.variants[1].slots[0]
assert.equal(sibling.prepared.find(item => item.id === sibling.flow[0].preparedId).skillId, 'other')
assert.deepEqual(snapshot.variants[0].slots[0].prepared.find(item => item.id === 'unused'), old)
assert.deepEqual(splitSharedPreparation(snapshot), conflictPage)
for (const input of [a, b]) {
  const source = { ...base, slots: input.slots }
  for (const archive of [normalizeLegacyFlowSlots(input.slots), decodeLegacyWorkingDraft(JSON.stringify(source)).flowVariants]) {
    if (input === b) {
      assert.equal(archive.activeId, null)
      assert.deepEqual(JSON.parse(archive.variants[0].rawJson).slots, input.slots)
    } else assert.ok(!archive || archive.activeId === 'initial')
  }
}
for (const memberOverrides of [null, [], undefined]) {
  const input = variant('X', [row('x', { memberOverrides })])
  assert.equal(normalizeLegacyFlowSlots(input.slots).activeId, 'initial')
}
const missingRowId = variant('X', [row('x'), row('')])
const repeatedAcrossSlots = variant('X', [row('x')])
repeatedAcrossSlots.slots.push({ prepared: [prepared[0]], flow: [row('x')] })
for (const [invalid, reason] of [
  [variant('X', [row('x'), row('  ')]), /槽位 1 第 2 行.*行号.*空/],
  [variant('X', [row('x'), { preparedId: 'p', count: 1 }]), /槽位 1 第 2 行.*行号.*无效/],
  [variant('X', [row('x'), row(0)]), /槽位 1 第 2 行.*行号.*无效/],
  [variant('X', [row('x'), row('x')]), /槽位 1 第 2 行.*行号.*重复/],
  [repeatedAcrossSlots, /槽位 2 第 1 行.*行号.*重复/],
]) {
  const restored = normalizeLegacyFlowSlots(invalid.slots)
  assert.equal(restored.activeId, null)
  assert.match(restored.variants[0].reason, reason)
  assert.deepEqual(JSON.parse(restored.variants[0].rawJson).slots, invalid.slots)
}
for (const invalid of [
  missingRowId,
  variant('X', [row('x', { memberOverrides: [{ skillId: 'mem' }] })]),
  variant('X', [row('x', { memberOverrides: { skillId: 'mem' } })]),
  variant('X', [row('x')], [{ id: 'p', skillId: 'own', skillGroupId: 'old-g' }]),
  variant('X', [row('x')], [{ id: 'p', skillId: 'own', skillGroupId: 7 }]),
  variant('X', [row('x', { editorGroupId: 'g', count: 2 })]),
  variant('X', [row('x', { editorGroupId: 'g', count: 0 })]),
  variant('X', [row('x', { editorGroupId: 7 }), row('y', { editorGroupId: '7' })]),
  variant('X', [row('x', { editorGroupId: '  ' })]),
]) {
  const result = normalizeStoredFlows({ ...base, flowVariants: { activeId: 'X', variants: [invalid, a] } })
  const [isolated] = result.flowVariants.variants
  assert.equal(result.flowVariants.activeId, 'A')
  assert.deepEqual(JSON.parse(isolated.rawJson), invalid)
  if (invalid === missingRowId) {
    assert.match(isolated.reason, /槽位 1 第 2 行.*(行号|编号).*(空|缺失|无效)/)
    const recovered = decodeLegacyWorkingDraft(JSON.stringify({ ...base, slots: invalid.slots }))
    assert.equal(recovered.flowVariants.activeId, null)
    assert.deepEqual(JSON.parse(flowVariantRecoveryFile(recovered.flowVariants.variants[0])).raw.slots, invalid.slots)
  } else assert.match(isolated.reason, invalid.slots[0].flow[0].editorGroupId != null ? /分组/ : /旧.*自行重建/)
  if (invalid.slots[0].flow[0].memberOverrides) assert.match(isolated.reason, /mem/)
  if (invalid.slots[0].prepared[0].skillGroupId === 'old-g') {
    assert.match(isolated.reason, /own/)
    assert.match(isolated.reason, /old-g/)
  }
  const legacy = normalizeStoredFlows({ ...base, slots: invalid.slots })
  assert.deepEqual(JSON.parse(legacy.flowVariants.variants[0].rawJson).slots, invalid.slots)
  for (const mode of ['merge', 'replace']) {
    const reopen = storageFactory()
    const storage = reopen()
    const report = await importDamageCalcHistoryIntoStorage(pack({ ...base, flowVariants: {
      activeId: 'X', variants: [invalid, a],
    } }), { mode, storage })
    assert.equal(report.added, 1)
    if (invalid === missingRowId) assert.match(report.isolatedFlowWarnings.join(), /示例.*流程X.*槽位 1 第 2 行.*行号/)
    storage.close()
    const reader = reopen()
    const [restored] = Object.values((await reader.readFullSnapshot()).store.schemes)
    assert.equal(restored.flowVariants.activeId, 'A')
    assert.deepEqual(JSON.parse(restored.flowVariants.variants[0].rawJson), invalid)
    assert.deepEqual(restored.flowVariants.variants[1], a)
    reader.close()
  }
}
assert.deepEqual(collectSchemeRefs({ entry }), { skillIds: new Set(['own']), customSkillIds: new Set(['own']), presetSkillIds: new Set() })
assert.deepEqual(countMissingCustomRefs({ schemes: { entry }, customSkills: [skill] }), 0)
const remapped = rewriteScheme(entry, { own: 'changed', private: 'wrong' })
assert.deepEqual(remapped.flowVariants.variants[0].slots[0].prepared[1], old)
assert.equal(remapped.flowVariants.variants[0].slots[0].prepared[0].skillId, 'changed')
assert.deepEqual(JSON.parse(remapped.flowVariants.variants[1].rawJson), b)
const evidence = { kind: 'isolated', id: 'archived', name: '旧原文', reason: '早已隔离', rawJson: ' { "skillId" : "own" } ' }
assert.equal(JSON.parse(flowVariantRecoveryFile(evidence)).rawJson, evidence.rawJson)
const opaqueIds = variant('ok', [
  row('anomalyMult', { preparedId: 'anomalyMult', editorGroupId: 'anomalyMult' }),
  row(' anomalyMult ', { preparedId: 'anomalyMult' }),
  row('attributeAnomalyMult', { preparedId: 'anomalyMult', editorGroupId: 'attributeAnomalyMult' }),
], [{ id: 'anomalyMult', skillId: 'own' }])
const opaque = decodeLegacyWorkingDraft(JSON.stringify({ ...draft, flowVariants: { activeId: 'ok', variants: [opaqueIds, evidence] } }))
assert.deepEqual(opaque.flowVariants.variants, [opaqueIds, evidence])
console.log('K5/K9/K10 单流程、多流程、旧覆盖与矛盾编号、原文、引用范围通过')

for (const mode of ['merge', 'replace', 'shared']) {
  for (const withGroup of [false, true]) {
    const open = storageFactory()
    const storage = open()
    const deps = withGroup ? { customSkills: [skill, privateSkill], skillGroups: [group] } : { customSkills: [skill] }
    const report = mode === 'shared'
      ? await useSharedSchemeIntoStorage({ payload: entry, id: 'shared', name: base.name, dependencies: deps }, { storage })
      : await importDamageCalcHistoryIntoStorage(pack(entry, deps), { mode, storage })
    assert.deepEqual(report.errors, [])
    assert.equal(report.missingSkillCount, 0)
    assert.equal(report.isolatedFlowWarnings.length, 1)
    assert.match(report.isolatedFlowWarnings[0], /示例.*流程B.*自行重建.*old-row.*old-g/)
    storage.close()
    const reopened = open()
    const snapshot = await reopened.readFullSnapshot()
    const [loaded] = Object.values(snapshot.store.schemes)
    verifyMixed(loaded.flowVariants)
    if (mode === 'shared') verifyMixed(snapshot.draft.flowVariants)
    const exported = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage: reopened }))
    assert.deepEqual(exported.warnings, [])
    assert.deepEqual(exported.skillGroups.map(g => g.id), withGroup ? [group.id] : [])
    if (withGroup) assert.equal(exported.customSkills.find(s => s.id === 'private').ownerGroupId, group.id)
    verifyMixed(Object.values(exported.schemes)[0].flowVariants)
    reopened.close()
  }
}

const openConflict = storageFactory()
const conflictStore = openConflict()
const original = { ...entry, name: '原方案', id: 's:/原方案', flowVariants: { activeId: 'A', variants: [a] } }
await importDamageCalcHistoryIntoStorage(pack(original, { customSkills: [{ ...skill, baseMult: 555 }] }), { storage: conflictStore })
const conflict = await importDamageCalcHistoryIntoStorage(pack(normalizeStoredFlows(entry)), { storage: conflictStore, mode: 'merge' })
assert.equal(conflict.remappedSkills, 1)
conflictStore.close()
const after = await openConflict().readFullSnapshot()
const merged = Object.values(after.store.schemes).find(s => s.name === entry.name)
assert.equal(merged.flowVariants.variants[0].slots[0].prepared[0].skillId, after.customSkills.find(s => s.baseMult === 100).id)
assert.equal(merged.flowVariants.variants[1].rawJson, JSON.stringify(b))
console.log('K5/K9/K10 合并、覆盖、共用、定义有无、冲突与整库备份通过')

const open = storageFactory()
const tab = open()
const created = await tab.createSchemeV4({ entry: original })
const schemeId = created.entry.id
await tab.saveWorkingDraftV4({ draft: { ...draft, loadedSchemeId: schemeId }, expectedDraftRevision: 0 })
tab.close()
// 模拟同版本历史库。直接放原档，不经过新版写入校验。
const fixture = new IDBFactory()
const rawOpen = () => createCalculatorStorage({ factory: fixture, databaseName: 'historical' })
const initial = rawOpen()
const { entry: saved } = await initial.createSchemeV4({ entry: original })
await initial.saveWorkingDraftV4({ draft: { ...draft, loadedSchemeId: saved.id }, expectedDraftRevision: 0 })
initial.close()
async function inspectSource(seed) {
  const db = await new Promise((resolve, reject) => {
    const request = fixture.open('historical')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const tx = db.transaction(['schemes', 'draft'], seed ? 'readwrite' : 'readonly')
  const body = tx.objectStore('schemes').get(saved.id)
  const slots = tx.objectStore('draft').get('slots')
  if (seed) {
    body.onsuccess = () => tx.objectStore('schemes').put({ ...body.result, entry: { ...body.result.entry, flowVariants: mixed } })
    slots.onsuccess = () => tx.objectStore('draft').put({ ...slots.result, flowVariants: mixed })
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })
  db.close()
  if (!seed) {
    assert.deepEqual(body.result.entry.flowVariants, mixed)
    assert.deepEqual(slots.result.flowVariants, mixed)
  }
}
await inspectSource(true)
const reader = rawOpen()
const restore = await reader.readRestoreSnapshot()
verifyMixed(restore.scheme.flowVariants)
verifyMixed(restore.draft.flowVariants)
verifyMixed((await reader.readWorkingDraft()).draft.flowVariants)
verifyMixed((await reader.readScheme(saved.id)).entry.flowVariants)
verifyMixed(Object.values(JSON.parse(await exportDamageCalcHistoryFromStorage({ storage: reader })).schemes)[0].flowVariants)
await inspectSource(false)
for (const source of [restore.scheme, restore.draft]) source.flowVariants.variants[0].slots[0].flow[0].count = 3
await reader.overwriteSchemeV4({ schemeId: saved.id, expectedSchemeRevision: restore.schemeRevision, entry: restore.scheme,
  draft: restore.draft, expectedDraftRevision: restore.draftRevision })
reader.close()
const edited = await rawOpen().readRestoreSnapshot()
for (const source of [edited.scheme, edited.draft]) {
  verifyMixed(source.flowVariants)
  assert.equal(source.flowVariants.variants[0].slots[0].flow[0].count, 3)
}
console.log('K5 同版本本机原档和草稿只读恢复、健康流程保存重开通过')

const grouped = variant('A', [
  row('__v_raw', { staggerPhase: 'stagger', buffOverrides: { disabledEffectIds: ['off'] } }),
  row('hasOwnProperty', { staggerPhase: 'stagger' }), row('r'), row('r#0:y'),
])
grouped.slots.push({ prepared: [prepared[0]], flow: [row('__proto__', { staggerPhase: 'stagger' }), row('constructor')] })
const ungrouped = { activeId: 'A', variants: [structuredClone(grouped)] }
for (const slot of grouped.slots) for (const [index, item] of slot.flow.entries()) item.editorGroupId = index < 2 ? 'g' : 'h'
const groupedArchive = { activeId: 'A', variants: [grouped] }
const left = open()
const right = open()
const basis = await left.readRestoreSnapshot()
await left.overwriteSchemeV4({ schemeId, expectedSchemeRevision: basis.schemeRevision,
  entry: { ...base, flowVariants: ungrouped }, draft: { ...basis.draft, flowVariants: ungrouped }, expectedDraftRevision: basis.draftRevision })
const first = await left.readRestoreSnapshot()
const stale = await right.readRestoreSnapshot()
first.scheme.flowVariants = groupedArchive
first.draft.flowVariants = groupedArchive
assert.equal(resolveDraftWriteMode(first.draft, stale.draft), 'slots-only')
await left.overwriteSchemeV4({ schemeId, entry: first.scheme, expectedSchemeRevision: first.schemeRevision })
await left.saveWorkingDraftV4({ draft: first.draft, expectedDraftRevision: first.draftRevision, writeMode: 'slots-only' })
await assert.rejects(right.overwriteSchemeV4({ schemeId, entry: stale.scheme, expectedSchemeRevision: stale.schemeRevision }), StorageVersionConflictError)
await assert.rejects(right.saveWorkingDraftV4({ draft: stale.draft, expectedDraftRevision: stale.draftRevision }), StorageVersionConflictError)
left.close()
right.close()
const latest = open()
const checked = await latest.readRestoreSnapshot()
assert.deepEqual(checked.scheme.flowVariants, groupedArchive)
assert.deepEqual(checked.draft.flowVariants, groupedArchive)
const copy = { ...grouped, id: 'copy', slots: duplicateFlowSlots(grouped.slots) }
checked.scheme.flowVariants.variants.push(copy)
for (const item of checked.scheme.flowVariants.variants[0].slots[0].flow.slice(0, 2)) delete item.editorGroupId
assert.deepEqual(copy.slots, grouped.slots)
await latest.createSchemeV4({ entry: { ...checked.scheme, name: '另存' } })
const exported = await exportDamageCalcHistoryFromStorage({ storage: latest })
latest.close()
for (const mode of ['merge', 'replace', 'shared']) {
  const reopen = storageFactory()
  const storage = reopen()
  const report = mode === 'shared'
    ? await useSharedSchemeIntoStorage({ id: 'shared', name: '另存', payload: checked.scheme }, { storage })
    : await importDamageCalcHistoryIntoStorage(exported, { mode, storage })
  assert.deepEqual(report.errors, [])
  storage.close()
  const stored = await reopen().readFullSnapshot()
  const result = Object.values(stored.store.schemes).find(s => s.name === '另存')
  assert.deepEqual(result.flowVariants, checked.scheme.flowVariants)
  if (mode === 'shared') assert.deepEqual(stored.draft.flowVariants, checked.scheme.flowVariants)
}
const before = await open().readFullSnapshot()
for (const invalid of [b, missingRowId, variant('X', [row('x', { editorGroupId: 'g', count: 2 })])]) {
  const payload = { ...base, slots: invalid.slots }
  const storage = open()
  const replaced = await importDamageCalcHistoryIntoStorage(pack(payload), { mode: 'replace', storage })
  const shared = await useSharedSchemeIntoStorage({ id: 'bad', name: base.name, payload }, { storage })
  for (const report of [replaced, shared]) {
    assert.equal(report.added, 0)
    assert.match(report.errors.join(), /示例.*(旧技能组|分组|行号).*原件/)
  }
  storage.close()
  const reopened = open()
  assert.deepEqual(await reopened.readFullSnapshot(), before)
  reopened.close()
}
const onlyRetired = storageFactory()
const isolatedDraft = onlyRetired()
await isolatedDraft.saveWorkingDraftV4({ draft: { ...draft, flowVariants: { activeId: 'B', variants: [b] } }, expectedDraftRevision: 0 })
isolatedDraft.close()
const unavailable = (await onlyRetired().readRestoreSnapshot()).draft.flowVariants
assert.equal(unavailable.activeId, null)
const originalFile = JSON.parse(flowVariantRecoveryFile(unavailable.variants[0], '工作草稿'))
assert.equal(originalFile.source, '工作草稿')
assert.deepEqual(originalFile.raw, b)
const put = IDBObjectStore.prototype.put
try {
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name === 'draft') throw new Error('分组草稿写入失败')
    return put.apply(this, args)
  }
  await assert.rejects(importDamageCalcHistoryIntoStorage(pack(entry), { mode: 'replace', storage: open() }), /分组草稿写入失败/)
} finally {
  IDBObjectStore.prototype.put = put
}
assert.deepEqual(await open().readFullSnapshot(), before)
console.log('K6 行例外、跨槽、复制解散、另存、导入重开、两类陈旧写与事务回滚通过')
