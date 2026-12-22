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
function scheme(name, reference = { skillGroupId: group.id }, owner = own.agentId) {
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
    const pkg = packet([scheme('冲突')], [{ ...own, id, agentId: '', damageType: 'direct' }],
      [{ ...group, members: [{ skillId: 42, count: 1, order: 0 }] }])
    const { entries } = await reopen(new IDBFactory(), { ...pkg, version: 4 }, 'replace')
    assert.match(entries[0].flowVariants?.variants[0].reason ?? '', /42 跨持有者公式冲突/)
  })
}

await test('共用方案与本机同号，数字编号的原倍率不被本机覆盖', async () => {
  const factory = new IDBFactory()
  await reopen(factory, packet([], [{ ...own, id: '42', baseMult: 999 }], []), 'replace')
  const storage = open(factory)
  const result = await useSharedSchemeIntoStorage({ id: 'pub', name: '公用', payload: scheme('公用'),
    dependencies: { customSkills: [{ ...own, id: 42 }], skillGroups: [{ ...group, members: [{ skillId: 42, count: 1, order: 0 }] }] } },
  { storage })
  assert.deepEqual(result.errors, [])
  storage.close()
  const reader = open(factory)
  const snap = await reader.readFullSnapshot()
  reader.close()
  const stored = Object.values(snap.store.schemes)[0]
  const { hits } = resolveFlow({ ...stored, findSkill: id => snap.customSkills.find(s => s.id === id),
    findSkillGroup: id => snap.customGroups.find(g => g.id === id) })
  assert.deepEqual(hits.map(h => h.skill.baseMult), [123])
  assert.equal(snap.customSkills.find(s => s.id === '42').baseMult, 999)
})

await test('本机另有同内容的组时补齐指定组，重复导入不改号、不新增方案', async () => {
  const factory = new IDBFactory()
  const a = scheme('A')
  const variant = { kind: 'editable', id: 'x', name: 'X', slots: a.slots }
  delete a.slots
  a.flowVariants = { activeId: 'x', variants: [variant] }
  const before = await reopen(factory, packet([a], [own], [{ ...group, id: 'other' }]), 'replace')
  assert.equal(before.report.missingGroupCount, 1)
  for (let i = 0; i < 3; i++) {
    const { report, entries } = await reopen(factory, packet([a]))
    assert.deepEqual([report.added, report.skipped, report.missingGroupCount, entries.length], [0, 1, 0, 1])
    assert.equal(entries[0].flowVariants.variants[0].slots[0].prepared[0].skillGroupId, 'g')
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
  assert.equal(report.missingGroupCount, 1)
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
      request.result.createObjectStore(name, { keyPath })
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
  tx.objectStore('customSkills').put(skill)
  for (const item of groups) tx.objectStore('customGroups').put(item)
  tx.objectStore('draft').put({ part: 'body', body: { ...body, loadedSchemeId: id } })
  tx.objectStore('draft').put({ part: 'slots', present: true, slots })
  tx.objectStore('draft').put({ part: 'meta', savedAt: 1, revision: 1 })
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
  db.close()
}
for (const version of [0, 2, 3]) {
  await test('旧档中的无关自建招式不影响预设组，升级重开 ' + (version || 'localStorage'), async () => {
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
        const { hits } = resolveFlow({ slots: record.slots ?? [], teamSlots: record.teamSlots,
          findSkill: id => catalogue.skills.find(s => s.id === id), findSkillGroup: id => catalogue.skillGroups.find(g => g.id === id) })
        assert.equal(hits.length, preset.members.length, record.flowVariants?.variants[0]?.reason)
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

await test('补组再导出，合并去重不能误伤覆盖输出中的原组编号和两份方案', async () => {
  for (const other of ['aa', 'other']) {
    const factory = new IDBFactory()
    const a = scheme('A')
    await reopen(factory, packet([a], [own], [{ ...group, id: other }]), 'replace')
    await reopen(factory, packet([a]))
    const storage = open(factory)
    const pack = JSON.parse(await exportDamageCalcHistoryFromStorage([], { storage }))
    storage.close()
    assert.deepEqual(pack.warnings ?? [], [])
    pack.schemes['s:/B'] = scheme('B', { skillGroupId: other })
    const { failed, output } = await convertInFolder(pack)
    assert.deepEqual(failed, [])
    assert.deepEqual(Object.values(output.schemes).map(e => e.slots[0].prepared[0].skillGroupId).sort(), ['g', other].sort())
    const { entries, snap } = await reopen(new IDBFactory(), output)
    assert.equal(entries.length, 1)
    const { hits } = resolveFlow({ ...entries[0], findSkill: id => snap.customSkills.find(s => s.id === id),
      findSkillGroup: id => snap.customGroups.find(g => g.id === id) })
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
      const { hits } = resolveFlow({ ...entry, findSkill: id => snap.customSkills.find(s => s.id === id),
        findSkillGroup: id => snap.customGroups.find(g => g.id === id) })
      assert.deepEqual(hits.map(h => h.skill.baseMult), [123])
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
