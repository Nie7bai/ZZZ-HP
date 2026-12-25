// 显式运行的 MySQL 往返测试。连接已有的本机实例，所有修改仅限本轮新建的随机测试库。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
import { loadCatalog } from './catalog.mjs'
import { synchronize } from './synchronize.mjs'

test('空库、旧结构、同版本重试、冲突、并发和跨表事务回滚', async () => {
  const database = 'zzz_sync_test_' + randomUUID().replaceAll('-', '')
  const host = process.env.DB_HOST || '127.0.0.1'
  assert.ok(['localhost','127.0.0.1','::1'].includes(host))
  const env = { ...dotenv.parse(readFileSync(new URL('../../.env', import.meta.url))), ...process.env }
  const options = { host, port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD,
    charset: 'utf8mb4', dateStrings: true }
  const admin = await mysql.createConnection(options)
  const connect = () => mysql.createConnection({ ...options, database })
  const directory = mkdtempSync(join(tmpdir(), 'zzz-sync-test-'))
  const expected = loadCatalog()
  const job = { connect, directory, source: { commit: 'fixture-1' }, expected, apply: true }
  let created = false
  try {
    await admin.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [database])
    created = true
    const first = await synchronize(job)
    assert.equal(first.decision, 'verified')
    assert.equal(first.migrations.length, 20)
    assert.equal((await synchronize(job)).writes, 0)
    const testDb = await connect()
    try {
      const [[identity]] = await testDb.query('SELECT DATABASE() AS name')
      assert.equal(identity.name, database)
      const next = structuredClone(expected)
      next.site_info_section[0].content += ' 更新'
      const change = await synchronize({ ...job, expected: next, source: { commit: 'fixture-2' } })
      assert.equal(change.writes, 1)
      assert.equal(change.decision, 'verified')
      await testDb.query('ALTER TABLE boss_info MODIFY COLUMN defense INT UNSIGNED NOT NULL DEFAULT 0')
      await testDb.query('ALTER TABLE calculator_skills DROP COLUMN skill_parameters, DROP COLUMN nanoka_protected')
      await testDb.query('DELETE FROM changelog WHERE version=?', ['3.4.1'])
      const conflict = await synchronize(job)
      assert.equal(conflict.decision, 'conflict')
      assert.equal(conflict.writes, 0)
      assert.equal(conflict.migrations.length, 3)
      assert.equal(conflict.tables.changelog.missing.length, 1)
      await testDb.query("UPDATE site_info_section SET content = '本机改动' WHERE panel_key='legal'")
      await assert.rejects(synchronize({ ...job, accept: conflict.confirmation }), /确认码已变化/)
      const retry = await synchronize(job)
      const fixed = await synchronize({ ...job, accept: retry.confirmation })
      assert.equal(fixed.actualHash, first.actualHash)
      const saved = JSON.parse(readFileSync(fixed.backup.file, 'utf8'))
      assert.equal(saved.tables.site_info_section.find(x => x.panel_key === 'legal').content, '本机改动')
      assert.equal((await synchronize(job)).writes, 0)
      const changed = structuredClone(next)
      changed.character[0].note = '事务内测试'
      const pending = { ...job, expected: changed, source: { commit: 'fixture-3' } }
      await testDb.query("CREATE TRIGGER reject_site BEFORE UPDATE ON site_info_section FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test-failure'")
      await assert.rejects(synchronize(pending), /test-failure/)
      await testDb.query('DROP TRIGGER reject_site')
      assert.equal((await synchronize(job)).writes, 0)
      const after = await synchronize({ ...job, apply: false })
      assert.equal(after.actualHash, first.expectedHash)
      await assert.rejects(synchronize({ ...pending, onBackup: () =>
        testDb.query("UPDATE site_info_section SET content = '并发编辑' WHERE panel_key='about'")
      }), /并发编辑/)
      const race = await synchronize(job)
      assert.equal(race.decision, 'conflict')
      assert.equal(race.tables.site_info_section.changed.length, 1)
      assert.equal(race.tables.character.changed.length, 0)
      console.log('业务摘要', first.actualHash, '写入', first.writes, '旧库修复', fixed.writes)
    } finally { await testDb.end() }
  } finally {
    if (created && /^zzz_sync_test_[a-f0-9]{32}$/.test(database)) await admin.query('DROP DATABASE ??', [database])
    await admin.end()
  }
})
