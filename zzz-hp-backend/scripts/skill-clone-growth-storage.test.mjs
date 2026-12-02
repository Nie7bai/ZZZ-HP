import assert from 'node:assert/strict'
import test from 'node:test'
import pool from '../src/config/db.js'
import {
  deleteSkill,
  listSkills,
  upsertSkill,
  upsertSkillSnapshot,
} from '../src/services/skillLibraryService.js'
import { getSkills, importCalculatorBuffs, saveSkill } from '../src/controllers/calculatorBuffController.js'

const base = {
  agentId: 'p1b-agent', source: 'preset', name: '源招式', damageType: 'direct',
  skillTypes: ['basic'], baseMult: 250, settlementMult: 0,
  multiplierMode: 'fixed', multiplierCorrectionPercent: 100, isPolarDisorder: false,
  element: '物理', ownerGroupId: null, note: '',
}

function memoryPool(t, records = []) {
  const rows = new Map(records.map((row) => [row.id, {
    multiplier_mode: 'fixed', multiplier_correction_percent: 100, is_polar_disorder: 0, ...row,
  }]))
  let generatedRevision = 0
  const query = async (sql, params = []) => {
    const stmt = String(sql).trim().replace(/\s+/g, ' ')
    if (/^(CREATE|ALTER)\s+TABLE/i.test(stmt)) return [{ affectedRows: 0 }]
    if (/^SELECT id FROM [`]?calculator_skills[`]? WHERE id = \?/i.test(stmt)) {
      return [[...(rows.has(params[0]) ? [{ id: params[0] }] : [])]]
    }
    if (/^SELECT .* FROM [`]?calculator_skills[`]? WHERE id = \?/i.test(stmt)) {
      return [[...(rows.has(params[0]) ? [{ ...rows.get(params[0]) }] : [])]]
    }
    if (/^SELECT .* FROM [`]?calculator_skills[`]?/i.test(stmt)) {
      return [[...rows.values()].map((row) => ({ ...row }))]
    }
    const insert = /^INSERT INTO [`]?calculator_skills[`]?\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i.exec(stmt)
    if (insert) {
      if (String(params[0]).startsWith('sk-public-anomaly-')) return [{ affectedRows: 1 }]
      const names = insert[1].split(',').map((field) => field.trim().replaceAll('`', ''))
      let index = 0
      const values = insert[2].split(',').map((token) => {
        const value = token.trim()
        if (value === '?') return params[index++]
        if (value.toUpperCase() === 'NULL') return null
        if (/^-?\d+$/.test(value)) return Number(value)
        throw new Error(`隔离夹具不支持的 INSERT 值 ${value}`)
      })
      const row = Object.fromEntries(names.map((name, position) => [name, values[position]]))
      rows.set(row.id, { ...rows.get(row.id), ...row })
      return [{ affectedRows: 1 }]
    }
    if (/^DELETE FROM [`]?calculator_skills[`]? WHERE id IN\b/i.test(stmt)) return [{ affectedRows: 0 }]
    if (/^DELETE FROM [`]?calculator_skills[`]? WHERE id = \?/i.test(stmt)) return [{ affectedRows: rows.delete(params[0]) ? 1 : 0 }]
    if (/^UPDATE [`]?calculator_skills[`]? SET name = \?, definition_revision = \? WHERE id = \?/i.test(stmt)) {
      const row = rows.get(params[2])
      if (row) Object.assign(row, { name: params[0], definition_revision: params[1] })
      return [{ affectedRows: row ? 1 : 0 }]
    }
    if (/^UPDATE [`]?calculator_skills[`]? SET definition_revision = CONCAT\('skrev-', REPLACE\(UUID\(\), '-', ''\)\) WHERE cloned_from_skill_id = \?/i.test(stmt)) {
      let affectedRows = 0
      for (const row of rows.values()) {
        if (row.cloned_from_skill_id === params[0] && row.clone_relation_mode === 'follow') {
          generatedRevision += 1
          row.definition_revision = `skrev-mock-${generatedRevision}`
          affectedRows += 1
        }
      }
      return [{ affectedRows }]
    }
    throw new Error(`隔离夹具收到未预期的 SQL ${stmt}`)
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'execute', query)
  t.mock.method(pool, 'getConnection', async () => ({
    query, execute: query, beginTransaction: async () => {}, commit: async () => {},
    rollback: async () => {}, release: () => {},
  }))
  return rows
}
test('同值保存保持稳定初始版本，有效字段变化才分配新版本', async (t) => {
  const rows = memoryPool(t, [{
    id: 'sk-a', agent_id: base.agentId, name: base.name, damage_type: 'direct',
    skill_types: '["basic"]', base_mult: 250, settlement_mult: 0,
    element: '物理', owner_group_id: null, note: '', creation_source: 'manual',
    clone_relation_mode: 'none',
  }])
  const first = await upsertSkill({ ...base, id: 'sk-a', creationSource: 'manual' })
  assert.match(first.definitionRevision, /^skdef-/)
  const second = await upsertSkill({ ...base, id: 'sk-a', creationSource: 'manual' })
  assert.equal(second.definitionRevision, first.definitionRevision)
  assert.equal(rows.get('sk-a').definition_revision, first.definitionRevision)

  const changed = await upsertSkill({ ...base, id: 'sk-a', baseMult: 310 })
  assert.notEqual(changed.definitionRevision, first.definitionRevision)
  assert.match(changed.definitionRevision, /^skrev-/)
  assert.equal(rows.get('sk-a').base_mult, 310)
})

test('管理员保存显式成长按 Lv.12 生成参考倍率，非法成长拒绝且不写库', async (t) => {
  const rows = memoryPool(t)
  const saved = await upsertSkill({
    ...base, creationSource: 'manual', multiplierMode: 'growth',
    multiplierTalentLevelKey: 'basic', damagePercentage: 20000,
    damagePercentageGrowth: 1000, baseMult: 999,
  })
  assert.equal(saved.baseMult, 310)
  assert.equal(saved.multiplierMode, 'growth')
  assert.equal(saved.multiplierTalentLevelKey, 'basic')
  assert.equal(rows.get(saved.id).base_mult, 310)

  const before = rows.size
  await assert.rejects(() => upsertSkill({
    ...base, creationSource: 'manual', multiplierMode: 'growth',
    multiplierTalentLevelKey: 'basic', damagePercentage: 20000,
  }), /每级成长/)
  assert.equal(rows.size, before)
})

test('源缺失的持续跟随副本只保存名称和自己的新版本，保留关系', async (t) => {
  const rows = memoryPool(t, [{
    id: 'sk-follow', agent_id: base.agentId, name: '旧名称', damage_type: 'direct',
    skill_types: '["basic"]', base_mult: 250, element: '物理', creation_source: 'clone',
    clone_relation_mode: 'follow', cloned_from_skill_id: 'missing-source',
    definition_revision: 'copy-rev',
  }])
  const saved = await upsertSkill({
    id: 'sk-follow', name: '新名称', baseMult: 999,
    creationSource: 'skip', cloneRelationMode: 'snapshot',
  })
  assert.equal(saved.name, '新名称')
  assert.equal(saved.baseMult, 250)
  assert.equal(saved.clonedFromSkillId, 'missing-source')
  assert.equal(saved.cloneRelationMode, 'follow')
  assert.notEqual(saved.definitionRevision, 'copy-rev')
  assert.equal(rows.get('sk-follow').name, '新名称')
  assert.equal(rows.get('sk-follow').base_mult, 250)
})

test('源仅改名不改变跟随副本版本，源有效定义变化时同一边界更新副本版本', async (t) => {
  const rows = memoryPool(t, [{
    id: 'sk-source', agent_id: base.agentId, name: base.name, damage_type: 'direct',
    skill_types: '["basic"]', base_mult: 250, element: '物理', creation_source: 'manual',
    clone_relation_mode: 'none', definition_revision: 'rev-source-1',
  }, {
    id: 'sk-copy', agent_id: base.agentId, name: '副本', damage_type: 'direct',
    skill_types: '["basic"]', base_mult: 250, element: '物理', creation_source: 'clone',
    clone_relation_mode: 'follow', cloned_from_skill_id: 'sk-source',
    definition_revision: 'rev-copy-1',
  }])

  const renamed = await upsertSkill({ ...base, id: 'sk-source', name: '源招式改名' })
  assert.notEqual(renamed.definitionRevision, 'rev-source-1')
  assert.equal(rows.get('sk-copy').definition_revision, 'rev-copy-1')
  assert.equal((await listSkills()).find(skill => skill.id === 'sk-copy').definitionRevision, 'rev-copy-1')

  const changed = await upsertSkill({ ...base, id: 'sk-source', name: '源招式改名', baseMult: 310 })
  assert.match(changed.definitionRevision, /^skrev-/)
  assert.notEqual(rows.get('sk-copy').definition_revision, 'rev-copy-1')
  assert.notEqual(rows.get('sk-copy').definition_revision, changed.definitionRevision)

  const listed = await listSkills()
  const copy = listed.find((skill) => skill.id === 'sk-copy')
  assert.equal(copy.name, '副本')
  assert.equal(copy.baseMult, 310)
  assert.equal(copy.definitionRevision, rows.get('sk-copy').definition_revision)
})

test('快照入口保留新导入显式版本并接收已校验的缺源副本', async (t) => {
  const rows = memoryPool(t)
  const saved = await upsertSkillSnapshot({
    ...base, id: 'sk-imported-copy', name: '导入副本', creationSource: 'clone',
    cloneRelationMode: 'snapshot', clonedFromSkillId: 'gone-source',
    cloneSourceRevision: 'gone-rev', definitionRevision: 'package-rev',
  })
  assert.equal(saved.definitionRevision, 'package-rev')
  assert.equal(saved.cloneSourceRevision, 'gone-rev')
  assert.equal(rows.get('sk-imported-copy').creation_source, 'clone')
})
test('已迁移的成长记录在无关字段更新时保留倍率口径与原参考值', async (t) => {
  const rows = memoryPool(t, [{
    id: 'sk-legacy', agent_id: base.agentId, name: '旧成长', damage_type: 'direct',
    skill_types: '["basic"]', base_mult: 310, settlement_mult: 0,
    element: '物理', owner_group_id: null, note: '', mult_source: 'nanoka',
    damage_percentage: 20000, damage_percentage_growth: 1000,
    multiplier_mode: 'growth', multiplier_talent_level_key: 'basic',
    creation_source: 'nanoka', clone_relation_mode: 'none', definition_revision: 'legacy-rev',
  }])
  const saved = await upsertSkill({ id: 'sk-legacy', name: '旧成长改名' })
  assert.equal(saved.name, '旧成长改名')
  assert.equal(saved.baseMult, 310)
  assert.equal(saved.damagePercentage, 20000)
  assert.equal(saved.damagePercentageGrowth, 1000)
  assert.equal(saved.multiplierMode, 'growth')
  assert.equal(saved.multiplierTalentLevelKey, 'basic')
  assert.notEqual(saved.definitionRevision, 'legacy-rev')
  assert.equal(rows.get('sk-legacy').multiplier_mode, 'growth')
  assert.equal(rows.get('sk-legacy').damage_percentage_growth, 1000)
})
test('删除只移除指定行，源缺失的副本仍可读回身份与关系', async (t) => {
  const rows = memoryPool(t, [{
    id: 'sk-remove-source', agent_id: base.agentId, name: '待删源', damage_type: 'direct',
    skill_types: '["basic"]', base_mult: 250, element: '物理', creation_source: 'manual',
    clone_relation_mode: 'none', definition_revision: 'rev-remove',
  }, {
    id: 'sk-kept-copy', agent_id: base.agentId, name: '保留副本', damage_type: 'direct',
    skill_types: '["basic"]', base_mult: 250, element: '物理', creation_source: 'clone',
    clone_relation_mode: 'snapshot', cloned_from_skill_id: 'sk-remove-source',
    clone_source_revision: 'rev-remove', definition_revision: 'copy-own',
  }])
  await deleteSkill('sk-remove-source')
  assert.equal(rows.has('sk-remove-source'), false)
  const listed = await listSkills()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, 'sk-kept-copy')
  assert.equal(listed[0].clonedFromSkillId, 'sk-remove-source')
  assert.equal(listed[0].cloneRelationMode, 'snapshot')
  assert.equal(listed[0].cloneSourceRevision, 'rev-remove')
})

test('库内旧未补录来源保持缺省，明确待选择仍返回 null', async (t) => {
  memoryPool(t, [
    { id: 'sk-legacy-absent', name: '缺省', creation_source: null },
    { id: 'sk-explicit-pending', name: '待选择', creation_source: 'pending' },
  ])
  const records = await listSkills()
  assert.equal(Object.hasOwn(records.find(skill => skill.id === 'sk-legacy-absent'), 'creationSource'), false)
  assert.equal(records.find(skill => skill.id === 'sk-explicit-pending').creationSource, null)
})

async function callController(handler, request) {
  const response = {}
  await handler(request, {
    status(value) { response.status = value; return this },
    json(value) { response.body = value; return this },
  })
  return response
}

const callSave = body => callController(saveSkill, { body })
const upload = skills => callController(importCalculatorBuffs, {
  file: { buffer: Buffer.from(JSON.stringify({ skills })) },
  query: {},
})

test('K5 网页导入按两项有限成长数值补录来源，零有效，显式待选择保留', async (t) => {
  memoryPool(t)
  const result = await upload([
    { ...base, id: 'both', damagePercentage: 10000, damagePercentageGrowth: 100 },
    { ...base, id: 'zero', damagePercentage: 0, damagePercentageGrowth: 0 },
    { ...base, id: 'only-one', damagePercentageGrowth: 100 },
    { ...base, id: 'neither' },
    { ...base, id: 'pending', damagePercentage: 10000, damagePercentageGrowth: 100, creationSource: null },
  ])
  assert.equal(result.status, 200, result.body.message)
  const skills = await listSkills()
  assert.deepEqual(Object.fromEntries(skills.map(skill => [skill.id, skill.creationSource])),
    { both: 'nanoka', zero: 'nanoka', 'only-one': 'manual', neither: 'manual', pending: null })
})

test('普通管理新建始终是自建来源，已有招式不存在时不能借编辑指定新 ID', async (t) => {
  const rows = memoryPool(t)
  const saved = await callSave({ ...base, creationSource: 'nanoka', multSource: 'nanoka' })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.data.creationSource, 'manual')
  assert.ok(saved.body.data.id)
  const edited = await callSave({ ...base, id: 'not-in-library' })
  assert.match(String(edited.status), /^4/)
  assert.equal(rows.has('not-in-library'), false)
})

test('显式成长模式同值保存保留 Nanoka 已导入的参考倍率和版本', async (t) => {
  memoryPool(t, [{
    id: 'imported-growth', agent_id: base.agentId, name: base.name, damage_type: 'direct',
    skill_types: '["basic"]', base_mult: 350, settlement_mult: 0,
    element: '物理', owner_group_id: null, note: '', mult_source: 'nanoka',
    damage_percentage: 20000, damage_percentage_growth: 1000, creation_source: 'nanoka',
    multiplier_mode: 'growth', multiplier_talent_level_key: 'basic', definition_revision: 'imported-rev',
  }])
  const [before] = await listSkills()
  const saved = await upsertSkill(before)
  assert.equal(saved.baseMult, 350)
  assert.equal(saved.definitionRevision, 'imported-rev')
  const changed = await upsertSkill({ ...before, damagePercentageGrowth: 1200 })
  assert.equal(changed.baseMult, 332)
  assert.notEqual(changed.definitionRevision, saved.definitionRevision)
})

test('快照恢复缺源的跟随条目仍保留可追溯身份和包内定义', async (t) => {
  memoryPool(t)
  const saved = await upsertSkillSnapshot({
    ...base, id: 'orphan-follow', name: '留档 B', baseMult: 241, creationSource: 'clone',
    cloneRelationMode: 'follow', clonedFromSkillId: 'removed-a', definitionRevision: 'ex-b',
  })
  assert.equal(saved.agentId, base.agentId)
  assert.equal(saved.baseMult, 241)
  assert.deepEqual(saved.skillTypes, ['basic'])
  assert.equal(saved.definitionRevision, 'ex-b')
})

test('K12 网页恢复先出现的副本与缺源副本，且省略来源的现行快照更新保留已建立的关系', async (t) => {
  memoryPool(t)
  const source = { ...base, id: 'a', creationSource: 'nanoka', cloneRelationMode: 'none',
    definitionRevision: 'bundle-a', multiplierMode: 'fixed', multiplierTalentLevelKey: null }
  const follow = { ...base, id: 'b', name: '跟随 B', creationSource: 'clone', cloneRelationMode: 'follow',
    clonedFromSkillId: 'a', cloneSourceRevision: null, definitionRevision: 'bundle-b' }
  const once = { ...follow, id: 'c', name: '快照 C', cloneRelationMode: 'snapshot',
    cloneSourceRevision: 'bundle-a', definitionRevision: 'bundle-c' }
  const imported = [follow, once, { ...follow, id: 'd', clonedFromSkillId: 'gone', definitionRevision: 'bundle-d' },
    { ...once, id: 'e', clonedFromSkillId: 'gone', definitionRevision: 'bundle-e' }, source]
  const result = await upload(imported)
  assert.equal(result.status, 200, result.body.message)
  assert.equal(result.body.data.skills.created, 5)
  const latest = await callController(getSkills, {})
  const docs = new Map(latest.body.data.map(skill => [skill.id, skill]))
  for (const expected of imported) {
    const actual = docs.get(expected.id)
    assert.equal(actual.definitionRevision, expected.definitionRevision)
    assert.equal(actual.creationSource, expected.creationSource)
    assert.equal(actual.cloneRelationMode, expected.cloneRelationMode)
    assert.equal(actual.clonedFromSkillId, expected.clonedFromSkillId ?? null)
    assert.equal(actual.cloneSourceRevision, expected.cloneSourceRevision ?? null)
  }
  assert.equal(docs.get('a').multiplierTalentLevelKey, null)
  const update = await upload([{ ...base, id: 'c', name: '只更新定义', baseMult: 275 }])
  assert.equal(update.status, 200, update.body.message)
  const restored = (await listSkills()).find(skill => skill.id === 'c')
  assert.equal(restored.name, '只更新定义')
  assert.equal(restored.baseMult, 275)
  assert.equal(restored.clonedFromSkillId, 'a')
  assert.equal(restored.cloneRelationMode, 'snapshot')
  assert.equal(restored.cloneSourceRevision, 'bundle-a')
})

test('K12 网页整批拒绝快照指向同批私有招式或其他克隆', async (t) => {
  const rows = memoryPool(t)
  const withSource = { ...base, id: 'source', creationSource: 'manual' }
  const follow = { ...base, id: 'bad', creationSource: 'clone', cloneRelationMode: 'follow',
    clonedFromSkillId: withSource.id }
  for (const invalid of [
    { ...withSource, ownerGroupId: 'private-group' },
    { ...withSource, creationSource: 'clone', cloneRelationMode: 'follow', clonedFromSkillId: 'other' },
  ]) {
    const rejected = await upload([{ ...base, id: 'valid' }, follow, invalid])
    assert.equal(rejected.status, 400)
    assert.match(rejected.body.message, /克隆来源/)
    assert.equal(rows.size, 0)
  }
})

test('K10 一次克隆的源改回原倍率时仍保留新的定义版本', async (t) => {
  memoryPool(t)
  const source = (await callSave({ ...base })).body.data
  const clone = (await callSave({ ...base, name: '一次克隆', creationSource: 'clone',
    cloneRelationMode: 'snapshot', clonedFromSkillId: source.id,
    cloneSourceRevision: source.definitionRevision })).body.data
  assert.equal(clone.cloneSourceRevision, source.definitionRevision)
  const unchanged = (await callSave(source)).body.data
  assert.equal(unchanged.definitionRevision, source.definitionRevision)
  const changed = (await callSave({ ...source, baseMult: 310 })).body.data
  assert.notEqual(changed.definitionRevision, source.definitionRevision)
  const restored = (await callSave({ ...changed, baseMult: 250 })).body.data
  assert.notEqual(restored.definitionRevision, source.definitionRevision)
  assert.notEqual(restored.definitionRevision, changed.definitionRevision)
  assert.equal((await listSkills()).find(item => item.id === clone.id).baseMult, 250)
})

test('K11 公共预设源已删除且副本仍存时，初始化不会重新创建该源', async (t) => {
  const removedId = 'sk-public-anomaly-fire'
  const orphan = { id: 'public-follow', cloned_from_skill_id: removedId, clone_relation_mode: 'follow' }
  const saved = { id: 'sk-public-anomaly-physical', cloned_from_skill_id: null }
  const seeded = []
  t.mock.method(pool, 'query', async (sql, args = []) => {
    const stmt = String(sql).trim()
    if (/^SELECT/i.test(stmt)) return [[orphan, saved]]
    if (/^INSERT INTO calculator_skills/i.test(stmt)) seeded.push(args[0])
    return [{ affectedRows: 0 }]
  })
  const { ensureSkillLibrarySchema } = await import('../src/services/skillLibraryService.js?test-public-orphan')
  await ensureSkillLibrarySchema()
  assert.ok(seeded.includes('sk-public-anomaly-ice'))
  assert.ok(!seeded.includes(removedId), '无源副本在服务重新初始化后仍应缺源')
  assert.ok(!seeded.includes(saved.id), '已有定义不应被初始化重新覆盖')
})
