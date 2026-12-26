import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { convertV6File, previewV6Upgrade, exportV6Original } from '../src/utils/calculatorV6Upgrade.ts'
import { V6_DATABASE, clearConfirmedLegacyArchive } from '../src/utils/calculatorStorageMigration.ts'
import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'
import { eventParticipants } from '@shared/skillFlowArchive.js'
import { convertV6Entry } from '@shared/schemeV6Conversion.js'

const base = {
  savedAt: 1, teamSlots: [{ agentId: 'alice', rank: 0, wengineId: '', wengineRefine: 1,
    twoPieceDriveDiscId: '', fourPieceDriveDiscId: '' }],
  activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel',
  panelState: {}, slots: [{ prepared: [], flow: [] }],
}
const prepared = { id: 'p', skillId: 'a', skillSource: 'preset', anomalyPowerAgentId: 'bob', triggerAgentId: 'bob' }
const row = { id: 'r', preparedId: 'p', count: 1, triggerAgentId: 'alice' }
const slot = { prepared: [prepared], flow: [row] }
const source = { ...base, id: 'old', name: 'source', folder: '', order: 0, slots: [slot] }
const presets = ['a','b'].map(id => ({ id, source: 'preset', name: id, damageType: 'normal',
  skillTypes: ['basic'], baseMult: 100, multiplierMode: 'fixed' }))
const variant = (id, item) => ({ id, name: id, kind: 'editable', slots: [{ prepared: [item], flow: [row] }] })
const variants = [variant('one', prepared), variant('two', { ...prepared, skillId: 'b' }),
  variant('three', { ...prepared, alias: 'other', anomalyPowerAgentId: 'alice' }),
  variant('bad', { ...prepared, extraMods: { critRate: 2 } })]
variants[1].blankRows = [{ id: 'blank', slotIndex: 0, after: 1, note: 'note' }]
const notices = []
const converted = convertV6Entry({ ...source, slots: undefined, flowVariants: { activeId: 'bad', variants } }, { notices })
const archive = converted.flowVariants
assert.deepEqual(converted.preparation[0].map(item => item.skillId), ['a','b'])
assert.equal(new Set(converted.preparation[0].map(item => item.id)).size, 2)
assert.equal(archive.activeId, null)
assert.equal(archive.variants[3].rawJson, JSON.stringify(variants[3]))
assert.deepEqual(archive.variants[1].blankRows, variants[1].blankRows)
assert.ok(notices.some(text => text.includes('别名')))
assert.deepEqual(archive.variants.slice(0,3).map(v => v.slots[0].flow[0].skillId), ['a','b','a'])
const collapsed = archive.variants[0].slots[0].flow[0]
assert.deepEqual(eventParticipants(collapsed, 'alice'), { anomalyPowerAgentId: 'bob', triggerAgentId: 'alice' })
assert.equal(archive.variants[2].slots[0].flow[0].anomalyPowerAgentId, 'alice')
assert.ok(!Object.hasOwn(collapsed, 'preparedId'))
const pack = { version: 6, type: 'zzz-hp-schemes', schemes: { old: source }, currentId: source.id,
  dirs: {}, exportedAt: 1, customSkills: [], skillGroups: [] }
const before = JSON.stringify(pack)
assert.equal(convertV6File(pack, presets).converted.version, 7)
assert.equal(JSON.stringify(pack), before)
assert.throws(() => convertV6File({ ...pack, version: 5 }, presets))
assert.throws(() => convertV6File({ ...pack, version: undefined }, presets))

const personal = { ...presets[0], id: 'collision', source: 'custom', baseMult: 300 }
async function oldDatabase(factory, clear = false, custom = false, revision = 4, x = 1) {
  const open = factory.open(V6_DATABASE, 1)
  open.onupgradeneeded = () => {
    const db = open.result
    const save = (name, keyPath, ...rows) => {
      const store = db.createObjectStore(name, { keyPath })
      for (const entry of rows) store.add(entry)
    }
    save('directories', 'id', { id: 'root', parentId: null, name: '' },
      { id: 'folder', parentId: 'root', name: 'old', createdAt: 1, order: 0 })
    save('schemes', 'id', { id: source.id, parentId: 'folder', entry: source, revision: 4 })
    save('schemeList', 'id', { id: source.id, parentId: 'folder' })
    save('meta', 'key', { key: 'schemePackVersion', value: 6 }, { key: 'currentSchemeId', value: source.id })
    save('customSkills', 'id', ...(custom ? [personal] : []))
    save('customGroups', 'id')
    save('schemeQuarantine', 'id', { id: 'old-bad', sourceKey: 'bad', source: 'storage',
      name: 'damaged', reason: 'invalid-record', raw: { x }, dependencies: {} })
    save('schemeQuarantineList', 'id')
    save('draft', 'part', { part: 'body', body: { ...base, slots: undefined, panelState: undefined,
      loadedSchemeId: source.id, loadedSchemeRevision: revision ?? undefined, bangbooRefine: 2 } },
    { part: 'meta', savedAt: 3, revision: 1 }, ...(custom ? [{ part: 'slots', present: true, slots: [{ prepared: [{ ...prepared, skillId: personal.id, skillSource: 'custom' }], flow: [row] }] }] : clear ? [{ part: 'slots', present: true, slots: [] }] : []))
  }
  await new Promise((ok, fail) => { open.onsuccess = ok; open.onerror = fail })
  open.result.close()
}

for (const merge of [true,false]) for (const clear of [false,true]) {
  const factory = new IDBFactory()
  const storage = createCalculatorStorage({ factory })
  const options = { factory, storage, presetSkills: presets, presetGroups: [] }
  await assert.rejects(() => exportV6Original(factory))
  await oldDatabase(factory, clear)
  if (merge) {
    await seedCalculatorStorage(storage, { data: { store: {}, draft: { ...base, slots: [], savedAt: 2, loadedSchemeId: '' } } })
  }
  const preview = await previewV6Upgrade(options)
  assert.equal(preview.merge, merge)
  const add = IDBObjectStore.prototype.add
  try {
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'schemeQuarantine') throw new Error('injected')
      return add.apply(this,args)
    }
    await assert.rejects(() => preview.commit(), /injected/)
  } finally { IDBObjectStore.prototype.add = add }
  assert.equal((await storage.readFullSnapshot()).schemeList.length, 0)
  await preview.commit()
  storage.close()
  const reopened = createCalculatorStorage({ factory })
  const snapshot = await reopened.readFullSnapshot()
  assert.deepEqual(Object.values(snapshot.store.schemes).map(entry => entry.bangbooRefine).sort(), merge ? [1,2] : [1])
  assert.equal(snapshot.draft.savedAt, merge ? 2 : 3)
  const saved = Object.values(snapshot.store.schemes).find(entry => entry.name === 'source')
  assert.equal(saved.folder, '/old')
  assert.equal(snapshot.currentSchemeId, merge ? null : saved.id)
  if (!merge) assert.equal(snapshot.draft.loadedSchemeId, saved.id)
  const recovered = merge ? Object.values(snapshot.store.schemes).find(item => item.bangbooRefine === 2) : snapshot.draft
  if (clear) assert.deepEqual(recovered.slots, [])
  else if (merge) assert.equal(recovered.slots[0].flow[0].anomalyPowerAgentId, 'bob')
  else assert.equal(recovered.slots, undefined)
  await (await previewV6Upgrade({ ...options, storage: reopened })).commit()
  assert.equal((await reopened.readFullSnapshot()).schemeList.length, merge ? 2 : 1)
  assert.equal((await reopened.readCatalogSnapshot()).quarantinedSchemes.length, 1)
  await clearConfirmedLegacyArchive({ factory, getLegacyItem: () => null })
  assert.equal(await exportV6Original(factory), preview.backup)
  reopened.close()
}

{
  const factory = new IDBFactory()
  await oldDatabase(factory, false, true)
  const storage = createCalculatorStorage({ factory })
  await seedCalculatorStorage(storage, { data: { store: {}, customSkills: [{ ...personal, baseMult: 100 }],
    draft: { ...base, savedAt: 2, slots: [], loadedSchemeId: '' } } })
  const options = { factory, storage, presetSkills: presets, presetGroups: [] }
  const stale = await previewV6Upgrade(options)
  const edit = async version => {
    const open = factory.open(V6_DATABASE)
    await new Promise((ok, fail) => { open.onsuccess = ok; open.onerror = fail })
    const tx = open.result.transaction('meta','readwrite')
    tx.objectStore('meta').put({ key: 'schemePackVersion', value: version })
    await new Promise((ok,fail) => { tx.oncomplete = ok; tx.onabort = fail })
    open.result.close()
  }
  await edit(7)
  await assert.rejects(() => stale.commit(), /原库已变化/)
  await assert.rejects(() => previewV6Upgrade(options), /版本 6/)
  assert.equal((await storage.readFullSnapshot()).schemeList.length, 0)
  await edit(6)
  for (let i = 0; i < 2; i++) {
    await (await previewV6Upgrade(options)).commit()
    storage.close()
    const snapshot = await storage.readFullSnapshot()
    assert.equal(snapshot.schemeList.length, 2)
    assert.equal(snapshot.customSkills.length, 2)
    const recovered = Object.values(snapshot.store.schemes).find(entry => entry.bangbooRefine === 2)
    const skillId = recovered.slots[0].flow[0].skillId
    assert.notEqual(skillId, personal.id)
    assert.equal(snapshot.customSkills.find(item => item.id === skillId).baseMult, 300)
    assert.equal(snapshot.customSkills.find(item => item.id === personal.id).baseMult, 100)
    assert.equal(snapshot.draft.savedAt, 2)
  }
  storage.close()
}
const checks = {
  async '同批恢复目录已有相同内容时显示实际去向'() {
    const factory = new IDBFactory()
    await oldDatabase(factory)
    const open = factory.open(V6_DATABASE)
    await new Promise((ok, fail) => { open.onsuccess = ok; open.onerror = fail })
    const tx = open.result.transaction(['directories', 'schemes', 'schemeList'], 'readwrite')
    tx.objectStore('directories').add({ id: 'dest', parentId: 'root', name: 'v6 草稿恢复', createdAt: 1, order: 1 })
    tx.objectStore('schemes').add({ id: 'copy', parentId: 'dest', revision: 1,
      entry: { ...source, id: 'copy', name: '已恢复', bangbooRefine: 2 } })
    tx.objectStore('schemeList').add({ id: 'copy', parentId: 'dest' })
    await new Promise((ok, fail) => { tx.oncomplete = ok; tx.onabort = fail })
    open.result.close()
    const storage = createCalculatorStorage({ factory })
    await seedCalculatorStorage(storage, { data: { store: {}, customSkills: [personal] } })
    const preview = await previewV6Upgrade({ factory, storage, presetSkills: presets, presetGroups: [] })
    await preview.commit()
    assert.equal((await storage.readFullSnapshot()).schemeList.length, 2)
    assert.match(preview.notices.join(' '), /复用.*已恢复/)
    storage.close()
  },
  async '仅来源招式定义变化也要恢复独立草稿'() {
    const factory = new IDBFactory()
    await oldDatabase(factory, false, true)
    const storage = createCalculatorStorage({ factory })
    const options = { factory, storage, presetSkills: presets, presetGroups: [] }
    await (await previewV6Upgrade(options)).commit()
    const open = factory.open(V6_DATABASE)
    await new Promise((ok, fail) => { open.onsuccess = ok; open.onerror = fail })
    const tx = open.result.transaction('customSkills', 'readwrite')
    tx.objectStore('customSkills').put({ ...personal, baseMult: 900 })
    await new Promise((ok, fail) => { tx.oncomplete = ok; tx.onabort = fail })
    open.result.close()
    for (let i = 0; i < 2; i++) {
      const preview = await previewV6Upgrade(options)
      assert.equal(preview.count, 2)
      await preview.commit()
      storage.close()
      const snapshot = await storage.readFullSnapshot()
      const copies = Object.values(snapshot.store.schemes).filter(s => s.folder === '/v6 草稿恢复')
      assert.equal(copies.length, 1)
      const mult = s => snapshot.customSkills.find(skill => skill.id === s.slots[0].flow[0].skillId).baseMult
      assert.equal(mult(snapshot.draft), 300)
      assert.equal(mult(copies[0]), 900)
    }
    storage.close()
  },
  async '合并预检后仅修改本机草稿也拒绝旧决定'() {
    const factory = new IDBFactory()
    await oldDatabase(factory, false, true)
    const storage = createCalculatorStorage({ factory })
    const options = { factory, storage, presetSkills: presets, presetGroups: [] }
    await (await previewV6Upgrade(options)).commit()
    const stale = await previewV6Upgrade(options)
    const snap = await storage.readFullSnapshot()
    await storage.saveWorkingDraftV4({ expectedDraftRevision: snap.draftRevision, draft: { ...snap.draft, loadedSchemeId: '', savedAt: 123 } })
    await assert.rejects(() => stale.commit(), /draft|草稿|冲突|版本/)
    storage.close()
  },
  async '跨版本待补目标只保留来源确认的自建定义'() {
    const { normalizeExtraGain } = await import('@/utils/extraBuffCalc')
    const { effectTargetsSkill, setEffectSkillTargets } = await import('@/utils/buffEffect')
    const effect = { id: 'e', stat: 'atkFlat', kind: 'fixed', value: 50,
      skillTargets: ['a', personal.id, 'missing'].map(skillId => ({ kind: 'skill', skillId })) }
    const gain = { id: 'g', name: '限定', applySlot: 'team', sourceSlot: 0, effects: [effect] }
    const raw = { ...source, panelState: { extraGains: [gain] } }
    const input = { ...pack, customSkills: [personal], schemes: { old: raw } }
    const converted = convertV6File(input, presets.map(skill => ({ ...skill, source: undefined }))).converted
    const card = normalizeExtraGain(converted.schemes.old.panelState.extraGains[0])
    const actual = card.effects[0]
    assert.deepEqual(actual.pendingCustomSkillRefs.map(ref => ref.skillId), [personal.id])
    assert.equal(effectTargetsSkill(actual, { skillId: personal.id }), false)
    actual.value++
    assert.deepEqual(normalizeExtraGain(card).effects[0].pendingCustomSkillRefs, actual.pendingCustomSkillRefs)
    setEffectSkillTargets(actual, [effect.skillTargets[1]])
    assert.equal(actual.pendingCustomSkillRefs, undefined)
    assert.equal(effectTargetsSkill(actual, { skillId: personal.id }), true)
  },
  async targetBinding() {
    const { importDamageCalcHistoryIntoStorage, exportDamageCalcHistoryFromStorage } = await import('@/utils/damageCalcHistory')
    const { createEmptyBuffEffect, effectTargetsSkill } = await import('@/utils/buffEffect')
    const { normalizeExtraGain } = await import('@/utils/extraBuffCalc')
    const effect = createEmptyBuffEffect({ id: 'e', value: 50, skillTargets: [{ kind: 'skill', skillId: personal.id }] })
    const gain = { id: 'g', name: '限定', applySlot: 'team', sourceSlot: 0, effects: [effect] }
    const raw = { ...source, panelState: { extraGains: [gain] } }
    const converted = convertV6File({ ...pack, schemes: { old: raw } }, presets).converted
    for (const entry of [converted.schemes.old, { ...converted.schemes.old, panelState: raw.panelState }]) {
      const factory = new IDBFactory()
      const storage = createCalculatorStorage({ factory })
      await seedCalculatorStorage(storage, { data: { store: {}, customSkills: [personal] } })
      const result = await importDamageCalcHistoryIntoStorage(JSON.stringify({ ...converted, schemes: { old: entry } }),
        { storage, presetSkills: presets, mode: 'merge' })
      assert.deepEqual(result.errors, [])
      storage.close()
      const reopened = createCalculatorStorage({ factory })
      const saved = Object.values((await reopened.readFullSnapshot()).store.schemes)[0]
      const exported = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage: reopened, presetSkills: presets }))
      for (const record of [saved, Object.values(exported.schemes)[0]]) {
        const [actual] = normalizeExtraGain(record.panelState.extraGains[0]).effects
        assert.equal(effectTargetsSkill(actual, { skillId: personal.id }), false)
        assert.equal(actual.skillTargetsPendingReview, true)
        assert.deepEqual(actual.skillTargets, effect.skillTargets)
      }
      assert.equal(result.pendingSkillTargetCount, 1)
      reopened.close()
    }
    assert.equal(effect.skillTargetsPendingReview, undefined)
  },
  duplicateActive() {
    const twin = { ...variants[1], id: 'one' }
    const entry = { ...source, slots: undefined, flowVariants: { activeId: 'one', variants: [variants[0], twin, variants[2]] } }
    const unresolved = convertV6Entry(entry)
    assert.equal(unresolved.flowVariants.activeId, null)
    const result = convertV6File({ ...pack, schemes: { old: entry } }, presets, ({ options }) => {
      assert.deepEqual(options.map(item => item.id), ['three'])
      return 'three'
    }).converted.schemes.old
    assert.equal(result.flowVariants.activeId, 'three')
    assert.deepEqual(result.flowVariants.variants.slice(0, 2).map(v => JSON.parse(v.rawJson)), entry.flowVariants.variants.slice(0, 2))
  },
  owner() {
    const original = { ...source, slots: [{ prepared: [{ ...prepared, anomalyPowerAgentId: undefined, triggerAgentId: undefined }],
      flow: [{ preparedId: 'p', count: 1, id: 'r' }] }] }
    const event = convertV6Entry(original).slots[0].flow[0]
    assert.equal(event.ownerAgentId, 'alice')
    assert.deepEqual(eventParticipants(event, event.ownerAgentId), { anomalyPowerAgentId: 'alice', triggerAgentId: 'alice' })
  },
  spare() {
    const spare = { ...prepared, id: 'unused', skillId: 'b' }
    const mixed = convertV6Entry({ ...source, slots: [{ ...slot, prepared: [prepared, spare, spare, null] }] })
    assert.equal(mixed.slots[0].flow[0].id, 'r')
    assert.equal(convertV6Entry({ ...source, slots: [{ ...slot, prepared: [prepared, prepared] }] }).flowVariants.activeId, null)
  },
  selection() {
    const mixed = { ...pack, schemes: { old: { ...source, slots: undefined, flowVariants: { activeId: 'bad', variants } } } }
    const selected = convertV6File(mixed, presets, choice => choice.options[1].id).converted.schemes.old.flowVariants
    assert.equal(selected.activeId, 'two')
    assert.equal(selected.variants[3].rawJson, JSON.stringify(variants[3]))
    assert.throws(() => convertV6File(mixed, presets, () => 'bad'))
  },
  async chooseInDatabase() {
    for (const part of ['draft', 'schemes']) {
      const factory = new IDBFactory()
      await oldDatabase(factory)
      const open = factory.open(V6_DATABASE)
      await new Promise((ok, fail) => { open.onsuccess = ok; open.onerror = fail })
      const db = open.result
      const tx = db.transaction(part, 'readwrite')
      const flowVariants = { activeId: 'bad', variants }
      tx.objectStore(part).put(part === 'draft'
        ? { part: 'slots', present: true, flowVariants }
        : { id: source.id, parentId: 'folder', entry: { ...source, slots: undefined, flowVariants }, revision: 4 })
      await new Promise((ok, fail) => { tx.oncomplete = ok; tx.onabort = fail })
      db.close()
      const storage = createCalculatorStorage({ factory })
      const opts = { factory, storage, presetSkills: presets, presetGroups: [] }
      await assert.rejects(previewV6Upgrade({ ...opts, chooseFlow() { throw new DOMException('取消', 'AbortError') } }), /取消/)
      assert.equal((await storage.readFullSnapshot()).schemeList.length, 0)
      await (await previewV6Upgrade({ ...opts, chooseFlow: () => 'two' })).commit()
      storage.close()
      const reopened = createCalculatorStorage({ factory })
      const snapshot = await reopened.readFullSnapshot()
      const result = part === 'draft' ? snapshot.draft : Object.values(snapshot.store.schemes)[0]
      assert.equal(result.flowVariants.activeId, 'two')
      assert.equal(result.flowVariants.variants[3].kind, 'isolated')
      reopened.close()
    }
  },
  async revision() {
    for (const merge of [true,false]) {
      const factory = new IDBFactory()
      await oldDatabase(factory, false, false, null)
      const storage = createCalculatorStorage({ factory })
      if (merge) await seedCalculatorStorage(storage, { data: { store: {}, draft: { ...base, slots: [], savedAt: 2, loadedSchemeId: '' } } })
      const preview = await previewV6Upgrade({ factory, storage, presetSkills: presets, presetGroups: [] })
      assert.match(preview.notices.join(' '), /修订/)
      await preview.commit()
      assert.equal((await storage.readFullSnapshot()).draft?.savedAt, merge ? 2 : undefined)
      storage.close()
    }
  },
  async quarantine() {
    const storage = createCalculatorStorage({ factory: new IDBFactory() })
    for (const x of [1,2,2]) {
      const factory = new IDBFactory()
      await oldDatabase(factory, false, false, 4, x)
      await (await previewV6Upgrade({ factory, storage, presetSkills: presets, presetGroups: [] })).commit()
    }
    const records = await Promise.all((await storage.readCatalogSnapshot()).quarantinedSchemes.map(q => storage.readQuarantineRecord(q.id)))
    assert.deepEqual(records.map(q => q.raw.x).sort(), [1,2])
    storage.close()
  },
}
const failures = []
for (const [name, run] of Object.entries(checks)) {
  try { await run() } catch (error) { failures.push(name + ': ' + error) }
}
assert.deepEqual(failures, [])
console.log('v6 upgrade passed')
