import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSharedSchemeRows } from '../src/services/sharedSchemeService.js'
import { referencedSchemeDependencies, normalizeFlowVariantArchive } from '../src/shared/skillFlowArchive.js'


const skill = { id: 's', name: '普通', source: 'custom', multiplierMode: 'fixed', damageType: 'normal', baseMult: 1 }
const old = { id: 'old', skillGroupId: ' g ', memberAgents: [{ skillId: 'private' }] }
const prepared = [{ id: 'p', skillId: 's',skillSource:'custom' }]
const variant = (id, ref, extra = {}) => ({ id, name: id, kind: 'editable', slots: [{ prepared, flow: [
  { id: 'r', preparedId: ref, count: 1, ...extra },
  { id: 'r2', preparedId: 'p', count: 1, editorGroupId: '7' },
] }] })
const a = variant('a', 'p', { editorGroupId: '7' })
const b = variant('b', 'old')
const c = variant('c', 'p', { memberOverrides: [] })
const entry = { id: 'source', name: '示例', teamSlots: [{agentId:'owner'}], savedAt: 1, panelState: {}, flowVariants: { activeId: 'a', variants: [a, b, c] } }
const pack = { type: 'zzz-hp-schemes', version: 6, schemes: { source: entry }, customSkills: [skill, { ...skill, id: 'private', ownerGroupId: 'g' }],
  skillGroups: [{ id: 'g', name: '原组', members: [{ skillId: 'private' }] }] }

test('共用发布不能把同编号的预设和自建准备项合成一个定义', () => {
  const payload = { ...entry, flowVariants: { activeId: 'a', variants: [
    { ...a, slots: [{ prepared: [
      { id: 'p', skillId: 's', skillSource: 'custom' },
      { id: 'other', skillId: 's', skillSource: 'preset' },
    ], flow: [{ id: 'a', preparedId: 'p', count: 1 }, { id: 'b', preparedId: 'other', count: 1 }] }] },
  ] } }
  const { rows, quarantined } = buildSharedSchemeRows({ ...pack, schemes: { source: payload } })
  assert.equal(rows.length, 0)
  assert.match(quarantined[0].reason, /招式 s.*来源冲突/)
  assert.deepEqual(quarantined[0].raw, payload)
})

test('实际发布不得剥离额外增益所引用的私有招式归属并保留悬空引用', () => {
  const payload = { ...entry, flowVariants: { activeId: 'a', variants: [
    { ...a, slots: [{ ...a.slots[0], prepared: [prepared[0]] }] },
  ] },
    panelState: { extraGains: [{ id: 'gain', name: '增伤', sourceSlot: 0, applySlot: 0, effects: [
      { id: 'fx', kind: 'fixed', stat: 'dmgBonus', value: 1, skillTargets: [{ kind: 'skill', skillId: 'private' }] },
    ] }] } }
  const { rows, quarantined } = buildSharedSchemeRows({ ...pack, schemes: { source: payload } })
  assert.equal(rows.length, 0)
  assert.match(quarantined[0].reason, /私有招式.*private.*g/)
  assert.deepEqual(quarantined[0].raw, payload)
  assert.deepEqual(quarantined[0].dependencies.skillGroups, pack.skillGroups)
  assert.deepEqual(quarantined[0].dependencies.customSkills, pack.customSkills)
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
            prepared,
            flow: [
              { id: 'r', preparedId: 'p', count: 2, editorGroupId: '7' },
              { id: 'r2', preparedId: 'p', count: 0, editorGroupId: '7' },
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
    Object.assign(file.schemes.source.flowVariants.variants[0].slots[0].prepared[0],field)
    assert.throws(()=>buildSharedSchemeRows(file),/不兼容/)
  }
})
test('新编排只有坏套被隔离，健康套和原文分别可取', () => {
  const { rows, quarantined } = buildSharedSchemeRows(pack)
  assert.equal(rows.length,1)
  assert.deepEqual(rows[0].payload.flowVariants.variants,[a,c])
  assert.deepEqual(rows[0].dependencies.customSkills,[skill])
  assert.deepEqual(quarantined[0].raw,entry)
  assert.match(quarantined[0].reason,/old/)
  assert.equal(normalizeFlowVariantArchive({ variants: [a,c] }).activeId,null)
})
