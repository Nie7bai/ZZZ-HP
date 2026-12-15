/**
 * T40 P0-red：事件公式缺陷复现（Spec v0.3 §6.1-4，Plan P0）。
 *
 * 三个用例独立收集失败并非零退出：
 * 1. 切换编辑槽位/职业不得改写固定直伤事件的公式（流程/详情/空词条）。
 * 2. finalDmgBonus 实际参与最终伤害区时必须登记 usedInputs。
 * 3. 附加伤害不得把并行计算中的攻击力登记为直接采用；主段 3238 为正对照。
 *
 * 运行：.\node_modules\.bin\vite-node.cmd scripts/test-t40-event-formula.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { collectAllBuffEffects } from '../src/utils/panelBuffCalc.ts'
import { buildOptimalEvalContext, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { createBuffCalculationRuntime, evaluateSkillFlowHit } from '../src/utils/skillFlowCalculation.ts'
import { createDefaultAffixDriveDiscMainStats, createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { mindscapeWithEffects, testAgent, testSlot, makePanel, makePanelCtx, dummyBangboo } from './_effectPipelineHarness.mjs'

const data = JSON.parse(readFileSync(new URL('../../zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
const mainSkill = data.skills.find((item) => item.id === 'sk-yanagi-disorder-mv0l80ea')
const extraSkill = data.skills.find((item) => item.id === 'sk-yanagi-disorder-mv0l7pqa-additional')
const jufufu = data.agents.find((agent) => agent.name === '橘福福')
const finalDmgEffect = jufufu?.mindscapeBuffs?.[0]?.effects?.find((effect) => effect.id === 'eff-mwxjjibt-6d2b2y')

const failuresByTest = { 1: 0, 2: 0, 3: 0 }
const passesByTest = { 1: 0, 2: 0, 3: 0 }
function record(testId, label, condition, detail) {
  if (condition) { passesByTest[testId] += 1; console.log(`  PASS  [用例${testId}] ${label}`) }
  else { failuresByTest[testId] += 1; console.log(`  FAIL  [用例${testId}] ${label}${detail ? ` —— ${detail}` : ''}`) }
}

// —— 复用 test-additional-damage.mjs 的夹具函数（不加载执行原脚本） ——
function singlePrepared(skill) {
  return { id: `prep-${skill.id}`, skillId: skill.id, skillSource: 'custom', anomalyPowerAgentId: 'power', triggerAgentId: 'owner' }
}
function flowRow(preparedId, overrides = {}) {
  return { id: `flow-${preparedId}`, ownerAgentId: 'owner', preparedId, count: 1, staggerPhase: 'normal', critMode: 'expected', ...overrides }
}
function baseAgents({ ownerElement = '风', powerElement = '风' } = {}) {
  return [testAgent('owner', { element: ownerElement }), testAgent('power', { element: powerElement })]
}
function basePanels({ mastery = 400, powerAtk = 2000, powerMastery = 100, critRate = 0, critDmg = 0 } = {}) {
  return {
    owner: makePanel({ mastery, disorderCritRate: critRate, disorderCritDmg: critDmg }),
    power: makePanel({ atk: powerAtk, mastery: powerMastery, disorderBaseMult: 450, disorderCompMult: 125, anomalyDuration: 4 }),
  }
}
function buildEvent({ skills, prepared, flow, effects = [], agents = baseAgents(), panels = basePanels(), enemyInput, group = null }) {
  const skillMap = new Map(skills.map((skill) => [skill.id, skill]))
  agents[0].mindscapeBuffs = mindscapeWithEffects(effects)
  const teamSlots = agents.map((agent) => testSlot(agent.id))
  const panelContext = makePanelCtx({ teamSlots, agents, mainSlotIndex: 0, extraGains: [],
    activeSlotPanels: panels, mainExternal: panels[agents[0].id], skillTalentLevelsByAgent: { power: { basic: 12 } } })
  const items = collectAllBuffEffects(panelContext)
  const finalFlow = typeof flow === 'function' ? flow(items) : flow
  const resolvedFlow = resolveFlow({ teamSlots, slots: [{ prepared, flow: finalFlow }],
    findSkill: (id) => skillMap.get(id) ?? null, findSkillGroup: () => group })
  const context = buildOptimalEvalContext({ isMb: false, teamSlots, agents, wengines: [], bangboo: dummyBangboo(), bangbooRefine: 1,
    driveDiscs: [], mainSlotIndex: 0, driveDiscMainStats: createDefaultAffixDriveDiscMainStats(), baseDamageSource: 'atk',
    enemyInput: { level: 60, defense: 953, resistanceType: 'normal', vulnerableMultiplier: 1, staggerMultiplier: 1, specialMultiplier: 1, ...enemyInput },
    activeSlotPanels: panels, hits: resolvedFlow.hits, extraGains: [], skillTalentLevelsByAgent: { power: { basic: 12 } } })
  return { context, hits: resolvedFlow.hits, items, panelContext }
}
function run({ skills, prepared, flow, effects = [], agents = baseAgents(), panels = basePanels(), enemyInput, group = null }) {
  const fixture = buildEvent({ skills, prepared, flow, effects, agents, panels, enemyInput, group })
  const rows = fixture.hits.map((hit) => {
    const numeric = evaluateSkillFlowHit(fixture.context, null, hit)
    const detail = evaluateSkillFlowHit(fixture.context, null, hit, true)
    assert.ok(numeric && detail, '事件应可求值')
    return { skillId: hit.skill.id, perHit: numeric.perHit, detailPerHit: detail.perHit, result: detail.result, detail }
  })
  const affix = evaluateAffixCounts(fixture.context, createEmptyAffixCounts())
  return { ...fixture, rows, affixTotal: affix.grandTotal, sumPerHit: rows.reduce((sum, row) => sum + row.perHit, 0) }
}
function segment(skill, { effects = [], enemyInput, panels = basePanels(), agents = baseAgents(), skillDefinition = {}, rowOverrides = {} } = {}) {
  const finalSkill = { ...skill, ...skillDefinition }
  const prepared = singlePrepared(skill)
  return run({ skills: [finalSkill], prepared: [prepared], flow: [flowRow(prepared.id, rowOverrides)], effects, agents, panels, enemyInput })
}

// —— 用例 1：切换编辑槽位时，固定直伤事件不得改变公式 ——
const directSkill = {
  id: 'simple', name: 'test', source: 'custom', agentId: 'owner', damageType: 'normal',
  baseMult: 100, multiplierMode: 'fixed', skillTypes: ['basic'],
}
const directPrepared = { id: 'prep-simple', skillId: 'simple', skillSource: 'custom', anomalyPowerAgentId: 'power', triggerAgentId: 'owner' }
const directFlow = [{ id: 'flow-prep-simple', ownerAgentId: 'owner', preparedId: 'prep-simple', count: 1, staggerPhase: 'normal', critMode: 'expected' }]
const directEnemyInput = { level: 60, defense: 953, resistanceType: 'normal', vulnerableMultiplier: 1, staggerMultiplier: 1, specialMultiplier: 1 }

function buildDirectCase(powerProfession, mainSlotIndex) {
  const owner = testAgent('owner', { element: '风', profession: '强攻' })
  const power = testAgent('power', { element: '风', profession: powerProfession })
  const agents = [owner, power]
  const panels = {
    owner: makePanel({ hp: 12000, atk: 3000, def: 1000 }),
    power: makePanel({ hp: 9000, atk: 1500, def: 1300 }),
  }
  const teamSlots = agents.map((agent) => testSlot(agent.id))
  const resolved = resolveFlow({ teamSlots, slots: [{ prepared: [directPrepared], flow: directFlow }],
    findSkill: (id) => (id === directSkill.id ? directSkill : null), findSkillGroup: () => null })
  const editor = agents[mainSlotIndex]
  const isMb = editor.profession === '命破'
  const isFengYu = editor.profession === '锋御'
  const baseDamageSource = isMb ? 'pierce' : isFengYu ? 'def' : 'atk'
  const contextInput = {
    isMb, isFengYu, teamSlots, agents, wengines: [], bangboo: dummyBangboo(), bangbooRefine: 1,
    driveDiscs: [], mainSlotIndex, driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
    baseDamageSource, enemyInput: directEnemyInput, activeSlotPanels: panels, hits: resolved.hits, extraGains: [],
  }
  return { agents, panels, resolved, isMb, isFengYu, baseDamageSource, contextInput }
}

function test1() {
  console.log('\n--- 用例1：直伤事件随编辑槽位切换（期望恒为 1398） ---')
  for (const powerProfession of ['锋御', '命破']) {
    for (const mainSlotIndex of [0, 1]) {
      const built = buildDirectCase(powerProfession, mainSlotIndex)
      const label = `power=${powerProfession} mainSlotIndex=${mainSlotIndex} (isMb=${built.isMb},isFengYu=${built.isFengYu},baseDamageSource=${built.baseDamageSource})`
      const hit = built.resolved.hits[0]
      assert.ok(hit, `${label} 应解析出命中`)
      const runtime = createBuffCalculationRuntime({
        contextInput: built.contextInput,
        externalPanelPolicy: 'configured',
        mainExternal: built.panels[built.agents[mainSlotIndex].id],
        sourceExtraGains: [],
        staggerPhase: 'normal',
        globalDamageKind: 'direct',
      })
      const numbers = runtime.getHitNumbers(hit)
      const detail = runtime.getHitDetail(hit)
      assert.ok(numbers && detail?.evaluation, `${label} 运行时应返回数值与详情`)
      const affixTotal = evaluateAffixCounts(buildOptimalEvalContext(built.contextInput), createEmptyAffixCounts()).grandTotal
      record(1, `${label} getHitNumbers.perHit = 1398`, Math.round(numbers.perHit) === 1398, `actual=${numbers.perHit}`)
      record(1, `${label} getHitDetail.evaluation.perHit = 1398`, Math.round(detail.evaluation.perHit) === 1398, `actual=${detail.evaluation.perHit}`)
      record(1, `${label} evaluateAffixCounts.grandTotal = 1398`, Math.round(affixTotal) === 1398, `actual=${affixTotal}`)
    }
  }
  console.log('  [P7] 本用例只验证计算运行时与事件上下文；正式页面绑定留待 P7 验证。')
}

// —— 用例 2：finalDmgBonus 实际参与最终伤害区时必须登记 usedInputs ——
function test2() {
  console.log('\n--- 用例2：橘福福 eff-mwxjjibt-6d2b2y 最终伤害区采用记录（期望 3238） ---')
  assert.ok(mainSkill, '发布快照应包含柳 sk-yanagi-disorder-mv0l80ea')
  assert.ok(finalDmgEffect, '发布快照应包含橘福福 eff-mwxjjibt-6d2b2y')
  const fixture = segment(mainSkill, { effects: [finalDmgEffect] })
  const row = fixture.rows[0]
  const records = row.detail.effectRecords ?? []
  const finalRecords = records.filter((item) => item.stat === 'finalDmgBonus')
  record(2, 'finalDmgBonus 段 perHit = 3238', Math.round(row.perHit) === 3238, `actual=${row.perHit}`)
  record(2, 'effectRecords 含 stat=finalDmgBonus', finalRecords.length > 0, `stats=${[...new Set(records.map((item) => item.stat))].join(',')}`)
  if (finalRecords.length > 0) {
    const used = finalRecords.filter((item) => Array.isArray(item.usedInputs) && item.usedInputs.length > 0)
    record(2, 'stat=finalDmgBonus 的 usedInputs.length > 0', used.length > 0,
      finalRecords.map((item) => `effectId=${item.effectId} status=${item.status} usedInputs=${item.usedInputs?.length ?? 'n/a'}`).join(' | '))
  } else {
    record(2, 'stat=finalDmgBonus 的 usedInputs.length > 0', false, '未找到 stat=finalDmgBonus 记录，无法验证 usedInputs')
  }
}

// —— 用例 3：附加伤害不得把并行攻击力登记为直接采用；主段 3238 正对照 ——
function test3() {
  console.log('\n--- 用例3：附加伤害不登记 atk 直接采用（期望 11635）；主段 3238 正对照 ---')
  assert.ok(extraSkill, '发布快照应包含柳附加段 sk-yanagi-disorder-mv0l7pqa-additional')
  const auditEffect = createEmptyBuffEffect({
    id: 'audit', kind: 'fixed', stat: 'atk', value: 500, applyTarget: 'team', enabledDefault: true,
  })
  const transfer = createEmptyBuffEffect({
    id:'transfer', kind:'convert', stat:'mastery', applyTarget:'team', enabledDefault:true,
    convert:{from:'atk',panelSource:'final',ratioPercent:10,initialBase:0,cap:null},
  })
  const indirect = segment(extraSkill,{effects:[auditEffect,transfer]}).rows[0]
  const baseline = segment(extraSkill,{effects:[transfer]}).rows[0]
  assert.ok(indirect.perHit>baseline.perHit,'攻击转精通应间接影响附加伤害')
  assert.ok(indirect.detail.effectRecords.some(r=>r.stat==='mastery'&&r.usedInputs?.length))
  const fixture = segment(extraSkill, { effects: [auditEffect] })
  const row = fixture.rows[0]
  const records = row.detail.effectRecords ?? []
  const atkRecords = records.filter((item) => item.stat === 'atk')
  record(3, '附加段 perHit = 11635', Math.round(row.perHit) === 11635, `actual=${row.perHit}`)
  record(3, 'effectRecords 含 stat=atk 记录', atkRecords.length > 0, `stats=${[...new Set(records.map((item) => item.stat))].join(',')}`)
  if (atkRecords.length > 0) {
    const used = atkRecords.filter((item) => Array.isArray(item.usedInputs) && item.usedInputs.length > 0)
    record(3, 'stat=atk 不应有 usedInputs', used.length === 0,
      atkRecords.map((item) => `effectId=${item.effectId} status=${item.status} usedInputs=${JSON.stringify((item.usedInputs ?? []).map((u) => ({ resultKey: u.resultKey, field: u.field, usedView: u.usedView, slotIndex: u.slotIndex, usedZones: u.usedZones })))}`).join(' | '))
  } else {
    record(3, 'stat=atk 不应有 usedInputs', false, '缺少 stat=atk 记录，无法验证采用')
  }
  // 正对照：主段同效果应取 3238
  const mainFixture = segment(mainSkill, { effects: [finalDmgEffect] })
  const mainRow = mainFixture.rows[0]
  record(3, '正对照：主段 finalDmgBonus 3238', Math.round(mainRow.perHit) === 3238, `actual=${mainRow.perHit}`)
}

test1()
test2()
test3()

console.log('\n=== T40 P0-red 结果 ===')
console.log(`用例1：pass ${passesByTest[1]} / fail ${failuresByTest[1]}`)
console.log(`用例2：pass ${passesByTest[2]} / fail ${failuresByTest[2]}`)
console.log(`用例3：pass ${passesByTest[3]} / fail ${failuresByTest[3]}`)
const totalFailed = failuresByTest[1] + failuresByTest[2] + failuresByTest[3]
if (totalFailed > 0) process.exit(1)
