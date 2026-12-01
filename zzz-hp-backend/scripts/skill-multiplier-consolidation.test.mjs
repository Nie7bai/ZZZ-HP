import assert from 'node:assert/strict'
import test from 'node:test'
import pool from '../src/config/db.js'
import { saveSkill } from '../src/controllers/calculatorBuffController.js'
import { importCalculatorBuffSnapshot } from '../src/services/calculatorBuffSnapshotService.js'
import {
  listSkills,
} from '../src/services/skillLibraryService.js'
import {
  SkillMultiplierValidationError,
  computeSkillGrowthBaseMultPercent,
  findIncompatibleSkillMultiplierFields,
  inheritSkillDefinition,
  normalizeSkillIntrinsicMultipliers,
  normalizeSkillMultiplierDefinition,
  resolveSkillMultiplierDefinition,
  resolveSkillMultiplierSettings,
} from '../src/shared/skillDefinition.js'
import { planAgentSkillImport } from '../src/services/nanoka/nanokaSkillMapper.js'

function assertInvalidMultiplierDefinition(run, field, pattern) {
  assert.throws(run, (error) => {
    assert.ok(error instanceof SkillMultiplierValidationError)
    assert.equal(error.field, field)
    assert.match(error.message, pattern)
    return true
  })
}

test('P1 固定模式规范化为有限非零倍率并忽略等级键', () => {
  const definition = normalizeSkillMultiplierDefinition({
    damageType: 'direct',
    multiplierMode: 'fixed',
    baseMult: 250,
    multiplierTalentLevelKey: 'basic',
    damagePercentage: 20000,
    damagePercentageGrowth: 1000,
  })
  assert.deepEqual(definition, {
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: null,
    baseMult: 250,
    multiplierCorrectionPercent: 100,
    isPolarDisorder: false,
  })
  assert.equal(Object.hasOwn(definition, 'damagePercentage'), false)
  assert.equal(Object.hasOwn(definition, 'damagePercentageGrowth'), false)
  assert.deepEqual(resolveSkillMultiplierSettings({ multiplierMode: 'fixed' }), {
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: null,
  })
})

test('P1 事件模式倍率归零并清除等级键', () => {
  const definition = normalizeSkillMultiplierDefinition({
    damageType: 'disorder',
    multiplierMode: 'event',
    baseMult: 0,
    multiplierTalentLevelKey: 'basic',
    multiplierCorrectionPercent: 25,
    isPolarDisorder: true,
  })
  assert.deepEqual(definition, {
    multiplierMode: 'event',
    multiplierTalentLevelKey: null,
    baseMult: 0,
    multiplierCorrectionPercent: 25,
    isPolarDisorder: true,
  })
  assert.deepEqual(
    resolveSkillMultiplierSettings({
      multiplierMode: 'event',
      multiplierTalentLevelKey: 'basic',
    }),
    { multiplierMode: 'event', multiplierTalentLevelKey: null },
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      damageType: 'disorder',
      multiplierMode: 'event',
      baseMult: 250,
    }),
    'baseMult',
    /事件模式/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      damageType: 'disorder',
      multiplierMode: 'event',
      baseMult: Number.POSITIVE_INFINITY,
    }),
    'baseMult',
    /事件模式/,
  )
})

test('P1 成长模式校验等级键与成长参数并保留参考倍率', () => {
  const definition = normalizeSkillMultiplierDefinition({
    damageType: 'disorder',
    multiplierMode: 'growth',
    baseMult: 310,
    multiplierTalentLevelKey: 'special',
    damagePercentage: 20000,
    damagePercentageGrowth: 1000,
    multiplierCorrectionPercent: 25,
    isPolarDisorder: true,
  })
  assert.deepEqual(definition, {
    multiplierMode: 'growth',
    multiplierTalentLevelKey: 'special',
    baseMult: 310,
    damagePercentage: 20000,
    damagePercentageGrowth: 1000,
    multiplierCorrectionPercent: 25,
    isPolarDisorder: true,
  })
  assert.equal(
    computeSkillGrowthBaseMultPercent(
      definition.damagePercentage,
      definition.damagePercentageGrowth,
      12,
    ),
    310,
  )
})

test('P1 倍率修正接受 1、3、15、25 并保持原值', () => {
  for (const value of [1, 3, 15, 25]) {
    assert.equal(
      normalizeSkillMultiplierDefinition({
        multiplierMode: 'fixed',
        baseMult: 100,
        multiplierCorrectionPercent: value,
      }).multiplierCorrectionPercent,
      value,
    )
  }
})
test('P1 显式非法模式、成长参数、修正与极性拒绝写入', () => {
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({ multiplierMode: 'bogus', baseMult: 100 }),
    'multiplierMode',
    /倍率模式无效/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({ baseMult: 100 }),
    'multiplierMode',
    /有效的倍率模式/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({ multiplierMode: null, baseMult: 100 }),
    'multiplierMode',
    /倍率模式无效/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({ multiplierMode: 'fixed', baseMult: 0 }),
    'baseMult',
    /按事件计算/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({ multiplierMode: 'fixed' }),
    'baseMult',
    /非零/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({ multiplierMode: 'fixed', baseMult: Number.NaN }),
    'baseMult',
    /非零/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      damageType: 'attributeAnomaly',
      multiplierMode: 'growth',
      baseMult: 100,
      multiplierTalentLevelKey: 'basic',
      damagePercentage: 20000,
      damagePercentageGrowth: 1000,
    }),
    'multiplierMode',
    /不支持/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      damageType: 'disorder',
      multiplierMode: 'growth',
      baseMult: 100,
      multiplierTalentLevelKey: 'invalid',
      damagePercentage: 20000,
      damagePercentageGrowth: 1000,
    }),
    'multiplierTalentLevelKey',
    /等级类别/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      damageType: 'disorder',
      multiplierMode: 'growth',
      baseMult: 100,
      multiplierTalentLevelKey: 'basic',
      damagePercentageGrowth: 1000,
    }),
    'damagePercentage',
    /一级倍率/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      damageType: 'disorder',
      multiplierMode: 'growth',
      baseMult: 100,
      multiplierTalentLevelKey: 'basic',
      damagePercentage: 20000,
    }),
    'damagePercentageGrowth',
    /每级成长/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      damageType: 'disorder',
      multiplierMode: 'growth',
      baseMult: 100,
      multiplierTalentLevelKey: 'basic',
      damagePercentage: 20000,
      damagePercentageGrowth: Number.POSITIVE_INFINITY,
    }),
    'damagePercentageGrowth',
    /每级成长/,
  )
  for (const value of [0, -1, Number.NaN, 'abc']) {
    assertInvalidMultiplierDefinition(
      () => normalizeSkillMultiplierDefinition({
        multiplierMode: 'fixed',
        baseMult: 100,
        multiplierCorrectionPercent: value,
      }),
      'multiplierCorrectionPercent',
      /有限正数/,
    )
  }
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      multiplierMode: 'fixed',
      baseMult: 100,
      isPolarDisorder: 'true',
    }),
    'isPolarDisorder',
    /布尔值/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({
      damageType: 'direct',
      multiplierMode: 'fixed',
      baseMult: 100,
      isPolarDisorder: true,
    }),
    'isPolarDisorder',
    /仅紊乱/,
  )
})
test('P1 局部保存沿用已存值并按 null 或空串重置修正', () => {
  const previous = normalizeSkillMultiplierDefinition({
    damageType: 'disorder',
    multiplierMode: 'fixed',
    baseMult: 800,
    multiplierCorrectionPercent: 25,
    isPolarDisorder: true,
  })
  assert.deepEqual(
    normalizeSkillMultiplierDefinition({ baseMult: 900 }, { previous, damageType: 'disorder' }),
    {
      multiplierMode: 'fixed',
      multiplierTalentLevelKey: null,
      baseMult: 900,
      multiplierCorrectionPercent: 25,
      isPolarDisorder: true,
    },
  )
  assert.equal(
    normalizeSkillMultiplierDefinition(
      { multiplierCorrectionPercent: null },
      { previous, damageType: 'disorder' },
    ).multiplierCorrectionPercent,
    100,
  )
  assert.equal(
    normalizeSkillMultiplierDefinition(
      { multiplierCorrectionPercent: '   ' },
      { previous, damageType: 'disorder' },
    ).multiplierCorrectionPercent,
    100,
  )
  assert.deepEqual(
    normalizeSkillMultiplierDefinition(
      { multiplierMode: 'event' },
      { previous, damageType: 'disorder' },
    ),
    {
      multiplierMode: 'event',
      multiplierTalentLevelKey: null,
      baseMult: 0,
      multiplierCorrectionPercent: 25,
      isPolarDisorder: true,
    },
  )
  const growth = normalizeSkillMultiplierDefinition(
    {
      multiplierMode: 'growth',
      multiplierTalentLevelKey: 'basic',
      damagePercentage: 20000,
      damagePercentageGrowth: 1000,
    },
    { previous, damageType: 'disorder' },
  )
  assert.equal(growth.multiplierMode, 'growth')
  assert.equal(growth.baseMult, 800)
  assert.equal(growth.damagePercentage, 20000)
  assert.equal(growth.damagePercentageGrowth, 1000)

  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition(
      { multiplierMode: null },
      { previous, damageType: 'disorder' },
    ),
    'multiplierMode',
    /倍率模式无效/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition(
      { multiplierMode: '' },
      { previous, damageType: 'disorder' },
    ),
    'multiplierMode',
    /倍率模式无效/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition(
      { multiplierMode: 'other' },
      { previous, damageType: 'disorder' },
    ),
    'multiplierMode',
    /倍率模式无效/,
  )

  const eventPrevious = normalizeSkillMultiplierDefinition({
    damageType: 'disorder',
    multiplierMode: 'event',
  })
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition(
      { multiplierMode: 'fixed' },
      { previous: eventPrevious, damageType: 'disorder' },
    ),
    'baseMult',
    /按事件计算/,
  )
})

test('P1 倍率读值应用现行默认，Nanoka 标签不推断成长', () => {
  assert.deepEqual(
    resolveSkillMultiplierDefinition({
      multiplierMode: 'fixed',
      baseMult: 250,
      baseMultFactor: 3,
    }),
    {
      multiplierMode: 'fixed',
      multiplierTalentLevelKey: null,
      baseMult: 250,
      multiplierCorrectionPercent: 100,
      isPolarDisorder: false,
    },
  )
  assert.equal(
    resolveSkillMultiplierDefinition({ multiplierMode: 'event', baseMult: 250 }).baseMult,
    0,
  )
  assert.deepEqual(
    resolveSkillMultiplierDefinition({
      multSource: 'nanoka',
      damageType: 'direct',
      skillTypes: ['basic'],
      baseMult: 310,
      damagePercentage: 20000,
      damagePercentageGrowth: 1000,
    }),
    {
      multiplierMode: 'fixed',
      multiplierTalentLevelKey: null,
      baseMult: 310,
      multiplierCorrectionPercent: 100,
      isPolarDisorder: false,
    },
  )
  const invalidStored = resolveSkillMultiplierDefinition({
    damageType: 'direct',
    multiplierMode: 'fixed',
    baseMult: 120,
    multiplierCorrectionPercent: 0,
    isPolarDisorder: true,
  })
  assert.equal(invalidStored.multiplierCorrectionPercent, 100)
  assert.equal(invalidStored.isPolarDisorder, false)
  assert.equal(
    resolveSkillMultiplierDefinition({
      damageType: 'direct',
      multiplierMode: 'growth',
      baseMult: 120,
      multiplierTalentLevelKey: 'invalid',
      damagePercentage: 20000,
      damagePercentageGrowth: 1000,
    }).multiplierMode,
    'fixed',
  )
  assert.deepEqual(
    normalizeSkillIntrinsicMultipliers({
      directDmgMult: 140,
      settlementDmgMult: 0,
      disorderMultFactor: 15,
    }),
    { settlementDmgMult: 0 },
  )
  assert.equal(normalizeSkillIntrinsicMultipliers(null), undefined)
})
test('P1 新旧非决算字段混用报告不兼容字段', () => {
  const mixed = {
    multiplierMode: 'fixed',
    baseMult: 250,
    baseMultFactor: 100,
    intrinsicMultipliers: {
      settlementDmgMult: 0,
      directDmgMult: 140,
      disorderMultFactor: 15,
    },
  }
  assert.deepEqual(findIncompatibleSkillMultiplierFields(mixed), [
    'baseMultFactor',
    'intrinsicMultipliers.directDmgMult',
    'intrinsicMultipliers.disorderMultFactor',
  ])
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition(mixed),
    'baseMultFactor',
    /新旧倍率字段不兼容/,
  )
  assert.deepEqual(
    findIncompatibleSkillMultiplierFields({
      multiplierMode: 'fixed',
      baseMult: 250,
      intrinsicMultipliers: { settlementDmgMult: 0 },
    }),
    [],
  )
  assert.deepEqual(
    findIncompatibleSkillMultiplierFields({
      baseMultFactor: 100,
      intrinsicMultipliers: { directDmgMult: 140 },
    }),
    ['baseMultFactor', 'intrinsicMultipliers.directDmgMult'],
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition({ baseMultFactor: 100 }),
    'baseMultFactor',
    /新旧倍率字段不兼容/,
  )
  assertInvalidMultiplierDefinition(
    () => normalizeSkillMultiplierDefinition(
      { intrinsicMultipliers: { directDmgMult: 140 } },
      { previous: { damageType: 'disorder', multiplierMode: 'fixed', baseMult: 250 } },
    ),
    'intrinsicMultipliers.directDmgMult',
    /新旧倍率字段不兼容/,
  )
  assert.equal(
    normalizeSkillMultiplierDefinition({
      damageType: 'disorder',
      multiplierMode: 'fixed',
      baseMult: 250,
      intrinsicMultipliers: { settlementDmgMult: 0 },
    }).baseMult,
    250,
  )
})

test('P1 持续跟随继承模式、倍率、修正、极性与决算状态并保留副本身份', () => {
  const source = {
    id: 'source-id',
    name: '源招式',
    agentId: 'agent-a',
    damageType: 'disorder',
    skillTypes: ['basic'],
    element: 'ether',
    baseMult: 800,
    baseMultFactor: 100,
    settlementMult: 50,
    note: '源备注',
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: 'basic',
    multiplierCorrectionPercent: 25,
    isPolarDisorder: true,
    intrinsicMultipliers: {
      settlementDmgMult: 12.5,
      directDmgMult: 140,
      disorderMultFactor: 15,
    },
  }
  const clone = {
    id: 'clone-id',
    name: '副本',
    source: 'preset',
    creationSource: 'clone',
    clonedFromSkillId: 'source-id',
    cloneRelationMode: 'follow',
    cloneSourceRevision: 'revision-1',
    baseMultFactor: 100,
    multiplierMode: 'growth',
    multiplierTalentLevelKey: 'basic',
    damagePercentage: 10000,
    damagePercentageGrowth: 100,
    intrinsicMultipliers: { settlementDmgMult: 0, directDmgMult: 200 },
  }
  const result = inheritSkillDefinition(source, clone)
  assert.equal(result.id, 'clone-id')
  assert.equal(result.name, '副本')
  assert.equal(result.source, 'preset')
  assert.equal(result.creationSource, 'clone')
  assert.equal(result.clonedFromSkillId, 'source-id')
  assert.equal(result.cloneRelationMode, 'follow')
  assert.equal(result.cloneSourceRevision, 'revision-1')
  assert.equal(result.agentId, 'agent-a')
  assert.equal(result.damageType, 'disorder')
  assert.deepEqual(result.skillTypes, ['basic'])
  assert.equal(result.element, 'ether')
  assert.equal(result.baseMult, 800)
  assert.equal(result.multiplierMode, 'fixed')
  assert.equal(result.multiplierTalentLevelKey, null)
  assert.equal(result.multiplierCorrectionPercent, 25)
  assert.equal(result.isPolarDisorder, true)
  assert.equal(result.settlementMult, 50)
  assert.equal(result.note, '源备注')
  assert.deepEqual(result.intrinsicMultipliers, { settlementDmgMult: 12.5 })
  assert.equal(Object.hasOwn(result, 'baseMultFactor'), false)
  assert.equal(Object.hasOwn(result, 'damagePercentage'), false)
  assert.equal(Object.hasOwn(result, 'damagePercentageGrowth'), false)

  result.intrinsicMultipliers.settlementDmgMult = 1
  assert.equal(source.intrinsicMultipliers.settlementDmgMult, 12.5)
})

test('P1 持续跟随随源切换成长与事件模式并清除失效字段', () => {
  const source = {
    id: 'source-id',
    name: '源招式',
    agentId: 'agent-a',
    damageType: 'disorder',
    skillTypes: ['basic'],
    baseMult: 800,
    multiplierMode: 'fixed',
    multiplierCorrectionPercent: 25,
    isPolarDisorder: true,
    intrinsicMultipliers: { settlementDmgMult: 12.5 },
  }
  const clone = {
    id: 'clone-id',
    name: '副本',
    source: 'preset',
    creationSource: 'clone',
    clonedFromSkillId: 'source-id',
    cloneRelationMode: 'follow',
    baseMult: 800,
    multiplierMode: 'fixed',
  }
  const growth = inheritSkillDefinition(
    {
      ...source,
      multiplierMode: 'growth',
      multiplierTalentLevelKey: 'special',
      baseMult: 310,
      damagePercentage: 20000,
      damagePercentageGrowth: 1000,
    },
    clone,
  )
  assert.equal(growth.multiplierMode, 'growth')
  assert.equal(growth.multiplierTalentLevelKey, 'special')
  assert.equal(growth.baseMult, 310)
  assert.equal(growth.damagePercentage, 20000)
  assert.equal(growth.damagePercentageGrowth, 1000)
  assert.equal(growth.multiplierCorrectionPercent, 25)
  assert.equal(growth.isPolarDisorder, true)

  const event = inheritSkillDefinition(
    { ...source, multiplierMode: 'event', baseMult: 800 },
    clone,
  )
  assert.equal(event.multiplierMode, 'event')
  assert.equal(event.multiplierTalentLevelKey, null)
  assert.equal(event.baseMult, 0)
  assert.equal(Object.hasOwn(event, 'damagePercentage'), false)
  assert.equal(Object.hasOwn(event, 'damagePercentageGrowth'), false)

  const sourceWithoutIntrinsic = { ...source }
  delete sourceWithoutIntrinsic.intrinsicMultipliers
  const disabled = inheritSkillDefinition(sourceWithoutIntrinsic, clone)
  assert.equal(Object.hasOwn(disabled, 'intrinsicMultipliers'), false)
})
test('K7 管理侧已有固定招式填零时报告错误且不写入', async (t) => {
  const row = {
    id: 'sk-multiplier-consolidation',
    agent_id: 'hugo',
    name: '固定倍率 250%',
    damage_type: 'direct',
    skill_types: '["basic"]',
    base_mult: 250,
    base_mult_factor: 100,
    settlement_mult: 0,
    multiplier_mode: 'fixed',
    multiplier_correction_percent: 100,
    is_polar_disorder: 0,
    creation_source: 'manual',
    clone_relation_mode: 'none',
  }
  const writes = []
  const query = async (sql, params = []) => {
    const statement = String(sql).replaceAll(String.fromCharCode(96), '').trim().replace(/\s+/g, ' ')
    if (/^(?:CREATE|ALTER) TABLE /i.test(statement)) return [{ affectedRows: 0 }]
    if (/^SELECT .* FROM calculator_skills WHERE id IN /i.test(statement)) {
      return [params.map(id => ({ id }))]
    }
    if (/^DELETE FROM calculator_skills WHERE id IN/i.test(statement)) return [{ affectedRows: 0 }]
    if (/^SELECT .* FROM calculator_skills WHERE id = \?/i.test(statement)) {
      assert.equal(params[0], row.id)
      return [[row]]
    }
    if (/^INSERT INTO calculator_skills /i.test(statement)) {
      writes.push(params)
      return [{ affectedRows: 1 }]
    }
    if (/^UPDATE calculator_skills SET definition_revision = /i.test(statement)) return [{ affectedRows: 0 }]
    throw new Error('隔离招式夹具意外 SQL ' + statement)
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'execute', query)
  t.mock.method(pool, 'getConnection', async () => ({
    query, execute: query, beginTransaction: async () => {}, commit: async () => {},
    rollback: async () => {}, release() {},
  }))
  const requests = [
    { id: row.id, name: '草稿试填倍率', multiplierMode: 'fixed', baseMult: 0 },
    { id: row.id, name: '草稿试填倍率', baseMult: 0 },
  ]
  for (const body of requests) {
    const params = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this },
      json(payload) { this.body = payload; return this },
    }
    await saveSkill({ body }, params)
    assert.equal(params.statusCode, 400, JSON.stringify(params.body))
    assert.match(params.body.message, /按事件计算/)
  }
  assert.equal(writes.length, 0)
})
function memorySkillPool(t, records = [], options = {}) {
  const rows = new Map(records.map((row) => [row.id, { ...row }]))
  const query = async (sql, params = []) => {
    const statement = String(sql)
      .replaceAll(String.fromCharCode(96), '')
      .trim()
      .replace(/\s+/g, ' ')
    if (/^(?:CREATE|ALTER) TABLE /i.test(statement)) return [{ affectedRows: 0 }]
    if (/^DELETE FROM calculator_skills WHERE id IN/i.test(statement)) return [{ affectedRows: 0 }]
    if (/^SELECT .* FROM character(?: |$)/i.test(statement)) {
      return [[...(options.agents ?? []).map((agent) => ({ ...agent }))]]
    }
    if (/^SELECT .* FROM calculator_skills WHERE id = \?/i.test(statement)) {
      return [[...(rows.has(params[0]) ? [{ ...rows.get(params[0]) }] : [])]]
    }
    if (/^SELECT .* FROM calculator_skills(?: |$)/i.test(statement)) {
      return [[...rows.values()].map((row) => ({ ...row }))]
    }
    if (/^SELECT /i.test(statement)) return [[]]
    if (/^INSERT INTO calculator_skills .* ON DUPLICATE KEY UPDATE id = id$/i.test(statement)
      && String(params[0]).startsWith('sk-public-anomaly-')) {
      return [{ affectedRows: 1 }]
    }
    const insert = /^INSERT INTO calculator_skills \(([^)]+)\) VALUES \(([^)]+)\)/i.exec(statement)
    if (insert) {
      const names = insert[1].split(',').map((field) => field.trim())
      let index = 0
      const values = insert[2].split(',').map((token) => {
        const value = token.trim()
        if (value === '?') return params[index++]
        if (value.toUpperCase() === 'NULL') return null
        if (/^-?\d+$/.test(value)) return Number(value)
        throw new Error('隔离快照夹具不支持的 INSERT 值 ' + value)
      })
      const row = Object.fromEntries(names.map((name, position) => [name, values[position]]))
      rows.set(row.id, { ...rows.get(row.id), ...row })
      return [{ affectedRows: 1 }]
    }
    if (/^UPDATE calculator_skills SET base_mult = \?/i.test(statement)) {
      const [baseMult, damagePercentage, damagePercentageGrowth, multiplierMode,
        multiplierTalentLevelKey, definitionRevision] = params
      const row = rows.get(params[params.length - 1])
      if (row) {
        Object.assign(row, {
          base_mult: baseMult,
          damage_percentage: damagePercentage,
          damage_percentage_growth: damagePercentageGrowth,
          multiplier_mode: multiplierMode,
          multiplier_talent_level_key: multiplierTalentLevelKey,
          definition_revision: definitionRevision,
        })
      }
      return [{ affectedRows: 1 }]
    }
    if (/^UPDATE calculator_skills SET definition_revision = CONCAT\(/i.test(statement)) {
      return [{ affectedRows: 0 }]
    }
    throw new Error('隔离快照夹具意外 SQL ' + statement)
  }
  const connection = {
    query,
    execute: query,
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'execute', query)
  t.mock.method(pool, 'getConnection', async () => connection)
  return { rows, connection }
}

test('K7 保存与网页快照对同批非法倍率字段给出同一拒绝口径', async (t) => {
  const stored = {
    id: 'k7-invalid-request', name: '已保存直伤', damage_type: 'direct',
    base_mult: 250, multiplier_mode: 'fixed', multiplier_correction_percent: 100,
    is_polar_disorder: 0, clone_relation_mode: 'none',
  }
  const { rows } = memorySkillPool(t, [stored])
  const current = {
    id: stored.id, name: stored.name, damageType: 'direct', baseMult: 250,
    multiplierMode: 'fixed', multiplierCorrectionPercent: 100, isPolarDisorder: false,
  }
  const cases = [
    [{ multiplierMode: 'other' }, 'multiplierMode', /倍率模式/],
    [{ baseMult: 0 }, 'baseMult', /按事件计算/],
    [{ multiplierMode: 'event' }, 'baseMult', /事件模式/],
    [{ multiplierMode: 'growth', damagePercentage: 20000, damagePercentageGrowth: 1000 },
      'multiplierTalentLevelKey', /等级类别/],
    [{ multiplierCorrectionPercent: 0 }, 'multiplierCorrectionPercent', /有限正数/],
    [{ multiplierCorrectionPercent: -1 }, 'multiplierCorrectionPercent', /有限正数/],
    [JSON.parse('{"multiplierCorrectionPercent":1e999}'), 'multiplierCorrectionPercent', /有限正数/],
    [{ isPolarDisorder: true }, 'isPolarDisorder', /紊乱/],
    [{ isPolarDisorder: 'true' }, 'isPolarDisorder', /布尔值/],
    [{ baseMultFactor: 100 }, 'baseMultFactor', /baseMultFactor/],
  ]
  for (const [changes, field, message] of cases) {
    const body = { ...current, ...changes }
    const response = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this },
      json(payload) { this.body = payload; return this },
    }
    await saveSkill({ body }, response)
    assert.equal(response.statusCode, 400, field)
    assert.match(response.body.message, message, field)
    await assert.rejects(
      importCalculatorBuffSnapshot({ skills: [{ ...current, id: 'k7-valid-first' }, body] }),
      error => error instanceof SkillMultiplierValidationError
        && error.field === field && message.test(error.message),
      field,
    )
    assert.deepEqual([...rows], [[stored.id, stored]], field)
  }
})

test('K7 完整快照覆盖已有普通招式时省略修正与决算取新定义缺省', async (t) => {
  const row = {
    id: 'sk-snapshot-boundary',
    agent_id: 'hugo',
    name: '快照固定招式',
    damage_type: 'direct',
    skill_types: '["basic"]',
    base_mult: 250,
    settlement_mult: 0,
    sort_order: 0,
    element: '',
    owner_group_id: null,
    note: '',
    mult_source: null,
    damage_percentage: null,
    damage_percentage_growth: null,
    radiance_talent_key: null,
    intrinsic_multipliers: '{"settlementDmgMult":5}',
    creation_source: 'manual',
    cloned_from_skill_id: null,
    multiplier_mode: 'fixed',
    multiplier_talent_level_key: null,
    multiplier_correction_percent: 25,
    is_polar_disorder: 0,
    clone_relation_mode: 'none',
    definition_revision: 'skrev-original',
    clone_source_revision: null,
  }
  const { rows } = memorySkillPool(t, [row])
  const summary = await importCalculatorBuffSnapshot({ skills: [{
    id: row.id,
    agentId: 'hugo',
    name: '快照固定招式',
    source: 'preset',
    damageType: 'direct',
    skillTypes: ['basic'],
    baseMult: 250,
    settlementMult: 0,
    element: '',
    ownerGroupId: null,
    note: '',
    multSource: null,
    multiplierMode: 'fixed',
    creationSource: 'manual',
    cloneRelationMode: 'none',
  }] })
  assert.deepEqual(summary.skills, { created: 0, updated: 1, skipped: 0, errors: [] })
  assert.equal(rows.get(row.id).multiplier_correction_percent, 100)
  assert.equal(rows.get(row.id).intrinsic_multipliers, null)

  const listed = (await listSkills()).find((skill) => skill.id === row.id)
  assert.equal(listed.multiplierCorrectionPercent, 100)
  assert.equal(Object.hasOwn(listed, 'intrinsicMultipliers'), false)
})

test('K7 网页导入在第二条事件倍率非法时拒绝整个快照', async (t) => {
  const failIfConnected = () => {
    throw new Error('无效快照不应访问数据库')
  }
  const query = t.mock.method(pool, 'query', failIfConnected)
  const getConnection = t.mock.method(pool, 'getConnection', failIfConnected)
  const fixed = {
    id: 'sk-k7-web-first',
    agentId: 'hugo',
    source: 'preset',
    name: '有效的第一条',
    damageType: 'direct',
    skillTypes: ['basic'],
    baseMult: 250,
    multiplierMode: 'fixed',
  }
  const invalid = { ...fixed, id: 'sk-k7-web-second', multiplierMode: 'event' }
  await assert.rejects(
    () => importCalculatorBuffSnapshot({ agents: [{ id: 'no-write' }], skills: [fixed, invalid] }),
    /事件模式倍率必须为 0/,
  )
  assert.equal(query.mock.callCount(), 0)
  assert.equal(getConnection.mock.callCount(), 0)
})

test('P2c planAgentSkillImport：一级与每级皆 0 的异放段写为事件模式并保留既有修正', () => {
  const detail = {
    skill: {
      basic: {
        description: [
          {
            name: '普通攻击：焚罪',
            param: [
              { name: '异放倍率', desc: '{CAL:0+0*(AvatarSkillLevel(0)-1),1,2}%', param: {} },
            ],
          },
        ],
      },
    },
  }
  const existing = {
    id: 'sk-pheony-event-existing',
    agentId: 'pheony',
    name: '普通攻击：焚罪',
    damageType: 'anomalyRelease',
    skillTypes: [],
    baseMult: 400,
    damagePercentage: 20000,
    damagePercentageGrowth: 1000,
    multiplierMode: 'growth',
    multiplierTalentLevelKey: 'basic',
    multiplierCorrectionPercent: 25,
    multSource: 'nanoka',
    creationSource: 'nanoka',
  }
  const plan = planAgentSkillImport({
    agent: { id: 'pheony', element: '火' },
    detail,
    existingSkills: [existing],
  })
  assert.equal(plan.create.length, 0)
  assert.equal(plan.overwrite.length, 1)
  const doc = plan.overwrite[0].doc
  assert.equal(doc.multiplierMode, 'event')
  assert.equal(doc.baseMult, 0)
  assert.equal(doc.damagePercentage, null)
  assert.equal(doc.damagePercentageGrowth, null)
  assert.equal(doc.multiplierTalentLevelKey, null)
  assert.equal(doc.multiplierCorrectionPercent, 25)
})

test('P2c planAgentSkillImport：非零成长的异放段写为成长模式', () => {
  const detail = {
    skill: {
      basic: {
        description: [
          {
            name: '普通攻击：焚罪',
            param: [
              { name: '异放倍率', desc: '{CAL:225+20*(AvatarSkillLevel(0)-1),1,2}%', param: {} },
            ],
          },
        ],
      },
    },
  }
  const plan = planAgentSkillImport({
    agent: { id: 'pheony', element: '火' },
    detail,
    existingSkills: [],
  })
  assert.equal(plan.create.length, 1)
  const doc = plan.create[0]
  assert.equal(doc.damageType, 'anomalyRelease')
  assert.equal(doc.multiplierMode, 'growth')
  assert.equal(doc.baseMult, 445)
  assert.equal(doc.damagePercentage, 22500)
  assert.equal(doc.damagePercentageGrowth, 2000)
  assert.equal(doc.multiplierTalentLevelKey, 'basic')
})

test('K7 真实补紊乱脚本有且只有一次匹配写入', async (t) => {
  const catalogue = [{ id: 'k7-disorder-missing', name: '缺少紊乱' }, { id: 'remiel', name: '固定排除' },
    { id: 'k7-disorder-skipped', name: '已有紊乱' }, { id: 'k7-disorder-unselected', name: '未指定角色' }]
  const existing = {
    id: 'existing-k7-disorder', agent_id: 'k7-disorder-skipped', name: '已有紊乱', damage_type: 'disorder',
    base_mult: 800, multiplier_mode: 'fixed', multiplier_correction_percent: 25, is_polar_disorder: 1,
  }
  const { rows } = memorySkillPool(t, [existing], { agents: catalogue })
  const queries = pool.query.bind(pool)
  t.mock.method(pool, 'query', async (sql, params) => {
    const statement = String(sql).trim()
    if (/^SELECT COUNT\(\*\).*AS total/i.test(statement)) {
      const agents = new Set([...rows.values()].filter(row => row.damage_type === 'disorder').map(row => row.agent_id))
      return [[{ total: agents.size, agents: agents.size }]]
    }
    if (/^SELECT COUNT\(\*\).*AS n/i.test(statement)) return [[{ n: 0 }]]
    return queries(sql, params)
  })
  t.mock.method(pool, 'end', async () => {})
  const formerArgv = process.argv
  try {
    process.argv = [...formerArgv.slice(0, 2), '--only', 'k7-disorder-missing,remiel,k7-disorder-skipped']
    await import('./add-disorder-skills.mjs?k7-first')
    assert.equal(rows.size, 2)
    const created = [...rows.values()].find(row => row.agent_id === 'k7-disorder-missing')
    assert.ok(created)
    assert.equal(created.multiplier_mode, 'event')
    assert.equal(created.base_mult, 0)
    assert.equal(created.multiplier_correction_percent, 100)
    assert.equal(created.is_polar_disorder, 0)
    assert.deepEqual(rows.get(existing.id), existing)
    await import('./add-disorder-skills.mjs?k7-second')
    assert.equal(rows.size, 2)
    assert.equal(rows.get(created.id), created)
    assert.deepEqual(rows.get(existing.id), existing)
  } finally {
    process.argv = formerArgv
  }
})

test('K8 发布招式逐条经现行快照写入口读回倍率、决算与关系版本', async (t) => {
  const { readFile } = await import('node:fs/promises')
  const snapshotFile = new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url)
  const { skills } = JSON.parse(await readFile(snapshotFile, 'utf8'))
  assert.equal(skills.length, 1331)
  memorySkillPool(t)
  const imported = await importCalculatorBuffSnapshot({ skills })
  assert.deepEqual(imported.skills, { created: skills.length, updated: 0, skipped: 0, errors: [] })
  const readback = new Map((await listSkills()).map(skill => [skill.id, skill]))
  assert.equal(readback.size, 1331)
  const sameProperties = [
    'baseMult', 'multiplierMode', 'multiplierTalentLevelKey', 'multiplierCorrectionPercent', 'isPolarDisorder',
    'settlementMult', 'intrinsicMultipliers', 'definitionRevision', 'clonedFromSkillId', 'cloneSourceRevision',
    'cloneRelationMode',
  ]
  let openDecision = 0
  for (const expected of skills) {
    const actual = readback.get(expected.id)
    assert.ok(actual, expected.id)
    for (const key of sameProperties) assert.deepEqual(actual[key], expected[key], `${expected.id}.${key}`)
    if (actual.multiplierMode === 'growth') {
      assert.equal(actual.damagePercentage, expected.damagePercentage, `${expected.id}.damagePercentage`)
      assert.equal(actual.damagePercentageGrowth, expected.damagePercentageGrowth, `${expected.id}.damagePercentageGrowth`)
    }
    if (Object.hasOwn(actual, 'intrinsicMultipliers')) openDecision += 1
  }
  assert.equal(openDecision, 165)
})
