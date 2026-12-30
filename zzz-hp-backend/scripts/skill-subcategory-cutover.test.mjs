import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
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
import { assertCurrentCalculatorSnapshot } from '../src/utils/calculatorConfigSnapshot.js'
import { importBuffTableHandler } from '../src/controllers/buffTableSnapshotController.js'
import { rulesNanokaBuffsHandler } from '../src/controllers/nanokaBuffController.js'
import { importSeasonSnapshot } from '../src/services/seasonSnapshotService.js'
import { applyBuffItems } from '../src/services/nanokaBuffService.js'
import { resolveSkillAnchors } from '../src/services/nanoka/nanokaBuffExtractor.js'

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

test('网页导入和命令行在写角色前整包拒绝旧乘区配置', async t => {
  let dbCalls = 0
  for (const method of ['query', 'execute', 'getConnection']) {
    t.mock.method(pool, method, async () => { dbCalls++; throw Error('不应访问数据库') })
  }
  const current = { agents: [{ id: 'soldier11', name: 'Demo', basePanel: { atk: 100 } }] }
  for (const key of ['zoneDefinitions', 'zoneSchemes', 'damageChains']) {
    const old = { ...current, [key]: [{ zoneKey: 'custom' }] }
    assert.throws(() => assertCurrentCalculatorSnapshot(old), new RegExp(key))
    for (const payload of [old, { data: old }]) {
      const response = await uploadSnapshot(importCalculatorBuffs, payload)
      assert.equal(response.status, 400)
      assert.match(JSON.stringify(response.body), new RegExp(key + ' 已退役'))
    }
  }
  assert.equal(dbCalls, 0)
  assert.deepEqual(coerceCalculatorBuffSnapshot(current), current)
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

const currentTargets = [{ kind: 'skillType', skillType: 'special' }, { kind: 'skill', skillId: 'skill-a' }]
const effect = { id: 'effect', kind: 'fixed', stat: 'dmgBonus', value: 30 }
const currentEffect = { ...effect, skillTargets: currentTargets }
const retiredFields = { skillCategory: 'basic', skillSubcategoryId: 'retired' }
const legacyEffect = { ...effect, ...retiredFields }
const effectBlocks = (entry) => [{ id: 'block', name: '测试效果块', effects: [entry] }]
const mindscapeBuffs = (entry) => [{ effectBlocks: effectBlocks(entry) }]
const agentSnapshot = (buffs) => ({
  agents: [{ id: 'test-agent', name: '测试角色', avatar_image: '/character/test.webp', mindscapeBuffs: buffs }],
})

function runIsolatedCli(t, script, payload, flags = []) {
  const directory = mkdtempSync(join(tmpdir(), 'zzz-import-boundary-'))
  const file = join(directory, 'snapshot.json')
  t.after(() => {
    rmSync(file, { force: true })
    rmdirSync(directory)
  })
  writeFileSync(file, JSON.stringify(payload))
  // 同时替换独立连接和连接池。即使 --dry-run 回归，也只记录 SQL 参数。
  const mysqlUrl = new URL('../node_modules/mysql2/promise.js', import.meta.url).href
  const stub = [
    'import mysql from ' + JSON.stringify(mysqlUrl),
    'const record = (action, sql, params) => console.log("SQL " + JSON.stringify({action, sql, params}));',
    'const query = async (sql, params = []) => { record("query", sql, params); if(sql==="SELECT DATABASE() AS db") return [[{db:process.env.DB_NAME||"zzz"}]]; return /information_schema|SELECT COUNT/i.test(sql) ? [[{c:1}]] : [[]]; };',
    'const execute = async (sql, params = []) => { record("execute", sql, params); return /^\\s*SELECT/i.test(sql) ? [[]] : [{affectedRows:1, insertId:1}]; };',
    'const conn = {query, execute, beginTransaction:async()=>{}, commit:async()=>{}, rollback:async()=>{}, release:()=>{}, end:async()=>{}};',
    'mysql.createConnection = async () => conn; mysql.createPool = () => ({...conn, getConnection:async()=>conn});',
  ].join('\n')
  const preload = 'data:text/javascript;base64,' + Buffer.from(stub).toString('base64')
  const cli = fileURLToPath(new URL('./' + script, import.meta.url))
  const result = spawnSync(process.execPath, ['--import', preload, cli, '--file', file, ...flags], {
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  const sql = result.stdout.split(/\r?\n/).filter((line) => line.startsWith('SQL '))
    .map((line) => JSON.parse(line.slice(4)))
  return { ...result, sql }
}

function mockCalculatorAgent(t, storedBuffs = []) {
  let row = {
    id: 'test-agent', name: '测试角色', avatar_image: '/character/test.webp',
    raw_json: {}, mindscape_buffs: storedBuffs,
  }
  const writes = []
  const read = t.mock.method(pool, 'query', async (sql) => {
    if (/SELECT id FROM .character./i.test(sql)) return [[{ id: row.id }]]
    if (/SELECT \* FROM .character./i.test(sql)) return [[row]]
    return [[]]
  })
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (/INSERT INTO .character./i.test(sql)) {
      row = { ...row, mindscape_buffs: JSON.parse(params[9]), raw_json: JSON.parse(params[10]) }
      writes.push(row.mindscape_buffs)
    }
    return [{ affectedRows: 1 }]
  })
  return { read, writes }
}

test('角色影画字符串中的旧招式字段在 CLI 和网页触库前拒绝', async (t) => {
  const snapshot = agentSnapshot(JSON.stringify(mindscapeBuffs(legacyEffect)))
  const cli = runIsolatedCli(t, 'import-calculator-buffs.mjs', snapshot)
  assert.equal(cli.status, 1, cli.stderr)
  assert.match(cli.stderr, /skillCategory|skillSubcategoryId/)
  assert.deepEqual(cli.sql, [])
  const { read, writes } = mockCalculatorAgent(t)
  const web = await uploadSnapshot(importCalculatorBuffs, snapshot)
  assert.equal(web.status, 400)
  assert.equal(read.mock.callCount(), 0)
  assert.deepEqual(writes, [])
})

test('新版角色影画数组和 JSON 字符串在网页与 CLI 都真正写入同一组招式目标', async (t) => {
  const { writes } = mockCalculatorAgent(t)
  const buffs = mindscapeBuffs(currentEffect)
  for (const input of [buffs, JSON.stringify(buffs)]) {
    const snapshot = agentSnapshot(input)
    const web = await uploadSnapshot(importCalculatorBuffs, snapshot)
    assert.equal(web.status, 200, JSON.stringify(web.body))
    assert.equal(web.body.data.agents.updated, 1)
    assert.deepEqual(writes.at(-1)[0].effectBlocks[0].effects[0].skillTargets, currentTargets)
    const cli = runIsolatedCli(t, 'import-calculator-buffs.mjs', snapshot)
    assert.equal(cli.status, 0, cli.stderr)
    const insert = cli.sql.find(({ sql }) => /INSERT INTO .character./i.test(sql))
    assert.deepEqual(JSON.parse(insert.params[9]), buffs)
  }
})

test('网页导入可覆盖含旧影画条件的同 ID 角色并回读新版效果', async (t) => {
  const { writes } = mockCalculatorAgent(t, JSON.stringify(mindscapeBuffs(legacyEffect)))
  const web = await uploadSnapshot(importCalculatorBuffs, agentSnapshot(mindscapeBuffs(currentEffect)))
  assert.equal(web.status, 200, JSON.stringify(web.body))
  assert.equal(web.body.data.agents.updated, 1)
  assert.deepEqual(writes[0][0].effectBlocks[0].effects[0].skillTargets, currentTargets)
})

test('期数导入先解码临界节点 buffs_json，并保留合法目标、拒绝旧字段', async (t) => {
  const snapshot = (entry) => ({
    scheme: 'deduction', deductionNodes: [{
      version: '1.0', phase: '1', node_id: 'node',
      buffs_json: JSON.stringify([{ title: '测试增益', effect_blocks: effectBlocks(entry) }]),
    }],
  })
  const writes = []
  const execute = t.mock.method(pool, 'execute', async (sql, params) => {
    if (/^\s*SELECT/.test(sql)) return [[]]
    assert.match(sql, /INSERT INTO deduction_node/)
    writes.push(JSON.parse(params[9]))
    return [{ affectedRows: 1 }]
  })
  await assert.rejects(importSeasonSnapshot(snapshot(legacyEffect)), { code: 'LEGACY_SKILL_CONDITION' })
  assert.equal(execute.mock.callCount(), 0)
  const accepted = await importSeasonSnapshot(snapshot(currentEffect))
  assert.equal(accepted.deductionNodes.created, 1)
  assert.deepEqual(writes[0][0].effect_blocks[0].effects[0].skillTargets, currentTargets)
})

test('仓库发布的临界期数节点能通过实际导入并保留连携和追加攻击限制', async (t) => {
  const file = new URL('./data/snapshots/2026-08-25/zzz-hp-deduction-all.json', import.meta.url)
  const { deductionNodes } = JSON.parse(readFileSync(file, 'utf8'))
  const effects = []
  t.mock.method(pool, 'execute', async (sql, params) => {
    if (/^\s*SELECT/.test(sql)) return [[]]
    assert.match(sql, /INSERT INTO deduction_node/)
    for (const buff of JSON.parse(params[9]) ?? []) {
      for (const block of buff.effect_blocks ?? []) effects.push(...block.effects)
    }
    return [{ affectedRows: 1 }]
  })
  const result = await importSeasonSnapshot({ scheme: 'deduction', deductionNodes })
  assert.equal(result.deductionNodes.created, deductionNodes.length)
  assert.deepEqual(result.deductionNodes.errors, [])
  assert.ok(effects.find(({ id }) => id === 'eff-mt8clzpp-iuw3tk')?.skillTargets?.some(
    (target) => target.kind === 'skillType' && target.skillType === 'chain',
  ))
  assert.ok(effects.find(({ id }) => id === 'eff-mt8ckgaj-yruili')?.skillTargets?.some(
    (target) => target.kind === 'skillType' && target.skillType === 'followUp',
  ))
})

test('怪物快照的场地套组对象和两种 JSON 列名写入相同的效果', async (t) => {
  const sets = [{ id: 'set', name: '测试场地套组', effectBlocks: effectBlocks(currentEffect) }]
  const writes = []
  const query = async sql => sql.includes('DATA_TYPE AS dataType')
    ? [[{ dataType: 'decimal', scale: 1 }]]
    : [[{ c: 1 }]]
  const execute = async (sql, params) => {
    if (/^\s*SELECT/.test(sql)) return [[]]
    assert.match(sql, /INSERT INTO boss_info/)
    writes.push(params[15])
    return [{ insertId: 1 }]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'execute', execute)
  t.mock.method(pool, 'getConnection', async () => ({
    query, execute, beginTransaction: async () => {}, commit: async () => {},
    rollback: async () => {}, release: () => {},
  }))

  for (const fields of [
    { fieldBuffSets: sets },
    { fieldBuffSets: JSON.stringify(sets) },
    { field_buff_sets: JSON.stringify(sets) },
  ]) {
    const report = await importBossInfoSnapshot({ rows: [{ bossName: '测试怪物', ...fields }] })
    assert.equal(report.inserted, 1)
    assert.deepEqual(JSON.parse(writes.at(-1))[0].effectBlocks[0].effects[0].skillTargets, currentTargets)
  }
})

test('环境和场地 CLI 的 dry-run 触库次数为零，活动脚本均拒绝旧条件', (t) => {
  const environment = (entry) => ({ rows: [{
    version: '1.0', phase: '1', mode: 'crisis', buffName: '测试环境增益', effectBlocks: effectBlocks(entry),
  }] })
  const field = (entry) => ({
    bossInfo: [{
      bossName: '测试怪物', fieldBuffSets: [{ id: 'set', name: '测试场地', effectBlocks: effectBlocks(entry) }],
    }],
    bossBindings: [{ bossName: '测试怪物', phase: '1', version: '1.0', fieldBuffSetId: 'set' }],
  })
  for (const [script, makeInput] of [
    ['import-buff.mjs', environment], ['import-field-buff-sets.mjs', field],
  ]) {
    const preview = runIsolatedCli(t, script, makeInput(currentEffect), ['--dry-run'])
    assert.equal(preview.status, 0, preview.stderr)
    assert.equal(preview.sql.length, 0)
    const rejected = runIsolatedCli(t, script, makeInput(legacyEffect))
    assert.equal(rejected.status, 1, rejected.stdout)
    assert.match(rejected.stderr, /旧招式|离线迁移/)
    assert.deepEqual(rejected.sql, [])
  }
  const onlyBindings = runIsolatedCli(t, 'import-field-buff-sets.mjs', field(currentEffect), ['--bindings-only'])
  assert.equal(onlyBindings.status, 0, onlyBindings.stderr)
  assert.equal(onlyBindings.sql.length, 1)
  assert.match(onlyBindings.sql[0].sql, /UPDATE boss\s+SET field_buff_set_id/)
})

test('环境导入在开事务前拒绝无有效行的覆盖、无效模式和重复主键', async (t) => {
  const db = () => { throw new Error('无效导入不可访问数据库') }
  const query = t.mock.method(pool, 'query', db)
  const getConnection = t.mock.method(pool, 'getConnection', db)
  const row = { id: 1, version: '1.0', phase: '1', mode: 'crisis', buffName: '测试环境增益' }
  await assert.rejects(importBuffTableSnapshot({ rows: [row] }, { mode: 'defense', replace: true }), /有效记录/)
  await assert.rejects(importBuffTableSnapshot({ rows: [row] }, { mode: 'unknown' }), /mode 须为/)
  await assert.rejects(importBuffTableSnapshot({ rows: [row, row] }), /重复 ID/)
  assert.equal(query.mock.callCount() + getConnection.mock.callCount(), 0)
})

test('Nanoka 写入前拒绝嵌套旧条件，整类解析只消费新版类型', async (t) => {
  const { writes } = mockCalculatorAgent(t)
  const row = (entry) => ({
    key: 'test-row', source: 'passive.core', slot: 'core', slotLabel: '核心', containerIndex: 0,
    rawText: '测试说明', effect: entry,
  })
  const legacy = await applyBuffItems({
    kind: 'agent', id: 'test-agent',
    rows: [row({ ...effect, conditions: retiredFields }), row({ ...effect, conditions: JSON.stringify(retiredFields) })],
  })
  assert.equal(legacy.updated, 0)
  assert.equal(legacy.failed, 2)
  assert.equal(writes.length, 0)
  const current = await applyBuffItems({
    kind: 'agent', id: 'test-agent', rows: [row({ ...currentEffect, skillTargets: [currentTargets[0]] })],
  })
  assert.equal(current.updated, 1)
  assert.deepEqual(writes[0][0].effectBlocks[0].effects[0].skillTargets, [currentTargets[0]])
  const oldCategory = resolveSkillAnchors({ limits: [{ name: '特殊技', category: 'special' }] })
  assert.deepEqual(oldCategory.skillTargets, [])
  assert.equal(oldCategory.pendingTargets.length, 1)
  const named = resolveSkillAnchors({
    limits: [{ title: '测试招式', skillType: 'special' }],
    skills: [{ id: 'skill-a', name: '测试招式', agentId: 'test-agent', skillTypes: ['specialEnhanced'] }],
    agentId: 'test-agent',
  })
  assert.deepEqual(named.skillTargets, [currentTargets[1]])
})

test('Nanoka 保存拒绝采集预览中仍引用旧小类的条目', async (t) => {
  const { writes } = mockCalculatorAgent(t)
  const result = await applyBuffItems({
    kind: 'agent', id: 'test-agent',
    rows: [{
      key: 'legacy-preview', source: 'passive.core', slot: 'core', containerIndex: 0,
      rawText: '测试说明', effect,
      anchors: { ok: true, skillTargets: [{ category: 'basic', subcategoryId: 'retired' }] },
    }],
  })
  assert.equal(result.updated, 0)
  assert.equal(result.failed, 1)
  assert.equal(writes.length, 0)
  assert.match(result.invalid[0].reason, /旧招式目标/)
})

test('Nanoka 规则对照表说明招式类型、具体招式与待确认', async () => {
  const response = await uploadSnapshot(rulesNanokaBuffsHandler, {})
  assert.equal(response.status, 200)
  const group = response.body.data.groups.find(({ id }) => id === 'scope')
  const rule = group.items.find(({ field }) => field === 'skillTargets')
  assert.match(rule.note, /招式类型或具体招式/)
  assert.match(rule.note, /待人工确认/)
  assert.doesNotMatch(JSON.stringify(group), /建锚点|已有小类/)
})
