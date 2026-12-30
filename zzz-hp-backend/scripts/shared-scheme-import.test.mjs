import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { inspectLocalScheme } from '../src/shared/schemeValidation.js'
import { importSharedSchemesHandler } from '../src/controllers/sharedSchemeController.js'
import {
  buildSharedSchemeRows,
  importSharedSchemes,
  sharedSchemeId,
} from '../src/services/sharedSchemeService.js'

function packWith(schemes, extra = {}) {
  return {
    type: 'zzz-hp-schemes',
    version: 9,
    schemes: Object.fromEntries(Object.entries(schemes).map(([key, entry]) => [key, {
      id: key, teamSlots: [{agentId:'owner'}], panelState: {}, savedAt: 1,
      customSkills: extra.customSkills ?? [
        { id: 'custom-a', name: '测试招式A', damageType: 'normal', multiplierMode: 'fixed', baseMult: 1, source: 'custom' },
        { id: 'custom-b', name: '测试招式B', damageType: 'normal', multiplierMode: 'fixed', baseMult: 1, source: 'custom' },
        { id: 'custom-unused', name: '未引用', damageType: 'normal', multiplierMode: 'fixed', baseMult: 1, source: 'custom' },
      ], ...entry,
    }])),
  }
}

test('共用方案：稳定 id + 携带本方案所有招式', () => {
  const pack = packWith({
    '/测试/方案A': {
      id: '/测试/方案A',
      name: '方案A',
      folder: '/测试',
      slots: [
        {
          flow: [{ id: 'r', skillId: 'custom-a', skillSource: 'custom', count: 1, editorGroupId: 'g' },
            { id: 'r2', skillId: 'custom-b', skillSource: 'custom', count: 1, editorGroupId: 'g' }],
        },
      ],
    },
    '/方案B': {
      id: '/方案B',
      name: '方案B',
      folder: '',
      preparation: [[{ id: 'p3', skillId: 'lib-skill', skillSource: 'preset' }]],
    },
  })

  const { rows, skipped } = buildSharedSchemeRows(pack)
  assert.equal(skipped, 0)
  assert.equal(rows.length, 2)

  const a = rows.find((row) => row.name === '方案A')
  assert.ok(a)
  assert.equal(a.id, sharedSchemeId('/测试', '方案A'))
  assert.deepEqual(
    a.payload.customSkills.map((item) => item.id).sort(),
    ['custom-a', 'custom-b', 'custom-unused'],
  )
  assert.deepEqual(a.dependencies, {})
  assert.deepEqual(a.payload.slots[0], pack.schemes['/测试/方案A'].slots[0])

  const b = rows.find((row) => row.name === '方案B')
  assert.deepEqual(b.payload.customSkills.map(s=>s.id), ['custom-a','custom-b','custom-unused'])
  assert.deepEqual(b.dependencies, {})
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
  assert.throws(() => buildSharedSchemeRows({ type: 'other',version:9, schemes: {} }), /不兼容/)
  assert.throws(() => buildSharedSchemeRows({ type: 'zzz-hp-schemes',version:9, schemes: {} }), /没有方案/)
  const invalid = { toString: '错误字段' }
  assert.throws(() => buildSharedSchemeRows({ ...packWith({}), version:invalid }),
    { code:'INVALID_SHARED_SCHEME', message:/版本.*不兼容/ })
  assert.throws(() => buildSharedSchemeRows(packWith({ 's:/甲':{name:'甲',order:invalid} })),
    { code:'INVALID_SHARED_SCHEME', message:/甲.*排序/ })
})

test('共用方案：sharedSchemeId 对目录/名称稳定', () => {
  assert.equal(sharedSchemeId('/a', 'b'), sharedSchemeId('/a/', ' b '))
  assert.notEqual(sharedSchemeId('/a', 'b'), sharedSchemeId('/a', 'c'))
})
test('共用方案保留仅经额外 Buff 引用的完整自建招式依赖', () => {
  const id = 'custom-a'
  const customSkill = { id, source: 'custom', damageType: 'normal', name: '仅被 Buff 限定', multiplierMode: 'fixed', baseMult: 1, intrinsicMultipliers: {
    settlementDmgMult: 60,
  } }
  const pack = packWith({
    '/仅 Buff': { id: '/仅 Buff', name: '仅 Buff', slots: [], panelState: { extraGains: [{
      id: 'card', effects: [{ id: 'effect', skillTargets: [{ kind: 'skill', skillSource: 'custom', skillId: id },
        { kind: 'skill', skillSource: 'custom', skillId: 'unavailable-id' }, { kind: 'skillType', skillType: 'basic' }] }],
    }] } },
  }, { customSkills: [customSkill, { source: 'custom', id: 'custom-unused', name: '未使用的招式',damageType:'normal',multiplierMode:'fixed',baseMult:3 }] })
  const [row] = buildSharedSchemeRows(pack).rows
  assert.deepEqual(row.payload.customSkills.map(skill => skill.id), [id,'custom-unused'])
  assert.equal(row.payload.customSkills[0].intrinsicMultipliers.settlementDmgMult, 60)
  assert.match(JSON.stringify(row), /unavailable-id/)
  const effect = row.payload.panelState.extraGains[0].effects[0]
  assert.equal(effect.skillTargetsPendingReview, true)
  assert.deepEqual(effect.pendingCustomSkillRefs.map(ref => ref.skillId), [id])
  const stale = structuredClone(pack)
  stale.schemes['/仅 Buff'].panelState.extraGains[0].effects = [effect]
  stale.schemes['/仅 Buff'].customSkills[0].baseMult = 777
  const [again] = buildSharedSchemeRows(stale).rows
  assert.equal(again.payload.customSkills[0].baseMult, 777)
  assert.equal(again.payload.panelState.extraGains[0].effects[0].skillTargetsPendingReview, true)
})

test('共用留档区分仅模板指定招式的原件和已写入待补标记的原件', () => {
  const skillTargets = ['custom-a', 'missing'].map(skillId => ({ kind: 'skill', skillSource: 'custom', skillId }))
  const pack = packWith({
    '/测试': {
      name: '测试',
      flowVariants: { activeId: 'ok', variants: [
        { id: 'ok', name: '主套', kind: 'editable', slots: [] },
        { id: 'old', name: '旧套', kind: 'isolated', reason: '旧错误', rawJson: '{"private":1}' },
      ] },
      panelState: { extraGains: [{ effects: [{
        id: 'fx', effectTemplate: { spec: { conditions: { skillTargets } } },
      }] }] },
    },
  })
  const original = structuredClone(pack.schemes['/测试'])
  const { rows, quarantined } = buildSharedSchemeRows(pack)
  const projected = rows[0].payload.panelState.extraGains[0].effects[0]
  assert.equal(projected.skillTargetsPendingReview, true)
  assert.deepEqual(projected.pendingCustomSkillRefs, [{ skillId: 'custom-a', skillSource: 'custom' }])
  assert.deepEqual(quarantined[0].raw, original)
  assert.deepEqual(pack.schemes['/测试'], original)
  const marked = structuredClone(pack)
  marked.schemes['/测试'].panelState.extraGains[0].effects[0] = projected
  const second = buildSharedSchemeRows(marked).quarantined[0]
  assert.deepEqual(second.raw, marked.schemes['/测试'])
  assert.notEqual(second.id, quarantined[0].id)
})

function spyOnImportTransaction(t, { failOnInsert = 0 } = {}) {
  const calls = []
  let inserts = 0
  const problem = new Error('模拟共用方案写入中途失败')
  const conn = {
    async beginTransaction() { calls.push('begin') },
    async query(sql, params) {
      if (/^SELECT .* FROM calculator_(skills|skill_groups) WHERE id IN/.test(sql)) return [[]]
      if (/FROM calculator_shared_scheme_v9 WHERE name IN/.test(sql)) {
        assert.match(sql,/FOR UPDATE/)
        assert.deepEqual([...params[0]].sort(),['乙','甲'])
        return [[]]
      }
      if (/\bFROM calculator_shared_scheme_v9 FOR UPDATE\s*$/.test(sql)) {
        calls.push('lock old schemes')
        return [[{ id: 'old',format_version:9, name: 'old', payload_json: '{"customSkills":[],"id":"old","name":"old","slots":[],"teamSlots":[],"panelState":{},"savedAt":1}' }]]
      }
      if (/FROM calculator_shared_scheme_v9 WHERE id IN \(\?, \?\) FOR UPDATE/.test(sql)) {
        assert.deepEqual(params, [...params].sort())
        assert.equal(new Set(params).size, 2)
        calls.push('lock merge targets')
        return [[]]
      }
      if (/^DELETE FROM calculator_shared_scheme_v9$/.test(sql.trim())) {
        calls.push('delete old schemes')
        return [{ affectedRows: 1 }]
      }
      assert.match(sql, /^INSERT INTO calculator_shared_scheme_v9/)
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
    assert.match(sql, /CREATE TABLE IF NOT EXISTS calculator_shared_scheme_v9/,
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

const variants = [
  { id:'ok', name:'可用套', kind:'editable', slots:[] },
  { id:'old', name:'其他套', kind:'isolated', reason:'无关错误', rawJson:'{}' },
  { id:'bad', name:'损坏套', kind:'isolated', reason:'原错误', rawJson:'{"private":true}' },
]

test('当前套的阻断原因与全部隔离记录分开，不自动改选可用套', () => {
  for (const activeId of ['typo', undefined, null, '', { toString:'bad' }, 'bad']) {
    const report = inspectLocalScheme({ name:'甲', customSkills:[], flowVariants:{ activeId, variants } }, [])
    assert.equal(report.activeId, null)
    assert.deepEqual(report.healthy.map(flow => flow.id), ['ok'])
    assert.match(report.blockingReason, activeId === 'bad' ? /当前流程.*损坏套.*已隔离.*原错误/ : /当前流程编号无效/)
    assert.doesNotMatch(report.blockingReason, /其他套|无关错误|private|选择可用流程/)
    assert.match(report.reason, /无关错误.*原错误/)
  }
})

test('隔离时分配的编号不能顶替原选择，当前套缺失依赖仍定位到出招', () => {
  const inspect = (activeId, flow) => inspectLocalScheme({
    name:'甲', teamSlots:[{ agentId:'owner' }], customSkills:[],
    flowVariants:{ activeId, variants:[flow, ...variants] },
  }, [])
  const missingId = inspect('isolated-1', { ...variants[1], id:undefined })
  assert.match(missingId.blockingReason, /当前流程编号无效/)
  const missingSkill = inspect('ref', {
    id:'ref', name:'引用套', kind:'editable',
    slots:[{ flow:[{ id:'row', count:1, skillId:'missing', skillSource:'preset' }] }],
  })
  assert.match(missingSkill.blockingReason, /引用套.*缺少可用招式 missing/)
  assert.doesNotMatch(missingSkill.blockingReason, /无关错误|原错误/)
})

for (const mode of ['merge', 'replace']) {
  test('管理员' + mode + '发布先定位坏方案，返回 400 且不接触数据库', async t => {
    const { calls } = spyOnImportTransaction(t)
    const broken = { id:'new', name:'新坏套', kind:'editable', slots:[null] }
    const cases = [
      [{ slots:[null] }, /招式流程格式无效/],
      [{ customSkills:undefined }, /自建招式列表/],
      [{ customSkills:{} }, /自建招式列表/],
      [{ customSkills:[null] }, /第 1 条自建招式编号无效/],
      [{ customSkills:[{ id:'own', source:'custom', skillTypes:{} }] }, /own.*skillTypes/],
      [{ customSkills:[{ id:'own', source:'custom', damageType:'normal', multiplierMode:'fixed', baseMult:{} }] }, /own.*固定倍率/],
      [{ slots:undefined, flowVariants:{ variants:{} } }, /流程列表结构无效/],
      [{ slots:undefined, flowVariants:{ variants:[{ id:'a', kind:'editable', slots:[null] }] } }, /流程结构无效/],
      [{ slots:undefined, flowVariants:{ activeId:'typo', variants } }, /当前流程编号无效/],
      ...[{ skillId: 'absent' }, { skillId: 'x', unboundReason: '未绑定' }].map(ref => [
        { slots:undefined, flowVariants:{ activeId:'missing', variants:[{
          id:'sole', name:'唯一套', kind:'editable',
          slots:[{ flow:[{ id:'r', skillSource:'custom', count:1, ...ref }] }],
        }] } }, /当前流程编号无效/,
      ]),
      [{ slots:undefined, flowVariants:{ variants } }, /当前流程编号无效/],
      [{ slots:undefined, flowVariants:{ activeId:{ toString:'bad' }, variants } }, /当前流程编号无效/],
      [{ slots:undefined, flowVariants:{ activeId:'bad', variants } }, /当前流程.*损坏套.*已隔离.*原错误/],
      [{ slots:undefined, flowVariants:{ activeId:'bad', variants:[broken, ...variants] } }, /当前流程.*损坏套.*已隔离.*原错误/],
      [{ slots:undefined, flowVariants:{ activeId:'bad', variants:[...variants, broken] } }, /当前流程.*损坏套.*已隔离.*原错误/],
      [{ slots:undefined, flowVariants:{ variants:[...variants, broken] } }, /当前流程编号无效/],
      [{ slots:undefined, flowVariants:{ activeId:'ok', variants:[...variants, broken] } }, /新坏套.*流程结构无效/],
    ]
    for (const [patch, reason] of cases) {
      for (const key of ['s:/甲', 's:/乙']) {
        const input = twoSchemes()
        Object.assign(input.schemes[key],patch)
        const file = { buffer: Buffer.from(JSON.stringify(input)) }
        const res = {
          status(code) { this.statusCode = code; return this },
          json(body) { return body },
        }
        const result = await importSharedSchemesHandler({ file, body: { mode } }, res)
        assert.equal(res.statusCode, 400)
        assert.equal(result.code, 400)
        assert.ok(result.message.includes(key), result.message)
        assert.match(result.message, reason)
        assert.doesNotMatch(result.message, /其他套|无关错误|private|选择可用流程/)
      }
    }
    assert.equal(pool.query.mock.callCount(), 0)
    assert.deepEqual(calls, [])
  })
}

test('发布预检沿用招式定义规则，保留合法的数字字符串、零倍率、事件和成长模式', () => {
  const base = { source:'custom', damageType:'normal', multiplierMode:'fixed' }
  const customSkills = [
    { ...base, id:'fixed', baseMult:'123.5' },
    { ...base, id:'zero', baseMult:0, multiplierCorrectionPercent:100 },
    { ...base, id:'event', multiplierMode:'event', baseMult:0 },
    { ...base, id:'growth', multiplierMode:'growth', multiplierTalentLevelKey:'basic',
      damagePercentage:10000, damagePercentageGrowth:500 },
  ]
  const input = packWith({ a:{ name:'合法倍率', slots:[], customSkills } })
  const before = structuredClone(input)
  const { rows } = buildSharedSchemeRows(input)
  assert.deepEqual(input, before)
  const skills = rows[0].payload.customSkills
  assert.deepEqual(skills.map(skill => skill.multiplierMode), ['fixed','fixed','event','growth'])
  assert.deepEqual(skills.slice(0, 3).map(skill => skill.baseMult), [123.5,0,0])
  assert.equal(skills[3].damagePercentageGrowth, 500)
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

test('共用多流程方案：非当前套的依赖一同收集，隔离原文不被改写', () => {
  const rawJson = '{"anomalyMult":8,"flow":[null]}'
  const flowVariants = {
    activeId: 'a',
    variants: [
      { id: 'a', name: '主方案', kind: 'editable', slots: [{ flow: [] }] },
      { id: 'b', name: '试验', kind: 'editable', slots: [{ flow: [{ id: 'pb', skillId: 'custom-b', skillSource: 'custom', count: 1 }] }] },
      { id: 'c', name: '损坏', kind: 'isolated', reason: '无效', rawJson },
    ],
  }
  const { rows, skipped, quarantined } = buildSharedSchemeRows(packWith({
    '/测试': { name: '测试', flowVariants },
  }, { version: 9 }))
  assert.equal(skipped, 0)
  assert.deepEqual(rows[0].payload.flowVariants, { activeId: 'a', variants: flowVariants.variants.slice(0, 2) })
  assert.deepEqual(quarantined[0].raw.flowVariants, flowVariants)
  assert.deepEqual(rows[0].payload.customSkills.map(skill => skill.id), ['custom-a','custom-b','custom-unused'])
})
