import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IDBFactory } from 'fake-indexeddb'
import { upgradeSchemeFolder } from './scheme-file-upgrade.mjs'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { confirmCalculatorStorageMigration, CALCULATOR_LEGACY_STORAGE_KEYS as keys } from '../src/utils/calculatorStorageMigration.ts'
import { importDamageCalcHistoryIntoStorage, useSharedSchemeIntoStorage } from '../src/utils/damageCalcHistory.ts'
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
const results = {}
for (const mode of ['首次迁移', 'merge', 'replace', '共用']) {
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
  results[mode] = [archive.activeId, archive.variants.map(v => v.kind), hits.map(h => h.skill.damageType)]
  for (const [index, original] of variants.slice(0, 3).entries()) {
    assert.deepEqual(JSON.parse(archive.variants[index].rawJson).variant, original, mode + '保留冲突流程原文')
  }
  assert.deepEqual(JSON.parse(archive.variants[4].rawJson), variants[4])
  reopened.close()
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
