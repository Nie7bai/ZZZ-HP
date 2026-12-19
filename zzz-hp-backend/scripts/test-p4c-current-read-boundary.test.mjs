import assert from 'node:assert/strict'
import test from 'node:test'
import pool from '../src/config/db.js'
import { getSkills } from '../src/controllers/calculatorBuffController.js'
import { importCalculatorBuffSnapshot } from '../src/services/calculatorBuffSnapshotService.js'
import {
  SkillLibraryMigrationRequiredError,
  listSkills,
} from '../src/services/skillLibraryService.js'
import {
  findIncompatibleSkillMultiplierFields,
  normalizeSkillMultiplierDefinition,
  resolveSkillMultiplierDefinition,
  resolveSkillMultiplierSettings,
} from '../src/shared/skillDefinition.js'
import { resolveSkillConversion } from './skill-multiplier-offline-conversion.mjs'

function currentRow(overrides = {}) {
  return {
    id: 'sk-current-fixed',
    agent_id: 'agent-1',
    name: '现行固定招式',
    damage_type: 'normal',
    skill_types: '["basic"]',
    base_mult: 250,
    settlement_mult: 0,
    multiplier_mode: 'fixed',
    multiplier_talent_level_key: null,
    multiplier_correction_percent: 25,
    is_polar_disorder: 0,
    clone_relation_mode: 'none',
    ...overrides,
  }
}

function withRows(t, rows) {
  const original = pool.query
  pool.query = async (sql, params = []) => {
    const statement = String(sql).replaceAll(String.fromCharCode(96), '').trim()
    if (/^(?:CREATE|ALTER) TABLE /i.test(statement)) return [{ affectedRows: 0 }]
    if (/^SELECT .* FROM calculator_skills WHERE id = \?/i.test(statement)) {
      return [rows.filter((row) => row.id === params[0]).map((row) => ({ ...row }))]
    }
    if (/^SELECT .* FROM calculator_skills/i.test(statement)) {
      return [rows.map((row) => ({ ...row }))]
    }
    if (/^SELECT /i.test(statement)) return [[]]
    throw new Error('隔离夹具未覆盖的 SQL: ' + statement)
  }
  t.after(() => { pool.query = original })
}

test('P4c 日常读取不再按 multSource 推断成长', () => {
  const legacyShaped = {
    multSource: 'nanoka',
    damageType: 'direct',
    skillTypes: ['basic'],
    damagePercentage: 3120,
    damagePercentageGrowth: 1000,
    baseMult: 250,
  }
  assert.deepEqual(resolveSkillMultiplierSettings(legacyShaped), {
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: null,
  })
  const preview = resolveSkillMultiplierDefinition({})
  assert.equal(preview.multiplierMode, 'fixed')
  assert.equal(preview.baseMult, 0)
  assert.equal(preview.multiplierCorrectionPercent, 100)
  assert.equal(preview.isPolarDisorder, false)
})

test('P4c 退役键显式 null 仍算旧字段', () => {
  assert.deepEqual(findIncompatibleSkillMultiplierFields({ baseMultFactor: null }), ['baseMultFactor'])
  assert.deepEqual(
    findIncompatibleSkillMultiplierFields({ intrinsicMultipliers: { directDmgMult: null } }),
    ['intrinsicMultipliers.directDmgMult'],
  )
})

test('P4c 物理旧行在 listSkills 给出稳定迁移错误', async (t) => {
  withRows(t, [currentRow({ id: 'sk-legacy', multiplier_mode: null, base_mult: 800 })])
  await assert.rejects(listSkills, (error) => {
    assert.ok(error instanceof SkillLibraryMigrationRequiredError)
    assert.equal(error.code, 'SKILL_MIGRATION_REQUIRED')
    assert.match(error.message, /一次性迁移/)
    assert.match(error.message, /sk-legacy/)
    return true
  })
})

test('P4c 仍带旧下方 base_mult_factor 的行不被当作有效文档', async (t) => {
  withRows(t, [currentRow({ id: 'sk-lower', base_mult_factor: 80 })])
  await assert.rejects(listSkills, SkillLibraryMigrationRequiredError)
})

test('P4c 现行行正常读取并使用现行字段', async (t) => {
  withRows(t, [currentRow()])
  const [skill] = await listSkills()
  assert.equal(skill.id, 'sk-current-fixed')
  assert.equal(skill.multiplierMode, 'fixed')
  assert.equal(skill.baseMult, 250)
  assert.equal(skill.multiplierCorrectionPercent, 25)
  assert.equal(skill.isPolarDisorder, false)
  assert.equal(skill.multiplierTalentLevelKey, null)
})

test('P4c 旧个人存储显式 fixed 且 baseMult 为 0 按事件回落', () => {
  const legacy = {
    id: 'sk-legacy-zero',
    damageType: 'direct',
    skillTypes: ['basic'],
    multiplierMode: 'fixed',
    baseMult: 0,
    multiplierTalentLevelKey: 'basic',
  }
  const converted = resolveSkillConversion(legacy)
  assert.equal(converted.status, 'accepted')
  assert.equal(converted.multiplierMode, 'event')
  assert.equal(converted.skill.baseMult, 0)
  assert.equal(converted.skill.multiplierTalentLevelKey, null)
})

test('P4c 现行固定 0 仍是固定模式，离线转换保留实值', () => {
  const normalized = normalizeSkillMultiplierDefinition({
    multiplierMode: 'fixed',
    baseMult: 0,
  })
  assert.equal(normalized.multiplierMode, 'fixed')
  assert.equal(normalized.baseMult, 0)
  const current = {
    id: 'sk-current-zero',
    damageType: 'direct',
    multiplierMode: 'fixed',
    baseMult: 0,
    multiplierCorrectionPercent: 100,
    isPolarDisorder: false,
  }
  const converted = resolveSkillConversion(current)
  assert.equal(converted.status, 'accepted')
  assert.equal(converted.skill.multiplierMode, 'fixed')
  assert.equal(converted.skill.baseMult, 0)
})

test('P4c 修正或极性仍为 SQL NULL 的现行模式行待迁移，合法 100/0 不误伤', async (t) => {
  withRows(t, [currentRow({ id: 'sk-null-correction', multiplier_correction_percent: null })])
  await assert.rejects(listSkills, SkillLibraryMigrationRequiredError)
  withRows(t, [currentRow({ id: 'sk-null-polar', is_polar_disorder: null })])
  await assert.rejects(listSkills, SkillLibraryMigrationRequiredError)
  withRows(t, [currentRow({ id: 'sk-legal-100-0', multiplier_correction_percent: 100, is_polar_disorder: 0 })])
  const [legal] = await listSkills()
  assert.equal(legal.id, 'sk-legal-100-0')
  assert.equal(legal.multiplierCorrectionPercent, 100)
  assert.equal(legal.isPolarDisorder, false)
})

function fakeResponse() {
  const state = {}
  return {
    state,
    status(code) { state.statusCode = code; return this },
    json(body) { state.body = body; return this },
  }
}

test('P4c 控制器把未切换旧库统一成 503 稳定码（data.code 与 data.error 一致）', async (t) => {
  withRows(t, [currentRow({ id: 'sk-legacy-controller', multiplier_mode: null })])
  const res = fakeResponse()
  await getSkills({}, res)
  assert.equal(res.state.statusCode, 503)
  assert.equal(res.state.body.code, 503)
  assert.equal(res.state.body.data.code, 'SKILL_MIGRATION_REQUIRED')
  assert.equal(res.state.body.data.error, 'SKILL_MIGRATION_REQUIRED')
  assert.match(res.state.body.message, /一次性迁移/)
})

test('P4c 完整快照普通导入读出旧行后、任何写入前拒绝', async (t) => {
  const writes = []
  let readExistingSkills = false
  const legacyRow = currentRow({ id: 'sk-stale-snapshot', multiplier_correction_percent: null })
  const connection = {
    query: async (sql) => {
      const statement = String(sql).replaceAll(String.fromCharCode(96), '').trim()
      if (/^SELECT .* FROM calculator_skills/i.test(statement)) {
        readExistingSkills = true
        return [[{ ...legacyRow }]]
      }
      writes.push(statement)
      throw new Error('预检失败后不应写入：' + statement)
    },
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
  }
  t.mock.method(pool, 'query', async (sql) => {
    const statement = String(sql).replaceAll(String.fromCharCode(96), '').trim()
    if (/^(CREATE|ALTER) TABLE /i.test(statement)) return [{ affectedRows: 0 }]
    return [[]]
  })
  t.mock.method(pool, 'getConnection', async () => connection)
  const doc = {
    id: 'sk-current-snapshot-doc', agentId: 'agent-1', source: 'preset',
    name: '新快照招式', damageType: 'normal', skillTypes: ['basic'],
    baseMult: 250, settlementMult: 0, element: '', ownerGroupId: null, note: '',
    multSource: null, multiplierMode: 'fixed', multiplierTalentLevelKey: null,
    multiplierCorrectionPercent: 100, isPolarDisorder: false,
    creationSource: 'manual', cloneRelationMode: 'none',
  }
  await assert.rejects(
    () => importCalculatorBuffSnapshot({ skills: [doc] }),
    SkillLibraryMigrationRequiredError,
  )
  assert.ok(readExistingSkills, '合法新快照必须进入旧行预检')
  assert.deepEqual(writes, [])
})
