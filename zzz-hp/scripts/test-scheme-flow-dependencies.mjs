import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { createPinia, disposePinia } from 'pinia'
import { useCalculatorBuffStore } from '../src/stores/calculatorBuffs.ts'
import { SCHEME_STORE_VERSION } from '../src/types/damageCalcHistory.ts'
import { schemeContentFingerprint } from '../src/utils/schemePack.ts'
import { getDefaultCalculatorStorage, createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import {
  buildDamageCalcHistoryPack, previewSchemeImport, importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage,
} from '../src/utils/damageCalcHistory.ts'
import { resolveFlow, resolveSkillPreviews } from '../src/utils/resolvedHit.ts'
import { activeSchemeSlots, slotsWithSharedPreparation } from '../src/utils/skillFlowVariants.ts'

const skill = { id: 's', name: '出招', agentId: 'yixuan', source: 'custom', damageType: 'normal',
  baseMult: 123, multiplierMode: 'fixed', skillTypes: ['basic'] }
const localSkill = { ...skill, id: 'local', name: '本机招式', baseMult: 777 }
const spare = { ...skill, id: 'x', name: '备用招式', baseMult: 456 }
const otherSpare = { ...spare, baseMult: 999 }

function slots(used) {
  return [{ flow: [{ id: 'strike', count: 1, skillId: used.id, skillSource: used.source, ownerAgentId: used.agentId }] }]
}

// 先用正式写出器生成合法文件，问题样本只改变待测引用或依赖。
function pack(name, flows, customSkills) {
  const entry = { id: name, name, folder: '', savedAt: 1, order: 0,
    teamSlots: [{ agentId: skill.agentId }], customSkills, panelState: {}, ...flows }
  return buildDamageCalcHistoryPack({
    store: { version: SCHEME_STORE_VERSION, dirs: {}, schemes: { [name]: entry } },
    currentSchemeId: name,
  })
}

const single = (used = skill) => pack('来件', { slots: slots(used) }, [used])

async function importAndReopen(t, mode, incoming, {
  presetSkills = [], local = pack('本机', { slots: slots(localSkill) }, [localSkill]),
} = {}) {
  globalThis.indexedDB = new IDBFactory()
  const storage = getDefaultCalculatorStorage()
  const pinia = createPinia()
  t.after(() => {
    storage.close()
    disposePinia(pinia)
    delete globalThis.indexedDB
  })
  const options = { storage, presetSkills }
  const seed = await importDamageCalcHistoryIntoStorage(JSON.stringify(local), { ...options, mode: 'replace' })
  assert.deepEqual(seed.errors, [])
  const before = await storage.readFullSnapshot()
  assert.equal(before.store.schemes[before.currentSchemeId].name, '本机')
  const payload = incoming.schemes[incoming.currentId]
  const preview = await previewSchemeImport(JSON.stringify(incoming), { ...options, mode: mode === 'shared' ? 'merge' : mode })
  assert.deepEqual(await storage.readFullSnapshot(), before)
  const report = mode === 'shared'
    ? await useSharedSchemeIntoStorage({ version: incoming.version, id: 'shared', name: payload.name, folder: '', payload,
      dependencies: {} }, options)
    : await importDamageCalcHistoryIntoStorage(JSON.stringify(incoming), { ...options, mode })
  assert.deepEqual(report.errors, preview.errors)
  storage.close()
  const after = await storage.readFullSnapshot()
  const catalog = useCalculatorBuffStore(pinia)
  catalog.presetSkills = presetSkills
  const entry = Object.values(after.store.schemes).find(item => item.name === payload.name)
  catalog.replaceWorkingSkills(entry?.customSkills ?? [])
  const optionsFor = slots => ({ slots, teamSlots: entry.teamSlots, findSkill: catalog.findSkill })
  const active = entry && optionsFor(activeSchemeSlots(entry))
  return { before, after, report, catalog, entry, optionsFor, active }
}

function assertRejected({ before, after, report, catalog, active }, reason) {
  const result = active && resolveFlow(active)
  const evidence = { added: report.added, errors: report.errors,
    stored: Object.values(after.store.schemes).map(entry => entry.name), hits: result?.hits.map(hit => hit.id),
    missing: result?.missingSkillIds, record: catalog.findSkillRecord(skill.id)?.id,
    available: catalog.findSkill(skill.id)?.id ?? null, relation: catalog.skillRelationState(skill.id) }
  const errors = report.errors.join('；')
  assert.match(errors, reason, JSON.stringify(evidence))
  assert.match(errors, /槽位?\s*1/)
  assert.match(errors, /strike/)
  assert.equal(report.added, 0)
  assert.deepEqual(after, before)
}

function assertStrike(options, expected) {
  const result = resolveFlow(options)
  assert.deepEqual(result.missingSkillIds, [])
  assert.deepEqual(result.hits.map(hit => [hit.id, hit.skill.id, hit.skill.baseMult]),
    [['strike', expected.id, expected.baseMult]])
}

for (const [label, breakReference, reason] of [
  ['缺少来源', slot => { delete slot.flow[0].skillSource }, /来源/],
  ['缺少招式编号', slot => { delete slot.flow[0].skillId }, /招式编号/],
]) {
  await test('唯一出招的' + label + '时保留原库和选择', async t => {
    const incoming = single()
    breakReference(incoming.schemes[incoming.currentId].slots[0])
    assertRejected(await importAndReopen(t, 'replace', incoming), reason)
  })
}

const source = { ...skill, id: 'origin', name: '源招式', source: 'preset', baseMult: 321, definitionRevision: 'rev' }
const follow = { ...skill, creationSource: 'clone', cloneRelationMode: 'follow', clonedFromSkillId: source.id }
const snapshot = { ...follow, cloneRelationMode: 'snapshot', cloneSourceRevision: source.definitionRevision }

for (const mode of ['replace', 'shared']) {
  await test(mode + ' 明确的 custom 引用和合法定义重开后正常出招', async t => {
    const { report, active } = await importAndReopen(t, mode, single())
    assert.deepEqual(report.errors, [])
    assertStrike(active, skill)
  })
  await test(mode + ' 出招来源 CUSTOM 不能接到同号 custom 定义', async t => {
    const incoming = single()
    incoming.schemes[incoming.currentId].slots[0].flow[0].skillSource = 'CUSTOM'
    const outcome = await importAndReopen(t, mode, incoming)
    assertRejected(outcome, /来源.*(?:非法|无效|错误|不合法|必须)|非法来源/)
    assert.match(outcome.report.errors.join(), /CUSTOM/)
  })
  await test(mode + ' 跟随副本有记录但缺源，拒绝写入并指出源编号', async t => {
    const outcome = await importAndReopen(t, mode, single(follow))
    assertRejected(outcome, /源招式|跟随源|克隆源|源定义/)
    assert.match(outcome.report.errors.join(), /origin/)
  })
  await test(mode + ' 跟随副本重开后使用源倍率', async t => {
    const { report, active, catalog } = await importAndReopen(t, mode, single(follow), { presetSkills: [source] })
    assert.deepEqual(report.errors, [])
    assert.equal(catalog.skillRelationState(skill.id), 'following')
    assertStrike(active, { ...follow, baseMult: source.baseMult })
  })
  await test(mode + ' 快照缺源仍可用并保留缺源提示', async t => {
    const { report, active, catalog } = await importAndReopen(t, mode, single(snapshot))
    assert.deepEqual(report.errors, [])
    assert.equal(catalog.skillRelationState(skill.id), 'missing')
    assertStrike(active, snapshot)
  })
}

function variant(id, used) {
  return { kind: 'editable', id, name: id, slots: slots(used) }
}

for (const [label, includeSecond, includeDefinition] of [
  ['备用缺定义不阻断本套', false, false],
  ['仅隔离实际使用缺失招式的另一套', true, false],
  ['合法备用可调用来件定义', true, true],
]) {
  await test('合并时本机其他方案有同号自建招式，' + label, async t => {
    const local = pack('本机', { slots: slots(localSkill) }, [localSkill, otherSpare])
    const variants = [variant('正常套', skill)]
    if (includeSecond) variants.push(variant('另一套', spare))
    const preparation = [[{ id: 'p', skillId: skill.id, skillSource: skill.source },
      { id: 'standby', skillId: spare.id, skillSource: spare.source }]]
    const incoming = pack('来件', { preparation, flowVariants: { activeId: '正常套', variants } }, [skill, spare])
    if (!includeDefinition) incoming.schemes[incoming.currentId].customSkills = [skill]
    const { report, entry, catalog, active, optionsFor, after } = await importAndReopen(t, 'merge', incoming, { local })
    assert.deepEqual(report.errors, [])
    assert.equal(entry.flowVariants.activeId, '正常套')
    assertStrike(active, skill)
    const original = Object.values(after.store.schemes).find(item => item.name === '本机')
    assert.equal(original.customSkills.find(item => item.id === spare.id).baseMult, otherSpare.baseMult)
    assert.equal(catalog.findSkillRecord(spare.id)?.baseMult, includeDefinition ? spare.baseMult : undefined)
    const [first, second] = entry.flowVariants.variants
    const standby = entry.preparation[0].find(item => item.id === 'standby')
    if (includeDefinition) {
      assert.equal(standby.skillId, spare.id)
      assertStrike(optionsFor(second.slots), { ...spare, id: standby.skillId })
    } else {
      assert.equal(standby, undefined)
      assert.deepEqual(resolveSkillPreviews({ ...active, slots: slotsWithSharedPreparation(active.slots, entry.preparation) }).map(hit => hit.skill.id), [skill.id])
      const attempt = structuredClone(first.slots)
      attempt[0].flow[0].skillId = spare.id
      assert.deepEqual(resolveFlow(optionsFor(attempt)).hits, [])
      if (includeSecond) {
        assert.equal(second.kind, 'isolated')
        assert.match(second.reason, /缺少|缺失|不存在/)
        assert.match(second.reason, /\bx\b/)
        assert.deepEqual(JSON.parse(second.rawJson), variants[1])
        assert.match(report.isolatedFlowWarnings.join(), /另一套/)
      }
    }
  })
}

const { buildSkillDirectory, inspectFlowReferences, inspectSchemeFlows } = await import('../../zzz-hp-backend/src/shared/skillFlowArchive.js')

await test('正常出招不生成报错位置，引用和类型错误仍能按原行定位', () => {
  const entry = Object.values(single().schemes)[0]
  const row = entry.slots[0].flow[0]
  const args = { ...entry, findSkill: () => skill }
  const inspect = find => inspectFlowReferences(entry.slots, entry.teamSlots, find, entry.name)
  const healthy = inspect(args.findSkill)
  assert.equal(healthy.reason, '')
  assert.equal(healthy.required[0].where, '')
  assert.equal(healthy.required[0].row, row)
  assertStrike(args, skill)

  const missing = inspect(() => null)
  assert.match(missing.required[0].where, /来件 槽位 1 行1「strike」 招式 s（custom）/)
  assert.match(missing.reason, /行1.*strike.*缺少可用招式/)
  const invalid = resolveFlow({ ...args, findSkill: () => ({ ...skill, damageType: 'wrong' }) })
  assert.match(invalid.invalidSkillTypes[0], /槽位 1 行1.*strike.*伤害类型无效/)
  assert.equal(invalid.hits.length, 0)

  const duplicate = inspectFlowReferences([entry.slots[0], { flow: [{ ...row }] }], entry.teamSlots, args.findSkill)
  assert.match(duplicate.reason, /槽位 2 第 1 行.*strike.*槽位 1 第 1 行重复/)
})

await test('计伤与存档均拒绝异常次数，合法零次可用',()=>{
  const directory=buildSkillDirectory([], [skill])
  for(const count of [-1,1.3,0,1]){
    const entry=Object.values(single().schemes)[0]
    entry.slots[0].flow[0].count=count
    const inspected=inspectSchemeFlows(entry,directory)
    const hit=resolveFlow({...entry,findSkill:id=>directory.available.get(id)})
    assert.equal(Boolean(inspected.blockingReason), count===-1||count===1.3)
    assert.equal(!!hit.referenceProblem,!!inspected.blockingReason)
  }
})
await test('断源跟随在计算、恢复和发布都保留相同原因，草稿仍能补录',()=>{
  const entry=Object.values(single().schemes)[0]
  const directory=buildSkillDirectory([], [follow])
  const report=inspectSchemeFlows(entry,directory)
  const hit=resolveFlow({...entry,findSkill:directory.lookup ?? (id=>directory.available.get(id))})
  assert.match(hit.referenceProblem,/源招式 origin/)
  assert.ok(report.blockingReason.includes('源招式 origin'))
  assert.equal(report.editableArchive.variants[0].kind,'editable')
  assert.equal(report.entry.flowVariants.variants[0].kind,'isolated')
})

for (const mode of ['merge', 'replace', 'shared']) {
  await test(mode + ' 不把合法的自建招式 ID 当成旧属性名改写', async t => {
    const named = { ...skill, id: 'anomalyDmgBonus', name: 'anomalyDmgBonus' }
    const { report, active, catalog } = await importAndReopen(t, mode, single(named))
    assert.deepEqual(report.errors, [])
    assertStrike(active, named)
    assert.equal(catalog.findSkill(named.id)?.name, named.name)
  })
}

await test('方案指纹按原招式 ID 区分内容，不借改名合并不同出招', () => {
  const entry = id => ({ slots: slots({ ...skill, id }), teamSlots: [{ agentId: skill.agentId }] })
  assert.notEqual(schemeContentFingerprint(entry('anomalyDmgBonus')),
    schemeContentFingerprint(entry('attributeAnomalyDmgBonus')))
})

await test('预览后跟随源倍率改变，确认时不能用新倍率直接写入，重新预览后才可提交', async t => {
  const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'preset-version' })
  t.after(() => storage.close())
  const options = { mode: 'replace', storage, presetSkills: [{ ...source }] }
  const json = JSON.stringify(single(follow))
  const preview = await previewSchemeImport(json, options)
  assert.deepEqual(preview.errors, [])
  const before = await storage.readFullSnapshot()
  options.presetSkills[0].baseMult += 1
  const changed = await importDamageCalcHistoryIntoStorage(json, { ...options, expected: preview.expected })
  assert.match(changed.errors.join(), /招式目录已变化/)
  storage.close()
  assert.deepEqual(await storage.readFullSnapshot(), before)
  const next = await previewSchemeImport(json, options)
  assert.deepEqual(next.errors, [])
  const ok = await importDamageCalcHistoryIntoStorage(json, { ...options, expected: next.expected })
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.added, 1)
})

await test('专属招式按所属槽校验，允许公共招式，备用不可借用其他角色专属招式', () => {
  const wrong = { ...skill, agentId: 'billy' }
  const entry = Object.values(single().schemes)[0]
  for (const def of [wrong, { ...skill, agentId: '' }, skill]) {
    const directory = buildSkillDirectory([], [def])
    const args = { ...entry, findSkill: directory.lookup }
    const inspected = inspectSchemeFlows(entry, directory)
    const resolved = resolveFlow(args)
    if (def === wrong) {
      assert.match(inspected.blockingReason, /billy.*yixuan|yixuan.*billy/)
      assert.match(resolved.referenceProblem, /billy.*yixuan|yixuan.*billy/)
      const preparation = [[{ id: 'p', skillId: skill.id, skillSource: 'custom' }]]
      assert.deepEqual(resolveSkillPreviews({ ...args, slots: slotsWithSharedPreparation(entry.slots, preparation) }), [])
      assert.deepEqual(resolved.hits, [])
    } else {
      assert.equal(inspected.blockingReason, '')
      assertStrike(args, def)
    }
  }
})

await test('异放指定离队的强度提供者，不能用另一个正常招式生成完整结论', () => {
  const release = { ...skill, id: 'r', damageType: 'anomalyRelease' }
  const directory = buildSkillDirectory([], [skill, release])
  const entry = Object.values(single().schemes)[0]
  const slot = entry.slots[0]
  slot.flow.push({ id: 'release', count: 1, skillId: release.id, skillSource: 'custom', anomalyPowerAgentId: 'out' })
  const args = { ...entry, findSkill: directory.lookup }
  assert.match(inspectSchemeFlows(entry, directory).blockingReason, /release.*提供者.*out/)
  const partial = resolveFlow(args)
  assert.match(partial.referenceProblem, /release.*提供者.*out/)
  assert.deepEqual(partial.hits.map(hit => hit.id), ['strike'])
  assert.deepEqual(partial.missingSkillIds, [], '离队和缺少招式是两类不同的问题')
  assert.deepEqual(partial.buffConfigurationHits.map(hit => hit.id), ['strike', 'release'])
  assert.equal(partial.buffConfigurationHits[0], partial.hits[0])
  assert.deepEqual(partial.buffConfigurationHits[1].actorSlots, { owner: 0, powerProvider: null, anomalyTrigger: 0 })
  slot.flow[1].anomalyPowerAgentId = skill.agentId
  assert.equal(inspectSchemeFlows(entry, directory).blockingReason, '')
  assert.equal(resolveFlow(args).hits.length, 2)
  slot.flow[1].triggerAgentId = 'not-in-team'
  assert.match(resolveFlow(args).referenceProblem, /release.*触发者.*not-in-team/)
  slot.flow[1].count = 0
  assert.equal(inspectSchemeFlows(entry, directory).blockingReason, '')
  assert.equal(resolveFlow(args).hits.length, 2)
  for (const broken of [{ ownerAgentId: 'wrong' }, { skillId: 'missing' }, { memberOverrides: [] }]) {
    const invalid = { ...slot.flow[1], count: 1, ...broken }
    const result = resolveFlow({ ...args, slots: [{ flow: [invalid] }] })
    assert.ok(result.referenceProblem)
    assert.deepEqual(result.buffConfigurationHits, [], '招式或出手引用异常时不借用槽位配置')
  }
})

await test('共用方案的离队引用仍阻断写入，重开保留原库', async t => {
  const incoming = single({ ...skill, damageType: 'anomalyRelease' })
  incoming.schemes[incoming.currentId].slots[0].flow[0].triggerAgentId = 'gone'
  assertRejected(await importAndReopen(t, 'shared', incoming), /触发者.*gone/)
})

for (const mode of ['merge', 'replace']) {
  await test(mode + ' 离队行只能在编辑时查看增益，导入重开仍隔离坏流程并保留原件', async t => {
    const release = { ...skill, id: 'release', damageType: 'anomalyRelease' }
    const variants = [variant('正常套', skill), variant('离队套', release)]
    const incoming = pack('含离队流程', { flowVariants: { activeId: '正常套', variants } }, [skill, release])
    const broken = incoming.schemes[incoming.currentId].flowVariants.variants[1]
    broken.slots[0].flow[0].triggerAgentId = 'gone'
    const original = structuredClone(broken)
    const { entry, report, active } = await importAndReopen(t, mode, incoming)
    assert.deepEqual(report.errors, [])
    assertStrike(active, skill)
    const isolated = entry.flowVariants.variants[1]
    assert.equal(isolated.kind, 'isolated')
    assert.match(isolated.reason, /触发者.*gone/)
    assert.deepEqual(JSON.parse(isolated.rawJson), original)
  })
}

for (const mode of ['merge', 'replace']) {
  await test(mode + ' 同包的坏出招阻止整包导入，修正后可导入 A/B/C，不借用本机同号招式', async t => {
    const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: mode })
    t.after(() => storage.close())
    const seeded = await importDamageCalcHistoryIntoStorage(JSON.stringify(single(spare)), { storage, mode: 'replace' })
    assert.equal(seeded.added, 1)
    const incoming = single()
    const raw = incoming.schemes[incoming.currentId]
    const broken = { ...raw, id: 'B', name: 'B', slots: slots(spare) }
    incoming.schemes = { A: { ...raw, id: 'A', name: 'A' }, B: broken,
      C: { ...raw, id: 'C', name: 'C', selectedBangbooId: 'other' } }
    incoming.currentId = 'A'
    const json = JSON.stringify(incoming)
    const before = await storage.readFullSnapshot()
    const preview = await previewSchemeImport(json, { storage, mode })
    assert.match(preview.errors.join(), /B.*strike.*缺少.*x/)
    const refused = await importDamageCalcHistoryIntoStorage(json, { storage, mode })
    assert.deepEqual(refused.errors, preview.errors)
    assert.equal(refused.added, 0)
    storage.close()
    assert.deepEqual(await storage.readFullSnapshot(), before)
    broken.customSkills = [{ ...spare, baseMult: 888 }]
    const corrected = JSON.stringify(incoming)
    const retry = await previewSchemeImport(corrected, { storage, mode })
    assert.deepEqual(retry.errors, [])
    const result = await importDamageCalcHistoryIntoStorage(corrected, { storage, mode, expected: retry.expected })
    assert.deepEqual(result.errors, [])
    assert.equal(result.added, 3)
    storage.close()
    const stored = Object.values((await storage.readFullSnapshot()).store.schemes)
    assert.equal(stored.find(item => item.name === 'B').customSkills[0].baseMult, 888)
  })
}

await test('坏的环境选择不能覆盖当前草稿，合法同形表能往返',async t=>{
  const storage = createCalculatorStorage({ factory:new IDBFactory(), databaseName:'env' })
  t.after(()=>storage.close())
  const base = single()
  const checks = { team: [{sourceKey:'k',effects:[{id:'e',stacks:0,enabled:false,manual:true}]}], bySlot: {} }
  base.schemes[base.currentId].envBuffChecks = checks
  const options = { storage, mode:'replace' }
  assert.equal((await importDamageCalcHistoryIntoStorage(JSON.stringify(base),options)).added,1)
  const before = await storage.readFullSnapshot()
  assert.deepEqual(before.store.schemes[before.currentSchemeId].envBuffChecks, checks)
  for (const broken of [{}, {team:[{}],bySlot:{}}, {...checks,bySlot:{3:[]}},
    {team:[],bySlot:{0:[{sourceKey:'k',effects:[{id:'e',manual:true,enabled:'false'}]}]}}]) {
    const incoming = structuredClone(base)
    incoming.schemes[incoming.currentId].envBuffChecks = broken
    const json = JSON.stringify(incoming)
    const preview = await previewSchemeImport(json,options)
    assert.match(preview.errors.join(), /环境/)
    const result = await importDamageCalcHistoryIntoStorage(json,options)
    assert.match(result.errors.join(), /环境/)
    await assert.rejects(storage.saveWorkingDraftV4({draft:incoming.schemes[incoming.currentId],expectedDraftRevision:before.draftRevision}),/环境/)
    storage.close()
    assert.deepEqual(await storage.readFullSnapshot(),before)
  }
})

await test('乙先改草稿或新建方案，甲的旧页面不能用预览时读到的最新版本换掉乙的资料', async t => {
  const factory = new IDBFactory()
  const open = () => createCalculatorStorage({ factory, databaseName:'stale-replace' })
  const a = open(), b = open()
  t.after(()=>{a.close();b.close()})
  const expected = await a.readVersion()
  const json = JSON.stringify(single())
  const preview = mode=>previewSchemeImport(json,{storage:a,mode,expected})
  await b.saveWorkingDraftV4({draft:{savedAt:1,customSkills:[],slots:[],teamSlots:[],panelState:{}},expectedDraftRevision:0})
  const draftOnly = await b.readFullSnapshot()
  assert.match((await preview('replace')).errors.join(), /草稿/)
  assert.deepEqual((await preview('merge')).errors,[])
  assert.deepEqual(await a.readFullSnapshot(), draftOnly)
  await importDamageCalcHistoryIntoStorage(json,{storage:b,mode:'merge'})
  const latest = await b.readFullSnapshot()
  for(const mode of ['merge','replace']) {
    assert.match((await preview(mode)).errors.join(),/目录/)
    assert.deepEqual((await previewSchemeImport(json,{storage:a,mode,expected:await a.readVersion()})).errors,[])
  }
  a.close()
  assert.deepEqual(await a.readFullSnapshot(),latest)
})
