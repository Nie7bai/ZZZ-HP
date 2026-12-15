import test from 'node:test'
import assert from 'node:assert/strict'
import { migrateSkillCatalogue } from '../src/shared/skillFormulaMigration.js'
import { requireSkillFormulaVersion } from '../src/middleware/skillFormulaVersion.js'
import { planAgentSkillImport } from '../src/services/nanoka/nanokaSkillMapper.js'
import { assertValidSkillSnapshotDocuments } from '../src/services/skillLibraryService.js'

test('旧客户端禁止进入写入处理器', () => {
  for (const version of [undefined, '0', '2', '1']) {
    let called = false
    const res = {status(code){this.code=code;return this}, json(data){this.data=data}}
    requireSkillFormulaVersion({get: key=>key==='X-Skill-Formula-Version'?version:undefined}, res, ()=>{called=true})
    assert.equal(called,version==='1')
    if (!called) {assert.equal(res.code,409);assert.match(res.data.message,/刷新/)}
  }
})
test('离线转换不重写显式类型及来源修订，跟随项继承，断链保持，重跑无差异', () => {
  const owners = new Map([['m','命破'],['f','锋御']])
  const old = [
    {id:'a',damageType:'normal',agentId:'m',definitionRevision:5},
    {id:'b',damageType:'direct',agentId:'m',cloneRelationMode:'follow',clonedFromSkillId:'a',cloneSourceRevision:4},
    {id:'c',damageType:'direct',agentId:'m',cloneRelationMode:'follow',clonedFromSkillId:'lost'},
    {id:'d',damageType:'direct',agentId:'f'}, {id:'e',damageType:'direct',agentId:''},
    {id:'f',damageType:'disorder',agentId:'m'},
  ]
  const result = migrateSkillCatalogue(old,owners)
  assert.deepEqual(result,old.map((s,i)=>({...s,damageType:['normal','normal','pierce','sharpen','normal','disorder'][i]})))
  assert.deepEqual(migrateSkillCatalogue(result,owners),result)
  assert.throws(()=>migrateSkillCatalogue([{id:'a',agentId:'?',damageType:'direct'}],owners),/缺少/)
  for (const damageType of [undefined,'direct','bad']) {
    assert.throws(()=>assertValidSkillSnapshotDocuments([{id:'x',name:'x',damageType,multiplierMode:'fixed',baseMult:100}]),/伤害类型/)
  }
})
test('采集预填使用角色职业，复扫保护显式普通直伤',()=>{
  const detail = {skill:{basic:{description:[{name:'普通攻击：先声',param:[
    {name:'伤害倍率',param:{101:{damage_percentage:15000}}},
  ]}]}}}
  for(const [profession,type] of [['命破','pierce'],['锋御','sharpen'],['强攻','normal']]){
    const agent={id:'test-agent',profession}
    const {create:[doc]}=planAgentSkillImport({agent,detail})
    assert.equal(doc.damageType,type)
    const existingSkills=[{...doc,damageType:'normal'}]
    const plan=planAgentSkillImport({agent,detail,existingSkills})
    assert.equal(plan.create.length,0)
    assert.equal(plan.skipSame[0].id,doc.id)
    assert.equal(existingSkills[0].damageType,'normal')
  }
})
