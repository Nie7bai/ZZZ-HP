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
test('v7 仅准备自建时保留方案，实际增益依赖自建时留原件', async () => {
  const a = entry('A')
  a.panelState = {}
  const pack = {type:'zzz-hp-schemes',version:7,dirs:{},schemes:{'s:/A':a,'s:/B':entry('B')},
    customSkills:['x','y','unused'].map(skill),skillGroups:[]}
  const frozen = structuredClone(pack)
  const {convertV7SchemePack} = await import('../src/shared/schemeV7Conversion.js')
  const next = convertV7SchemePack(pack)
  assert.equal(next.pack.version,8)
  assert.equal('customSkills' in next.pack,false)
  assert.deepEqual(Object.keys(next.pack.schemes),['s:/A'])
  assert.deepEqual(next.pack.schemes['s:/A'].preparation,[[]])
  assert.deepEqual(next.pack.schemes['s:/A'].customSkills,[])
  assert.deepEqual(next.rejected[0].entry,pack.schemes['s:/B'])
  assert.deepEqual(next.unassigned,pack.customSkills)
  assert.deepEqual(pack,frozen)
})
test('目标来源不能被同号官方定义替代', () => {
  const row=entry('A')
  row.preparation=[[]]
  row.panelState.extraGains[0].effects[0].skillTargets[0].skillSource='custom'
  const result = archive.inspectSchemeFlows(row,archive.buildSkillDirectory([{...skill('y'), source:'preset'}],[]))
  assert.equal(result.entry.panelState.extraGains[0].effects[0].skillTargetsPendingReview,true)
})
