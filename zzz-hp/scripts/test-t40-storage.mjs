import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { CALCULATOR_STORAGE_SCHEMA } from '../src/utils/calculatorStorage.ts'
import { openCalculatorStorageForSchemeIdentityUpgrade as upgrade } from '../src/utils/calculatorSchemeIdentityMigration.ts'
import { normalizeSkillForWrite } from '../src/utils/skillLibrary.ts'
import { downgradeSkillFormula } from '../src/utils/legacySkillFormulas.ts'
import { importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'

const factory = new IDBFactory()
const open = () => new Promise((resolve,reject) => {
  const request = factory.open('t40', 5)
  request.onupgradeneeded = () => {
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
await assert.rejects(upgrade(factory,'t40',{beforeCommit(){ throw Error('rollback') }}))
const v5 = await open()
assert.deepEqual(await read(v5,'customSkills'),skills.slice(0,7))
let blocked = false
const {database} = await upgrade(factory,'t40',{onBlocked(){blocked=true;v5.close()}})
assert.ok(blocked)
assert.throws(()=>v5.transaction('customSkills','readwrite'))
await assert.rejects(open(),{name:'VersionError'})
assert.deepEqual((await read(database,'customSkills')).map(s=>s.damageType),['pierce','sharpen','normal','normal'])
assert.equal((await read(database,'schemeQuarantine')).length,3)
const [row] = await read(database,'schemes')
assert.equal(row.revision,9)
assert.equal(row.entry.flowVariants.activeId,'a')
assert.equal('baseDamageSource' in row.entry.panelState,false)
assert.deepEqual(row.entry.flowVariants.variants.map(v=>v.kind),['isolated','isolated','isolated','editable','isolated','editable'])
assert.throws(()=>downgradeSkillFormula(skills[3]))
database.close()
const again = await upgrade(factory,'t40')
assert.equal(again.upgrade,null)
assert.deepEqual(await read(again.database,'schemes'),[row])
again.database.close()

for (const damageType of [undefined,'bad','direct']) {
  assert.throws(()=>normalizeSkillForWrite({...skills[0],damageType},null,0),/伤害类型/)
}
const storage = createCalculatorStorage({factory,databaseName:'import-t40'})
const pack = {type:'zzz-hp-schemes',version:4,dirs:{},customSkills:skills,schemes:{'s:/test':entry}}
const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(pack),{mode:'replace',storage,presetGroupIds:[]})
assert.deepEqual(result.errors,[])
const snap = await storage.readFullSnapshot()
const [saved] = Object.values(snap.store.schemes)
assert.equal(saved.flowVariants.activeId,'a')
assert.match(saved.flowVariants.variants[0].reason,/行1 成员1/)
assert.equal(snap.customSkills.find(s=>s.id==='h')?.damageType,'attributeAnomaly')
storage.close()
console.log('PASS T40 浏览器 v5 升级、事务回滚、跨职业保护、隔离、旧连接、旧文件导入')
