import assert from 'node:assert/strict'
import test from 'node:test'
import pool from '../src/config/db.js'
import { SCHEME_PACK_VERSION } from '../src/shared/schemeValidation.js'
import { importSharedSchemes, listSharedSchemes } from '../src/services/sharedSchemeService.js'

const skill = (id, baseMult = 300, note = '') => ({
  id, name: id, note, damageType: 'normal', multiplierMode: 'fixed', baseMult, source: 'custom',
})
const reference = skillId => ({ skillId, skillSource: 'custom' })
const target = skillId => ({ kind: 'skill', ...reference(skillId) })
const panel = effect => ({ extraGains: [{ id: 'gain', effects: [{ id: 'effect', ...effect }] }] })
const template = conditions => ({
  version: 1, allocation: 'effect', legacyTarget: 'gain:dmgBonus',
  spec: { version: 1, stat: 'dmgBonus', operation: 'add', stage: 'combatPreConvert', beneficiary: 'self', conditions },
})
const scheme = (name, customSkills, extra = {}) => ({
  id: 's:/' + name, name, teamSlots: [{ agentId: 'a' }], savedAt: 1, panelState: {}, ...(extra.flowVariants ? {} : { slots: [] }),
  customSkills, ...extra,
})
const pack = (...entries) => ({
  type: 'zzz-hp-schemes', version: SCHEME_PACK_VERSION,
  schemes: Object.fromEntries(entries.map(entry => [entry.id, entry])),
})

function mockPublication(t, officialIds = []) {
  const rows = []
  const staged = []
  const query = async (sql, args) => {
    if (/CREATE TABLE/.test(sql)) return [[]]
    if (/FROM calculator_skill_groups\b/.test(sql)) return [[]]
    if (/FROM calculator_skills\b/.test(sql)) {
      return [officialIds.filter(id => args[0].includes(id)).map(id => ({
        id, name: id, agent_id: 'a', damage_type: 'normal', base_mult: 20,
        multiplier_mode: 'fixed', multiplier_correction_percent: 100, is_polar_disorder: 0,
      }))]
    }
    if (/FROM calculator_shared_scheme_v\d+\b/.test(sql)) return [structuredClone(rows)]
    if (/INSERT INTO calculator_shared_scheme_v\d+_recovery/.test(sql)) return [{ affectedRows: 1 }]
    assert.match(sql, /^INSERT INTO calculator_shared_scheme_v\d+\b/)
    const [id, name, folder, description, payload, dependencies, sort_order] = args
    staged.push({ id, name, folder, description, payload: JSON.parse(payload),
      dependencies: JSON.parse(dependencies), sort_order, enabled: 1, format_version: SCHEME_PACK_VERSION })
    return [{ affectedRows: 1 }]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'execute', async () => assert.fail('禁止绕过模拟事务'))
  t.mock.method(pool, 'getConnection', async () => ({
    query, async beginTransaction() {}, async commit() { rows.push(...staged) },
    async rollback() { staged.length = 0 }, release() {},
  }))
  return rows
}

test('v8 空方案也在正文保留空列表', async t => {
  mockPublication(t)
  await importSharedSchemes({ ...pack(scheme('A', [])), version: 8 })
  assert.deepEqual((await listSharedSchemes())[0].payload.customSkills, [])
})

test('整包 A、B 同号异义，发布与下载分别保留倍率、备注和增益来源', async t => {
  const rows = mockPublication(t)
  const entry = (name, mult) => scheme(name, [skill('X', mult, name)], {
    slots: [{ flow: [{ id: 'r', ...reference('X'), count: 1 }] }],
    panelState: panel({ skillTargets: [target('X')] }),
  })
  await importSharedSchemes(pack(entry('A', 300), entry('B', 900)))
  for (const records of [rows, await listSharedSchemes()]) {
    assert.equal(records.length, 2)
    for (const [name, mult] of [['A', 300], ['B', 900]]) {
      const { payload, dependencies } = records.find(row => row.name === name)
      assert.deepEqual(payload.customSkills.map(s => [s.id, s.baseMult, s.note]), [['X', mult, name]])
      assert.deepEqual(payload.panelState.extraGains[0].effects[0].skillTargets, [target('X')])
      assert.equal(payload.panelState.extraGains[0].effects[0].skillTargetsPendingReview === true, false)
      assert.deepEqual(dependencies.customSkills ?? [], [])
    }
  }
})

test('保留未用定义，剔除隔离原文，保留备用、非当前套零次数和仅增益引用', async t => {
  const rows = mockPublication(t)
  const ids = ['buff', 'reserve', 'zero']
  const entry = scheme('A', [...ids.map(id => skill(id)), skill('unused', 1, '私人备注')], {
    panelState: panel({ skillTargets: [target('buff')] }),
    preparation: [[{ id: 'p', ...reference('reserve') }]],
    flowVariants: { activeId: 'a', variants: [
      { id: 'a', name: '当前', kind: 'editable', slots: [{ flow: [] }] },
      { id: 'b', name: '备用', kind: 'editable', slots: [{ flow: [{ id: 'r', ...reference('zero'), count: 0 }] }] },
      { id: 'c', name: '损坏', kind: 'isolated', reason: '损坏', rawJson: '{"note":"隔离秘密"}' },
    ] },
  })
  await importSharedSchemes(pack(entry))
  for (const records of [rows, await listSharedSchemes()]) {
    assert.equal(records.length, 1)
    assert.doesNotMatch(JSON.stringify(records), /隔离秘密|rawJson/)
    assert.deepEqual(records[0].payload.customSkills?.map(s => s.id).sort(), [...ids, 'unused'].sort())
    assert.equal(records[0].payload.customSkills.find(s=>s.id==='unused').note, '私人备注')
  }
})

for (const [label, change] of [
  ['同份同号同内容', p => p.schemes['s:/B'].customSkills.push(skill('X'))],
  ['官方撞号', p => p.schemes['s:/B'].customSkills.push(skill('official'))],
  ['正文夹带私人依赖', p => { p.schemes['s:/B'].dependencies = { customSkills:[skill('secret')] } }],
  ['顶层混装', p => { p.customSkills = [skill('global')] }],
  ['旧组混装', p => { p.skillGroups = [{ id: 'group', name: '旧组', members: [] }] }],
  ['目标为对象', p => { p.schemes['s:/B'].panelState = panel({ skillTargets: target('X') }) }],
  ['缺少目标来源', p => { p.schemes['s:/B'].panelState = panel({ skillTargets: [{ kind: 'skill', skillId: 'X' }] }) }],
  ['来源冒充', p => { p.schemes['s:/B'].panelState = panel({ skillTargets: [{ ...target('X'), skillSource: 'preset' }] }) }],
  ['出招缺失不能借用 A', p => {
    p.schemes['s:/B'].slots = [{ flow: [{ id: 'r', ...reference('A-only'), count: 1 }] }]
  }],
]) {
  test(label + '，整包拒绝且无部分写入', async t => {
    const rows = mockPublication(t, ['official'])
    const input = pack(scheme('A', [skill('A-only')]), scheme('B', [skill('X')]))
    change(input)
    await assert.rejects(importSharedSchemes(input), { code: 'INVALID_SHARED_SCHEME' })
    assert.equal(rows.length, 0)
  })
}

for (const fromTemplate of [false, true]) {
  test((fromTemplate ? '模板' : '顶层') + '自建目标缺失，不能改绑同号官方招式', async t => {
    const rows = mockPublication(t, ['X'])
    const conditions = { skillTargets: [target('X')] }
    const panelState = panel(fromTemplate ? { effectTemplate: template(conditions) } : conditions)
    await importSharedSchemes(pack(scheme('A', [], { panelState })))
    for (const row of [rows[0], (await listSharedSchemes())[0]]) {
      const effect = row.payload.panelState.extraGains[0].effects[0]
      assert.equal(effect.skillTargetsPendingReview, true)
      assert.deepEqual(effect.skillTargets ?? effect.effectTemplate.spec.conditions.skillTargets, conditions.skillTargets)
    }
  })
}

test('混合待补在存储和下载中保持禁用，不公开可读指纹', async t => {
  const rows = mockPublication(t)
  const entry = scheme('A', [skill('X', 300, '新备注')], {
    panelState: panel({ skillTargets: [target('X'), target('missing')] }),
  })
  const input = pack(entry)
  await importSharedSchemes(input)
  for (const row of [rows[0], (await listSharedSchemes())[0]]) {
    const effect = row.payload.panelState.extraGains[0].effects[0]
    assert.equal(effect.skillTargetsPendingReview, true)
    assert.doesNotMatch(JSON.stringify(row), /fingerprint/)
    assert.deepEqual(effect.pendingCustomSkillRefs, [reference('X')])
  }
})

test('携带旧备注指纹的请求只能拒绝或安全剥离，不能恢复生效', async t => {
  const rows = mockPublication(t)
  const panelState = panel({
    skillTargets: [target('X'), target('missing')], skillTargetsPendingReview: true,
    pendingCustomSkillRefs: [{ ...reference('X'), fingerprint: JSON.stringify(skill('X', 300, '旧私人备注')) }],
  })
  try {
    await importSharedSchemes(pack(scheme('A', [skill('X', 300, '新备注')], { panelState })))
  } catch (error) {
    assert.equal(error.code, 'INVALID_SHARED_SCHEME')
    assert.equal(rows.length, 0)
    return
  }
  for (const row of [rows[0], (await listSharedSchemes())[0]]) {
    assert.doesNotMatch(JSON.stringify(row), /fingerprint|旧私人备注/)
    assert.equal(row.payload.panelState.extraGains[0].effects[0].skillTargetsPendingReview, true)
  }
})

test('N2 共用发布拒绝字符串模板，不能由数据库层二次解释', async t => {
  mockPublication(t)
  const effectTemplate = JSON.stringify({ spec: { conditions: { skillTargets: [target('x')] } } })
  await assert.rejects(importSharedSchemes(pack(scheme('坏模板', [skill('x')], {
    panelState: panel({ effectTemplate }),
  }))), {code:'INVALID_SHARED_SCHEME'})
})

test('共用发布拒绝错层的招式限制和旧组目录', async t => {
  mockPublication(t)
  const conditions = { skillTargets: [target('x')] }
  for (const effectTemplate of [{conditions}, {spec:conditions}]) {
    await assert.rejects(importSharedSchemes(pack(scheme('错误条件', [skill('x')], {
      panelState: panel({ effectTemplate }),
    }))), {code:'INVALID_SHARED_SCHEME'})
  }
  const data=pack(scheme('旧目录', [skill('x')]))
  data.customGroups=[{id:'old'}]
  await assert.rejects(importSharedSchemes(data))
})
