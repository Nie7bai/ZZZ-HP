import assert from 'node:assert/strict'
const {
  parseCustomSkillList,
} = await import('../src/utils/skillLibrary.ts')
const { skillFingerprint } = await import('../src/utils/schemePack.ts')
const { findPresetSkillDefinitionProblems } = await import('../src/api/calculatorBuffs.ts')
const currentSkill = {
  id: 'skill-current-1',
  name: '现行固定招式',
  agentId: 'agent-1',
  damageType: 'normal',
  skillTypes: ['basic'],
  baseMult: 250,
  multiplierMode: 'fixed',
  multiplierTalentLevelKey: null,
  multiplierCorrectionPercent: 25,
  isPolarDisorder: false,
}
const legacySkill = {
  id: 'skill-legacy-1',
  name: '旧本机招式',
  agentId: 'agent-1',
  damageType: 'normal',
  skillTypes: ['basic'],
  baseMult: 250,
  baseMultFactor: 80,
  multSource: 'nanoka',
  damagePercentage: 3120,
  damagePercentageGrowth: 1000,
}
assert.equal(parseCustomSkillList([currentSkill])[0].id,currentSkill.id)
assert.throws(()=>parseCustomSkillList([legacySkill]))
const zero = { ...currentSkill, baseMult: 0 }
assert.deepEqual(findPresetSkillDefinitionProblems(zero), [])
assert.equal(parseCustomSkillList([zero])[0].multiplierMode, 'fixed')
const oldFixedZero = { ...currentSkill, baseMult: 0 }
delete oldFixedZero.multiplierMode
assert.throws(() => parseCustomSkillList([oldFixedZero]), /multiplierMode/)
// 5) 现行指纹不再含退役 baseMultFactor
const fingerprint = skillFingerprint({
  name: '现行固定招式', agentId: 'agent-1', damageType: 'normal', skillTypes: ['basic'],
  element: '', note: '', baseMult: 250, settlementMult: undefined, intrinsicMultipliers: undefined,
  multSource: null, damagePercentage: undefined, damagePercentageGrowth: undefined, radianceTalentKey: null,
  multiplierMode: 'fixed', multiplierTalentLevelKey: null, multiplierCorrectionPercent: 25, isPolarDisorder: false,
})
assert.equal(fingerprint.includes('baseMultFactor'), false)

console.log('P4c 前端读取/拒绝边界回归通过')
