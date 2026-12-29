// 仅显式运行，要求本机 MySQL 和含旧提交的 Git 历史。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import mysql from 'mysql2/promise'
import pool from '../../src/config/db.js'
import { upsertAgent } from '../../src/services/calculatorBuffService.js'
import { upsertDamageEventMode } from '../../src/services/damageEventModeService.js'
import { SHARED_SCHEME_TABLE, importSharedSchemes, listSharedSchemes, preflightSharedSchemes } from '../../src/services/sharedSchemeService.js'
import { convertV6SchemePack } from '../../src/shared/schemeV6Conversion.js'
import { migrateSkillCatalogue } from '../../src/shared/skillFormulaMigration.js'
import { convertSnapshot } from '../migrate-damage-zone-config.mjs'
import { upgradeCalculatorDatabase } from '../upgrade-calculator-db.mjs'
import { calculatorRows, loadCatalog, paths, tables } from './catalog.mjs'
import { synchronize } from './synchronize.mjs'

const root = resolve(import.meta.dirname, '../..')
const baseline = path => execFileSync('git', ['show', '97754a05:zzz-hp-backend/' + path], {
  cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
})

async function loadOldDatabase(db, connect, directory) {
  const source = JSON.parse(baseline(paths.calculator))
  const migrated = convertSnapshot(source)
  migrated.skills = migrateSkillCatalogue(source.skills, new Map(source.agents.map(a => [a.id, a.profession])))
  const expected = { ...loadCatalog(), ...calculatorRows(migrated) }
  expected.calculator_skills.forEach((row, i) => { row.damage_type = source.skills[i].damageType })
  await synchronize({ connect, directory, source: { commit: 'fixture' }, expected, apply: true })
  await db.query("ALTER TABLE calculator_skills DROP COLUMN skill_parameters, DROP COLUMN nanoka_protected, ALTER COLUMN damage_type SET DEFAULT 'direct'")
  const ddl = baseline('init_schema.sql')
  for (const [table, docs] of Object.entries({
    calculator_zone_definitions: source.zoneDefinitions,
    calculator_zone_schemes: source.zoneSchemes,
    calculator_damage_chains: source.damageChains,
  })) {
    const start = ddl.indexOf('CREATE TABLE IF NOT EXISTS ' + table + ' (')
    assert.ok(start >= 0)
    await db.query(ddl.slice(start, ddl.indexOf(';\n', start)))
    for (const { providers, ...doc } of docs) {
      if (providers) doc.appliesTo = { ...doc.appliesTo, providers }
      const row = Object.fromEntries(Object.entries(doc).map(([key, value]) => [
        key.replace(/[A-Z]/g, s => '_' + s.toLowerCase()),
        value && typeof value === 'object' ? JSON.stringify(value) : value,
      ]))
      await db.query('INSERT INTO ?? SET ?', [table, row])
    }
  }
  await db.query('CREATE TABLE calculator_shared_scheme (id VARCHAR(64) PRIMARY KEY, dependencies JSON, payload JSON, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)')
  const deps = { customSkills: [{ id: 'custom', agentId: 'yixuan', damageType: 'direct' }], other: 3 }
  await db.query("INSERT INTO calculator_shared_scheme(id, dependencies, payload) VALUES ('test', ?, JSON_OBJECT('untouched', 1))", [JSON.stringify(deps)])
  return migrated.skills
}

async function withUpgradeFixture(check, { allowSwitch = false } = {}) {
  const database = 'zzz_upgrade_test_' + randomUUID().replaceAll('-', '')
  const env = process.env
  assert.ok(env.DB_PORT && env.DB_USER && env.DB_HOST === '127.0.0.1', '仅使用显式指定的本机测试实例')
  const options = { host: '127.0.0.1', port: Number(env.DB_PORT || 3306),
    user: env.DB_USER, password: env.DB_PASSWORD, dateStrings: true }
  const admin = await mysql.createConnection(options)
  const backup = mkdtempSync(join(tmpdir(), 'zzz-upgrade-guard-'))
  let created = false
  try {
    await admin.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [database])
    created = true
    const db = await mysql.createConnection({ ...options, database })
    try {
      assert.equal((await db.query('SELECT DATABASE() AS db'))[0][0].db, database)
      for (const name of ['character', 'calculator_skills']) await db.query(tables[name].ddl)
      await db.query("ALTER TABLE calculator_skills ALTER COLUMN damage_type SET DEFAULT 'direct'")
      const run = apply => upgradeCalculatorDatabase(db, { database, apply, backup })
      await check(db, database, run)
      if (allowSwitch) return
      assert.deepEqual(readdirSync(backup), [], '拒绝升级时不应留下失真的备份或回退脚本')
      const [leftovers] = await db.query('SHOW TABLES')
      assert.ok(leftovers.every(row => !/_(t40_next|upgrade_before)$/.test(Object.values(row)[0])))
    } finally { await db.end() }
  } finally {
    if (created) await admin.query('DROP DATABASE ??', [database])
    await admin.end()
    rmSync(backup, { recursive: true, force: true })
  }
}

function useTestConnection(t, db) {
  for (const name of ['query', 'execute']) t.mock.method(pool, name, (...args) => db[name](...args))
  t.mock.method(pool, 'getConnection', async () => Object.assign(db, { release() {} }))
}

test('公共伤害模式的事件持有者和触发者都阻止角色改 ID', t => withUpgradeFixture(async db => {
  useTestConnection(t, db)
  const agent = id => ({ id, name: id, profession: '强攻' })
  for (const id of ['a', 'b', 'c']) await upsertAgent(agent(id), null)
  await upsertDamageEventMode({ id: 'public', name: '公共', agentId: '',
    events: [{ kind: 'direct' }, { kind: 'attributeAnomaly', ownerAgentId: 'a', triggerAgentId: 'b' }] })
  for (const id of ['a', 'b']) await assert.rejects(upsertAgent(agent(id+'2'), id), /伤害事件模式.*引用.*ID/)
  await upsertAgent(agent('c2'), 'c')
  assert.deepEqual((await db.query('SELECT id FROM `character` ORDER BY id'))[0].map(x => x.id), ['a','b','c2'])
}))

async function seedSharedSchemes(db, schemes, dependencies) {
  await db.query('CREATE TABLE ?? (id VARCHAR(64) PRIMARY KEY, dependencies JSON, payload JSON, format_version INT)', [SHARED_SCHEME_TABLE])
  for (const [id, payload] of Object.entries(schemes)) {
    await db.query('INSERT INTO ?? (id,dependencies,payload,format_version) VALUES (?,?,?,9)',
      [SHARED_SCHEME_TABLE, id, JSON.stringify(dependencies), JSON.stringify(payload)])
  }
  return async () => (await db.query('SELECT payload,dependencies FROM ?? ORDER BY id',[SHARED_SCHEME_TABLE]))[0]
}

const sharedSlot = ref => ({
  prepared: [{ id: 'p', skillSource: 'custom', ...ref }],
  flow: [{ id: 'r', preparedId: 'p', count: 1 }],
})
const sharedEntry = { name: '预设', savedAt: 1, panelState: {}, teamSlots: [{ agentId: 'yixuan' }] }
test('角色 ID 改名前检查共用方案队伍、内嵌招式和事件中的引用，不匹配普通文字', t => withUpgradeFixture(async db => {
  useTestConnection(t, db)
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) await upsertAgent({ id, name: id, profession: '强攻' }, null)
  const slot = sharedSlot({ skillId: 's' })
  Object.assign(slot.flow[0], { triggerAgentId: 'd', anomalyPowerAgentId: 'e' })
  const read = await seedSharedSchemes(db, { A: { ...sharedEntry, name: 'f', customSkills: [{ id: 's', agentId: 'b' }, { id: 't', agentId: 'c' }], teamSlots: [{ agentId: 'a' }],
    flowVariants: { activeId: 'v', variants: [{ id: 'v', kind: 'editable', slots: [slot] }] } } },
  {})
  const before = await read()
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    await assert.rejects(upsertAgent({ id: id+'2', name: id }, id), /共用方案.*引用.*ID/)
  }
  await upsertAgent({ id: 'f2', name: 'f' }, 'f')
  assert.deepEqual((await db.query('SELECT id FROM `character` ORDER BY id'))[0].map(row => row.id), ['a','b','c','d','e','f2'])
  assert.deepEqual(await read(), before)
}))

test('旧版按需列缺失时只在候选表补列，保留原值且能回退', () => withUpgradeFixture(async (db, _, run) => {
  const names = ['boss', 'boss_info', 'deduction_node']
  const ddl = baseline('init_schema.sql')
  for (const name of names) {
    const start = ddl.indexOf('CREATE TABLE IF NOT EXISTS ' + name + ' (')
    assert.notEqual(start, -1)
    await db.query(ddl.slice(start, ddl.indexOf(';', ddl.indexOf('ENGINE=', start))))
  }
  await db.query("INSERT INTO boss (version,phase,boss_name) VALUES ('keep','1','test')")
  await db.query("INSERT INTO boss_info (boss_name) VALUES ('keep-boss')")
  await db.query("INSERT INTO deduction_node (version,node_id) VALUES ('keep','keep-node')")
  const read = async () => Promise.all(names.map(async name =>
    (await db.query('SELECT * FROM ??', [name]))[0][0]))
  const before = await read()
  const preview = await run(false)
  assert.ok(preview.columns.some(s => s.includes('weakness_sets')))
  assert.ok(preview.columns.some(s => s.includes('story_options_json')))
  assert.deepEqual(await read(), before)
  const output = await run(true)
  assert.deepEqual(await read(), [
    { ...before[0], weakness_set_id: null, scoring_note: null, scoring_note_set_id: null },
    { ...before[1], weakness_sets: null, scoring_note: null, scoring_note_sets: null },
    { ...before[2], story_options_json: null },
  ])
  assert.deepEqual((await run(false)).pending, [])
  for (const sql of readFileSync(output.rollback, 'utf8').trim().split(';\n')) await db.query(sql)
  assert.deepEqual(await read(), before)
}, { allowSwitch: true }))

test('切换候选表保留已经删去的最大自增序号', () => withUpgradeFixture(async (db, _, run) => {
  await db.query(tables.boss.ddl)
  await db.query('ALTER TABLE boss MODIFY COLUMN defense INT NOT NULL DEFAULT 0')
  const insert = i => db.query("INSERT INTO boss (version, phase, boss_name) VALUES ('v','1',?)", ['boss'+i])
  for (const i of [1,2,3]) await insert(i)
  await db.query('DELETE FROM boss WHERE id IN (2,3)')
  await run(true)
  assert.equal((await insert(4))[0].insertId, 4)
}, { allowSwitch: true }))

test('非严格 SQL 模式也要在备份和切换前拒绝防御值溢出', () => withUpgradeFixture(async (db, _, run) => {
  await db.query(tables.boss.ddl)
  await db.query('ALTER TABLE boss MODIFY COLUMN defense INT NOT NULL DEFAULT 0')
  await db.query("INSERT INTO boss (version,phase,boss_name,defense) VALUES ('v','1','boss',10000000)")
  await db.query("SET SESSION sql_mode=''")
  for (const apply of [false, true]) await assert.rejects(run(apply), /boss.*defense/)
  assert.equal((await db.query('SELECT defense FROM boss'))[0][0].defense, 10000000)
}))

test('自增主键零值不能在复制候选表时被重新分配', () => withUpgradeFixture(async (db, _, run) => {
  await db.query(tables.boss.ddl)
  await db.query('ALTER TABLE boss MODIFY COLUMN defense INT NOT NULL DEFAULT 0')
  await db.query("SET SESSION sql_mode='NO_AUTO_VALUE_ON_ZERO'")
  await db.query("INSERT INTO boss (id,version,phase,boss_name) VALUES(0,'v','1','test')")
  await db.query("SET SESSION sql_mode=''")
  await assert.rejects(run(false), /boss.*自增.*0/)
  await assert.rejects(run(true), /boss.*自增.*0/)
  assert.equal((await db.query('SELECT id FROM boss'))[0][0].id, 0)
}))

test('另一数据库的外键引用正式表时禁止切换', () => withUpgradeFixture(async (db, database, run) => {
  const audit = database + '_refs'
  await db.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [audit])
  try {
    const [[id]] = await db.query("SHOW FULL COLUMNS FROM calculator_skills WHERE Field='id'")
    await db.query('CREATE TABLE ??.skill_refs (skill_id VARCHAR(64) COLLATE ??, ' +
      'FOREIGN KEY (skill_id) REFERENCES ??.calculator_skills(id)) ENGINE=InnoDB', [audit, id.Collation, database])
    await assert.rejects(run(false), /calculator_skills.*外键/)
    await assert.rejects(run(true), /calculator_skills.*外键/)
    const [[ref]] = await db.query("SELECT REFERENCED_TABLE_NAME AS target FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=? AND TABLE_NAME='skill_refs'", [audit])
    assert.equal(ref.target, 'calculator_skills')
  } finally { await db.query('DROP DATABASE ??', [audit]) }
}))

test('旧版计算器离线切换、冲突拦截、重复执行和回退', async () => {
  const database = 'zzz_upgrade_test_' + randomUUID().replaceAll('-', '')
  const env = process.env
  assert.ok(env.DB_PORT && env.DB_USER && env.DB_HOST === '127.0.0.1', '仅使用显式指定的本机测试实例')
  const options = { host: '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER,
    password: env.DB_PASSWORD, charset: 'utf8mb4', dateStrings: true }
  const admin = await mysql.createConnection(options)
  const connect = () => mysql.createConnection({ ...options, database })
  const backup = mkdtempSync(join(tmpdir(), 'zzz-upgrade-test-'))
  let created = false
  try {
    await admin.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [database])
    created = true
    const db = await connect()
    try {
      assert.equal((await db.query('SELECT DATABASE() AS db'))[0][0].db, database)
      const expected = await loadOldDatabase(db, connect, backup)
      await db.query('CREATE TABLE calculator_shared_scheme_recovery LIKE calculator_shared_scheme')
      await db.query("INSERT INTO calculator_shared_scheme_recovery (id,payload) VALUES ('broken',JSON_OBJECT('value',9007199254740993))")
      const originals = () => Promise.all(['calculator_shared_scheme', 'calculator_shared_scheme_recovery'].map(async table =>
        (await db.query('SELECT id, CAST(payload AS CHAR) AS payload, CAST(dependencies AS CHAR) AS deps, updated_at FROM ?? ORDER BY id', [table]))[0]))
      const before = await originals()
      const run = args => upgradeCalculatorDatabase(db, { database, apply: true, backup, ...args })
      await db.query("UPDATE calculator_skills SET note='local edit' WHERE id=?", [expected[0].id])
      const preview = await run({ apply: false })
      assert.equal(preview.skills, 1340)
      assert.equal(preview.converted, 1242)
      assert.deepEqual(await originals(), before)
      assert.equal(preview.columns.length, 2)
      await assert.rejects(run({ database: 'wrong' }), /目标库不符/)
      await assert.rejects(run({ backup: '' }), /--backup/)
      await assert.rejects(run({ backup: join(backup, 'verified.json') }), /EEXIST|ENOTDIR/)
      await db.query('RENAME TABLE calculator_damage_chains TO missing_chain')
      await assert.rejects(run(), /旧表不完整/)
      await db.query('RENAME TABLE missing_chain TO calculator_damage_chains')
      const [[first]] = await db.query("SELECT id,agent_id FROM calculator_skills WHERE damage_type='direct' AND agent_id IS NOT NULL LIMIT 1")
      await db.query("UPDATE calculator_skills SET agent_id='unknown' WHERE id=?", [first.id])
      await assert.rejects(run(), /缺少所属角色或职业/)
      await db.query('UPDATE calculator_skills SET agent_id=? WHERE id=?', [first.agent_id, first.id])
      await db.query('UPDATE calculator_zone_schemes SET priority = priority + 1')
      await assert.rejects(run(), /配置不符/)
      await db.query('UPDATE calculator_zone_schemes SET priority = priority - 1')
      await db.query('CREATE TABLE calculator_skills_t40_next (id INT)')
      await assert.rejects(run(), /候选表或备份表/)
      await db.query('DROP TABLE calculator_skills_t40_next')
      assert.deepEqual(await run({ apply: false }), preview)
      assert.deepEqual(await originals(), before)
      const cli = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/upgrade-calculator-db.mjs', '--database', database, ...args], {
        cwd: root, encoding: 'utf8', env: { ...process.env, DB_NAME: database, DB_HOST: options.host,
          DB_PORT: String(options.port), DB_USER: options.user, DB_PASSWORD: options.password },
      }))
      const result = cli('--apply', '--backup', backup)
      assert.deepEqual(result.pending, [])
      assert.equal(result.applied.converted, 1242)
      assert.equal(createHash('sha256').update(readFileSync(result.backup.file)).digest('hex'), result.backup.sha256)
      const saved = JSON.parse(readFileSync(result.backup.file))
      assert.equal(saved.tables.calculator_skills.filter(s => s.damage_type === 'direct').length, 1242)
      assert.equal(saved.tables.calculator_zone_definitions.length, 3)
      assert.equal(saved.tables.calculator_shared_scheme, undefined)
      assert.deepEqual(await originals(), before)
      const [skills] = await db.query('SELECT id, damage_type, note FROM calculator_skills')
      assert.deepEqual(new Map(skills.map(s => [s.id, s.damage_type])), new Map(expected.map(s => [s.id, s.damageType])))
      assert.equal(skills.find(s => s.id === expected[0].id).note, 'local edit')
      const [[shared]] = await db.query('SELECT * FROM calculator_shared_scheme')
      assert.equal(shared.dependencies.customSkills[0].damageType, 'direct')
      assert.equal(shared.dependencies.other, 3)
      assert.deepEqual(shared.payload, { untouched: 1 })
      assert.deepEqual(cli().pending, [])
      assert.equal((await run()).backup, undefined)
      for (const statement of readFileSync(result.rollback, 'utf8').trim().split(';\n')) await db.query(statement)
      assert.deepEqual(await run({ apply: false }), preview)
      assert.deepEqual(await originals(), before)
      const retry = await run()
      assert.deepEqual(retry.pending, [])
      for (const statement of readFileSync(retry.rollback, 'utf8').trim().split(';\n')) await db.query(statement)
      assert.deepEqual(await run({ apply: false }), preview)
      assert.deepEqual(await originals(), before)
    } finally { await db.end() }
  } finally {
    if (created) await admin.query('DROP DATABASE ??', [database])
    await admin.end()
    rmSync(backup, { recursive: true, force: true })
  }
})

test('网页新建方案的毫秒排序值在合并、替换、预检和读取后保持不变', t => withUpgradeFixture(async db => {
  useTestConnection(t, db)
  const order = 1798000032501
  const entry = { ...sharedEntry, id: 'local', order, savedAt: order + 1, slots: [{ prepared: [], flow: [] }] }
  const original = { type: 'zzz-hp-schemes', version: 6, dirs: {}, schemes: { local: entry }, customSkills: [], skillGroups: [] }
  await assert.rejects(importSharedSchemes(original), /版本 6/)
  const v7 = convertV6SchemePack(original)
  await assert.rejects(importSharedSchemes(v7), /版本 7/)
  const { convertV7SchemePack } = await import('../../src/shared/schemeV7Conversion.js')
  const { pack: v8 } = convertV7SchemePack(v7, { presetSkills: [] })
  await assert.rejects(importSharedSchemes(v8), /版本 8/)
  const { convertV8SchemePack } = await import('../../src/shared/schemeV8Conversion.js')
  const { pack } = await convertV8SchemePack(v8, { sourceVersion: 6 })
  for (const mode of ['merge', 'replace']) {
    const result = await importSharedSchemes(pack, { mode })
    assert.equal(result.imported, 1)
    assert.deepEqual(await preflightSharedSchemes(db), [])
    const [row] = await listSharedSchemes()
    assert.equal(row.sortOrder, order)
    assert.equal(row.payload.order, order)
  }
  const skill = { source: 'custom', id: 'local-a', name: 'A', damageType: 'normal', multiplierMode: 'fixed', baseMult: 300 }
  const effect = { id: 'e', skillTargets: [skill.id, 'missing'].map(skillId => ({ kind: 'skill', skillId, skillSource: 'custom' })) }
  pack.schemes.local.customSkills = [skill]
  pack.schemes.local.panelState = { extraGains: [{ id: 'g', effects: [effect] }] }
  await importSharedSchemes(pack, { mode: 'replace' })
  const before = await listSharedSchemes()
  const saved = before[0].payload.panelState.extraGains[0].effects[0]
  assert.equal(saved.skillTargetsPendingReview, true)
  assert.deepEqual(saved.pendingCustomSkillRefs.map(ref => ref.skillId), [skill.id])
  assert.equal(before[0].payload.customSkills[0].baseMult, 300)
  await db.query(`CREATE TRIGGER fail_replace BEFORE INSERT ON ${SHARED_SCHEME_TABLE}
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'simulated import failure'`)
  await assert.rejects(importSharedSchemes(pack, { mode: 'replace' }), /simulated import failure/)
  assert.deepEqual(await listSharedSchemes(), before)
}))
