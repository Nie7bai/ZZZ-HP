import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { createBuffCalculationRuntime, resolveSkillFlowCalculationDetail } from '../src/utils/skillFlowCalculation.ts'
import { buildEventValueTips, buildEventZoneDisplay } from '../src/utils/eventDamageSourceTips.ts'
import { clearHitEvalCache } from '../src/utils/hitEvalCache.ts'
import { clearAffixEvalCache, evaluateAffixCounts, evaluateAffixCountsForSweep } from '../src/utils/optimalAffixAlloc.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { createEmptyBuffEffect, normalizeBuffEffects } from '../src/utils/buffEffect.ts'
import { BUFF_STAT_ZONES, buffStatZoneOf } from '../src/utils/buffStatZones.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { testAgent, testSlot, makePanel } from './_effectPipelineHarness.mjs'
import { buildPipelineStageRows, customZoneLabel } from '../src/zones/display.ts'
import { mapKeywordsToEffect, STAT_OPTIONS } from '../../zzz-hp-backend/src/services/nanoka/nanokaBuffExtractor.js'

let passed = 0
let failed = 0
function check(name, run) {
  try {
    run()
    passed += 1
    console.log(`  PASS  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL  ${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

function runtimeFor(fixture) {
  return createBuffCalculationRuntime(eventRuntimeInput(fixture))
}

function closeTo(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) <= Math.max(2, expected * 1e-6), `${label}: ${actual} ≠ ${expected}`)
}

const zoneSnapshotUrl = new URL('../../zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json', import.meta.url)
const {
  agents, skills,
} = JSON.parse(readFileSync(zoneSnapshotUrl, 'utf8'))
const officialZones = [
  ['custom:emberMark', '烬痕', 'custom:emberMarkRatio', '烬痕比例', '烬痕区'],
  ['custom:finalDamage', '最终伤害', 'custom:finalDamageRatio', '最终伤害比例', '最终伤害区'],
  ['custom:bangbooMight', '一布之力', 'custom:bangbooMightRatio', '一布之力比例', '一布之力区'],
]

const effects = [
  { id: 'ember-base', stat: 'custom:emberMarkRatio', value: 20 },
  { id: 'ember-anomaly', stat: 'custom:emberMarkRatio', value: 10, conditions: { damageTypes: ['attributeAnomaly'] } },
  { id: 'final-damage', stat: 'custom:finalDamageRatio', value: 20 },
  { id: 'bangboo-might', stat: 'custom:bangbooMightRatio', value: 10 },
].map((effect) => createEmptyBuffEffect({ ...effect, enabledDefault: true, applyTarget: 'team' }))

const paths = [
  ['normal', 1.2],
  ['attributeAnomaly', 1.3],
  ['radiance', 1.2],
].map(([damageType, emberFactor]) => {
  const power = testAgent('power', { profession: '异常', element: damageType === 'radiance' ? '流明' : '风' })
  const fixture = eventFixture({ mode: 'extra-team', damageType, effects, agents: [testAgent('owner'), power] })
  const hit = { ...fixture.hits[0], skill: { ...fixture.skill, baseMult: 1000 }, effectiveBaseMult: 1000 }
  if (damageType === 'attributeAnomaly') hit.multOverrides = { attributeAnomalyMult: 500 }
  if (damageType === 'radiance') {
    hit.ownerAgentId = 'power'
    hit.triggerAgentId = 'power'
    hit.anomalyPowerAgentId = 'power'
    hit.multOverrides = { radianceMult: 100 }
  }
  const baseline = runtimeFor({...fixture, extraGains:[]}).getHitNumbers(hit)
  assert.ok(baseline?.perHit > 0, damageType)
  return { damageType, emberFactor, fixture, hit, baseline }
})

clearHitEvalCache()

check('三组名称分别属于定义、Buff 下拉和乘区结果', () => {
  const evaluated = runtimeFor(paths[0].fixture).getHitNumbers(paths[0].hit)
  for (const [key, name, stat, statLabel, detailLabel] of officialZones) {
    assert.equal(detailLabel, name + '区')
    assert.equal(BUFF_STAT_ZONES.find((zone) => zone.stat === stat)?.label, statLabel)
    assert.equal(evaluated?.result.zones?.[key]?.label, detailLabel)
  }
})

check('采集能映射的属性都有正式编辑入口，自定义属性同名且唯一', () => {
  const mappings = STAT_OPTIONS.flatMap((label) => ['%', '点'].flatMap((unit) => {
    const { effect } = mapKeywordsToEffect({ slots: { stat: label, action: '提升', value: 35, unit } })
    return effect ? [[label, effect.stat]] : []
  }))
  assert.ok(mappings.some(([label]) => label === '烬痕积攒量提升'))
  for (const [label, stat] of mappings) {
    assert.ok(buffStatZoneOf(stat), `${label} → ${stat}`)
    if (!stat.startsWith('custom:')) continue
    const options = BUFF_STAT_ZONES.filter((item) => item.stat === stat)
    assert.equal(options.length, 1, stat)
    assert.equal(options[0].label, label)
  }
})

for (const { damageType, emberFactor, fixture, hit, baseline } of paths) {
  check(damageType + '：Buff 范围独立生效，三个区各有一个格子', () => {
    const current = runtimeFor(fixture).getHitNumbers(hit)
    const detail = resolveSkillFlowCalculationDetail(fixture.context, null, hit)
    assert.ok(current && detail)
    if (damageType === 'radiance') assert.equal(current.result.remielSelfRadianceActive, true)
    const rows = buildEventZoneDisplay(detail)
    const factors = [emberFactor, 1.2, 1.1]
    for (const [index, [key, , , , detailLabel]] of officialZones.entries()) {
      assert.equal(current.result.zones?.[key]?.value, factors[index])
      const expectedRows = 1
      assert.equal(
        rows.filter((row) => row.zoneKey === key && row.label === customZoneLabel({ label: detailLabel })).length,
        expectedRows,
        `${damageType} ${detailLabel}`,
      )
    }
    closeTo(current.perHit, baseline.perHit * emberFactor * 1.2 * 1.1, damageType)
    closeTo(detail.evaluation.perHit, current.perHit, damageType)

    // 自定义乘区的来源：一布之力比例 +10% 要能从弹层看到（来源弹层不只烬痕有）
    const booRow = rows.find((row) => row.zoneKey === 'custom:bangbooMight')
    assert.ok(
      (booRow?.groups ?? []).some((group) =>
        group.items.some((item) => item.includes('一布之力比例') && item.includes('+10%')),
      ),
      `一布之力缺少来源：${JSON.stringify(booRow?.groups)}`,
    )

    // 乘区组成的行序与格子一致：自定义乘区排尾段（一布之力区 → 烬痕区），不再排开头
    const tips = buildEventValueTips(detail)
    const tipKey =
      damageType === 'normal'
        ? 'directDamageExpected'
        : damageType === 'attributeAnomaly'
          ? 'attributeAnomalyExpected'
          : 'radianceExpected'
    const composition = tips[tipKey].find((group) => group.label.startsWith('乘区组成'))
    assert.ok(composition, `${damageType} 缺少乘区组成`)
    const booIndex = composition.items.findIndex((item) => item.startsWith('一布之力区'))
    const emberIndex = composition.items.findIndex((item) => item.startsWith('烬痕区'))
    assert.ok(booIndex > 0, `${damageType} 一布之力区不在尾段：${composition.items.join(' | ')}`)
    assert.ok(emberIndex > booIndex, `${damageType} 烬痕区应在自定义乘区最后：${composition.items.join(' | ')}`)
    if (damageType === 'normal') {
      const totalIndex = composition.items.findIndex((item) => item.startsWith('合计'))
      assert.ok(totalIndex > emberIndex, `${damageType} 合计应在最后：${composition.items.join(' | ')}`)
    }
  })
}

check('无流程的面板结果与词条计算同样采用普通独立乘区', () => {
  const fixture = eventFixture({
    mode: 'extra-team', damageType: 'normal', effects,
    panels: { owner: makePanel({ atk: 1500, directDmgMult: 100 }), power: makePanel() },
  })
  const context = { ...fixture.context, hits: [] }
  const counts = createEmptyAffixCounts()
  clearAffixEvalCache()
  const baseline = evaluateAffixCounts({...context, extraGains:[]}, counts)
  assert.ok(baseline.result.directDamageExpected > 0)
  clearAffixEvalCache()
  const current = evaluateAffixCounts(context, counts)
  closeTo(current.result.directDamageExpected, baseline.result.directDamageExpected * 1.2 * 1.2 * 1.1, "面板直伤")
  assert.equal(evaluateAffixCountsForSweep(context, counts).grandTotal, current.result.directDamageExpected)
})

check('挽昼二影两条增益按自身与仅队友分别结算，换位后仍按来源槽位匹配', () => {
  const emberZone = 'custom:emberMark'
  const stat = 'custom:emberMarkAccumulationBonus'
  const sunbringer = agents.find(({ id }) => id === 'sunbringer')
  const teammate = testAgent('power')
  const secondTeammate = testAgent('second-ally')
  const named = skills.find(({ id }) => id === 'sk-sunbringer-nk-1601007-main')
  const other = skills.find(({ id }) => id === 'sk-sunbringer-nk-1601014-main')
  const destruction = skills.find(({ id }) => id === 'sk-sunbringer-nk-1601114-毁伤')
  assert.ok(sunbringer && named && other && destruction)
  const teammateDestruction = { ...destruction, id: 'teammate-destruction', agentId: teammate.id }
  const teammateOrdinary = { ...teammateDestruction, id: 'teammate-ordinary', skillTypes: ['basic'] }
  const secondTeammateDestruction = { ...destruction, id: 'second-teammate-destruction', agentId: secondTeammate.id }
  const withoutRatio = { ...other, id: 'without-ratio', buffAnchorId: null }
  const eventSkills = [named, other, destruction, teammateDestruction, teammateOrdinary, withoutRatio, secondTeammateDestruction]
  const skillById = new Map(eventSkills.map((skill) => [skill.id, skill]))
  assert.equal(BUFF_STAT_ZONES.find((item) => item.stat === stat)?.label, '烬痕积攒量提升')
  const entries = sunbringer.mindscapeBuffs[2].effects.filter((effect) => effect.stat === stat)
  const shape = ({ id, applyTarget, skillTargets, value }) => [id, applyTarget, skillTargets ?? [], value]
  assert.deepEqual(entries.map(({ applyTarget }) => applyTarget), ['self', 'teammates'])
  assert.equal(entries[0].skillTargets, undefined)
  assert.deepEqual(entries[1].skillTargets, [{ kind: 'skillType', skillType: 'destruction' }])
  const old = { ...entries[1], id: entries[0].id, applyTarget: 'team', skillTargetsOnlyForTeammates: true }
  assert.deepEqual(normalizeBuffEffects([old]).map(shape), [
    shape(entries[0]),
    shape({ ...entries[1], id: `${old.id}:teammates` }),
  ])
  assert.deepEqual(normalizeBuffEffects([old], false).map(shape), [shape(old)])

  function run(rank, extraEffects = [], moveProvider = false) {
    const testAgents = moveProvider ? [teammate, sunbringer, secondTeammate] : [sunbringer, teammate, secondTeammate]
    const fixture = eventFixture({ mode: 'extra-team', damageType: 'normal', effects: extraEffects,
      agents: testAgents, panels: Object.fromEntries(testAgents.map(({ id }) => [id, makePanel()])) })
    const teamSlots = testAgents.map(({ id }) => testSlot(id, id === sunbringer.id ? rank : 0))
    const { hits } = resolveFlow({
      teamSlots,
      slots: teamSlots.map(({ agentId }) => {
        const ownedSkills = eventSkills.filter((skill) => skill.agentId === agentId)
        return {
          prepared: ownedSkills.map((skill) => ({ id: skill.id, skillId: skill.id, skillSource: skill.source })),
          flow: ownedSkills.map((skill) => ({ id: skill.id, ownerAgentId: agentId,
            skillId: skill.id, skillSource: skill.source, count: 1, staggerPhase: 'stagger' })),
        }
      }),
      findSkill: (id) => skillById.get(id) ?? null,


    })
    assert.equal(hits.length, eventSkills.length)
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture, { contextInput: { teamSlots, hits } }))
    const hitsById = new Map(hits.map((hit) => [hit.id, hit]))
    return eventSkills.map((skill) => {
      const hit = hitsById.get(skill.id)
      assert.equal(hit?.ownerAgentId, skill.agentId)
      const detail = runtime.getHitDetail(hit)
      assert.ok(detail?.evaluation.perHit > 0, hit.id)
      return detail
    })
  }

  const factors = (details) => details.map(({ evaluation }) => evaluation.result.zones[emberZone].value)
  assert.deepEqual(factors(run(1)), [1.6, 1, 1.4, 1.4, 1, 1, 1.4])
  const secondRank = run(2)
  assert.deepEqual(factors(secondRank), [1.81, 1.405, 1.54, 1.54, 1, 1, 1.54])
  assert.deepEqual(factors(run(2, [], true)), factors(secondRank))
  const [namedDetail, , , , , noRatioDetail] = secondRank
  const formula = '1 + 60% × (1 + 35%) = 1.81'
  const rows = buildPipelineStageRows(namedDetail.evaluation.result).filter(({ id }) => id === emberZone)
  assert.deepEqual(rows.map(({ label, valueText }) => [label, valueText]), [['烬痕区', formula]])
  const zoneRows = buildEventZoneDisplay(namedDetail)
  const emberRow = zoneRows.find((item) => item.zoneKey === emberZone)
  assert.deepEqual(emberRow?.groups?.[0], { label: '计算公式', items: [formula] })
  // 烬痕区的来源要写清：挽昼核心被动（烬痕比例）+ 挽昼 2 影（烬痕积攒量提升）
  const emberSources = emberRow?.groups?.slice(1) ?? []
  assert.ok(
    emberSources.some((group) => group.label === '挽昼 · 核心被动' && group.items.includes('烬痕比例 +60%')),
    JSON.stringify(emberSources),
  )
  assert.ok(
    emberSources.some((group) => group.label === '挽昼 · 2影' && group.items.includes('烬痕积攒量提升 +35%')),
    JSON.stringify(emberSources),
  )

  // 实际期望伤害承载完整乘式（去掉烬痕），期望伤害的乘区组成只留 实际 × 烬痕 两步
  const actualRow = zoneRows.find((row) => row.label === '实际期望伤害')
  const expectedRow = zoneRows.find((row) => row.label === '期望伤害')
  assert.ok(actualRow && expectedRow, '缺少实际期望伤害 / 期望伤害')
  assert.equal(actualRow.value, '30,608.5623')
  assert.equal(Math.round(namedDetail.evaluation.result.beforeEmber.expected * 1.81), namedDetail.evaluation.perHit)
  const actualComposition = actualRow.groups?.find((group) => group.label.startsWith('乘区组成'))
  assert.ok(actualComposition, '实际期望伤害缺少乘区组成')
  assert.ok(actualComposition.items.some((item) => item.startsWith('合计 ')), actualComposition.items.join(' | '))
  assert.ok(!actualComposition.items.some((item) => item.startsWith('烬痕区 ')), '实际期望伤害的乘区组成不应再含烬痕区')
  assert.ok(actualRow.groups?.some((group) => group.label === '加减过程'), '实际期望伤害缺少加减过程')
  assert.deepEqual(
    expectedRow.groups?.find((group) => group.label === '乘区组成')?.items,
    [`实际期望伤害 ${actualRow.value}`, '烬痕区 1.81'],
  )
  assert.deepEqual(
    expectedRow.groups?.find((group) => group.label === '加减过程')?.items,
    [`${actualRow.value} × 1.81 ≈ 期望伤害 ${expectedRow.value}`],
  )
  assert.equal(noRatioDetail.evaluation.result.zones[emberZone].scaledPercentInputs.scalingPercent, 35)
  // 期望伤害（链路最后一段）必须已经乘过自定义乘区
  const finalStage = namedDetail.evaluation.result.pipeline.stages.find((stage) => stage.kind === 'final')
  assert.ok(finalStage, '缺少期望伤害阶段')
  assert.equal(Math.round(finalStage.value), Math.round(namedDetail.evaluation.perHit))

  const [stacked] = run(2, [
    createEmptyBuffEffect({ id: 'extra-ratio', stat: 'custom:emberMarkRatio', value: 10, applyTarget: 'team' }),
    createEmptyBuffEffect({ id: 'extra-accumulation', stat, value: 5, applyTarget: 'team' }),
  ])
  assert.deepEqual(stacked.evaluation.result.zones[emberZone].scaledPercentInputs, {
    basePercent: 70, scalingPercent: 40, unboundedFactor: 1.98,
  })

  clearHitEvalCache()
  const [baseline] = run(2, [createEmptyBuffEffect({id:'cancel', stat:'custom:emberMarkRatio', value:-60, applyTarget:'team'})])
  clearHitEvalCache()
  closeTo(namedDetail.evaluation.perHit, baseline.evaluation.perHit * 1.81, named.name)
})

clearHitEvalCache()

console.log(`\n${failed === 0 ? '✅ all passed' : '❌ failed'}（${passed} passed / ${failed} failed）`)
if (failed) process.exit(1)
