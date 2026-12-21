// 仅显式运行，要求本机 MySQL 和含旧提交的 Git 历史。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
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

async function withUpgradeFixture(check) {
  const database = 'zzz_upgrade_test_' + randomUUID().replaceAll('-', '')
  const env = { ...dotenv.parse(readFileSync(join(root, '.env'))), ...process.env }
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

test('共用方案中的非安全整数不能被四舍五入后写进备份或新表', () => withUpgradeFixture(async (db, _, run) => {
  await db.query('CREATE TABLE calculator_shared_scheme (id VARCHAR(64) PRIMARY KEY, dependencies JSON, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)')
  await db.query('INSERT INTO calculator_shared_scheme(id,dependencies) VALUES (?,?)', ['sample',
    '{"customSkills":[{"id":"c","agentId":"","damageType":"direct"}],"other":9007199254740993}'])
  const before = async () => (await db.query('SELECT CAST(dependencies AS CHAR) AS raw FROM calculator_shared_scheme'))[0][0].raw
  const original = await before()
  assert.match(original, /9007199254740993/)
  await assert.rejects(run(false), /calculator_shared_scheme.*安全整数/)
  await assert.rejects(run(true), /calculator_shared_scheme.*安全整数/)
  assert.equal(await before(), original)
  await db.query("UPDATE calculator_shared_scheme SET dependencies=JSON_SET(dependencies, '$.other', 9007199254740991)")
  assert.equal((await run(false)).sharedSchemes, 1)
  await db.query('ALTER TABLE calculator_shared_scheme ADD COLUMN payload JSON')
  await db.query('UPDATE calculator_shared_scheme SET payload=?', ['{"nested":[-9007199254740993]}'])
  await assert.rejects(run(false), /calculator_shared_scheme.*payload.*安全整数/)
  await assert.rejects(run(true), /calculator_shared_scheme.*payload.*安全整数/)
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
  const env = { ...dotenv.parse(readFileSync(join(root, '.env'))), ...process.env }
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
      const run = args => upgradeCalculatorDatabase(db, { database, apply: true, backup, ...args })
      await db.query("UPDATE calculator_skills SET note='local edit' WHERE id=?", [expected[0].id])
      const preview = await run({ apply: false })
      assert.equal(preview.skills, 1340)
      assert.equal(preview.converted, 1243)
      assert.equal(preview.sharedSchemes, 1)
      assert.equal(preview.columns.length, 2)
      await assert.rejects(run({ database: 'wrong' }), /目标库不符/)
      await assert.rejects(run({ backup: '' }), /--backup/)
      await assert.rejects(run({ backup: join(backup, 'verified.json') }), /EEXIST|ENOTDIR/)
      await db.query('RENAME TABLE calculator_damage_chains TO missing_chain')
      await assert.rejects(run(), /旧表不完整/)
      await db.query('RENAME TABLE missing_chain TO calculator_damage_chains')
      await db.query("UPDATE calculator_shared_scheme SET dependencies=JSON_SET(dependencies,'$.customSkills[0].agentId','unknown')")
      await assert.rejects(run(), /缺少所属角色或职业/)
      await db.query("UPDATE calculator_shared_scheme SET dependencies=JSON_SET(dependencies,'$.customSkills[0].agentId','yixuan')")
      await db.query('UPDATE calculator_zone_schemes SET priority = priority + 1')
      await assert.rejects(run(), /配置不符/)
      await db.query('UPDATE calculator_zone_schemes SET priority = priority - 1')
      await db.query('CREATE TABLE calculator_skills_t40_next (id INT)')
      await assert.rejects(run(), /候选表或备份表/)
      await db.query('DROP TABLE calculator_skills_t40_next')
      assert.deepEqual(await run({ apply: false }), preview)
      const cli = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/upgrade-calculator-db.mjs', '--database', database, ...args], {
        cwd: root, encoding: 'utf8', env: { ...process.env, DB_NAME: database, DB_HOST: options.host,
          DB_PORT: String(options.port), DB_USER: options.user, DB_PASSWORD: options.password },
      }))
      const result = cli('--apply', '--backup', backup)
      assert.deepEqual(result.pending, [])
      assert.equal(result.applied.converted, 1243)
      assert.equal(createHash('sha256').update(readFileSync(result.backup.file)).digest('hex'), result.backup.sha256)
      const saved = JSON.parse(readFileSync(result.backup.file))
      assert.equal(saved.tables.calculator_skills.filter(s => s.damage_type === 'direct').length, 1242)
      assert.equal(saved.tables.calculator_zone_definitions.length, 3)
      assert.equal(saved.tables.calculator_shared_scheme[0].dependencies.customSkills[0].damageType, 'direct')
      const [skills] = await db.query('SELECT id, damage_type, note FROM calculator_skills')
      assert.deepEqual(new Map(skills.map(s => [s.id, s.damage_type])), new Map(expected.map(s => [s.id, s.damageType])))
      assert.equal(skills.find(s => s.id === expected[0].id).note, 'local edit')
      const [[shared]] = await db.query('SELECT * FROM calculator_shared_scheme')
      assert.equal(shared.dependencies.customSkills[0].damageType, 'pierce')
      assert.equal(shared.dependencies.other, 3)
      assert.deepEqual(shared.payload, { untouched: 1 })
      assert.deepEqual(cli().pending, [])
      assert.equal((await run()).backup, undefined)
      for (const statement of readFileSync(result.rollback, 'utf8').trim().split(';\n')) await db.query(statement)
      assert.deepEqual(await run({ apply: false }), preview)
      const retry = await run()
      assert.deepEqual(retry.pending, [])
      for (const statement of readFileSync(retry.rollback, 'utf8').trim().split(';\n')) await db.query(statement)
      assert.deepEqual(await run({ apply: false }), preview)
    } finally { await db.end() }
  } finally {
    if (created) await admin.query('DROP DATABASE ??', [database])
    await admin.end()
    rmSync(backup, { recursive: true, force: true })
  }
})
