import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindVueFunctions } from './_vueSetupHarness.mjs'
import { IDBFactory } from 'fake-indexeddb'
import { upgradeSchemeFolder } from './scheme-file-upgrade.mjs'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { confirmCalculatorStorageMigration, CALCULATOR_LEGACY_STORAGE_KEYS as keys } from '../src/utils/calculatorStorageMigration.ts'
import { importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { legacyFormulaBatch } from '../src/utils/legacySkillFormulas.ts'
import { flowArchiveForStorage, normalizeStoredFlows, splitSharedPreparation, slotsWithSharedPreparation } from '../src/utils/skillFlowVariants.ts'
import { rewriteScheme } from '../src/utils/schemePack.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'

const skill = { agentId: '', source: 'custom', damageType: 'direct', baseMult: 123, multiplierMode: 'fixed', skillTypes: [] }
const customSkills = [{ ...skill, id: 'pub', name: '公用' }, { ...skill, id: 'own', agentId: 'yixuan', name: '自用' }]
const group = (id, skillId) => ({ id, name: id, agentId: 'yixuan', source: 'custom', members: [{ skillId, order: 0, count: 1 }] })
const skillGroups = [group('g', 'pub'), group('padded', ' pub '), group('safe', ' own ')]
const variant = (id, ref) => ({ id, name: id, kind: 'editable', slots: [{
  prepared: [{ id: 'p', skillSource: 'custom', ...ref }],
  flow: [{ id: id + '-row', preparedId: 'p', count: 1, ownerAgentId: 'yixuan' }],
}] })
const variants = [variant('a', { skillId: ' pub ' }), variant('b', { skillGroupId: ' g ' }),
  variant('c', { skillGroupId: 'padded' }), variant('d', { skillGroupId: ' safe ' }),
  { id: 'bad', name: '损坏', kind: 'editable', slots: null }, variant('e', { skillId: ' own ' })]
const entry = { id: 's:/示例', name: '示例', folder: '', savedAt: 1, teamSlots: [{ agentId: 'yixuan' }],
  panelState: {}, flowVariants: { activeId: 'b', variants } }
const pack = { type: 'zzz-hp-schemes', version: 5, dirs: {}, schemes: { [entry.id]: entry }, customSkills, skillGroups }
const modes = ['首次迁移', 'merge', 'replace', '共用']
async function reopenScheme(pack, mode) {
  const { customSkills, skillGroups } = pack
  const [entry] = Object.values(pack.schemes)
  const factory = new IDBFactory()
  const open = () => createCalculatorStorage({ factory, databaseName: mode })
  const storage = open()
  if (mode === '首次迁移') {
    const source = { [keys.schemeStore]: JSON.stringify({ version: 3, dirs: {}, schemes: pack.schemes }),
      [keys.customSkills]: JSON.stringify(customSkills), [keys.customSkillGroups]: JSON.stringify(skillGroups) }
    await confirmCalculatorStorageMigration({ storage, getLegacyItem: key => source[key] ?? null })
  } else {
    const report = mode === '共用'
      ? await useSharedSchemeIntoStorage({ id: 'shared', name: entry.name, payload: entry,
        dependencies: { customSkills, skillGroups } }, { storage })
      : await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), { storage, mode })
    assert.deepEqual(report.errors, [])
  }
  storage.close()
  const reopened = open()
  const snap = await reopened.readFullSnapshot()
  const stored = Object.values(snap.store.schemes)[0]
  const archive = stored.flowVariants
  const hits = archive.variants.filter(v => v.kind === 'editable').flatMap(v => resolveFlow({
    teamSlots: stored.teamSlots, slots: v.slots,
    findSkill: id => snap.customSkills.find(s => s.id === id),
  }).hits)
  reopened.close()
  return { archive, hits, snap }
}
const results = {}
for (const mode of modes) {
  const { archive, hits } = await reopenScheme(pack, mode)
  results[mode] = [archive.activeId, archive.variants.map(v => v.kind), hits.map(h => h.skill.damageType)]
  assert.deepEqual(JSON.parse(archive.variants[0].rawJson).variant, variants[0], mode + '保留冲突流程原文')
  for (const index of [1, 2, 3]) {
    assert.deepEqual(JSON.parse(archive.variants[index].rawJson), variants[index], mode + '保留旧组流程原文')
    assert.match(archive.variants[index].reason, /旧技能组.*自行重建/)
  }
  assert.deepEqual(JSON.parse(archive.variants[4].rawJson), variants[4])
}

async function checkEntryPoints(input, check) {
  const dir = mkdtempSync(join(tmpdir(), 'scheme-roundtrip-'))
  try {
    writeFileSync(join(dir, 'current.json'), JSON.stringify(input))
    await upgradeSchemeFolder({ input: dir, out: join(dir, 'out') })
    const converted = JSON.parse(readFileSync(join(dir, 'out/converted/current.json'), 'utf8'))
    for (const mode of modes) await check(await reopenScheme(input, mode), mode)
    for (const mode of ['merge', 'replace']) await check(await reopenScheme(converted, mode), '命令行+' + mode)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const dir = mkdtempSync(join(tmpdir(), 'scheme-refs-'))
try {
  for (const v of variants.filter(v => v.id !== 'bad')) {
    writeFileSync(join(dir, v.id + '.json'), JSON.stringify({ ...pack,
      schemes: { [entry.id]: { ...entry, flowVariants: { activeId: v.id, variants: [v] } } } }))
  }
  const result = await upgradeSchemeFolder({ input: dir, out: join(dir, 'out') })
  const report = JSON.parse(readFileSync(result.report, 'utf8'))
  results.cli = report.results.sort((a,b) => a.file.localeCompare(b.file)).map(row =>
    row.converted?.length ? '正常' : /旧技能组.*自行重建/.test(JSON.stringify(row.failed)) ? '退役'
      : JSON.stringify(row.failed).includes('跨持有者公式冲突') ? '隔离' : '误报')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const expected = ['e', ['isolated', 'isolated', 'isolated', 'isolated', 'isolated', 'editable'], ['pierce']]
assert.deepEqual(results, { 首次迁移: expected, merge: expected, replace: expected, 共用: expected, cli: ['隔离', '退役', '退役', '退役', '正常'] })
console.log('通过同一批原始招式引用在首次迁移、方案合并/覆盖、共用和命令行中的核对与重开结算')

const memberCases = [
  { id: 'padded', order: 0, skillId: ' own ', memberKey: '0: own ' },
  { id: 'old', order: 1, skillId: 'own' },
  { id: 'other-order', order: 2, skillId: 'own', memberKey: '1:own' },
]
const members = memberCases.map(({ id, skillId, memberKey }) => {
  const v = variant(id, { skillGroupId: id, memberAgents: [{ skillId, memberKey, triggerAgentId: 'yixuan' }] })
  v.slots[0].flow[0].memberOverrides = [{ skillId, memberKey, count: 7, staggerPhase: 'stagger',
    buffOverrides: { disabledEffectIds: ['B'] } }]
  return v
})
const healthy = variant('healthy', { skillId: 'own', triggerAgentId: 'yixuan' })
Object.assign(healthy.slots[0].flow[0], { count: 7, staggerPhase: 'stagger', buffOverrides: { disabledEffectIds: ['B'] } })
const memberPack = { ...pack, customSkills: [customSkills[1]], skillGroups: memberCases.map(({ id, order, skillId }) =>
  ({ ...group(id, skillId), members: [{ skillId, count: 1, order }] })),
  schemes: { [entry.id]: { ...entry, flowVariants: { activeId: 'padded', variants: [...members, healthy] } } } }
for (const mode of modes) {
  const { archive, hits, snap } = await reopenScheme(memberPack, mode)
  const page = splitSharedPreparation(archive)
  assert.equal(page.archive.activeId, 'healthy')
  assert.equal(page.prepared[0][0].triggerAgentId, 'yixuan')
  assert.deepEqual(hits.map(hit => [hit.count, hit.staggerPhase, hit.buffOverride?.disabledEffectIds]), [[7, 'stagger', ['B']]])
  for (const [index, original] of members.entries()) {
    const isolated = archive.variants[index]
    assert.deepEqual(JSON.parse(isolated.rawJson), JSON.parse(JSON.stringify(original)), mode)
    assert.equal(snap.customGroups.find(g => g.id === original.id).members[0].order, memberCases[index].order)
  }
}
const mapped = rewriteScheme(memberPack.schemes[entry.id], { own: 'new:own' }, { padded: 'new-group' })
for (const [index, original] of members.entries()) {
  assert.equal(mapped.flowVariants.variants[index].rawJson, JSON.stringify(original))
}
assert.equal(mapped.flowVariants.variants[3].slots[0].prepared[0].skillId, 'new:own')
const repeated = splitSharedPreparation({ activeId: 'old', variants: [members[1]] })
assert.equal(repeated.archive.activeId, null)
assert.equal(repeated.archive.variants[0].rawJson, JSON.stringify(members[1]))
assert.equal(members[1].slots[0].flow[0].memberOverrides[0].memberKey, undefined)

const current = { ...customSkills[1], damageType: 'normal' }
const currentPack = { ...pack, customSkills: [current], skillGroups: [group('g', ' own ')],
  schemes: { [entry.id]: { ...entry, flowVariants: { activeId: 'a', variants: [
    variant('a', { skillId: ' own ' }), variant('b', { skillId: ' own ', alias: '备用' }),
  ] } } } }
const storedReferences = {}
await checkEntryPoints(currentPack, ({ archive, hits }, mode) => {
  assert.deepEqual(hits.map(hit => hit.skill.id), ['own', 'own'], mode)
  storedReferences[mode] = archive.variants.map(v => v.slots[0].prepared[0].skillId)
  assert.equal(archive.variants[1].slots[0].prepared[0].alias, '备用')
})
assert.deepEqual(storedReferences, Object.fromEntries([...modes, '命令行+merge', '命令行+replace'].map(mode => [mode, ['own', 'own']])))

const malformed = variant('invalid', { skillId: ' own ' })
malformed.slots[0].flow[0].count = 'bad'
const raw = { flowVariants: { activeId: 'invalid', variants: [malformed] } }
const reviewed = normalizeStoredFlows(legacyFormulaBatch([current], []).upgrade(raw, '旧浏览器记录'))
assert.deepEqual(JSON.parse(reviewed.flowVariants.variants[0].rawJson), malformed, '先隔离，再整理健康引用')

const factory = new IDBFactory()
const open = () => createCalculatorStorage({ factory, databaseName: 'fresh' })
const fresh = open()
const saved = await fresh.createSchemeV4({ entry: { ...memberPack.schemes[entry.id], order: 0 } })
fresh.close()
const restored = open()
const local = (await restored.readScheme(saved.entry.id)).entry
restored.close()
assert.equal(local.flowVariants.variants[0].rawJson, JSON.stringify(members[0]), '本机新建后重开不改成员键')

// 同页打开缺组方案，后续合并使定义出现。活动和后台流程均应与重新打开一致。
const defs = { ...group('later', 'own'), members: [1, 3].map(order => ({ order, count: 2, skillId: 'own' })) }
const lateFlow = id => {
  const flow = variant(id, { skillGroupId: 'later', memberAgents: [{ skillId: 'own', triggerAgentId: 'yixuan' }] })
  flow.slots[0].flow[0].memberOverrides = [
    { skillId: 'own', count: 7, staggerPhase: 'stagger', buffOverrides: { disabledEffectIds: ['A'] } },
    { skillId: 'own', memberKey: '3:own', count: 11, buffOverrides: { disabledEffectIds: ['B'] } },
  ]
  return flow
}
const incomplete = { ...entry, flowVariants: { activeId: 'first', variants: [lateFlow('first'), lateFlow('second'), healthy] } }
const latePack = { ...pack, customSkills: [current], skillGroups: [], schemes: { [entry.id]: incomplete } }
const load = (storage, pack, mode = 'merge') => importDamageCalcHistoryIntoStorage(JSON.stringify(pack), { storage, mode })
const later = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'late' })
const initial = await load(later, latePack, 'replace')
assert.equal(initial.missingGroupCount, 0)
const existing = Object.values((await later.readFullSnapshot()).store.schemes)[0]
const page = splitSharedPreparation(existing.flowVariants)
const edit = slotsWithSharedPreparation(page.archive.variants[2].slots, page.prepared)[0].flow[0]
edit.count = 8
edit.buffOverrides.disabledEffectIds.push('C')
assert.deepEqual((await load(later, { ...latePack, schemes: {}, skillGroups: [defs] })).errors, [])
const afterMerge = await later.readFullSnapshot()
assert.equal(afterMerge.customGroups[0].members.length, 2)
assert.deepEqual(splitSharedPreparation(existing.flowVariants).archive.variants.slice(0, 2),
  page.archive.variants.slice(0, 2), '后到定义不能复活旧组')
const active = flowArchiveForStorage(page.archive, page.prepared)
assert.deepEqual(active.variants.slice(0, 2), existing.flowVariants.variants.slice(0, 2))
assert.deepEqual(active.variants[2].slots[0].flow[0], { ...healthy.slots[0].flow[0], count: 8, buffOverrides: { disabledEffectIds: ['B', 'C'] } })
later.close()

for (const mode of ['merge', '共用']) {
  const d = createCalculatorStorage({ factory: new IDBFactory(), databaseName: mode })
  await load(d, { ...latePack, schemes: {}, skillGroups: [defs], customSkills: [{ ...current, baseMult: 888 }] }, 'replace')
  const result = mode === 'merge' ? await load(d, latePack) :
    await useSharedSchemeIntoStorage({ id: 's', name: entry.name, payload: incomplete, dependencies: latePack }, { storage: d })
  assert.deepEqual(result.errors, [])
  assert.equal(result.remappedSkills, 1)
  const snapshot = await d.readFullSnapshot()
  const [loaded] = Object.values(snapshot.store.schemes)
  const remapped = snapshot.customSkills.find(skill => skill.baseMult === 123)
  assert.equal(loaded.flowVariants.variants[2].slots[0].prepared[0].skillId, remapped.id)
  assert.equal(loaded.flowVariants.variants[0].rawJson, JSON.stringify(lateFlow('first')))
  assert.equal(snapshot.customGroups[0].members[0].skillId, 'own')
  const good = { ...entry, id: 's:/健康', name: '健康', flowVariants: { activeId: 'good', variants: [variant('good', { skillId: 'own' })] } }
  const result2 = await load(d, { ...latePack, schemes: { ...latePack.schemes, [good.id]: good } })
  assert.deepEqual([result2.added, result2.skipped], [1, 1])
  assert.ok(Object.values((await d.readFullSnapshot()).store.schemes).some(e => e.name === '健康'))
  d.close()
}
for (const mode of ['merge', 'replace', '共用']) {
  const d = createCalculatorStorage({ factory: new IDBFactory(), databaseName: mode })
  await load(d, { ...pack, schemes: {}, skillGroups: [group('g', 'pub')], customSkills: [] }, 'replace')
  const raw = { ...entry, flowVariants: { activeId: 'b', variants: [variants[1], variant('good', { skillId: 'ordinary' })] } }
  const data = { ...pack, customSkills: [customSkills[0]], schemes: { [entry.id]: raw } }
  delete data.skillGroups
  const result = mode === '共用'
    ? await useSharedSchemeIntoStorage({ id: 's', name: entry.name, payload: raw, dependencies: data }, { storage: d })
    : await load(d, data, mode)
  assert.deepEqual(result.errors, [])
  const migrated = Object.values((await d.readFullSnapshot()).store.schemes)[0]
  assert.match(migrated.flowVariants.variants[0].reason, /旧技能组.*自行重建/, mode)
  assert.equal(migrated.flowVariants.activeId, 'good')
  d.close()
}

const numericPack = { ...latePack, customSkills: [{ ...customSkills[0], id: '123' }],
  skillGroups: [group('later', 123)] }
for (const mode of modes) {
  const { archive } = await reopenScheme(numericPack, mode)
  assert.match(archive.variants[0].reason, /旧技能组.*自行重建/, mode)
  assert.equal(archive.variants[0].rawJson, JSON.stringify(lateFlow('first')))
}

for (const type of ['damaged', 'late-collision', 'late-legacy']) {
  const d = createCalculatorStorage({ factory: new IDBFactory(), databaseName: type })
  const prior = type === 'late-legacy' ? [] : [{ ...current, baseMult: 888 }]
  await load(d, { ...latePack, schemes: {}, customSkills: prior, skillGroups: type === 'damaged' ? [defs] : [] }, 'replace')
  const missing = lateFlow('unknown')
  const keep = variant('keep', { skillId: 'own' })
  if (type === 'damaged') missing.slots[0].flow[0].count = 'bad'
  const owner = type === 'late-legacy' ? [{ ...current, agentId: '', damageType: 'direct' }] : [current]
  const data = { ...latePack, customSkills: owner, schemes: { [entry.id]: { ...entry, flowVariants: {
    activeId: 'unknown', variants: [missing, ...(type === 'late-legacy' ? [] : [keep])],
  } } } }
  const result = await load(d, data)
  if (type !== 'damaged') await load(d, { ...latePack, schemes: {}, customSkills: [], skillGroups: [defs] })
  const stored = Object.values((await d.readFullSnapshot()).store.schemes)[0]
  if (type !== 'late-legacy') {
    assert.equal(result.added, 1, type + ' 不能隔离健康流程')
    assert.equal(stored.flowVariants.activeId, 'keep')
    assert.equal(stored.flowVariants.variants[0].kind, 'isolated')
    assert.equal(stored.flowVariants.variants[1].kind, 'editable')
  } else {
    assert.ok(result.quarantinedCount || stored.flowVariants.activeId === null, '无定义时不能提前放行未知公式')
  }
  d.close()
}

// 真实保存结构会让每套流程携带全部准备项，只有使用冲突组的流程应被隔离。
for (const conflict of ['换号', '旧公式']) {
  const d = createCalculatorStorage({ factory: new IDBFactory(), databaseName: conflict })
  const base = conflict === '换号' ? [{ ...current, baseMult: 888 }] : []
  await load(d, { ...latePack, schemes: {}, customSkills: base }, 'replace')
  const safe = variant('safe', { skillId: 'own' })
  const bad = lateFlow('bad')
  safe.slots[0].prepared.push({ ...bad.slots[0].prepared[0], id: 'unused' })
  const shared = splitSharedPreparation({ activeId: 'bad', variants: [safe, bad] })
  const flowVariants = flowArchiveForStorage(shared.archive, shared.prepared)
  assert.equal(flowVariants.variants[0].slots[0].prepared.length, 2)
  const result = await load(d, { ...latePack, schemes: { [entry.id]: { ...entry, flowVariants } },
    customSkills: conflict === '换号' ? [current] : [current, customSkills[0]] })
  assert.equal(result.added, 1, conflict)
  const stored = Object.values((await d.readFullSnapshot()).store.schemes)[0]
  assert.equal(stored.flowVariants.activeId, 'safe', conflict)
  assert.deepEqual(stored.flowVariants.variants.map(v => v.kind), ['editable', 'isolated'])
  d.close()
}

// 后续导入的组可作为管理资料保留，原始出招始终隔离且不提示补组。
for (const remap of [true, false]) {
  const d = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'reverse-' + remap })
  const prior = [{ ...current, baseMult: remap ? 888 : 123 }]
  const seed = { ...latePack, customSkills: prior, skillGroups: [{ ...defs, id: 'other' }] }
  await load(d, seed, 'replace')
  const extra = { ...latePack, skillGroups: [defs], schemes: {} }
  const second = await load(d, extra)
  assert.deepEqual(second.errors, [])
  assert.equal(second.missingGroupCount, 0, '不能把旧组列为必需依赖')
  const formMessage = { value: '' }
  const { applyPackOutcome } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcHistorySection.vue', import.meta.url),
    ['applyPackOutcome', 'formatImportResult', 'pendingImportHint'], { formMessage, libraryTab: { value: 'mine' } },
  )
  for (const kind of ['import', 'shared']) {
    applyPackOutcome({ kind, ok: true, report: second }, kind)
    assert.equal(formMessage.value.includes('技能组引用待补'), false, kind + ' 不提示补组')
  }
  const third = await load(d, { ...latePack, skillGroups: [defs] })
  assert.deepEqual(third.errors, [])
  const snapshot = await d.readFullSnapshot()
  const received = snapshot.customGroups.find(g => g.members[0].skillId !== 'own' || !remap)
  assert.equal(snapshot.customSkills.find(s => s.id === received.members[0].skillId).baseMult, 123)
  const schemes = Object.values(snapshot.store.schemes)
  assert.equal(schemes.length, remap ? 2 : 1)
  for (const target of schemes) {
    const active = splitSharedPreparation(target.flowVariants)
    assert.equal(active.archive.activeId, 'healthy')
    assert.equal(active.archive.variants[0].rawJson, JSON.stringify(lateFlow('first')))
    assert.equal(active.archive.variants[1].rawJson, JSON.stringify(lateFlow('second')))
  }
  d.close()
}
