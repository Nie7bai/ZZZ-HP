import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { SCHEME_PACK_VERSION } from '@shared/schemeValidation.js'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { previewSchemeImport, importDamageCalcHistoryIntoStorage, exportDamageCalcHistoryFromStorage } from '../src/utils/damageCalcHistory.ts'

function definition(id, baseMult) {
  return { id, name: '普攻', agentId: 'alice', source: 'custom', damageType: 'normal',
    skillTypes: ['basic'], baseMult, multiplierMode: 'fixed' }
}
function pack(name, mult) {
  const customSkills = [definition('x', mult), definition('y', mult)]
  const entry = { id: 's:/' + name, name, folder: '', order: 0, savedAt: 1,
    teamSlots: [{ agentId: 'alice' }], activeSlot: 0, panelCalcMode: 'panel',
    slots: [{ flow: [] }], preparation: [[{ id: 'prep', skillId: 'x', skillSource: 'custom' }]],
    panelState: {}, customSkills }
  return { type: 'zzz-hp-schemes', version: SCHEME_PACK_VERSION, dirs: {}, exportedAt: 1,
    schemes: { [entry.id]: entry } }
}

const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'local-identity' })
const put = (data, mode = 'merge') => importDamageCalcHistoryIntoStorage(JSON.stringify(data), { storage, mode })
const read = async () => JSON.parse(await exportDamageCalcHistoryFromStorage({ storage }))
const failures = []
async function check(label, run) {
  try { await run() } catch (e) { failures.push(label + ' ' + e.message) }
}
await put(pack('A', 300), 'replace')
await put(pack('B', 900))
const result = await read()
const entries = Object.values(result.schemes).sort((a,b) => a.name.localeCompare(b.name))
assert.equal(entries.length, 2)
await check('同号不换号', () => assert.deepEqual(entries.map(e => e.preparation[0][0].skillId), ['x','x']))
await check('每份独立保留同内容不同号与未使用的招式', () => {
  assert.deepEqual(entries.map(e => e.customSkills?.map(s => [s.id, s.baseMult])),
    [[['x',300],['y',300]],[['x',900],['y',900]]])
  assert.ok(!('customSkills' in result || 'skillGroups' in result))
})
for (const kind of ['目标为对象','重复编号','顶层混装','缺失列表','冒充来源']) {
  await check(kind, async () => {
    const data = pack(kind, 700)
    const e = Object.values(data.schemes)[0]
    const list = e.customSkills
    if (kind === '目标为对象') e.panelState.extraGains = [{ id:'g', effects: [{ id:'e', skillTargets: {kind:'skill',skillId:'x',skillSource:'custom'} }] }]
    if (kind === '重复编号') list.push({ ...list[0] })
    if (kind === '顶层混装') data.skillGroups = []
    if (kind === '缺失列表') delete e.customSkills
    if (kind === '冒充来源') list[0].source = 'preset'
    const before = await storage.readFullSnapshot()
    const report = await put(data)
    assert.deepEqual((await storage.readFullSnapshot()).store, before.store, '错误输入被写入')
    if (kind === '目标为对象') assert.match(report.errors.join(' '), /目标必须为数组/)
    else assert.ok(report.errors?.length || report.warnings?.length)
  })
}
await check('官方目录冲突阻止整包写入', async () => {
  const data = pack('撞号', 500)
  const before = await storage.readFullSnapshot()
  const report = await importDamageCalcHistoryIntoStorage(JSON.stringify(data), {
    mode: 'replace', storage, presetSkills: [{ ...definition('x', 700), source: 'preset' }],
  })
  assert.ok(report.errors.some(error => error.includes('撞号') && error.includes('x')))
  assert.deepEqual(await storage.readFullSnapshot(), before)
})
await check('仅模板指定 X，实际面板不能扩大到 Y', async () => {
  const { normalizeExtraGains, extraGainToEffects } = await import('@/utils/extraBuffCalc')
  const { resolvePackModsViaEffectSpec } = await import('@/utils/panelBuffCalc')
  const { buildSkillContextFromHit } = await import('@/utils/resolvedHit')
  const data = pack('模板', 300)
  const target = { kind:'skill', skillId:'x', skillSource:'custom' }
  const effect = { id:'fx', kind:'fixed', stat:'dmgBonus', value:10,
    effectTemplate:{ spec:{ conditions:{ skillTargets:[target] } } } }
  Object.values(data.schemes)[0].panelState.extraGains = [{id:'g',applySlot:0,sourceSlot:0,effects:[effect]}]
  assert.deepEqual((await put(data, 'replace')).errors, [])
  const entry = Object.values((await storage.readFullSnapshot()).store.schemes)[0]
  const gain = normalizeExtraGains(entry.panelState.extraGains).gains[0]
  const bonus = skill => resolvePackModsViaEffectSpec(extraGainToEffects(gain), true, {
    mainSlotIndex:0, teamSlots:entry.teamSlots, agents:[{id:'alice',element:'火',profession:'强攻'}],
    skillTalentLevelsByAgent:{}, skillContext:buildSkillContextFromHit({ skill, staggerPhase:'normal' },'火'),
  }, 0, { extraGainPack:true }).dmgBonus
  const x = entry.customSkills.find(s => s.id === 'x')
  assert.equal(bonus(x), 10)
  assert.equal(bonus(entry.customSkills.find(s => s.id === 'y')), 0)
  assert.equal(bonus({...x,source:'preset'}), 0)
  effect.skillTargets = [{ ...target, skillId:'y' }]
  assert.match((await put(data)).errors.join(' '), /模板/)
})
await check('取用相同个人内容的预设必须独立复制', async () => {
  const { useSharedSchemeIntoStorage } = await import('@/utils/damageCalcHistory')
  const data = pack('个人', 300)
  const payload = Object.values(data.schemes)[0]
  payload.customSkills.pop()
  await put(data, 'replace')
  const result = await useSharedSchemeIntoStorage({version:9,id:'preset',name:'个人',folder:'',payload}, {storage})
  assert.equal(result.added,1)
  assert.equal((await storage.readFullSnapshot()).schemeList.length,2)
})
await check('同目录同内容异名保留，同名同内容才跳过', async () => {
  await put(pack('甲',300),'replace')
  assert.equal((await put(pack('乙',300))).added,1)
  assert.equal((await put(pack('甲',300))).skipped,1)
  assert.equal((await put(pack('甲',900))).renamed,1)
  assert.equal(Object.keys((await read()).schemes).length,3)
})
const { inspectLocalScheme } = await import('@shared/schemeValidation.js')
const { convertV7SchemePack } = await import('@shared/schemeV7Conversion.js')
const { reservedSkillReferences } = await import('@shared/skillFlowArchive.js')
await check('共用保留未准备且未出招的定义', async () => {
  const a = Object.values(pack('甲',300).schemes)[0]
  assert.deepEqual(inspectLocalScheme(a,[],{publish:true}).entry.customSkills.map(s=>s.id),['x','y'])
})
await check('准备列表不占用编号', async () => {
  assert.equal(reservedSkillReferences([{prepared:[{skillId:'x'}]}],[]).has('x'),false)
})
await check('准备失效只移除筛选记录，不影响导入及计算', async () => {
  const data = pack('甲',300)
  const a = Object.values(data.schemes)[0]
  a.preparation[0].push({id:'lost',skillId:'gone',skillSource:'preset'})
  const report = await put(data,'replace')
  assert.deepEqual(report.errors,[])
  assert.deepEqual(Object.values((await read()).schemes)[0].preparation[0].map(p=>p.id), ['prep'])
  assert.equal(report.isolatedFlowWarnings?.length ?? 0,0)
})
for (const kind of ['准备','出招','增益','模板','歧义']) await check('旧库不推断归属 '+kind,async () => {
  const data = pack('旧',300)
  const a = Object.values(data.schemes)[0]
  data.version = 7
  data.customSkills = a.customSkills
  delete a.customSkills
  const presets = []
  if (kind === '出招') a.slots[0].flow.push({id:'r',skillId:'x',skillSource:'custom',ownerAgentId:'alice',count:1})
  if (['增益','模板','歧义'].includes(kind)) {
    const target = {skillTargets:[{kind:'skill',skillId:'x'}]}
    const fx = kind === '模板' ? {effectTemplate:{spec:{conditions:target}}} : target
    a.panelState.extraGains=[{id:'g',applySlot:0,sourceSlot:0,effects:[{id:'fx',stat:'dmgBonus',value:10,...fx}]}]
  }
  if (kind === '歧义') {
    a.preparation = [[]]
    data.customSkills[0].id=' x '
    presets.push({...definition('x',500),source:'preset'})
  }
  const before = JSON.stringify(data)
  const result = convertV7SchemePack(data,{presetSkills:presets})
  assert.equal(JSON.stringify(data),before)
  if (kind === '准备') {
    const entry = Object.values(result.pack.schemes)[0]
    assert.deepEqual(entry.customSkills,[])
    assert.deepEqual(entry.preparation,[[]])
  } else {
    assert.equal(result.rejected.length,1)
    assert.deepEqual(result.rejected[0].entry,a)
  }
  assert.deepEqual(result.unassigned,data.customSkills)
})
await check('N1 同批副本名称不能吃掉原始方案',async () => {
  const inputs = [pack('A',300),pack('A-复制',300)]
  for (const order of [inputs, [...inputs].reverse()]) {
    await put(pack('A',100),'replace')
    const data = {...inputs[0],schemes:Object.assign({}, ...order.map(x=>x.schemes))}
    const preview = await previewSchemeImport(JSON.stringify(data), { storage, mode: 'merge' })
    assert.deepEqual(preview.errors, [])
    const report = await put(data)
    const actual = Object.values((await read()).schemes).map(s=>[s.name,s.customSkills[0].baseMult]).sort()
    assert.deepEqual(actual,[['A',100],['A-复制',300],['A-复制2',300]])
    assert.deepEqual([report.added,report.skipped],[2,0])
  }
})
const {normalizeExtraGains} = await import('../src/utils/extraBuffCalc.ts')
const {effectMatchesContext} = await import('../src/utils/buffEffect.ts')
const conditions = {skillTargets:[{kind:'skill',skillId:'x',skillSource:'custom'}]}
const template = {spec:{conditions}}
for (const [label,effectTemplate] of Object.entries({正常:template,字符串:JSON.stringify(template),错误规格:{spec:[]},错误条件:{spec:{conditions:'invalid'}}})) {
  await check('N2 个人导入 '+label,async () => {
    const data=pack('限定',300)
    Object.values(data.schemes)[0].panelState.extraGains=[{id:'g',applySlot:0,sourceSlot:0,effects:[
      {id:'e',stat:'dmgBonus',kind:'fixed',value:30,effectTemplate},
    ]}]
    const before=await storage.readVersion()
    const preview = await previewSchemeImport(JSON.stringify(data), {storage, mode:'replace'})
    assert.equal(preview.errors.length > 0, label !== '正常')
    const draft = {...Object.values(data.schemes)[0],loadedSchemeId:''}
    const draftBefore = await storage.readWorkingDraft()
    const save = () => storage.saveWorkingDraftV4({draft,expectedDraftRevision:draftBefore.revision})
    if (label !== '正常') {
      await assert.rejects(save, /模板/)
      assert.deepEqual(await storage.readWorkingDraft(),draftBefore)
    }
    const report=await put(data,'replace')
    if (label!=='正常') {
      assert.ok(report.errors.length,'损坏模板被接受')
      assert.deepEqual(await storage.readVersion(),before)
      return
    }
    assert.deepEqual(report.errors,[])
    const saved=Object.values((await read()).schemes)[0]
    const effect=normalizeExtraGains(saved.panelState.extraGains).gains[0].effects[0]
    assert.deepEqual(['x','y','generic'].map(skillId=>effectMatchesContext({...effect,extraGain:true},
      {skillId,skillSource:'custom',generic:skillId==='generic'})),[true,false,false])
  })
}
for (const [label, mutate] of Object.entries({
  '卡片错放目标': (card) => Object.assign(card, conditions),
  '模板错放条件': (_,fx) => { fx.effectTemplate={conditions} },
  '规格错放目标': (_,fx) => { fx.effectTemplate={spec:conditions} },
  '缺少来源': (_,fx) => { fx.skillTargets=[{kind:'skill',skillId:'x'}] },
  '旧组目录': (_,fx,e) => { e.customGroups=[{id:'old'}] },
  '错误面板': (_,fx,e) => { e.panelState=[] },
  '双流程': (_,fx,e) => { e.flowVariants={activeId:'f',variants:[{kind:'editable',id:'f',name:'一',slots:[]}]} },
})) await check('结构一致 '+label, async () => {
  const data=pack('校验',300)
  const e=Object.values(data.schemes)[0]
  const fx={id:'e',kind:'fixed',value:30,stat:'dmgBonus'}
  const card={id:'g',sourceSlot:0,applySlot:0,effects:[fx]}
  e.panelState.extraGains=[card]
  mutate(card,fx,e)
  const before=await storage.readVersion()
  const preview=await previewSchemeImport(JSON.stringify(data),{storage,mode:'merge'})
  const report=await put(data,'replace')
  assert.ok(preview.errors.length && report.errors.length,'错误方案未拒绝')
  await assert.rejects(storage.saveWorkingDraftV4({draft:{...e,loadedSchemeId:''},expectedDraftRevision:before.draftRevision}))
  assert.deepEqual(await storage.readVersion(),before)
})
await check('包顶层旧组目录不能静默丢失',async()=>{
  const data={...pack('A',300),customGroups:[{id:'old'}]}
  assert.ok((await put(data)).errors.length)
})
await check('损坏方案中的限制不妨碍导出其他健康方案',async()=>{
  const factory=new IDBFactory()
  const databaseName='bad-target-in-scheme'
  const dbStore=createCalculatorStorage({factory,databaseName})
  const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
  for (const name of ['健康','损坏']) {
    assert.equal((await importDamageCalcHistoryIntoStorage(JSON.stringify(pack(name,300)),{storage:dbStore,mode:'merge'})).added,1)
  }
  const db=await req(factory.open(databaseName))
  const store=db.transaction('schemes','readwrite').objectStore('schemes')
  const row=(await req(store.getAll())).find(r=>r.entry.name==='损坏')
  row.entry.panelState.extraGains=[{effects:[{effectTemplate:JSON.stringify(template)}]}]
  await req(store.put(row))
  // 在隔离事务刚开始时失败，仍应能从新的只读事务获取健康方案。
  const getAll = IDBObjectStore.prototype.getAll
  let failuresInjected = 0
  try {
    IDBObjectStore.prototype.getAll = function(...args) {
      if (this.name === 'schemes' && this.transaction.mode === 'readwrite') {
        failuresInjected++
        throw Error('隔离事务首次读取中断')
      }
      return getAll.apply(this, args)
    }
    const exported = JSON.parse(await exportDamageCalcHistoryFromStorage({storage:dbStore}))
    assert.deepEqual(Object.values(exported.schemes).map(s => s.name), ['健康'])
    assert.match(exported.warnings.join(' '), /暂未隔离/)
    const preview = await previewSchemeImport(JSON.stringify(pack('损坏', 400)), {storage:dbStore, mode:'merge'})
    assert.deepEqual(preview.errors, [])
    assert.match(preview.notices.join(' '), /暂未隔离/)
    assert.ok(failuresInjected >= 2)
    assert.deepEqual(await req(db.transaction('schemes').objectStore('schemes').get(row.id)), row)
  } finally {
    IDBObjectStore.prototype.getAll = getAll
  }
  // 暂时无法核对解绑版本时，损坏原件留在原位，健康条目仍可导出和合并。
  const get = IDBObjectStore.prototype.get
  try {
    IDBObjectStore.prototype.get = function(key) {
      if (this.name === 'draft' && key === 'meta') throw Error('持续读取草稿版本失败')
      return get.call(this, key)
    }
    const data = JSON.parse(await exportDamageCalcHistoryFromStorage({storage:dbStore}))
    assert.deepEqual(Object.values(data.schemes).map(s => s.name), ['健康'])
    assert.match(data.warnings.join(' '), /暂未隔离/)
    const incoming = JSON.stringify(pack('损坏', 400))
    const preview = await previewSchemeImport(incoming, {storage:dbStore, mode:'merge'})
    assert.deepEqual(preview.errors, [])
    assert.match(preview.notices.join(' '), /暂未隔离/)
    const result = await importDamageCalcHistoryIntoStorage(incoming, {storage:dbStore, mode:'merge', expected:preview.expected})
    assert.deepEqual([result.added, result.renamed], [1, 1])
    assert.match(result.isolationWarning, /暂未隔离/)
    assert.deepEqual(await req(db.transaction('schemes').objectStore('schemes').get(row.id)),row)
    assert.equal((await dbStore.readCatalogSnapshot()).quarantinedSchemes.length,0)
    await assert.rejects(dbStore.readSchemeSnapshot({checkRevision:true}), /持续读取草稿版本失败/)
  } finally {
    IDBObjectStore.prototype.get = get
    db.close()
  }
  const data=JSON.parse(await exportDamageCalcHistoryFromStorage({storage:dbStore}))
  assert.equal(Object.keys(data.schemes).length,2)
  assert.ok(Object.values(data.schemes).some(s=>s.name==='健康'))
  assert.ok(!data.warnings?.some(w => w.includes('暂未隔离')))
  const history=(await dbStore.readCatalogSnapshot()).quarantinedSchemes
  assert.equal(history.length,1)
  assert.deepEqual((await dbStore.readQuarantineRecord(history[0].id)).raw.entry.panelState,row.entry.panelState)
  dbStore.close()
})
await check('损坏草稿与健康方案隔离，保留原件且只隔离一次', async () => {
  const factory=new IDBFactory()
  const databaseName='broken-draft'
  const dbStore=createCalculatorStorage({factory,databaseName})
  const data=pack('健康',300)
  const json=JSON.stringify(data)
  const options={storage:dbStore,mode:'replace'}
  assert.equal((await importDamageCalcHistoryIntoStorage(json,options)).added,1)
  const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
  const db=await req(factory.open(databaseName))
  const body={...Object.values(data.schemes)[0],loadedSchemeId:'',panelState:{extraGains:[{effects:[{effectTemplate:JSON.stringify(template)}]}]}}
  delete body.slots
  const raw=[{part:'body',body},{part:'slots',present:true,slots:[]},{part:'meta',revision:5,savedAt:123}]
  const write=db.transaction('draft','readwrite').objectStore('draft')
  await Promise.all(raw.map(row=>req(write.put(row))))
  const prototype=Object.getPrototypeOf(write)
  const add=prototype.add
  try {
    prototype.add=function(...args) {
      if(this.name==='schemeQuarantineList') throw new DOMException('追溯索引写入失败','QuotaExceededError')
      return add.apply(this,args)
    }
    await assert.rejects(dbStore.readRestoreSnapshot(), /追溯索引写入失败/)
  } finally { prototype.add=add }
  assert.deepEqual(await req(db.transaction('draft').objectStore('draft').getAll()),[raw[0],raw[2],raw[1]])
  assert.equal((await dbStore.readCatalogSnapshot()).quarantinedSchemes.length,0)
  db.close()
  assert.equal((await dbStore.readVersion()).draftRevision,5)
  const exported=JSON.parse(await exportDamageCalcHistoryFromStorage(options))
  assert.equal(Object.values(exported.schemes)[0].name,'健康')
  assert.equal((await dbStore.readVersion()).draftRevision,5,'导出不得触发草稿隔离')
  const snapshot=await dbStore.readRestoreSnapshot()
  assert.equal(snapshot.draft,null)
  assert.equal(snapshot.draftRevision,6)
  assert.deepEqual((await previewSchemeImport(json,options)).errors,[])
  assert.equal((await importDamageCalcHistoryIntoStorage(json,options)).added,1)
  dbStore.close()
  const reopened=createCalculatorStorage({factory,databaseName})
  const history=(await reopened.readCatalogSnapshot()).quarantinedSchemes
  assert.equal(history.length,1)
  assert.deepEqual((await reopened.readQuarantineRecord(history[0].id)).raw,raw)
  reopened.close()
})
await check('草稿正文不可读时导出、预览、合并和覆盖仍可用', async () => {
  const factory=new IDBFactory()
  const databaseName='scheme-only'
  const dbStore=createCalculatorStorage({factory,databaseName})
  const json=JSON.stringify(pack('独立',300))
  const options={storage:dbStore,mode:'merge'}
  await importDamageCalcHistoryIntoStorage(json, options)
  const db=await new Promise(resolve=>{const r=factory.open(databaseName);r.onsuccess=()=>resolve(r.result)})
  const prototype=Object.getPrototypeOf(db.transaction('draft').objectStore('draft'))
  const get=prototype.get
  let denyMeta=true
  try {
    prototype.get=function(key) {
      if(this.name==='draft' && (key!=='meta' || denyMeta)) throw Error('方案操作读取了草稿正文')
      return get.call(this,key)
    }
    assert.equal(Object.keys(JSON.parse(await exportDamageCalcHistoryFromStorage(options)).schemes).length,1)
    for(const mode of ['merge','replace']){
      denyMeta=mode==='merge'
      const data=JSON.stringify(pack(mode,400))
      assert.deepEqual((await previewSchemeImport(data,{...options,mode})).errors,[])
      const report=await importDamageCalcHistoryIntoStorage(data,{...options,mode})
      assert.equal(report.added,1)
      if(mode==='replace') {
        const view=await dbStore.readRestoreSnapshot()
        assert.equal(view.draft,null)
        assert.equal(view.draftRevision,report.committedDraftRevision)
      }
    }
  } finally {prototype.get=get;db.close();dbStore.close()}
})
storage.close()
assert.deepEqual(failures, [])
