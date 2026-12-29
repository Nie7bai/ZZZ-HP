import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSharedSchemeRows } from '../src/services/sharedSchemeService.js'
import { normalizeFlowVariantArchive } from '../src/shared/skillFlowArchive.js'


const skill = { id: 's', name: '普通', source: 'custom', multiplierMode: 'fixed', damageType: 'normal', baseMult: 1 }
const old = { id: 'old', skillGroupId: ' g ', memberAgents: [{ skillId: 'private' }] }
const prepared = [{ id: 'p', skillId: 's',skillSource:'custom' }]
const variant = (id, ref, extra = {}) => ({ id, name: id, kind: 'editable', slots: [{ flow: [
  { id: 'r', skillId: ref, skillSource: 'custom', count: 1, ...extra },
  { id: 'r2', skillId: 's', skillSource: 'custom', count: 1, editorGroupId: '7' },
] }] })
const a = variant('a', 's', { editorGroupId: '7' })
const b = { id: 'b', name: '旧套', kind: 'isolated', reason: 'old', rawJson: JSON.stringify(variant('b', 'old')) }
const c = variant('c', 's', { editorGroupId: '7' })
const entry = { customSkills: [skill], id: 'source', preparation: [prepared], name: '示例', teamSlots: [{agentId:'owner'}], savedAt: 1, panelState: {}, flowVariants: { activeId: 'a', variants: [a, b, c] } }
const pack = { type: 'zzz-hp-schemes', version: 9, schemes: { source: entry } }

test('共用发布不能把同编号的预设和自建准备项合成一个定义', () => {
  const payload = { ...entry, flowVariants: { activeId: 'a', variants: [
    { ...a, slots: [{ flow: [{ id: 'a', skillId: 's', skillSource: 'custom', count: 1 }, { id: 'b', skillId: 's', skillSource: 'preset', count: 1 }] }] },
  ] } }
  assert.throws(() => buildSharedSchemeRows({ ...pack, schemes: { source: payload } }), /来源冲突/)
})

test('实际发布不得剥离额外增益所引用的私有招式归属并保留悬空引用', () => {
  const payload = { ...entry, flowVariants: { activeId: 'a', variants: [
    a,
  ] },
    panelState: { extraGains: [{ id: 'gain', name: '增伤', sourceSlot: 0, applySlot: 0, effects: [
      { id: 'fx', kind: 'fixed', stat: 'dmgBonus', value: 1, skillTargets: [{ kind: 'skill', skillId: 'private' }] },
    ] }] } }
  payload.customSkills = [skill, { ...skill, id: 'private', ownerGroupId: 'g' }]
  assert.throws(() => buildSharedSchemeRows({ ...pack, schemes: { source: payload } }), /private/)
})

test('编排分组不限制出招次数', () => {
  const counted = {
    ...pack,
    schemes: {
      source: {
        ...entry,
        flowVariants: { activeId: 'a', variants: [{
          ...a,
          slots: [{
            flow: [
              { id: 'r', skillId: 's', skillSource: 'custom', count: 2, editorGroupId: '7' },
              { id: 'r2', skillId: 's', skillSource: 'custom', count: 0, editorGroupId: '7' },
            ],
          }],
        }] },
      },
    },
  }
  const { rows, quarantined } = buildSharedSchemeRows(counted)
  assert.equal(rows.length, 1)
  assert.equal(quarantined.length, 0)
  assert.deepEqual(rows[0].payload.flowVariants.variants[0].slots[0].flow.map(row => row.count), [2, 0])
})

test('混入退役执行数据的新版包不能通过发布，包括未使用的准备项', () => {
  for (const field of [old, {memberOverrides:[{skillId:'s'}]}, {disabledBlockIds:['x']}]) {
    const file=structuredClone(pack)
    Object.assign(file.schemes.source.preparation[0][0],field)
    assert.throws(()=>buildSharedSchemeRows(file),/不兼容/)
  }
})
test('新编排只有坏套被隔离，健康套和原文分别可取', () => {
  const { rows, quarantined } = buildSharedSchemeRows(pack)
  assert.equal(rows.length,1)
  assert.deepEqual(rows[0].payload.flowVariants.variants,[a,c])
  assert.deepEqual(rows[0].payload.customSkills.map(item => item.id),[skill.id])
  assert.deepEqual(quarantined[0].raw,entry)
  assert.match(quarantined[0].reason,/old/)
  assert.equal(normalizeFlowVariantArchive({ variants: [a,c] }).activeId,null)
})
