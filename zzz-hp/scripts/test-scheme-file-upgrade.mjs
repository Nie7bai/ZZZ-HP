import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { upgradeSchemeFolder } from './scheme-file-upgrade.mjs'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'

const input = mkdtempSync(join(tmpdir(), 'zzz-hp-scheme-upgrade-'))
const out = join(input, 'result')
const original = new Map()
function save(file, pack) {
  const text = typeof pack === 'string' ? pack : JSON.stringify(pack)
  original.set(file, text)
  writeFileSync(join(input, file), text)
}
const skill = {
  id: 'old', agentId: 'yixuan', name: '旧招式', source: 'custom',
  damageType: 'direct', baseMult: 123, skillTypes: [], buffAnchorId: 'old-anchor',
}
const group = {
  id: 'group', name: '测试技能组', agentId: 'yixuan', source: 'custom',
  members: [{ skillId: 'old', order: 0, count: 2 }],
}
const slots = item => [{
  prepared: [{ id: 'p', skillSource: 'custom', ...item }],
  flow: [{ id: 'row', preparedId: 'p', count: 3 }],
}, { prepared: [], flow: [] }, { prepared: [], flow: [] }]
const entry = (id, skillId) => ({
  id, name: id, savedAt: 1, teamSlots: [{ agentId: 'yixuan' }],
  slots: slots({ skillId }), panelState: {},
})
const file = (schemes, customSkills = [], skillGroups = []) => ({
  type: 'zzz-hp-schemes', version: 4, currentId: null, schemes, customSkills, skillGroups, dirs: {},
})
const first = entry('first', 'old')
const flow = { id: 'one', name: '主流程', kind: 'editable', slots: first.slots }
const grouped = { id: 'two', name: '另一流程', kind: 'editable', slots: slots({ skillId: 'old' }) }
grouped.slots[0].prepared.push({ id: 'unused', skillGroupId: group.id })
grouped.slots[0].flow.push(...['a', 'b'].map(id => ({ id, count: 1, preparedId: 'p', editorGroupId: 'g' })))
const multi = { ...first, slots: undefined, flowVariants: { activeId: 'two', variants: [flow, grouped] } }

try {
  const donor = { ...file({ first }, [skill], [group]), version: 3 }
  save('a.json', donor)
  save('b.json', donor)
  save('c.json', { ...file({ multi, missing: entry('lost', 'lost-skill'),
    retired: { ...entry('retired', ''), slots: slots({ skillGroupId: group.id }) } }), version: 5 })
  save('d.json', file({ first }, [{ ...skill, multSource: null }]))
  save('e.json', file({ conflict: entry('conflict', 'ambiguous') }))
  save('f.json', file({ first }, [skill, { ...skill, id: 'ambiguous' }]))
  save('g.json', file({ first }, [skill, { ...skill, id: 'ambiguous', baseMult: 999 }]))
  save('h.json', file({ first, damaged: { ...multi, name: '坏流程', flowVariants: {
    activeId: 'one', variants: [flow, { ...grouped, kind: 'isolated', reason: '缺损', rawJson: 'null' }],
  } } }, [skill]))
  save('i.json', '{')
  save('j.json', { ...donor, version: 100 })
  save('k.json', file({ missing: { ...first, slots: slots({ skillSource: 'preset', skillId: 'old' }) } }, [skill]))
  const dangling = entry('dangling', 'old')
  dangling.slots[0].flow[0].preparedId = 'removed'
  save('l.json', file({ dangling }, [skill]))
  const mains = { slot4MainStat: 'critRate', slot5MainStat: 'penRate', slot6MainStat: 'anomalyControl' }
  const newer = { active: 'affixDerived', affixCounts: { pen: 7 },
    affixDriveDiscMainStats: { ...mains, slot4MainStat: 'critDmg' } }
  const mixed = { ...file({}), version: 3, schemes: {
    both: { ...entry('both', 'old'), slots: [], panelCalcMode: 'panel',
      anomalySlotPanels: { yixuan: { atk: 1200 } },
      slotPanels: { yixuan: { ...newer, affixDerivedPanel: { atk: 1800 } } } },
    supplement: { ...entry('supplement', 'old'), slots: [], panelCalcMode: 'affix',
      anomalySlotPanels: { yixuan: { atk: 1300 } }, slotPanels: { yixuan: newer } },
    conflict: { ...entry('conflict', 'old'), slots: [], panelCalcMode: 'affix',
      teamSlots: [{ agentId: 'yixuan', affixCounts: { pen: 3 }, affixDriveDiscMainStats: mains }],
      slotPanels: { yixuan: { ...newer, affixDerivedPanel: { atk: 1700 } } } },
  } }
  save('mixed.json', mixed)
  save('inputs-only.json', { ...donor, schemes: { first: {
    ...first, teamSlots: [{ agentId: 'yixuan', affixCounts: { pen: 7 } }],
  } } })
  save('old-panel.json', { ...donor, schemes: { first: {
    ...first, panelCalcMode: 'affix', anomalySlotPanels: { yixuan: { atk: 1300 } },
    teamSlots: [{ agentId: 'yixuan', affixCounts: { pen: 5 }, affixDriveDiscMainStats: mains }, null],
  } } })
  const result = await upgradeSchemeFolder({ input, out })
  const report = JSON.parse(readFileSync(result.report, 'utf8'))
  const find = filename => report.results.find(r => r.file === filename)
  const checks = {}
  function inspect(label, schemes) {
    const both = Object.values(schemes).find(e => e.name === 'both')?.slotPanels?.yixuan
    assert.deepEqual([both.active, both.importedPanel.atk, both.affixDerivedPanel.atk], ['affixDerived', 1200, 1800], label)
    for (const name of ['supplement', 'conflict']) {
      const p = Object.values(schemes).find(e => e.name === name)?.slotPanels?.yixuan
      checks[label + name] = [p?.affixDerivedPanel?.atk, p?.affixCounts?.pen, p?.affixDriveDiscMainStats?.slot4MainStat]
    }
  }
  for (const mode of ['merge', 'replace']) {
    const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: mode })
    try {
      const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(mixed), { storage, mode })
      assert.equal(result.added, 3, JSON.stringify(result))
      inspect(mode, (await storage.readFullSnapshot()).store.schemes)
    } finally { storage.close() }
  }
  inspect('cli', JSON.parse(readFileSync(join(out, 'converted', 'mixed.json'), 'utf8')).schemes)
  assert.deepEqual(checks, Object.fromEntries(['merge', 'replace', 'cli'].flatMap(m => [
    [m + 'supplement', [1300, 7, 'critDmg']], [m + 'conflict', [1700, 7, 'critDmg']],
  ])))
  assert.equal(result.duplicates, 1)
  assert.equal(find('b.json').duplicateOf, 'a.json')
  assert.equal(find('c.json').failed[0].errors[0].id, 'lost-skill')
  assert.match(find('c.json').failed.find(r => r.key === 'retired').reason, /旧技能组.*自行重建.*group/)
  assert.deepEqual(find('c.json').converted[0].restored.map(x => x.id), ['old'])
  assert.match(find('e.json').failed[0].errors[0].reason, /冲突/)
  assert.equal(find('h.json').converted.length, 1)
  assert.equal(find('h.json').failed[0].key, 'damaged')
  assert.equal(find('i.json').failed.length, 1)
  assert.equal(find('j.json').failed.length, 1)
  assert.match(find('k.json').failed[0].errors[0].reason, /预设/)
  assert.equal(find('k.json').failed[0].errors[0].id, 'old')
  assert.equal(find('l.json').failed[0].errors[0].id, 'removed')
  assert.equal(result.failed, 8, JSON.stringify(report.results))
  const converted = JSON.parse(readFileSync(join(out, 'converted', 'c.json'), 'utf8'))
  assert.equal(converted.customSkills[0].damageType, 'pierce')
  assert.equal(converted.customSkills[0].multiplierMode, 'fixed')
  assert.equal(converted.customSkills[0].baseMult, 123)
  assert.equal(converted.skillGroups.length, 0)
  assert.equal(JSON.parse(readFileSync(join(out, 'converted', 'a.json'), 'utf8')).skillGroups[0].members[0].count, 2)
  const [saved] = Object.values(converted.schemes)
  assert.equal(saved.flowVariants.activeId, 'two')
  assert.equal(saved.flowVariants.variants[1].slots[0].flow[0].count, 3)
  assert.equal(saved.flowVariants.variants[1].slots[0].prepared[1].skillGroupId, 'group')
  assert.deepEqual(saved.flowVariants.variants[1].slots[0].flow.slice(1), grouped.slots[0].flow.slice(1))
  await assert.rejects(upgradeSchemeFolder({ input, out }), /EEXIST/)
  for (const [file, text] of original) assert.equal(readFileSync(join(input, file), 'utf8'), text)
  const again = await upgradeSchemeFolder({ input: join(out, 'converted'), out: join(input, 'again') })
  assert.equal(again.failed, 0)
  assert.equal(again.converted, result.converted)
  for (const folder of [out, join(input, 'again')]) {
    const inputs = JSON.parse(readFileSync(join(folder, 'converted', 'inputs-only.json'), 'utf8'))
    assert.equal(Object.values(inputs.schemes)[0].slotPanels?.yixuan.affixCounts.pen, 7, '无面板快照也保留词条输入')
    const pack = JSON.parse(readFileSync(join(folder, 'converted', 'old-panel.json'), 'utf8'))
    const restored = Object.values(pack.schemes)[0]
    const source = restored.slotPanels.yixuan
    assert.equal(source.affixDerivedPanel.atk, 1300)
    assert.equal(source.affixCounts?.pen, 5, '旧槽位词条必须进入可编辑的角色面板')
    assert.deepEqual(source.affixDriveDiscMainStats, mains)
    assert.equal(restored.teamSlots[1].agentId, '')
  }
  const owners = join(input, 'owners')
  mkdirSync(owners)
  const data = file({ first, good: { ...entry('good', ''), slots: [] } }, [{ ...skill, agentId: 'removed-owner' }], [group])
  writeFileSync(join(owners, 'owner.json'), JSON.stringify(data))
  const ownersRun = await upgradeSchemeFolder({ input: owners, out: join(owners, 'out') })
  const [ownerReport] = JSON.parse(readFileSync(ownersRun.report, 'utf8')).results
  assert.deepEqual(ownerReport.converted.map(r => r.key), ['good'])
  assert.match(JSON.stringify(ownerReport.failed), /removed-owner/)
  assert.equal(ownerReport.failed[0].key, 'first')
  assert.deepEqual(JSON.parse(readFileSync(join(owners, 'owner.json'), 'utf8')), data)
  const archived = JSON.parse(readFileSync(join(owners, 'out', 'converted', 'owner.json'), 'utf8'))
  const dependency = join(input, 'dependent-group')
  mkdirSync(dependency)
  const reliesOnGroup = { ...entry('uses', ''), slots: slots({ skillGroupId: group.id }) }
  const orphan = { ...group, id: 'orphan', members: [{ skillId: 'gone', order: 0, count: 1 }] }
  writeFileSync(join(dependency, 'a.json'), JSON.stringify(file({ good: { ...first, slots: [] }, reliesOnGroup }, [], [group, orphan])))
  writeFileSync(join(dependency, 'b.json'), JSON.stringify(data))
  const linked = await upgradeSchemeFolder({ input: dependency, out: join(dependency, 'out') })
  const isolatedGroups = JSON.parse(readFileSync(join(dependency, 'out', 'converted', 'a.json'), 'utf8')).skillGroups
  assert.deepEqual(isolatedGroups, [], '跨文件缺失和无效招式都不能留下悬空组')
  const [aReport] = JSON.parse(readFileSync(linked.report, 'utf8')).results
  assert.deepEqual(aReport.failed.filter(record => record.field === 'skillGroups').map(r => r.id).sort(), ['group', 'orphan'])
  for (const [donor, target, groupPresent] of [['a', 'b', true], ['b', 'a', true], ['c', 'a', false]]) {
    const folder = join(input, 'private-' + donor)
    mkdirSync(folder)
    const own = { ...skill, ownerGroupId: group.id, baseMult: 999 }
    const sourcePack = file({ first }, [own], groupPresent ? [group] : [])
    const targetPack = file({ first, healthy: { ...first, id: 'healthy', name: '独立', slots: [] } }, [],
      [{ ...group, name: '同号的另一组' }])
    for (const [key, pack] of [[target, targetPack], [donor, sourcePack]]) {
      writeFileSync(join(folder, key + '.json'), JSON.stringify(pack))
    }
    const run = await upgradeSchemeFolder({ input: folder, out: join(folder, 'out') })
    const results = JSON.parse(readFileSync(run.report, 'utf8')).results
    const report = results.find(item => item.file === target + '.json')
    assert.deepEqual(report.converted.map(row => row.key), ['healthy'])
    assert.match(JSON.stringify(report.failed.find(row => row.key === 'first')), /old/)
    const from = results.find(item => item.file === donor + '.json')
    assert.equal(from.converted.length, groupPresent ? 1 : 0)
  }

  for (const firstIsPrivate of [false, true]) {
    const folder = join(input, 'mixed-private-' + firstIsPrivate)
    mkdirSync(folder)
    const donors = [file({ first }, [skill]), file({ first }, [{ ...skill, ownerGroupId: group.id }], [group])]
    if (firstIsPrivate) donors.reverse()
    for (const [i, data] of [...donors, file({ first })].entries()) {
      writeFileSync(join(folder, i + '.json'), JSON.stringify(data))
    }
    const run = await upgradeSchemeFolder({ input: folder, out: join(folder, 'out') })
    const target = JSON.parse(readFileSync(run.report, 'utf8')).results.find(r => r.file === '2.json')
    assert.equal(target.converted.length, 0)
    assert.match(target.failed.find(row => row.key === 'first').errors[0].reason, /同 ID 定义冲突/)
  }

  const oldNames = join(input, 'old-names')
  mkdirSync(oldNames)
  const invalidCount = entry('bad', 'old')
  invalidCount.slots[0].flow[0].count = 'bad'
  writeFileSync(join(oldNames, 'a.json'), JSON.stringify(file({ first, bad: invalidCount }, [{ ...skill, damageType: 'anomaly' }])))
  writeFileSync(join(oldNames, 'b.json'), JSON.stringify(file({ first })))
  const naming = await upgradeSchemeFolder({ input: oldNames, out: join(oldNames, 'out') })
  const reports = JSON.parse(readFileSync(naming.report, 'utf8')).results
  assert.deepEqual([archived.skillGroups.map(g => g.id), ...reports.map(r => r.converted.map(c => c.key))],
    [[], ['first'], ['first']], JSON.stringify(reports))
  assert.equal(reports[0].failed[0].key, 'bad')
  for (const name of ['a.json', 'b.json']) {
    const converted = JSON.parse(readFileSync(join(oldNames, 'out', 'converted', name), 'utf8'))
    assert.equal(converted.customSkills[0].damageType, 'attributeAnomaly')
  }
} finally {
  rmSync(input, { recursive: true, force: true })
}
console.log('PASS 历史方案批量转换、补齐、冲突、隔离、跨流程和重复导入')
