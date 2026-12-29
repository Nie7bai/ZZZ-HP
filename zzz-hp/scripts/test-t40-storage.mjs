import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { CALCULATOR_STORAGE_SCHEMA } from '../src/utils/calculatorStorage.ts'
import { importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'

const factory = new IDBFactory()
const open = () => new Promise((resolve,reject) => {
  const request = factory.open('t40', 5)
  request.onupgradeneeded = () => {
    request.result.createObjectStore('customSkills',{keyPath:'id'})
    for (const [key,def] of Object.entries(CALCULATOR_STORAGE_SCHEMA.stores)) request.result.createObjectStore(key,def)
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})
const read = (db,store) => new Promise((resolve,reject) => {
  const req = db.transaction(store).objectStore(store).getAll()
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})
const old = await open()
const skills = [
  ['a','direct','yixuan'], ['b','direct','claret'], ['c','direct',''], ['d','normal','claret'],
  ['e','direct','missing'], ['f',undefined,''], ['g','bad',''], ['h','anomaly',''],
].map(([id,damageType,agentId]) => ({ id, name:id, agentId, damageType, source:'custom', baseMult:100, multiplierMode:'fixed', skillTypes:[] }))
const variant = id => ({ id, name:id, kind:'editable', slots:[
  {prepared:[{id:'p',skillId:id,skillSource:'custom'}],flow:[{id:'r',preparedId:'p',count:1}]},
  {prepared:[],flow:[]},{prepared:[],flow:[]},
] })
const entry = {id:'s',name:'test',savedAt:1,teamSlots:[{agentId:'yixuan'}],panelState:{baseDamageSource:'def'},
  flowVariants:{activeId:'e',variants:['e','f','g','a','c','d'].map(variant)}}
const tx = old.transaction(['schemes','customSkills'],'readwrite')
for (const skill of skills.slice(0,7)) tx.objectStore('customSkills').put(skill)
tx.objectStore('schemes').put({id:'s',entry,revision:9})
await new Promise(resolve=>{tx.oncomplete=resolve})
old.close()
const storage = createCalculatorStorage({factory})
const before = await storage.readFullSnapshot()
const original = { type:'zzz-hp-schemes', version:5, dirs:{}, schemes:{ s:entry }, customSkills:skills }
for (const mode of ['merge','replace']) {
  const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(original), {mode,storage})
  assert.match(result.errors.join(), /不兼容/)
  assert.deepEqual(await storage.readFullSnapshot(),before)
}
const v5 = await open()
assert.deepEqual(await read(v5,'customSkills'),skills.slice(0,7))
assert.deepEqual(await read(v5,'schemes'),[{id:'s',entry,revision:9}])
v5.close()
const current = {...entry,teamSlots:[{agentId:skills[3].agentId}],panelState:{},flowVariants:{activeId:'d',variants:[{...variant('d'),slots:[{flow:[{id:'r',skillId:'d',skillSource:'custom',count:1}]},{flow:[]},{flow:[]}]}]}}
const pack = {type:original.type,dirs:{},version:9,schemes:{ s:{...current,customSkills:[skills[3]]} }}
const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), { mode:'replace',storage })
assert.deepEqual(result.errors,[])
storage.close()
const saved = await storage.readFullSnapshot()
assert.equal(Object.values(saved.store.schemes)[0].customSkills[0].damageType,'normal')
assert.equal(Object.values(saved.store.schemes).length,1)
storage.close()
