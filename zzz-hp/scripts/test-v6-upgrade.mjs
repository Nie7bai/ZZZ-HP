import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { convertV6File, previewBrowserUpgrade, exportV6Original, readUpgradeHistory, originalForDownload, upgradeFile } from '../src/utils/calculatorV6Upgrade.ts'
import { V7_DATABASE, V6_DATABASE, clearConfirmedLegacyArchive } from '../src/utils/calculatorStorageMigration.ts'
import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'
import { eventParticipants } from '@shared/skillFlowArchive.js'
import { convertV6Entry } from '@shared/schemeV6Conversion.js'

const previewV6Upgrade = options => previewBrowserUpgrade({ ...options, version:6 })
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
async function oldDatabase(factory, clear = false, custom = false, revision = 4, x = 1, version = 6) {
  const open = factory.open(version === 7 ? V7_DATABASE : V6_DATABASE, 1)
  const current = version === 7 ? { ...source, preparation:[[]], slots:[{ flow:[
    { id:'r', skillId: personal.id, skillSource:'custom', count:1, ownerAgentId:'alice' },
  ] }] } : source
  open.onupgradeneeded = () => {
    const db = open.result
    const save = (name, keyPath, ...rows) => {
      const store = db.createObjectStore(name, { keyPath })
      for (const entry of rows) store.add(entry)
    }
    save('directories', 'id', { id: 'root', parentId: null, name: '' },
      { id: 'folder', parentId: 'root', name: 'old', createdAt: 1, order: 0 })
    save('schemes', 'id', { id: source.id, parentId: 'folder', entry: current, revision: 4 },
      ...(version === 7 ? [{id:'second', parentId:'folder', entry:{...current,id:'second',name:'second',slots:[{flow:[]}]},revision:1}] : []))
    save('schemeList', 'id', { id: source.id, parentId: 'folder' },
      ...(version === 7 ? [{id:'second',parentId:'folder'}] : []))
    save('meta', 'key', { key: 'schemePackVersion', value: version }, { key: 'currentSchemeId', value: source.id })
    save('customSkills', 'id', ...(version === 7 ? [personal, { ...personal, id:'unassigned' }] : custom ? [personal] : []))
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
  const options = { factory, storage, presetSkills: presets }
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
      if (this.name === 'meta' && args[0].key === 'upgrade-v6') throw new Error('injected')
      return add.apply(this,args)
    }
    await assert.rejects(() => preview.commit(), /injected/)
  } finally { IDBObjectStore.prototype.add = add }
  assert.equal((await storage.readFullSnapshot()).schemeList.length, 0)
  await preview.commit()
  storage.close()
  const reopened = createCalculatorStorage({ factory })
  const snapshot = await reopened.readFullSnapshot()
  assert.deepEqual(Object.values(snapshot.store.schemes).map(entry => entry.bangbooRefine).sort(), [1])
  assert.equal(snapshot.draft?.savedAt, merge ? 2 : undefined)
  const saved = Object.values(snapshot.store.schemes).find(entry => entry.name === 'source')
  assert.equal(saved.folder, '/old')
  assert.equal(snapshot.currentSchemeId, merge ? null : saved.id)
  const history = JSON.parse(await readUpgradeHistory(6, reopened))
  assert.equal(history.draft, undefined)
  assert.ok(preview.notices.some(text=>text.includes('不升级旧草稿')))
  assert.ok(preview.backup.includes('loadedSchemeRevision'))
  await assert.rejects(previewV6Upgrade({ ...options, storage: reopened }), /已执行/)
  assert.equal((await reopened.readFullSnapshot()).schemeList.length, 1)
  assert.equal(history.quarantine.length, 1)
  await clearConfirmedLegacyArchive({ factory, getLegacyItem: () => null })
  assert.equal(await exportV6Original(factory), preview.backup)
  reopened.close()
}

{
  const factory = new IDBFactory()
  await oldDatabase(factory, false, true)
  const storage = createCalculatorStorage({ factory })
  await seedCalculatorStorage(storage, { data: { store: {},
    draft: { ...base, customSkills: [{ ...personal, baseMult: 100 }], savedAt: 2, slots: [], loadedSchemeId: '' } } })
  const options = { factory, storage, presetSkills: presets }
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
  const next = await previewV6Upgrade(options)
  await next.commit()
  storage.close()
  const snapshot = await storage.readFullSnapshot()
  assert.equal(snapshot.schemeList.length,1)
  assert.equal(JSON.parse(await readUpgradeHistory(6,storage)).draft,undefined)
  assert.ok(next.backup.includes('loadedSchemeRevision'))
  assert.equal(snapshot.draft.customSkills[0].baseMult,100)
  assert.equal(snapshot.draft.savedAt,2)
  await edit(7)
  assert.equal(await originalForDownload(6,storage,factory),next.backup)
  await assert.rejects(previewV6Upgrade(options), /已执行/)
  storage.close()
}
const checks = {
  async '合并预检后仅修改本机草稿也拒绝旧决定'() {
    const factory = new IDBFactory()
    await oldDatabase(factory, false, true)
    const storage = createCalculatorStorage({ factory })
    const options = { factory, storage, presetSkills: presets }
    await seedCalculatorStorage(storage, {data:{store:{},draft:{...base,slots:[],loadedSchemeId:''}}})
    const stale = await previewV6Upgrade(options)
    const snap = await storage.readFullSnapshot()
    await storage.saveWorkingDraftV4({ expectedDraftRevision: snap.draftRevision, draft: { ...snap.draft, loadedSchemeId: '', savedAt: 123 } })
    await assert.rejects(() => stale.commit(), /draft|草稿|冲突|版本/)
    storage.close()
  },
  async '旧增益的自建或不明目标不能绑定到新库'() {
    for (const skillId of [personal.id,'missing']) {
      const effect = { id:'e',stat:'atkFlat',kind:'fixed',value:50,skillTargets:[{kind:'skill',skillId}] }
      const raw = { ...source, panelState:{ extraGains:[{id:'g',effects:[effect]}] } }
      const input = { ...pack,customSkills:[personal],schemes:{old:raw} }
      await assert.rejects(() => upgradeFile(input,presets),/没有可用方案/)
      assert.equal(effect.skillTargets[0].skillSource,undefined)
    }
  },
  async '旧自建出招缺定义时不能因另有健康流程就升级该方案'() {
    const mixed = { ...source, slots:undefined, flowVariants:{ activeId:'one', variants:[
      variants[0], variant('custom', { ...prepared, skillSource:'custom', skillId:'missing' }),
    ] } }
    await assert.rejects(() => upgradeFile({ ...pack, schemes:{ mixed } }, presets), /旧自建招式/)
  },
  async 'L2 无关旧库重号不阻断健康方案，原件保留两份定义'() {
    const customSkills=[personal,{...personal,baseMult:900}]
    for (const data of [pack,convertV6File(pack,presets).converted]) {
      const result=await upgradeFile({...data,customSkills},presets)
      assert.deepEqual(result.converted.schemes.old.customSkills,[])
      assert.deepEqual(JSON.parse(result.history).unassigned,customSkills)
    }
  },
  async '先检查旧队伍，再决定是否需要选流程或检查招式'() {
    const teamSlots=[base.teamSlots[0],{},base.teamSlots[0]]
    const duplicate={...source,teamSlots,slots:undefined,flowVariants:{activeId:'bad',variants}}
    let calls=0
    const choose=()=>{calls++;return 'two'}
    await assert.rejects(()=>upgradeFile({...pack,schemes:{duplicate}},presets,choose),/duplicate.*alice.*1.*3/)
    const wrongSkill={id:'r',skillSource:'custom',ownerAgentId:'alice',skillId:'absent',count:1}
    const v7={...source,teamSlots,slots:[{flow:[wrongSkill]}]}
    await assert.rejects(()=>upgradeFile({...pack,version:7,schemes:{duplicate:v7}},presets,choose),/duplicate.*alice.*1.*3/)
    assert.equal(calls,0)
  },
  async 'v8 原流程失效只让用户选健康流程，完整保留原文和取消语义'() {
    const lost={id:'lost',name:'缺失',kind:'editable',slots:[{flow:[
      {id:'r',skillSource:'preset',ownerAgentId:'alice',skillId:'absent',count:1},
    ]}]}
    const healthy={id:'ok',name:'可用',kind:'editable',slots:[{flow:[]}]}
    const old={...source,slots:undefined,customSkills:[],flowVariants:{activeId:'lost',variants:[lost,healthy]}}
    const input={type:pack.type,version:8,schemes:{old}}
    const original=structuredClone(input)
    const picked=await upgradeFile(input,presets,request=>{
      assert.deepEqual(request,{name:'source',options:[{id:'ok',name:'可用'}]})
      return 'ok'
    })
    const kept=picked.converted.schemes.old.flowVariants
    assert.equal(kept.activeId,'ok')
    assert.equal(kept.variants[0].kind,'isolated')
    assert.deepEqual(JSON.parse(kept.variants[0].rawJson),lost)
    assert.match(picked.notices.join(' '),/已选择流程.*ok/)
    await assert.rejects(()=>upgradeFile(input,presets,()=>{throw new DOMException('停止','AbortError')}),{name:'AbortError'})
    const fault = new Error('模拟选择器故障')
    await assert.rejects(()=>upgradeFile(input,presets,()=>{throw fault}), error=>error===fault)
    await assert.rejects(()=>upgradeFile(input,presets,()=>'lost'),/尚未选择可用流程/)
    await assert.rejects(()=>upgradeFile(input,presets),/没有可用方案/)
    assert.deepEqual(input,original)
    const duplicate={...old,teamSlots:[base.teamSlots[0],{},base.teamSlots[0]]}
    await assert.rejects(()=>upgradeFile({...input,schemes:{duplicate}},presets,()=>assert.fail('重复时不选流程')),/alice.*1.*3/)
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
      const opts = { factory, storage, presetSkills: presets }
      if (part === 'draft') {
        const preview = await previewV6Upgrade({...opts, chooseFlow(){ assert.fail('不应要求处理旧草稿') }})
        await preview.commit()
        assert.equal((await storage.readFullSnapshot()).draft,null)
        storage.close()
        continue
      }
      await assert.rejects(previewV6Upgrade({ ...opts, chooseFlow() { throw new DOMException('取消', 'AbortError') } }), /取消/)
      assert.equal((await storage.readFullSnapshot()).schemeList.length, 0)
      await (await previewV6Upgrade({ ...opts, chooseFlow: () => 'two' })).commit()
      storage.close()
      const reopened = createCalculatorStorage({ factory })
      const snapshot = await reopened.readFullSnapshot()
      const result = Object.values(snapshot.store.schemes)[0]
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
      const preview = await previewV6Upgrade({ factory, storage, presetSkills: presets })
      assert.match(preview.notices.join(' '), /不升级旧草稿/)
      await preview.commit()
      assert.equal((await storage.readFullSnapshot()).draft?.savedAt, merge ? 2 : undefined)
      storage.close()
    }
  },
  async quarantine() {
    const storage = createCalculatorStorage({ factory: new IDBFactory() })
    const factory = new IDBFactory()
    await oldDatabase(factory)
    await (await previewV6Upgrade({ factory, storage, presetSkills: presets })).commit()
    const second = new IDBFactory()
    await oldDatabase(second, false, false, 4, 2)
    await assert.rejects(previewV6Upgrade({factory:second,storage,presetSkills:presets,presetGroups:[]}), /已执行/)
    const records = JSON.parse(await readUpgradeHistory(6,storage)).quarantine
    assert.deepEqual(records.map(q => q.raw.x), [1])
    storage.close()
  },
}
const failures = []
for (const [name, run] of Object.entries(checks)) {
  try { await run() } catch (error) { failures.push(name + ': ' + error) }
}
assert.deepEqual(failures, [])
console.log('v6 upgrade passed')

{
  const factory = new IDBFactory()
  await oldDatabase(factory)
  await oldDatabase(factory, false, false, 4, 1, 7)
  const storage = createCalculatorStorage({ factory })
  const options = { factory, storage, presetSkills: presets, version: 7 }
  const preview = await previewBrowserUpgrade(options)
  assert.equal((await storage.readFullSnapshot()).schemeList.length, 0)
  await preview.commit()
  storage.close()
  const reopened = createCalculatorStorage({ factory })
  const saved = await reopened.readFullSnapshot()
  assert.deepEqual(Object.values(saved.store.schemes).map(s=>s.name),['second'])
  assert.equal(saved.draft,null)
  assert.equal(await reopened.hasUpgradeArchive(6), false)
  assert.equal(await reopened.hasUpgradeArchive(7), true)
  const history = JSON.parse(await readUpgradeHistory(7, reopened))
  assert.deepEqual(history.unassigned.map(s => s.id), [personal.id,'unassigned'])
  assert.equal(history.rejected.length,1)
  assert.equal(await originalForDownload(7, reopened, factory), preview.backup)
  await assert.rejects(previewBrowserUpgrade({ ...options, storage:reopened }), /已执行/)
  reopened.close()
}

{
  const ref = {kind:'skill',skillId:'a',skillSource:'custom'}
  const one = { ...source, slots:[{flow:[]}], preparation:[[]], panelState:{
    extraGains:[{id:'g', effects:[{id:'e',skillTargets:[ref]}]}],
  }}
  const old = { ...pack, version:7, schemes:{ old:one } }
  await assert.rejects(() => upgradeFile(old,presets), /旧自建招式/)
  one.slots[0].flow.push({id:'r',ownerAgentId:'alice',skillId:'absent',skillSource:'custom',count:1})
  await assert.rejects(() => upgradeFile(old, presets), /没有可用方案/)
}

{
  const factory = new IDBFactory()
  await oldDatabase(factory, false, false, 4, 1, 7)
  const storage = createCalculatorStorage({factory})
  await seedCalculatorStorage(storage,{data:{store:{},draft:{...base,slots:[],customSkills:[],loadedSchemeId:''}}})
  const preview = await previewBrowserUpgrade({factory,storage,presetSkills:presets,version:7})
  await preview.commit()
  assert.equal((await storage.readFullSnapshot()).schemeList.length,1)
  storage.close()
}
