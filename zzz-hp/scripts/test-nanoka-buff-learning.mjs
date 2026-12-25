import assert from 'node:assert/strict'
import { reactive } from 'vue'
import { normalizeBuffEffect } from '../src/utils/buffEffect.ts'
import { sentenceRanges, predictionIdentity, reconcileKeywords } from '../src/utils/nanokaBuffSource.ts'
import { createNanokaBuffDraft, rememberNanokaDraftEdits, refreshNanokaBuffDraft, nanokaDraftApplyRows } from '../src/utils/nanokaBuffDraft.ts'

const original = '自身暴击率提升１０％'
const other = '全队暴击伤害提升20%'
const source = (...sentences) => ({
  slot: 'core', rawText: '  ' + sentences.join('。\n') + '。',
  sentences: sentences.map((rawSentence, sentenceIndex) => ({ rawSentence, sentenceIndex })),
})
const repeated = source(original, other, original)
repeated.sentences[0].rawSentence = original.normalize('NFKC')
const ranges = sentenceRanges(repeated)
assert.deepEqual(ranges.map((r) => repeated.rawText.slice(r.start, r.end)), [original, other, original])
assert.notEqual(ranges[0].start, ranges[2].start)
assert.equal(sentenceRanges({ ...repeated, rawText: other })[0], null)

let next = 0
function row(item, index = 0, owner = 'agent/a') {
  const sentence = item.sentences[index].rawSentence
  const anchors = { ok: true, skillTargets: [], pendingTargets: [] }
  const stat = sentence === other ? 'critDmg' : 'critRate'
  const values = { stat, kind: 'fixed', value: stat === 'critDmg' ? 20 : 10, applyTarget: 'self' }
  const gain = normalizeBuffEffect({ ...values, id: 'gain' })
  return {
    ...predictionIdentity(owner, item, { sentence, unitIndex: index, slots: { stat }, anchors }),
    itemSlot: 'core', itemSlotLabel: '核心', key: 'k' + (++next), rawText: item.rawText, origin: '原文',
    source: 'passive.core', containerIndex: 0, anchors, slots: { stat }, sentenceIndex: index,
    prediction: { ...gain }, gain, keywordRevision: 0, included: true, recorded: true, dirty: {}, blocked: false,
  }
}
const initial = source(original, other)
const rows = reactive([row(initial), row(initial, 1)])
const [a, b] = rows
const slots = reactive(createNanokaBuffDraft('agent', rows))
const block = slots[0][0]
const child = { ...block.effects[0], id: 'split', value: 51, applyTarget: 'team' }
block.effects.push(child)
block.effects[0].value = 19
block.name = '手动改名'
rememberNanokaDraftEdits(slots, rows)
assert.equal(a.children.length, 2)
assert(a.children[1].dirty.includes('applyTarget'))
assert(!a.children[0].dirty.includes('applyTarget'))
assert.equal(a.prediction.value, 10)
a.keywordRevision++
a.slots.stat = 'critRate'
a.gain.value = 28
const reversed = source(other, original)
const nextRows = reconcileKeywords(rows, [row(reversed), row(reversed, 1)], slots, new Set())
refreshNanokaBuffDraft('agent', slots, nextRows)
assert.deepEqual(nextRows.map((r) => r.key), [b.key, a.key])
assert.equal(nextRows[1].sentenceIndex, 1)
assert.equal(nextRows[1].prediction.value, 10)
assert.equal(block.name, '手动改名')
assert.deepEqual(block.effects.map((e) => e.value), [19, 20, 51])
assert.equal(block.effects[2].applyTarget, 'team')
assert.equal(nanokaDraftApplyRows('agent', slots, nextRows).length, 3)

block.effects = block.effects.filter((e) => e.origin !== b.key && e.id !== 'split')
rememberNanokaDraftEdits(slots, nextRows)
refreshNanokaBuffDraft('agent', slots, nextRows)
assert.deepEqual(block.effects.map((e) => e.value), [19])
assert.equal(nextRows[0].included, false)
const removed = new Set([b.identity])
assert.equal(reconcileKeywords([], [row(initial, 1)], {}, removed).length, 0)
assert.equal(reconcileKeywords([], [row(initial, 1, 'agent/b')], {}, removed).length, 1)
assert.notEqual(row(initial).identity, row(initial, 0, 'wengine/a').identity)

const ambiguous = reconcileKeywords(nextRows, [row(repeated, 0), row(repeated, 2)], slots, removed)
assert.equal(ambiguous.length, 1)
assert(ambiguous[0].needsReview && ambiguous[0].blocked)
assert.equal(ambiguous[0].sentenceIndex, -1)
assert.equal(block.effects[0].value, 19)
assert.equal(nanokaDraftApplyRows('agent', slots, ambiguous).length, 0)
const newRaw = source('自身暴击率提升25%')
const changed = reconcileKeywords(ambiguous, [row(newRaw)], slots, removed)
assert.equal(changed.length, 2)
assert.notEqual(changed[0].key, a.key)
assert(changed[1].needsReview)

const clean = [row(repeated), row(repeated, 2)]
const duplicateSlots = createNanokaBuffDraft('agent', clean)
rememberNanokaDraftEdits(duplicateSlots, clean)
const fresh = reconcileKeywords(clean, [row(repeated), row(repeated, 2)], duplicateSlots, new Set())
refreshNanokaBuffDraft('agent', duplicateSlots, fresh)
assert.equal(duplicateSlots[0][0].effects.length, 2)
assert(fresh.every((r) => !r.needsReview))
console.log('Nanoka 学习草稿的原文定位、拆分、重排、版本变更与拒绝隔离通过')
