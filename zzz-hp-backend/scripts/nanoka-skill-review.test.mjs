import test from 'node:test'
import assert from 'node:assert/strict'
import { selectReviewedNanokaSkills } from '../src/utils/nanokaSkillReview.js'
import pool from '../src/config/db.js'
import { applyNanokaSkills, collectNanokaSkills } from '../src/services/nanokaBasicsService.js'
import { stableSkillId } from '../src/services/nanoka/nanokaSkillMapper.js'

function fixture() {
  return {
    create: [{ id: 'new-1', name: '新增一' }, { id: 'new-2', name: '新增二' }],
    overwrite: [{ id: 'old-1', name: '已有招式', expect: { baseMult: 100, damagePercentage: 20, damagePercentageGrowth: 5, multSource: 'nanoka' }, doc: { note: '人工备注', element: 'electric', baseMult: 120 } }],
    skipSame: [{ id: 'same-1' }], existingManual: [{ id: 'manual-1' }], unmatchedLocal: [],
  }
}

test('旧调用兼容；明确空选不写入任何新建或覆盖', () => {
  const plan = fixture()
  assert.equal(selectReviewedNanokaSkills(plan, undefined), plan)
  const selected = selectReviewedNanokaSkills(plan, [])
  assert.deepEqual(selected.create, [])
  assert.deepEqual(selected.overwrite, [])
})

test('仅返回勾选项，不把重算时发现的其它新增一起写入', () => {
  const plan = fixture()
  const selected = selectReviewedNanokaSkills(plan, [{ id: 'new-2', action: 'create' }])
  assert.deepEqual(selected.create, [plan.create[1]])
  assert.deepEqual(selected.overwrite, [])
  assert.equal(plan.create.length, 2, '不改变原计划')
})

test('覆盖核对预览倍率，同时保留重算时最新的人工字段', () => {
  const plan = fixture()
  const selection = [{ id: 'old-1', action: 'overwrite', expect: { ...plan.overwrite[0].expect } }]
  plan.overwrite[0].doc.note = '预览后更新的备注'
  const selected = selectReviewedNanokaSkills(plan, selection)
  assert.equal(selected.overwrite[0].doc.note, '预览后更新的备注')
  assert.equal(selected.overwrite[0].doc.element, 'electric')
})

test('四个倍率字段任意变化都会拒绝整份选择，防止过期覆盖', () => {
  for (const field of ['baseMult', 'damagePercentage', 'damagePercentageGrowth', 'multSource']) {
    const plan = fixture()
    const expect = { ...plan.overwrite[0].expect }
    expect[field] = field === 'multSource' ? 'manual' : -1
    assert.throws(() => selectReviewedNanokaSkills(plan, [
      { id: 'new-1', action: 'create' }, { id: 'old-1', action: 'overwrite', expect },
    ]), /库值已变化/)
  }
})

test('预览为新增、重算已变成覆盖时不自动覆盖', () => {
  assert.throws(() => selectReviewedNanokaSkills(fixture(), [{ id: 'old-1', action: 'create' }]), /状态已变化/)
})

test('部分成功后重试，已一致项跳过，其余仍可处理', () => {
  const selected = selectReviewedNanokaSkills(fixture(), [
    { id: 'same-1', action: 'create' }, { id: 'new-1', action: 'create' },
  ])
  assert.deepEqual(selected.create.map((item) => item.id), ['new-1'])
})

test('拒绝重复、未知、无旧值和格式错误的勾选项', () => {
  for (const selection of [
    {}, [null], [{ id: 'new-1', action: 'delete' }],
    [{ id: 'new-1', action: 'create' }, { id: 'new-1', action: 'create' }],
    [{ id: 'unknown', action: 'create' }], [{ id: 'old-1', action: 'overwrite' }],
  ]) assert.throws(() => selectReviewedNanokaSkills(fixture(), selection))
})

test('采集待确认段按预览候选和旧值写入，选中的采集段不会被同 ID 的自动匹配替换', async () => {
  const agent = { id: 'r7-agent', name: '采集夹具', element: '电' }
  const payload = {
    nanokaId: 'r7',
    meta: { zh: agent.name },
    detail: { skill: { basic: { description: [
      { name: '普通攻击：专项', param: [
        { name: '伤害倍率', param: { 'r7-pending': { main: 31000 } } },
      ] },
      { name: '普通攻击：已改名', param: [
        { name: '伤害倍率', param: { 'r7-auto': { main: 99000 } } },
      ] },
    ] } } },
  }
  const selectedId = stableSkillId(agent.id, 'r7-auto', '伤害倍率')
  const row = {
    agent_id: agent.id, name: '普通攻击：专项', damage_type: 'direct', skill_types: '["basic"]',
    base_mult: 100, base_mult_factor: 100, mult_source: 'nanoka',
    damage_percentage: 10000, damage_percentage_growth: 0,
    intrinsic_multipliers: '{"directDmgMultFactor":70}',
  }
  const catalog = new Map([
    [selectedId, { ...row, id: selectedId }],
    ['other-candidate', { ...row, id: 'other-candidate' }],
    ['unrelated', { ...row, id: 'unrelated', name: '普通攻击：无关招式' }],
  ])
  const writes = []
  const query = pool.query
  pool.query = async (sql, args = []) => {
    const statement = String(sql).trim()
    if (statement.startsWith('SELECT')) {
      if (statement.includes('FROM `character`')) return [[agent]]
      if (statement.includes('calculator_skills')) {
        const rows = statement.includes('WHERE id = ?') ? [catalog.get(args[0])].filter(Boolean) : [...catalog.values()]
        return [rows]
      }
    }
    // ensureSkillLibrarySchema 首次调用会播种公共异常招式；这里只跟踪本测试目录内的写入。
    if (statement.startsWith('INSERT INTO calculator_skills') && catalog.has(args[0])) {
      writes.push(args)
      catalog.get(args[0]).base_mult = args[6]
    }
    return [[]]
  }
  try {
    const preview = await collectNanokaSkills(payload)
    const [pending] = preview.plan.pending
    assert.deepEqual(new Set(pending.candidates.map(({ id }) => id)), new Set([selectedId, 'other-candidate']))
    assert.equal(preview.plan.overwrite[0].id, selectedId)
    assert.equal(preview.plan.overwrite[0].to, 990)
    const chosen = pending.candidates.find(({ id }) => id === selectedId)
    const selection = { id: selectedId, action: 'overwrite', segmentKey: pending.key, expect: chosen.expect }
    await applyNanokaSkills({ ...payload, selection: [] })
    assert.equal(writes.length, 0)
    await assert.rejects(applyNanokaSkills({
      ...payload,
      selection: [{ ...selection, id: 'unrelated', expect: preview.plan.overwrite[0].expect }],
    }), /候选|重新预览/)
    assert.equal(writes.length, 0)
    assert.deepEqual(chosen.expect, {
      baseMult: 100, damagePercentage: 10000, damagePercentageGrowth: 0, multSource: 'nanoka',
    })
    catalog.get(selectedId).base_mult = 101
    await assert.rejects(applyNanokaSkills({ ...payload, selection: [selection] }), /库值已变化/)
    assert.equal(writes.length, 0)
    catalog.get(selectedId).base_mult = 100
    const applied = await applyNanokaSkills({ ...payload, selection: [selection] })
    assert.deepEqual(applied.details.map(({ id, to, ok }) => [id, to, ok]), [[selectedId, 310, true]])
    assert.deepEqual(writes.map((args) => [args[0], args[6]]), [[selectedId, 310]])
    assert.equal(JSON.parse(writes[0][16]).directDmgMultFactor, 70)
  } finally {
    pool.query = query
  }
})
