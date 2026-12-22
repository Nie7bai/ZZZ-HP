import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IDBFactory } from 'fake-indexeddb'
import { REPO_ROOT } from './_paths.mjs'
import { upgradeSchemeFolder } from './scheme-file-upgrade.mjs'
import { newRoot, ROOT } from '../src/utils/calculatorDirectory.ts'
import { CALCULATOR_STORAGE_SCHEMA, createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { CALCULATOR_LEGACY_STORAGE_KEYS as keys, confirmCalculatorStorageMigration } from '../src/utils/calculatorStorageMigration.ts'
import { importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'

const own = { id: 'own', name: '自用', agentId: 'yixuan', source: 'custom', damageType: 'normal',
  baseMult: 123, multiplierMode: 'fixed', skillTypes: ['basic'] }
const group = { id: 'g', name: '组', source: 'custom', agentId: own.agentId,
  members: [{ skillId: own.id, count: 2, order: 1 }] }
function scheme(name, reference = { skillId: own.id }, owner = own.agentId) {
  return { id: 's:/' + name, name, savedAt: 1, order: 0, folder: '', teamSlots: [{ agentId: owner }], panelState: {},
    slots: [{ prepared: [{ id: 'p', skillSource: 'custom', ...reference }],
      flow: [{ id: 'strike', count: 1, preparedId: 'p', ownerAgentId: owner }] }] }
}
const packet = (entries, customSkills = [own], skillGroups = [group]) => ({
  type: 'zzz-hp-schemes', version: 5, dirs: {}, schemes: Object.fromEntries(entries.map(e => [e.id, e])), customSkills, skillGroups,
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
  for (const fields of [{ customSkills: { own } }, { skillGroups: {} }, { version: 6 }, { entries: [] }, { dirs: [] },
    { skillGroups: [{ ...group, members: {} }] }, { skillGroups: [{ ...group, name: '' }] },
    { skillGroups: [{ ...group, members: [...group.members, { skillId: null }] }] }]) {
    const result = await importDamageCalcHistoryIntoStorage(JSON.stringify({ ...packet([scheme('新')]), ...fields }),
      { mode: 'replace', storage })
    assert.ok(result.errors.length, JSON.stringify(fields))
    assert.deepEqual(await storage.readFullSnapshot(), snap)
  }
  storage.close()
})

for (const id of ['42', 42]) {
  await test('旧组跨持有者公式检查，定义编号类型 ' + typeof id, async () => {
    const pkg = packet([scheme('冲突', { skillId: '42' }), scheme('退役', { skillGroupId: group.id })],
      [{ ...own, id, agentId: '', damageType: 'direct' }],
      [{ ...group, members: [{ skillId: 42, count: 1, order: 0 }] }])
    const { entries } = await reopen(new IDBFactory(), { ...pkg, version: 4 }, 'replace')
    const flow = entries.find(e => e.name === '冲突').flowVariants?.variants[0]
    assert.match(flow?.reason ?? '', /42 跨持有者公式冲突/)
    const raw = JSON.parse(flow.rawJson)
    assert.deepEqual(raw.customSkills, pkg.customSkills)
    assert.deepEqual(raw.skillGroups, [])
    const retired = entries.find(e => e.name === '退役').flowVariants.variants[0]
    assert.match(retired.reason, /旧技能组.*自行重建/)
    assert.deepEqual(JSON.parse(retired.rawJson).slots, pkg.schemes['s:/退役'].slots)
  })
}

await test('共用方案与本机同号，数字编号的原倍率不被本机覆盖', async () => {
  const factory = new IDBFactory()
  await reopen(factory, packet([], [{ ...own, id: '42', baseMult: 999 }], []), 'replace')
  const storage = open(factory)
  const result = await useSharedSchemeIntoStorage({ id: 'pub', name: '公用', payload: scheme('公用', { skillId: '42' }),
    dependencies: { customSkills: [{ ...own, id: 42 }], skillGroups: [{ ...group, members: [{ skillId: 42, count: 1, order: 0 }] }] } },
  { storage })
  assert.deepEqual(result.errors, [])
  storage.close()
  const reader = open(factory)
  const snap = await reader.readFullSnapshot()
  reader.close()
  const stored = Object.values(snap.store.schemes)[0]
  const { hits } = resolveFlow({ ...stored, findSkill: id => snap.customSkills.find(s => s.id === id) })
  assert.deepEqual(hits.map(h => h.skill.baseMult), [123])
  assert.equal(snap.customSkills.find(s => s.id === '42').baseMult, 999)
})

await test('本机另有同内容的组，重复导入不改旧准备编号、不新增方案', async () => {
  const factory = new IDBFactory()
  const a = scheme('A')
  a.slots[0].prepared.push({ id: 'unused', skillGroupId: 'g' })
  const variant = { kind: 'editable', id: 'x', name: 'X', slots: a.slots }
  delete a.slots
  a.flowVariants = { activeId: 'x', variants: [variant] }
  const before = await reopen(factory, packet([a], [own], [{ ...group, id: 'other' }]), 'replace')
  assert.equal(before.report.missingSkillCount, 0)
  for (let i = 0; i < 3; i++) {
    const { report, entries } = await reopen(factory, packet([a]))
    assert.deepEqual([report.added, report.skipped, report.missingSkillCount, entries.length], [0, 1, 0, 1])
    assert.equal(entries[0].flowVariants.variants[0].slots[0].prepared[1].skillGroupId, 'g')
  }
})

await test('未知角色的旧招式被隔离，不能留下能误绑本机同号招式的组', async () => {
  const factory = new IDBFactory()
  await reopen(factory, packet([scheme('A')], [{ ...own, baseMult: 888 }], []), 'replace')
  const b = { ...scheme('B'), slots: [] }
  const { report, entries, snap } = await reopen(factory, packet([b], [{ ...own, damageType: 'direct', agentId: 'unknown' }]))
  assert.equal(entries.length, 2)
  assert.equal(snap.customSkills[0].baseMult, 888)
  assert.deepEqual(snap.customGroups, [])
  assert.equal(report.missingSkillCount, 0)
  assert.ok(report.quarantinedCount)
})

await test('折叠等价组后坏组原文与依赖仍对应，不混入本机同号定义', async () => {
  const factory = new IDBFactory()
  await reopen(factory, packet([scheme('A')], [{ ...own, id: '42', baseMult: 999 }], []), 'replace')
  const broken = { ...own, damageType: 'direct', agentId: 'unknown', id: 42 }
  const badGroup = { ...group, id: 'bad', members: [{ skillId: 42, count: 1, includeInFlow: false }] }
  const pack = packet([{ ...scheme('B'), slots: [] }], [own, broken],
    [{ ...group, id: '7' }, { ...group, id: 7 }, badGroup])
  const { report } = await reopen(factory, pack)
  assert.ok(report.quarantinedCount)
  const storage = open(factory)
  try {
    const rows = (await storage.readCatalogSnapshot()).quarantinedSchemes
    const summary = rows.find(q => q.sourceKey.includes('bad'))
    const archived = await storage.readQuarantineRecord(summary.id)
    assert.deepEqual(archived.raw, badGroup)
    assert.deepEqual(archived.dependencies.customSkills, [broken])
  } finally { storage.close() }
})

const catalogue = JSON.parse(readFileSync(join(REPO_ROOT, 'zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json'), 'utf8'))
const preset = catalogue.skillGroups.find(g => g.id === 'sg-banyue-muz9gq6u')
const saved = scheme('A', { skillGroupId: preset.id, skillSource: 'preset' }, preset.agentId)
const unused = { ...own, damageType: 'direct' }
async function seedPhysical(factory, version, skill = unused, groups = [], record = saved) {
  const request = factory.open('entries', version)
  request.onupgradeneeded = () => {
    for (const [name, { keyPath }] of Object.entries(CALCULATOR_STORAGE_SCHEMA.stores)) {
      const store = request.result.createObjectStore(name, { keyPath })
      if (version >= 5 && name === 'schemes') store.createIndex('parentId', 'parentId')
    }
  }
  const db = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const tx = db.transaction(['schemes', 'schemeList', 'draft', 'customSkills', 'customGroups', 'directories'], 'readwrite')
  const { id, name, slots, ...body } = record
  const location = version >= 5 ? { parentId: ROOT, locationRevision: 1 } : { folder: '' }
  if (version >= 5) tx.objectStore('directories').put(newRoot(1))
  tx.objectStore('schemes').put({ id, revision: 1, entry: record, ...location })
  tx.objectStore('schemeList').put({ id, name, ...location, savedAt: 1, revision: 1, order: 0 })
  for (const row of [skill].flat()) tx.objectStore('customSkills').put(row)
  for (const item of groups) tx.objectStore('customGroups').put(item)
  tx.objectStore('draft').put({ part: 'body', body: { ...body, loadedSchemeId: id } })
  tx.objectStore('draft').put({ part: 'slots', present: true, slots })
  tx.objectStore('draft').put({ part: 'meta', savedAt: 1, revision: 1 })
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
  db.close()
}
for (const version of [0, 2, 3]) {
  await test('无关自建招式不影响旧预设组的隔离和追溯，升级重开 ' + (version || 'localStorage'), async () => {
    const factory = new IDBFactory()
    if (version) await seedPhysical(factory, version)
    else {
      const storage = open(factory)
      const data = { [keys.schemeStore]: JSON.stringify({ ...packet([saved]), version: 3 }),
        [keys.customSkills]: JSON.stringify([unused]), [keys.customSkillGroups]: '[]' }
      await confirmCalculatorStorageMigration({ storage, getLegacyItem: k => data[k] ?? null })
      storage.close()
    }
    for (let i = 0; i < 2; i++) {
      const storage = open(factory)
      const snap = await storage.readFullSnapshot()
      storage.close()
      assert.equal(Object.keys(snap.store.schemes).length, 1)
      for (const record of [...Object.values(snap.store.schemes), ...(version ? [snap.draft] : [])]) {
        assert.equal(record.flowVariants.activeId, null)
        const isolated = record.flowVariants.variants[0]
        assert.match(isolated.reason, /旧技能组.*自行重建/)
        assert.deepEqual(JSON.parse(isolated.rawJson).slots, saved.slots)
      }
    }
  })
}

const { exportDamageCalcHistoryFromStorage } = await import('../src/utils/damageCalcHistory.ts')
const duplicateGroups = [
  { ...group, id: 7 },
  { ...group, id: '7', members: [{ skillId: 'b', count: 1, order: 0 }] },
]
const withConflict = groups => packet([scheme('冲突', { skillGroupId: '7' })], [own, { ...own, id: 'b', baseMult: 789 }], groups)
for (const mode of ['merge', 'replace', 'shared']) {
  await test('拒绝技能组编号归一后的冲突，交换顺序不改变本机库 ' + mode, async () => {
    const factory = new IDBFactory()
    const { snap } = await reopen(factory, packet([scheme('健康')]))
    const storage = open(factory)
    for (const groups of [duplicateGroups, [...duplicateGroups].reverse()]) {
      const pack = withConflict(groups)
      const report = mode === 'shared'
        ? await useSharedSchemeIntoStorage({ id: 'pub', name: '公用', dependencies: pack,
          payload: Object.values(pack.schemes)[0] }, { storage })
        : await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), { storage, mode })
      assert.match(report.errors.join(), /技能组.*7/)
      assert.deepEqual(await storage.readFullSnapshot(), snap)
    }
    storage.close()
  })
}

async function convertInFolder(pack) {
  const input = mkdtempSync(join(tmpdir(), 'scheme-verify-'))
  try {
    const out = join(input, 'out')
    writeFileSync(join(input, 'in.json'), JSON.stringify(pack))
    const result = await upgradeSchemeFolder({ input, out })
    const [{ failed }] = JSON.parse(readFileSync(result.report, 'utf8')).results
    return { failed, output: result.converted ? JSON.parse(readFileSync(join(out, 'converted/in.json'), 'utf8')) : null }
  } finally { rmSync(input, { recursive: true, force: true }) }
}

await test('离线转换同样拒绝冲突组，不允许先删除坏组再误绑好组', async () => {
  for (const rows of [duplicateGroups, [...duplicateGroups].reverse()]) {
    const pack = withConflict(rows)
    pack.customSkills[0] = { ...own, damageType: 'direct', agentId: 'unknown' }
    const { failed, output } = await convertInFolder(pack)
    assert.equal(output, null)
    assert.match(JSON.stringify(failed), /技能组.*7/)
  }
})

await test('合并去重不能误伤覆盖输出中的原组编号和两份方案', async () => {
  for (const other of ['aa', 'other']) {
    const factory = new IDBFactory()
    const a = scheme('A')
    a.slots[0].prepared.push({ id: 'old', skillGroupId: 'g' })
    a.slots[0].flow[0].count = 2
    await reopen(factory, packet([a], [own], [{ ...group, id: other }]), 'replace')
    await reopen(factory, packet([a]))
    const storage = open(factory)
    const pack = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage }))
    storage.close()
    assert.deepEqual(pack.warnings ?? [], [])
    pack.schemes['s:/B'] = { ...scheme('B'), slots: structuredClone(a.slots) }
    pack.schemes['s:/B'].slots[0].prepared[1].skillGroupId = other
    const { failed, output } = await convertInFolder(pack)
    assert.deepEqual(failed, [])
    assert.deepEqual(Object.values(output.schemes).map(e => e.slots[0].prepared[1].skillGroupId).sort(), ['g', other].sort())
    const { entries, snap } = await reopen(new IDBFactory(), output)
    assert.equal(entries.length, 2, '不同的旧准备原文不得相互覆盖')
    const { hits } = resolveFlow({ ...entries[0], findSkill: id => snap.customSkills.find(s => s.id === id) })
    assert.deepEqual(hits.map(h => [h.skill.baseMult, h.count]), [[123, 2]])
  }
})

await test('同目录同名的旧别名不拖累健康方案，重复位置须明确报告', async () => {
  const pack = packet([scheme('A'), scheme('C')])
  pack.schemes['s:/别名'] = scheme('A')
  const { output, failed } = await convertInFolder(pack)
  assert.ok(output?.schemes['s:/C'])
  assert.ok(failed.some(item => item.key && /同名|重复|冲突/.test(item.reason)))
})

await test('路径预检按条目报错，损坏名称不连带拒绝同文件的健康方案', async () => {
  const pack = packet([scheme('坏名字'), scheme('正常')])
  pack.schemes['s:/坏名字'].name = { raw: '损坏' }
  const { output, failed } = await convertInFolder(pack)
  assert.ok(output?.schemes['s:/正常'])
  assert.deepEqual(failed.map(item => item.key), ['s:/坏名字'])
  assert.match(failed[0].reason, /名称/)
})

async function startLegacy(factory, skills, groups) {
  const storage = open(factory)
  const data = { [keys.schemeStore]: JSON.stringify({ ...packet([{ ...scheme('正常'), slots: [] }]), version: 3 }),
    [keys.customSkills]: JSON.stringify(skills), [keys.customSkillGroups]: JSON.stringify(groups) }
  try { await confirmCalculatorStorageMigration({ storage, getLegacyItem: k => data[k] ?? null }) }
  finally { storage.close() }
}

for (const version of [2, 3, 6]) {
  await test('实库升级后数字招式和组主键与成员引用一致 v' + version, async () => {
    const factory = new IDBFactory()
    const g = { ...group, id: 7, members: [{ skillId: 42, count: 1, order: 0 }] }
    await seedPhysical(factory, version, { ...(version === 6 ? own : unused), id: 42 }, [g], scheme('A', { skillGroupId: '7' }))
    for (let i = 0; i < 2; i++) {
      const storage = open(factory)
      const snap = await storage.readFullSnapshot()
      storage.close()
      const [entry] = Object.values(snap.store.schemes)
      assert.equal(entry.flowVariants.activeId, null)
      assert.equal(JSON.parse(entry.flowVariants.variants[0].rawJson).slots[0].prepared[0].skillGroupId, '7')
      assert.equal(snap.customSkills[0].baseMult, 123)
      assert.equal(snap.customGroups[0].members[0].skillId, '42')
      assert.deepEqual(snap.customSkills.map(s => s.id), ['42'])
      assert.deepEqual(snap.customGroups.map(g => g.id), ['7'])
    }
  })
}

for (const groups of [
  [{ ...group, id: 7 }, { ...group, id: '7', members: [{ skillId: 'other' }] }],
  [{ id: 'old-group', name: '缺少成员结构', skillIds: [own.id] }],
]) {
  await test('无法安全整理的旧库回退，保留原版本和全部组 ' + groups[0].id, async () => {
    const factory = new IDBFactory()
    await seedPhysical(factory, 6, own, groups)
    const store = open(factory)
    await assert.rejects(store.readFullSnapshot(), /技能组/)
    store.close()
    const req = factory.open('entries', 6)
    await new Promise((resolve, reject) => { req.onsuccess = resolve; req.onerror = () => reject(req.error) })
    const raw = req.result.transaction('customGroups').objectStore('customGroups').getAll()
    await new Promise((resolve, reject) => { raw.onsuccess = resolve; raw.onerror = () => reject(raw.error) })
    req.result.close()
    assert.deepEqual(raw.result, groups)
  })
}

for (const [version, id] of [[0, 42], [0, '42'], [3, 42], [3, 'group:g']]) {
  await test('坏组留档保留原文和成员，隔离编号不冲突 ' + version + '/' + typeof id + '/' + id, async () => {
    const factory = new IDBFactory()
    const broken = { ...unused, id, agentId: 'unknown' }
    const g = { ...group, members: [{ skillId: id, count: 1, order: 0, includeInFlow: false }] }
    if (version) await seedPhysical(factory, version, broken, [g])
    else await startLegacy(factory, [broken], [g])
    for (let i = 0; i < 2; i++) {
      const storage = open(factory)
      const snap = await storage.readFullSnapshot()
      const list = (await storage.readCatalogSnapshot()).quarantinedSchemes
      const rows = await Promise.all(list.map(q => storage.readQuarantineRecord(q.id)))
      storage.close()
      assert.equal(Object.keys(snap.store.schemes).length, 1)
      assert.deepEqual(snap.customGroups, [])
      const archived = rows.find(q => q.raw.id === g.id)
      assert.deepEqual(archived.raw, g)
      assert.deepEqual(archived.dependencies.customSkills, [broken])
      assert.ok(rows.some(q => q.raw.id === id))
    }
  })
}

for (const version of [0, 3]) {
  await test('旧档无法转换的招式和组一起留档，不损坏其他组 ' + version, async () => {
    const factory = new IDBFactory()
    const broken = { ...unused, agentId: 'unknown' }
    const groups = [group, { ...group, id: 'ok', members: [{ ...group.members[0], skillId: preset.members[0].skillId }] }]
    if (version) await seedPhysical(factory, version, broken, groups)
    else {
      const storage = open(factory)
      const data = { [keys.customSkills]: JSON.stringify([broken]), [keys.customSkillGroups]: JSON.stringify(groups) }
      await confirmCalculatorStorageMigration({ storage, getLegacyItem: k => data[k] ?? null })
      storage.close()
    }
    const storage = open(factory)
    const snap = await storage.readFullSnapshot()
    assert.deepEqual(snap.customGroups.map(g => g.id), ['ok'])
    const quarantined = (await storage.readCatalogSnapshot()).quarantinedSchemes
    const originals = await Promise.all(quarantined.map(q => storage.readQuarantineRecord(q.id)))
    assert.ok(originals.some(q => q.raw.id === 'g' && q.raw.members[0].skillId === 'own'))
    assert.ok(originals.some(q => q.raw.agentId === 'unknown'))
    storage.close()
  })
}

for (const version of [4, 5]) {
  await test('同内容不同名的方案与独立方案均能完成转换 v' + version, async () => {
    const input = mkdtempSync(join(tmpdir(), 'scheme-copies-'))
    const out = join(input, 'converted-output')
    try {
      const entries = ['A', 'B', 'C'].map(name => scheme(name, { skillId: own.id }))
      entries[2].slots[0].flow[0].count = 3
      if (version === 5) for (const e of entries) {
        e.flowVariants = { activeId: 'x', variants: [{ id: 'x', name: 'X', kind: 'editable', slots: e.slots }] }
        delete e.slots
      }
      writeFileSync(join(input, 'in.json'), JSON.stringify({ ...packet(entries, [own], []), version }))
      const result = await upgradeSchemeFolder({ input, out })
      assert.deepEqual([result.converted, result.failed], [3, 0])
      const output = JSON.parse(readFileSync(join(out, 'converted/in.json'), 'utf8'))
      assert.deepEqual(Object.keys(output.schemes).sort(), ['s:/A', 's:/B', 's:/C'])
    } finally { rmSync(input, { recursive: true, force: true }) }
  })
}

const presetOptions = { presetGroups: catalogue.skillGroups, presetSkills: catalogue.skills }
const groupOfCount = (id, count) => ({ ...group, id, members: [{ skillId: own.id, count, order: 0 }] })
const countCollision = [groupOfCount(7, 0), groupOfCount('7', 1)]
const duplicatePresetSkill = { ...own, id: preset.members[0].skillId, agentId: preset.agentId }
const copiedPreset = { ...preset, members: [{ ...preset.members[0], count: 9 }] }
const conflictCases = [
  [withConflict(countCollision), /技能组.*7/],
  [packet([scheme('预设', { skillId: duplicatePresetSkill.id, skillSource: 'preset' }, preset.agentId)], [], [copiedPreset]), /预设.*技能组/],
  [packet([scheme('同号', { skillId: duplicatePresetSkill.id }, preset.agentId)], [duplicatePresetSkill], []), /预设.*招式/],
]
async function importOne(storage, pack, mode, catalog = presetOptions) {
  const options = { storage, ...catalog, mode }
  return mode === 'shared'
    ? useSharedSchemeIntoStorage({ id: 'ref', name: '外部', dependencies: pack,
        payload: Object.values(pack.schemes)[0] }, options)
    : importDamageCalcHistoryIntoStorage(JSON.stringify(pack), options)
}
for (const mode of ['merge', 'replace', 'shared']) {
  await test('缺少私有归属依据时拒绝导入，不能接到本机同号组 ' + mode, async () => {
    const factory = new IDBFactory()
    const { snap } = await reopen(factory, packet([scheme('本机')]))
    const storage = open(factory)
    try {
      const incoming = packet([scheme('外部', { skillId: 'secret' })],
        [{ ...own, id: 'secret', ownerGroupId: 'g' }], [])
      const result = await importOne(storage, incoming, mode)
      assert.match(result.errors.join(), /私有招式.*secret.*g/)
      assert.deepEqual(await storage.readFullSnapshot(), snap)
    } finally { storage.close() }
  })
  for (const source of ['preset', 'custom']) {
    await test('同编号其他来源不能代替缺失的招式 ' + mode + source, async () => {
      const factory = new IDBFactory()
      const other = { ...own, id: 'foo', baseMult: 999 }
      const custom = source === 'preset'
      const { snap } = await reopen(factory, packet([scheme('本机')], custom ? [own, other] : [own]))
      const storage = open(factory)
      try {
        const incoming = packet([scheme('外部', { skillId: 'foo', skillSource: source })],
          custom && mode === 'replace' ? [other] : [], [])
        const result = await importOne(storage, incoming, mode, {
          presetSkills: custom ? [] : [{ ...other, source: 'preset' }], presetGroups: [],
        })
        assert.match(result.errors.join(), /招式.*foo/)
        assert.deepEqual(await storage.readFullSnapshot(), snap)
      } finally { storage.close() }
    })
  }
}
for (const [pack, error] of conflictCases) {
  for (const mode of ['merge', 'replace', 'shared']) {
    await test('拒绝有歧义的引用并保持本机数据 ' + mode + error, async () => {
      const factory = new IDBFactory()
      const { snap } = await reopen(factory, packet([scheme('本机')]))
      const storage = open(factory)
      const result = await importOne(storage, pack, mode)
      storage.close()
      const reader = open(factory)
      try {
        assert.match(result.errors.join(), error)
        assert.deepEqual(await reader.readFullSnapshot(), snap)
      } finally { reader.close() }
    })
  }
  await test('文件转换拒绝相同的冲突 ' + error, async () => {
    const { output, failed } = await convertInFolder(pack)
    assert.equal(output, null)
    assert.match(JSON.stringify(failed), error)
  })
}
for (const mode of ['merge', 'shared']) {
  await test('无关导入不删除与新预设同号的本机组 ' + mode, async () => {
    const factory = new IDBFactory()
    const { snap } = await reopen(factory, packet([saved], [], [{ ...copiedPreset, source: 'custom' }]))
    const storage = open(factory)
    const result = await importOne(storage, packet([scheme('其他')]), mode)
    const after = await storage.readFullSnapshot()
    storage.close()
    assert.deepEqual(after.customGroups.filter(g => g.id === preset.id), snap.customGroups)
    if (result.errors.length) assert.match(result.errors.join(), /预设.*技能组/)
  })
  await test('同名同倍率的跟随副本保留关系和独立引用 ' + mode, async () => {
    const factory = new IDBFactory()
    await reopen(factory, packet([scheme('本机', { skillId: own.id })], [own], []))
    const storage = open(factory)
    const follow = { ...own, creationSource: 'clone', cloneRelationMode: 'follow',
      clonedFromSkillId: 'sk-yixuan-nk-1371010-main' }
    const incoming = { ...scheme('外部', { skillId: own.id }), panelState: { enemyInput: { level: 70 } } }
    const pack = packet([incoming], [follow], [])
    const result = await importOne(storage, pack, mode)
    assert.deepEqual(result.errors, [])
    assert.equal(result.remappedSkills, 1)
    await importOne(storage, pack, mode)
    storage.close()
    const reader = open(factory)
    const snap = await reader.readFullSnapshot()
    reader.close()
    const refs = Object.values(snap.store.schemes).map(e => e.slots[0].prepared[0].skillId)
    assert.equal(new Set(refs).size, 2)
    assert.equal(snap.customSkills.length, 2)
    const clone = snap.customSkills.find(s => s.id !== own.id)
    assert.ok(refs.includes(clone.id))
    assert.equal(clone.clonedFromSkillId, follow.clonedFromSkillId)
  })
}

await test('次数 0 保持不出手，旧直伤的空倍率来源可折叠', async () => {
  const a = { ...unused, id: 42 }
  const b = { ...a, id: '42', multSource: null }
  const g = { ...group, members: [{ skillId: 42, count: 0, order: 1 }] }
  const zero = scheme('零次', { skillId: '42' })
  zero.slots[0].flow[0].count = 0
  const { snap, entries } = await reopen(new IDBFactory(), packet([zero], [a, b], [g]))
  const { hits } = resolveFlow({ ...entries[0], findSkill: () => snap.customSkills[0] })
  assert.equal(snap.customSkills.length, 1)
  assert.equal(snap.customGroups[0].members[0].count, 0)
  assert.equal(hits[0].count, 0)
})
for (const version of [2, 3, 6]) {
  await test('同号 0 次与 1 次不可合并，事务回退 v' + version, async () => {
    const factory = new IDBFactory()
    await seedPhysical(factory, version, own, countCollision, scheme('A', { skillGroupId: '7' }))
    const storage = open(factory)
    try { await assert.rejects(storage.readFullSnapshot(), /技能组.*7/) } finally { storage.close() }
    assert.equal((await factory.databases())[0].version, version)
  })
  await test('旧主键、私有招式所属组和成员引用一同整理 v' + version, async () => {
    const factory = new IDBFactory()
    await seedPhysical(factory, version, { ...own, ownerGroupId: ' g ' }, [{ ...group, id: ' g ' }], scheme('A'))
    const store = open(factory)
    const snap = await store.readFullSnapshot()
    store.close()
    assert.equal(snap.customSkills[0].ownerGroupId, snap.customGroups[0].id)
  })
}
await test('首次迁移单独追溯损坏方案也保留实际引用的旧组和原始招式', async () => {
  const factory = new IDBFactory(), storage = open(factory)
  const s = { ...unused, id: 42, agentId: 'unknown' }
  const g = { ...group, members: [{ skillId: 42, count: 1, order: 0, includeInFlow: false }] }
  const bad = { ...scheme('B', { skillGroupId: group.id }), panelState: null }
  const data = { [keys.schemeStore]: JSON.stringify({ ...packet([{ ...scheme('A'), slots: [] }, bad]), version: 3 }),
    [keys.customSkills]: JSON.stringify([s]), [keys.customSkillGroups]: JSON.stringify([g]) }
  await confirmCalculatorStorageMigration({ storage, getLegacyItem: k => data[k] ?? null })
  storage.close()
  const reader = open(factory)
  const rows = (await reader.readCatalogSnapshot()).quarantinedSchemes
  const records = await Promise.all(rows.map(q => reader.readQuarantineRecord(q.id)))
  reader.close()
  const archived = records.find(q => q.raw.id === bad.id)
  assert.deepEqual(archived.dependencies.customSkills, [s])
  assert.deepEqual(archived.dependencies.skillGroups, [g])
})

await test('浏览器旧库的招式 ID 去空格后与预设冲突，不能接管 999% 的自建招式', async () => {
  const { createPinia, disposePinia } = await import('pinia')
  const { useCalculatorBuffStore } = await import('../src/stores/calculatorBuffs.ts')
  const factory = new IDBFactory(), pinia = createPinia()
  const original = { ...own, id: ' sk-yixuan-nk-1371010-main ', baseMult: 999 }
  const g = { ...group, members: [{ skillId: original.id, count: 1, order: 0 }] }
  await seedPhysical(factory, 6, original, [g], scheme('A'))
  const storage = open(factory)
  try {
    const snap = await storage.readFullSnapshot()
    const store = useCalculatorBuffStore(pinia)
    store.customSkills = snap.customSkills
    store.localArchiveStatus = 'ready'
    assert.equal(store.findSkill(original.id.trim()).baseMult, 999)
    store.presetSkills = catalogue.skills
    assert.equal(store.findSkill(original.id.trim()), null)
    assert.equal(store.localArchiveReady, true)
    assert.equal(store.findSkill(duplicatePresetSkill.id)?.id, duplicatePresetSkill.id)
    assert.ok(!store.availableSkills.some(s => s.id === original.id.trim()))
    assert.ok(store.localArchiveConflict.includes(original.id.trim()))
    assert.equal((await storage.readFullSnapshot()).customSkills[0].baseMult, 999)
  } finally { storage.close(); disposePinia(pinia) }
})

for (const mode of ['merge', 'shared']) {
  await test('私有招式的所属组撞号时拒绝改挂，原库和重复导入均安全 ' + mode, async () => {
    const factory = new IDBFactory()
    const skill = { ...own, ownerGroupId: group.id }
    const local = packet([scheme('原组')], [skill], [{ ...group, name: '本地组' }])
    const { snap } = await reopen(factory, local)
    const storage = open(factory)
    const incoming = packet([scheme('外部')], [skill], [group])
    for (let i = 0; i < 2; i++) {
      const result = await importOne(storage, incoming, mode)
      assert.match(result.errors.join(), /私有招式.*g/)
      assert.deepEqual(await storage.readFullSnapshot(), snap)
    }
    storage.close()
    const { entries } = await reopen(factory, { ...incoming, skillGroups: local.skillGroups })
    assert.equal(entries.length, 1)
  })
}

for (const version of [0, 3]) {
  await test('隔离旧流程时可单独取回原始招式和组的数字编号 ' + (version || 'localStorage'), async () => {
    const factory = new IDBFactory()
    const s = { ...unused, id: 42, agentId: 'unknown' }
    const g = { ...group, id: 7, members: [{ skillId: 42, count: 1, order: 0, includeInFlow: false }] }
    const record = scheme('A', { skillGroupId: '7' })
    if (version) await seedPhysical(factory, version, s, [g], record)
    else {
      const storage = open(factory)
      const data = { [keys.schemeStore]: JSON.stringify({ ...packet([record]), version: 3 }),
        [keys.customSkills]: JSON.stringify([s]), [keys.customSkillGroups]: JSON.stringify([g]) }
      await confirmCalculatorStorageMigration({ storage, getLegacyItem: k => data[k] ?? null })
      storage.close()
    }
    const reader = open(factory)
    const { store } = await reader.readFullSnapshot()
    const recovery = await reader.readQuarantineRecord(version ? 't40-group:7' : 'legacy-group:0:7')
    reader.close()
    const raw = JSON.parse(Object.values(store.schemes)[0].flowVariants.variants[0].rawJson)
    assert.deepEqual(raw.slots, record.slots)
    assert.deepEqual(recovery.dependencies.customSkills, [s])
    assert.deepEqual(recovery.raw, g)
  })
}

const privateOwn = { ...own, baseMult: 999, ownerGroupId: group.id }
for (const mode of ['merge', 'replace', 'shared']) {
  for (const [label, skill, groups] of [
    ['非法所属编号', { ...privateOwn, ownerGroupId: { id: group.id } }, [group]],
    ['去重后只剩预设组', { ...privateOwn, agentId: preset.agentId, ownerGroupId: preset.id }, [preset]],
  ]) {
    await test('写入前核实私有招式的有效自建归属 ' + mode + label, async () => {
      const factory = new IDBFactory()
      const { snap } = await reopen(factory, packet([scheme('本机')], [], []))
      const storage = open(factory)
      try {
        const data = packet([scheme('外部', { skillId: 'own' }, skill.agentId)], [skill], groups)
        const result = await importOne(storage, data, mode)
        assert.match(result.errors.join(), /私有招式.*own/)
      } finally { storage.close() }
      const reader = open(factory)
      try { assert.deepEqual(await reader.readFullSnapshot(), snap) } finally { reader.close() }
    })
  }
  if (mode !== 'replace') {
    await test('不同文件的同号私有招式不能替来件补缺 ' + mode, async () => {
      const factory = new IDBFactory()
      const { snap } = await reopen(factory, packet([scheme('本机')], [privateOwn], [group]))
      const storage = open(factory)
      try {
        for (const source of ['custom', undefined]) {
          const data = packet([scheme('外部', { skillId: own.id, skillSource: source })], [], [])
          const result = await importOne(storage, data, mode)
          assert.match(result.errors.join(), /私有招式.*own/)
          assert.deepEqual(await storage.readFullSnapshot(), snap)
        }
      } finally { storage.close() }
    })
  }
}

for (const version of [0, 3, 5, 6]) {
  await test('组被剔除后只隔离失去归属的私有招式和出招 ' + (version || 'localStorage'), async () => {
    const factory = new IDBFactory()
    const broken = { ...own, id: 'bad', agentId: 'unknown', damageType: 'direct' }
    const skills = version === 6 ? [privateOwn] : [privateOwn, broken]
    const groups = version === 6 ? [] : [{ ...group, members: [...group.members, { skillId: 'bad', order: 2, count: 1 }] }]
    const record = scheme('私有')
    if (version) await seedPhysical(factory, version, skills, groups, record)
    else {
      const storage = open(factory)
      const data = { [keys.schemeStore]: JSON.stringify({ ...packet([record, { ...scheme('正常'), slots: [] }]), version: 3 }),
        [keys.customSkills]: JSON.stringify(skills), [keys.customSkillGroups]: JSON.stringify(groups) }
      try { await confirmCalculatorStorageMigration({ storage, getLegacyItem: k => data[k] ?? null }) }
      finally { storage.close() }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const storage = open(factory)
      try {
        const snap = await storage.readFullSnapshot()
        assert.deepEqual(snap.customGroups, [])
        assert.deepEqual(snap.customSkills.map(s => s.id), [])
        const list = (await storage.readCatalogSnapshot()).quarantinedSchemes
        const entries = await Promise.all(list.map(q => storage.readQuarantineRecord(q.id)))
        assert.ok(entries.some(q => q.raw.id === 'own' && q.raw.baseMult === 999 && q.raw.ownerGroupId === 'g'))
        const saved = Object.values(snap.store.schemes).find(s => s.name === record.name)
        assert.equal(saved.flowVariants.activeId, null)
        assert.match(saved.flowVariants.variants[0].rawJson, /own/)
        if (!version) assert.ok(Object.values(snap.store.schemes).some(s => s.name === '正常'))
      } finally { storage.close() }
    }
  })
}

for (const version of [0, 3, 5, 6]) {
  await test('所属编号损坏不应阻断健康招式的转存和重开 ' + (version || 'localStorage'), async () => {
    const factory = new IDBFactory()
    const broken = { ...privateOwn, ownerGroupId: { id: 'g' } }
    const good = { ...own, id: 'healthy' }
    const record = scheme('受影响')
    const skills = [broken, good]
    if (version) await seedPhysical(factory, version, skills, [group], record)
    else {
      const storage = open(factory)
      const data = { [keys.schemeStore]: JSON.stringify({ ...packet([record, scheme('健康', { skillId: good.id })]), version: 3 }),
        [keys.customSkills]: JSON.stringify(skills), [keys.customSkillGroups]: JSON.stringify([group]) }
      try { await confirmCalculatorStorageMigration({ storage, getLegacyItem: k => data[k] ?? null }) }
      finally { storage.close() }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const storage = open(factory)
      try {
        const snap = await storage.readFullSnapshot()
        assert.deepEqual(snap.customSkills.map(s => s.id), [good.id])
        assert.deepEqual(snap.customGroups, [])
        const list = (await storage.readCatalogSnapshot()).quarantinedSchemes
        const entries = await Promise.all(list.map(q => storage.readQuarantineRecord(q.id)))
        assert.deepEqual(entries.find(q => q.raw.id === own.id)?.raw, broken)
        const all = Object.values(snap.store.schemes)
        const affected = all.find(s => s.name === record.name).flowVariants
        assert.equal(affected.activeId, null)
        assert.match(affected.variants[0].rawJson, /own/)
        if (!version) assert.ok(all.some(s => s.name === '健康' && s.flowVariants?.activeId !== null))
      } finally { storage.close() }
    }
  })
}
