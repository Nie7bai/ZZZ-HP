import { SCHEME_PACK_VERSION } from '../src/types/damageCalcHistory.ts'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { REPO_ROOT } from './_paths.mjs'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { fetchSharedSchemeRecovery, importSharedSchemesFile } from '../src/api/sharedSchemes.ts'
import { exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
const own = { id: 'own', name: '自用', agentId: 'yixuan', source: 'custom', damageType: 'normal',
  baseMult: 123, multiplierMode: 'fixed', skillTypes: ['basic'] }
const group = { id: 'g', name: '组', source: 'custom', agentId: own.agentId,
  members: [{ skillId: own.id, count: 2, order: 1 }] }
function scheme(name, reference = { skillId: own.id }, owner = own.agentId) {
  return { id: 's:/' + name, name, savedAt: 1, order: 0, folder: '', teamSlots: [{ agentId: owner }], panelState: {},
    slots: [{
      flow: [{ id: 'strike', count: 1, skillSource: 'custom', ...reference, ownerAgentId: owner }] }] }
}
const packet = (entries, customSkills = [own]) => ({
  type: 'zzz-hp-schemes', version: SCHEME_PACK_VERSION, dirs: {},
  schemes: Object.fromEntries(entries.map(e => [e.id, { ...e, customSkills }])),
})
const open = factory => createCalculatorStorage({ factory, databaseName: 'entries' })
async function reopen(factory, pack, mode = 'merge') {
  const storage = open(factory)
  const report = await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), { mode, storage })
  assert.deepEqual(report.errors, [])
  storage.close()
  const reader = open(factory)
  const snap = await reader.readFullSnapshot()
  reader.close()
  return { report, snap, entries: Object.values(snap.store.schemes) }
}

await test('依赖表格式异常、版本未知或出现两套方案列表时不覆盖个人库', async () => {
  const factory = new IDBFactory()
  const { snap } = await reopen(factory, packet([scheme('本机')]))
  const storage = open(factory)
  for (const fields of [{ customSkills: { own } }, { skillGroups: {} }, { version: SCHEME_PACK_VERSION + 1 }, { version: 7 }, { customSkills: [] }, { skillGroups: [] }, { entries: [] }, { dirs: [] },
    { skillGroups: [{ ...group, members: {} }] }, { skillGroups: [{ ...group, name: '' }] },
    { skillGroups: [{ ...group, members: [...group.members, { skillId: null }] }] }]) {
    const result = await importDamageCalcHistoryIntoStorage(JSON.stringify({ ...packet([scheme('新')]), ...fields }),
      { mode: 'replace', storage })
    assert.ok(result.errors.length, JSON.stringify(fields))
    assert.deepEqual(await storage.readFullSnapshot(), snap)
  }
  storage.close()
})

await test('管理员取回追溯文件时不再解析原件内的数字，旧接口返回对象时提示升级', async t => {
  const text = '{"type":"zzz-hp-scheme-recovery","version":1,"entries":[{"raw":{"n":9007199254740993},"dependencies":null}]}'
  let data = text
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(url, /\/admin\/recovery\/existing%3AB\?format=json-text$/)
    return Response.json({ code: 200, data })
  })
  assert.equal(await fetchSharedSchemeRecovery('existing:B'), text)
  data = JSON.parse(text)
  await assert.rejects(fetchSharedSchemeRecovery('existing:B'), /更新.*服务/)
})

await test('个人批量导出按方案标出已隔离流程的原因，保留原件且不自动改选', async () => {
  const schemes = {}
  for (const name of ['甲', '乙']) {
    const entry = scheme(name)
    const { slots } = entry
    delete entry.slots
    entry.customSkills = [own]
    entry.flowVariants = { activeId: 'lost', variants: [
      { id: 'lost', name: name + '旧套', kind: 'isolated', reason: name + '损坏', rawJson: JSON.stringify({ name }) },
      { id: 'ok', name: '可用', kind: 'editable', slots },
    ] }
    schemes[entry.id] = entry
  }
  const storage = {
    readSchemeSnapshot: async () => ({ store: { schemes, dirs: {} }, currentSchemeId: null }),
    presetSkillsForExport: () => [],
  }
  const data = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage }))
  assert.equal(data.warnings.length, 2)
  for (const { id, name, flowVariants } of Object.values(schemes)) {
    assert.ok(data.warnings.some(text => text.includes(name + '旧套') && text.includes(name + '损坏') && text.includes('/' + name)))
    assert.equal(data.schemes[id].flowVariants.activeId, null)
    assert.deepEqual(data.schemes[id].flowVariants.variants, flowVariants.variants)
    assert.equal(flowVariants.activeId, 'lost')
  }
})

for (const templateOnly of [false, true]) await test('导出说明当前编号无效和旧隔离原因，只报告实际写入的待补标记 ' +
  (templateOnly ? '模板目标' : '直接目标'), async () => {
  const good = scheme('可用')
  const broken = scheme('待核对')
  for (const entry of [good, broken]) {
    entry.customSkills = [own]
    const skillTargets = [{ kind: 'skill', skillId: 'gone', skillSource: 'custom' }]
    entry.panelState.extraGains = [{ name: '增益', effects: [{
      id: 'fx', kind: 'fixed', stat: 'atkFlat', value: 120,
      ...(templateOnly ? { effectTemplate: { spec: { conditions: { skillTargets } } } } : { skillTargets }),
    }] }]
  }
  broken.flowVariants = { activeId: 'missing', variants: [
    { id: 'old', name: '历史套', kind: 'isolated', reason: '', rawJson: '{"old":1}' },
    { id: 'ok', name: '备用', kind: 'editable', slots: broken.slots },
  ] }
  delete broken.slots
  const schemes = { [good.id]: good, [broken.id]: broken }
  const before = structuredClone(schemes)
  const storage = {
    readSchemeSnapshot: async () => ({ store: { schemes, dirs: {} }, currentSchemeId: null }),
    presetSkillsForExport: () => [],
  }
  const json = await exportDamageCalcHistoryFromStorage({ storage })
  const data = JSON.parse(json)
  const pending = entry => entry.panelState.extraGains[0].effects[0].skillTargetsPendingReview
  assert.equal(pending(data.schemes[good.id]), true)
  assert.deepEqual(data.schemes[broken.id].panelState, before[broken.id].panelState)
  assert.equal(pending(data.schemes[broken.id]), undefined)
  assert.equal(data.schemes[broken.id].flowVariants.activeId, null)
  assert.deepEqual(data.schemes[broken.id].flowVariants.variants, broken.flowVariants.variants)
  assert.deepEqual(schemes, before)
  assert.match(data.warnings.join(' '), /待核对.*当前流程编号无效.*历史套.*已隔离/)
  const markers = data.warnings.filter(text => text.includes('已标记待补'))
  assert.equal(markers.length, 1)
  assert.match(markers[0], /\/可用.*额外增益/)
  const local = open(new IDBFactory())
  try {
    const snapshot = await local.readFullSnapshot()
    const result = await importDamageCalcHistoryIntoStorage(json, { mode: 'replace', storage: local })
    assert.match(result.errors.join(' '), /待核对.*当前流程编号无效/)
    assert.deepEqual(await local.readFullSnapshot(), snapshot)
  } finally { local.close() }
})

await test('当前套仅缺目录招式时按原文导出，区别于旧隔离套且原因各出现一次', async () => {
  const entry = scheme('混合', { skillId: 'missing', skillSource: 'preset' })
  entry.customSkills = [own]
  entry.flowVariants = { activeId: 'main', variants: [
    { id: 'old', name: '历史套', kind: 'isolated', reason: '旧错误', rawJson: '{"old":1}' },
    { id: 'main', name: '主套', kind: 'editable', slots: entry.slots },
    { id: 'ok', name: '备用', kind: 'editable', slots: [] },
  ] }
  delete entry.slots
  const before = structuredClone(entry)
  const storage = {
    readSchemeSnapshot: async () => ({ store: { schemes: { [entry.id]: entry }, dirs: {} }, currentSchemeId: null }),
    presetSkillsForExport: () => [],
  }
  const data = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage }))
  assert.deepEqual(data.schemes[entry.id].flowVariants, before.flowVariants)
  const warning = data.warnings.join(' ')
  assert.match(warning, /混合.*无法重新导入.*保留原文.*主套.*缺少可用招式 missing.*历史套.*旧错误/)
  assert.doesNotMatch(warning, /主套.*已隔离/)
  assert.equal(warning.split('缺少可用招式 missing').length, 2)
  assert.equal(warning.split('旧错误').length, 2)
})

await test('管理页核对目录后拦截同号官方招式，正常上传按方案保留定义并剔除隔离原文', async t => {
  const a = scheme('甲')
  a.flowVariants = { activeId: 'ok', variants: [
    { id: 'ok', name: '主套', kind: 'editable', slots: a.slots },
    { id: 'old', name: '旧套', kind: 'isolated', reason: '旧错误', rawJson: '{"private":1}' },
  ] }
  delete a.slots
  const b = scheme('乙')
  const input = packet([a, b])
  input.schemes[b.id].customSkills = [{ ...own, baseMult: 456 }]
  const file = new File([JSON.stringify(input)], 'publish.json')
  const uploads = []
  let directory = [{ ...own, source: 'preset', multiplierCorrectionPercent: 100, isPolarDisorder: false }]
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/calculator-buffs/skills')) return Response.json({ code: 200, data: directory })
    assert.match(url, /shared-schemes.*admin\/import$/)
    uploads.push(init.body)
    return Response.json({ code: 200, data: { imported: 2 } })
  })
  for (const mode of ['merge', 'replace']) {
    await assert.rejects(importSharedSchemesFile(file, mode), /甲.*官方冲突 own/)
  }
  assert.equal(uploads.length, 0)
  directory = []
  await importSharedSchemesFile(file, 'merge')
  assert.equal(uploads.length, 1)
  const body = await uploads[0].get('file').text()
  assert.doesNotMatch(body, /rawJson|private/)
  const { schemes } = JSON.parse(body)
  assert.deepEqual([a, b].map(entry => schemes[entry.id].customSkills[0].baseMult), [123, 456])
  assert.deepEqual(schemes[a.id].flowVariants.variants, [a.flowVariants.variants[0]])
})

await test('管理页先校验全包，损坏方案定位到路径且不请求目录或上传', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new Error('目录不可用') })
  const variants = [
    { id:'ok', name:'可用套', kind:'editable', slots:[] },
    { id:'old', name:'旧套', kind:'isolated', reason:'旧错误', rawJson:'{}' },
  ]
  for (const mode of ['merge', 'replace']) {
    for (const [patch,reason] of [
      [{ slots:[null] }, /坏方案.*招式流程格式无效/],
      [{ customSkills:undefined }, /坏方案.*自建招式列表/],
      [{ customSkills:{} }, /坏方案.*自建招式列表/],
      [{ customSkills:[null] }, /坏方案.*第 1 条自建招式编号无效/],
      [{ customSkills:[{ id:'own', source:'custom', skillTypes:{} }] }, /坏方案.*own.*skillTypes/],
      [{ customSkills:[{ ...own, baseMult:{} }] }, /坏方案.*own.*固定倍率/],
      [{ slots:undefined, flowVariants:{ variants:{} } }, /坏方案.*流程列表结构无效/],
      [{ slots:undefined, flowVariants:{ variants:[{ id:'a', kind:'editable', slots:[null] }] } }, /坏方案.*流程结构无效/],
      [{ slots:undefined, flowVariants:{ activeId:'typo', variants } }, /坏方案.*当前流程编号无效/],
      [{ slots:undefined, flowVariants:{ activeId:'gone', variants:[
        { id:'one', name:'唯一套', kind:'editable', slots:scheme('缺定义', {skillId:'missing'}).slots },
      ] } }, /坏方案.*当前流程编号无效/],
      [{ slots:undefined, flowVariants:{ activeId:'old', variants } }, /坏方案.*当前流程.*旧套.*已隔离/],
      [{ slots:undefined, flowVariants:{ activeId:'old', variants:[
        { id:'broken', name:'损坏备用', kind:'editable', slots:[null] }, ...variants,
      ] } }, /坏方案.*当前流程.*旧套.*已隔离/],
    ]) {
      const input = packet([scheme('健康'), scheme('坏方案')])
      Object.assign(input.schemes['s:/坏方案'], patch)
      const file = new File([JSON.stringify(input)], 'mixed.json')
      await assert.rejects(importSharedSchemesFile(file, mode), error => {
        assert.match(error.message, reason)
        assert.doesNotMatch(error.message, /选择可用流程/)
        return true
      })
    }
  }
  assert.equal(request.mock.callCount(), 0)
})

await test('共用方案不能携带另一份依赖定义', async () => {
  const factory = new IDBFactory()
  const { snap } = await reopen(factory, packet([scheme('本机')]))
  const storage = open(factory)
  try {
    for (const dependencies of [{ customSkills: [own] }, { skillGroups: [group] }]) {
      const result = await useSharedSchemeIntoStorage({ version: SCHEME_PACK_VERSION, id: 'ref', name: '外部',
        payload: { ...scheme('外部'), customSkills: [own] }, dependencies }, { storage })
      assert.match(result.errors.join(), /依赖容器必须为空/)
      assert.deepEqual(await storage.readFullSnapshot(), snap)
    }
  } finally { storage.close() }
})

await test('共用方案与本机同号，数字编号的原倍率不被本机覆盖', async () => {
  const factory = new IDBFactory()
  await reopen(factory, packet([scheme('本机', { skillId: '42' })], [{ ...own, id: '42', baseMult: 999 }]), 'replace')
  const storage = open(factory)
  const result = await useSharedSchemeIntoStorage({ version: SCHEME_PACK_VERSION, id: 'pub', name: '公用', payload: {
    ...scheme('公用', { skillId: '42' }), customSkills: [{ ...own, id: 42 }] }, dependencies: {} },
  { storage })
  assert.deepEqual(result.errors, [])
  storage.close()
  const reader = open(factory)
  const snap = await reader.readFullSnapshot()
  reader.close()
  const entries = Object.values(snap.store.schemes)
  assert.equal(entries.length, 2)
  const stored = entries.find(item => item.name === '公用')
  const { hits } = resolveFlow({ ...stored, findSkill: id => stored.customSkills.find(s => s.id === id) })
  assert.deepEqual(hits.map(h => h.skill.baseMult), [123])
  assert.equal(entries.find(item => item.name === '本机').customSkills.find(s => s.id === '42').baseMult, 999)
})

const catalogue = JSON.parse(readFileSync(join(REPO_ROOT, 'zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json'), 'utf8'))
const preset = catalogue.skillGroups.find(g => g.id === 'sg-banyue-muz9gq6u')
const duplicatePresetSkill = { ...own, id: preset.members[0].skillId, agentId: preset.agentId }
const copiedPreset = { ...preset, members: [{ ...preset.members[0], count: 9 }] }
const duplicateGroups = [
  { ...group, id: 7 },
  { ...group, id: '7', members: [{ skillId: 'b', count: 1, order: 0 }] },
]
async function importOne(storage, pack, mode, catalog = { presetSkills: catalogue.skills }) {
  const options = { storage, ...catalog, mode }
  return mode === 'shared'
    ? useSharedSchemeIntoStorage({ version: SCHEME_PACK_VERSION, id: 'ref', name: '外部', dependencies: {},
        payload: Object.values(pack.schemes)[0] }, options)
    : importDamageCalcHistoryIntoStorage(JSON.stringify(pack), options)
}
for (const mode of ['merge', 'replace', 'shared']) {
  const numbered = { ...own, id: 7 }
  const duplicate = { ...own, id: '7', baseMult: 789 }
  for (const [label, fields, reason] of [
    ['旧组编号冲突', { skillGroups: duplicateGroups }, /旧组库/],
    ['旧组编号冲突倒序', { skillGroups: [...duplicateGroups].reverse() }, /旧组库/],
    ['旧预设组', { skillGroups: [copiedPreset] }, /旧组库/],
    ['同号同定义', { customSkills: [own, own] }, /重复.*own/],
    ['归一后同号', { customSkills: [numbered, duplicate] }, /重复.*7/],
    ['归一后同号倒序', { customSkills: [duplicate, numbered] }, /重复.*7/],
    ['预设同号', { customSkills: [duplicatePresetSkill] }, /官方冲突/],
    ['定义表异常', { customSkills: { own } }, /自建招式列表/],
    ['缺少私有归属依据', { customSkills: [{ ...own, id: 'secret', ownerGroupId: 'g' }] }, /定义无效 secret/],
    ['私有归属非法', { customSkills: [{ ...own, ownerGroupId: { id: group.id } }] }, /定义无效 own/],
    ['仅有预设归属', { customSkills: [{ ...own, agentId: preset.agentId, ownerGroupId: preset.id }] }, /定义无效 own/],
  ]) {
    await test(mode + ' 拒绝' + label + '，重试和重开均保留原库', async () => {
      const factory = new IDBFactory()
      const { snap } = await reopen(factory, packet([scheme('本机')]))
      const incoming = packet([scheme('外部')])
      Object.assign(incoming.schemes['s:/外部'], fields)
      for (let i = 0; i < 2; i++) {
        const storage = open(factory)
        try {
          const result = await importOne(storage, incoming, mode)
          assert.match(result.errors.join(), reason)
          assert.deepEqual(await storage.readFullSnapshot(), snap)
        } finally { storage.close() }
      }
      const reader = open(factory)
      try { assert.deepEqual(await reader.readFullSnapshot(), snap) } finally { reader.close() }
    })
  }
  for (const source of ['preset', 'custom']) {
    await test('同编号其他来源不能代替缺失的招式 ' + mode + source, async () => {
      const factory = new IDBFactory()
      const other = { ...own, id: 'foo', baseMult: 999 }
      const custom = source === 'preset'
      const { snap } = await reopen(factory, packet([scheme('本机')], custom ? [own, other] : [own]))
      const storage = open(factory)
      try {
        const incoming = packet([scheme('外部', { skillId: 'foo', skillSource: source })],
          custom && mode === 'replace' ? [other] : [])
        const result = await importOne(storage, incoming, mode, {
          presetSkills: custom ? [] : [{ ...other, source: 'preset' }],
        })
        assert.match(result.errors.join(), /招式.*foo/)
        assert.deepEqual(await storage.readFullSnapshot(), snap)
      } finally { storage.close() }
    })
  }
}
for (const mode of ['merge', 'shared']) {
  await test('不同文件的同号自建招式不能替来件补缺 ' + mode, async () => {
    const factory = new IDBFactory()
    const { snap } = await reopen(factory, packet([scheme('本机')]))
    const storage = open(factory)
    try {
      for (const source of ['custom', undefined]) {
        const data = packet([scheme('外部', { skillId: own.id, skillSource: source })], [])
        const result = await importOne(storage, data, mode)
        assert.match(result.errors.join(), source ? /招式.*own.*(?:缺少|来源|不存在)/ : /来源非法 own .*undefined/)
        assert.deepEqual(await storage.readFullSnapshot(), snap)
      }
    } finally { storage.close() }
  })
}
