import assert from 'node:assert/strict'
import { resolveCurtainCap } from '../src/zones/scheme.ts'

const agentId = 'yeshunguang'
for (const name of ['明心境·普通攻击', '终结技：逐云惊霆', '终结技：斩妄开天', '登场技：照影']) {
  for (const [rank, cap] of [
    [0, 2.1],
    [3, 2.1],
    [4, 3],
    [6, 3],
    [NaN, 2.1],
  ]) {
    const team = [
      { agentId: 'other', rank: 6 },
      { agentId, rank },
    ]
    assert.equal(resolveCurtainCap({ agentId, name }, team), cap)
    assert.equal(resolveCurtainCap({ agentId: 'other', name }, team), null)
    assert.equal(resolveCurtainCap({ agentId: '', name }, team), null)
    assert.equal(resolveCurtainCap({ agentId, name: '普通攻击' }, team), null)
  }
}
