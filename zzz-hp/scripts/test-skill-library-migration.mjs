import assert from 'node:assert/strict'
import { loadCustomSkills, replaceCustomSkills } from '../src/utils/skillLibrary.ts'
import { buildSkillContextFromHit, resolveSkillPreviews } from '../src/utils/resolvedHit.ts'
import { effectMatchesContext, normalizeBuffEffect } from '../src/utils/buffEffect.ts'

const stored = new Map()
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, String(value)),
  removeItem: (key) => stored.delete(key),
} })
const custom = { id: 'custom', name: '追击', agentId: 'owner', damageType: 'direct',
  skillTypes: ['basic', 'followUp'], baseMult: 145, multiplierMode: 'fixed',
  multiplierCorrectionPercent: 15, intrinsicMultipliers: { settlementDmgMult: 0 },
}
replaceCustomSkills([custom])
const before = new Map(stored)
const [loaded] = loadCustomSkills()
assert.deepEqual(stored, before, '读取招式库不运行历史数据转换')
assert.deepEqual(loaded.skillTypes, ['basic', 'followUp'])
assert.equal(loaded.multiplierCorrectionPercent, 15)
assert.deepEqual(loaded.intrinsicMultipliers, { settlementDmgMult: 0 })
const hits = resolveSkillPreviews({
  slots: [{ prepared: [{ id: 'prepared', skillId: loaded.id }], flow: [] }],
  teamSlots: [{ agentId: 'owner', rank: 0 }],
  findSkill: (id) => id === loaded.id ? loaded : null,
})
assert.ok(hits.length, '实际准备招式解析成功')
const followUp = normalizeBuffEffect({ id: 'bonus', kind: 'fixed', stat: 'dmgBonus', value: 10,
  skillTargets: [{ kind: 'skillType', skillType: 'followUp' }],
})
assert.ok(effectMatchesContext(followUp, buildSkillContextFromHit(hits[0], '火')))
