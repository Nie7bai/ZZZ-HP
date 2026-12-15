import assert from 'node:assert/strict'
import { buildOptimalEvalContext, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { createDefaultAffixDriveDiscMainStats, createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { testAgent, testSlot, makePanel, makePanelCtx, dummyBangboo } from './_effectPipelineHarness.mjs'
const directSkill = {
  id: 'simple', name: 'test', source: 'custom', agentId: 'owner', damageType: 'normal',
  baseMult: 100, multiplierMode: 'fixed', skillTypes: ['basic'],
}
const directPrepared = { id: 'prep-simple', skillId: 'simple', skillSource: 'custom', anomalyPowerAgentId: 'power', triggerAgentId: 'owner' }
const directFlow = [{ id: 'flow-prep-simple', ownerAgentId: 'owner', preparedId: 'prep-simple', count: 1, staggerPhase: 'normal', critMode: 'expected' }]
const directEnemyInput = { level: 60, defense: 953, resistanceType: 'normal', vulnerableMultiplier: 1, staggerMultiplier: 1, specialMultiplier: 1 }

function buildDirectCase(powerProfession, mainSlotIndex, ownerProfession) {
  const owner = testAgent('owner', { element: '风', profession: ownerProfession })
  const power = testAgent('power', { element: '风', profession: powerProfession })
  const agents = [owner, power]
  const panels = {
    owner: makePanel({ hp: 12000, atk: 3000, def: 1000 }),
    power: makePanel({ hp: 9000, atk: 1500, def: 1300 }),
  }
  const teamSlots = agents.map((agent) => testSlot(agent.id))
  const resolved = resolveFlow({ teamSlots, slots: [{ prepared: [directPrepared], flow: directFlow }],
    findSkill: (id) => (id === directSkill.id ? directSkill : null), findSkillGroup: () => null })
  const editor = agents[mainSlotIndex]
  const isMb = editor.profession === '命破'
  const isFengYu = editor.profession === '锋御'
  const baseDamageSource = isMb ? 'pierce' : isFengYu ? 'def' : 'atk'
  const contextInput = {
    isMb, isFengYu, teamSlots, agents, wengines: [], bangboo: dummyBangboo(), bangbooRefine: 1,
    driveDiscs: [], mainSlotIndex, driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
    baseDamageSource, enemyInput: directEnemyInput, activeSlotPanels: panels, hits: resolved.hits, extraGains: [],
  }
  return { agents, panels, resolved, isMb, isFengYu, baseDamageSource, contextInput }
}


for (const ownerProfession of ['强攻','命破','锋御']) {
 for(const [kind,base] of Object.entries({normal:3000,pierce:2100,sharpen:1000})){
  directSkill.damageType=kind
  for(const mainSlotIndex of [0,1]){
   const built=buildDirectCase('锋御',mainSlotIndex,ownerProfession)
   const hit=built.resolved.hits[0]
   const runtime=createBuffCalculationRuntime({contextInput:built.contextInput,externalPanelPolicy:'configured',mainExternal:built.panels[built.agents[mainSlotIndex].id],sourceExtraGains:[],staggerPhase:'normal',globalDamageKind:'direct'})
   const {result,perHit}=runtime.getHitDetail(hit).evaluation
   const score=evaluateAffixCounts(buildOptimalEvalContext(built.contextInput),createEmptyAffixCounts()).grandTotal
   const numeric=runtime.getHitNumbers(hit).perHit
   assert.equal(perHit, { normal:1398, pierce:2153, sharpen:454 }[kind])
   assert.equal(hit.directSubKind,kind)
   assert.equal(result.baseDamage,base)
   assert.equal(result.defenseMultiplier===1,kind==='pierce')
   assert.equal(perHit,numeric)
   assert.equal(perHit,score)
   for (const invalid of [undefined,'direct','bad']) {
     hit.skill.damageType=invalid
     assert.equal(runtime.getHitNumbers(hit),null)
     assert.equal(runtime.getHitDetail(hit),null)
     assert.equal(runtime.getHitBuffPreview(0,hit).contextKind,'unavailable')
     const invalidFlow=buildDirectCase('锋御',mainSlotIndex,ownerProfession).resolved
     assert.equal(invalidFlow.hits.length,0)
     assert.match(invalidFlow.invalidSkillTypes[0],/槽位 1，第 1 行/)
     hit.skill.damageType=kind
     assert.equal(runtime.getHitNumbers(hit).perHit,perHit)
   }
  }
 }
}
console.log('PASS 三职业 × 三公式 × 双编辑槽位及失效和修复')
