import { convertV8SchemePack } from '../src/shared/schemeV8Conversion.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { teamSlotStructureIssue } from '../src/shared/schemeValidation.js'

test('角色编号在一支队中唯一，空位可以重复，显示真实位置', () => {
  const check = (...ids) => teamSlotStructureIssue({ teamSlots: ids.map(agentId => ({ agentId })) })
  assert.equal(check(), '')
  assert.equal(check('A', null, 'B'), '')
  assert.equal(check('', undefined, null), '')
  assert.match(check('A', '', 'A'), /A.*1.*3/)
  assert.match(check('B', 'B', 'B'), /B.*1.*2.*3/)
})

const stats = { hp: 2250, atk: 0, def: 0, critRate: 0, critDmg: 0, dmgBonus: 0, pen: 0, penRate: 0, mastery: 0 }
const panels = () => ({
  active: 'imported', importedPanel: { ...stats, atk: 2500, impact: null }, importedConvertBaked: { critRate: 12 },
  affixDerivedPanel: { ...stats, atk: 2200 }, affixCounts: { critRate: 0, critDmg: 8 },
  affixDriveDiscMainStats: { slot4MainStat: 'critRate' },
})

test('新格式拒绝混存、空槽配置、非法面板、越界技能，允许缺省与零', () => {
  const check = slot => teamSlotStructureIssue({ teamSlots: [slot] })
  const valid = { agentId: 'A', rank: 3, panelSources: panels(), skillTalentLevels: { basic: 3 } }
  assert.equal(check(valid), '')
  assert.equal(check({ ...valid, panelSources:{active:'imported',importedPanel:{...stats,directDmgMult:undefined}} }), '')
  for (const key of ['importedPanel', 'affixDerivedPanel']) {
    for (const empty of [{},{impact:null},{energyRegen:null,anomalyControl:null}]) {
      assert.match(check({ ...valid, panelSources:{...panels(),[key]:empty} }), /槽位 1.*(直录|词条)面板缺少生命值.*攻击力.*精通/)
    }
    assert.match(check({ ...valid, panelSources:{...panels(),[key]:{hp:2250}} }), /槽位 1.*攻击力.*暴击率/)
    for (const missing of Object.keys(stats)) {
      assert.match(check({ ...valid, panelSources:{...panels(),[key]:{...stats,[missing]:undefined}} }), /槽位 1.*缺少/)
    }
  }
  for (const slot of [
    { ...valid, agentId: '' }, { ...valid, skillTalentLevels: { basic: 2 } },
    { ...valid, skillTalentLevels: { basic: 15 } }, { ...valid, affixCounts: {} },
    ...[{ active: 'other' }, { importedPanel: { atk: '100' } }, { importedPanel: { atk: NaN } }, { affixCounts: { critDmg: -1 } },
      { importedConvertBaked: { critRate: null } }, { affixDriveDiscMainStats: { slot6MainStat:'critRate' } }]
      .map(patch => ({ ...valid, panelSources: { ...panels(), ...patch } })),
  ]) assert.match(check(slot), /槽位 1/)
  assert.ok(teamSlotStructureIssue({ teamSlots: [], slotPanels: {} }))
  assert.ok(teamSlotStructureIssue({ teamSlots: [], panelState: { skillTalentLevelsByAgent: {} } }))
})

const v8 = name => ({
  name, id: name, savedAt: 1, slots: [{ flow: [] }], customSkills: [],
  teamSlots: [{ agentId: 'B' }, {}, { agentId: 'A' }],
  slotPanels: { A: panels(), LEFT: panels() },
  panelState: { skillTalentLevelsByAgent: { A: { basic: 8 }, B: { special: 2 }, LEFT: { assist: 5 } } },
})

test('v8 只给原槽转移在队记录，重复与混存原件报错留档，输入不变', async () => {
  const good = v8('good')
  const bad = v8('bad')
  bad.teamSlots[0].agentId = 'A'
  const mixed = v8('mixed')
  mixed.teamSlots[0].panelSources = panels()
  const raw = { type: 'zzz-hp-schemes', version: 8, currentId: 'bad', schemes: { good, bad, mixed } }
  const before = structuredClone(raw)
  const { pack, notices, rejected } = await convertV8SchemePack(raw)
  assert.deepEqual(raw, before)
  assert.equal(pack.version, 9)
  assert.equal(pack.currentId, null)
  assert.deepEqual(Object.keys(pack.schemes), ['good'])
  assert.deepEqual(pack.schemes.good.teamSlots, [
    { agentId:'B', skillTalentLevels:{ special:2 } }, {},
    { agentId:'A', panelSources:panels(), skillTalentLevels:{ basic:8 } },
  ])
  assert.doesNotMatch(JSON.stringify(pack), /LEFT|slotPanels|skillTalentLevelsByAgent/)
  assert.match(notices.join(' '), /LEFT/)
  assert.deepEqual(rejected.map(r => r.entry), [bad, mixed])
  assert.match(rejected[0].reason, /A.*1.*3/)
})

test('v8 没有可选流程时保留具体行错误，不提示或调用改选', async () => {
  const invalid = { id: 'bad', name: '坏套', kind: 'editable', slots: [
    { flow: [{ id: 'r1', skillId: {}, skillSource: 'preset', count: 1 }] },
  ] }
  for (const activeId of [null, 'lost', 'bad']) {
    const entry = v8('旧方案')
    delete entry.slots
    entry.flowVariants = { activeId, variants: [invalid] }
    const input = { type: 'zzz-hp-schemes', version: 8, schemes: { entry } }
    const { rejected } = await convertV8SchemePack(input, { chooseFlow: () => assert.fail('没有可用套') })
    assert.match(rejected[0].reason, /没有可用流程/)
    assert.match(rejected[0].reason, /坏套.*槽位 1.*r1.*招式编号/)
    assert.doesNotMatch(rejected[0].reason, /选择可用流程/)
    assert.deepEqual(rejected[0].entry, entry)
  }
})

test('v8 当前编号重复时只提示重复，改选可用套后逐份保留同号流程', async () => {
  const a = { id: 'dup', name: '甲', kind: 'editable', slots: [
    { flow: [{ id: 'a1', skillId: 'a', skillSource: 'preset', count: -1 }] },
  ] }
  const b = { id: 'dup', name: '乙', kind: 'editable', slots: [] }
  const ok = { id: 'ok', name: '丙', kind: 'editable', slots: [] }
  const reasons = new Set()
  for (const variants of [[a, b, ok], [b, a, ok]]) {
    const entry = v8('旧方案')
    delete entry.slots
    entry.flowVariants = { activeId: 'dup', variants }
    const input = { type: 'zzz-hp-schemes', version: 8, schemes: { entry } }
    const { rejected } = await convertV8SchemePack(input)
    reasons.add(rejected[0].reason)
    const { pack } = await convertV8SchemePack(input, { chooseFlow: () => 'ok' })
    const archive = pack.schemes.entry.flowVariants
    assert.equal(archive.activeId, 'ok')
    assert.deepEqual(archive.variants.slice(0, 2).map(v => JSON.parse(v.rawJson)), variants.slice(0, 2))
    assert.match(archive.variants.find(v => v.name === '甲').reason, /a1.*次数/)
  }
  assert.equal(reasons.size, 1)
  assert.match([...reasons][0], /流程编号重复/)
  assert.doesNotMatch([...reasons][0], /次数|a1/)
})

test('v8 损坏的引用说明、增益名称或效果编号只影响对应方案', async () => {
  const invalid = {toString:'invalid'}
  const cases = [
    [{ slots:[{flow:[{id:'x', skillId:'p', skillSource:'preset', count:1, unboundReason:invalid}]}] }, /槽位 1.*未绑定/],
    [{ panelState:{extraGains:[{name:invalid,effects:[{}]}]} }, /额外增益.*名称/],
    [{ panelState:{extraGains:[{name:'支援',effects:[{id:invalid}]}]} }, /支援.*效果.*编号/],
  ]
  for (const [patch, reason] of cases) {
    const bad = { ...v8('坏'), ...patch }
    const {pack,rejected} = await convertV8SchemePack({type:'zzz-hp-schemes',version:8,schemes:{bad,good:v8('好')}})
    assert.deepEqual(Object.keys(pack.schemes), ['good'])
    assert.deepEqual(rejected[0].entry, bad)
    assert.match(rejected[0].reason, reason)
  }
})

test('v8 自建招式损坏按方案拒收并指向招式，原件和其他方案保持可用', async () => {
  const invalid = {toString:'invalid'}
  const skill = { id:'bad-skill', name:'测试', agentId:'A', source:'custom', damageType:'normal', multiplierMode:'fixed', baseMult:10 }
  const cases = [
    [{multiplierMode:'invalid'}, /bad-skill.*倍率模式无效/],
    [{baseMult:invalid}, /bad-skill.*固定倍率/],
    [{id:invalid}, /第 1 条自建招式.*编号/],
    [{skillTypes:invalid}, /bad-skill.*skillTypes/],
    [{skillTypes:[invalid]}, /bad-skill.*skillTypes/],
    ...['name','damageType','element','agentId','settlementMult'].map(field => [
      {[field]:invalid}, new RegExp('bad-skill.*' + field),
    ]),
  ]
  for (const [patch,reason] of cases) {
    const bad = { ...v8('坏'), customSkills:[{...skill,...patch}] }
    const good = { ...v8('好'), customSkills:[skill] }
    const input = { type:'zzz-hp-schemes',version:8,schemes:{bad,good} }
    const before = structuredClone(input)
    const {pack,rejected} = await convertV8SchemePack(input)
    assert.deepEqual(input, before)
    assert.deepEqual(Object.keys(pack.schemes), ['good'])
    assert.equal(pack.schemes.good.customSkills[0].baseMult, 10)
    assert.deepEqual(rejected[0].entry, bad)
    assert.match(rejected[0].reason, reason)
  }
})

test('无法计算旧共用编号时升级整体停止，不把环境错误归咎于某条方案', async () => {
  const row = { ...v8('old'), origin:'preset', sharedPresetId:'scheme0' }
  const raw = { type:'zzz-hp-schemes', version:8, schemes:{ good:v8('good'), row } }
  const original = Object.getOwnPropertyDescriptor(globalThis,'crypto')
  try {
    Object.defineProperty(globalThis,'crypto',{configurable:true,value:{}})
    await assert.rejects(convertV8SchemePack(raw),{name:'NotSupportedError'})
  } finally {
    Object.defineProperty(globalThis,'crypto',original)
  }
  assert.equal(row.sharedPresetId,'scheme0')
})

test('旧单面板和槽上词条只在明确转换时归位，重复来源不猜测', async () => {
  const row = v8('legacy')
  row.panelCalcMode = 'affix'
  row.anomalySlotPanels = { B: { ...stats, atk: 3400 } }
  row.teamSlots[0].affixCounts = { critRate: 5 }
  const raw = { type:'zzz-hp-schemes', version:8, schemes:{ legacy:row } }
  const { pack } = await convertV8SchemePack(raw)
  assert.deepEqual(pack.schemes.legacy.teamSlots[0].panelSources,
    { active:'affixDerived', affixDerivedPanel:{ ...stats, atk:3400 }, affixCounts:{ critRate:5 } })
  for (const value of ['invalid',{},null,undefined]) {
    const bad = { ...row, panelCalcMode:value }
    const good = { ...v8('unrelated'), panelCalcMode:value }
    const result = await convertV8SchemePack({ ...raw, schemes:{good,bad} })
    assert.deepEqual(Object.keys(result.pack.schemes),['good'])
    assert.equal(result.rejected[0].entry,bad)
    assert.match(result.rejected[0].reason,/槽位 1.*来源/)
  }
  for (const panelCalcMode of ['panel','optimal']) {
    const result = await convertV8SchemePack({ ...raw, schemes:{direct:{...row,panelCalcMode}} })
    assert.equal(result.pack.schemes.direct.teamSlots[0].panelSources.importedPanel.atk,3400)
  }
  await assert.rejects(() => convertV8SchemePack(pack), /版本/)
})

test('v8 重复面板字段按实际槽位报错，保留原件和同包健康方案', async () => {
  for (const [index, id] of [[0, 'B'], [2, 'A']]) {
    for (const field of ['importedPanel', 'affixDerivedPanel', 'affixCounts', 'affixDriveDiscMainStats']) {
      const bad = v8('冲突')
      bad.slotPanels[id] = panels()
      if (field.endsWith('Panel')) {
        bad.panelCalcMode = field === 'importedPanel' ? 'panel' : 'affix'
        bad.anomalySlotPanels = { [id]: { ...stats, atk: 3400 } }
      } else {
        bad.teamSlots[index][field] = bad.slotPanels[id][field]
      }
      const before = structuredClone(bad)
      const result = await convertV8SchemePack({
        type: 'zzz-hp-schemes', version: 8, schemes: { bad, good: v8('正常') },
      })
      assert.deepEqual(Object.keys(result.pack.schemes), ['good'])
      assert.equal(result.rejected[0].reason, '槽位 ' + (index + 1) + ' 重复的旧面板字段 ' + field)
      assert.deepEqual(result.rejected[0].entry, before)
      assert.deepEqual(bad, before)
    }
  }
})
