import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { listSkills } from '../src/services/skillLibraryService.js'

test('读取招式列表只执行 SELECT，不建表、不迁移公共数据', async (t) => {
  const statements = []
  t.mock.method(pool, 'query', async (sql) => {
    statements.push(String(sql))
    if (!/^\s*SELECT\s/.test(String(sql))) {
      throw new Error(`读取路径不应写入或迁移：${String(sql).slice(0, 80)}`)
    }
    return [[{
      id: 'skill-1',
      agent_id: 'agent-1',
      name: '测试招式',
      damage_type: 'direct',
      skill_types: '[]',
      buff_anchor_id: null,
      base_mult: 100,
      base_mult_factor: 100,
      settlement_mult: 0,
      mult_source: null,
      element: '',
      owner_group_id: null,
      note: '',
    }]]
  })

  const skills = await listSkills()
  assert.equal(skills.length, 1)
  assert.equal(skills[0].id, 'skill-1')
  assert.equal(statements.length, 1)
})
