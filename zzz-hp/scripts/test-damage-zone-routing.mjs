/**
 * 阶段 4：乘区路由接到 damageCalc；蕾米本人耀变接到 PanelViewPolicy。
 * 运行：npx vite-node scripts/test-damage-zone-routing.mjs
 */
import assert from 'node:assert/strict'
import {
  convertEffect,
  dummyBangboo,
  fixedEffect,
  makePanel,
  makePanelCtx,
  mindscapeWithEffects,
  testAgent,
  testSlot,
} from './_effectPipelineHarness.mjs'
import { computeDamageResult } from '../src/utils/damageCalc.ts'
import {
  composeDefensePanel,
  pickResPenPanel,
  pickZonePanel,
  zoneSourceRole,
} from '../src/utils/damageZoneSourcePolicy.ts'
import {
  REMIEL_SELF_RADIANCE_VIEW_POLICY,
  resolvePanelViewPolicy,
  resolvePanelViewPolicyForRadiance,
} from '../src/utils/panelViewPolicy.ts'
import { packFromEffects } from '../src/utils/buffEffect.ts'
import {
  createEmptyBuffStatModifiers,
  createEmptyWengineAdvancedStats,
  createEmptyWengineRefinementBuffs,
} from '../src/utils/calculatorUi.ts'
import {
  collectRemielSelfRestrictedContributions,
  collectRemielSelfRestrictedContributionsFromSources,
} from '../src/utils/remielSelfRadiancePanel.ts'

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const owner = makePanel({
  atk: 1000,
  dmgBonus: 0,
  penRate: 5,
  pen: 0,
  resPen: 1,
  reduceDefense: 0,
  ignoreDefense: 0,
  mastery: 0,
})
const power = makePanel({
  atk: 3000,
  dmgBonus: 50,
  penRate: 20,
  pen: 12,
  resPen: 20,
  reduceDefense: 0,
  ignoreDefense: 0,
  mastery: 80,
})
const trigger = makePanel({
  atk: 1000,
  dmgBonus: 0,
  penRate: 0,
  pen: 0,
  resPen: 30,
  reduceDefense: 40,
  ignoreDefense: 10,
  mastery: 0,
  attributeAnomalyDmgBonus: 25,
  attributeAnomalyCritRate: 10,
  attributeAnomalyCritDmg: 20,
})
const panels = { owner, powerProvider: power, anomalyTrigger: trigger }
const enemy = {
  level: 60,
  defense: 953,
  resistanceType: 'normal',
  vulnerableMultiplier: 1,
  staggerMultiplier: 1,
  specialMultiplier: 1,
}
const combat = {
  combatVulnerable: 0,
  combatStaggerVulnerable: 0,
  combatSpecial: 0,
}

console.log('\n[1] 政策表选取')
check('异常攻击取 powerProvider', zoneSourceRole('baseAtk', 'anomaly') === 'powerProvider')
check('非直伤增伤取 powerProvider', zoneSourceRole('dmgBonus', 'radiance') === 'powerProvider')
check('异常抗穿取 anomalyTrigger', zoneSourceRole('resPen', 'disorder') === 'anomalyTrigger')
check('直伤减防表上是 owner', zoneSourceRole('reduceDefense', 'direct') === 'owner')
check(
  'pickZonePanel 异常攻击读到 3000',
  pickZonePanel(panels, 'baseAtk', 'anomaly').atk === 3000,
)

console.log('\n[2] 防御混拼与抗穿回落（跟旧引擎，不是理想表）')
{
  const directDef = composeDefensePanel(panels, 'direct')
  check('直伤穿透仍取 owner', directDef.penRate === 5)
  check(
    '直伤减防仍取已传入的触发者面板（不是表上的 owner）',
    directDef.reduceDefense === 40 && directDef.ignoreDefense === 10,
  )
  const anomalyDef = composeDefensePanel(panels, 'anomaly')
  check('异常穿透取强度提供者', anomalyDef.penRate === 20 && anomalyDef.pen === 12)
  check('异常减防取触发者', anomalyDef.reduceDefense === 40)

  check(
    '三面板齐全时抗穿取触发者',
    pickResPenPanel(panels, 'anomaly', true).resPen === 30,
  )
  check(
    '未传触发者时抗穿回落强度提供者（不是 owner）',
    pickResPenPanel(panels, 'anomaly', false).resPen === 20,
  )
}

console.log('\n[3] computeDamageResult 三人面板数字与阶段 1 锁一致')
{
  const anomalyKinds = ['attributeAnomaly', 'disorder', 'turbulence', 'anomalyRelease', 'radiance']
  for (const kind of anomalyKinds) {
    const r = computeDamageResult({
      finalPanel: owner,
      piercePower: 0,
      baseDamageSource: 'atk',
      isMbMainAgent: false,
      enemyInput: enemy,
      ...combat,
      staggerPhase: 'stagger',
      ownerAgentLevel: 60,
      anomalySubKind: kind,
      triggerFinalPanel: power,
      triggerAgentElement: '电',
      triggerAgentLevel: 60,
      anomalyTriggerPanel: trigger,
      anomalyTriggerElement: '火',
    })
    check(`${kind} 攻击区用强度提供者`, r.baseDamage === 3000, `${r.baseDamage}`)
    check(`${kind} 通用增伤区用强度提供者 50%`, r.dmgMultiplier === 1.5, `${r.dmgMultiplier}`)
  }
}

console.log('\n[4] 未传 anomalyTriggerPanel 时抗穿回落强度提供者')
{
  const withTrigger = computeDamageResult({
    finalPanel: owner,
    piercePower: 0,
    baseDamageSource: 'atk',
    isMbMainAgent: false,
    enemyInput: enemy,
    ...combat,
    staggerPhase: 'stagger',
    ownerAgentLevel: 60,
    anomalySubKind: 'attributeAnomaly',
    triggerFinalPanel: power,
    triggerAgentElement: '电',
    triggerAgentLevel: 60,
    anomalyTriggerPanel: trigger,
  })
  const noTrigger = computeDamageResult({
    finalPanel: owner,
    piercePower: 0,
    baseDamageSource: 'atk',
    isMbMainAgent: false,
    enemyInput: enemy,
    ...combat,
    staggerPhase: 'stagger',
    ownerAgentLevel: 60,
    anomalySubKind: 'attributeAnomaly',
    triggerFinalPanel: power,
    triggerAgentElement: '电',
    triggerAgentLevel: 60,
  })
  check(
    '有触发者时抗穿区比无触发者高 0.1（30% vs 20%）',
    Math.abs(withTrigger.resistanceMultiplier - noTrigger.resistanceMultiplier - 0.1) < 1e-3,
    `有 ${withTrigger.resistanceMultiplier} 无 ${noTrigger.resistanceMultiplier}`,
  )
  check(
    '无触发者抗穿不是 owner 的 1%',
    Math.abs(noTrigger.resistanceMultiplier - (1 - noTrigger.enemyResistance + 0.01)) > 0.05,
    `${noTrigger.resistanceMultiplier} enemyRes=${noTrigger.enemyResistance}`,
  )
}

console.log('\n[5] PanelViewPolicy 蕾米收集器走 EffectPlan，与来源遍历同构')
{
  const selfConvert = convertEffect('rem-atk', 'atk', {
    from: 'mastery',
    panelSource: 'external',
    ratioPercent: 50,
    initialBase: 0,
  })
  const teamAtk = fixedEffect('mate-atk', 'atk', 400, { applyTarget: 'team' })
  const discMastery = fixedEffect('dd-ms', 'mastery', 30)
  const wengineMastery = fixedEffect('w-ms', 'mastery', 20)
  const remiel = testAgent('remiel', {
    name: '蕾米',
    profession: '异常',
    element: '以太',
    mindscapeBuffs: mindscapeWithEffects([selfConvert]),
  })
  const mate = testAgent('mate', { mindscapeBuffs: mindscapeWithEffects([teamAtk]) })
  const bangboo = {
    ...dummyBangboo(),
    id: 'bb',
    name: '邦布',
    effects: [fixedEffect('bb-atk', 'atk', 80, { applyTarget: 'team' })],
  }
  const drive = {
    id: 'dd1',
    name: '测盘',
    avatar_image: null,
    twoPieceNote: '',
    fourPieceNote: '',
    twoPieceEffects: [],
    twoPieceMods: createEmptyBuffStatModifiers(),
    fourPieceBuffs: packFromEffects([discMastery]),
  }
  const wengine = {
    id: 'w1',
    name: '测音擎',
    profession: '异常',
    rarity: 'S',
    avatar_image: null,
    note: '',
    baseAtk: 500,
    baseDef: 0,
    advancedStats: createEmptyWengineAdvancedStats(),
    fixedBuffs: packFromEffects([wengineMastery]),
    refinementBuffs: createEmptyWengineRefinementBuffs(),
  }
  const panel = makePanel({ atk: 2000, mastery: 200 })
  const ctx = makePanelCtx({
    teamSlots: [{ ...testSlot('remiel'), wengineId: 'w1', fourPieceDriveDiscId: 'dd1' }, testSlot('mate')],
    agents: [remiel, mate],
    bangboo,
    wengines: [wengine],
    driveDiscs: [drive],
    mainSlotIndex: 0,
  })
  const viaPlan = collectRemielSelfRestrictedContributions(panel, ctx, 0)
  const viaSources = collectRemielSelfRestrictedContributionsFromSources(panel, ctx, 0)
  const viaPolicy = REMIEL_SELF_RADIANCE_VIEW_POLICY.collectRestrictedContributions(panel, ctx, 0)
  check('政策 id', resolvePanelViewPolicy('remiel-self-radiance').id === 'remiel-self-radiance')
  check(
    '强度提供者=蕾米才启用本人耀变政策',
    resolvePanelViewPolicyForRadiance('remiel', 'remiel').id === 'remiel-self-radiance',
  )
  check(
    '强度提供者不是蕾米走 default',
    resolvePanelViewPolicyForRadiance('aria', 'remiel').id === 'default',
  )
  check('Plan 与来源遍历攻击一致', viaPlan.inCombatAtk === viaSources.inCombatAtk, `${viaPlan.inCombatAtk}`)
  check('Plan 与来源遍历精通一致', viaPlan.inCombatMastery === viaSources.inCombatMastery)
  check('政策走 Plan 入口', viaPolicy.inCombatAtk === viaPlan.inCombatAtk)
  check('本人耀变攻击只收自身转模', Math.abs(viaPlan.inCombatAtk - 2100) < 1e-6, `${viaPlan.inCombatAtk}`)
  check(
    '受限精通含四件套 30 + 音擎 20',
    Math.abs(viaPlan.inCombatMastery - 250) < 1e-6,
    `${viaPlan.inCombatMastery}`,
  )

  // K6：本人耀变受限视图接入共享求值后，逐效果记录必须**只**来自合格来源
  const contributions = []
  const traced = REMIEL_SELF_RADIANCE_VIEW_POLICY.computeInCombatPanel(panel, ctx, 0, {
    includeDetails: true,
    trace: {
      viewKey: 'radiance-fixture',
      policy: 'remiel-self-radiance',
      onContribution: (item) => contributions.push(item),
    },
  })
  check('K6 本人耀变视图产出逐效果记录', contributions.length > 0, String(contributions.length))
  check('K6 记录的视图身份带本人耀变政策',
    contributions.every((item) => item.viewKey === 'radiance-fixture' && item.policy === 'remiel-self-radiance'))
  const applied = contributions.filter((item) => item.status === 'applied' || item.status === 'zero')
  check('K6 生效记录只含蕾米自身来源（不含邦布/队友队伍效果）',
    applied.length > 0 &&
      applied.every((item) => item.sourceKey.startsWith('agent-0-') || item.sourceKey.startsWith('wengine-0-') || item.sourceKey.startsWith('drive-disc-0-')),
    [...new Set(applied.map((item) => item.sourceKey))].join(','))
  check('K6 被政策排除的来源有状态记录（不是悄悄消失）',
    contributions.some((item) => item.status === 'source-excluded'),
    [...new Set(contributions.map((item) => item.status))].join(','))
  check('K6 受限面板数值与记录一致（攻击 2100）', Math.abs(traced.finalPanel.atk - 2100) < 1e-6, String(traced.finalPanel.atk))
  const recordsBefore = structuredClone(contributions)
  const untraced = REMIEL_SELF_RADIANCE_VIEW_POLICY.computeInCombatPanel(panel, ctx, 0, { includeDetails: false })
  assert.deepEqual(untraced.finalPanel, traced.finalPanel, '不追踪时的面板数值应与追踪时一致')
  assert.deepEqual(contributions, recordsBefore, '后续求值不得复用或改写上一次的追踪记录')
}

console.log(`\n结果：${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
