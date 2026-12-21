import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IDBFactory } from 'fake-indexeddb'
import { upgradeSchemeFolder } from './scheme-file-upgrade.mjs'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { confirmCalculatorStorageMigration, CALCULATOR_LEGACY_STORAGE_KEYS as keys } from '../src/utils/calculatorStorageMigration.ts'
import { importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { legacyFormulaBatch } from '../src/utils/legacySkillFormulas.ts'
import { normalizeStoredFlows, splitSharedPreparation } from '../src/utils/skillFlowVariants.ts'
import { ownRowOverride } from '../src/utils/flowBuffTable.ts'
import { findMemberAgents } from '../src/utils/skillGroup.ts'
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
  { id: 'bad', name: '损坏', kind: 'editable', slots: null }]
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
    findSkill: id => snap.customSkills.find(s => s.id === id), findSkillGroup: id => snap.customGroups.find(g => g.id === id),
  }).hits)
  reopened.close()
  return { archive, hits, snap }
}
const results = {}
for (const mode of modes) {
  const { archive, hits } = await reopenScheme(pack, mode)
  results[mode] = [archive.activeId, archive.variants.map(v => v.kind), hits.map(h => h.skill.damageType)]
  for (const [index, original] of variants.slice(0, 3).entries()) {
    assert.deepEqual(JSON.parse(archive.variants[index].rawJson).variant, original, mode + '保留冲突流程原文')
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
  for (const v of variants.slice(0, 4)) {
    writeFileSync(join(dir, v.id + '.json'), JSON.stringify({ ...pack,
      schemes: { [entry.id]: { ...entry, flowVariants: { activeId: v.id, variants: [v] } } } }))
  }
  const result = await upgradeSchemeFolder({ input: dir, out: join(dir, 'out') })
  const report = JSON.parse(readFileSync(result.report, 'utf8'))
  results.cli = report.results.sort((a,b) => a.file.localeCompare(b.file)).map(row =>
    row.converted?.length ? '正常' : JSON.stringify(row.failed).includes('跨持有者公式冲突') ? '隔离' : '误报')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const expected = ['d', ['isolated', 'isolated', 'isolated', 'editable', 'isolated'], ['pierce']]
assert.deepEqual(results, { 首次迁移: expected, merge: expected, replace: expected, 共用: expected, cli: ['隔离', '隔离', '隔离', '正常'] })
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
const memberPack = { ...pack, customSkills: [customSkills[1]], skillGroups: memberCases.map(({ id, order, skillId }) =>
  ({ ...group(id, skillId), members: [{ skillId, count: 1, order }] })),
  schemes: { [entry.id]: { ...entry, flowVariants: { activeId: 'padded', variants: members } } } }
const lost = []
await checkEntryPoints(memberPack, ({ archive, hits, snap }, mode) => {
  const page = splitSharedPreparation(archive, id => snap.customGroups.find(group => group.id === id))
  const old = page.archive.variants.find(v => v.id === 'old').slots[0].flow[0]
  assert.deepEqual(ownRowOverride(old, '1:own')?.disabledEffectIds, ['B'], mode + '流程表读取第 1 段')
  for (const [i, v] of archive.variants.entries()) {
    const prep = v.slots[0].prepared[0]
    const member = snap.customGroups.find(g => g.id === prep.skillGroupId).members[0]
    const agent = findMemberAgents(prep.memberAgents, member)?.triggerAgentId
    const hit = hits[i]
    const matches = v.id !== 'other-order'
    if (hit.count !== (matches ? 7 : 1) || (agent === 'yixuan') !== matches ||
        (hit.staggerPhase === 'stagger') !== matches || (hit.buffOverride?.disabledEffectIds?.[0] === 'B') !== matches) {
      lost.push([mode, v.id, agent, hit.count, hit.staggerPhase, hit.buffOverride])
    }
  }
})
assert.deepEqual(lost, [])
const mapped = rewriteScheme(memberPack.schemes[entry.id], { own: 'new:own' }, { padded: 'new-group' })
assert.deepEqual(mapped.flowVariants.variants.map(v => v.slots[0].flow[0].memberOverrides[0].memberKey),
  ['0:new:own', undefined, '1:new:own'])
assert.equal(mapped.flowVariants.variants[0].slots[0].prepared[0].memberAgents[0].memberKey, '0:new:own')

const repeated = splitSharedPreparation({ activeId: 'old', variants: [members[1]] },
  () => ({ members: [1, 3].map(order => ({ skillId: 'own', order })) }))
const expanded = repeated.archive.variants[0].slots[0].flow[0].memberOverrides
assert.deepEqual(expanded.map(row => [row.memberKey, row.count]), [['1:own', 7], ['3:own', 7]])
assert.equal(members[1].slots[0].flow[0].memberOverrides[0].memberKey, undefined)

const current = { ...customSkills[1], damageType: 'normal' }
const currentPack = { ...pack, customSkills: [current], skillGroups: [group('g', ' own ')],
  schemes: { [entry.id]: { ...entry, flowVariants: { activeId: 'a', variants: [
    variant('a', { skillId: ' own ' }), variant('b', { skillGroupId: ' g ' }),
  ] } } } }
const storedReferences = {}
await checkEntryPoints(currentPack, ({ archive, hits }, mode) => {
  assert.deepEqual(hits.map(hit => hit.skill.id), ['own', 'own'], mode)
  storedReferences[mode] = archive.variants.map(v => {
    const item = v.slots[0].prepared[0]
    return item.skillId ?? item.skillGroupId
  })
})
assert.deepEqual(storedReferences, Object.fromEntries([...modes, '命令行+merge', '命令行+replace'].map(mode => [mode, ['own', 'g']])))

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
assert.equal(local.flowVariants.variants[0].slots[0].flow[0].memberOverrides[0].memberKey, '0:own', '本机新建后重开')
