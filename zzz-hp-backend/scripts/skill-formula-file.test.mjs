import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('独立文件升级拒绝无关字段的超界整数，边界内正常转换', t => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-formula-file-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const input = join(dir, 'in.json')
  const out = join(dir, 'out.json')
  const convert = () => spawnSync(process.execPath, [join(import.meta.dirname, 'migrate-skill-formulas.mjs'),
    '--file', input, '--out', out], { encoding: 'utf8' })
  const raw = '{"agents":[],"skills":[{"id":"p","agentId":"","damageType":"direct"}],"other":[9007199254740993]}'
  writeFileSync(input, raw)
  const rejected = convert()
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /安全整数/)
  assert.equal(existsSync(out), false)
  assert.equal(readFileSync(input, 'utf8'), raw)
  writeFileSync(input, raw.replace('993]', '991]'))
  assert.equal(convert().status, 0)
  const converted = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(converted.other[0], Number.MAX_SAFE_INTEGER)
  assert.equal(converted.skills[0].damageType, 'normal')
})
