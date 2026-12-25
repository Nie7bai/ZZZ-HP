import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BUFFS_JSON } from './_paths.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { makePanel, testAgent } from './_effectPipelineHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { buildOptimalEvalContext, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { normalizeSelfTeamBuffs } from '../src/utils/calculatorUi.ts'
import { effectMatchesContext, effectsToFlatMods } from '../src/utils/buffEffect.ts'
import { buildEffectRows, changeRowZone, toggleRowDamageType } from '../src/utils/buffEffectRows.ts'
import { findBuffStatZoneById } from '../src/utils/buffStatZones.ts'
import { damageTypesOf } from '../src/utils/buffDamageTypes.ts'

const { driveDiscs } = JSON.parse(readFileSync(BUFFS_JSON, 'utf8'))
function gear(name, {element = '火', profession = '锋御', teammate = false, provider = {}, panel = {}, damageType = 'sharpen', skillTypes = ['basic']} = {}) {
  const disc = driveDiscs.find(d => d.name === name)
  assert.ok(disc, name)
  const f = eventFixture({
    agents: [testAgent('owner', {element, profession}), testAgent('power', provider)],
    effects: [], damageType, panels: {owner: makePanel(panel), power: makePanel()},
    skillDefinition: {element, skillTypes, multiplierMode: 'fixed', baseMult: 100},
  })
  f.teamSlots[teammate ? 1 : 0].fourPieceDriveDiscId = disc.id
  const args = eventRuntimeInput(f, {contextInput: {driveDiscs, isFengYu: profession === '锋御',
    enemyInput: {...f.context.enemyInput, defense: 180}}})
  const runtime = createBuffCalculationRuntime(args)
  return {args, runtime, hit: f.hits[0]}
}

// 固定同一角色、同一个招式 ID，依次切换类型与元素，核对数字、详情和求解路径。
const star = driveDiscs.find(d => d.name === '星之碑')
const { runtime, hit, args } = gear(star.name)
const events = [
  ['normal', '火', 180], ['sharpen', '火', 144], ['sharpen', '物理', 180],
  ['pierce', '火', 180], ['sharpen', '冰', 180], ['normal', '火', 180], ['sharpen', '火', 144],
].map(([damageType, elementOverride, expected], index) => {
  const event = { ...hit, elementOverride, skill: { ...hit.skill, damageType } }
  const numbers = runtime.getHitNumbers(event)
  const detail = runtime.getHitDetail(event).evaluation
  const label = elementOverride + ' ' + damageType
  assert.equal(numbers.result.effectiveDefense, expected, label)
  assert.equal(detail.result.effectiveDefense, expected, label)
  assert.equal(numbers.perHit, detail.perHit)
  assert.equal(detail.finalPanel.critRate, 17, '四件套常驻 12% 暴击率')
  return { ...event, id: String(index) }
})
const ctx = buildOptimalEvalContext({ ...args.contextInput, hits: events })
const solved = evaluateAffixCounts(ctx, createEmptyAffixCounts())
assert.deepEqual(solved.eventLines.map(line => line.effectiveDefense), [180, 144, 180, undefined, 180, 180, 144])
assert.equal(runtime.getGlobalPanelStages(0).finalBreakdown.finalPanel.reduceDefense, 0)
assert.equal(star.twoPieceMods.externalDefPercent, 16)
assert.equal(star.fourPieceBuffs.selfMods.reduceDefense, 0)
assert.equal(star.fourPieceBuffs.selfMods.critRate, 12)
const other = gear(star.name, { profession: '强攻' })
assert.equal(other.runtime.getHitNumbers(other.hit).result.effectiveDefense, 180)
for (const pack of [star.fourPieceBuffs, { effects: star.fourPieceBuffs.effects }]) {
  const effect = normalizeSelfTeamBuffs(pack).effects.find(e => e.stat === 'reduceDefense')
  assert.deepEqual(effect.conditions?.damageTypes, ['sharpen'])
  assert.deepEqual(effect.elementFilter, ['火'])
  assert.equal(effectMatchesContext(effect, { damageKind: 'anomaly', anomalySubKind: 'disorder' }), false)
}

// 锐化增伤的锁定类型也适用于没有新条件的旧记录，以及误选其他类型的导入记录。
const wing = driveDiscs.find(d => d.name === '赤翼夜曲').fourPieceBuffs
const bonus = wing.effects.find(e => e.stat === 'sharpenDmgBonus')
for (const conditions of [undefined, { damageTypes: ['normal'] }, { damageTypes: ['normal', 'sharpen'] }]) {
  const legacy = { ...bonus, conditions }
  assert.deepEqual(damageTypesOf(legacy), ['sharpen'])
  assert.equal(effectMatchesContext(legacy, null), false)
  assert.equal(effectMatchesContext(legacy, { generic: true, damageKind: 'direct' }), false)
  assert.equal(effectMatchesContext(legacy, { damageKind: 'direct', directSubKind: 'normal' }), false)
  assert.equal(effectMatchesContext(legacy, { damageKind: 'direct', directSubKind: 'sharpen' }), true)
  assert.equal(effectMatchesContext(legacy, { damageKind: 'anomaly', anomalySubKind: 'attributeAnomaly' }), false)
  assert.equal(effectsToFlatMods([legacy], 'team').sharpenDmgBonus, 0)
}

// 团队增益按受益角色这次攻击的伤害类型决定，精准核对增益来源，不能只检查最终乘数。
const team = gear('赤翼夜曲', { teammate: true, provider: { profession: '击破' } })
for (const damageType of ['sharpen', 'normal', 'pierce', 'sharpen']) {
  const event = { ...team.hit, skill: { ...team.hit.skill, damageType } }
  const detail = team.runtime.getHitDetail(event).evaluation
  const expected = damageType === 'sharpen' ? 8 : 0
  assert.equal(detail.breakdown.combatMods.sharpenDmgBonus, expected)
  assert.equal(detail.result.sharpenDmgMultiplier, 1 + expected / 100)
  assert.equal(detail.finalPanel.critDmg, 50, '装备者的 30% 暴伤不传给队友')
}
assert.equal(team.runtime.getGlobalPanelStages(0).finalBreakdown.combatMods.sharpenDmgBonus, 0)
const owner = gear('赤翼夜曲', { profession: '击破', damageType: 'normal' })
assert.equal(owner.runtime.getHitDetail(owner.hit).evaluation.finalPanel.critDmg, 80)

// 从其他字段切入锁定乘区时，无论原有值或传入选择如何，都只能写回锐化。
const initial = [star.fourPieceBuffs.effects.find(e => e.stat === 'critRate')]
const zone = findBuffStatZoneById('zone:sharpenDmgBonus')
const selected = changeRowZone(initial, buildEffectRows(initial)[0], zone, ['normal'])
assert.deepEqual(selected[0].conditions?.damageTypes, ['sharpen'])
assert.deepEqual(toggleRowDamageType(selected, buildEffectRows(selected)[0], 'normal'), selected)
const flat = normalizeSelfTeamBuffs({ selfMods: { sharpenDmgBonus: 8, critRate: 5 } })
assert.deepEqual(flat.effects.find(e => e.stat === 'sharpenDmgBonus').conditions?.damageTypes, ['sharpen'])
assert.equal(flat.selfMods.sharpenDmgBonus, 0)
assert.equal(flat.selfMods.critRate, 5)

// 其他套装仍按实际招式的元素和类型过滤，四件套自带的两件套也单独计算。
for (const [name, type, elementOverride, expected] of [
  ['混沌爵士', 'basic', '火', 15], ['混沌爵士', 'basic', '电', 15], ['混沌爵士', 'basic', '冰', 0],
  ['混沌爵士', 'specialEnhanced', '冰', 20], ['混沌爵士', 'specialEnhanced', '火', 35],
  ['法厄同之歌', 'basic', '以太', 25], ['法厄同之歌', 'basic', '火', 0],
  ['河豚电音', 'ultimate', '火', 20], ['河豚电音', 'basic', '火', 0],
  ['极地重金属', 'basic', '冰', 50], ['极地重金属', 'dash', '火', 40], ['极地重金属', 'ultimate', '冰', 10],
]) {
  const sample = gear(name, { skillTypes: [type], damageType: 'normal' })
  const detail = sample.runtime.getHitDetail({ ...sample.hit, elementOverride }).evaluation
  assert.equal(detail.finalPanel.dmgBonus, expected, [name, type, elementOverride].join(' '))
}

console.log('PASS 星之碑火属性锐化限制、锐化增伤锁定、面板与求解一致性')
