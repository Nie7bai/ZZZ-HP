import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import {
  importDamageCalcHistoryIntoStorage,
  previewSchemeImport,
} from '../src/utils/damageCalcHistory.ts'
import { buildSkillDirectory, inspectSchemeFlows } from '../../zzz-hp-backend/src/shared/skillFlowArchive.js'

const presetSkills = [
  { id: 'preset-skill', source: 'preset', name: '预设招式', damageType: 'normal', skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 100 },
  { id: 'preset-skill-2', source: 'preset', name: '预设招式二', damageType: 'normal', skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 80 },
]
const presetGroups = [
  {
    id: 'preset-group', name: '预设旧组', agentId: 'claret', source: 'preset',
    members: [
      { skillId: 'preset-skill', order: 0, count: 1, includeInFlow: true },
      { skillId: 'custom-old', order: 1, count: 2, includeInFlow: true },
    ],
  },
  {
    id: 'preset-group-1', name: '单次旧组', agentId: 'claret', source: 'preset',
    members: [
      { skillId: 'preset-skill', order: 0, count: 1, includeInFlow: true },
      { skillId: 'preset-skill-2', order: 1, count: 1, includeInFlow: true },
    ],
  },
  {
    id: 'preset-group-zero', name: '零次旧组', agentId: 'claret', source: 'preset',
    members: [
      { skillId: 'preset-skill', order: 0, count: 1, includeInFlow: true },
      { skillId: 'preset-skill-2', order: 1, count: 1, includeInFlow: true },
    ],
  },
]
const presetAgents = [{ id: 'claret', profession: '锋御' }]
const customSkills = [{
  id: 'custom-old', name: '旧自建', agentId: 'claret', damageType: 'direct',
  skillTypes: ['basic'], source: 'custom', multiplierMode: 'fixed', baseMult: 120,
}]

function legacyScheme(overrides = {}) {
  return {
    id: 's:/旧目录/旧方案', name: '旧方案', folder: '/旧目录', order: 0, savedAt: 1,
    teamSlots: [{ agentId: 'claret', rank: 0, wengineId: 'none', wengineRefine: 1, twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel',
    panelState: { extraGains: [], enemyInput: { level: 60, defense: 953 } },
    convertSlotPanels: { claret: { partial: true } },
    multiSlotBuffSelection: {
      team: { enabledIds: { a: true }, stacksByEffectId: {}, convertInputs: { c: 12 }, manualTouchedIds: {} },
      bySlot: { 0: { enabledIds: {}, stacksByEffectId: {}, convertInputs: {}, manualTouchedIds: {} } },
    },
    envBuffChecks: {
      team: [{ sourceKey: 'crisis-buff-1', name: '旧环境', kind: 'crisis', effects: [{ id: 'crisis-buff-1::blk::eff', stat: 'dmgBonus', value: 20, blockName: '旧环境' }] }],
      bySlot: {},
    },
    slots: [
      {
        prepared: [
          { id: 'p-group', skillId: null, skillGroupId: 'preset-group', skillSource: 'preset', anomalyPowerAgentId: null, triggerAgentId: null,
            memberAgents: [{ memberKey: '1:custom-old', skillId: 'custom-old', anomalyPowerAgentId: 'claret', triggerAgentId: 'claret' }] },
          { id: 'p-group-1', skillId: null, skillGroupId: 'preset-group-1', skillSource: 'preset', anomalyPowerAgentId: null, triggerAgentId: null },
          { id: 'p-group-zero', skillId: null, skillGroupId: 'preset-group-zero', skillSource: 'preset', anomalyPowerAgentId: null, triggerAgentId: null },
          { id: 'p-plain', skillId: 'preset-skill', skillGroupId: null, skillSource: 'preset', memberAgents: [] },
        ],
        flow: [
          { id: 'row-group', ownerAgentId: 'claret', preparedId: 'p-group', count: 1, staggerPhase: 'stagger', critMode: 'expected',
            memberOverrides: [{ memberKey: '1:custom-old', skillId: 'custom-old', count: null, staggerPhase: null, critMode: null, anomalyPowerAgentId: 'claret', triggerAgentId: null, buffOverrides: null }] },
          { id: 'row-group-1', ownerAgentId: 'claret', preparedId: 'p-group-1', count: 1, staggerPhase: 'stagger', critMode: 'expected' },
          { id: 'row-group-zero', ownerAgentId: 'claret', preparedId: 'p-group-zero', count: 1, staggerPhase: 'stagger', critMode: 'expected',
            memberOverrides: [{ memberKey: '1:preset-skill-2', skillId: 'preset-skill-2', count: 0, staggerPhase: null, critMode: null }] },
          { id: 'row-plain', ownerAgentId: 'claret', preparedId: 'p-plain', count: 2, staggerPhase: 'stagger', critMode: 'expected',
            memberOverrides: [],
            buffOverrides: { disabledBlockIds: [], disabledEffectIds: ['eff-1'], stacksByEffectId: {}, convertInputsByEffectId: null } },
        ],
      },
      { prepared: [], flow: [] },
      { prepared: [], flow: [] },
    ],
    ...overrides,
  }
}

function legacyPack(schemes = { 's:/旧目录/旧方案': legacyScheme() }, extra = {}) {
  return {
    type: 'zzz-hp-schemes', version: 4, exportedAt: 1, dirs: { '/旧目录': { createdAt: 1, order: 0 } },
    schemes, currentId: 's:/旧目录/旧方案', customSkills, skillGroups: [presetGroups[0]], ...extra,
  }
}

function makeStorage(name) {
  const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: name + '-' + Date.now() })
  storage.attachSkillCatalog(() => ({ ready: true, presetSkills, customRevision: 0 }))
  return storage
}

// 1) 未启用旧版兼容：仍按原规则拒绝
{
  const storage = makeStorage('legacy-off')
  const preview = await previewSchemeImport(JSON.stringify(legacyPack()), { storage, mode: 'replace', presetSkills, presetGroups, presetAgents })
  assert.match(preview.errors.join(), /不兼容/)
  const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(legacyPack()), {
    storage, mode: 'replace', presetSkills, presetGroups, presetAgents,
  })
  assert.match(result.errors.join(), /不兼容/)
  assert.equal(result.added, 0)
  storage.close()
}

// 2) 启用旧版兼容：旧 v4 包转换后可导入
{
  const storage = makeStorage('legacy-on')
  const text = JSON.stringify(legacyPack())
  const options = { storage, mode: 'replace', presetSkills, presetGroups, presetAgents, convertLegacy: true }
  const preview = await previewSchemeImport(text, options)
  assert.deepEqual(preview.errors, [])
  assert.ok(preview.notices.some((line) => line.includes('旧版方案包') && line.includes('已转换为新版格式')), preview.notices.join('\n'))
  assert.ok(preview.notices.some((line) => line.includes('旧技能组准备项已展开')), preview.notices.join('\n'))
  const result = await importDamageCalcHistoryIntoStorage(text, options)
  assert.deepEqual(result.errors, [])
  assert.equal(result.added, 1)
  const full = await storage.readFullSnapshot()
  assert.equal(full.customSkills[0].damageType, 'sharpen')
  const entry = Object.values(full.store.schemes)[0]
  assert.equal(entry.convertSlotPanels, undefined)
  assert.equal(entry.multiSlotBuffSelection.team.convertInputs, undefined)
  assert.equal(entry.multiSlotBuffSelection.bySlot['0'].convertInputs, undefined)
  assert.deepEqual(entry.envBuffChecks.team[0].effects, [{ id: 'crisis-buff-1::blk::eff', enabled: true, manual: false }])
  assert.equal(entry.slots[0].prepared, undefined)
  const preparedIds = entry.preparation[0].map((item) => item.id)
  assert.equal(new Set(preparedIds).size, preparedIds.length)
  assert.ok(entry.preparation[0].every((item) => item.skillGroupId === undefined && item.memberAgents === undefined))
  const flowRows = entry.slots[0].flow
  assert.equal(flowRows.length, 7)
  const groupRows = flowRows.filter((row) => row.editorGroupId)
  assert.equal(groupRows.length, 6)
  assert.equal(new Set(groupRows.map((row) => row.editorGroupId)).size, 3)
  for (const prefix of ['row-group~', 'row-group-1~', 'row-group-zero~']) {
    const members = flowRows.filter((row) => row.id.startsWith(prefix))
    assert.equal(members.length, 2, prefix)
    assert.ok(members.every((row) => row.editorGroupId), prefix)
    assert.equal(members[0].editorGroupId, members[1].editorGroupId, prefix)
  }
  const countedRows = flowRows.filter((row) => row.id.startsWith('row-group~'))
  assert.deepEqual(countedRows.map((row) => row.count), [1, 2])
  const zeroRows = flowRows.filter((row) => row.id.startsWith('row-group-zero~'))
  assert.deepEqual(zeroRows.map((row) => row.count), [1, 0])
  const customRow = flowRows.find((row) => row.id.endsWith('~m1'))
  assert.equal(customRow.skillId, 'custom-old')
  assert.equal(customRow.count, 2)
  assert.equal(customRow.anomalyPowerAgentId, 'claret')
  const plainRow = flowRows.find((row) => row.id === 'row-plain')
  assert.deepEqual(plainRow.buffOverrides, { disabledEffectIds: ['eff-1'] })
  assert.ok(flowRows.every((row) => row.memberOverrides === undefined))
  const directory = buildSkillDirectory(presetSkills, full.customSkills)
  assert.equal(inspectSchemeFlows(entry, directory).blockingReason, '')
  storage.close()
}

// 3) 旧环境原件（浏览器旧档原件）可转换导入
{
  const storage = makeStorage('legacy-recovery')
  const recovery = {
    type: 'zzz-hp-scheme-recovery',
    source: 'zzz-hp-calculator-storage',
    localStorage: {
      'zzz-hp-damage-calc-history': JSON.stringify({ version: 4, dirs: { '/旧目录': { createdAt: 1, order: 0 } }, schemes: { 's:/旧目录/旧方案': legacyScheme() } }),
      'zzz-hp-scheme-loaded': 's:/旧目录/旧方案',
      'zzz-hp-skill-library-custom': JSON.stringify(customSkills),
      'zzz-hp-skill-groups-custom': '[]',
    },
    database: { version: 2, stores: {} },
  }
  const options = { storage, mode: 'replace', presetSkills, presetGroups, presetAgents, convertLegacy: true }
  const preview = await previewSchemeImport(JSON.stringify(recovery), options)
  assert.deepEqual(preview.errors, [])
  assert.ok(preview.notices.some((line) => line.includes('旧版浏览器原件')), preview.notices.join('\n'))
  const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(recovery), options)
  assert.deepEqual(result.errors, [])
  assert.equal(result.added, 1)
  const full = await storage.readFullSnapshot()
  assert.equal(Object.values(full.store.schemes)[0].name, '旧方案')
  storage.close()
}

// 4) 缺少旧技能组定义的方案被跳过并提示，其余方案仍导入
{
  const storage = makeStorage('legacy-skip')
  const missing = legacyScheme({ id: 's:/旧目录/缺组', name: '缺组方案', folder: '/旧目录' })
  missing.slots[0].prepared[0].skillGroupId = 'missing-group'
  const ok = legacyScheme({ id: 's:/旧目录/正常', name: '正常方案', folder: '/旧目录' })
  const pack = legacyPack({ 's:/旧目录/缺组': missing, 's:/旧目录/正常': ok }, { currentId: 's:/旧目录/正常' })
  const options = { storage, mode: 'replace', presetSkills, presetGroups, presetAgents, convertLegacy: true }
  const preview = await previewSchemeImport(JSON.stringify(pack), options)
  assert.deepEqual(preview.errors, [])
  assert.ok(preview.notices.some((line) => line.includes('缺组方案') && line.includes('已跳过')), preview.notices.join('\n'))
  const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(pack), options)
  assert.deepEqual(result.errors, [])
  assert.equal(result.added, 1)
  const full = await storage.readFullSnapshot()
  assert.equal(Object.values(full.store.schemes).map((entry) => entry.name).join(), '正常方案')
  storage.close()
}

function legacyDraft() {
  return {
    savedAt: 222,
    loadedSchemeId: 's:/旧目录/旧方案',
    loadedSchemeRevision: 1,
    teamSlots: [{ agentId: 'claret', rank: 0, wengineId: 'none', wengineRefine: 1, twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none' }],
    activeSlot: 0,
    panelCalcMode: 'panel',
    panelState: { extraGains: [] },
    slots: [
      {
        prepared: [{ id: 'd-p1', skillId: 'preset-skill', skillSource: 'preset' }],
        flow: [{ id: 'd-r1', ownerAgentId: 'claret', preparedId: 'd-p1', count: 3, staggerPhase: 'stagger', critMode: 'expected' }],
      },
      { prepared: [], flow: [] },
      { prepared: [], flow: [] },
    ],
  }
}

// 5) 旧浏览器原件里的 localStorage 旧工作草稿另存为方案
{
  const storage = makeStorage('legacy-draft-local')
  const recovery = {
    type: 'zzz-hp-scheme-recovery',
    source: 'zzz-hp-calculator-storage',
    localStorage: {
      'zzz-hp-damage-calc-history': JSON.stringify({ version: 4, dirs: { '/旧目录': { createdAt: 1, order: 0 } }, schemes: { 's:/旧目录/旧方案': legacyScheme() } }),
      'zzz-hp-scheme-loaded': 's:/旧目录/旧方案',
      'zzz-hp-skill-library-custom': JSON.stringify(customSkills),
      'zzz-hp-skill-groups-custom': '[]',
      'zzz-hp-damage-calc-draft': JSON.stringify(legacyDraft()),
    },
    database: { version: 2, stores: {} },
  }
  const options = { storage, mode: 'replace', presetSkills, presetGroups, presetAgents, convertLegacy: true }
  const preview = await previewSchemeImport(JSON.stringify(recovery), options)
  assert.deepEqual(preview.errors, [])
  assert.ok(preview.notices.some((line) => line.includes('旧工作草稿')), preview.notices.join('\n'))
  const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(recovery), options)
  assert.deepEqual(result.errors, [])
  assert.equal(result.added, 2)
  const full = await storage.readFullSnapshot()
  const draftEntry = Object.values(full.store.schemes).find((entry) => entry.name === '旧工作草稿')
  assert.ok(draftEntry)
  assert.equal(draftEntry.savedAt, 222)
  assert.equal(draftEntry.slots[0].flow[0].count, 3)
  assert.equal(draftEntry.loadedSchemeId, undefined)
  storage.close()
}

// 6) localStorage 没有旧方案库时，从旧 IndexedDB stores 还原（含旧工作草稿）
{
  const storage = makeStorage('legacy-db-stores')
  const recovery = {
    type: 'zzz-hp-scheme-recovery',
    source: 'zzz-hp-calculator-storage',
    localStorage: {},
    database: {
      version: 2,
      stores: {
        schemes: {
          keys: ['s:/旧目录/旧方案'],
          values: [{ id: 's:/旧目录/旧方案', revision: 1, entry: legacyScheme() }],
        },
        schemeList: { keys: ['s:/旧目录/旧方案'], values: [{ id: 's:/旧目录/旧方案', name: '旧方案' }] },
        directories: { keys: ['/旧目录'], values: [{ path: '/旧目录', createdAt: 1, order: 0 }] },
        customSkills: { keys: ['custom-old'], values: customSkills },
        customGroups: { keys: [], values: [] },
        meta: { keys: ['currentSchemeId'], values: [{ key: 'currentSchemeId', value: 's:/旧目录/旧方案' }] },
        draft: {
          keys: ['body', 'meta'],
          values: [
            { part: 'body', body: legacyDraft() },
            { part: 'meta', savedAt: 333, revision: 1 },
          ],
        },
      },
    },
  }
  const options = { storage, mode: 'replace', presetSkills, presetGroups, presetAgents, convertLegacy: true }
  const preview = await previewSchemeImport(JSON.stringify(recovery), options)
  assert.deepEqual(preview.errors, [])
  assert.ok(preview.notices.some((line) => line.includes('旧版浏览器原件')), preview.notices.join('\n'))
  const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(recovery), options)
  assert.deepEqual(result.errors, [])
  assert.equal(result.added, 2)
  const full = await storage.readFullSnapshot()
  const names = Object.values(full.store.schemes).map((entry) => entry.name).sort()
  assert.deepEqual(names, ['旧工作草稿', '旧方案'])
  const draftEntry = Object.values(full.store.schemes).find((entry) => entry.name === '旧工作草稿')
  assert.equal(draftEntry.slots[0].flow[0].count, 3)
  storage.close()
}

// 7) 带 entries 的隔离追溯包仍按不兼容处理，不当作旧浏览器原件转换
{
  const storage = makeStorage('legacy-quarantine')
  const recovery = {
    type: 'zzz-hp-scheme-recovery',
    version: 1,
    exportedAt: 1,
    entries: [{ id: 'q1', sourceKey: 's:/q', name: '隔离', reason: 'bad', raw: {}, dependencies: {}, customSkills: [], skillGroups: [] }],
  }
  const preview = await previewSchemeImport(JSON.stringify(recovery), {
    storage, mode: 'replace', presetSkills, presetGroups, presetAgents, convertLegacy: true,
  })
  assert.match(preview.errors.join(), /不兼容/)
  assert.ok(!preview.notices.some((line) => line.includes('没有可转换')))
  storage.close()
}

// 8) 缺版本、未知版本与预设组同号冲突不写入
{
  const storage = makeStorage('legacy-invalid')
  const options = { storage, mode: 'replace', presetSkills, presetGroups, presetAgents, convertLegacy: true }
  const missingVersion = legacyPack()
  delete missingVersion.version
  const missing = await previewSchemeImport(JSON.stringify(missingVersion), options)
  assert.ok(missing.errors.length > 0, '缺版本不应按旧版转换')
  const unknownVersion = legacyPack({}, { version: 9 })
  const unknown = await previewSchemeImport(JSON.stringify(unknownVersion), options)
  assert.ok(unknown.errors.length > 0, '未知版本不应按旧版转换')
  const conflict = legacyPack(undefined, {
    skillGroups: [{
      ...presetGroups[0],
      members: [
        { skillId: 'preset-skill', order: 0, count: 9, includeInFlow: true },
        { skillId: 'custom-old', order: 1, count: 2, includeInFlow: true },
      ],
    }],
  })
  const conflictPreview = await previewSchemeImport(JSON.stringify(conflict), options)
  assert.match(conflictPreview.errors.join(), /与当前预设技能组定义冲突：preset-group/)
  const result = await importDamageCalcHistoryIntoStorage(JSON.stringify(conflict), options)
  assert.ok(result.errors.length > 0)
  assert.equal(result.added, 0)
  storage.close()
}

console.log('旧版方案包兼容导入专项测试通过')
