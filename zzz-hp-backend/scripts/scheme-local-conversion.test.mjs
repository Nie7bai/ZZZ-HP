import { test } from 'node:test'
import assert from 'node:assert/strict'
import { convertV6SchemePack } from '../src/shared/schemeV6Conversion.js'
import * as archive from '../src/shared/skillFlowArchive.js'
const skill = id => ({ id, name:id, source:'custom', agentId:'alice', skillTypes:['basic'], damageType:'normal', baseMult:300, multiplierMode:'fixed' })
const entry = name => ({
  name, folder:'', id:'s:/' + name, savedAt:1, teamSlots:[{agentId:'alice'}], slots:[{flow:[]}],
  preparation:[[{id:'p', skillId:'x',skillSource:'custom'}]],
  panelState:{ extraGains:[{id:'g',effects:[{id:'fx',skillTargets:[{kind:'skill',skillId:'y'}]}]}] },
})
test('历史 v6 转换器只输出 v7', () => {
  assert.equal(convertV6SchemePack({type:'zzz-hp-schemes',version:6,schemes:{}}).version,7)
})
test('v7 升级分配备用和仅效果引用，独立草稿不挤走历史剩余项', async () => {
  const pack = {type:'zzz-hp-schemes',version:7,dirs:{},schemes:{'s:/A':entry('A'),'s:/B':entry('B')},
    customSkills:['x','y','z','unused'].map(skill),skillGroups:[]}
  const draft = entry('draft')
  draft.preparation[0][0].skillId='z'
  const frozen = structuredClone(pack)
  const {convertV7SchemePack} = await import('../src/shared/schemeV7Conversion.js')
  const next = convertV7SchemePack(pack, {presetSkills:[],draft})
  assert.equal(next.pack.version,8)
  assert.equal('customSkills' in next.pack,false)
  const [a,b] = Object.values(next.pack.schemes)
  assert.deepEqual(a.customSkills.map(s=>s.id),['x','y'])
  assert.deepEqual(next.draft.customSkills.map(s=>s.id),['y','z'])
  assert.deepEqual(next.unassigned.map(s=>s.id),['unused'])
  const target = a.panelState.extraGains[0].effects[0].skillTargets[0]
  assert.equal(target.skillSource,'custom')
  a.customSkills[0].baseMult = 900
  assert.equal(b.customSkills[0].baseMult,300)
  assert.deepEqual(pack,frozen)
})
test('目标来源不能被同号官方定义替代', () => {
  const row=entry('A')
  row.preparation=[[]]
  row.panelState.extraGains[0].effects[0].skillTargets[0].skillSource='custom'
  const result = archive.inspectSchemeFlows(row,archive.buildSkillDirectory([{...skill('y'), source:'preset'}],[]))
  assert.equal(result.entry.panelState.extraGains[0].effects[0].skillTargetsPendingReview,true)
})
