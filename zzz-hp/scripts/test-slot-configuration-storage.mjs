import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { createEmptyExternalPanel } from '../src/types/calculatorPanel.ts'
import { CALCULATOR_STORAGE_SCHEMA, createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { checkCalculatorStorage, readOriginalStores, UPGRADE_DATABASES, V6_DATABASE, V7_DATABASE, V8_DATABASE } from '../src/utils/calculatorStorageMigration.ts'
import { originalForDownload, previewBrowserUpgrade, readUpgradeHistory, upgradeFile } from '../src/utils/calculatorV6Upgrade.ts'
import { importDamageCalcHistoryIntoStorage, previewSchemeImport, useSharedSchemeIntoStorage, exportDamageCalcHistoryFromStorage, exportQuarantinedScheme } from '../src/utils/damageCalcHistory.ts'
import { businessContent, resolveDraftWriteMode } from '../src/utils/draftWriteMode.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { diagnosticFlowOptions, diagnosticSchemes } from './_diagnosticScheme.mjs'
import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'

const current = CALCULATOR_STORAGE_SCHEMA.databaseName
const panels = {
  active: 'imported', importedPanel: { ...createEmptyExternalPanel(), atk: 2500, critRate: 60 }, importedConvertBaked: { critRate: 12 },
  affixDerivedPanel: { ...createEmptyExternalPanel(), atk: 2200 }, affixCounts: { critRate: 12 }, provenance: { importedAt: 10 },
}
const levels = { basic: 9, assist: 11 }
const ancient = {
  id: 'a', name: '甲', folder: '', order: 0, savedAt: 2, slots: [{ flow: [] }], customSkills: [],
  teamSlots: [{ agentId: 'A', rank: 3 }, {}, { agentId: 'B' }],
  slotPanels: { A: panels, LEFT: { importedPanel: { atk: 1999 }, active: 'imported' } },
  panelState: { skillTalentLevelsByAgent: { A: levels, LEFT: { basic: 9 } } },
}
const duplicate = [{agentId: 'A'}, {}, {agentId: 'A'}]
const conflict = { ...ancient, id: 'b', name: '乙', teamSlots: duplicate }
const packet = (version, rows) => ({
  version, type:'zzz-hp-schemes', exportedAt: 1, dirs:{}, currentId:null,
  schemes:Object.fromEntries(rows.map(entry => ['s:/' + entry.name, { ...entry, id: 's:/' + entry.name }])),
})
const options = () => {
  const factory = new IDBFactory()
  return { factory, storage: createCalculatorStorage({ factory }), presetSkills: [] }
}
async function database(factory, name, onCreate, change) {
  const open = factory.open(name, 1)
  open.onupgradeneeded = () => onCreate(open.result)
  await new Promise((resolve, reject) => { open.onsuccess = resolve; open.onerror = reject })
  const db = open.result
  try {
    if (change) {
      const tx = db.transaction([...db.objectStoreNames], 'readwrite')
      change(tx)
      await new Promise((resolve,reject) => { tx.oncomplete = resolve; tx.onabort = reject })
    }
  } finally { db.close() }
}
const mutate = (factory, name, change) => database(factory, name, () => assert.fail(name), change)
const raw = (factory, name = current) => readOriginalStores(factory, undefined, name)
async function oldDB(factory, { rows = [ancient], draft = false, receipt, version = 8 } = {}) {
  await database(factory, UPGRADE_DATABASES[version], db => {
    const put = (name, keyPath, ...rows) => {
      const store = db.createObjectStore(name, { keyPath })
      for (const record of rows) store.add(record)
    }
    put('directories', 'id', { id: 'root', parentId: null, name: '' })
    put('schemes', 'id', ...rows.map(entry => ({ id:entry.id, entry, parentId:'root', revision:1 })))
    put('schemeList', 'id', ...rows.map(({ id }) => ({ id, parentId:'root' })))
    put('meta', 'key', {key:'schemePackVersion', value:version}, {key:'currentSchemeId', value:rows[0]?.id ?? null},
      ...(receipt ? [receipt] : []))
    put('schemeQuarantine', 'id')
    put('schemeQuarantineList', 'id')
    put('draft', 'part', {part:'meta', revision:1}, ...(draft ? [{part:'body', body:{...ancient}}] : []))
    if (version < 8) {
      put('customGroups', 'id')
      put('customSkills', 'id')
    }
  })
}

const file = packet(8, [ancient, conflict])
const {converted, history} = await upgradeFile(file, [])
const fresh = converted.schemes['s:/甲']
assert.equal(converted.version, 9)
assert.deepEqual(diagnosticSchemes(converted),[fresh])
assert.throws(()=>diagnosticSchemes(packet(9,[fresh,{...fresh,name:'乙',teamSlots:duplicate}])),/乙.*A.*1、3/)
assert.throws(()=>diagnosticSchemes(packet(9,[ancient])),/旧版角色面板/)
assert.deepEqual(fresh.teamSlots[0], { ...ancient.teamSlots[0], panelSources: panels, skillTalentLevels: levels })
// 诊断要在解析事件前传入槽位等级，事件写入倍率后再传给面板已经太晚。
const basic = {
  id: 'basic', agentId: 'A', source: 'custom', damageType: 'normal', skillTypes: ['basic'],
  multiplierMode: 'growth', multiplierTalentLevelKey: 'basic', damagePercentage: 10000, damagePercentageGrowth: 1000,
}
const flowOptions = diagnosticFlowOptions([{
  flow: [{ id: 'hit', ownerAgentId: 'A', skillId: basic.id, skillSource: basic.source, count: 1, staggerPhase: 'normal', critMode: 'expected' }],
}], fresh.teamSlots, new Map([[basic.id, basic]]))
const [hit] = resolveFlow(flowOptions).hits
assert.deepEqual([hit.skillTalentLevel, hit.effectiveBaseMult], [9, 180])
assert.equal(JSON.stringify(converted).includes('LEFT'), false)
assert.deepEqual(JSON.parse(history).original, file)
assert.match(JSON.parse(history).rejected[0].reason, /角色 A .*1、3/)
await assert.rejects(() => upgradeFile(packet(8,[conflict]), []), /没有可用方案.*乙.*1、3/)
const badMultiplier = { ...ancient, id: 'c', name: '坏倍率', customSkills: [{
  id: 'bad-skill', name: '损坏', agentId: 'A', source: 'custom', damageType: 'normal', multiplierMode: 'invalid', baseMult: 250,
}] }
for (const rows of [[badMultiplier,ancient], [ancient,badMultiplier]]) {
  const mixed = packet(8, rows)
  mixed.currentId = 's:/坏倍率'
  const before = structuredClone(mixed)
  const result = await upgradeFile(mixed, [])
  assert.deepEqual(Object.keys(result.converted.schemes), ['s:/甲'])
  assert.deepEqual(result.converted.schemes['s:/甲'], fresh)
  assert.equal(result.converted.currentId, null)
  const archive = JSON.parse(result.history)
  assert.deepEqual(archive.original, before)
  assert.deepEqual(archive.rejected[0].entry, before.schemes['s:/坏倍率'])
  assert.match(archive.rejected[0].reason, /bad-skill.*倍率模式无效/)
  assert.match(result.notices.join(' '), /坏倍率.*bad-skill.*倍率模式无效/)
  assert.deepEqual(mixed, before)
}
await assert.rejects(upgradeFile(packet(8,[badMultiplier]), []), /没有可用方案.*坏倍率.*bad-skill.*倍率模式无效/)
for (const source of ['importedPanel','affixDerivedPanel']) {
  const invalid = structuredClone(ancient)
  invalid.slotPanels.A[source] = {hp:2250}
  await assert.rejects(() => upgradeFile(packet(8,[invalid]), []), /槽位 1.*缺少.*攻击力/)
}
const changed = structuredClone(fresh)
changed.teamSlots[0].panelSources.provenance.importedAt++
changed.activeSlot = 2
assert.equal(businessContent(changed), businessContent(fresh))
changed.teamSlots[0].skillTalentLevels.basic++
assert.notEqual(businessContent(changed), businessContent(fresh))
assert.equal(resolveDraftWriteMode(changed,fresh), 'body-only')
assert.equal(resolveDraftWriteMode({...fresh, slots:[]}, fresh), 'slots-only')

{
  const opts = options()
  const {factory, storage} = opts
  await oldDB(factory, {rows:[badMultiplier]})
  await seedCalculatorStorage(storage, {data:{store:{},draft:changed}})
  const before = await raw(factory)
  const original = await raw(factory,V8_DATABASE)
  await assert.rejects(previewBrowserUpgrade(opts), /没有可用方案，原库保留.*bad-skill.*倍率模式无效/)
  assert.deepEqual(await raw(factory), before)
  assert.deepEqual(await raw(factory,V8_DATABASE), original)
  storage.close()
}

for (const merge of [false, true]) {
  const opts = options()
  const {factory, storage} = opts
  await oldDB(factory, { rows:[ancient,conflict,badMultiplier] })
  const original = await raw(factory,V8_DATABASE)
  if (merge) await seedCalculatorStorage(storage, { data: {store:{},draft:changed} })
  const preview = await previewBrowserUpgrade(opts)
  assert.equal(preview.merge, merge)
  assert.equal(preview.count, 1)
  assert.match(preview.notices.join(' '), /乙.*重复.*1、3/)
  assert.match(preview.notices.join(' '), /坏倍率.*bad-skill.*倍率模式无效/)
  const {rejected} = JSON.parse(preview.history)
  assert.equal(rejected.length, 2)
  assert.equal(rejected[0].entry.slotPanels.A.importedPanel.atk, 2500)
  assert.deepEqual(rejected[1].entry.customSkills, badMultiplier.customSkills)
  const before = await raw(factory)
  const add = IDBObjectStore.prototype.add
  try {
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'meta' && args[0].key === 'upgrade-v8') throw new DOMException('注入配额不足', 'QuotaExceededError')
      return add.apply(this,args)
    }
    await assert.rejects(preview.commit)
  } finally { IDBObjectStore.prototype.add = add }
  assert.deepEqual(await raw(factory), before)
  await preview.commit()
  const after = await raw(factory)
  await assert.rejects(preview.commit)
  await assert.rejects(() => previewBrowserUpgrade(opts), /已执行/)
  assert.deepEqual(await raw(factory),after)
  assert.deepEqual(await raw(factory,V8_DATABASE),original)
  storage.close()
  const reopened = createCalculatorStorage({factory})
  assert.equal(await originalForDownload(8,reopened,factory), preview.backup)
  const snapshot = await reopened.readFullSnapshot()
  assert.deepEqual(Object.values(snapshot.store.schemes).map(row=>row.name), ['甲'])
  const [entry] = Object.values(snapshot.store.schemes)
  assert.deepEqual(entry.teamSlots, fresh.teamSlots)
  assert.equal(snapshot.currentSchemeId, merge ? null : entry.id)
  assert.equal(snapshot.draft?.teamSlots[0].skillTalentLevels.basic, merge ? 10 : undefined)
  assert.equal(snapshot.schemeList[0].teamSlots[0].panelSources, undefined)
  reopened.close()
}

// 旧浏览器可以打开具名库，但不能列出所有库。缺少 v8 与无法读取 v8 不能混为一谈。
for (const version of [6, 7]) {
  const { factory, storage } = options()
  const row = { id: 'a', name: '甲', savedAt: 1, slots: [{ flow: [] }], teamSlots: [{ agentId: 'A' }], panelState: {} }
  await oldDB(factory, { version, rows: [row] })
  const backup = await originalForDownload(version, storage, factory)
  const list = factory.databases.bind(factory)
  factory.databases = undefined
  const opts = { factory, storage, version, presetSkills: [] }
  const { notice } = await checkCalculatorStorage(opts)
  assert.match(notice, /无法自动检测.*方案库.*更多/)
  assert.doesNotMatch(notice, /TypeError/)
  assert.equal(await originalForDownload(version, storage, factory), backup)
  const preview = await previewBrowserUpgrade(opts)
  assert.equal(preview.count, 1)
  assert.equal(preview.backup, backup)
  assert.equal((await list()).some(db => db.name === V8_DATABASE), false)
  if (version === 6) {
    await preview.commit()
    storage.close()
    const reopened = createCalculatorStorage({ factory })
    assert.equal(await originalForDownload(version, reopened, factory), backup)
    assert.equal((await list()).some(db => db.name === V8_DATABASE), false)
    reopened.close()
  } else {
    await oldDB(factory, { receipt: { key: 'upgrade-v7', backup: '首次备份', history: '首次记录' } })
    await assert.rejects(preview.commit, /已执行/)
    assert.equal(await originalForDownload(7, storage, factory), '首次备份')
    assert.equal(await readUpgradeHistory(7, storage, factory), '首次记录')
    assert.equal(await storage.hasUpgradeArchive(7), false)
    await mutate(factory, V8_DATABASE, tx => tx.objectStore('meta').put({ key: 'schemePackVersion', value: 99 }))
    await assert.rejects(originalForDownload(7, storage, factory), /无法核对 v8/)
    storage.close()
  }
}

{
  const { storage } = options()
  const error = new DOMException('读取旧库中断', 'AbortError')
  const factory = { open(name) {
    assert.equal(name, V8_DATABASE)
    const request = { error }
    queueMicrotask(() => request.onerror())
    return request
  } }
  await assert.rejects(originalForDownload(7, storage, factory), cause => cause === error)
  storage.close()
}

{
  const opts = options()
  const {factory, storage} = opts
  await oldDB(factory, {version:7, rows:[]})
  const backup = await originalForDownload(7,storage,factory)
  const receipt = {key:'upgrade-v7', backup, history:'{"previous":7}'}
  await oldDB(factory,{receipt})
  await mutate(factory,V7_DATABASE,tx => tx.objectStore('meta').put({key:'storeRevision',value:3}))
  for (const after of [false,true]) {
    if (after) await (await previewBrowserUpgrade(opts)).commit()
    assert.equal(await originalForDownload(7,storage,factory),backup)
    assert.equal(await readUpgradeHistory(7,storage,factory),receipt.history)
    assert.doesNotMatch((await checkCalculatorStorage({...opts,getLegacyItem:()=>null})).notice,/检测到 v7/)
    await assert.rejects(() => previewBrowserUpgrade({...opts,version:7}),/已执行/)
  }
  assert.deepEqual(await storage.readUpgradeArchive(7), receipt)
  storage.close()
}

{
  const { factory, storage } = options()
  const check = () => checkCalculatorStorage({ factory, storage, getLegacyItem: () => null })
  assert.equal((await check()).notice, '')
  await database(factory, V6_DATABASE, () => {})
  await oldDB(factory, { version: 7, rows: [] })
  await oldDB(factory, { receipt: { key: 'upgrade-v7', backup: 'original', history: 'history' } })
  const before = await raw(factory, V8_DATABASE)
  const reads = []
  const { get, getAll, getAllKeys } = IDBObjectStore.prototype
  try {
    for (const [method, read] of Object.entries({ get, getAll, getAllKeys })) {
      IDBObjectStore.prototype[method] = function (...args) {
        if (this.transaction.db.name === V8_DATABASE) reads.push([this.name, method, ...args])
        return read.apply(this, args)
      }
    }
    const { notice } = await check()
    assert.match(notice, /检测到 v8/)
    assert.match(notice, /检测到 v6/)
    assert.doesNotMatch(notice, /检测到 v7|无法确认/)
    assert.deepEqual(reads, [['meta', 'get', 'schemePackVersion']])
  } finally { Object.assign(IDBObjectStore.prototype, { get, getAll, getAllKeys }) }
  assert.deepEqual(await raw(factory, V8_DATABASE), before)
  await mutate(factory, V8_DATABASE, tx => tx.objectStore('meta').put({ key: 'upgrade-v6', backup: null }))
  assert.doesNotMatch((await check()).notice, /检测到 v6/)
  await assert.rejects(originalForDownload(6, storage, factory), /升级记录损坏/)
  await mutate(factory, V8_DATABASE, tx => tx.objectStore('meta').put({ key: 'schemePackVersion', value: 99 }))
  assert.match((await check()).notice, /无法确认.*v8/)
  assert.equal((await check()).status, 'ready')
  storage.close()
}

for (const sample of ['draft', 'invalid', 'changed']) {
  const opts = options()
  await oldDB(opts.factory, { draft:sample==='draft', rows:sample==='invalid'?[conflict]:[ancient] })
  await opts.storage.readVersion()
  const before = await raw(opts.factory)
  if (sample === 'changed') {
    const preview = await previewBrowserUpgrade(opts)
    await mutate(opts.factory,V8_DATABASE,tx => tx.objectStore('meta').put({key:'storeRevision',value:2}))
    await assert.rejects(preview.commit,/原库已变化/)
  } else {
    await assert.rejects(() => previewBrowserUpgrade(opts), sample === 'draft' ? /草稿/ : /没有可用方案.*1、3/)
    assert.match(await originalForDownload(8,opts.storage,opts.factory),/slotPanels/)
  }
  assert.deepEqual(await raw(opts.factory),before)
  opts.storage.close()
}

async function populated() {
  const {factory, storage} = options()
  await seedCalculatorStorage(storage, { data: { store:{schemes:{key:fresh}}, loadedSchemeId:'key',
    draft:{ ...changed, loadedSchemeId:'key' } } })
  const exported = JSON.parse(await exportDamageCalcHistoryFromStorage({storage}))
  assert.equal(exported.version,9)
  assert.deepEqual(exported.schemes['s:/甲'].teamSlots,fresh.teamSlots)
  return {factory, storage}
}

{
  const {factory,storage} = await populated()
  const before = await raw(factory)
  const incomplete = structuredClone(fresh)
  incomplete.name = '残缺面板'
  incomplete.teamSlots[0].panelSources.importedPanel = {hp:2250}
  for (const mode of ['replace','merge']) {
    for (const op of [previewSchemeImport,importDamageCalcHistoryIntoStorage]) {
      const result = await op(JSON.stringify(packet(9,[fresh,incomplete])),{storage,mode})
      assert.match(result.errors.join(' '), /残缺面板.*槽位 1.*缺少.*攻击力/)
      storage.close()
      assert.deepEqual(await raw(factory), before)
    }
  }
  const [stored] = before.stores.schemes.values
  stored.entry.teamSlots = duplicate
  await mutate(factory,current, tx => tx.objectStore('schemes').put(stored))
  const damaged = await raw(factory)
  const json = JSON.stringify(packet(9,[fresh,{...fresh,name:'外部冲突',teamSlots:duplicate}]))
  for (const mode of ['replace','merge']) {
    for (const op of [previewSchemeImport,importDamageCalcHistoryIntoStorage]) {
      const result = await op(json,{storage,mode})
      assert.match(result.errors.join(' '), /外部冲突.*角色 A .*1、3/)
      assert.deepEqual(await raw(factory), damaged)
    }
  }
  await storage.readSchemeSnapshot()
  const [record] = (await raw(factory)).stores.schemeQuarantine.values
  assert.match(record.detail,/角色 A .*1、3/)
  assert.deepEqual(record.raw,{ id:stored.id, revision:stored.revision, entry:{...stored.entry,folder:''} })
  storage.close()
}

{
  const {factory,storage} = await populated()
  const [body] = (await raw(factory)).stores.draft.values.filter(row => row.part==='body')
  body.body.teamSlots = duplicate
  body.body.slotPanels = undefined
  await mutate(factory,current, tx => tx.objectStore('draft').put(body))
  const before = await raw(factory)
  const restored = await storage.readRestoreSnapshot()
  assert.match(restored.isolatedDraftReason,/角色 A .*1、3/)
  assert.equal(restored.draft, null)
  const after = await raw(factory)
  assert.deepEqual(after.stores.schemes,before.stores.schemes)
  assert.deepEqual(after.stores.schemeQuarantine.values[0].raw,['body','slots','meta'].map(part=>before.stores.draft.values.find(row=>row.part===part)))
  const isolated = after.stores.schemeQuarantine.values[0]
  storage.close()
  const downloaded = JSON.parse(await exportQuarantinedScheme(isolated.id,storage))
  assert.equal(downloaded.entries[0].raw[0].body.slotPanels,null)
  assert.ok(downloaded.undefinedPaths.some(path=>path.join('.')==='entries.0.raw.0.body.slotPanels'))
  for (const path of downloaded.undefinedPaths) {
    const parent = path.slice(0,-1).reduce((target,key)=>target[key],downloaded)
    parent[path.at(-1)] = undefined
  }
  assert.deepEqual(downloaded.entries[0],isolated)
  assert.deepEqual((await raw(factory)).stores.schemeQuarantine,after.stores.schemeQuarantine)
  storage.close()
}

for (const [version, sharedPresetId, upgraded] of [
  [8, 'schv8-0123456789abcdef', 'schv9-schv8-0123456789abcdef'],
  [8, 'scheme0', 'schv9-576df98740598ac35564987432ebff0b'],
  [7, 'scheme0', 'schv9-d13ff9849c4ce064407589a1271d9804'],
]) {
  const { storage } = options()
  const previous = { ...ancient, origin:'preset', sharedPresetId }
  if (version === 7) delete previous.customSkills
  const data = (await upgradeFile(packet(version,[previous]), [])).converted
  assert.equal(data.schemes['s:/甲'].sharedPresetId,upgraded)
  assert.equal(previous.sharedPresetId,sharedPresetId)
  const browser = options()
  await oldDB(browser.factory,{version, rows:[previous]})
  const before = await raw(browser.factory,version === 7 ? V7_DATABASE : V8_DATABASE)
  await (await previewBrowserUpgrade({...browser,version})).commit()
  browser.storage.close()
  const saved = await browser.storage.readFullSnapshot()
  assert.equal(Object.values(saved.store.schemes)[0].sharedPresetId,upgraded)
  assert.deepEqual(await raw(browser.factory,version === 7 ? V7_DATABASE : V8_DATABASE),before)
  browser.storage.close()
  const imported = await importDamageCalcHistoryIntoStorage(JSON.stringify(data),{storage,mode:'replace'})
  assert.deepEqual(imported.errors,[])
  const preset = {version:9, id:upgraded, name:'甲', folder:'', payload:fresh}
  const result = await useSharedSchemeIntoStorage(preset,{storage})
  assert.equal(result.reusedExisting,true)
  const second = await useSharedSchemeIntoStorage({...preset,payload:changed},{storage})
  assert.equal(second.reusedExisting,false)
  assert.equal((await storage.readSchemeList()).length,2)
  storage.close()
}

console.log('槽位配置升级、过滤冲突、备份与事务重开通过')
