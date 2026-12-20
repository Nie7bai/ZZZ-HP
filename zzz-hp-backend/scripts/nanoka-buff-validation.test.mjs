import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLearningService } from '../src/services/nanoka/nanokaBuffLearningService.js'
import { scoreFixed } from '../src/services/nanoka/nanokaBuffValidation.js'
import { planBuffApply, smartMergeParse, applyBuffItems } from '../src/services/nanokaBuffService.js'

const snapshot = async () => ({ agents: [], wengines: [], skills: [] })
let sequence = 0
const next = () => 'operation-' + ++sequence
const text = (n) => '装备者的暴击几率上升' + n + '%'
const effect = (value) => ({ kind: 'fixed', stat: 'critRate', value, applyTarget: 'self' })
const request = (status, fields) => ({ ...fields, id: next(), version: status.version, revision: status.revision })
const doc = (id, value) => ({ kind: 'wengine', objectId: id, name: id, slot: 'fixed', raw: text(value) })
const item = (n, negative = false) => {
  const id = '样例' + n
  return { objectId: id, name: id, origin: '独立出处' + n, slot: 'fixed',
    raw: (negative ? '仅在[特殊技]命中后，' : '') + text(n),
    expected: negative ? null : { ...effect(n), unit: '%' }, reason: negative ? '有触发条件' : '全句只增加自身暴击率' }
}
const blind = (n) => [item(n), item(n + 1), item(n + 2, true)]
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'nanoka-validation-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const open = () => createLearningService({ directory, singleWriter: true, snapshot })
  const service = open()
  return { directory, open, service }
}
async function teach(service, n, patch = {}) {
  const document = doc('学习' + n, n)
  const input = { doc: document, start: 0, end: document.raw.length, fragment: document.raw, before: [] }
  const state = await service.query(input)
  const data = request(state, { ...input, sourceVersion: state.sourceVersion, action: 'miss',
    fields: ['stat', 'kind', 'applyTarget', 'value'], reason: '核实整句固定暴击率', child: 'manual', focus: 'gain',
    after: [{ id: 'gain', ...effect(n) }], ...patch })
  await service.change('feedback', data)
  return data.id
}
const change = async (service, action, fields) => {
  const payload = request(await service.status(), fields)
  await service.change(action, payload)
  return payload.id
}
async function train(service) {
  const votes = []
  for (const n of [11, 12, 13]) votes.push(await teach(service, n))
  const rule = (await service.batch()).cards.find((c) => c.field === 'stat')
  assert.equal(rule.verified, 3)
  assert.equal(rule.ready, true)
  return { votes, target: rule.key, ruleVersion: rule.version, slot: rule.slot }
}
async function validate(service, rule, cases = blind(21)) {
  return change(service, 'validate', { ...rule, blind: true, cases })
}
const approve = (service, rule) => change(service, 'review',
  { ...rule, verdict: '通过', reason: '独立核对条件和结算' })
const release = (service, mode, ids) => change(service, 'release', { mode, ids, reason: '独立验收与复核' })
const getPredictions = async (service, n = 37, patch = {}) => (await service.prefill({
  kind: 'wengine', objectId: 'target', name: '目标', items: [{ slot: 'fixed', raw: text(n) }], ...patch,
})).predictions
const enabled = async (service) => {
  const rule = await train(service)
  const id = await validate(service, rule)
  await approve(service, rule)
  await release(service, 'enable', [id])
  return { ...rule, id }
}
async function draft(service) {
  const [prediction] = await getPredictions(service)
  const { keyword, proof } = prediction
  return { kind: 'wengine', id: 'target', dryRun: true, rows: [{
    key: 'auto', effect: { ...keyword.layerC, id: 'auto' }, keywordSlots: keyword.slots, slot: 'fixed',
    source: 'fixed', containerIndex: null, rawText: text(37), learning: proof,
    block: { id: 'nanoka-fixed', name: '基础', note: text(37), enabledDefault: true },
  }] }
}
// 正式操作只用内存回调和纯规划器。没有数据库、正式写入函数或真实登录信息。
function submit(service, input, write, local = { name: '目标' }) {
  return service.withApply(input, async (verify) => {
    verify(local, planBuffApply({ kind: input.kind, local, rows: input.rows }))
    if (!input.dryRun) await write?.()
    return { dryRun: input.dryRun }
  })
}
test('完整证据和盲评独立，通过前保持关闭，停用后不改变基础结果', async (t) => {
  const { service, open, directory } = await fixture(t)
  assert.deepEqual(await getPredictions(service), [])
  assert.deepEqual(await readdir(directory), [])
  const rule = await train(service)
  const id = await validate(service, rule)
  const { report } = (await service.batch()).cards.find((c) => c.key === rule.target).history[0]
  assert.equal(report.passed, true, JSON.stringify(report))
  assert.equal(report.before.missing, 2)
  assert.equal(report.before.precision, null)
  assert.equal(report.after.correct, 2)
  assert.equal(report.after.net, 2)
  assert(report.boundary.length >= 12 && report.boundary.every((r) => r.passed))
  await assert.rejects(release(service, 'enable', [id]), /复核/)
  await approve(service, rule)
  assert.deepEqual(await getPredictions(service), [])
  await release(service, 'enable', [id])
  assert.equal((await getPredictions(open()))[0].keyword.layerC.value, 37)
  assert.deepEqual(await getPredictions(service, 37, { kind: 'agent', items: [{ slot: 'core', raw: text(37) }] }), [])
  assert.deepEqual(await getPredictions(service, 37, { items: [{ slot: 'refinement-1', raw: text(37) }] }), [])
  assert.deepEqual(await getPredictions(service, 37, { items: [{ slot: 'fixed', raw: text(37) + '，持续5秒' }] }), [])
  const input = await draft(service)
  const old = smartMergeParse({ rows: [{ key: 'auto', effect: effect(80), dirty: { value: true } }],
    keywords: [{ key: 'auto', slots: input.rows[0].keywordSlots, anchors: { ok: true } }] })
  assert.equal(old.rows[0].effect.value, 80)
  assert(old.conflicts.length)
  await release(service, 'disable', [id])
  assert.deepEqual(await getPredictions(service), [])
})

test('复用同一对象、学习文本、旧验收、伪造版本或缺反例均拒绝，失败不能调完重用答案', async (t) => {
  const { service } = await fixture(t)
  const rule = await train(service)
  for (const overlap of [
    { objectId: '学习11' }, { objectId: '样例22' }, { origin: '独立出处22' }, { raw: text(11) },
    { raw: text(22).replace('上升', ' 上升 ') },
  ]) {
    const cases = blind(21)
    Object.assign(cases[0], overlap)
    await assert.rejects(validate(service, rule, cases), /重复/)
  }
  await assert.rejects(validate(service, { ...rule, ruleVersion: 'fake' }), /版本/)
  await assert.rejects(validate(service, rule, [item(17), item(18), item(19)]), /抵充/)
  const bad = blind(21)
  bad[0].expected.applyTarget = 'team'
  const id = await validate(service, rule, bad)
  const card = (await service.batch()).cards.find((c) => c.key === rule.target)
  assert.equal(card.history[0].report.after.wrong, 1)
  assert.equal(card.history[0].report.after.missing, 1)
  await approve(service, rule)
  await assert.rejects(release(service, 'enable', [id]), /复核/)
  await assert.rejects(validate(service, rule, blind(21)), /重复/)
})

test('无关变更允许确认，预览核对内容、来源、作用限制和正式计划，一次性确认不产生学习事件', async (t) => {
  const { service, directory } = await fixture(t)
  await enabled(service)
  const input = await draft(service)
  const path = join(directory, 'nanoka-learning.json')
  const prior = await readFile(path, 'utf8')
  const preview = await submit(service, input)
  assert.equal(await readFile(path, 'utf8'), prior)
  const confirm = { ...input, dryRun: false, learningPreview: preview.learningPreview }
  let writes = 0
  const write = () => { writes++ }
  for (const mutate of [
    (r) => { r.effect.value = 50 }, (r) => { r.effect.applyTarget = 'team' },
    (r) => { r.effect.conditions = { damageTypes: ['disorder'] } },
    (r) => { r.slot = 'refinement-1' }, (r) => { r.learning.version = 'forged' },
    (r) => { r.rawText = text(90) }, (r) => { r.block.name = '新名称' },
  ]) {
    const copy = structuredClone(confirm)
    mutate(copy.rows[0])
    await assert.rejects(submit(service, copy, write), { status: 409 })
  }
  await assert.rejects(submit(service, confirm, write, { name: '目标', changed: 1 }), /已变化/)
  await assert.rejects(submit(service, { ...confirm, rows: [...confirm.rows, confirm.rows[0]] }, write), /组合/)
  assert.equal(writes, 0)
  const src = { ...doc('别处', 36), raw: '自身攻击力提升36点' }
  const raw = { doc: src, start: 0, end: src.raw.length, fragment: src.raw, before: [] }
  const meta = await service.query(raw)
  await service.change('feedback', request(meta, { ...raw, sourceVersion: meta.sourceVersion,
    action: 'miss', reason: '与当前复核条目无关', child: 'manual', focus: 'f',
    fields: ['stat'], after: [{ id: 'f', stat: 'atk' }] }))
  const revision = (await service.status()).revision
  await submit(service, confirm, write)
  assert.equal((await service.status()).revision, revision)
  assert.equal(writes, 1)
  await assert.rejects(submit(service, confirm, write), /已使用/)
  assert.equal(writes, 1)
  assert((await service.batch()).impacts.some((e) => e.confirmed))
})

test('两页交错，单条回退和整批关闭均使旧确认失效，撤销后旧版本不能借回退复活', async (t) => {
  const { service, open } = await fixture(t)
  const rule = await enabled(service)
  const other = open()
  const input = await draft(service)
  const preview = await submit(service, input)
  const confirm = { ...input, dryRun: false, learningPreview: preview.learningPreview }
  const old = request(await service.status(), { mode: 'disable', ids: [rule.id], reason: '旧页' })
  const newer = await validate(other, rule, blind(31))
  await assert.rejects(service.change('release', old), /更新/)
  await release(other, 'enable', [newer])
  assert.equal((await getPredictions(service))[0].proof.validation, newer)
  await assert.rejects(submit(service, confirm), /失效/)
  await release(service, 'rollback', [rule.id])
  assert.equal((await getPredictions(service))[0].proof.validation, rule.id)
  await assert.rejects(submit(service, confirm), /失效/)
  assert((await service.batch()).impacts.some((e) => e.invalid))
  await release(other, 'close', [])
  assert.deepEqual(await getPredictions(service), [])
  await release(service, 'enable', [newer])
  await change(other, 'revoke', { target: rule.votes[0] })
  const after = await service.batch()
  assert.equal(after.enabled, 0)
  assert.deepEqual(after.suspended, [newer])
  await assert.rejects(release(service, 'rollback', [rule.id]), /复核/)
})

test('资料缺失、损坏、重启和停用时阻止带过期学习结果的写入', async (t) => {
  const { service, open, directory } = await fixture(t)
  const rule = await enabled(service)
  const input = await draft(service)
  const { learningPreview } = await submit(service, input)
  const confirm = { ...input, dryRun: false, learningPreview }
  const write = () => assert.fail('不应调用写入')
  await assert.rejects(submit(open(), confirm, write), /过期/)
  await assert.rejects(submit(createLearningService({ snapshot }), confirm, write), /不可用/)
  await writeFile(join(directory, 'nanoka-learning.json'), '{broken')
  await assert.rejects(submit(service, confirm, write), /不可用/)
  assert.deepEqual(await getPredictions(service), [])
  await service.recover((await service.status()).recovery)
  assert.equal((await service.batch()).enabled, 0)
  await assert.rejects(release(service, 'enable', [rule.id]))
  // 缺少学习凭据的确认在正式服务查找本地对象前即拒绝。
  await assert.rejects(applyBuffItems({ ...confirm, rows: [], learningPreview: 'old-preview' }), { status: 409 })
})

test('整条评分发现重复、错对象、缺失限制和跳过，不用单字段命中代替整块正确', () => {
  const a = item(11).expected
  const result = scoreFixed([
    { expected: [a], actual: [a, a] },
    { expected: [a], actual: [{ ...a, applyTarget: 'team' }] },
    { expected: [a], actual: [{ ...a, skillTargets: [{ kind: 'skill', skillId: 'a' }] }] },
    { expected: [a], actual: [], pending: true },
  ])
  assert.equal(result.correct, 1)
  assert.equal(result.wrong, 3)
  assert.equal(result.missing, 3)
  assert.equal(result.exact, 0)
  assert.equal(result.net, 0)
  assert.equal(result.pending, 1)
})

test('通过后出现新的受益者反证，立即暂停且不能靠换一批简单例子重新通过', async (t) => {
  const { service } = await fixture(t)
  const active = await enabled(service)
  const wrong = blind(41)
  wrong[0].expected.applyTarget = 'team'
  await validate(service, active, wrong)
  const state = await service.batch()
  assert.equal(state.enabled, 0)
  assert.deepEqual(state.suspended, [active.id])
  await validate(service, active, blind(61))
  const record = (await service.batch()).cards.find((c) => c.key === active.target).history.at(-1)
  assert.equal(record.report.passed, false)
  assert.equal(record.report.regressions.length, 1)
  await assert.rejects(release(service, 'enable', [active.id]), /复核/)
})

test('审查撤回后重新通过不自动启用，需要显式重新选择，原凭据永久失效', async (t) => {
  const { service } = await fixture(t)
  const active = await enabled(service)
  const old = await draft(service)
  await change(service, 'review', { target: active.target, ruleVersion: active.ruleVersion, verdict: '暂缓', reason: '重新评估' })
  assert.equal((await service.batch()).enabled, 0)
  await approve(service, active)
  assert.equal((await service.batch()).enabled, 0)
  await release(service, 'enable', [active.id])
  assert.equal((await service.batch()).enabled, 1)
  await assert.rejects(submit(service, old), { status: 409 })
})

test('三份只核实属性的证据能给建议，不能变成整条预填', async (t) => {
  const { service } = await fixture(t)
  for (const n of [11, 12, 13]) await teach(service, n, { fields: ['stat'] })
  const entry = (await service.batch()).cards.find((c) => c.field === 'stat')
  assert.equal(entry.verified, 0)
  assert.equal(entry.ready, false)
  assert.equal(entry.status, '缺少证据')
  await assert.rejects(validate(service, { target: entry.key, ruleVersion: entry.version, slot: 'fixed' }), /三个独立/)
})

test('角色团队点数与音擎自身百分比批量启用，停用其中一条不干扰另一条的确认', async (t) => {
  const { service } = await fixture(t)
  const weapon = await train(service)
  const weaponRelease = await validate(service, weapon)
  await approve(service, weapon)
  const phrase = (n) => '全队角色的异能精通上升' + n + '点'
  const team = (n) => ({ stat: 'mastery', kind: 'fixed', applyTarget: 'team', value: n })
  for (const n of [20, 30, 40]) {
    const raw = phrase(n)
    const src = { ...doc('代理人' + n, n), kind: 'agent', slot: 'core', raw }
    const input = { doc: src, start: 0, end: raw.length, fragment: raw, before: [] }
    const state = await service.query(input)
    await service.change('feedback', request(state, { ...input, sourceVersion: state.sourceVersion,
      action: 'miss', fields: ['stat', 'kind', 'applyTarget', 'value'], reason: '全队固定点数',
      child: 'manual', focus: 'gain', after: [{ id: 'gain', ...team(n) }] }))
  }
  const candidate = (await service.batch()).cards.find((r) => r.field === 'stat' && r.slot === 'core')
  const agent = { target: candidate.key, ruleVersion: candidate.version, slot: 'core' }
  const cases = [50, 55, 60].map((n) => ({ ...item(n), slot: 'core',
    raw: phrase(n) + (n === 60 ? '，最多叠加四层' : ''),
    expected: n === 60 ? null : { ...team(n), unit: '点' } }))
  const agentRelease = await validate(service, agent, cases)
  await approve(service, agent)
  await assert.rejects(release(service, 'enable', [weaponRelease, 'invalid']))
  assert.equal((await service.batch()).enabled, 0)
  await release(service, 'enable', [weaponRelease, agentRelease])
  assert.equal((await service.batch()).enabled, 2)
  const agentResult = await getPredictions(service, 77, { kind: 'agent', items: [
    { slot: 'core', raw: phrase(77) }, { slot: 'extra', raw: phrase(88) }] })
  assert.equal(agentResult.length, 1)
  const { layerC } = agentResult[0].keyword
  assert.deepEqual([layerC.stat, layerC.applyTarget, layerC.value], ['mastery', 'team', 77])
  const input = await draft(service)
  const { learningPreview } = await submit(service, input)
  await release(service, 'disable', [agentRelease])
  assert.equal((await service.batch()).enabled, 1)
  const confirmed = await submit(service, { ...input, dryRun: false, learningPreview })
  assert.equal(confirmed.dryRun, false)
})
