import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { loadCatalog, tables } from './db-sync/catalog.mjs'
import { decide, inspect } from './db-sync/compare.mjs'

const data = loadCatalog()
const all = Object.keys(tables)

test('交接数据逐表归档，不包含用户、账号或登录表', () => {
  assert.equal(all.length, 20)
  assert.deepEqual(Object.keys(data).sort(), all.sort())
  assert.ok(data.character.every(r => ['impact','rpRegen','epRegen','energyRegen'].every(k => k in r.base_panel)))
  assert.ok(data.calculator_skills.some(r => r.nanoka_protected && r.skill_parameters))
  assert.ok(data.calculator_skills.some(r => r.skill_parameters))
  assert.ok(data.boss_info.some(r => r.defense === 952.8))
  assert.ok(data.changelog.some(r => r.version === '3.4.1'))
  assert.ok(data.site_info_section.find(r => r.panel_key === 'features').content.includes('角色计算器'))
})

test('同步数据中的怪物和临界推演关卡明细均保留精确防御', () => {
  const monsters = data.deduction_node.flatMap(({ layers_json }) => {
    const layers = typeof layers_json === 'string' ? JSON.parse(layers_json) : layers_json
    return Array.isArray(layers) ? layers.flatMap(layer => layer.monsters ?? []) : []
  })
  for (const rows of [data.boss_info, data.boss, monsters]) {
    assert.ok(rows.some(row => Number(row.defense) === 476.2))
    assert.ok(rows.some(row => Number(row.defense) === 952.8))
    assert.ok(rows.every(row => ![476, 477, 952, 953].includes(Number(row.defense))))
  }
})

test('采集、保护、精度、原始 JSON、编号和文案差异不会被相同行数掩盖', () => {
  const current = structuredClone(data)
  current.calculator_skills.find(r => r.nanoka_protected).nanoka_protected = 0
  current.calculator_skills.find(r => r.skill_parameters).skill_parameters = null
  current.boss_info.find(r => r.defense === 952.8).defense = 953
  current.character[0].raw_json = { ...current.character[0].raw_json, note: '本机未提交' }
  current.id_table[0].tid++
  current.site_info_section[0].content += '本机修改'
  const result = inspect(data, current)
  assert.notEqual(result.actualHash, result.expectedHash)
  assert.deepEqual(result.tables.character.changed[0].fields, ['raw_json'])
  assert.deepEqual(result.tables.calculator_skills.changed.flatMap(r => r.fields).sort(), ['nanoka_protected','skill_parameters'])
  for (const k of ['boss_info', 'site_info_section', 'id_table']) assert.equal(result.tables[k].changed.length, 1)
})

test('小数字符串、JSON 键序、时间和返回顺序不触发重写，重复业务主键必须报错', () => {
  const current = structuredClone(data)
  current.character.reverse()
  current.character[0].raw_json.updatedAt = '1990-01-01'
  current.boss[0].defense = String(current.boss[0].defense)
  current.calculator_skills[0].skill_types = JSON.stringify(current.calculator_skills[0].skill_types)
  const summary = inspect(data, current)
  assert.equal(summary.actions.length, 0)
  assert.equal(summary.actualHash, summary.expectedHash)
  current.changelog.push(current.changelog[0])
  assert.throws(() => inspect(data, current), /重复业务主键/)
})

test('首次有内容的本机和偏离上轮同步的库停在确认前，过时确认无效', () => {
  const args = { differences: true, confirmation: 'this' }
  assert.equal(decide(args), 'conflict')
  assert.throws(() => decide({ ...args, accept: 'other' }), /已变化/)
  assert.equal(decide({ ...args, accept: 'this' }), 'confirmed')
  assert.equal(decide({ ...args, lastVerified: true }), 'safe')
  assert.equal(decide({ ...args, empty: true }), 'safe')
  assert.equal(decide({ differences: false }), 'current')
})

test('对抗旧快照回退，当前采集字段完整性与角色面板定义一致', () => {
  const source = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url)))
  const skills = new Map(data.calculator_skills.map(row => [row.id, row]))
  for (const doc of source.skills) {
    const stored = skills.get(doc.id)
    const origin = doc.cloneRelationMode === 'follow' ? skills.get(doc.clonedFromSkillId) : stored
    assert.deepEqual(doc.skillParameters ?? null, origin.skill_parameters)
    assert.equal(!!doc.nanokaProtected, !!stored.nanoka_protected)
  }
  for (const row of data.character) {
    assert.ok(['energyRegen','rpRegen','epRegen'].filter(k => row.base_panel[k] > 0).length <= 1)
  }
})

test('拉取无更新也必须执行新版同步，数据库差异会让整条命令失败', () => {
  const entry = new URL('./db-sync/pull.mjs', import.meta.url)
  const script = `
    import child from 'node:child_process'
    import {syncBuiltinESMExports} from 'node:module'
    import assert from 'node:assert/strict'
    let merged = false
    child.execFileSync = (bin, args) => {
      assert.equal(bin, 'git')
      if (args[0] === 'merge') merged = true
      return ({
        'symbolic-ref': 'main', 'rev-parse': args[2] === '@{upstream}' ? 'origin/main' : 'abc',
        'remote': 'https://gitee.com/qzl2077/ZZZ-HP.git', 'ls-remote': 'abc refs/heads/main',
        'status': '', 'merge': 'Already up to date.', 'fetch': '', 'merge-base': '',
      })[args[0]]
    }
    child.spawnSync = (bin, args) => {
      assert(merged)
      assert.equal(bin, process.execPath)
      assert.deepEqual(args, ['scripts/db-sync.mjs', '--apply'])
      console.log('sync-called')
      return {status: 2}
    }
    syncBuiltinESMExports()
    await import(${JSON.stringify(entry.href)})
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stdout, /sync-called/)
  assert.match(result.stderr, /拉取未完成/)
})
