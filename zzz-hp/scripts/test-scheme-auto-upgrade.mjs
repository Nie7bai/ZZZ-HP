import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { createCatalogSchemeV4 } from '../src/utils/damageCalcCatalog.ts'
import { CALCULATOR_LEGACY_STORAGE_KEYS, V6_DATABASE, checkCalculatorStorage } from '../src/utils/calculatorStorageMigration.ts'
import { autoUpgradeLegacySchemeLibrary } from '../src/utils/schemeAutoUpgrade.ts'

const presetSkills = [
  { id: 'preset-skill', source: 'preset', name: '预设招式', damageType: 'normal', skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 100 },
]
const presetAgents = [{ id: 'claret', profession: '锋御' }]
const customSkills = [{
  id: 'custom-old', name: '旧自建', agentId: 'claret', damageType: 'direct',
  skillTypes: ['basic'], source: 'custom', multiplierMode: 'fixed', baseMult: 120,
}]

const memory = new Map()
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => { memory.set(key, String(value)) },
  removeItem: (key) => { memory.delete(key) },
  clear: () => { memory.clear() },
}
const resetMarkers = () => memory.clear()

function legacyScheme() {
  return {
    id: 's:/旧目录/旧方案', name: '旧方案', folder: '/旧目录', order: 0, savedAt: 1,
    teamSlots: [{ agentId: 'claret', rank: 0, wengineId: 'none', wengineRefine: 1, twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel',
    panelState: { extraGains: [] },
    slots: [{
      prepared: [
        { id: 'p-1', skillId: 'preset-skill', skillSource: 'preset' },
        { id: 'p-2', skillId: 'custom-old', skillSource: 'custom' },
      ],
      flow: [
        { id: 'r-1', ownerAgentId: 'claret', preparedId: 'p-1', count: 1, staggerPhase: 'stagger', critMode: 'expected' },
        { id: 'r-2', ownerAgentId: 'claret', preparedId: 'p-2', count: 2, staggerPhase: 'stagger', critMode: 'expected' },
      ],
    }, { prepared: [], flow: [] }, { prepared: [], flow: [] }],
  }
}

// 1) 旧浏览器原件（旧 localStorage + 旧库键）自动转换导入
{
  resetMarkers()
  const factory = new IDBFactory()
  const storage = createCalculatorStorage({ factory, databaseName: 'auto-upgrade-legacy-' + Date.now() })
  const values = {
    [CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore]: JSON.stringify({
      version: 4,
      dirs: { '/旧目录': { createdAt: 1, order: 0 } },
      schemes: { 's:/旧目录/旧方案': legacyScheme() },
    }),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkills]: JSON.stringify(customSkills),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkillGroups]: '[]',
  }
  const options = {
    storage,
    factory,
    getLegacyItem: (key) => values[key] ?? null,
    readPresetSkills: async () => presetSkills,
    readPresetGroups: async () => [],
    readPresetAgents: async () => presetAgents,
  }
  let catalogReady = false
  let customRevision = 0
  storage.attachSkillCatalog(() => ({ ready: catalogReady, presetSkills, customRevision }))
  const checked = await checkCalculatorStorage({ ...options, readPresetSkills: async () => presetSkills })
  assert.equal(checked.status, 'ready')
  customRevision = (await storage.readCustomSkillsAndGroups()).customCatalogRevision
  catalogReady = true
  const result = await autoUpgradeLegacySchemeLibrary(options)
  assert.equal(result?.upgraded, true, result?.message)
  assert.match(result.message, /已自动转换旧版方案库并导入/)
  const snapshot = await storage.readFullSnapshot()
  const entries = Object.values(snapshot.store.schemes)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].name, '旧方案')
  assert.deepEqual(snapshot.customSkills.map((skill) => skill.damageType), ['sharpen'])
  assert.deepEqual(values[CALCULATOR_LEGACY_STORAGE_KEYS.customSkills], JSON.stringify(customSkills))
  assert.equal(await autoUpgradeLegacySchemeLibrary(options), null)
  storage.close()
}

// 2) v6 浏览器方案库自动升级
{
  resetMarkers()
  const factory = new IDBFactory()
  const storage = createCalculatorStorage({ factory, databaseName: 'auto-upgrade-v6-' + Date.now() })
  const source = {
    id: 'old', name: 'v6 旧方案', folder: '', order: 0, savedAt: 1,
    teamSlots: [{ agentId: 'claret', rank: 0, wengineId: 'none', wengineRefine: 1, twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel', panelState: {},
    slots: [{
      prepared: [{ id: 'p', skillId: 'preset-skill', skillSource: 'preset' }],
      flow: [{ id: 'r', preparedId: 'p', count: 1 }],
    }],
  }
  const open = factory.open(V6_DATABASE, 1)
  open.onupgradeneeded = () => {
    const db = open.result
    const save = (name, keyPath, ...rows) => {
      const store = db.createObjectStore(name, { keyPath })
      for (const row of rows) store.add(row)
    }
    save('directories', 'id', { id: 'root', parentId: null, name: '' })
    save('schemes', 'id', { id: 'old', parentId: 'root', entry: source, revision: 1 })
    save('schemeList', 'id', { id: 'old', parentId: 'root' })
    save('customSkills', 'id')
    save('customGroups', 'id')
    save('schemeQuarantine', 'id')
    save('schemeQuarantineList', 'id')
    save('draft', 'part')
    save('meta', 'key', { key: 'schemePackVersion', value: 6 })
  }
  await new Promise((resolve, reject) => {
    open.onsuccess = resolve
    open.onerror = () => reject(open.error)
  })
  open.result.close()

  const result = await autoUpgradeLegacySchemeLibrary({
    storage,
    factory,
    readPresetSkills: async () => presetSkills,
    readPresetGroups: async () => [],
    readPresetAgents: async () => presetAgents,
  })
  assert.equal(result?.upgraded, true, result?.message)
  assert.match(result.message, /已自动升级 v6 方案库/)
  const snapshot = await storage.readFullSnapshot()
  const entries = Object.values(snapshot.store.schemes)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].name, 'v6 旧方案')
  assert.ok((await factory.databases()).some((db) => db.name === V6_DATABASE), '原 v6 库应保留')
  assert.equal(await autoUpgradeLegacySchemeLibrary({
    storage, factory,
    readPresetSkills: async () => presetSkills,
    readPresetGroups: async () => [],
    readPresetAgents: async () => presetAgents,
  }), null)
  storage.close()
}

// 3) 新库已有方案时仍按合并方式自动导入，已有方案保留，且只自动处理一次
{
  resetMarkers()
  const factory = new IDBFactory()
  const storage = createCalculatorStorage({ factory, databaseName: 'auto-upgrade-nonfresh-' + Date.now() })
  const existing = {
    id: 's:/已有方案', name: '已有方案', folder: '', order: 0, savedAt: 1,
    teamSlots: [{ agentId: 'claret', rank: 0, wengineId: 'none', wengineRefine: 1, twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel', panelState: {},
    preparation: [[]], slots: [{ flow: [] }],
  }
  await createCatalogSchemeV4({ storage, entry: existing })
  const values = {
    [CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore]: JSON.stringify({
      version: 4, dirs: {}, schemes: { 's:/旧方案': legacyScheme() },
    }),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkills]: JSON.stringify(customSkills),
  }
  const result = await autoUpgradeLegacySchemeLibrary({
    storage,
    factory,
    getLegacyItem: (key) => values[key] ?? null,
    readPresetSkills: async () => presetSkills,
    readPresetGroups: async () => [],
    readPresetAgents: async () => presetAgents,
  })
  assert.equal(result?.upgraded, true, result?.message)
  const names = Object.values((await storage.readFullSnapshot()).store.schemes).map((entry) => entry.name).sort()
  assert.deepEqual(names, ['已有方案', '旧方案'])
  assert.equal(await autoUpgradeLegacySchemeLibrary({
    storage,
    factory,
    getLegacyItem: (key) => values[key] ?? null,
    readPresetSkills: async () => presetSkills,
    readPresetGroups: async () => [],
    readPresetAgents: async () => presetAgents,
  }), null)
  storage.close()
}

// 4) 新库只有自动保存的草稿时仍自动合并，草稿保留
{
  resetMarkers()
  const factory = new IDBFactory()
  const storage = createCalculatorStorage({ factory, databaseName: 'auto-upgrade-draft-' + Date.now() })
  const draft = { savedAt: 9, teamSlots: [], activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel', panelState: {}, slots: [] }
  await storage.saveWorkingDraftV4({ draft, expectedDraftRevision: 0 })
  const values = {
    [CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore]: JSON.stringify({
      version: 4, dirs: {}, schemes: { 's:/旧目录/旧方案': legacyScheme() },
    }),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkills]: JSON.stringify(customSkills),
  }
  const result = await autoUpgradeLegacySchemeLibrary({
    storage,
    factory,
    getLegacyItem: (key) => values[key] ?? null,
    readPresetSkills: async () => presetSkills,
    readPresetGroups: async () => [],
    readPresetAgents: async () => presetAgents,
  })
  assert.equal(result?.upgraded, true, result?.message)
  const snapshot = await storage.readFullSnapshot()
  assert.equal(snapshot.draft?.savedAt, 9)
  assert.equal(Object.keys(snapshot.store.schemes).length, 1)
  storage.close()
}

// 5) v6 自动升级后，未转换的更早旧版原件不能标记为已迁移
{
  resetMarkers()
  const factory = new IDBFactory()
  const storage = createCalculatorStorage({ factory, databaseName: 'auto-upgrade-v6-legacy-' + Date.now() })
  const source = {
    id: 'old', name: 'v6 旧方案', folder: '', order: 0, savedAt: 1,
    teamSlots: [{ agentId: 'claret', rank: 0, wengineId: 'none', wengineRefine: 1, twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel', panelState: {},
    slots: [{
      prepared: [{ id: 'p', skillId: 'preset-skill', skillSource: 'preset' }],
      flow: [{ id: 'r', preparedId: 'p', count: 1 }],
    }],
  }
  const open = factory.open(V6_DATABASE, 1)
  open.onupgradeneeded = () => {
    const db = open.result
    const save = (name, keyPath, ...rows) => {
      const store = db.createObjectStore(name, { keyPath })
      for (const row of rows) store.add(row)
    }
    save('directories', 'id', { id: 'root', parentId: null, name: '' })
    save('schemes', 'id', { id: 'old', parentId: 'root', entry: source, revision: 1 })
    save('schemeList', 'id', { id: 'old', parentId: 'root' })
    save('customSkills', 'id')
    save('customGroups', 'id')
    save('schemeQuarantine', 'id')
    save('schemeQuarantineList', 'id')
    save('draft', 'part')
    save('meta', 'key', { key: 'schemePackVersion', value: 6 })
  }
  await new Promise((resolve, reject) => {
    open.onsuccess = resolve
    open.onerror = () => reject(open.error)
  })
  open.result.close()

  const values = {
    [CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore]: JSON.stringify({
      version: 4, dirs: { '/旧目录': { createdAt: 1, order: 0 } },
      schemes: { 's:/旧目录/旧方案': legacyScheme() },
    }),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkills]: JSON.stringify(customSkills),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkillGroups]: '[]',
  }
  const options = {
    storage,
    factory,
    getLegacyItem: (key) => values[key] ?? null,
    readPresetSkills: async () => presetSkills,
    readPresetGroups: async () => [],
    readPresetAgents: async () => presetAgents,
  }
  const result = await autoUpgradeLegacySchemeLibrary(options)
  assert.equal(result?.upgraded, false, result?.message)
  assert.match(result.message, /已自动升级 v6 方案库/)
  assert.match(result.message, /旧版原件未转换/)
  const snapshot = await storage.readFullSnapshot()
  assert.equal(Object.keys(snapshot.store.schemes).length, 1, '只导入 v6 方案，不自动合并更早原件')

  let catalogReady = false
  let customRevision = 0
  storage.attachSkillCatalog(() => ({ ready: catalogReady, presetSkills, customRevision }))
  customRevision = (await storage.readCustomSkillsAndGroups()).customCatalogRevision
  catalogReady = true
  const checked = await checkCalculatorStorage({ ...options, readPresetSkills: async () => presetSkills })
  assert.match(checked.notice, /旧档.*不兼容/)
  assert.equal(checked.dismissible, false)
  assert.ok(!checked.notice.includes('已转换迁移'), checked.notice)
  storage.close()
}

// 6) 旧版转换有方案被跳过时，不自动导入也不标记完成
{
  resetMarkers()
  const factory = new IDBFactory()
  const storage = createCalculatorStorage({ factory, databaseName: 'auto-upgrade-skipped-' + Date.now() })
  const badScheme = {
    ...legacyScheme(),
    id: 's:/旧目录/坏方案', name: '坏方案',
    slots: [{
      prepared: [{ id: 'p-bad', skillGroupId: 'missing-group', skillSource: 'preset' }],
      flow: [{ id: 'r-bad', ownerAgentId: 'claret', preparedId: 'p-bad', count: 1 }],
    }, { prepared: [], flow: [] }, { prepared: [], flow: [] }],
  }
  const values = {
    [CALCULATOR_LEGACY_STORAGE_KEYS.schemeStore]: JSON.stringify({
      version: 4, dirs: { '/旧目录': { createdAt: 1, order: 0 } },
      schemes: { 's:/旧目录/旧方案': legacyScheme(), 's:/旧目录/坏方案': badScheme },
    }),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkills]: JSON.stringify(customSkills),
    [CALCULATOR_LEGACY_STORAGE_KEYS.customSkillGroups]: '[]',
  }
  const options = {
    storage,
    factory,
    getLegacyItem: (key) => values[key] ?? null,
    readPresetSkills: async () => presetSkills,
    readPresetGroups: async () => [],
    readPresetAgents: async () => presetAgents,
  }
  const result = await autoUpgradeLegacySchemeLibrary(options)
  assert.equal(result?.upgraded, false, result?.message)
  assert.match(result.message, /已跳过/)
  assert.match(result.message, /坏方案/)
  assert.equal(Object.keys((await storage.readFullSnapshot()).store.schemes).length, 0, '有跳过时不导入部分结果')
  storage.close()
}

console.log('方案库自动升级测试通过')
