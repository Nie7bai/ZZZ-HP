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
const preview = buildPresetFlowPreview(firstGroup, lookup, firstGroup.agentId)
assert.equal(preview.totalRows, expectedRows.length)
assert.deepEqual(preview.rows.map(row => row.skill.id), expectedRows)
assert.equal(preview.invalidMembers, 0)
assert.equal(preview.truncated, false)
const limited = buildPresetFlowPreview(firstGroup, lookup, firstGroup.agentId, 1)
assert.equal(limited.rows.length, 1)
assert.equal(limited.truncated, expectedRows.length > 1)
const invalidGroup = { ...firstGroup, members: [...firstGroup.members,
  { skillId: 'missing-skill', order: 999, count: 2, includeInFlow: true }] }
const invalidPreview = buildPresetFlowPreview(invalidGroup, lookup, firstGroup.agentId)
assert.equal(invalidPreview.totalRows, expectedRows.length + 2)
assert.equal(invalidPreview.invalidMembers, 1)
assert.ok(invalidPreview.rows.slice(-2).every(row => row.invalid && row.name === 'missing-skill'))
console.log('预设组与逐行手工出招、重复插入、解散一致', data.skillGroups.length, count)
