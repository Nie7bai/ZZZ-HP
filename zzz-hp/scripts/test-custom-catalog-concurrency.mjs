import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'

// 旧存储桩：用于断言方案内编辑完全不读写 localStorage。
const legacyStore = new Map()
const legacyAccess = { get: 0, set: 0, remove: 0 }
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem(key) {
      legacyAccess.get += 1
      return legacyStore.get(key) ?? null
    },
    setItem: (key, value) => {
      legacyAccess.set += 1
      legacyStore.set(key, String(value))
    },
    removeItem: (key) => {
      legacyAccess.remove += 1
      legacyStore.delete(key)
    },
  },
})

// 默认存储从 globalThis.indexedDB 惰性取工厂，必须在任何读写前装好。
globalThis.indexedDB = new IDBFactory()

const { createPinia, setActivePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('../src/stores/calculatorBuffs.ts')
const {
  createCalculatorStorage,
  StorageVersionConflictError,
} = await import('../src/utils/calculatorStorage.ts')

function skillDoc(overrides = {}) {
  return {
    id: 'skill-a',
    source: 'custom',
    name: '自建招式A',
    agentId: 'agent-1',
    damageType: 'normal',
    skillTypes: ['basic'],
    baseMult: 250,
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: null,
    multiplierCorrectionPercent: 25,
    isPolarDisorder: false,
    settlementMult: 1.5,
    ...overrides,
  }
}

async function withPutObserver(run) {
  const records = []
  const originalPut = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function put(value, key) {
    const resolvedKey =
      key !== undefined
        ? key
        : value && typeof value === 'object'
          ? (value.id ?? value.key ?? value.path ?? null)
          : null
    records.push({ store: this.name, key: resolvedKey })
    return originalPut.call(this, value, key)
  }
  try {
    await run(records)
  } finally {
    IDBObjectStore.prototype.put = originalPut
  }
  return records
}

async function withPutFault(storeName, run) {
  const originalPut = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function put(value, key) {
    if (this.name === storeName) throw new Error(`injected fault on ${storeName}`)
    return originalPut.call(this, value, key)
  }
  try {
    return await run()
  } finally {
    IDBObjectStore.prototype.put = originalPut
  }
}


const factory = new IDBFactory()
const open = () => createCalculatorStorage({ factory, databaseName: 'local-skills-concurrency' })
const a = open()
const b = open()
const editor = () => {
  setActivePinia(createPinia())
  return useCalculatorBuffStore()
}
const first = editor()
const second = editor()
const legacyBaseline = { ...legacyAccess }

console.log('[1] 两页编辑独立，编辑动作本身不持久化')
const writes = await withPutObserver(() => {
  const original = first.upsertCustomSkillDoc(skillDoc(), 'create')
  assert.throws(() => first.upsertCustomSkillDoc(skillDoc(), 'create'), /已存在/)
  second.replaceWorkingSkills([original])
  first.upsertCustomSkillDoc({ ...original, name: '改名' })
  assert.equal(first.findSkill('skill-a').baseMult, 250)
  assert.equal(first.findSkill('skill-a').name, '改名')
  assert.equal(second.findSkill('skill-a').name, '自建招式A')
  assert.throws(() => first.upsertCustomSkillDoc(skillDoc({ ownerGroupId: 'g1' })), /私有|本方案/)
  first.removeCustomSkillDoc('skill-a')
  assert.equal(first.findSkill('skill-a'), null)
  assert.equal(second.findSkill('skill-a').name, '自建招式A')
})
assert.deepEqual(writes, [])
for (const key of ['upsertCustomSkillGroupDoc', 'removeCustomSkillGroupDoc',
  'upsertCustomSkillWithGroupMembership', 'removeCustomSkillWithGroupMembership']) assert.equal(first[key], undefined)

console.log('[2] 两个方案同号异义，交错保存互不覆盖')
function scheme(name, baseMult) {
  return {
    id: '', name, folder: '', order: 0, savedAt: 1, teamSlots: [], activeSlot: 0,
    selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel',
    panelState: {}, slots: [{ flow: [] }], customSkills: [skillDoc({ baseMult }), skillDoc({ id: 'skill-b' })],
  }
}
const idA = (await a.createSchemeV4({ entry: scheme('甲', 300) })).entry.id
const idB = (await b.createSchemeV4({ entry: scheme('乙', 900) })).entry.id
const readA = await a.readScheme(idA)
const readB = await b.readScheme(idB)
first.replaceWorkingSkills(readA.entry.customSkills)
second.replaceWorkingSkills(readB.entry.customSkills)
assert.equal(first.findSkill('skill-a').baseMult, 300)
assert.equal(second.findSkill('skill-a').baseMult, 900)
first.upsertCustomSkillDoc({ ...first.findSkill('skill-a'), name: '甲的新名称' })
second.removeCustomSkillDoc('skill-a')
const definitions = store => JSON.parse(JSON.stringify(store.customSkills))
function save(storage, read, store) {
  return storage.overwriteSchemeV4({
    schemeId: read.entry.id, expectedSchemeRevision: read.revision,
    entry: { ...read.entry, customSkills: definitions(store) },
  })
}
await save(a, readA, first)
await save(b, readB, second)
a.close()
b.close()
assert.equal((await a.readScheme(idA)).entry.customSkills[0].name, '甲的新名称')
assert.deepEqual((await b.readScheme(idB)).entry.customSkills.map(skill => skill.id), ['skill-b'])

console.log('[3] 同份方案两页删除不同招式，过期覆盖被拒，未保存编辑仍在')
const baselineA = await a.readScheme(idA)
const baselineB = await b.readScheme(idA)
assert.deepEqual(baselineA, baselineB)
first.replaceWorkingSkills(baselineA.entry.customSkills)
second.replaceWorkingSkills(baselineB.entry.customSkills)
first.removeCustomSkillDoc('skill-a')
second.removeCustomSkillDoc('skill-b')
await save(a, baselineA, first)
await assert.rejects(save(b, baselineB, second), StorageVersionConflictError)
assert.deepEqual(definitions(second).map(skill => skill.id), ['skill-a'])
b.close()
const persisted = await b.readScheme(idA)
assert.equal(persisted.revision, baselineA.revision + 1)
assert.deepEqual(persisted.entry.customSkills.map(skill => skill.id), ['skill-b'])

console.log('[4] 只编辑定义也推进草稿版本，另页抢写失败，正文和草稿写入故障一起回滚')
const { id, name: _name, folder: _folder, order: _order, ...body } = persisted.entry
const draft = { ...body, loadedSchemeId: id, loadedSchemeRevision: persisted.revision }
await a.saveWorkingDraftV4({ draft, expectedDraftRevision: 0 })
const draftA = await a.readWorkingDraft()
const draftB = await b.readWorkingDraft()
assert.deepEqual(draftA, draftB)
const changed = { ...draftA.draft, customSkills: [skillDoc({ id: 'skill-b', name: '草稿改名' })] }
await a.saveWorkingDraftV4({ draft: changed, expectedDraftRevision: draftA.revision, writeMode: 'body-only' })
await assert.rejects(b.saveWorkingDraftV4({
  draft: { ...draftB.draft, customSkills: [] }, expectedDraftRevision: draftB.revision,
}), error => error instanceof StorageVersionConflictError && error.conflicts.some(item => item.scope === 'draft'))
b.close()
const latest = await b.readWorkingDraft()
assert.equal(latest.revision, draftA.revision + 1)
assert.equal(latest.draft.customSkills[0].name, '草稿改名')
assert.deepEqual(latest.draft.slots, draftA.draft.slots)
const beforeFault = await a.readFullSnapshot()
const overwrite = () => a.overwriteSchemeV4({
  schemeId: id, expectedSchemeRevision: persisted.revision,
  entry: { ...persisted.entry, customSkills: [] },
  draft: { ...latest.draft, customSkills: [] }, expectedDraftRevision: latest.revision,
})
await assert.rejects(withPutFault('draft', overwrite), /injected/)
a.close()
assert.deepEqual(await a.readFullSnapshot(), beforeFault)
await overwrite()
a.close()
assert.deepEqual((await a.readScheme(id)).entry.customSkills, [])
assert.deepEqual((await a.readWorkingDraft()).draft.customSkills, [])
assert.deepEqual((await a.readScheme(idB)).entry.customSkills.map(skill => skill.id), ['skill-b'])
assert.deepEqual(legacyAccess, legacyBaseline)
a.close()
b.close()
console.log('方案内招式多页并发、冲突及回滚通过')
