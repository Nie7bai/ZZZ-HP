/**
 * 锋御面板汇总锐化口径：带 `sharpen` 类型条件的锐暴/锐化增益要进面板。
 *
 * 依据：面板通用上文原本会丢掉所有带伤害类型条件的效果（`docs/specs/buff-pipeline.md` §「通用面板」），
 * 但锋御的直伤固定是锐化，额外能力的「锐暴伤害提升 25%」这类效果在面板里必须可见。
 * 锋御的通用面板仅放行锐爆字段按锐化匹配。招式限定效果仍不命中。
 *
 * 运行：npx vite-node scripts/test-fengyu-sharpen-panel.mjs
 */
import assert from 'node:assert/strict'
import { BUFFS_JSON, readJson } from './_paths.mjs'
import { createDefaultExternalPanel, createDefaultAffixDriveDiscMainStats } from '../src/types/calculatorPanel.ts'
import { normalizeSelfTeamBuffs } from '../src/utils/calculatorUi.ts'
import { computePanelStages } from '../src/utils/panelBuffCalc.ts'
import {
  evaluateAffixCounts,
  evaluateAffixCountsForSweep,
  buildGlobalPanelContext,
  buildOptimalEvalContext,
} from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { buildGenericPanelSkillContext, resolveFlow } from '../src/utils/resolvedHit.ts'
import { EMPTY_BANGBOO_DOC } from '../src/utils/panelImportConvertBaked.ts'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'
import { externalPreviewFields, withBaseSharpenForDisplay } from '../src/utils/teamPanelPreview.ts'

const data = readJson(BUFFS_JSON)
let passed = 0
let failed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function buildAgent(agentId) {
  const raw = data.agents.find((entry) => entry.id === agentId)
  assert.ok(raw, `missing agent doc: ${agentId}`)
  const ranks = raw.mindscapeBuffs ?? []
  return {
    ...raw,
    mindscapeBuffs: Array.from({ length: 7 }, (_, index) =>
      normalizeSelfTeamBuffs(ranks[index] ?? {}),
    ),
  }
}

const SUNBRINGER = buildAgent('sunbringer')
const CLARET = buildAgent('claret')
const SOLDIER11 = buildAgent('soldier11')

function slot(agentId) {
  return {
    agentId,
    rank: 0,
    wengineId: 'none',
    wengineRefine: 1,
    twoPieceDriveDiscId: 'none',
    fourPieceDriveDiscId: 'none',
  }
}

function panel() {
  return { ...createDefaultExternalPanel(), hp: 6000, atk: 1500, def: 900, critRate: 33.8, critDmg: 50, mastery: 80, anomalyControl: 90, energyRegen: 120, directDmgMult: 100 }
}

function makeEvalContext(teamSlots, agents, damageKind = 'direct', hits) {
  const activeSlotPanels = Object.fromEntries(teamSlots.map((item) => [item.agentId, panel()]))
  return buildOptimalEvalContext({
    isMb: false,
    isFengYu: agents.some((agent) => agent.profession === '锋御'),
    teamSlots,
    agents,
    wengines: [],
    bangboo: EMPTY_BANGBOO_DOC,
    bangbooRefine: 1,
    driveDiscs: [],
    mainSlotIndex: 0,
    driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
    enemyInput: { level: 60, defense: 952.8, resistanceType: 'normal', vulnerableMultiplier: 1, staggerMultiplier: 1.5, specialMultiplier: 1 },
    baseDamageSource: 'def',
    activeSlotPanels,
    hits,
    skillContext: buildGenericPanelSkillContext({ element: agents[0].element, damageKind, staggerPhase: 'stagger' }),
  })
}

function sharpenCritOf(teamSlots, agents, slotIndex) {
  const ctx = makeEvalContext(teamSlots, agents)
  const panelCtx = buildGlobalPanelContext(ctx, null, slotIndex)
  return computePanelStages(panel(), panelCtx).finalBreakdown.finalPanel.sharpenCritDmgBonus
}

console.log('\n[1] 挽昼单人：只有基础 150')
check('单人 150', sharpenCritOf([slot('sunbringer')], [SUNBRINGER], 0) === 150, String(sharpenCritOf([slot('sunbringer')], [SUNBRINGER], 0)))

console.log('\n[2] 挽昼 + 克拉蕾：两人的额外能力 25% 都进面板')
const duoSlots = [slot('sunbringer'), slot('claret')]
const duoAgents = [SUNBRINGER, CLARET]
check('挽昼面板 200', sharpenCritOf(duoSlots, duoAgents, 0) === 200, String(sharpenCritOf(duoSlots, duoAgents, 0)))
check('克拉蕾面板 200', sharpenCritOf(duoSlots, duoAgents, 1) === 200, String(sharpenCritOf(duoSlots, duoAgents, 1)))

const panelOnly = ['direct', 'anomaly'].map(kind => {
  const ctx = makeEvalContext(duoSlots, duoAgents, kind)
  const result = evaluateAffixCounts(ctx, createEmptyAffixCounts())
  assert.equal(result.finalPanel.sharpenCritDmgBonus, 200)
  return result.grandTotal
})
assert.ok(panelOnly[0] > 0)
assert.equal(panelOnly[1], 0, '无异常倍率时，面板显示锐爆不能把异常试算切成直伤')
for (const damageType of ['sharpen', 'attributeAnomaly']) {
  const skill = { id: 'event', name: '事件', agentId: SUNBRINGER.id, source: 'custom', damageType,
    skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 100 }
  const flow = [{ id: 'r', ownerAgentId: skill.agentId, skillId: skill.id, skillSource: skill.source,
    anomalyPowerAgentId: skill.agentId, triggerAgentId: skill.agentId, count: 1, staggerPhase: 'stagger', critMode: 'expected' }]
  const { hits } = resolveFlow({ teamSlots: duoSlots, slots: [{ flow }], findSkill: () => skill })
  assert.equal(hits.length, 1)
  const totals = ['direct', 'anomaly'].map(kind => {
    const ctx = makeEvalContext(duoSlots, duoAgents, kind, hits)
    const counts = createEmptyAffixCounts()
    const result = evaluateAffixCounts(ctx, counts)
    const global = computePanelStages(panel(), buildGlobalPanelContext(ctx, null, 0)).finalBreakdown
    assert.equal(ctx.panelContext.skillContext.damageKind, kind)
    assert.equal(global.finalPanel.sharpenCritDmgBonus, 200)
    assert.equal(result.finalPanel.sharpenCritDmgBonus, 200, damageType + ' / ' + kind)
    assert.equal(result.eventLines.length, 1)
    assert.equal(result.grandTotal, evaluateAffixCountsForSweep(ctx, counts).grandTotal)
    assert.ok(result.grandTotal > 0)
    return result.grandTotal
  })
  assert.equal(totals[0], totals[1])
}

console.log('\n[3] 非锋御角色不受锐化口径影响')
const normalPanel = { ...createDefaultExternalPanel(), hp: 8000, atk: 2500, def: 600, critRate: 40, critDmg: 100, mastery: 100, anomalyControl: 100, energyRegen: 120, directDmgMult: 100 }
const normalCtx = makeEvalContext([slot('soldier11')], [SOLDIER11])
const normalGlobal = buildGlobalPanelContext(normalCtx, null, 0)
const normalFinal = computePanelStages(normalPanel, normalGlobal).finalBreakdown.finalPanel
check('普通角色锐爆仍为 0', normalFinal.sharpenCritDmgBonus === 0, String(normalFinal.sharpenCritDmgBonus))

console.log('\n[4] 招式限定的锐化增益仍不进面板')
const skillScopedAgent = {
  ...SUNBRINGER,
  id: 'fengyu-skill-scoped',
  name: '锋御测试',
  mindscapeBuffs: Array.from({ length: 7 }, (_, index) => {
    const base = normalizeSelfTeamBuffs(SUNBRINGER.mindscapeBuffs[index] ?? {})
    if (index !== 0) return base
    return {
      ...base,
      effectBlocks: [
        ...(base.effectBlocks ?? []),
        {
          id: 'blk-skill-scoped',
          name: '招式限定锐化',
          effects: [
            {
              id: 'eff-skill-scoped',
              kind: 'fixed',
              stat: 'sharpenCritDmgBonus',
              value: 99,
              applyTarget: 'self',
              applySituation: 'global',
              enabledDefault: true,
              conditions: { damageTypes: ['sharpen'] },
              skillTargets: [{ kind: 'skillType', skillType: 'basic' }],
            },
          ],
        },
      ],
      effects: base.effects ?? [],
    }
  }),
}
const scopedCtx = makeEvalContext([{ ...slot('fengyu-skill-scoped') }], [skillScopedAgent])
assert.equal(evaluateAffixCounts(scopedCtx, createEmptyAffixCounts()).finalPanel.sharpenCritDmgBonus, 150)
const scopedGlobal = buildGlobalPanelContext(scopedCtx, null, 0)
const scopedFinal = computePanelStages(panel(), scopedGlobal).finalBreakdown.finalPanel
check('招式限定锐化 99 不面板', scopedFinal.sharpenCritDmgBonus === 150, String(scopedFinal.sharpenCritDmgBonus))

console.log('\n[5] 其它锐化类型限定效果仍不进面板（只有锐爆伤害加成例外）')
const sharpenDefenseAgent = {
  ...SUNBRINGER,
  id: 'fengyu-sharpen-defense',
  name: '锋御测试',
  mindscapeBuffs: Array.from({ length:7 }, (_, index) =>
    index === 0
      ? normalizeSelfTeamBuffs({
          effectBlocks: [
            {
              id: 'blk-sharpen-defense',
              name: '锐化减防',
              effects: [
                {
                  id: 'eff-sharpen-defense',
                  kind: 'fixed',
                  stat: 'reduceDefense',
                  value: 20,
                  applyTarget: 'self',
                  applySituation: 'global',
                  enabledDefault: true,
                  conditions: { damageTypes: ['sharpen'] },
                },
              ],
            },
          ],
        })
      : normalizeSelfTeamBuffs({}),
  ),
}
const defenseCtx = makeEvalContext([slot('fengyu-sharpen-defense')], [sharpenDefenseAgent])
assert.equal(evaluateAffixCounts(defenseCtx, createEmptyAffixCounts()).finalPanel.reduceDefense, 0)
const defenseGlobal = buildGlobalPanelContext(defenseCtx, null, 0)
const defenseFinal = computePanelStages(panel(), defenseGlobal).finalBreakdown.finalPanel
check('锐化减防 20 不进全局面板', defenseFinal.reduceDefense === 0, String(defenseFinal.reduceDefense))

console.log('\n[6] 锋御局外面板显示初始锐爆伤害（只补展示，不写回推导基准）')
for (const [agent, name] of [[SUNBRINGER, '挽昼'], [CLARET, '克拉蕾']]) {
  const external = computeExternalPanelFromTeamSlot({
    slot: slot(agent.id),
    agents: [agent],
    wengines: [],
    driveDiscs: [],
  })
  check(`${name} 词条推导基准锐爆仍为 0`, external.sharpenCritDmgBonus === 0, String(external.sharpenCritDmgBonus))
  const shown = withBaseSharpenForDisplay(external, agent.profession, agent.basePanel.sharpenCritDmgBonus)
  check(`${name} 局外展示补到基础 150`, shown.sharpenCritDmgBonus === 150, String(shown.sharpenCritDmgBonus))
  check(`${name} 局外展示含锐爆字段`, externalPreviewFields(agent.profession).some((field) => field.key === 'sharpenCritDmgBonus'))
}
const normalExternal = computeExternalPanelFromTeamSlot({
  slot: slot('soldier11'),
  agents: [SOLDIER11],
  wengines: [],
  driveDiscs: [],
})
check('非锋御局外锐爆仍为 0', normalExternal.sharpenCritDmgBonus === 0, String(normalExternal.sharpenCritDmgBonus))
check('非锋御局外展示不含锐爆字段', !externalPreviewFields(SOLDIER11.profession).some((field) => field.key === 'sharpenCritDmgBonus'))

console.log(`\n结果：${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
