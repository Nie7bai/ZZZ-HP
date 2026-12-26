import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { convertLegacySchemeInput, isLegacySchemeDocument } from '../src/shared/legacySchemeConversion.js'
import { schemeStructureIssue } from '../src/shared/schemeValidation.js'
import { importSharedSchemes } from '../src/services/sharedSchemeService.js'

const presetGroups = [{
  id: 'preset-group', agentId: 'claret', name: '预设旧组', note: '', source: 'preset',
  members: [
    { skillId: 'custom-old-p', order: 0, count: 1, includeInFlow: true },
    { skillId: 'custom-old', order: 1, count: 2, includeInFlow: true },
  ],
}]
const customSkills = [
  {
    id: 'custom-old', name: '旧自建', agentId: 'claret', damageType: 'direct',
    skillTypes: ['basic'], source: 'custom', multiplierMode: 'fixed', baseMult: 120,
  },
  {
    id: 'custom-old-p', name: '旧自建二', agentId: 'claret', damageType: 'direct',
    skillTypes: ['basic'], source: 'custom', multiplierMode: 'fixed', baseMult: 80,
  },
]

function legacyScheme(overrides = {}) {
  return {
    id: 's:/旧目录/旧方案', name: '旧方案', folder: '/旧目录', order: 0, savedAt: 1,
    teamSlots: [{ agentId: 'claret' }],
    activeSlot: 0, panelCalcMode: 'panel',
    panelState: { extraGains: [] },
    convertSlotPanels: { claret: { partial: true } },
    envBuffChecks: {
      team: [{ sourceKey: 'crisis-buff-1', name: '旧环境', effects: [{ id: 'crisis-buff-1::blk::eff', stat: 'dmgBonus', value: 20 }] }],
      bySlot: {},
    },
    slots: [{
      prepared: [
        {
          id: 'p-group', skillId: null, skillGroupId: 'preset-group', skillSource: 'preset',
          memberAgents: [{ memberKey: '1:custom-old', skillId: 'custom-old', anomalyPowerAgentId: 'claret', triggerAgentId: null }],
        },
      ],
      flow: [
        {
          id: 'row-group', ownerAgentId: 'claret', preparedId: 'p-group', count: 1, staggerPhase: 'stagger', critMode: 'expected',
          memberOverrides: [{ memberKey: '1:custom-old', skillId: 'custom-old', count: 2, anomalyPowerAgentId: 'claret', buffOverrides: null }],
        },
      ],
    }],
    ...overrides,
  }
}

function legacyPack(schemes = { 's:/旧目录/旧方案': legacyScheme() }, extra = {}) {
  return {
    type: 'zzz-hp-schemes', version: 4, exportedAt: 1,
    dirs: { '/旧目录': { createdAt: 1, order: 0 } },
    schemes, currentId: 's:/旧目录/旧方案', customSkills,
    skillGroups: [presetGroups[0]], ...extra,
  }
}

function legacyDraft(bodyOverrides = {}) {
  return {
    savedAt: 222, loadedSchemeId: 's:/旧目录/旧方案', loadedSchemeRevision: 1,
    teamSlots: [{ agentId: 'claret' }], activeSlot: 0, panelCalcMode: 'panel', panelState: { extraGains: [] },
    slots: [{
      prepared: [{ id: 'd-p1', skillId: 'preset-skill', skillSource: 'preset' }],
      flow: [{ id: 'd-r1', ownerAgentId: 'claret', preparedId: 'd-p1', count: 3, staggerPhase: 'stagger', critMode: 'expected' }],
    }],
    ...bodyOverrides,
  }
}

test('旧版转换：v6 与隔离追溯包不参与转换', () => {
  assert.equal(isLegacySchemeDocument({ type: 'zzz-hp-schemes', version: 6, schemes: {} }), false)
  assert.deepEqual(convertLegacySchemeInput({ type: 'zzz-hp-schemes', version: 6, schemes: {} }), { converted: false, notices: [] })
  const quarantine = { type: 'zzz-hp-scheme-recovery', version: 1, entries: [{ id: 'q', raw: {} }] }
  assert.equal(isLegacySchemeDocument(quarantine), false)
  assert.equal(convertLegacySchemeInput(quarantine).converted, false)
})

test('旧版转换：仅显式旧版本号与旧浏览器原件来源参与转换', () => {
  for (const version of [3, 4, 5]) {
    assert.equal(isLegacySchemeDocument({ type: 'zzz-hp-schemes', version, schemes: {} }), true, String(version))
  }
  for (const version of [undefined, null, 0, 1, 2, 6, 7, '4', 4.5, Number.NaN]) {
    assert.equal(isLegacySchemeDocument({ type: 'zzz-hp-schemes', version, schemes: {} }), false, String(version))
  }
  const recovery = {
    type: 'zzz-hp-scheme-recovery', source: 'zzz-hp-calculator-storage',
    localStorage: {}, database: { version: 2, stores: {} },
  }
  assert.equal(isLegacySchemeDocument(recovery), true)
  assert.equal(isLegacySchemeDocument({ ...recovery, source: undefined }), false)
  assert.equal(isLegacySchemeDocument({ ...recovery, source: 'other' }), false)
  assert.equal(isLegacySchemeDocument({ ...recovery, entries: [] }), false)
  assert.equal(isLegacySchemeDocument({ ...recovery, tables: [] }), false)
  assert.equal(isLegacySchemeDocument({ ...recovery, version: 6 }), false)
  assert.equal(isLegacySchemeDocument({ ...recovery, source: 'zzz-hp-calculator-schemes-v6' }), false)
})

test('旧版转换：包内预设组与当前预设定义冲突时停止转换', () => {
  const conflictingMembers = [
    [{ skillId: 'custom-old-p', order: 0, count: 3, includeInFlow: true }, { skillId: 'custom-old', order: 1, count: 2, includeInFlow: true }],
    [{ skillId: 'custom-old', order: 0, count: 1, includeInFlow: true }, { skillId: 'custom-old-p', order: 1, count: 2, includeInFlow: true }],
    [{ skillId: 'custom-old-p', order: 0, count: 1, includeInFlow: false }, { skillId: 'custom-old', order: 1, count: 2, includeInFlow: true }],
  ]
  for (const members of conflictingMembers) {
    const pack = legacyPack(undefined, { skillGroups: [{ ...presetGroups[0], members }] })
    const result = convertLegacySchemeInput(pack, { presetGroups, presetAgents: [{ id: 'claret', profession: '锋御' }] })
    assert.equal(result.converted, false)
    assert.match(result.error, /与当前预设技能组定义冲突：preset-group/)
  }
})

test('旧版转换：旧方案包展开技能组、清理退役字段并映射职业伤害类型', () => {
  const result = convertLegacySchemeInput(legacyPack(), { presetGroups, presetAgents: [{ id: 'claret', profession: '锋御' }] })
  assert.equal(result.converted, true)
  assert.ok(result.notices.some((line) => line.includes('已转换为新版格式') && line.includes('1 个方案')))
  assert.ok(result.notices.some((line) => line.includes('旧技能组准备项已展开')))
  assert.ok(result.notices.some((line) => line.includes('direct')))
  assert.equal(result.pack.skillGroups.length, 0)
  assert.equal(result.pack.customSkills[0].damageType, 'sharpen')
  const entry = result.pack.schemes['s:/旧目录/旧方案']
  assert.equal(schemeStructureIssue(entry), '')
  assert.equal(entry.convertSlotPanels, undefined)
  assert.deepEqual(entry.envBuffChecks.team[0].effects, [{ id: 'crisis-buff-1::blk::eff', enabled: true, manual: false }])
  assert.equal(result.pack.version, 7)
  assert.equal(entry.preparation[0].length, 2)
  assert.ok(entry.preparation[0].every((item) => item.skillGroupId === undefined && item.memberAgents === undefined))
  assert.equal(entry.slots[0].prepared, undefined)
  const rows = entry.slots[0].flow
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((row) => row.count), [1, 2])
  assert.deepEqual(rows.map((row) => row.skillId), ['custom-old-p', 'custom-old'])
  assert.ok(rows.every((row) => row.editorGroupId && row.memberOverrides === undefined))
  assert.equal(rows[0].editorGroupId, rows[1].editorGroupId)
  assert.equal(rows[1].anomalyPowerAgentId, 'claret')
})

test('旧版转换：localStorage 与旧 IndexedDB stores 都能取出方案和旧工作草稿', () => {
  const fromLocal = convertLegacySchemeInput({
    type: 'zzz-hp-scheme-recovery', source: 'zzz-hp-calculator-storage',
    localStorage: {
      'zzz-hp-damage-calc-history': JSON.stringify({ version: 4, dirs: { '/旧目录': { createdAt: 1, order: 0 } }, schemes: { 's:/旧目录/旧方案': legacyScheme() } }),
      'zzz-hp-skill-library-custom': JSON.stringify(customSkills),
      'zzz-hp-skill-groups-custom': '[]',
      'zzz-hp-damage-calc-draft': JSON.stringify(legacyDraft()),
    },
    database: { version: 2, stores: {} },
  }, { presetGroups, presetAgents: [{ id: 'claret', profession: '锋御' }] })
  assert.equal(fromLocal.converted, true)
  assert.deepEqual(Object.keys(fromLocal.pack.schemes).sort(), ['s:/旧工作草稿', 's:/旧目录/旧方案'].sort())
  assert.equal(fromLocal.pack.schemes['s:/旧工作草稿'].name, '旧工作草稿')
  assert.equal(fromLocal.pack.schemes['s:/旧工作草稿'].slots[0].flow[0].count, 3)
  assert.ok(fromLocal.notices.some((line) => line.includes('旧工作草稿已另存为新版方案')))

  const fromStores = convertLegacySchemeInput({
    type: 'zzz-hp-scheme-recovery', source: 'zzz-hp-calculator-storage',
    localStorage: {},
    database: {
      version: 2,
      stores: {
        schemes: { keys: ['s:/旧目录/旧方案'], values: [{ id: 's:/旧目录/旧方案', revision: 1, entry: legacyScheme() }] },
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
  }, { presetGroups, presetAgents: [{ id: 'claret', profession: '锋御' }] })
  assert.equal(fromStores.converted, true)
  assert.deepEqual(Object.keys(fromStores.pack.schemes).sort(), ['s:/旧工作草稿', 's:/旧目录/旧方案'].sort())
  assert.equal(fromStores.pack.currentId, 's:/旧目录/旧方案')
  assert.ok(fromStores.pack.customSkills.some((skill) => skill.damageType === 'sharpen'))
})

test('共用方案管理端导入自动转换旧版方案包并返回转换摘要', async (t) => {
  const calls = []
  let inserted = null
  const insertedRows = []
  const conn = {
    async beginTransaction() { calls.push('begin') },
    async query(sql, params) {
      if (/^SELECT id, agent_id, name, note, members FROM calculator_skill_groups$/.test(sql)) {
        return [[{
          id: 'preset-group', agent_id: 'claret', name: '预设旧组', note: '',
          members: JSON.stringify([
            { skillId: 'custom-old-p', order: 0, count: 1, includeInFlow: true },
            { skillId: 'custom-old', order: 1, count: 2, includeInFlow: true },
          ]),
        }]]
      }
      if (/^SELECT id, profession FROM `character`$/.test(sql)) return [[{ id: 'claret', profession: '锋御' }]]
      if (/^SELECT .* FROM calculator_(skills|skill_groups) WHERE id IN/.test(sql)) return [[]]
      if (/FROM calculator_shared_scheme_v7 WHERE id IN \(\?\) FOR UPDATE/.test(sql)) return [[]]
      if (/^INSERT INTO calculator_shared_scheme_v7_recovery/.test(sql)) return [{ affectedRows: 1 }]
      if (/^INSERT INTO calculator_shared_scheme_v7/.test(sql)) {
        insertedRows.push(params)
        inserted = JSON.parse(params[4])
        return [{ affectedRows: 1 }]
      }
      throw new Error('未预期的 SQL：' + sql)
    },
    async commit() { calls.push('commit') },
    async rollback() { calls.push('rollback') },
    release() { calls.push('release') },
  }
  t.mock.method(pool, 'query', async (sql) => {
    if (/^SELECT id, agent_id, name, note, members FROM calculator_skill_groups$/.test(sql)) {
      return [[{
        id: 'preset-group', agent_id: 'claret', name: '预设旧组', note: '',
        members: JSON.stringify([
          { skillId: 'custom-old-p', order: 0, count: 1, includeInFlow: true },
          { skillId: 'custom-old', order: 1, count: 2, includeInFlow: true },
        ]),
      }]]
    }
    if (/^SELECT id, profession FROM `character`$/.test(sql)) return [[{ id: 'claret', profession: '锋御' }]]
    if (/CREATE TABLE IF NOT EXISTS/.test(sql)) return [[]]
    if (/^SELECT id, name, format_version, CAST\(payload/.test(sql)) return [[]]
    throw new Error('未预期的连接池 SQL：' + sql)
  })
  t.mock.method(pool, 'execute', async () => { throw new Error('导入写入不能直接使用连接池') })
  t.mock.method(pool, 'getConnection', async () => conn)

  const summary = await importSharedSchemes(legacyPack(), { mode: 'merge' })
  assert.equal(summary.imported, 1)
  assert.equal(summary.skipped, 0)
  assert.ok(Array.isArray(summary.conversionNotices))
  assert.ok(summary.conversionNotices.some((line) => line.includes('已转换为新版格式')))
  assert.ok(summary.conversionNotices.some((line) => line.includes('旧技能组准备项已展开')))
  assert.ok(inserted, '应写入转换后的方案')
  assert.equal(inserted.convertSlotPanels, undefined)
  assert.deepEqual(inserted.envBuffChecks.team[0].effects, [{ id: 'crisis-buff-1::blk::eff', enabled: true, manual: false }])
  assert.equal(inserted.preparation[0].length, 2)
  assert.deepEqual(inserted.slots[0].flow.map((row) => row.count), [1, 2])
  assert.deepEqual(inserted.slots[0].flow.map((row) => row.skillId), ['custom-old-p', 'custom-old'])
  assert.equal(insertedRows.length, 1)
  assert.ok(calls.includes('commit'))
  assert.ok(!calls.includes('rollback'))
})
