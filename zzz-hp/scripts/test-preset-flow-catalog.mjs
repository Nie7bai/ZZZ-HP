import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildSkillDirectory } from '@shared/skillFlowArchive.js'
import { createPresetFlowEntries } from '../src/utils/flowIds.ts'
import { buildPresetFlowPreview } from '../src/utils/presetFlowPreview.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { BUFFS_JSON } from './_paths.mjs'

const data = JSON.parse(fs.readFileSync(BUFFS_JSON, 'utf8'))
const { lookup } = buildSkillDirectory(data.skills, [])
let count = 0
for (const group of data.skillGroups) {
  const ownerAgentId = group.agentId
  const agent = data.agents.find(item => item.id === ownerAgentId)
  const rows = new Set()
  const groups = new Set()
  const insert = () => createPresetFlowEntries(group, lookup, ownerAgentId, agent.element, rows, groups)
  const first = insert()
  const second = insert()
  const expected = [...group.members].sort((a,b) => a.order - b.order)
    .flatMap(member => Array(member.count).fill(member.skillId))
  const preview = buildPresetFlowPreview(group, lookup, ownerAgentId, agent.element)
  assert.equal(preview.invalidMembers, 0)
  assert.deepEqual(preview.rows.map(row => row.skill.id), expected.slice(0, 200))
  assert.equal(groups.size, 2)
  assert.equal(rows.size, 2 * expected.length)
  assert.notEqual(first[0].editorGroupId, second[0].editorGroupId)
  const resolve = flow => {
    const result = resolveFlow({ slots: [{ flow }], teamSlots: [{ agentId: ownerAgentId }], findSkill: lookup })
    assert.equal(result.referenceProblem, undefined)
    assert.equal(result.hits.length, expected.length)
    return result.hits
  }
  for (const batch of [first, second]) {
    const manual = expected.map((skillId, i) => ({
      id: batch[i].id, skillId, skillSource: 'preset', ownerAgentId,
      count: 1, staggerPhase: 'normal', critMode: 'expected',
    }))
    const ungrouped = batch.map(({ editorGroupId: _group, ...row }) => row)
    assert.deepEqual(ungrouped, manual)
    assert.deepEqual(resolve(batch), resolve(manual))
    assert.deepEqual(resolve(ungrouped), resolve(manual))
  }
  count += expected.length
}
const firstGroup = data.skillGroups[0]
const expectedRows = [...firstGroup.members].sort((a, b) => a.order - b.order)
  .flatMap(member => Array(member.count).fill(member.skillId))
const element = data.agents.find(agent => agent.id === firstGroup.agentId).element
const preview = buildPresetFlowPreview(firstGroup, lookup, firstGroup.agentId, element)
assert.equal(preview.totalRows, expectedRows.length)
assert.deepEqual(preview.rows.map(row => row.skill.id), expectedRows)
assert.equal(preview.invalidMembers, 0)
assert.equal(preview.truncated, false)
const limited = buildPresetFlowPreview(firstGroup, lookup, firstGroup.agentId, element, 1)
assert.equal(limited.rows.length, 1)
assert.equal(limited.truncated, expectedRows.length > 1)
const invalidGroup = { ...firstGroup, members: [...firstGroup.members,
  { skillId: 'missing-skill', order: 999, count: 2, includeInFlow: true }] }
const invalidPreview = buildPresetFlowPreview(invalidGroup, lookup, firstGroup.agentId, element)
assert.equal(invalidPreview.totalRows, expectedRows.length + 2)
assert.equal(invalidPreview.invalidMembers, 1)
assert.ok(invalidPreview.rows.slice(-2).every(row => row.invalid && row.name === 'missing-skill'))
const member = { skillId: 'ice', count: 1, order: 0 }
const findIce = () => ({ id: 'ice', source: 'preset', agentId: '', element: '冰' })
for (const [ownerElement, members, invalid] of [
  ['冰', [member], 0],
  ['火', [member], 1],
  ['冰', [member, member], 1],
  ['冰', [null, { ...member, includeInFlow: false }], 2],
  ['冰', [{ ...member, count: 200 }, { ...member, order: 1, includeInFlow: false }], 1],
  ['冰', [{ ...member, order: 3 }, { ...member, order: 1, count: 2, includeInFlow: false }], 1],
]) {
  const group = { name: '公共预设', agentId: '', members }
  const result = buildPresetFlowPreview(group, findIce, 'a', ownerElement)
  const insert = () => createPresetFlowEntries(group, findIce, 'a', ownerElement, new Set(), new Set())
  assert.equal(result.invalidMembers, invalid)
  if (invalid) assert.throws(insert, error => error.message === result.issue)
  else assert.equal(insert().length, 1)
  if (result.totalRows === 201) {
    assert.equal(result.rows.length, 200)
    assert.ok(result.rows.every(row => !row.invalid))
  }
  if (members[0]?.order === 3) assert.deepEqual(result.rows.map(row => row.invalid), [true, true, false])
}
console.log('预设组与逐行手工出招、重复插入、解散一致', data.skillGroups.length, count)
