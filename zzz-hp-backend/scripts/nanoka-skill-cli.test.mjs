import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { stableSkillId } from '../src/services/nanoka/nanokaSkillMapper.js'

const backend = new URL('../', import.meta.url)
const agent = { id: 't37-cli-nanoka', name: '采集核对角色', element: '电' }
const idFor = key => stableSkillId(agent.id, key, '伤害倍率')
const descriptions = [
  ['普通攻击：可更新', 'fixture-a', 31000],
  ['普通攻击：只匹配到保护条目', 'fixture-protect', 45000],
  ['普通攻击：新增', 'fixture-new', 61000],
].map(([name, key, main]) => ({ name, param: [{ name: '伤害倍率', param: { [key]: { main } } }] }))
const stored = [
  { id: idFor('fixture-a'), name: descriptions[0].name, creation_source: 'nanoka', note: '独立维护备注' },
  { id: 'saved-clone-id', name: descriptions[0].name, creation_source: 'clone', note: '同名副本' },
  { id: idFor('fixture-protect'), name: descriptions[1].name, creation_source: 'manual', note: '受保护内容' },
].map(row => ({
  agent_id: agent.id, damage_type: 'direct', skill_types: '["basic"]',
  base_mult: 100, multiplier_correction_percent: 73, is_polar_disorder: 0,
  settlement_mult: 0, intrinsic_multipliers: '{"settlementDmgMult":0}', mult_source: 'nanoka',
  damage_percentage: 10000, damage_percentage_growth: 0,
  multiplier_mode: 'growth', multiplier_talent_level_key: 'basic', definition_revision: 'cli-before',
  ...row,
}))

function isolateCli(mysql, fixture) {
  const rows = new Map(fixture.stored.map(row => [row.id, { ...row }]))
  const { agent, descriptions } = fixture
  globalThis.fetch = async input => {
    const url = new URL(String(input))
    let body
    if (url.pathname === '/manifest.json') body = { zzz: { latest: 'fixture' } }
    else if (url.pathname === '/zzz/fixture/character.json') body = { 777: { code: agent.id, zh: agent.name } }
    else if (url.pathname === '/zzz/fixture/zh/character/777.json') body = {
      skill: { basic: { description: descriptions } },
    }
    else throw new Error('未接收夹具以外的网络请求 ' + url.pathname)
    return new Response(JSON.stringify(body))
  }
  const query = async (sql, params = []) => {
    const stmt = String(sql).trim().replace(/\s+/g, ' ')
    if (/^SELECT/i.test(stmt)) {
      if (/FROM .character./i.test(stmt)) return [[agent]]
      if (/FROM .?calculator_skills/i.test(stmt)) {
        const result = /\bWHERE .?id.?\s*=\s*\?/i.test(stmt)
          ? [rows.get(params[0])].filter(Boolean) : [...rows.values()]
        return [result.map(row => ({ ...row }))]
      }
      return [[]]
    }
    const insert = /^INSERT INTO .?calculator_skills.?\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i.exec(stmt)
    if (insert) {
      if (String(params[0]).startsWith('sk-public-anomaly-')) return [{ affectedRows: 1 }]
      const columns = insert[1].split(',').map(value => value.trim())
      const args = [...params]
      const written = Object.fromEntries(insert[2].split(',').map((token, index) => {
        const value = token.trim()
        if (value === '?') return [columns[index], args.shift()]
        if (value === '0') return [columns[index], 0]
        throw new Error('隔离 CLI INSERT 形状未知 ' + stmt)
      }))
      rows.set(written.id, { ...rows.get(written.id), ...written })
      console.log('WRITE ' + JSON.stringify({ id: written.id, row: rows.get(written.id) }))
      return [{ affectedRows: 1 }]
    }
    const update = /^UPDATE .?calculator_skills.?\s+SET (.+) WHERE id = \?$/i.exec(stmt)
    if (update) {
      const changes = Object.fromEntries(update[1].split(',').map((column, index) => [column.trim().split(/\s*=/)[0], params[index]]))
      const id = params.at(-1)
      assertRow(id)
      Object.assign(rows.get(id), changes)
      console.log('WRITE ' + JSON.stringify({ id, row: rows.get(id), columns: Object.keys(changes) }))
      return [{ affectedRows: 1 }]
    }
    if (/^(CREATE|ALTER|DELETE|UPDATE)\b/i.test(stmt)) return [{ affectedRows: 0 }]
    throw new Error('未接收夹具以外的 SQL ' + stmt)
  }
  function assertRow(id) {
    if (!rows.has(id)) throw new Error('目标行缺失 ' + id)
  }
  const connection = { query, execute: query, beginTransaction: async () => {}, commit: async () => {},
    rollback: async () => {}, release: () => {}, end: async () => {} }
  mysql.createPool = () => ({ ...connection, getConnection: async () => connection })
}

function runCli(flags) {
  const mysqlUrl = new URL('node_modules/mysql2/promise.js', backend).href
  const stub = '(' + isolateCli.toString() + ')((await import(' + JSON.stringify(mysqlUrl)
    + ')).default,' + JSON.stringify({ agent, descriptions, stored }) + ')'
  const preload = 'data:text/javascript;base64,' + Buffer.from(stub).toString('base64')
  const script = fileURLToPath(new URL('scripts/import-nanoka-skills.mjs', backend))
  const result = spawnSync(process.execPath, ['--import', preload, script, '--agent', agent.id, ...flags], {
    cwd: fileURLToPath(backend),
    env: { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '1', FORCE_COLOR: '0' },
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  return { ...result, writes: result.stdout.split(/\r?\n/).filter(line => line.startsWith('WRITE '))
    .map(line => JSON.parse(line.slice('WRITE '.length))) }
}

test('K6 CLI 从真实 --write 入口只更新 Nanoka 并新增，保留同名克隆和仅匹配到的自建条目', () => {
  const dryRun = runCli([])
  assert.equal(dryRun.status, 0, dryRun.stderr)
  assert.deepEqual(dryRun.writes, [])
  const result = runCli(['--write'])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /受保护招式/)
  assert.deepEqual(result.writes.map(entry => entry.id).sort(), [idFor('fixture-a'), idFor('fixture-new')].sort())
  const eligible = result.writes.find(entry => entry.id === idFor('fixture-a'))
  assert.equal(eligible.row.base_mult, 310)
  assert.equal(eligible.row.note, '独立维护备注')
  assert.equal(eligible.row.multiplier_correction_percent, 73)
  assert.equal(eligible.row.is_polar_disorder, 0)
  assert.deepEqual(JSON.parse(eligible.row.intrinsic_multipliers), { settlementDmgMult: 0 })
  assert.ok(!eligible.columns.includes('note'), '倍率覆写只更新允许的列')
  const added = result.writes.find(entry => entry.id === idFor('fixture-new')).row
  assert.equal(added.base_mult, 610)
  assert.equal(added.creation_source, 'nanoka')
  assert.equal(added.multiplier_talent_level_key, 'basic')
  assert.equal(added.multiplier_correction_percent, 100)
  assert.equal(added.is_polar_disorder, 0)
})
