import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import {
  buildSharedSchemeRows,
  importSharedSchemes,
  sharedSchemeId,
} from '../src/services/sharedSchemeService.js'

function packWith(schemes, extra = {}) {
  return {
    type: 'zzz-hp-schemes',
    version: 4,
    schemes: Object.fromEntries(Object.entries(schemes).map(([key, entry]) => [key, {
      id: key, teamSlots: [], panelState: {}, savedAt: 1, ...entry,
    }])),
    customSkills: [
      { id: 'custom-a', name: '测试招式A', damageType: 'normal', multiplierMode: 'fixed', baseMult: 1, source: 'custom' },
      { id: 'custom-b', name: '测试招式B', damageType: 'normal', multiplierMode: 'fixed', baseMult: 1, source: 'custom' },
      { id: 'custom-unused', name: '未引用', damageType: 'normal', multiplierMode: 'fixed', baseMult: 1, source: 'custom' },
    ],
    skillGroups: [
      { id: 'grp-a', name: '测试组', members: [{ skillId: 'custom-a', order: 0, count: 1 }] },
      { id: 'grp-unused', name: '未引用组', members: [] },
    ],
    ...extra,
  }
}

test('共用方案：稳定 id + 只带该方案引用的依赖', () => {
  const pack = packWith({
    '/测试/方案A': {
      id: '/测试/方案A',
      name: '方案A',
      folder: '/测试',
      slots: [
        {
          prepared: [
            { id: 'p1', skillId: 'custom-a', skillSource: 'custom' },
            { id: 'p3', skillId: 'custom-b', skillSource: 'custom' },
            { id: 'old', skillGroupId: 'grp-a' },
            { id: 'p2', skillId: 'lib-skill', skillSource: 'preset' },
          ],
          flow: [{ id: 'r', preparedId: 'p1', count: 1, editorGroupId: 'g' },
            { id: 'r2', preparedId: 'p3', count: 1, editorGroupId: 'g' }],
        },
      ],
    },
    '/方案B': {
      id: '/方案B',
      name: '方案B',
      folder: '',
      slots: [{ prepared: [{ id: 'p3', skillId: 'lib-skill', skillSource: 'preset' }] }],
    },
  })

  const { rows, skipped } = buildSharedSchemeRows(pack)
  assert.equal(skipped, 0)
  assert.equal(rows.length, 2)

  const a = rows.find((row) => row.name === '方案A')
  assert.ok(a)
  assert.equal(a.id, sharedSchemeId('/测试', '方案A'))
  assert.deepEqual(
    a.dependencies.customSkills.map((item) => item.id).sort(),
    ['custom-a', 'custom-b'],
  )
  assert.deepEqual(a.dependencies.skillGroups, [])
  assert.deepEqual(a.payload.slots[0], pack.schemes['/测试/方案A'].slots[0])

  const b = rows.find((row) => row.name === '方案B')
  assert.equal(b.dependencies.customSkills.length, 0)
  assert.equal(b.dependencies.skillGroups.length, 0)
})

test('共用方案：同目录同名条目 id 不冲突', () => {
  const pack = packWith({
    '/重复/同名': { id: '/重复/同名', name: '同名', folder: '/重复', slots: [] },
    '/重复/同名-2': { id: '/重复/同名-2', name: '同名', folder: '/重复', slots: [] },
  })
  const { rows } = buildSharedSchemeRows(pack)
  assert.equal(rows.length, 2)
  assert.notEqual(rows[0].id, rows[1].id)
  assert.equal(rows[0].id, sharedSchemeId('/重复', '同名'))
})

test('共用方案：非方案库导出包直接拒绝', () => {
  assert.throws(() => buildSharedSchemeRows({ type: 'other', schemes: {} }), /zzz-hp-schemes/)
  assert.throws(() => buildSharedSchemeRows({ type: 'zzz-hp-schemes', schemes: {} }), /没有方案/)
})

test('共用方案：sharedSchemeId 对目录/名称稳定', () => {
  assert.equal(sharedSchemeId('/a', 'b'), sharedSchemeId('/a/', ' b '))
  assert.notEqual(sharedSchemeId('/a', 'b'), sharedSchemeId('/a', 'c'))
})
test('共用方案（2026-10-30）：旧个人方案包入库前转成属性异常新名', () => {
  const oldPack = packWith({
    '/旧/方案': {
      id: '/旧/方案',
      name: '旧方案',
      folder: '/旧',
      slots: [{ prepared: [], flow: [] }],
      customSkills: [
        {
          id: 'custom-old',
          name: '属性异常招式',
          source: 'custom',
          damageType: 'anomaly', multiplierMode: 'fixed', baseMult: 1,
          note: '原文：属性异常伤害提升30%。\n[关键字] 属性=异常增伤 元素=无 动作=提升 数值=30 单位=%',
        },
      ],
      panelState: {
        externalPanel: { anomalyDmgBonus: 30, anomalyCritRate: 20, anomalyCritDmg: 50, anomalyMult: 100, anomalyMultFactor: 100 },
        extraGains: [
          {
            id: 'gain-1',
            effects: [
              { id: 'e1', kind: 'fixed', stat: 'anomalyDmgBonus', value: 15, scope: ['anomaly'] },
            ],
          },
        ],
      },
    },
  })
  oldPack.customSkills = oldPack.schemes['/旧/方案'].customSkills
  oldPack.schemes['/旧/方案'].slots[0].prepared.push({ id: 'p', skillId: 'custom-old' })
  const { rows } = buildSharedSchemeRows(oldPack)
  assert.ok(!Object.hasOwn(rows[0].payload, 'customSkills'))
  assert.equal(rows.length, 1)
  const text = JSON.stringify(rows[0])
  // 旧字段名 / 旧类型值 / 旧生成行属性槽位都不得入库
  for (const legacy of ['"anomalyDmgBonus"', '"anomalyCritRate"', '"anomalyCritDmg"', '"anomalyMult"', '"anomalyMultFactor"']) {
    assert.equal(text.includes(legacy), false, `不应残留 ${legacy}`)
  }
  assert.equal(text.includes('"damageType":"anomaly"'), false, '子类类型值应为 attributeAnomaly')
  assert.equal(text.includes('属性=异常增伤'), false, '生成行属性槽位应换成新名')
  // 新名与新槽位都在，且数值不变
  assert.equal(rows[0].payload.panelState.externalPanel.attributeAnomalyDmgBonus, 30)
  assert.equal(rows[0].payload.panelState.externalPanel.attributeAnomalyMult, 100)
  assert.equal(rows[0].dependencies.customSkills[0].damageType, 'attributeAnomaly')
  assert.ok(rows[0].dependencies.customSkills[0].note.includes('属性=属性异常增伤'))
  assert.equal(rows[0].payload.panelState.extraGains[0].effects[0].stat, 'attributeAnomalyDmgBonus')
  assert.ok(text.includes('"attributeAnomalyDmgBonus"'))
})

test('共用方案（2026-10-30）：已转换的包再入库不变（幂等）', () => {
  const pack = packWith({
    '/新/方案': {
      id: '/新/方案',
      name: '新方案',
      folder: '/新',
      slots: [],
      panelState: { externalPanel: { attributeAnomalyDmgBonus: 20 } },
    },
  })
  const first = buildSharedSchemeRows(pack).rows[0]
  const second = buildSharedSchemeRows({ ...pack, schemes: { '/新/方案': first.payload } }).rows[0]
  assert.deepEqual(second.payload, first.payload)
})
test('共用方案保留仅经额外 Buff 引用的完整自建招式依赖', () => {
  const id = 'custom-a'
  const customSkill = { id, damageType: 'normal', name: '仅被 Buff 限定', multiplierMode: 'fixed', baseMult: 1, intrinsicMultipliers: {
    settlementDmgMult: 60,
  } }
  const pack = packWith({
    '/仅 Buff': { id: '/仅 Buff', name: '仅 Buff', slots: [], panelState: { extraGains: [{
      id: 'card', effects: [{ id: 'effect', skillTargets: [{ kind: 'skill', skillId: id },
        { kind: 'skill', skillId: 'unavailable-id' }, { kind: 'skillType', skillType: 'basic' }] }],
    }] } },
  }, { customSkills: [customSkill, { id: 'custom-unused', name: '未使用的招式' }] })
  const [row] = buildSharedSchemeRows(pack).rows
  assert.deepEqual(row.dependencies.customSkills, [customSkill])
  assert.match(JSON.stringify(row), /unavailable-id/)
})

function spyOnImportTransaction(t, { failOnInsert = 0 } = {}) {
  const calls = []
  let inserts = 0
  const problem = new Error('模拟共用方案写入中途失败')
  const conn = {
    async beginTransaction() { calls.push('begin') },
    async query(sql, params) {
      if (/^SELECT .* FROM calculator_(skills|skill_groups) WHERE id IN/.test(sql)) return [[]]
      if (/\bFROM calculator_shared_scheme FOR UPDATE\s*$/.test(sql)) {
        calls.push('lock old schemes')
        return [[{ id: 'old', name: 'old', payload_json: '{"name":"old","slots":[],"teamSlots":[],"panelState":{},"savedAt":1}' }]]
      }
      if (/FROM calculator_shared_scheme WHERE id IN \(\?, \?\) FOR UPDATE/.test(sql)) {
        assert.deepEqual(params, [...params].sort())
        assert.equal(new Set(params).size, 2)
        calls.push('lock merge targets')
        return [[]]
      }
      if (/^DELETE FROM calculator_shared_scheme$/.test(sql.trim())) {
        calls.push('delete old schemes')
        return [{ affectedRows: 1 }]
      }
      assert.match(sql, /^INSERT INTO calculator_shared_scheme/)
      const name = params[1]
      calls.push(`insert ${name}`)
      if (++inserts === failOnInsert) throw problem
      return [{ affectedRows: 1 }]
    },
    async commit() { calls.push('commit') },
    async rollback() { calls.push('rollback') },
    release() { calls.push('release') },
  }
  t.mock.method(pool, 'query', async (sql) => {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS calculator_shared_scheme/,
      '只有建表预检查可以使用连接池；写入必须使用同一事务连接')
    return [[]]
  })
  t.mock.method(pool, 'execute', async () => {
    assert.fail('方案导入的写入不能直接使用连接池')
  })
  t.mock.method(pool, 'getConnection', async () => {
    calls.push('acquire')
    return conn
  })
  return { calls, problem }
}

const twoSchemes = () => packWith({
  's:/甲': { name: '甲', slots: [] },
  's:/乙': { name: '乙', slots: [] },
})

test('共用方案：整份替换第二条写入失败时，在同一连接回滚后释放连接', async (t) => {
  const { calls, problem } = spyOnImportTransaction(t, { failOnInsert: 2 })

  await assert.rejects(importSharedSchemes(twoSchemes(), { mode: 'replace' }), (err) => err === problem)

  assert.deepEqual(calls, ['acquire', 'begin', 'lock old schemes', 'delete old schemes', 'insert 甲', 'insert 乙', 'rollback', 'release'])
})

test('共用方案：合并导入不清空旧库，全部写完再提交并释放连接', async (t) => {
  const { calls } = spyOnImportTransaction(t)

  const summary = await importSharedSchemes(twoSchemes(), { mode: 'merge' })

  assert.equal(summary.imported, 2)
  assert.equal(summary.mode, 'merge')
  assert.deepEqual(calls, ['acquire', 'begin', 'lock merge targets', 'insert 甲', 'insert 乙', 'commit', 'release'])
})

test('共用旧方案保留缺省来源的自建招式，显式预设不携带同名个人定义', () => {
  const slots = [{ prepared: [{ id: 'a', skillId: ' custom-a ' }, { id: 'b', skillSource: 'preset', skillId: 'custom-b' }], flow: [] }]
  const { rows } = buildSharedSchemeRows(packWith({ '/旧版': { name: '旧版', slots } }))
  assert.deepEqual(rows[0].dependencies.customSkills.map(skill => skill.id), ['custom-a'])
  assert.deepEqual(rows[0].payload.slots, slots)
})

test('共用多流程方案：非当前套的依赖一同收集，隔离原文不被改写', () => {
  const rawJson = '{"anomalyMult":8,"flow":[null]}'
  const flowVariants = {
    activeId: 'a',
    variants: [
      { id: 'a', name: '主方案', kind: 'editable', slots: [{ prepared: [], flow: [] }] },
      { id: 'b', name: '试验', kind: 'editable', slots: [{ prepared: [{ id: 'pb', skillId: 'custom-b', skillSource: 'custom' }], flow: [] }] },
      { id: 'c', name: '损坏', kind: 'isolated', reason: '无效', rawJson },
    ],
  }
  const { rows, skipped, quarantined } = buildSharedSchemeRows(packWith({
    '/测试': { name: '测试', teamSlots: [], flowVariants },
  }, { version: 5 }))
  assert.equal(skipped, 0)
  assert.deepEqual(rows[0].payload.flowVariants, { activeId: 'a', variants: flowVariants.variants.slice(0, 2) })
  assert.deepEqual(quarantined[0].raw.flowVariants, flowVariants)
  assert.deepEqual(rows[0].dependencies.customSkills.map(skill => skill.id), ['custom-b'])
})
