import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BUFFS_JSON } from './_paths.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { buildOptimalEvalContext, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { normalizeSelfTeamBuffs } from '../src/utils/calculatorUi.ts'
import { effectInstanceId } from '../src/utils/buffEffect.ts'

const { agents, skills, wengines } = JSON.parse(readFileSync(BUFFS_JSON, 'utf8'))
const ex = 'sk-yanagi-disorder-mv0l7pqa'
const ultimate = 'sk-yanagi-disorder-mv0l80ea'
const agent = id => agents.find(a => a.id === id)
const polarStat = 'custom:disorderSkillCorrectionBonus'
function mindscapeEffect(agentId, rank, id) {
  const block = agent(agentId).mindscapeBuffs[rank].effectBlocks.find(b => b.effects.some(e => e.id === id))
  return effectInstanceId(`agent-0-${rank}`, block.id, block.effects.find(e => e.id === id), 'owner')
}
const grenadeId = mindscapeEffect('grace', 6, 'grace-6-full-energy-grenade')
const grenadeOn = {
  team: { enabledIds: {}, stacksByEffectId: {} },
  bySlot: { 0: { enabledIds: { [grenadeId]: true }, stacksByEffectId: {}, manualTouchedIds: { [grenadeId]: true } } },
}

// 使用库里的实际招式和影画，只隔离与本断言无关的其他档位。
function calculate(skillId, rank, { power = 'owner', factor = 100, row, selection, extra, weapon, element } = {}) {
  const skill = skills.find(s => s.id === skillId)
  const source = agent(skill.agentId)
  const panel = makePanel({ atk: 2400, critRate: 0, mastery: 300, disorderBaseMult: 1000,
    disorderCompMult: 0, anomalyDuration: 0, disorderBaseMultFactor: factor })
  const f = eventFixture({
    mode: extra ? 'extra' : 'ordinary',
    effects: extra ?? [],
    agents: [testAgent('owner', { profession: source.profession, element: source.element }), testAgent('power')],
    damageType: skill.damageType,
    prepared: [{ id: 'prepared', skillId, skillSource: 'custom', anomalyPowerAgentId: power, triggerAgentId: 'owner' }],
    skillDefinition: { ...skill, agentId: 'owner', source: 'custom' },
    flow: [{ id: 'A', ownerAgentId: 'owner', skillId: skillId, skillSource: 'custom', anomalyPowerAgentId: power, triggerAgentId: 'owner', count: 1,
      staggerPhase: 'stagger', critMode: 'expected', buffOverrides: row }],
    panels: { owner: panel, power: { ...panel, atk: 2100, mastery: 250 } },
  })
  if (weapon) Object.assign(f.teamSlots[0], { wengineId: weapon.id, wengineRefine: 5 })
  f.teamSlots[0].rank = rank
  const ranks = skill.agentId === 'yanagi' ? [2, 6] : [6]
  if (!extra) f.agents[0].mindscapeBuffs = source.mindscapeBuffs.map((pack, i) =>
    normalizeSelfTeamBuffs(ranks.includes(i) ? pack : {}))
  const event = { ...f.hits[0], ...(element && { elementOverride: element }) }
  const args = eventRuntimeInput(f, { contextInput: {
    hits: [event], wengines: weapon ? [weapon] : [],
    skillTalentLevelsByAgent: { owner: { special: 12, basic: 12 } },
    ...(selection && { slotBuffSelections: selection }),
  } })
  const runtime = createBuffCalculationRuntime(args)
  const detail = runtime.getHitDetail(event).evaluation
  const solver = evaluateAffixCounts(buildOptimalEvalContext(args.contextInput), createEmptyAffixCounts())
  assert.equal(detail.perHit, runtime.getHitNumbers(event).perHit)
  assert.equal(detail.perHit, solver.grandTotal)
  return detail
}

const first = mindscapeEffect('yanagi', 2, 'eff-ms4qkjzo-r424yz')
const last = mindscapeEffect('yanagi', 6, 'eff-ms4qob0d-mk1bgo')
for (const power of ['owner', 'power']) {
  for (const [rank, expected] of [[0, [15]], [1, [15]], [2, [20, 35, 50]], [5, [20, 35, 50]], [6, [20, 35, 50, 65, 80]]]) {
    for (const [count, percent] of expected.entries()) {
      const row = { stacksByEffectId: { [first]: Math.min(count, 2), [last]: Math.max(0, count - 2) } }
      const d = calculate(ex, rank, { power, row })
      assert.equal(d.result.skillMultiplierCorrectionPercent, percent, '柳' + rank + '影额外突刺' + count)
      assert.equal(d.result.disorderMultFactor, percent / 100)
      assert.equal(d.result.disorderZone, percent / 10)
      if (rank >= 2) assert.ok(d.effectRecords.some(e => e.stat === polarStat && e.usedInputs.some(u => u.resultKey === 'disorderZone')))
    }
  }
  assert.equal(calculate(ultimate, 6, { power }).result.disorderMultFactor, 0.15)
  assert.equal(calculate(ex, 6, { power, row: { disabledEffectIds: [first, last] } }).result.disorderMultFactor, 0.2)
  assert.equal(calculate(ex, 6, { power }).result.disorderMultFactor, 0.8)
  const extra = agent('yanagi').mindscapeBuffs[2].effects
  const viaExtra = calculate(ex, 0, { power, extra, factor: 120 })
  const viaRank = calculate(ex, 2, { power, factor: 120 })
  assert.equal(viaExtra.result.disorderMultFactor, 0.6)
  assert.equal(viaExtra.perHit, viaRank.perHit)
  assert.equal(calculate(ultimate, 0, { power, extra }).result.disorderMultFactor, 0.15)
}

for (const [id, base, doubled] of [[1181005, 0.85, 1.7], [1181006, 3.341, 6.682],
  [1181018, 11.277, 11.277], [1181019, 0.849, 0.849], [1181020, 1.755, 1.755]]) {
  const key = 'sk-grace-nk-' + id + '-main'
  const active = { selection: grenadeOn }
  assert.equal(calculate(key, 5, active).result.directDmgMultZone, base)
  assert.equal(calculate(key, 6).result.directDmgMultZone, base)
  assert.equal(calculate(key, 6, active).result.directDmgMultZone, doubled)
  assert.equal(calculate(key, 6, { ...active, row: { disabledEffectIds: [grenadeId] } }).result.directDmgMultZone, base)
}
const cutter = wengines.find(w => w.name === '裁纸刀')
assert.match(cutter.refinementBuffs[3].effectBlocks[0].note, /21\.8%.*14\.5%/)
assert.match(cutter.refinementBuffs[4].effectBlocks[0].note, /24%.*16%/)
const normal = skills.find(s => s.agentId === 'lycaon' && s.name === '普通攻击：狩月舞步·一段')
assert.equal(calculate(normal.id, 0, { weapon: cutter, element: '物理' }).finalPanel.dmgBonus, 24)
assert.equal(calculate(normal.id, 0, { weapon: cutter, element: '冰' }).finalPanel.dmgBonus, 0)
console.log('T62 柳、格莉丝、裁纸刀逐击与求解通过')
