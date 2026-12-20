import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { extractAgentBuffItems, prepareAgentSources, simplifyText } from '../../zzz-hp-backend/src/services/nanoka/nanokaBuffExtractor.js'
import { normalizeBuffEffect, resolveConvertValueDetail } from '../src/utils/buffEffect.ts'
import { createNanokaBuffDraft, nanokaDraftApplyRows } from '../src/utils/nanokaBuffDraft.ts'
import { simplifySources, unrecognizedSources } from '../src/utils/nanokaBuffReview.ts'
import { loadVueSetupImports, mountVueSetup } from './_vueSetupHarness.mjs'

const name = '强化特殊技：试验'
const raw = '全队角色暴击率提升，持续6秒。招式发动期间拥有无敌效果。'
const context = '全队角色获得[鸣响]状态，持续7秒。'
const gain = '自身暴击伤害提升{CAL:5+1.5*(AvatarSkillLevel(2)-1),1,2}%。'
const result = extractAgentBuffItems({
  nanokaId: 1, agent: { id: 'agent' },
  detail: { name: '演示', skill: {
    special: { description: [
      { name, desc: raw }, { name, param: [{ name: '暴击率提升', desc: '15%' }] },
      { name: '特殊技：授予', desc: context }, { name: '强化特殊技：成长', desc: gain },
    ] },
    basic: { description: [{ name: '普通攻击：音符', desc: '[鸣响]状态下，暴击率提升8%。' }] },
  } },
})
const visible = (_, sentence) => sentence.hasKeywords
const blocks = unrecognizedSources(result.items, visible)
const blank = blocks.find(b => b.empty)
assert.equal(blank.rawText, context)
assert.equal(blank.wasteSentences.length, 1)
const partial = blocks.find(b => !b.empty)
assert.equal(partial.rawText, raw)
assert.equal(partial.wasteSentences[0].sentenceIndex, 1)
assert.match(partial.wasteSentences[0].reasons.join(''), /无敌/)
assert.equal(partial.segments.map(s => s.text).join(''), raw)
assert.equal(partial.segments[0].waste, false)
assert.equal(partial.segments[1].waste, true)
assert.equal(partial.parameters[0].desc, '15%')

const same = { rawSentence: '相同句', keywords: [], waste: [] }
const [duplicate] = unrecognizedSources([{ rawText: '相同句。\n相同句。', sentences: [
  { ...same, sentenceIndex: 0, hasKeywords: true }, { ...same, sentenceIndex: 1, hasKeywords: false },
] }], visible)
assert.deepEqual(duplicate.segments.map(s => s.waste), [false, true])
const [fallback] = unrecognizedSources([{ rawText: '……', sentences: [] }], visible)
assert.equal(fallback.wasteSentences[0].text, '……')

const payload = simplifySources(result.items, '1', 'agent')
assert.ok(payload.every(i => !('effects' in i) && !('rows' in i)))
const prepared = prepareAgentSources(JSON.parse(JSON.stringify(payload)))
for (const [index, source] of prepared.entries()) {
  const refreshed = simplifyText({ text: source.rawText, sourceContext: source.sourceContext })
  assert.deepEqual(refreshed.effects.map(k => k.slots), result.items[index].effects.map(k => k.slots))
}

// 将随等级变化的参数实际带入正式草稿和结算。只生成内存中的预览。
const item = result.items.find(i => i.rawText === gain)
const rows = item.effects.map(k => ({
  ...k, key: k.id, itemSlot: item.slot, itemSlotLabel: item.slotLabel, source: item.source,
  containerIndex: 0, title: item.title, rawText: item.rawText, gain: normalizeBuffEffect(k.layerC), included: true, dirty: {},
}))
const draft = createNanokaBuffDraft('agent', rows)
const preview = nanokaDraftApplyRows('agent', draft, rows)
assert.equal(preview.length, 2)
assert.ok(preview.every(r => !r.effect.enabledDefault && r.rawText === gain))
const fixed = preview.find(r => r.effect.kind === 'fixed').effect
const convert = preview.find(r => r.effect.kind === 'convert').effect
for (const special of [1, 7, 12, 16]) {
  const result = resolveConvertValueDetail(convert, {}, {}, { special, basic: 2 }).amount
  assert.equal(fixed.value + result, 5 + (special - 1) * 1.5)
}

const [stepItem] = extractAgentBuffItems({
  detail: { name: '试用', skill: { special: { description: [
    { name, desc: '初始生命值大于16000点时，每多拥有1000点生命值获得点防御，最高不超过点。' },
    { name, param: [
      { name: '防御力提升值', desc: '{CAL:47+3*(AvatarSkillLevel(2)-1),1,2}点' },
      { name: '防御力提升上限', desc: '{CAL:470+30*(AvatarSkillLevel(2)-1),1,2}点' },
    ] },
  ] } } },
}).items
const step = normalizeBuffEffect(stepItem.effects[0].layerC)
for (const [hp, special, expected] of [[16000, 4, 0], [21000, 4, 280], [29000, 4, 560], [29000, 1, 470]]) {
  const detail = resolveConvertValueDetail(step, {}, { external: { hp }, final: { hp: 99999 } }, { special })
  assert.ok(Math.abs(detail.amount - expected) < 1e-8)
}

const url = new URL('../src/components/admin/calculator/AdminNanokaBuffPanel.vue', import.meta.url)
const imports = await loadVueSetupImports(url)
imports['vue-router'] = { useRouter: () => ({}) }
const requests = []
imports['@/api/nanokaBuffs'] = {
  async simplifyNanokaBuffs(data) {
    requests.push(data)
    const items = prepareAgentSources(data.items).filter(i => !data.focusSlot || i.slot === data.focusSlot)
      .map(i => ({ ...i, ...simplifyText({ text: i.rawText, sourceContext: i.sourceContext, origin: i.origin }) }))
    return { result: { items }, message: '已化简' }
  },
  isNanokaBuffsAuthError: () => false,
}
const panel = mountVueSetup(url, {
  plugins: [imports.pinia.createPinia()], imports,
  expose: ['selectedId', 'applyExtractResult', 'emptySourceCount', 'shownWasteBlocks', 'onlyEmpty', 'sourceQuery',
    'review', 'simplifyOne', 'simplifyAll', 'items', 'rows', 'draftSlots', 'messageKind', 'message'],
})
try {
  const vm = panel.vm
  vm.selectedId = 'agent'
  await nextTick()
  vm.applyExtractResult({ ...result, localName: '演示' })
  assert.equal(vm.emptySourceCount, 1)
  vm.onlyEmpty = true
  assert.equal(vm.shownWasteBlocks[0].rawText, context)
  vm.sourceQuery = '音符'
  assert.equal(vm.shownWasteBlocks.length, 0)
  vm.onlyEmpty = false
  vm.sourceQuery = '无敌'
  assert.equal(vm.shownWasteBlocks.length, 1)
  const use = vm.review.find(line => line.item.slot === 'skill-basic-0')
  assert.equal(use.entries[0].durationSeconds, 7)
  assert.equal(use.entries[0].slots.target, '全队')
  await vm.simplifyOne(use.item.slot)
  assert.equal(vm.messageKind, 'ok', vm.message)
  assert.equal(requests[0].focusSlot, 'skill-basic-0')
  assert.equal(requests[0].items.length, result.items.length)
  assert.equal(vm.review.find(line => line.item.slot === 'skill-basic-0').entries[0].durationSeconds, 7)
  await vm.simplifyAll()
  assert.equal(vm.messageKind, 'ok', vm.message)
  assert.equal(requests.length, 2)
  assert.equal(vm.rows.length, 4)
  assert.equal(vm.rows.find(row => row.itemSlot === 'skill-special-0').slots.value, 15)
  assert.ok(!vm.rows.some(row => row.rawText === context))
} finally {
  panel.unmount()
}
console.log('角色全文、未识别来源筛选、重新化简、动态等级与内存草稿验证通过')
