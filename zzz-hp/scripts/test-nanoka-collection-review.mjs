import assert from 'node:assert/strict'
import {
  createNanokaPendingSkillReview,
  createNanokaSkillReview,
  selectedNanokaSkills,
  selectedPendingNanokaSkills,
} from '../src/utils/nanokaCollectionReview.ts'

const expect = { baseMult: 100, damagePercentage: 20, damagePercentageGrowth: 5, multSource: 'nanoka' }
const plan = {
  create: [{ id: 'new-1', name: '新增招式', baseMult: 120 }],
  overwrite: [{ id: 'old-1', name: '已有招式', from: 100, to: 130, expect }],
  skipSame: [{ id: 'same-1', name: '已一致', baseMult: 200 }],
  existingManual: [], unmatchedLocal: [],
}
const entries = createNanokaSkillReview(plan)
assert.equal(entries.length, 2, '已一致招式不再占据审核列表')
assert.deepEqual(selectedNanokaSkills(entries), [{ id: 'new-1', action: 'create' }], '默认只勾选新增')
entries[1].checked = true
assert.deepEqual(selectedNanokaSkills(entries)[1], { id: 'old-1', action: 'overwrite', expect }, '明确选择覆盖时携带预览旧值')
entries[0].written = true
assert.deepEqual(selectedNanokaSkills(entries), [{ id: 'old-1', action: 'overwrite', expect }], '已处理项不会再次提交')
entries[1].checked = false
assert.deepEqual(selectedNanokaSkills(entries), [], '撤销勾选后不提交')
assert.equal(plan.create[0].baseMult, 120)

const preview = {
  key: 'direct|100|普通攻击：同名|伤害倍率',
  name: '普通攻击：同名',
  damageType: 'direct',
  candidates: [
    { id: 'candidate-a', agentId: 'agent-a', damageType: 'direct', creationSource: 'nanoka', expect },
    { id: 'candidate-b', agentId: 'agent-a', damageType: 'direct', creationSource: 'nanoka', expect: { ...expect, baseMult: 92 } },
    { id: 'other-agent', agentId: 'agent-b', damageType: 'direct', creationSource: 'nanoka', expect },
    { id: 'wrong-type', agentId: 'agent-a', damageType: 'anomalyRelease', creationSource: 'nanoka', expect },
  ],
}
const pending = createNanokaPendingSkillReview({ ...plan, pending: [preview] })
assert.equal(pending[0].selectedId, '')
assert.deepEqual(selectedPendingNanokaSkills(pending, 'agent-a'), [])
pending[0].selectedId = 'candidate-b'
assert.deepEqual(selectedPendingNanokaSkills(pending, 'agent-a'), [], '只选目标时不提交覆写')
pending[0].checked = true
assert.deepEqual(selectedPendingNanokaSkills(pending, 'agent-a'), [{
  id: 'candidate-b', action: 'overwrite', segmentKey: preview.key, expect: { ...expect, baseMult: 92 },
}])
for (const invalid of ['other-agent', 'wrong-type', 'unknown', '']) {
  pending[0].selectedId = invalid
  assert.deepEqual(selectedPendingNanokaSkills(pending, 'agent-a'), [])
}
pending[0].selectedId = 'candidate-b'
pending[0].written = true
assert.deepEqual(selectedPendingNanokaSkills(pending, 'agent-a'), [])
const manual = createNanokaPendingSkillReview({ ...plan, pending: [{
  ...preview,
  damageType: 'anomalyRelease',
  candidates: [
    { id: 'manual-release', agentId: 'agent-a', damageType: 'anomalyRelease', creationSource: 'manual', expect },
    { id: 'tagged-release', agentId: 'agent-a', damageType: 'anomalyRelease', creationSource: 'nanoka',
      expect: { ...expect, multSource: null } },
  ],
}] })
Object.assign(manual[0], { selectedId: 'manual-release', checked: true })
assert.deepEqual(selectedPendingNanokaSkills(manual, 'agent-a'), [], '自建来源仍受保护')
manual[0].selectedId = 'tagged-release'
assert.deepEqual(selectedPendingNanokaSkills(manual, 'agent-a'), [{
  id: 'tagged-release', action: 'overwrite', segmentKey: preview.key, expect: { ...expect, multSource: null },
}], '已补标 Nanoka 后，即使没有旧倍率来源标记也能参加覆写')
console.log('nanoka 采集审核：新增默认、覆盖确认、旧值快照、已处理排除和撤销勾选通过')
