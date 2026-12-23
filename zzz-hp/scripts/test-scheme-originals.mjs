import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { CALCULATOR_STORAGE_SCHEMA, createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import * as archive from '../src/utils/calculatorStorageMigration.ts'
import { importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { rowBuffFixture } from './_rowBuffFixture.mjs'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { collectAllBuffEffects, blockKeyOfCollected } from '../src/utils/panelBuffCalc.ts'
import { buildOptimalEvalContext, evaluateOptimalEventDetail } from '../src/utils/optimalAffixAlloc.ts'
import { setFlowBuffEffectDisabled } from '../src/utils/flowBuffTable.ts'

const { buffs, contextInput } = rowBuffFixture()
const preset = buffs.skills.find(s=>s.id==='sk-yixuan-nk-1371010-main')
const custom = {...preset, source:'custom',ownerGroupId:{id:'g'}}
const row = {id:'r', preparedId:'p',count:1,ownerAgentId:'yixuan',staggerPhase:'stagger',critMode:'expected'}
const slots = [{prepared:[{id:'p',skillId:preset.id,skillSource:'preset'}],flow:[row]},{prepared:[],flow:[]},{prepared:[],flow:[]}]
const entry = {id:'s',name:'test',savedAt:1,teamSlots:[{agentId:'yixuan'}],panelState:{},slots}
const legacy = 'zzz-hp-calculator-storage'
const request = req=>new Promise((ok,no)=>{req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error)})
const errors = []
async function check(label, fn) {
  try { await fn(); console.log('PASS', label) } catch(error) { console.error('FAIL', label,error.message);errors.push(error) }
}
for(const version of [6,3,7])await check('只读旧库 '+version, async()=>{
  const factory = new IDBFactory()
  const opening = factory.open(legacy,version)
  opening.onupgradeneeded = ()=>{for(const [name,schema] of Object.entries(CALCULATOR_STORAGE_SCHEMA.stores)) opening.result.createObjectStore(name,schema)}
  const db=await request(opening)
  const tx=db.transaction(['customSkills','schemes'],'readwrite')
  tx.objectStore('customSkills').put(custom)
  tx.objectStore('schemes').put({id:entry.id,entry,revision:9})
  await new Promise(resolve=>{tx.oncomplete=resolve})
  const storage=createCalculatorStorage({factory})
  const options = {storage, factory, getLegacyItem:()=>null}
  const before = await archive.exportOriginalArchive(options)
  const inPlace = await archive.checkCalculatorStorage(options)
  assert.equal(inPlace.status, 'ready')
  assert.ok(inPlace.notice.includes(legacy+' v'+version))
  const saved = JSON.parse(await archive.exportOriginalArchive(options))
  assert.deepEqual(saved.database.stores.schemes, {keys:['s'],values:[{id:'s',entry,revision:9}]})
  assert.deepEqual(saved.database.stores.customSkills.values,[custom])
  assert.deepEqual((await storage.readFullSnapshot()).customSkills,[])
  assert.equal(await archive.exportOriginalArchive(options),before)
  db.close()
  storage.close()
  const reopened=await request(factory.open(legacy))
  const record=(await request(reopened.transaction('schemes').objectStore('schemes').getAll()))[0]

  assert.equal(reopened.version,version)
  assert.deepEqual(record,{id:'s',entry,revision:9})
  assert.deepEqual(await request(reopened.transaction('customSkills').objectStore('customSkills').getAll()),[custom])
  reopened.close()
})
await check('旧键不转存',async()=>{
  const factory=new IDBFactory()
  const storage=createCalculatorStorage({factory})
  const keys=archive.CALCULATOR_LEGACY_STORAGE_KEYS
  const values={[keys.schemeStore]:JSON.stringify({version:4,dirs:{},schemes:{s:entry}}),[keys.customSkills]:JSON.stringify([custom]),
    [keys.loadedSchemeId]:'s',[keys.workingDraft]:JSON.stringify(entry),[keys.customSkillGroups]:'{broken'}
  const opts={storage,factory,getLegacyItem:key=>values[key]??null}
  const initial=await archive.checkCalculatorStorage(opts)
  assert.match(initial.notice,/不兼容/)
  const original = JSON.parse(await archive.exportOriginalArchive(opts))
  assert.deepEqual(original.localStorage, values)
  assert.equal(original.database,null)
  assert.ok(!(await factory.databases()).some(row=>row.name===legacy))
  const snap=await storage.readFullSnapshot()
  assert.equal(snap.draft,null)
  assert.deepEqual(snap.store.schemes,{})
  assert.equal(initial.status,'ready')
  storage.close()
})
await check('正常预设',async()=>assert.equal(resolveFlow({teamSlots:entry.teamSlots,slots,findSkill:()=>preset}).hits.length,1))
await check('旧整块禁用拒绝',async()=>{
  const skill=buffs.skills.find(s=>s.id==='sk-billy-nk-1081016-周身射击')
  const slot={agentId:'billy',rank:0,wengineId:'Steel_Cushion',wengineRefine:1,twoPieceDriveDiscId:'',fourPieceDriveDiscId:''}
  const teamSlots=[slot]
  const flowRow={...row,ownerAgentId:'billy'}
  const slots=[{prepared:[{id:'p',skillId:skill.id,skillSource:'preset'}],flow:[flowRow]}]
  const {hits}=resolveFlow({teamSlots,slots,findSkill:()=>skill})
  const ctx=()=>buildOptimalEvalContext({...contextInput,teamSlots:[{...slot}],slotBuffSelections:null,mainSlotIndex:0,activeSlotPanels:{},hits})
  const items=collectAllBuffEffects(ctx().panelContext)

  const family=items.filter(i=>i.effect.id.includes('wengine'))
  const blockKey=blockKeyOfCollected(family[0])
  const buffOverrides={disabledBlockIds:[blockKey]}
  flowRow.buffOverrides=buffOverrides
  const store=createCalculatorStorage({factory:new IDBFactory()})
  const pack={type:'zzz-hp-schemes',version:4,dirs:{},schemes:{'s:/test':{...entry,slots,teamSlots}},customSkills:[]}
  const result=await importDamageCalcHistoryIntoStorage(JSON.stringify(pack),{storage:store,mode:'replace',presetSkills:[skill]})
  const current={...pack,version:6}
  const write=()=>importDamageCalcHistoryIntoStorage(JSON.stringify(current),{storage:store,mode:'replace',presetSkills:[skill]})
  const snapshot=await store.readFullSnapshot()
  const refused=await write()
  assert.match(refused.errors.join(),/disabledBlockIds.*不兼容/)
  assert.deepEqual(await store.readFullSnapshot(), snapshot)
  flowRow.buffOverrides={convertInputsByEffectId:{ e: 0 }}
  assert.match((await write()).errors.join(),/convertInputsByEffectId.*不兼容/)
  assert.deepEqual(await store.readFullSnapshot(), snapshot)
  flowRow.buffOverrides={disabledBlockIds:[]}
  assert.equal((await write()).added,1)
  assert.doesNotMatch(JSON.stringify((await store.readFullSnapshot()).store.schemes),/disabledBlockIds/)
  flowRow.buffOverrides={disabledEffectIds:family.map(item=>item.effect.id)}
  setFlowBuffEffectDisabled({entry:flowRow,disabled:false,blockKey,effectId:family[0].effect.id,siblingEffectIds:family.map(i=>i.effect.id)})
  slot.wengineRefine=2
  const refined=ctx()
  const calc=override=>evaluateOptimalEventDetail(refined,null,{...hits[0],buffOverride:override},{}).perHit
  assert.ok(calc(flowRow.buffOverrides)>0)
  assert.deepEqual(flowRow.buffOverrides.disabledEffectIds, family.slice(1).map(item=>item.effect.id))
  assert.equal((await write()).added,1)
  const written=Object.values((await store.readFullSnapshot()).store.schemes)[0]
  assert.deepEqual(written.slots[0].flow[0].buffOverrides,flowRow.buffOverrides)
  assert.match(result.errors.join(' '),/不兼容/)
  store.close()
})
await check('旧档不可读时仍能取用新版库，不能生成无损导出假象',async()=>{
 const factory=new IDBFactory()
 const storage=createCalculatorStorage({factory})
 const options={storage,factory,getLegacyItem(){throw Error('blocked')}}
 const state=await archive.checkCalculatorStorage(options)
 assert.equal(state.status,'ready')
 assert.match(state.notice,/blocked/)
 await assert.rejects(archive.exportOriginalArchive(options),/blocked/)
 await storage.readFullSnapshot()
 storage.close()
})
await check('独立自建定义只导入一次，失败可重试，旧值不会覆盖新库', async()=>{
 const factory=new IDBFactory()
 const storage=createCalculatorStorage({factory})
 const key=archive.CALCULATOR_LEGACY_STORAGE_KEYS.customSkills
 const item={id:'solo',name:'独立',source:'custom',agentId:'billy',damageType:'normal',multiplierMode:'fixed',baseMult:300,skillTypes:['basic']}
 let raw=JSON.stringify([item,custom])
 const options={storage,factory,getLegacyItem:k=>k===key?raw:null, readPresetSkills:async()=>[preset]}
 const before=await storage.readFullSnapshot()
 const broken={...options,storage:new Proxy(storage,{get(target,prop){
   if(prop==='addIndependentSkillsOnce')return ()=>{throw Error('rollback')}
   const value=target[prop]
   return typeof value==='function'?value.bind(target):value
 }})}
 assert.match((await archive.checkCalculatorStorage(broken)).notice,/rollback/)
 assert.deepEqual(await storage.readFullSnapshot(),before)
 await archive.checkCalculatorStorage(options)
 const imported=await storage.readFullSnapshot()
 assert.deepEqual(imported.customSkills.map(s=>[s.id,s.baseMult]),[['solo',300]])
 raw=JSON.stringify([{...item,baseMult:666}])
 storage.close()
 await archive.checkCalculatorStorage(options)
 assert.deepEqual(await storage.readFullSnapshot(),imported)
 storage.close()
})
await check('旧目录有合法同号招式时等预设核实，保护预设、本机编辑和旧原件', async()=>{
 const factory=new IDBFactory()
 const storage=createCalculatorStorage({factory})
 const key=archive.CALCULATOR_LEGACY_STORAGE_KEYS.customSkills
 const skill={id:'solo',name:'测试',source:'custom',agentId:'billy',damageType:'normal',multiplierMode:'fixed',baseMult:300,skillTypes:['basic']}
 const raw=JSON.stringify([{...skill,id:preset.id},skill,{...skill,id:'late'}])
 const options={storage,factory,getLegacyItem:k=>k===key?raw:null}
 const waiting=await archive.checkCalculatorStorage({...options, readPresetSkills:async()=>{throw new Error('预设未就绪')}})
 assert.match(waiting.notice,/预设未就绪/)
 assert.equal(await storage.importedSkillCatalog(),false)
 assert.deepEqual((await storage.readFullSnapshot()).customSkills,[])
 await storage.commitCustomCatalogV4({customSkills:{put:[{...skill,baseMult:777}]}})
 const draft={savedAt:180,teamSlots:entry.teamSlots,slots:[],activeSlot:0,panelState:{}}
 await storage.saveWorkingDraftV4({draft,expectedDraftRevision:0})
 const saved=await storage.readWorkingDraft()
 storage.close()
 const result=await archive.checkCalculatorStorage({...options,readPresetSkills:async()=>[preset]})
 assert.ok(result.notice.includes(preset.id)&&result.notice.includes('solo'))
 storage.close()
 assert.deepEqual(await storage.readWorkingDraft(),saved)
 assert.deepEqual((await storage.readFullSnapshot()).customSkills.map(s=>[s.id,s.baseMult]),[['late',300],['solo',777]])
 assert.equal(JSON.parse(await archive.exportOriginalArchive(options)).localStorage[key],raw)
 storage.close()
})
if(errors.length) throw new AggregateError(errors)
