import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { REPO_ROOT } from './_paths.mjs'
import { CALCULATOR_STORAGE_SCHEMA, createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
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
  type: 'zzz-hp-schemes', version: 6, dirs: {}, schemes: Object.fromEntries(entries.map(e => [e.id, e])), customSkills, skillGroups,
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
  for (const fields of [{ customSkills: { own } }, { skillGroups: {} }, { version: 7 }, { entries: [] }, { dirs: [] },
    { skillGroups: [{ ...group, members: {} }] }, { skillGroups: [{ ...group, name: '' }] },
    { skillGroups: [{ ...group, members: [...group.members, { skillId: null }] }] }]) {
    const result = await importDamageCalcHistoryIntoStorage(JSON.stringify({ ...packet([scheme('新')]), ...fields }),
      { mode: 'replace', storage })
    assert.ok(result.errors.length, JSON.stringify(fields))
    assert.deepEqual(await storage.readFullSnapshot(), snap)
  }
  storage.close()
})

await test('共用方案与本机同号，数字编号的原倍率不被本机覆盖', async () => {
  const factory = new IDBFactory()
  await reopen(factory, packet([], [{ ...own, id: '42', baseMult: 999 }], []), 'replace')
  const storage = open(factory)
  const result = await useSharedSchemeIntoStorage({ version:6, id: 'pub', name: '公用', payload: scheme('公用', { skillId: '42' }),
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

const catalogue = JSON.parse(readFileSync(join(REPO_ROOT, 'zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json'), 'utf8'))
const preset = catalogue.skillGroups.find(g => g.id === 'sg-banyue-muz9gq6u')
const { exportDamageCalcHistoryFromStorage } = await import('../src/utils/damageCalcHistory.ts')
const duplicateGroups = [
  { ...group, id: 7 },
  { ...group, id: '7', members: [{ skillId: 'b', count: 1, order: 0 }] },
]
const withConflict = groups => packet([scheme('冲突')], [own, { ...own, id: 'b', baseMult: 789 }], groups)
for (const mode of ['merge', 'replace', 'shared']) {
  await test('拒绝技能组编号归一后的冲突，交换顺序不改变本机库 ' + mode, async () => {
    const factory = new IDBFactory()
    const { snap } = await reopen(factory, packet([scheme('健康')]))
    const storage = open(factory)
    for (const groups of [duplicateGroups, [...duplicateGroups].reverse()]) {
      const pack = withConflict(groups)
      const report = mode === 'shared'
        ? await useSharedSchemeIntoStorage({ version:6, id: 'pub', name: '公用', dependencies: pack,
          payload: Object.values(pack.schemes)[0] }, { storage })
        : await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), { storage, mode })
      assert.match(report.errors.join(), /技能组.*7/)
      assert.deepEqual(await storage.readFullSnapshot(), snap)
    }
    storage.close()
  })
}

const presetOptions = { presetGroups: catalogue.skillGroups, presetSkills: catalogue.skills }
const independent = { ...own, id: 'independent' }
const withIndependent = (name, skill, owner) => packet([scheme(name, { skillId: independent.id })], [skill, independent], [owner])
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
    ? useSharedSchemeIntoStorage({ version:6, id: 'ref', name: '外部', dependencies: pack,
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
for (const mode of ['merge', 'shared']) {
  await test('私有招式的所属组撞号时拒绝改挂，原库和重复导入均安全 ' + mode, async () => {
    const factory = new IDBFactory()
    const skill = { ...own, ownerGroupId: group.id }
    const local = withIndependent('原组', skill, { ...group, name: '本地组' })
    const { snap } = await reopen(factory, local)
    const storage = open(factory)
    const incoming = withIndependent('外部', skill, group)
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

const privateOwn = { ...own, baseMult: 999, ownerGroupId: group.id }
for (const mode of ['merge', 'replace', 'shared']) {
  for (const [label, skill, groups] of [
    ['非法所属编号', { ...privateOwn, ownerGroupId: { id: group.id } }, [group]],
    ['去重后只剩预设组', { ...privateOwn, agentId: preset.agentId, ownerGroupId: preset.id }, [preset]],
  ]) {
    await test('写入前核实私有招式的有效自建归属 ' + mode + label, async () => {
      const factory = new IDBFactory()
      const { snap } = await reopen(factory, packet([scheme('本机')], [own], []))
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
      const { snap } = await reopen(factory, withIndependent('本机', privateOwn, group))
      const storage = open(factory)
      try {
        for (const source of ['custom', undefined]) {
          const data = packet([scheme('外部', { skillId: own.id, skillSource: source })], [], [])
          const result = await importOne(storage, data, mode)
          assert.match(result.errors.join(), /招式.*own.*(?:缺少|来源|不存在)/)
          assert.deepEqual(await storage.readFullSnapshot(), snap)
        }
      } finally { storage.close() }
    })
  }
}
