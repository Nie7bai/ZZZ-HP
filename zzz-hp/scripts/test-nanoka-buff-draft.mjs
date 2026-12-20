import assert from 'node:assert/strict'
import { reactive } from 'vue'
import { simplifyText } from '../../zzz-hp-backend/src/services/nanoka/nanokaBuffExtractor.js'
import { normalizeBuffEffect, resolveConvertValueDetail } from '../src/utils/buffEffect.ts'
import { buildEffectRows, splitRow, toggleRowDamageType } from '../src/utils/buffEffectRows.ts'
import { createNanokaBuffDraft, nanokaDraftApplyRows, refreshNanokaBuffDraft, rememberNanokaDraftEdits, replaceNanokaKeywordSkillTargets, setNanokaConvertNumber } from '../src/utils/nanokaBuffDraft.ts'

const keyword = (patch = {}) => ({
  key: 'core#0', itemSlot: 'core', itemSlotLabel: '核心被动', source: 'passive.core', containerIndex: 0,
  title: '核心被动：测试', rawText: '原文说明', origin: '原始来源', slots: {}, convert: null,
  anchors: { ok: true, labels: [], skillTargets: [], pendingTargets: [], reason: '' }, skillDesc: null,
  gain: normalizeBuffEffect({ id: 'source', stat: 'dmgBonus', kind: 'fixed', value: 20, applyTarget: 'self', scope: ['attributeAnomaly', 'disorder'], groupId: 'group' }),
  recorded: true, included: true, blocked: false, dirty: {}, ...patch,
})

const rows = reactive([keyword()])
const slots = reactive(createNanokaBuffDraft('agent', rows))
assert.deepEqual(slots['0'][0].effects[0].conditions, { damageTypes: ['attributeAnomaly', 'disorder'] })
assert.equal(slots['0'][0].effects[0].groupId, 'group')
slots['0'][0].name = '人工块名'
slots['0'][0].note = '人工备注'
slots['0'][0].effects[0].value = 45
rememberNanokaDraftEdits(slots, rows)
assert.equal(rows[0].gain.value, 45)
assert.equal(rows[0].dirty.value, true)
rows[0].gain.value = 100
refreshNanokaBuffDraft('agent', slots, rows)
assert.equal(slots['0'][0].effects[0].value, 45, '再次解析必须保护人工值')
assert.equal(slots['0'][0].name, '人工块名')
const payload = nanokaDraftApplyRows('agent', slots, rows)
assert.equal(payload[0].effect.origin, '原始来源', '内部关键字关联不能泄漏进库')
assert.equal(payload[0].block.note, '人工备注')
assert.equal(payload[0].effect.value, 45)

const beforeSplit = slots['0'][0]
beforeSplit.effects = splitRow(beforeSplit.effects, buildEffectRows(beforeSplit.effects)[0], () => 'split')
assert.equal(beforeSplit.effects.length, 2)
assert.equal(nanokaDraftApplyRows('agent', slots, rows).length, 2, '拆分后不能只提交原先一条关键字')
rememberNanokaDraftEdits(slots, rows)
refreshNanokaBuffDraft('agent', slots, rows)
assert.deepEqual(beforeSplit.effects.map((item) => item.conditions.damageTypes), [['attributeAnomaly'], ['disorder']], '重解析保持手动拆分类型')
beforeSplit.effects = []
rememberNanokaDraftEdits(slots, rows)
refreshNanokaBuffDraft('agent', slots, rows)
assert.equal(beforeSplit.effects.length, 0, '删除的效果不能在重解析时复活')

const emptyRows = [keyword({ gain: null })]
assert.deepEqual(createNanokaBuffDraft('agent', emptyRows), {}, '映射失败不能制造默认增伤零值')
const weapons = createNanokaBuffDraft('wengine', [keyword({ itemSlot: 'fixed', source: 'fixed', containerIndex: null }), keyword({ key: 'ref#0', itemSlot: 'refinement-2', source: 'refinement', containerIndex: 1 })])
assert.equal(weapons.fixed.length, 1)
assert.equal(weapons['1'].length, 1)
const manual = nanokaDraftApplyRows('agent', { '6': [{ id: 'manual-block', name: '6影', effects: [normalizeBuffEffect({ id: 'manual', stat: 'critRate', kind: 'fixed', value: 10, applyTarget: 'self' })] }] }, [])
assert.equal(manual[0].containerIndex, 6)
assert.equal(manual[0].rawText, '')
assert.equal(manual[0].anchors, null)

// 正式编辑器联动后生成新 id，仍能跟踪原关键字并提交全部子类效果。
const zoneRows = [keyword({ gain: normalizeBuffEffect({ id: 'z', stat: 'attributeAnomalyDmgBonus', kind: 'fixed', value: 20, applyTarget: 'self' }) })]
const zones = createNanokaBuffDraft('agent', zoneRows)
const zoneBlock = zones['0'][0]
zoneBlock.effects = toggleRowDamageType(zoneBlock.effects, buildEffectRows(zoneBlock.effects)[0], 'disorder', true)
assert.equal(nanokaDraftApplyRows('agent', zones, zoneRows).length, zoneBlock.effects.length)

const basic = { kind: 'skillType', skillType: 'basic' }
const named = { kind: 'skill', skillId: 'named-b' }
const skillNames = new Map([['named-a', '具体强化特殊技'], ['named-b', '具体强化特殊技']])
const unresolved = keyword({
  recorded: false,
  anchors: {
    ok: false, skillTargets: [basic], reason: '招式目标待确认',
    pendingTargets: [{ name: '强化特殊技：具体强化特殊技', candidateSkillIds: ['named-a', 'named-b'] }],
  },
  slots: { scope: '锐化' },
})
assert.deepEqual(createNanokaBuffDraft('agent', [unresolved]), {}, '未确认目标不能进入待写草稿')
replaceNanokaKeywordSkillTargets(unresolved, [basic, named], skillNames)
assert.equal(unresolved.recorded, false)
assert.equal(unresolved.anchors.pendingTargets.length, 1)
replaceNanokaKeywordSkillTargets(unresolved, [basic], skillNames, true)
assert.equal(unresolved.recorded, false, '点名目标需要明确的招式 ID')
replaceNanokaKeywordSkillTargets(unresolved, [basic, named], skillNames, true)
assert.equal(unresolved.recorded, true)
assert.equal(unresolved.anchors.reason, '')
assert.deepEqual(unresolved.anchors.skillTargets, [basic, named])
assert.deepEqual(unresolved.anchors.labels, ['普通攻击', '具体强化特殊技'])
assert.deepEqual(unresolved.anchors.pendingTargets, [])
assert.equal(unresolved.slots.scope, '锐化')
unresolved.gain = normalizeBuffEffect({ ...unresolved.gain, skillTargets: unresolved.anchors.skillTargets })
const confirmedDraft = createNanokaBuffDraft('agent', [unresolved])
const [confirmedPayload] = nanokaDraftApplyRows('agent', confirmedDraft, [unresolved])
assert.deepEqual(confirmedPayload.effect.skillTargets, [basic, named])
assert.deepEqual(confirmedPayload.anchors.skillTargets, [basic, named])
replaceNanokaKeywordSkillTargets(unresolved, [], skillNames)
assert.deepEqual(unresolved.anchors.skillTargets, [])
assert.equal(unresolved.slots.scope, '锐化')

// 直接用抽取器生成的效果验证计算器，避免测试手填正确参数掩盖字段传递错误。
const convertCases = [
  {
    text: '若初始异常掌控大于155点，每点超过的异常掌控会使得暴击率额外提升0.7%。当初始异常掌控达到255点时，暴击率达到最大值。',
    from: 'anomalyControl', inputs: [150, 155, 205, 255, 300], expected: [0, 0, 35, 70, 70],
  },
  {
    text: '攻击力提升280点，当初始能量自动回复大于等于1.6点时，超过的部分每拥有0.1点初始能量自动回复，攻击力额外提升20点，初始提升与额外提升总共不超过700点。',
    // 计算器面板中能量自动回复 1.6 点以 160 表示。
    from: 'energyRegen', inputs: [160, 170, 370, 400], expected: [280, 300, 700, 700],
  },
]
for (const { text, from, inputs, expected } of convertCases) {
  const { effects } = simplifyText({ text })
  const parsed = effects.find((item) => item.layerC?.kind === 'convert')
  assert.ok(parsed, text)
  const fixed = effects.filter((item) => item.layerC?.kind === 'fixed')
    .reduce((sum, item) => sum + item.layerC.value, 0)
  const current = [keyword({ convert: parsed.convert, gain: normalizeBuffEffect(parsed.layerC) })]
  const draft = createNanokaBuffDraft('agent', current)
  const [preview] = nanokaDraftApplyRows('agent', draft, current)
  assert.equal(preview.effect.convert.from, from)
  assert.equal(preview.effect.convert.initialBase, parsed.convert.convertInitialBase)
  assert.equal(preview.effect.convert.defaultBase, null)
  assert.deepEqual(inputs.map((base) => fixed + resolveConvertValueDetail(preview.effect, {}, null, {
    external: { [from]: base }, final: { [from]: 9999 },
  }).amount), expected)

  const edited = draft['0'][0].effects[0].convert
  edited.panelSource = 'manual'
  edited.defaultBase = inputs[2]
  rememberNanokaDraftEdits(draft, current)
  current[0].gain = normalizeBuffEffect(parsed.layerC)
  refreshNanokaBuffDraft('agent', draft, current)
  const [again] = nanokaDraftApplyRows('agent', draft, current)
  assert.equal(fixed + resolveConvertValueDetail(again.effect, {}).amount, expected[2])
  assert.equal(fixed + resolveConvertValueDetail(again.effect, {}, inputs[0]).amount, expected[0])
}

const conversion = { convertCap: 70, convertBase: 155 }
setNanokaConvertNumber(conversion, 'convertCap', '')
setNanokaConvertNumber(conversion, 'convertDefaultBase', '0')
setNanokaConvertNumber(conversion, 'convertInitialBase', '100.5')
setNanokaConvertNumber(conversion, 'convertRatio', '')
assert.deepEqual(conversion, {
  convertCap: null, convertBase: 155, convertInitialBase: 100.5, convertDefaultBase: 0, convertRatio: '无法提取',
})

console.log('nanoka 采集编辑草稿回归通过')
