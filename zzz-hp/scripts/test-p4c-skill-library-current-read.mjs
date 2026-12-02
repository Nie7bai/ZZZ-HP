import assert from 'node:assert/strict'

const stored = new Map()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
  },
})

const {
  CustomSkillMigrationRequiredError,
  loadCustomSkills,
  parseCustomSkillList,
  removeCustomSkill,
  saveCustomSkills,
  upsertCustomSkill,
} = await import('../src/utils/skillLibrary.ts')
const { skillFingerprint } = await import('../src/utils/schemePack.ts')
const { findPresetSkillDefinitionProblems } = await import('../src/api/calculatorBuffs.ts')

const CUSTOM_KEY = 'zzz-hp-skill-library-custom'
const currentSkill = {
  id: 'skill-current-1',
  name: '现行固定招式',
  agentId: 'agent-1',
  damageType: 'direct',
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
  damageType: 'direct',
  skillTypes: ['basic'],
  baseMult: 250,
  baseMultFactor: 80,
  multSource: 'nanoka',
  damagePercentage: 3120,
  damagePercentageGrowth: 1000,
}

function resetStore(records) {
  stored.clear()
  stored.set(CUSTOM_KEY, JSON.stringify(records))
}

// 1) 已切换数据正确读写
resetStore([currentSkill])
assert.equal(loadCustomSkills().length, 1)
saveCustomSkills([{ ...currentSkill, name: '改名后' }])
assert.equal(JSON.parse(stored.get(CUSTOM_KEY))[0].name, '改名后')
assert.equal(upsertCustomSkill({ ...currentSkill, baseMult: 300 })[0].baseMult, 300)
const zero = { ...currentSkill, baseMult: 0 }
assert.deepEqual(findPresetSkillDefinitionProblems(zero), [])
assert.equal(parseCustomSkillList([zero])[0].multiplierMode, 'fixed')
assert.equal(upsertCustomSkill(zero)[0].baseMult, 0)
assert.equal(loadCustomSkills()[0].multiplierMode, 'fixed')
assert.equal(loadCustomSkills()[0].baseMult, 0)
assert.deepEqual(removeCustomSkill('skill-current-1'), [])
assert.equal(JSON.parse(stored.get(CUSTOM_KEY)).length, 0)

// 2) 旧记录加载报一次性迁移，且字节原封
const legacyBytes = JSON.stringify([legacySkill])
resetStore([legacySkill])
const before = stored.get(CUSTOM_KEY)
assert.equal(before, legacyBytes)
assert.throws(() => loadCustomSkills(), (error) => {
  assert.ok(error instanceof CustomSkillMigrationRequiredError)
  assert.match(error.message, /一次性迁移/)
  assert.match(error.message, /skill-legacy-1/)
  return true
})
assert.equal(stored.get(CUSTOM_KEY), before)

// 3) 有旧记录时 upsert / remove 先拒绝，不写盘
assert.throws(() => upsertCustomSkill({ ...currentSkill, id: 'skill-new' }), CustomSkillMigrationRequiredError)
assert.equal(stored.get(CUSTOM_KEY), legacyBytes)
assert.throws(() => removeCustomSkill('skill-legacy-1'), CustomSkillMigrationRequiredError)
assert.equal(stored.get(CUSTOM_KEY), legacyBytes)

// 4) 现行记录即使显式携带退役键 null 也按旧记录拒绝
const nullRetired = { ...currentSkill, id: 'skill-null-retired', intrinsicMultipliers: { directDmgMult: null } }
resetStore([nullRetired])
assert.throws(() => loadCustomSkills(), CustomSkillMigrationRequiredError)

const oldFixedZero = { ...currentSkill, baseMult: 0 }
delete oldFixedZero.multiplierCorrectionPercent
delete oldFixedZero.isPolarDisorder
resetStore([oldFixedZero])
assert.throws(() => loadCustomSkills(), CustomSkillMigrationRequiredError)
assert.throws(() => parseCustomSkillList([oldFixedZero]), /一次性迁移/)
assert.equal(stored.get(CUSTOM_KEY), JSON.stringify([oldFixedZero]))

// 5) 现行指纹不再含退役 baseMultFactor
const fingerprint = skillFingerprint({
  name: '现行固定招式', agentId: 'agent-1', damageType: 'direct', skillTypes: ['basic'],
  element: '', note: '', baseMult: 250, settlementMult: undefined, intrinsicMultipliers: undefined,
  multSource: null, damagePercentage: undefined, damagePercentageGrowth: undefined, radianceTalentKey: null,
  multiplierMode: 'fixed', multiplierTalentLevelKey: null, multiplierCorrectionPercent: 25, isPolarDisorder: false,
})
assert.equal(fingerprint.includes('baseMultFactor'), false)

console.log('P4c 前端读取/拒绝边界回归通过')
