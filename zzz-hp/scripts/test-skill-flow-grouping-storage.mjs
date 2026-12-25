import { exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { duplicateFlowSlots } from '../src/utils/skillFlowVariants.ts'
import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { createCalculatorStorage, StorageVersionConflictError } from '../src/utils/calculatorStorage.ts'
import { resolveDraftWriteMode } from '../src/utils/draftWriteMode.ts'
const skill = { id: 'own', name: '普通', agentId: '', source: 'custom', damageType: 'normal', multiplierMode: 'fixed', baseMult: 100, skillTypes: [] }
const prepared = [{ id: 'p', skillId: 'own', skillSource: 'custom', alias: '招式一' }]
const row = (id, extra = {}) => ({ id, count: 1, preparedId: 'p', staggerPhase: 'normal', ...extra })
const variant = (id, flow, prep = prepared) => ({ kind: 'editable', name: '流程' + id, id,
  slots: [{ prepared: structuredClone(prep), flow }] })
const base = { id: 's:/示例', name: '示例', order: 1, folder: '', teamSlots: [{ agentId: 'agent' }], panelState: {}, savedAt: 1 }
const pack = (item, extra = {}) => JSON.stringify({ type: 'zzz-hp-schemes', version: 6, dirs: {},
  schemes: { [item.id]: item }, customSkills: [skill], ...extra })
const storageFactory = () => {
  const factory = new IDBFactory()
  return () => createCalculatorStorage({ factory, databaseName: 'grouping' })
}
const open = storageFactory()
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
const entry = { ...base, teamSlots:[{agentId:'agent'},{agentId:'teammate'}], flowVariants: ungrouped }
const draft = { ...entry, loadedSchemeId:'' }
await left.commitSchemeIdentityBatchV4({ customSkills:{put:[skill]}, expected:await left.readVersion() })
const {entry:{id:schemeId}}=await left.createSchemeV4({entry,makeCurrent:true})
await left.saveWorkingDraftV4({draft:{...draft,loadedSchemeId:schemeId}, expectedDraftRevision:0})
const basis = await left.readRestoreSnapshot()
await left.overwriteSchemeV4({ schemeId, expectedSchemeRevision: basis.schemeRevision,
  entry: { ...base, teamSlots:entry.teamSlots, flowVariants: ungrouped }, draft: { ...basis.draft, flowVariants: ungrouped }, expectedDraftRevision: basis.draftRevision })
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
    ? await useSharedSchemeIntoStorage({ version:6,dependencies:{customSkills:[skill]},id: 'shared', name: '另存', payload: checked.scheme }, { storage })
    : await importDamageCalcHistoryIntoStorage(exported, { mode, storage })
  assert.deepEqual(report.errors, [])
  storage.close()
  const stored = await reopen().readFullSnapshot()
  const result = Object.values(stored.store.schemes).find(s => s.name === '另存')
  assert.deepEqual(result.flowVariants, checked.scheme.flowVariants)
  if (mode === 'shared') assert.deepEqual(stored.draft.flowVariants, checked.scheme.flowVariants)
}
const b = variant('B', [row('retired',{memberOverrides:[{memberKey:'old'}]})])
const missingRowId = variant('C', [row('')])
const before = await open().readFullSnapshot()
for (const invalid of [b, missingRowId]) {
  const payload = { ...base, slots: invalid.slots }
  const storage = open()
  const replaced = await importDamageCalcHistoryIntoStorage(pack(payload), { mode: 'replace', storage })
  const shared = await useSharedSchemeIntoStorage({ version:6,dependencies:{customSkills:[skill]},id: 'bad', name: base.name, payload }, { storage })
  for (const report of [replaced, shared]) {
    assert.equal(report.added, 0)
    assert.match(report.errors.join(), /旧技能组|分组|行号|不兼容|旧成员/)
  }
  storage.close()
  const reopened = open()
  assert.deepEqual(await reopened.readFullSnapshot(), before)
  reopened.close()
}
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
{
  const countedVariant = variant('D', [
    row('c2', { editorGroupId: 'g', count: 2 }),
    row('c0', { editorGroupId: 'g', count: 0 }),
  ])
  const countedPayload = { ...base, slots: countedVariant.slots }
  const storage = open()
  const report = await importDamageCalcHistoryIntoStorage(pack(countedPayload), { mode: 'replace', storage })
  assert.deepEqual(report.errors, [])
  const stored = await storage.readFullSnapshot()
  const saved = Object.values(stored.store.schemes).find(s => s.name === base.name)
  assert.deepEqual(saved.slots[0].flow.map(r => [r.editorGroupId, r.count]), [['g', 2], ['g', 0]])
  storage.close()
}
console.log('K6 行例外、跨槽、复制解散、另存、导入重开、次数不为 1 的组、两类陈旧写与事务回滚通过')
