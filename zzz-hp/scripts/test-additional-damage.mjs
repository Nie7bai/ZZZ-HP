/**
 * 附加伤害独立招式回归（T38 P5，Spec v0.4 §6）。
 *
 * 新契约：附加伤害是独立招式（damageType='additionalDamage'），基值 =
 * round(异常类触发者局内精通 × 固定倍率% / 100 × 本招修正% / 100)，
 * 再乘异常公共乘区、紊乱增伤区与紊乱暴击区。旧 kinds/onlyPolarDisorder/合算入口已退役。
 *
 * 运行：npx vite-node scripts/test-additional-damage.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { collectAllBuffEffects } from '../src/utils/panelBuffCalc.ts'
import { buildOptimalEvalContext, evaluateAffixCounts } from '../src/utils/optimalAffixAlloc.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { evaluateSkillFlowHit } from '../src/utils/skillFlowCalculation.ts'
import { createDefaultAffixDriveDiscMainStats, createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { mindscapeWithEffects, testAgent, testSlot, makePanel, makePanelCtx, dummyBangboo } from './_effectPipelineHarness.mjs'
import { DISORDER_SECTION_META, disorderSectionOf, disorderTermOrder } from '../src/utils/skillCalcZones.ts'
import { buildEventZoneDisplay } from '../src/utils/eventDamageSourceTips.ts'

const data = JSON.parse(readFileSync(new URL('../../zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
const mainSkill = data.skills.find((skill) => skill.id === 'sk-yanagi-disorder-mv0l7pqa')
const extraSkill = data.skills.find((skill) => skill.id === 'sk-yanagi-disorder-mv0l7pqa-additional')
const floorEffect = data.agents.flatMap((agent) => agent.mindscapeBuffs ?? [])
  .flatMap((rank) => rank.effectBlocks ?? []).flatMap((block) => block.effects ?? [])
  .find((effect) => effect.id === 'eff-mwxhc9qg-bzunhk')
assert.ok(mainSkill && extraSkill && floorEffect, '发布快照应包含柳的主段、新附加段与卡芙卡下限效果')

let passed = 0
let failed = 0
function check(label, condition, detail) {
  if (condition) { passed += 1; console.log(`  PASS  ${label}`) }
  else { failed += 1; console.log(`  FAIL  ${label}${detail ? ` —— ${detail}` : ''}`) }
}
function near(actual, expected, tolerance = 2) { return Math.abs(actual - expected) <= tolerance }
function eq(label, actual, expected, detail) {
  check(label, actual === expected, `${actual} ≠ ${expected}${detail ? ` · ${detail}` : ''}`)
}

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
/** 复用 _eventElementHarness 的事件夹具组合方式，但允许同一流程展开多招式 / 技能组。 */
function buildEvent({ skills, prepared, flow, effects = [], agents, panels, enemyInput, group = null }) {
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
function both({ effects = [], panels = basePanels(), agents = baseAgents(), enemyInput, rowOverrides = {}, extraDefinition = {} } = {}) {
  const extra = { ...extraSkill, ...extraDefinition }
  const mainPrepared = singlePrepared(mainSkill)
  const extraPrepared = singlePrepared(extra)
  return run({ skills: [mainSkill, extra], prepared: [mainPrepared, extraPrepared],
    flow: [flowRow(mainPrepared.id, rowOverrides), flowRow(extraPrepared.id, rowOverrides)], effects, agents, panels, enemyInput })
}

// —— 定义：主段保留 15% 定义修正与极性标记；新段 3200% 独立 100% 修正 ——
eq('主段保留 15% 的定义修正', mainSkill.multiplierCorrectionPercent, 15)
eq('主段保留极性属性', mainSkill.isPolarDisorder, true)
eq('主段仍走事件倍率', mainSkill.multiplierMode, 'event')
eq('新段使用固定倍率 3200%', extraSkill.baseMult, 3200)
eq('新段独立修正为 100%', extraSkill.multiplierCorrectionPercent, 100)
eq('新段为固定倍率模式', extraSkill.multiplierMode, 'fixed')
eq('新段伤害类型为附加伤害', extraSkill.damageType, 'additionalDamage')
eq('新段不继承极性标记', extraSkill.isPolarDisorder, false)
check('下限效果 135% 的类型条件已覆盖附加伤害', (floorEffect.conditions?.damageTypes ?? []).includes('additionalDamage') && floorEffect.value === 135)

// —— Spec §6.2 真实数值：精通 400 ——
const main400 = segment(mainSkill)
eq('精通 400 主段 = 2,591', Math.round(main400.rows[0].perHit), 2591)
eq('精通 400 主段详情与流程一致', Math.round(main400.rows[0].detailPerHit), 2591)
eq('精通 400 主段词条分析与流程一致', Math.round(main400.affixTotal), 2591)

const extra400 = segment(extraSkill)
eq('精通 400 附加段基值 = 12,800', extra400.rows[0].result.additionalDamageBase, 12800)
eq('精通 400 附加段 = 11,635', Math.round(extra400.rows[0].perHit), 11635)
eq('精通 400 附加段详情与流程一致', Math.round(extra400.rows[0].detailPerHit), 11635)
eq('精通 400 附加段词条分析与流程一致', Math.round(extra400.affixTotal), 11635)

const combined400 = both()
eq('两段共存展开为两行', combined400.rows.length, 2)
eq('两段共存逐段 = 主段 2,591', Math.round(combined400.rows[0].perHit), 2591)
eq('两段共存逐段 = 附加段 11,635', Math.round(combined400.rows[1].perHit), 11635)
eq('两段共存合计 = 14,226', Math.round(combined400.sumPerHit), 14226)
eq('两段共存详情逐项一致', combined400.rows.map((row) => Math.round(row.detailPerHit)).join(','), '2591,11635')
eq('两段共存词条分析合计与流程一致', Math.round(combined400.affixTotal), 14226)

// —— 精通 500 与已退役的旧合算基线 17,134 对照 ——
const main500 = segment(mainSkill, { panels: basePanels({ mastery: 500 }) })
const extra500 = segment(extraSkill, { panels: basePanels({ mastery: 500 }) })
const combined500 = both({ panels: basePanels({ mastery: 500 }) })
eq('精通 500 主段仍为 2,591', Math.round(main500.rows[0].perHit), 2591)
eq('精通 500 附加段基值 = 16,000', extra500.rows[0].result.additionalDamageBase, 16000)
eq('精通 500 附加段 = 14,544', Math.round(extra500.rows[0].perHit), 14544)
eq('精通 500 逐段取整合计 = 17,135', Math.round(combined500.sumPerHit), 17135)
check('逐段取整与旧合算 17,134 的末位差异符合 Spec', near(combined500.sumPerHit, 17134, 1) && combined500.sumPerHit !== 17134)

// —— 相同事件输入的技能组展开与手动添加对拍 ——
const groupDefinition = { id: 'yanagi-group', name: '柳·两段', members: [
  { skillId: mainSkill.id, order: 0, count: 1 }, { skillId: extraSkill.id, order: 1, count: 1 },
] }
const groupPrepared = [{ id: 'prep-group', skillGroupId: groupDefinition.id, anomalyPowerAgentId: 'power', triggerAgentId: 'owner' }]
const grouped = run({ skills: [mainSkill, extraSkill], prepared: groupPrepared,
  flow: [{ id: 'flow-group', ownerAgentId: 'owner', preparedId: 'prep-group', count: 1, staggerPhase: 'normal', critMode: 'expected' }],
  group: groupDefinition })
eq('技能组展开为两段', grouped.rows.length, 2)
eq('技能组逐段与手动添加一致', grouped.rows.map((row) => Math.round(row.perHit)).join(','), combined400.rows.map((row) => Math.round(row.perHit)).join(','))
eq('技能组汇总与手动添加一致', Math.round(grouped.sumPerHit), 14226)

// —— 只加入主段 / 只加入附加段各自结算 ——
check('只加入主段时不会出现附加段', main400.rows.length === 1 && main400.rows[0].skillId === mainSkill.id)
check('只加入附加段时不会出现主段', extra400.rows.length === 1 && extra400.rows[0].skillId === extraSkill.id)

// —— 固定倍率 0：附加基值与三档均为 0，主段不变 ——
const extraZero = segment(extraSkill, { skillDefinition: { baseMult: 0 } })
eq('固定倍率 0 → 附加基值 0', extraZero.rows[0].result.additionalDamageBase, 0)
eq('固定倍率 0 → 期望伤害 0', Math.round(extraZero.rows[0].perHit), 0)
eq('固定倍率 0 → 不暴击 0', Math.round(extraZero.rows[0].result.additionalDamageExpectedNoCrit), 0)
eq('固定倍率 0 → 必暴击 0', Math.round(extraZero.rows[0].result.additionalDamageExpectedFullCrit), 0)
const zeroWithMain = both({ extraDefinition: { baseMult: 0 } })
eq('固定倍率 0 时主段保持 2,591', Math.round(zeroWithMain.rows[0].perHit), 2591)
eq('固定倍率 0 时合计只算主段', Math.round(zeroWithMain.sumPerHit), 2591)

// —— 异常强度提供者攻击 0：与附加基值无关 ——
const zeroAtk = segment(extraSkill, { panels: basePanels({ powerAtk: 0 }) })
eq('提供者攻击 0 时附加基值仍 12,800', zeroAtk.rows[0].result.additionalDamageBase, 12800)
eq('提供者攻击 0 时附加段仍 11,635', Math.round(zeroAtk.rows[0].perHit), 11635)

// —— 敌方防御 476.2 ——
const defenseMain = segment(mainSkill, { enemyInput: { defense: 476.2 } })
const defenseExtra = segment(extraSkill, { enemyInput: { defense: 476.2 } })
eq('防御 476.2 主段 = 3,563', Math.round(defenseMain.rows[0].perHit), 3563)
eq('防御 476.2 附加基值仍 12,800', defenseExtra.rows[0].result.additionalDamageBase, 12800)
eq('防御 476.2 附加段 = 16,003', Math.round(defenseExtra.rows[0].perHit), 16003)

// —— 事件元素与电抗：风 0% → 电 20%，抗性区 1 → 0.8 ——
const elementBase = both()
eq('风元素普通抗性主段 = 2,591', Math.round(elementBase.rows[0].perHit), 2591)
eq('风元素普通抗性附加段 = 11,635', Math.round(elementBase.rows[1].perHit), 11635)
const elementShifted = both({ enemyInput: { elementResistance: { 风: 'normal', 电: 'res20' } }, rowOverrides: { elementOverride: '电' } })
eq('改为电元素后抗性区 = 0.8', elementShifted.rows[0].result.resistanceMultiplier, 0.8)
eq('改为电元素后附加基值仍 12,800', elementShifted.rows[1].result.additionalDamageBase, 12800)
eq('改为电元素后主段 = 2,072', Math.round(elementShifted.rows[0].perHit), 2072)
eq('改为电元素后附加段 = 9,308', Math.round(elementShifted.rows[1].perHit), 9308)

// —— 三档暴击：紊乱暴击率 25% / 爆伤 80% ——
const critPanels = basePanels({ critRate: 25, critDmg: 80 })
const mainCrit = segment(mainSkill, { panels: critPanels })
const extraCrit = segment(extraSkill, { panels: critPanels })
const mainTiers = [Math.round(mainCrit.rows[0].result.disorderExpectedNoCrit), Math.round(mainCrit.rows[0].perHit), Math.round(mainCrit.rows[0].result.disorderExpectedFullCrit)]
const extraTiers = [Math.round(extraCrit.rows[0].result.additionalDamageExpectedNoCrit), Math.round(extraCrit.rows[0].perHit), Math.round(extraCrit.rows[0].result.additionalDamageExpectedFullCrit)]
eq('主段三档 = 2,591 / 3,109 / 4,663', mainTiers.join(','), '2591,3109,4663')
eq('附加段三档 = 11,635 / 13,962 / 20,943', extraTiers.join(','), '11635,13962,20943')
eq('主段不暴击档 = 2,591', mainCrit.rows[0].result.disorderCritZone / 1 > 0 && Math.round(mainCrit.rows[0].result.disorderExpectedNoCrit), 2591)
check('主段暴击区 1 → 1.2 → 1.8', near(mainCrit.rows[0].result.disorderCritZone, 1.2, 1e-6) && near(mainCrit.rows[0].result.disorderFullCritZone, 1.8, 1e-6), `${mainCrit.rows[0].result.disorderCritZone} / ${mainCrit.rows[0].result.disorderFullCritZone}`)
check('附加段暴击区 1 → 1.2 → 1.8', near(extraCrit.rows[0].result.disorderCritZone, 1.2, 1e-6) && near(extraCrit.rows[0].result.disorderFullCritZone, 1.8, 1e-6), `${extraCrit.rows[0].result.disorderCritZone} / ${extraCrit.rows[0].result.disorderFullCritZone}`)
eq('流程与词条分析取附加段期望 13,962', Math.round(extraCrit.affixTotal), 13962)
const combinedCrit = both({ panels: critPanels })
eq('两段共存取期望后合计 = 3,109 + 13,962', Math.round(combinedCrit.sumPerHit), 3109 + 13962)
eq('两段共存词条分析合计取期望', Math.round(combinedCrit.affixTotal), 3109 + 13962)

// —— 行级招式限定：只绑定新段 ID 的紊乱增伤 +20% ——
function bonusEffect(targetSkillId) {
  return createEmptyBuffEffect({ id: `row-bonus-${targetSkillId}`, kind: 'fixed', stat: 'disorderDmgBonus', value: 20,
    applyTarget: 'team', enabledDefault: true, skillTargets: [{ kind: 'skill', skillId: targetSkillId }] })
}
const extraBonus = bonusEffect(extraSkill.id)
const mainWithExtraBonus = segment(mainSkill, { effects: [extraBonus] })
const extraWithBonus = segment(extraSkill, { effects: [extraBonus] })
eq('绑定新段时主段不受影响 = 2,591', Math.round(mainWithExtraBonus.rows[0].perHit), 2591)
eq('绑定新段时附加段 = 13,962', Math.round(extraWithBonus.rows[0].perHit), 13962)

const twoExtraPrepared = [{ id: 'prep-a', skillId: extraSkill.id, anomalyPowerAgentId: 'power', triggerAgentId: 'owner' },
  { id: 'prep-b', skillId: extraSkill.id, anomalyPowerAgentId: 'power', triggerAgentId: 'owner' }]
const twoRows = run({ skills: [extraSkill], prepared: twoExtraPrepared, effects: [extraBonus],
  flow: (items) => {
    const item = items.find((entry) => entry.effect.id.endsWith(extraBonus.id))
    assert.ok(item, '目录应包含行级增益')
    return [flowRow('prep-a'), flowRow('prep-b', { buffOverrides: { disabledEffectIds: [item.effect.id] } })]
  } })
eq('两条附加段测试行各为 13,962 / 13,962（仅第二行禁用后为 11,635）', Math.round(twoRows.rows[0].perHit), 13962)
eq('禁用其中一行后该行回到 11,635', Math.round(twoRows.rows[1].perHit), 11635)

const mainBonus = bonusEffect(mainSkill.id)
const mainWithMainBonus = segment(mainSkill, { effects: [mainBonus] })
const extraWithMainBonus = segment(extraSkill, { effects: [mainBonus] })
eq('绑定改为主招时主段 = 3,109', Math.round(mainWithMainBonus.rows[0].perHit), 3109)
eq('绑定改为主招时附加段回到 11,635', Math.round(extraWithMainBonus.rows[0].perHit), 11635)

// —— 卡芙卡 135% 紊乱失衡易伤下限 ——
const floor = (options = {}) => both({ effects: [floorEffect], ...options })
const floorNormal = floor()
eq('非失衡下限 1.35 → 主段 3,497', Math.round(floorNormal.rows[0].perHit), 3497)
eq('非失衡下限 1.35 → 附加段 15,707', Math.round(floorNormal.rows[1].perHit), 15707)
eq('非失衡下限使失衡区 = 1.35', floorNormal.rows[0].result.staggerMultiplier, 1.35)
const floorStagger = floor({ rowOverrides: { staggerPhase: 'stagger' }, enemyInput: { staggerMultiplier: 1.5 } })
eq('失衡区已为 1.50 时保持 1.50', floorStagger.rows[0].result.staggerMultiplier, 1.5)
eq('失衡区 1.50 时主段 = 3,886', Math.round(floorStagger.rows[0].perHit), 3886)
eq('失衡区 1.50 时附加段 = 17,453', Math.round(floorStagger.rows[1].perHit), 17453)
const floorDisabled = both()
eq('禁用下限后主段回到 2,591', Math.round(floorDisabled.rows[0].perHit), 2591)
eq('禁用下限后附加段回到 11,635', Math.round(floorDisabled.rows[1].perHit), 11635)
const floorDirect = segment({ ...mainSkill, damageType: 'direct' }, { effects: [floorEffect] })
eq('普通直伤不受紊乱下限影响', floorDirect.rows[0].result.staggerMultiplier, 1)

// —— 详情：乘区显示可渲染、旧附加格退役、新段三档 ——
function displayRows(fixture) {
  const calculation = { evaluation: fixture.rows[0].detail, enemyInput: fixture.context.enemyInput, isMb: fixture.context.isMb }
  try { return { rows: buildEventZoneDisplay(calculation), error: '' } }
  catch (err) { return { rows: [], error: err instanceof Error ? err.message : String(err) } }
}
const mainDisplay = displayRows(main400)
check('主段详情可渲染（不抛 Unmapped event zone）', mainDisplay.error === '', mainDisplay.error)
check('旧附加格已退役：主段详情无「附加伤害」加法行', !mainDisplay.rows.some((row) => row.label.startsWith('附加伤害')),
  mainDisplay.rows.map((row) => row.label).join(' | '))
const extraDisplay = displayRows(extraCrit)
check('附加段详情可渲染（不抛 Unmapped event zone）', extraDisplay.error === '', extraDisplay.error)
const extraLabels = extraDisplay.rows.map((row) => row.label)
check('附加段详情出现紊乱增伤区', extraLabels.includes('紊乱增伤区'), extraLabels.join(' | '))
check('附加段详情出现三档：期望伤害', extraLabels.includes('期望伤害'), extraLabels.join(' | '))
check('附加段详情出现三档：暴击伤害', extraLabels.includes('暴击伤害'), extraLabels.join(' | '))
check('附加段详情出现三档：不暴击伤害', extraLabels.includes('不暴击伤害'), extraLabels.join(' | '))
eq('附加段详情期望伤害显示 13,962', extraDisplay.rows.find((row) => row.label === '期望伤害')?.value, '13,962')

// —— 紊乱计算过程分块（既有行为断言保留） ——
check(
  '第一块顺序：紊乱补偿倍率在异常持续时间之前',
  disorderTermOrder('紊乱补偿倍率') < disorderTermOrder('异常持续时间'),
)
check(
  '紊乱按公式顺序分块，每块单一归属',
  DISORDER_SECTION_META.map((item) => item.key).join(',') ===
    'termProvider,termTrigger,generalProvider,generalMixed,generalTrigger,tail,tailExtra' &&
    disorderSectionOf('面板攻击力') === 'termProvider' &&
    disorderSectionOf('紊乱倍率区') === 'termProvider' &&
    disorderSectionOf('增伤区') === 'generalProvider' &&
    disorderSectionOf('精通区') === 'generalProvider' &&
    disorderSectionOf('防御区') === 'generalMixed' &&
    disorderSectionOf('抗性区') === 'generalTrigger' &&
    disorderSectionOf('易伤区') === 'generalTrigger' &&
    disorderSectionOf('紊乱增伤区') === 'tail' &&
    disorderSectionOf('紊乱暴击区') === 'tail',
)
check(
  '紊乱末段：最终伤害区与自定义乘区都有归属，结果行不进入分块',
  disorderSectionOf('最终伤害区') === 'tailExtra' &&
    disorderSectionOf('烬痕区', 'scarZone') === 'tailExtra' &&
    disorderSectionOf('一布之力区', 'unityZone') === 'tailExtra' &&
    disorderSectionOf('以后新增的某个乘区') === 'tailExtra' &&
    disorderSectionOf('期望伤害') === null &&
    disorderSectionOf('暴击伤害') === null &&
    disorderSectionOf('不暴击伤害') === null,
)
check(
  '每块边框归属：提供者蓝 / 触发者金 / 共用灰',
  DISORDER_SECTION_META[0].className === 'zone-box--producer' &&
    DISORDER_SECTION_META[2].className === 'zone-box--producer' &&
    DISORDER_SECTION_META[3].className === 'zone-box--mixed' &&
    DISORDER_SECTION_META[4].className === 'zone-box--trigger' &&
    DISORDER_SECTION_META[5].className === 'zone-box--trigger',
)

console.log(`\n=== 结果：passed = ${passed}, failed = ${failed} ===`)
if (failed > 0) process.exit(1)
