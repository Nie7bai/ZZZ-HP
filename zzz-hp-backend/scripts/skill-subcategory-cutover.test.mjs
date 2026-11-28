import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { serializeEffectBlocks } from '../src/utils/environmentBuffSchema.js'
import { importBuffTableSnapshot } from '../src/utils/buffTableSnapshot.js'
import { importBossInfoSnapshot } from '../src/utils/bossInfoSnapshot.js'
import router from '../src/routes/calculatorBuffRoutes.js'
import pool from '../src/config/db.js'
import { upsertAgent } from '../src/services/calculatorBuffService.js'
import { coerceCalculatorBuffSnapshot, importCalculatorBuffSnapshot } from '../src/services/calculatorBuffSnapshotService.js'
import { importCalculatorBuffs } from '../src/controllers/calculatorBuffController.js'
import { importBuffTableHandler } from '../src/controllers/buffTableSnapshotController.js'

async function uploadSnapshot(handler, payload, query = {}) {
  const response = {}
  const res = {
    status(code) { response.status = code; return this },
    json(body) { response.body = body; return this },
  }
  await handler({ file: { buffer: Buffer.from(JSON.stringify(payload)) }, query }, res)
  return response
}

test('计算器接口只保留新版快照和招式入口', () => {
  const paths = new Set(router.stack.map((layer) => layer.route?.path))
  assert.equal(paths.has('/skill-subcategories'), false)
  assert.equal(paths.has('/follow-up-rules'), false)
  assert.equal(paths.has('/skills'), true)
  assert.equal(paths.has('/import'), true)
})

test('旧快照在导入之前拒绝，新版保持具体招式目标', () => {
  const legacy = { agents: [], skillSubcategories: [{ id: 'legacy' }] }
  assert.throws(() => coerceCalculatorBuffSnapshot(legacy), /旧|迁移/)
  const legacyEffect = { agents: [{ id: 'a', mindscapeBuffs: [
    { effects: [{ id: 'before', skillTargets: [{ category: 'basic', subcategoryId: 'legacy' }] }] },
  ] }] }
  assert.throws(() => coerceCalculatorBuffSnapshot(legacyEffect), /旧|迁移/)
  const snapshot = { agents: [{ id: 'a', mindscapeBuffs: [
    { effects: [{ id: 'after', skillTargets: [{ kind: 'skill', skillId: 'skill-a' }] }] },
  ] }] }
  assert.deepEqual(coerceCalculatorBuffSnapshot(snapshot), snapshot)
})

test('角色和环境 Buff 的实际写入入口均在触库前拒绝旧招式条件', async () => {
  const old = [{ id: 'block', effects: [{ id: 'effect', skillTargets: [{ category: 'basic', subcategoryId: 'old' }] }] }]
  const next = [{ id: 'block', effects: [{ id: 'effect', skillTargets: [{ kind: 'skill', skillId: 'skill-a' }] }] }]
  assert.throws(() => serializeEffectBlocks(JSON.stringify(old)), /旧|迁移/)
  const agent = { id: 'agent', name: '代理人夹具', mindscapeBuffs: [{ effectBlocks: old }] }
  const query = pool.query
  let calls = 0
  pool.query = () => { calls++; throw new Error('导入不应连接数据库') }
  try {
    await assert.rejects(upsertAgent(agent), /旧|迁移/)
    await assert.rejects(importCalculatorBuffSnapshot(agent), /旧|迁移/)
    await assert.rejects(importBuffTableSnapshot({ rows: [{ effect_blocks: old }] }), /旧|迁移/)
    assert.equal(calls, 0)
  } finally {
    pool.query = query
  }
  assert.deepEqual(JSON.parse(serializeEffectBlocks(next)), next)
})

test('整库 CLI 和网页拒绝藏在角色 raw 里的旧招式条件', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'zzz-skill-target-import-'))
  const snapshotFile = join(directory, 'snapshot.json')
  t.after(() => {
    rmSync(snapshotFile, { force: true })
    rmdirSync(directory)
  })
  const cli = fileURLToPath(new URL('./import-calculator-buffs.mjs', import.meta.url))
  const agent = { id: 'test-agent', name: '测试角色', mindscapeBuffs: [] }
  const effect = { id: 'effect', kind: 'fixed', stat: 'dmgBonus', value: 30 }
  const legacy = { agents: [{ ...agent, raw: { effects: [
    { ...effect, skillCategory: 'basic', skillSubcategoryId: 'old' },
  ] } }] }
  const current = { agents: [{ ...agent, raw: { effects: [
    { ...effect, skillTargets: [{ kind: 'skill', skillId: 'skill-a' }] },
  ] } }] }
  const runCli = (snapshot) => {
    writeFileSync(snapshotFile, JSON.stringify(snapshot))
    const result = spawnSync(process.execPath, [cli, '--file', snapshotFile, '--dry-run'], { encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    return result
  }

  assert.deepEqual(coerceCalculatorBuffSnapshot(current), current)
  const accepted = runCli(current)
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.match(accepted.stdout, /"dryRun":true/)

  assert.throws(() => coerceCalculatorBuffSnapshot(legacy), { code: 'LEGACY_SKILL_CONDITION' })
  const query = t.mock.method(pool, 'query', () => {
    throw new Error('旧招式条件应在访问数据库前拒绝')
  })
  const upload = await uploadSnapshot(importCalculatorBuffs, legacy)
  assert.equal(upload.status, 400)
  assert.match(upload.body.message, /skillCategory|skillSubcategoryId/)
  assert.equal(query.mock.callCount(), 0)
  const rejected = runCli(legacy)
  assert.equal(rejected.status, 1, rejected.stdout)
  assert.match(rejected.stderr, /skillCategory|skillSubcategoryId/)
})

test('环境 Buff 快照解码字符串形式的效果后在访问数据库前拒绝旧条件', async (t) => {
  const legacy = [{ id: 'block', effects: [{
    id: 'effect', kind: 'fixed', stat: 'dmgBonus', value: 30,
    skillCategory: 'basic', skillSubcategoryId: 'old',
  }] }]
  const row = { mode: 'crisis', version: '1.0', phase: '1', buffName: '测试环境增益' }
  const connectionOptions = { mode: 'crisis', replace: true }
  const database = () => {
    throw new Error('旧招式条件应在访问数据库前拒绝')
  }
  const query = t.mock.method(pool, 'query', database)
  const getConnection = t.mock.method(pool, 'getConnection', database)

  await assert.rejects(importBuffTableSnapshot({ rows: [{ ...row, effectBlocks: legacy }] }, connectionOptions),
    { code: 'LEGACY_SKILL_CONDITION' })
  await assert.rejects(importBuffTableSnapshot({ rows: [{ ...row, effect_blocks: JSON.stringify(legacy) }] }, connectionOptions),
    { code: 'LEGACY_SKILL_CONDITION' })
  const upload = await uploadSnapshot(importBuffTableHandler, {
    rows: [{ ...row, effect_blocks: JSON.stringify(legacy) }],
  }, { mode: 'crisis', replace: 'true' })
  assert.equal(upload.status, 400)
  assert.match(upload.body.message, /skillCategory|skillSubcategoryId/)
  await assert.rejects(importBuffTableSnapshot({ rows: [{ ...row, effect_blocks: JSON.stringify(JSON.stringify(legacy)) }] }, connectionOptions),
    /effect_blocks 须为 JSON 对象或数组/)
  await assert.rejects(importBossInfoSnapshot({ rows: [{ bossName: '测试怪物', field_buff_sets: JSON.stringify([
    { name: '测试场地增益', effect_blocks: JSON.stringify(legacy) },
  ]) }] }, { replace: true }), { code: 'LEGACY_SKILL_CONDITION' })
  assert.equal(query.mock.callCount(), 0)
  assert.equal(getConnection.mock.callCount(), 0)
})

test('环境 Buff 的对象形式和数据库 JSON 字符串保留相同的新招式目标', async (t) => {
  const blocks = [{ id: 'block', effects: [{
    id: 'effect', kind: 'fixed', stat: 'dmgBonus', value: 30,
    skillTargets: [{ kind: 'skillType', skillType: 'specialEnhanced' }, { kind: 'skill', skillId: 'skill-a' }],
  }] }]
  const actual = []
  const connection = {
    beginTransaction: async () => {},
    query: async (sql) => {
      assert.equal(sql, 'DELETE FROM buff')
      return [[]]
    },
    execute: async (sql, params) => {
      assert.match(sql, /INSERT INTO buff/)
      actual.push(JSON.parse(params[5]))
      return [{ insertId: actual.length }]
    },
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
  }
  t.mock.method(pool, 'query', async (sql) => {
    assert.match(sql, /information_schema\.COLUMNS/)
    return [[{ c: 1 }]]
  })
  t.mock.method(pool, 'execute', async (sql) => {
    assert.match(sql, /FROM boss_info/)
    return [[]]
  })
  t.mock.method(pool, 'getConnection', async () => connection)
  const row = { mode: 'crisis', version: '1.0', phase: '1', buffName: '测试环境增益' }
  const summary = await importBuffTableSnapshot({ rows: [
    { ...row, effectBlocks: blocks },
    { ...row, buffName: '数据库导出', effect_blocks: JSON.stringify(blocks) },
  ] }, { replace: true })
  assert.equal(summary.inserted, 2)
  assert.deepEqual(actual, [blocks, blocks])
})
