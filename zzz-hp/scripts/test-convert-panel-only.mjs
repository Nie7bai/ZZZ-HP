/** 旧增益的转模来源升级、只读展示、等级和实时结算。用合成数据，日常改库不改变本测试。 */
import assert from 'node:assert/strict'
import { normalizeBuffEffectBlocks, resolveConvertValueDetail, formatConvertDetail } from '../src/utils/buffEffect.ts'
import { collectAllBuffEffects, collectPanelBuffMods, resolveCollectedEffectParameters } from '../src/utils/panelBuffCalc.ts'
import { flowTuning, editFlowBuffRange } from '../src/utils/flowBuffEditing.ts'
import { flowBuffOverrideExceptionCount, isFlowBuffOverrideEmpty } from '../src/utils/flowBuffTable.ts'
import { selectionStructureIssue } from '@shared/schemeValidation.js'
import { normalizeStoredFlows } from '../src/utils/skillFlowVariants.ts'
import { convertEffect, makePanelCtx, dummyBangboo } from './_effectPipelineHarness.mjs'

const original = (from, ratioPercent = 10) => convertEffect('c', 'atk', {
  from, ratioPercent, panelSource: 'manual', initialBase: 0, defaultBase: 8000, cap: null,
})
for (const [note, from, expected] of [
  ['取初始攻击力的一部分', 'atk', 'external'],
  ['取局外面板的攻击力', 'atk', 'external'],
  ['每0.1点初始能量自动回复', 'energyRegen', 'external'],
  ['随角色等级提升', 'level', 'external'],
  ['初始提升与额外提升合计不超过上限，随冲击力变化', 'impact', 'final'],
  ['取自身穿透率', 'penRate', 'final'],
  ['基于另一项技能的增益', 'impact', 'final'],
]) {
  const blocks = [{ id: 'b', note, effects: [original(from)] }]
  const [block] = normalizeBuffEffectBlocks(blocks)
  const [effect] = block.effects
  assert.equal(effect.convert.panelSource, expected, note)
  assert.ok(!Object.hasOwn(effect.convert, 'defaultBase'))
  assert.equal(blocks[0].effects[0].convert.defaultBase, 8000)
  const panel = { external: { [from]: 20 }, final: { [from]: 40 } }
  const result = resolveConvertValueDetail(effect, {}, panel)
  assert.equal(result.amount, expected === 'external' ? 2 : 4, note)
  assert.equal(result.source, expected)
  assert.equal(flowTuning({ effect }), undefined)
}

const legacy = { convertInputsByEffectId: { c: 999 } }
assert.equal(flowBuffOverrideExceptionCount(legacy), 0)
assert.equal(isFlowBuffOverrideEmpty(legacy), true)
const board = { editable: true, columns: [{ key: 'c' }], effects: new Map([['c', { effect: original('atk') }]]) }
assert.equal(editFlowBuffRange(board, ['r'], 'c', { key: 'convertInputsByEffectId', value: 4000 }).size, 0)
const slots = [{ flow: [
  { id: 'r', count: 1, skillId: 'event-skill', skillSource: 'custom', editorGroupId: 'g', buffOverrides: legacy },
  { id: 'm', count: 1, skillId: 'event-skill', skillSource: 'custom', editorGroupId: 'g', buffOverrides: legacy },
] }]
const scheme = { flowVariants: { activeId: 'v', variants: [{ id: 'v', name: '甲', kind: 'editable', slots }] } }
// 旧指定值在正文校验时拒绝，流程投影不能把它悄悄删掉变成合法数据。
assert.match(selectionStructureIssue(scheme), /convertInputsByEffectId.*不兼容/)
for (const row of normalizeStoredFlows(scheme).flowVariants.variants[0].slots[0].flow) {
  assert.deepEqual(row.buffOverrides, legacy)
}
assert.equal(slots[0].flow[0].buffOverrides, legacy)
const current = structuredClone(scheme)
for (const row of current.flowVariants.variants[0].slots[0].flow) {
  row.buffOverrides = { stacksByEffectId: { c: 0 } }
}
assert.equal(selectionStructureIssue(current), '')
const normalized = normalizeStoredFlows(current)
assert.deepEqual(normalizeStoredFlows(normalized), normalized)
assert.deepEqual(normalized.flowVariants.variants[0].slots[0].flow.map(row => row.buffOverrides.stacksByEffectId.c), [0, 0])
const retired = structuredClone(scheme)
retired.flowVariants.variants[0].slots[0].flow[0].memberOverrides = [{ memberKey: 'm', buffOverrides: legacy }]
const [isolated] = normalizeStoredFlows(retired).flowVariants.variants
assert.equal(isolated.kind, 'isolated')
assert.deepEqual(JSON.parse(isolated.rawJson), retired.flowVariants.variants[0])

for (const [rank, ratio] of [120, 140, 160, 180, 200].entries()) {
  const effect = { ...original('level', ratio), applyTarget: 'team' }
  const bangboo = { ...dummyBangboo(), id: 'provider', name: '测试邦布',
    refinementEffects: Array.from({ length: 5 }, (_, i) => i === rank ? [effect] : []) }
  const levels = { external: { level: 23 }, final: { level: 23 } }
  const ctx = makePanelCtx({ bangboo, bangbooRefine: rank + 1, agentLevel: 23,
    panelSourceValues: levels, panelSourceValuesBySlot: new Map([[0, levels]]) })
  const [item] = collectAllBuffEffects(ctx)
  const expected = 60 * ratio / 100
  const params = resolveCollectedEffectParameters(item, ctx)
  assert.equal(params.convertBase.value, 60)
  assert.match(formatConvertDetail(item.effect, params), /等级 60/)
  assert.equal(collectPanelBuffMods(ctx).atk, expected)
  assert.equal(collectPanelBuffMods(ctx).atk, expected)
  assert.equal(levels.external.level, 23)
}
console.log('旧录入和旧方案、流程例外、五档邦布等级、预览及缓存结算通过')
