import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const backend = new URL('../', import.meta.url)
const template = {
  agentId: 'fixture-cli', source: 'preset', name: '招式', damageType: 'normal',
  skillTypes: ['basic'], baseMult: 250, creationSource: 'manual', cloneRelationMode: 'none',
  multiplierMode: 'fixed', multiplierTalentLevelKey: null, clonedFromSkillId: null, cloneSourceRevision: null,
}
const source = { ...template, id: 'fixture-a', definitionRevision: 'from-bundle-a' }
const follow = { ...template, id: 'fixture-b', clonedFromSkillId: source.id,
  definitionRevision: 'from-bundle-b', creationSource: 'clone', cloneRelationMode: 'follow' }
const once = { ...follow, id: 'fixture-c', definitionRevision: 'from-bundle-c',
  cloneRelationMode: 'snapshot', cloneSourceRevision: source.definitionRevision }
const missingFollow = { ...follow, id: 'fixture-d', definitionRevision: 'from-bundle-d', clonedFromSkillId: 'removed' }
const missingOnce = { ...once, id: 'fixture-e', definitionRevision: 'from-bundle-e', clonedFromSkillId: 'removed' }

function injectMemoryConnection(mysqlModule) {
  const { default: mysql } = mysqlModule
  const skills = new Map()
  const groups = new Map()
  const query = async (sql, params = []) => {
    const stmt = String(sql).trim().replace(/\s+/g, ' ')
    if (stmt === 'SELECT DATABASE() AS db') return [[{ db: process.env.DB_NAME || 'zzz' }]]
    if (stmt.startsWith('SELECT element FROM')) return [[{ element: '火' }]]
    if (stmt.startsWith('INSERT INTO calculator_skill_groups')) {
      const [agent_id, name, note, members, id] = params
      if (id === 'fail') throw Error('injected group write failure')
      groups.set(id, { id, agent_id, name, note, members })
      console.log('GROUP_WRITE ' + id)
    }
    if (stmt.includes('calculator_skill_groups WHERE')) return [[groups.get(params[0])].filter(Boolean)]
    if (/^SELECT COUNT/i.test(stmt)) return [[{ c: /calculator_skills/.test(stmt) ? skills.size : 0 }]]
    if (/^SELECT.*\sFROM .?calculator_skills/i.test(stmt)) {
      const candidates = /\bWHERE .?id.?\s*=\s*\?/i.test(stmt)
        ? [skills.get(params[0])].filter(Boolean)
        : [...skills.values()]
      return [candidates.map(row => ({ ...row }))]
    }
    const insert = /^INSERT INTO .?calculator_skills.?\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i.exec(stmt)
    if (insert) {
      if (String(params[0]).startsWith('sk-public-anomaly-')) return [{ affectedRows: 1 }]
      const columns = insert[1].split(',').map(field => field.trim().replaceAll(String.fromCharCode(96), ''))
      const values = [...params]
      const row = Object.fromEntries(insert[2].split(',').map((token, index) => {
        const value = token.trim()
        if (value === '?') return [columns[index], values.shift()]
        if (/^\d+$/.test(value)) return [columns[index], Number(value)]
        throw new Error('无法模拟招式列值 ' + value)
      }))
      skills.set(row.id, { ...skills.get(row.id), ...row })
      console.log('SKILL_WRITE ' + JSON.stringify({ kind: 'insert', row }))
      return [{ affectedRows: 1 }]
    }
    if (/^DELETE FROM .?calculator_skills.?(?:$|\s)/i.test(stmt) && !/WHERE id IN/i.test(stmt)) {
      console.log('SKILL_WRITE ' + JSON.stringify({ kind: 'delete', sql: stmt }))
      if (!/WHERE/i.test(stmt)) skills.clear()
      else if (params.length) skills.delete(params[0])
      return [{ affectedRows: 1 }]
    }
    if (/^UPDATE .?calculator_skills/i.test(stmt)) {
      console.log('SKILL_WRITE ' + JSON.stringify({ kind: 'update', sql: stmt, params }))
      return [{ affectedRows: 1 }]
    }
    if (/^(SELECT|SHOW)/i.test(stmt)) return [[]]
    return [{ affectedRows: 1 }]
  }
  const conn = { query, execute: query, beginTransaction: async () => {}, commit: async () => console.log('TX_COMMIT'),
    rollback: async () => console.log('TX_ROLLBACK'), release: () => {}, end: async () => {},
  }
  mysql.createConnection = async () => conn
  mysql.createPool = () => ({ ...conn, getConnection: async () => conn })
}

function runCli(t, snapshot, flags = []) {
  const directory = mkdtempSync(join(tmpdir(), 'zzz-clone-cli-'))
  const file = join(directory, 'data.json')
  t.after(() => { unlinkSync(file); rmdirSync(directory) })
  writeFileSync(file, JSON.stringify(snapshot), 'utf8')
  const mysqlUrl = new URL('node_modules/mysql2/promise.js', backend).href
  const preload = 'data:text/javascript;base64,' + Buffer.from(
    '(' + injectMemoryConnection.toString() + ')(await import(' + JSON.stringify(mysqlUrl) + '))',
  ).toString('base64')
  const cliScript = fileURLToPath(new URL('scripts/import-calculator-buffs.mjs', backend))
  const result = spawnSync(process.execPath, ['--import', preload, cliScript, '--file', file, ...flags], {
    cwd: fileURLToPath(backend),
    env: { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '1' },
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  const writes = result.stdout.split(/\r?\n/).filter(line => line.startsWith('SKILL_WRITE '))
    .map(line => JSON.parse(line.slice('SKILL_WRITE '.length)))
  return { ...result, writes }
}

test('K12 CLI 正常写入忽略源的行序，保留 A、两种副本和缺源副本的版本', (t) => {
  const entries = [follow, missingFollow, once, missingOnce, source]
  const result = runCli(t, { skills: entries })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.writes.filter(write => write.kind === 'insert').length, entries.length)
  const storage = new Map(result.writes.filter(write => write.kind === 'insert').map(write => [write.row.id, write.row]))
  for (const entry of entries) {
    const row = storage.get(entry.id)
    assert.equal(row.definition_revision, entry.definitionRevision)
    assert.equal(row.clone_relation_mode, entry.cloneRelationMode)
    assert.equal(row.cloned_from_skill_id, entry.clonedFromSkillId)
    assert.equal(row.clone_source_revision, entry.cloneSourceRevision)
  }
})

test('K12 CLI --replace 的无效关系在写入或清空招式表前拒绝', (t) => {
  const bad = { ...follow, id: 'self-reference', clonedFromSkillId: 'self-reference' }
  const payload = {
    agents: Array.from({ length: 20 }, (_, index) => ({ id: 'fixture-agent-' + index })),
    bangboos: [], driveDiscs: [], wengines: [], damageEventModes: [], skillGroups: [],
    skills: [source, bad],
  }
  const result = runCli(t, payload, ['--replace'])
  assert.equal(result.status, 1, result.stderr)
  assert.deepEqual(result.writes, [])
  assert.match(result.stderr, /招式|克隆/)
})

test('K7 CLI 实际写入事件模式、百分数修正、极性并保留启用的零决算', (t) => {
  const event = {
    ...source,
    id: 'fixture-mode-event',
    damageType: 'disorder',
    skillTypes: [],
    multiplierMode: 'event',
    baseMult: 0,
    multiplierCorrectionPercent: 3,
    isPolarDisorder: true,
    intrinsicMultipliers: { settlementDmgMult: 0 },
  }
  const result = runCli(t, { skills: [event] })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.writes.length, 1)
  const { row } = result.writes[0]
  assert.equal(row.multiplier_mode, 'event')
  assert.equal(row.base_mult, 0)
  assert.equal(row.multiplier_correction_percent, 3)
  assert.equal(row.is_polar_disorder, 1)
  assert.deepEqual(JSON.parse(row.intrinsic_multipliers), { settlementDmgMult: 0 })
})

test('K7 CLI 第二条事件倍率非法时整批未写入', (t) => {
  const second = { ...source, id: 'fixture-mode-invalid', multiplierMode: 'event' }
  const result = runCli(t, { skills: [source, second] })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /事件模式倍率必须为 0/)
  assert.deepEqual(result.writes, [])
})

test('命令行按快照原编号创建组，第二组出错时招式与组全部回滚', t => {
  const group = { id: 'first', agentId: source.agentId, name: '组', members: [{ skillId: source.id, order: 0, count: 2 }] }
  const batch = { skills: [source], skillGroups: [group] }
  const result = runCli(t, batch)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /GROUP_WRITE first[\s\S]*TX_COMMIT/)
  const broken = runCli(t, { ...batch, skillGroups: [group, { ...group, id: 'fail' }] })
  assert.notEqual(broken.status, 0)
  assert.match(broken.stderr, /injected group write failure/)
  assert.match(broken.stdout, /TX_ROLLBACK/)
  assert.doesNotMatch(broken.stdout, /TX_COMMIT/)
  const invalid = runCli(t, { ...batch, skillGroups: [{ ...group, members: [] }] }, ['--dry-run'])
  assert.notEqual(invalid.status, 0)
})
