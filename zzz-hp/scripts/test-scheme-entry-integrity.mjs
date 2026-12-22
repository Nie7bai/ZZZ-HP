import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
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
