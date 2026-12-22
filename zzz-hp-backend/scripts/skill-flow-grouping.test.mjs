import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSharedSchemeRows } from '../src/services/sharedSchemeService.js'
import { referencedSchemeDependencies, normalizeFlowVariantArchive } from '../src/shared/skillFlowArchive.js'
import { createLegacyFlowFormulaCheck } from '../src/shared/skillFormulaMigration.js'

const skill = { id: 's', name: '普通', source: 'custom', multiplierMode: 'fixed', damageType: 'normal', baseMult: 1 }
const old = { id: 'old', skillGroupId: ' g ', memberAgents: [{ skillId: 'private' }] }
const prepared = [{ id: 'p', skillId: 's' }, old]
const variant = (id, ref, extra = {}) => ({ id, name: id, kind: 'editable', slots: [{ prepared, flow: [
  { id: 'r', preparedId: ref, count: 1, ...extra },
  { id: 'r2', preparedId: 'p', count: 1, editorGroupId: '7' },
] }] })
const a = variant('a', 'p', { editorGroupId: '7' })
const b = variant('b', 'old')
const c = variant('c', 'p', { memberOverrides: [] })
const entry = { id: 'source', name: '示例', teamSlots: [], savedAt: 1, panelState: {}, flowVariants: { activeId: 'b', variants: [a, b, c] } }
const pack = { type: 'zzz-hp-schemes', version: 5, schemes: { source: entry }, customSkills: [skill, { ...skill, id: 'private', ownerGroupId: 'g' }],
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
  assert.match(quarantined[0].reason, /招式 s 来源冲突/)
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

for (const supplied of [true, false]) {
  test('只公开健康流程与普通准备依赖，管理员仍可取回原组，组定义存在=' + supplied, () => {
    const input = supplied ? pack : { ...pack, skillGroups: [] }
    const { rows, quarantined } = buildSharedSchemeRows(input)
    assert.equal(rows.length, 1)
    assert.deepEqual(rows[0].payload.flowVariants, { activeId: 'a', variants: [a, c] })
    assert.deepEqual(rows[0].dependencies, { customSkills: [skill], skillGroups: [] })
    assert.deepEqual(referencedSchemeDependencies(input, entry), rows[0].dependencies)
    assert.equal(quarantined.length, 1)
    assert.match(quarantined[0].reason, /旧.*自行重建/)
    assert.deepEqual(quarantined[0].raw, entry)
    assert.deepEqual(quarantined[0].dependencies.skillGroups, input.skillGroups)
    assert.deepEqual(quarantined[0].dependencies.referencedGroupIds, ['g'])
    const healthy = { ...entry, flowVariants: { activeId: 'a', variants: [a] } }
    const only = buildSharedSchemeRows({ ...input, schemes: { healthy } })
    assert.equal(only.quarantined.length, 0)
    assert.deepEqual(only.rows[0].payload.flowVariants, healthy.flowVariants)
  })
}
test('旧单流程、旧覆盖和非法标记保留原文，合法占位正常', () => {
  const check = createLegacyFlowFormulaCheck({ ...pack, converted: new Map(), professions: new Map() })
  for (const invalid of [b, variant('x', 'p', { memberOverrides: [{ skillId: 'private' }] }),
    variant('x', 'p', { editorGroupId: 7 }), variant('x', 'p', { editorGroupId: 'g', count: 2 })]) {
    const raw = { ...entry, flowVariants: undefined, slots: invalid.slots }
    const result = buildSharedSchemeRows({ ...pack, schemes: { raw } })
    assert.equal(result.rows.length, 0)
    assert.deepEqual(result.quarantined[0].raw, raw)
    const archive = check(raw, '旧方案').flowVariants
    assert.equal(archive.activeId, null)
    assert.deepEqual(JSON.parse(archive.variants[0].rawJson).slots, invalid.slots)
  }
  for (const memberOverrides of [null, [], undefined]) {
    const good = variant('ok', 'p', { memberOverrides })
    assert.equal(normalizeFlowVariantArchive({ variants: [good] }).activeId, 'ok')
  }
})
