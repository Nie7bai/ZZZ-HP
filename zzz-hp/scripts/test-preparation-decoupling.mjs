import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveFlow } from '../src/utils/resolvedHit.ts'

const skill = { id: 's', name: '出招', agentId: 'yixuan', source: 'custom', damageType: 'normal',
  baseMult: 123, multiplierMode: 'fixed', skillTypes: ['basic'] }
const row = { id: 'r', count: 1, ownerAgentId: skill.agentId, skillId: skill.id, skillSource: skill.source }
const resolve = (prepared) => resolveFlow({ slots: [{ prepared, flow: [row] }],
  teamSlots: [{ agentId: skill.agentId }], findSkill: id => id === skill.id ? skill : null })

test('普通出招不依赖准备项，取消准备不影响事件', () => {
  const direct = resolve([])
  assert.equal(direct.hits[0]?.id, 'r')
  assert.deepEqual(direct, resolve([{ id: 'p', skillId: 's', skillSource: 'custom' }]))
})

test('草稿和命名方案都拒绝重复准备与准备区角色设置', async () => {
  const { selectionStructureIssue, schemeStructureIssue } = await import('@shared/schemeValidation.js')
  const item = { id: 'a', skillId: 'x', skillSource: 'preset' }
  for (const preparation of [[[item, { ...item, id: 'b' }]], [[{ ...item, triggerAgentId: 'other' }]]]) {
    assert.match(schemeStructureIssue({ preparation }), /准备列表/)
    assert.match(selectionStructureIssue({ preparation }), /准备列表/)
  }
})
