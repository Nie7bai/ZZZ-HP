import assert from 'node:assert/strict'
import test from 'node:test'
import pool from '../src/config/db.js'
import { applyNanokaSkills, collectNanokaSkills } from '../src/services/nanokaBasicsService.js'
import { applyBuffItems } from '../src/services/nanokaBuffService.js'
import { stableSkillId } from '../src/services/nanoka/nanokaSkillMapper.js'

const agent = { id: 't37-atomic', name: '采集守卫夹具', element: '电' }
const name = '普通攻击：原招式'
const skillId = stableSkillId(agent.id, 'nk-lock-probe', '伤害倍率')
const row = {
  id: skillId, agent_id: agent.id, name, damage_type: 'normal', skill_types: '["basic"]',
  base_mult: 100, multiplier_correction_percent: 100, is_polar_disorder: 0, settlement_mult: 0, mult_source: 'nanoka',
  damage_percentage: 10000, damage_percentage_growth: 0,
  creation_source: 'nanoka', clone_relation_mode: 'none',
  multiplier_mode: 'growth', multiplier_talent_level_key: 'basic', definition_revision: 'guard-v1',
}
const payload = {
  nanokaId: 'isolated',
  meta: { zh: agent.name },
  detail: { skill: { basic: { description: [{
    name, param: [{ name: '伤害倍率', param: { 'nk-lock-probe': { main: 31000 } } }],
  }] } } },
}

function guardedConnection(t, initialRows) {
  const rows = new Map(initialRows.map(row => [row.id, { ...row }]))
  const mutations = []
  const agentWrites = []
  let beforeLock = null
  const query = async (sql, params = []) => {
    const stmt = String(sql).trim().replace(/\s+/g, ' ')
    if (/^(CREATE|ALTER)\s+TABLE/i.test(stmt)) return [{ affectedRows: 0 }]
    if (/^INSERT INTO .character./i.test(stmt)) {
      agentWrites.push(JSON.parse(params.at(-1)))
      return [{ affectedRows: 1 }]
    }
    if (/^SELECT/i.test(stmt)) {
      if (/FROM .character./i.test(stmt)) return [[agent]]
      if (/FROM .?calculator_skills/i.test(stmt)) {
        const candidates = /\bWHERE .?id.?\s*=\s*\?/i.test(stmt)
          ? [rows.get(params[0])].filter(Boolean) : [...rows.values()]
        return [candidates.map(row => ({ ...row }))]
      }
      return [[]]
    }
    const match = /^INSERT INTO .?calculator_skills.?\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i.exec(stmt)
    if (match) {
      if (String(params[0]).startsWith('sk-public-anomaly-')) return [{ affectedRows: 1 }]
      let nextParameter = 0
      const fields = match[1].split(',').map(field => field.trim().replaceAll(String.fromCharCode(96), ''))
      const inserted = Object.fromEntries(match[2].split(',').map((token, index) => {
        const value = token.trim()
        if (value === '?') return [fields[index], params[nextParameter++]]
        if (/^\d+$/.test(value)) return [fields[index], Number(value)]
        throw new Error('未实现隔离 INSERT 值 ' + value)
      }))
      mutations.push({ id: inserted.id, kind: 'insert' })
      rows.set(inserted.id, { ...rows.get(inserted.id), ...inserted })
      return [{ affectedRows: 1 }]
    }
    if (/^UPDATE .?calculator_skills/i.test(stmt)) {
      mutations.push({ kind: 'update', sql: stmt, params })
      if (/\bSET note = \?/i.test(stmt)) {
        Object.assign(rows.get(params.at(-1)), { note: params[0], definition_revision: params[1] })
      }
      return [{ affectedRows: 1 }]
    }
    if (/^DELETE FROM .?calculator_skills/i.test(stmt)) return [{ affectedRows: 0 }]
    throw new Error('未实现隔离 SQL ' + stmt)
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'execute', query)
  t.mock.method(pool, 'getConnection', async () => {
    if (beforeLock) { beforeLock(); beforeLock = null }
    return {
      query, execute: query, beginTransaction: async () => {}, commit: async () => {},
      rollback: async () => {}, release: () => {},
    }
  })
  return { rows, mutations, agentWrites, race(callback) { beforeLock = callback } }
}

for (const [label, changes] of [
  ['预览后开启采集保护', { nanoka_protected: 1 }],
  ['写入时管理员已改过回复', { skill_parameters: { status: 'manual', spRecovery: 42 } }],
  ['写入时目标已变为自建', { creation_source: 'manual' }],
  ['写入时成长模式已变化', { multiplier_mode: 'fixed', multiplier_talent_level_key: null }],
  ['写入时等级类别已变化', { multiplier_talent_level_key: 'special' }],
]) {
  test('K7 实际写边界拒绝' + label, async (t) => {
    const db = guardedConnection(t, [row])
    const preview = await collectNanokaSkills(payload)
    assert.equal(preview.plan.create.length, 0)
    assert.equal(preview.plan.overwrite.length, 1)
    const [candidate] = preview.plan.overwrite
    const selection = [{ id: candidate.id, action: 'overwrite', expect: candidate.expect }]
    db.race(() => Object.assign(db.rows.get(skillId), changes))
    const result = await applyNanokaSkills({ ...payload, selection })
    assert.deepEqual(db.mutations, [])
    assert.equal(result.updated, 0)
    assert.equal(result.failed, 1)
    assert.doesNotMatch(result.details[0].reason, /未实现隔离/)
    assert.match(result.details[0].reason, /已变化|重新预览|受保护|Nanoka/)
    assert.deepEqual(db.rows.get(skillId), { ...row, ...changes })
  })
}

test('K7 实际写边界拒绝已被占用的新增 ID', async (t) => {
  const db = guardedConnection(t, [])
  const preview = await collectNanokaSkills(payload)
  assert.equal(preview.plan.create.length, 1)
  const [candidate] = preview.plan.create
  const protectedRow = { ...row, id: candidate.id, creation_source: 'manual' }
  db.race(() => db.rows.set(candidate.id, { ...protectedRow }))
  const result = await applyNanokaSkills({ ...payload, selection: [{ action: 'create', id: candidate.id }] })
  assert.deepEqual(db.mutations, [])
  assert.equal(result.created, 0)
  assert.equal(result.failed, 1)
  assert.doesNotMatch(result.details[0].reason, /未实现隔离/)
  assert.match(result.details[0].reason, /占用|已存在|重新预览/)
  assert.deepEqual(db.rows.get(candidate.id), protectedRow)
})

test('K8 真实增益应用只更新符合来源的招式描述，并按锁定时的旧描述追加', async (t) => {
  const protectedId = 'preserved-copy-note'
  const db = guardedConnection(t, [
    { ...row, note: '原说明' },
    { ...row, id: protectedId, creation_source: 'clone', note: '副本说明',
      cloned_from_skill_id: skillId, clone_relation_mode: 'snapshot', clone_source_revision: 'guard-v1' },
  ])
  const keywordSlots = {
    stat: '增伤', elements: ['无'], action: '提升', value: 20, unit: '%',
    target: '自身', conditions: ['无'], scope: '无', stacks: '无', duration: '无', object: '无',
  }
  const input = { kind: 'agent', id: agent.id, rows: [{
    key: 'record-skill-description',
    source: 'passive.core',
    slot: 'core',
    slotLabel: '核心',
    containerIndex: 0,
    rawText: '需要追加的说明',
    keywordSlots,
    skillDesc: { agentId: agent.id, skillName: name, category: 'basic' },
    effect: { id: 'test-gain', stat: 'dmgBonus', kind: 'fixed', value: 20, applyTarget: 'self' },
  }] }
  const preview = await applyBuffItems({ ...input, dryRun: true })
  assert.deepEqual(preview.skillDescs.filter(item => item.appended).map(item => item.skillId), [skillId])
  assert.match(preview.skillDescs.find(item => item.skillId === protectedId).reason, /克隆/)
  assert.equal(db.mutations.length, 0)
  assert.equal(db.agentWrites.length, 0)
  db.race(() => { db.rows.get(skillId).note = '预览后改过的说明' })
  const applied = await applyBuffItems(input)
  assert.equal(applied.writeError, '')
  const changes = db.mutations.filter(item => /\bSET note = \?/i.test(item.sql ?? ''))
  assert.deepEqual(changes.map(item => item.params.at(-1)), [skillId])
  assert.match(db.rows.get(skillId).note, /^预览后改过的说明[\s\S]*需要追加的说明/)
  assert.equal(db.rows.get(protectedId).note, '副本说明')
  assert.equal(db.rows.get(skillId).base_mult, 100)
  assert.equal(db.agentWrites.length, 1)
})
