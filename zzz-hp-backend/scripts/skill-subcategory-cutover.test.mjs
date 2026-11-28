import assert from 'node:assert/strict'
import test from 'node:test'
import { serializeEffectBlocks } from '../src/utils/environmentBuffSchema.js'
import { importBuffTableSnapshot } from '../src/utils/buffTableSnapshot.js'
import router from '../src/routes/calculatorBuffRoutes.js'
import pool from '../src/config/db.js'
import { upsertAgent } from '../src/services/calculatorBuffService.js'
import { coerceCalculatorBuffSnapshot, importCalculatorBuffSnapshot } from '../src/services/calculatorBuffSnapshotService.js'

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
