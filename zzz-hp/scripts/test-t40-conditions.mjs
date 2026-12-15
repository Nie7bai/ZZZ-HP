import assert from 'node:assert/strict'
import { eventFixture } from './_eventElementHarness.mjs'
import { testAgent, makePanel } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { evaluateSkillFlowHit } from '../src/utils/skillFlowCalculation.ts'

function calculate(mode,damageType,profession,conditions,applyProfession, checkRow=false) {
  const effect = createEmptyBuffEffect({id:checkRow?'fixed':'final',kind:'fixed',stat:'finalDmgBonus',value:checkRow?50:25,
    enabledDefault:true,applyTarget:'team',conditions,applyProfession})
  const fixture = eventFixture({
    mode,damageType,effects:[effect],agents:[testAgent('owner',{profession,element:damageType==='radiance'?'流明':'风'}),testAgent('power',{element:'电'})],
    skillDefinition:{baseMult:100,multiplierMode:'fixed'},
    panels:{owner:makePanel({hp:12000,atk:3000,def:1000,mastery:400}),power:makePanel({atk:2000,mastery:100})},
  })
  const [first,hit] = fixture.hits
  if(checkRow){
    const disabled=evaluateSkillFlowHit(fixture.context,null,first,true)
    assert.equal(disabled.result.finalDmgMultiplier,1)
    assert.ok(!disabled.effectRecords.some(r=>r.stat==='finalDmgBonus' && r.usedInputs?.length))
    const active=evaluateSkillFlowHit(fixture.context,null,hit)
    assert.ok(Math.abs(active.perHit-disabled.perHit*1.5)<=1)
  }
  const detail = evaluateSkillFlowHit(fixture.context,null,hit,true)
  assert.ok(detail,damageType)
  assert.equal(detail.perHit,evaluateSkillFlowHit(fixture.context,null,hit).perHit)
  return {damage:detail.perHit,zone:detail.result.finalDmgMultiplier,
    used:detail.effectRecords.some(r=>r.stat==='finalDmgBonus' && r.usedInputs?.length>0)}
}

const direct = ['normal','pierce','sharpen']
for(const mode of ['ordinary','extra-team']) {
  for(const type of direct) for(const profession of ['强攻','命破','锋御']) {
    const off=calculate(mode,type,profession,{},'异常')
    for (const target of [...direct,null]) for(const required of ['命破',null]) {
      const on=calculate(mode,type,profession,target?{damageTypes:[target]}:{},required)
      const match=(!target || target===type) && (!required || required===profession)
      const label=[mode,profession,type,target,required].join('/')
      assert.equal(on.zone,match?1.25:1,label)
      assert.equal(on.used,match,label)
      assert.ok(Math.abs(on.damage-off.damage*on.zone)<=1,label)
    }
  }
  for(const type of ['attributeAnomaly','anomalyRelease','turbulence','radiance','disorder','additionalDamage']){
    const on=calculate(mode,type,'命破',{},null,true)
    assert.equal(on.zone,1.5,mode+'/'+type)
    assert.ok(on.used,mode+'/'+type)
  }
}
console.log('PASS T40 三种直伤的类型与职业条件交集、六类异常最终伤害来源，普通与额外两条路径')
