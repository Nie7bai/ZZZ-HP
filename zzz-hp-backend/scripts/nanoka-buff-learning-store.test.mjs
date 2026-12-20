import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createLearningService } from '../src/services/nanoka/nanokaBuffLearningService.js'

const empty = async () => ({ agents: [], wengines: [], skills: [] })
const create = (directory, options) => createLearningService({ snapshot: empty, directory, singleWriter: true, ...options })
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'nanoka-learning-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, service: create(directory), file: join(directory, 'nanoka-learning.json') }
}
let n = 0
function request(meta, extra) {
  return { id: 'learning-' + ++n, revision: meta.revision, version: meta.version, ...extra }
}
function source(id, value, text = '装备者的暴击几率上升' + value + '%') {
  return { doc: { kind: 'wengine', objectId: id, slot: 'refinement-1', name: id, raw: text },
    fragment: text, start: 0, end: text.length, before: [{ id: 'pred', stat: 'critDmg', kind: 'fixed', value }] }
}
async function correction(service, src, patch) {
  const meta = await service.query(src)
  return request(meta, { ...src, action: 'correct', child: 'pred', focus: 'manual',
    sourceVersion: meta.sourceVersion, fields: ['stat'], reason: '已核实属性，未核实其他字段',
    after: [{ id: 'manual', stat: 'critRate', kind: 'fixed', value: 42, note: '非教学字段' }], ...patch })
}

test('普通查询无写入，第一次确认可检索，两份独立证据只建议核实字段，撤销立即失效', async (t) => {
  const { service, directory, file } = await fixture(t)
  const a = source('甲', 10), b = source('乙', 15), current = source('丙', 25)
  const one = await correction(service, a)
  assert.deepEqual(await readdir(directory), [])
  await service.change('feedback', one)
  const first = await create(directory).query(current)
  assert.equal(first.examples[0].name, '甲')
  assert.equal(first.differences.length, 0)
  assert.ok(!(await readFile(file, 'utf8')).includes('非教学字段'))
  const two = await correction(service, b)
  await service.change('feedback', two)
  const result = await service.query(current)
  assert.deepEqual(result.differences.map((d) => [d.field, d.proposed, d.old, d.sources]),
    [['stat', 'critRate', 'critDmg', 2]])
  assert.equal(result.automatic, false)
  const batch = await service.batch()
  const rule = batch.entries.find((e) => e.field === 'stat')
  const review = request(batch, { target: rule.key, ruleVersion: rule.version, verdict: '缩小范围', reason: '限制音擎' })
  await service.change('review', review)
  const after = await create(directory).batch()
  assert.equal(after.entries[0].review.verdict, '缩小范围')
  assert.deepEqual((await service.query(current)).differences, [])
  await service.change('revoke', request(after, { target: one.id }))
  assert.equal((await create(directory).query(current)).differences.length, 0)
  assert.equal((await service.batch()).history.find((e) => e.id === one.id).active, false)
})

test('两页交错只提交一份，重复请求幂等，编号冲突和旧页均拒绝', async (t) => {
  const { service, directory } = await fixture(t)
  const a = await correction(service, source('A', 5))
  const b = await correction(service, source('B', 15))
  const [result, second] = await Promise.allSettled([service.change('feedback', a), service.change('feedback', b)])
  assert.equal(result.status, 'fulfilled')
  assert.equal(second.reason.status, 409)
  assert.equal((await create(directory).change('feedback', a)).duplicate, true)
  await assert.rejects(service.change('feedback', { ...a, reason: '偷换内容' }), /编号/)
  await assert.rejects(service.change('feedback', b), /更新/)
  assert.equal((await create(directory).batch()).history.length, 1)
})

test('首次和后续提交中断不留半份，保持版本，可原请求重试；文件损坏须保留原件再显式恢复', async (t) => {
  const { service, directory, file } = await fixture(t)
  const broken = create(directory, { beforeReplace: () => { throw Error('模拟中断') } })
  const a = await correction(service, source('甲', 5))
  await assert.rejects(broken.change('feedback', a), /模拟中断/)
  assert.deepEqual(await readdir(directory), [])
  await service.change('feedback', a)
  const b = await correction(service, source('乙', 7))
  await assert.rejects(broken.change('feedback', b), /模拟中断/)
  assert.equal((await create(directory).batch()).history.length, 1)
  await create(directory).change('feedback', b)
  const after = await service.batch()
  assert.equal(after.history.length, 2)
  await writeFile(file, '{corrupt')
  const failed = await service.batch()
  assert.equal(failed.writable, false)
  assert.equal(failed.history.length, 0)
  assert.ok(failed.recovery)
  await assert.rejects(service.change('feedback', b), /不可用/)
  await assert.rejects(service.recover('stale'), /变化/)
  await service.recover(failed.recovery)
  assert.equal((await create(directory).batch()).history.length, 1)
  const copy = (await readdir(directory)).find((s) => s.includes('damaged-'))
  assert.equal(await readFile(join(directory, copy), 'utf8'), '{corrupt')
  await assert.rejects(service.recover(failed.recovery), /变化/)
})

test('最新版含撤销时损坏，恢复前一版只读历史，不能恢复旧票或用旧请求自动重交', async (t) => {
  const { service, file, directory } = await fixture(t)
  const a = await correction(service, source('甲', 8))
  await service.change('feedback', a)
  await service.change('feedback', await correction(service, source('乙', 12)))
  await service.change('revoke', request(await service.batch(), { target: a.id }))
  await writeFile(file, 'invalid')
  await service.recover((await service.status()).recovery)
  const reopened = create(directory)
  assert((await reopened.batch()).history.every((e) => e.archived && !e.active))
  assert.deepEqual((await reopened.query(source('丙', 17))).differences, [])
  await assert.rejects(reopened.change('feedback', a), /归档/)
  await reopened.change('feedback', await correction(reopened, source('乙', 12)))
  assert.equal((await reopened.query(source('丙', 17))).examples.length, 1)
})

test('明示补录、误提和特殊处理分开，保留拆分子项，特殊处理不投票', async (t) => {
  const { service, file } = await fixture(t)
  for (const [action, id] of [['miss', '甲'], ['false', '乙'], ['special', '丙']]) {
    const payload = await correction(service, source(id, id.charCodeAt(0)), {
      action, fields: action === 'special' ? [] : ['stat'], after: [{ id: 'manual', stat: 'critRate' }, { id: 'second', stat: 'critDmg' }],
    })
    await service.change('feedback', payload)
  }
  const { events } = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(events[0].after.length, 2)
  const batch = await service.batch()
  const rule = batch.entries.find((r) => r.field === 'stat')
  assert.equal(rule.sources, 1)
  assert.equal(rule.eligible, false)
  assert.equal(rule.counterexamples.length, 1)
  assert.equal((await service.query(source('新', 25))).differences[0].proposed, null)
})

test('错位、字段越界、源版本改变、写入停用及非单机配置均拒绝', async (t) => {
  const { service, directory } = await fixture(t)
  const a = await correction(service, source('甲', 1))
  for (const patch of [{ start: 1 }, { fields: ['note'] }, { fields: [] }, { sourceVersion: 'old' },
    { after: [{ id: 'manual', stat: 'absent' }] }, { before: [] }, { action: 'special', fields: ['stat'] }]) {
    await assert.rejects(service.change('feedback', { ...a, ...patch }))
  }
  for (const off of [create(), create(directory, { singleWriter: false }), create(process.cwd())]) {
    assert.equal((await off.status()).writable, false)
    await assert.rejects(off.change('feedback', a))
  }
  assert.deepEqual(await readdir(directory), [])
  await service.change('feedback', a)
  assert.equal((await create(directory, { singleWriter: false }).batch()).history.length, 0)
  assert.equal((await create(directory).batch()).history.length, 1)
})
