import assert from 'node:assert/strict'
import { reactive } from 'vue'
import { simplifyText } from '../../zzz-hp-backend/src/services/nanoka/nanokaBuffExtractor.js'
import { normalizeBuffEffect, resolveEffectBaseValue } from '../src/utils/buffEffect.ts'
import { availableForPrefill, prefillRows, stalePrefill } from '../src/utils/nanokaBuffPrefill.ts'
import { createNanokaBuffDraft, nanokaDraftApplyRows, rememberNanokaDraftEdits } from '../src/utils/nanokaBuffDraft.ts'
import { predictionIdentity } from '../src/utils/nanokaBuffSource.ts'

const rawText = '装备者的暴击几率上升37%'
const items = [{ slot: 'fixed', source: 'fixed', effects: [], rawText, sentences: [{ rawSentence: rawText, sentenceIndex: 0 }] }]
const request = new Map([['fixed', rawText]])
const keyword = simplifyText({ text: '自身暴击率提升37%' }).effects[0]
keyword.sentence = rawText
const proof = { epoch: 'activation', validation: 'case', source: 'raw', version: 'fixed' }
const result = { writable: true, predictions: [{ slot: 'fixed', keyword, proof }] }
const toRow = (effect, item) => ({
  key: 'auto', ...predictionIdentity('wengine/例', item, effect), gain: normalizeBuffEffect(effect.layerC),
  rawText, recorded: true, included: true, blocked: false, origin: '原文', itemSlot: 'fixed', itemSlotLabel: '基础',
  containerIndex: null, source: 'fixed', anchors: effect.anchors, prediction: effect.layerC, dirty: {},
})
const fill = (current = items, existing = [], draft = {}, removed = new Set(), response = result) =>
  prefillRows(request, response, current, existing, draft, removed, toRow)
const rows = reactive(fill())
assert.equal(rows.length, 1)
assert.equal(rows[0].prediction, null)
const draft = reactive(createNanokaBuffDraft('wengine', rows))
const row = nanokaDraftApplyRows('wengine', draft, rows)[0]
assert.deepEqual(row.learning, proof)
assert(!('learning' in row.effect))
assert.equal(resolveEffectBaseValue(row.effect, 0), 37)
assert.equal(resolveEffectBaseValue(row.effect, 5), 37)
assert.equal(row.effect.applyTarget, 'self')
assert.equal(fill(items, rows, draft).length, 0)
assert.equal(fill(items, [], {}, new Set([rows[0].identity])).length, 0)
assert.equal(fill(items, [], {}, new Set(), { ...result, writable: false }).length, 0)
assert.equal(fill(items, [], {}, new Set(), { writable: true, predictions: [...result.predictions, ...result.predictions] }).length, 0)
assert.equal(availableForPrefill([{ ...items[0], effects: [keyword] }], [], {}).length, 0)

const current = [{ ...items[0], rawText: '装备者的暴击几率上升40%' }]
assert.equal(fill(current).length, 0)
assert.equal(stalePrefill(current, rows).key, 'auto')
assert.equal(stalePrefill(items, rows), undefined)
const manual = { fixed: [{ id: 'manual', effects: [{ id: 'x', stat: 'critRate', value: 33 }] }] }
assert.equal(fill(items, [], manual).length, 0)
assert.equal(manual.fixed[0].effects[0].value, 33)
draft.fixed[0].effects[0].value = 44
rememberNanokaDraftEdits(draft, rows)
assert.equal(rows[0].gain.value, 44)
assert.equal(rows[0].dirty.value, true)
rows[0].learning = undefined
const detached = nanokaDraftApplyRows('wengine', draft, rows)[0]
assert.equal(detached.learning, undefined)
assert.equal(resolveEffectBaseValue(detached.effect, 1), 44)
console.log('Nanoka 预填草稿与正式效果求值、迟到响应、手动优先及去重验证通过')
