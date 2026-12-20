import assert from 'node:assert/strict'
import test from 'node:test'
import { sourceDocument } from '../src/services/nanoka/nanokaBuffSamples.js'
import { buildLearningIndex, scanSnapshot, suggest } from '../src/services/nanoka/nanokaBuffLearning.js'
import { reviewGaps } from './nanoka-buff-gap-review.mjs'

const empty = { agents: [], wengines: [], skills: [] }
const doc = (name, raw, slot = 'core') => sourceDocument({ kind: 'agent', objectId: name, name, slot, raw })
const feedback = (name, raw, applyTarget = 'team', slot) => ({
  id: name + raw, action: 'correct', doc: doc(name, raw, slot), child: 'entry', focus: 'answer',
  start: 0, end: raw.length, fields: ['applyTarget'], before: [{ id: 'entry' }],
  after: [{ id: 'answer', applyTarget, stat: 'critRate' }], reason: '只核对受益对象',
})
const index = (...events) => buildLearningIndex(scanSnapshot(empty), events)
const rate = n => '全队暴击率提升' + n + '%'

test('查询默认留出自己、同源副本和其他槽位，不把旧案例当作新证据', () => {
  const a = feedback('青', rate(10)), b = feedback('蓝', rate(15))
  const source = index(a, b, feedback('青', rate(11), 'team', 'extra'), feedback('副本', rate(10)))
  const result = suggest(source, doc('青', rate(19)))
  assert.deepEqual(result.examples.map(ex => ex.name), ['蓝'])
  assert.deepEqual(result.differences, [])
  assert.deepEqual(suggest(source, doc('新副本', rate(10))).differences, [])
  assert.equal(suggest(source, doc('红', rate(19))).differences[0].sources, 2)
  assert.equal(result.automatic, false)
})

test('同句式冲突显示字段与独立组数，取消核对后不再参与', () => {
  const a = feedback('甲', rate(10)), b = feedback('乙', rate(15), 'self')
  const query = doc('丙', rate(20))
  const result = suggest(index(a, b), query)
  assert.match(result.warnings.join(), /暴击率的受益者在2组.*分歧/)
  assert.equal(result.differences[0].proposed, null)
  const revoked = suggest(index(a, b, { action: 'revoke', target: b.id }), query)
  assert.deepEqual(revoked.warnings, [])
  assert.deepEqual(revoked.differences, [])
})

test('按机制检索，区分相对改写、状态持续、异常种类和武器来源', () => {
  const raw = n => '[星海]状态下，全队暴击率提升' + n + '%，持续12秒。'
  const x = feedback('甲', raw(15))
  const y = feedback('乙', raw(20).replace('提升', '提升至原本的'))
  const z = feedback('丙', raw(25).replace('星海', '异放'))
  const q = doc('丁', raw(30).replace('星海', '白昼'))
  const result = suggest(index(x, y, z), q)
  assert.deepEqual(result.examples.map(ex => ex.name), ['甲'])
  assert.match(result.examples[0].reason, /机制相似.*持续/)
  assert.deepEqual(suggest(index(x), { ...q, kind: 'wengine' }).examples, [])
})

test('离线差异核对按原 ID 追踪，跨块同数不提升分数，拒绝样本或原文变化', () => {
  const expected = { stat: 'critRate', kind: 'fixed', value: 12, target: 'team' }
  const row = { id: 'agent/a/0/2/1', slot: 'core', slots: ['core'], expected, reason: 'stat' }
  const items = [{ rawText: rate(10), slot: 'core', effects: [] }, { rawText: rate(12), slot: 'extra', effects: [{ shape: expected }] }]
  const data = { all: { total: 1 }, characters: [{ name: '甲', nanokaId: 'a', items, rows: [row] }] }
  const after = structuredClone(data)
  assert.deepEqual(reviewGaps(data, after, empty).cases[0].otherSlots, ['extra'])
  after.characters[0].rows[0].reason = 'exact'
  assert.deepEqual(reviewGaps(data, after, empty).transitions.stat, { exact: 1 })
  after.characters[0].rows[0].expected.value = 100
  assert.throws(() => reviewGaps(data, after, empty), /历史目标/)
  after.characters[0].items[0].rawText = rate(11)
  assert.throws(() => reviewGaps(data, after, empty), /原文/)
})
