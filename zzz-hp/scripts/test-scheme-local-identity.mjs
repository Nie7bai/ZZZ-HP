import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { SCHEME_PACK_VERSION } from '@shared/schemeValidation.js'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { importDamageCalcHistoryIntoStorage, exportDamageCalcHistoryFromStorage } from '../src/utils/damageCalcHistory.ts'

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
  const result = await useSharedSchemeIntoStorage({version:8,id:'preset',name:'个人',folder:'',payload}, {storage})
  assert.equal(result.added,1)
  assert.equal((await storage.readFullSnapshot()).schemeList.length,2)
})
storage.close()
assert.deepEqual(failures, [])
