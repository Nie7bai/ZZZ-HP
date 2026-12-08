/**
 * 乘区展示层统一来源（Phase 2）：名称取 `DamageCalcResult.zones`，顺序取乘区注册表 `order`。
 *
 * 断言：
 * - 普通命中 `zones.staggerMultiplier.label` = 「失衡易伤区」；
 * - 叶瞬光帷幕命中 = 「帷幕易伤区（上限 210%）」/「（上限 300%）」（按影画）；
 * - `zoneLabel` 与 `zones` 值、注册表默认值、调用方 fallback 的优先级一致；
 * - `sortZonesByCatalog` 严格按 `order` 升序且不增删；
 * - 计算过程乘区行、来源弹层、公式标签都复用同一份名称。
 *
 * 运行：npx vite-node scripts/test-zone-display.mjs
 */
import assert from 'node:assert/strict'

import {
  createBuffCalculationRuntime,
  resolveSkillFlowCalculationDetail,
} from '../src/utils/skillFlowCalculation.ts'
import { clearHitEvalCache } from '../src/utils/hitEvalCache.ts'
import { buildEventValueTips, buildEventZoneDisplay } from '../src/utils/eventDamageSourceTips.ts'
import {
  buildSkillCalcZoneRows,
  filterUnitZoneRows,
  isUnitZoneRow,
  splitZoneTailRows,
  staggerZoneLabel,
} from '../src/utils/skillCalcZones.ts'
import { ZONE_DEFINITIONS } from '../src/zones/catalog.ts'
import { sortZonesByCatalog, zoneLabel } from '../src/zones/display.ts'
import { eventFixture, eventRuntimeInput, r5Fixture } from './_eventElementHarness.mjs'
import { testAgent, makePanel } from './_effectPipelineHarness.mjs'

const CURTAIN_SKILL = '普通攻击：明心境·斩流光 极'
const NORMAL_SKILL = '普通攻击：快剑·一段'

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

const fixture = eventFixture({
  mode: 'ordinary',
  damageType: 'direct',
  effects: [],
  agents: [testAgent('yeshunguang', { element: '物理', profession: '强攻' }), testAgent('power', { element: '风' })],
  panels: {
    yeshunguang: makePanel({ atk: 1500 }),
    power: makePanel({ atk: 2200 }),
  },
})
fixture.skill.baseMult = 12345
for (const hit of fixture.hits) {
  hit.skill.baseMult = 12345
  hit.effectiveBaseMult = 12345
}

function hitOf({ phase = 'normal', name = CURTAIN_SKILL } = {}) {
  const base = JSON.parse(JSON.stringify(fixture.hits[0]))
  return { ...base, id: `${base.id}-${phase}-${name}`, staggerPhase: phase, skill: { ...base.skill, name, agentId: 'yeshunguang' } }
}

function detailOf({ rank = 0, staggerMultiplier = 2.5, ...hitOptions } = {}) {
  const teamSlots = fixture.teamSlots.map((slot) => (slot.agentId === 'yeshunguang' ? { ...slot, rank } : slot))
  const runtime = createBuffCalculationRuntime(
    eventRuntimeInput(fixture, {
      contextInput: { teamSlots, enemyInput: { ...fixture.context.enemyInput, staggerMultiplier } },
    }),
  )
  const detail = runtime.getHitDetail(hitOf(hitOptions))
  assert.ok(detail, '命中应能求值')
  return detail
}

clearHitEvalCache()

console.log('[1] 普通命中：标签来自结果乘区，保持「失衡易伤区」')

check('普通招式 zones / 展示层标签均为失衡易伤区', () => {
  const detail = detailOf({ rank: 4, name: NORMAL_SKILL, staggerMultiplier: 1.5 })
  const result = detail.evaluation.result
  assert.equal(result.staggerZoneKind, undefined)
  assert.equal(result.zones?.staggerMultiplier?.label, '失衡易伤区')
  assert.equal(result.zones.staggerMultiplier.value, result.staggerMultiplier)
  assert.equal(zoneLabel(result, 'staggerMultiplier'), result.zones.staggerMultiplier.label)
  assert.equal(staggerZoneLabel(result), result.zones.staggerMultiplier.label)
  const rows = buildSkillCalcZoneRows(result, detail.evaluation.hit.skill.damageType)
  const row = rows.find((item) => item.label === result.zones.staggerMultiplier.label)
  assert.ok(row, `缺少失衡易伤区行：${rows.map((item) => item.label).join(' | ')}`)
  assert.equal(row.value, String(result.staggerMultiplier))
})

console.log('[2] 帷幕命中：标签带上限，随影画 210% / 300%')

check('4 影：帷幕易伤区（上限 300%）', () => {
  const detail = detailOf({ rank: 4, staggerMultiplier: 3.5 })
  const result = detail.evaluation.result
  assert.equal(result.staggerZoneKind, 'curtain')
  assert.equal(result.staggerZoneCap, 3)
  assert.equal(result.zones?.staggerMultiplier?.label, '帷幕易伤区（上限 300%）')
  assert.equal(zoneLabel(result, 'staggerMultiplier'), result.zones.staggerMultiplier.label)
  assert.equal(staggerZoneLabel(result), result.zones.staggerMultiplier.label)
})

check('0 影：帷幕易伤区（上限 210%）', () => {
  const detail = detailOf({ rank: 0, staggerMultiplier: 2.5 })
  const result = detail.evaluation.result
  assert.equal(result.staggerZoneCap, 2.1)
  assert.equal(result.zones?.staggerMultiplier?.label, '帷幕易伤区（上限 210%）')
})

console.log('[3] zoneLabel：zones 优先，其次 fallback，最后注册表默认值')

check('zones → fallback → 注册表默认值的优先级', () => {
  const detail = detailOf({ rank: 4, staggerMultiplier: 3 })
  const result = detail.evaluation.result
  assert.equal(zoneLabel(result, 'staggerMultiplier', '兜底名'), result.zones.staggerMultiplier.label)
  // 没有 zones 的旧对象：退回 fallback
  assert.equal(zoneLabel({}, 'staggerMultiplier', '普通失衡'), '普通失衡')
  // 既没有 zones 也没有 fallback：退回注册表默认名
  assert.equal(zoneLabel(undefined, 'staggerMultiplier'), '失衡易伤区')
  assert.equal(zoneLabel({ zones: {} }, 'staggerMultiplier'), '失衡易伤区')
  // 注册表里没有的键：最后退回键名，不抛错
  assert.equal(zoneLabel({}, 'notARegisteredZone'), 'notARegisteredZone')
  assert.equal(zoneLabel(null, 'notARegisteredZone', '兜底'), '兜底')
})

console.log('[4] sortZonesByCatalog：按注册表 order 升序，不增删')

check('结果乘区排序升序且元素不变', () => {
  const detail = detailOf({ rank: 4, staggerMultiplier: 3 })
  const zones = detail.evaluation.result.zones
  assert.ok(zones, '结果应含 zones')
  const values = Object.values(zones)
  const sorted = sortZonesByCatalog(values)
  assert.equal(sorted.length, values.length)
  for (let index = 1; index < sorted.length; index += 1) {
    assert.ok(sorted[index - 1].order <= sorted[index].order, `顺序异常：${sorted[index - 1].key}=${sorted[index - 1].order} / ${sorted[index].key}=${sorted[index].order}`)
  }
  assert.deepEqual(new Set(sorted.map((zone) => zone.key)), new Set(values.map((zone) => zone.key)))
  // 传入数组不被就地修改
  const original = values.slice()
  sortZonesByCatalog(original)
  assert.deepEqual(original, values)
})

check('注册表 order 唯一且按升序登记', () => {
  const orders = ZONE_DEFINITIONS.map((zone) => zone.order)
  assert.equal(new Set(orders).size, orders.length, '乘区 order 应唯一')
  assert.deepEqual(
    sortZonesByCatalog(ZONE_DEFINITIONS).map((zone) => zone.key),
    ZONE_DEFINITIONS.map((zone) => zone.key),
    '注册表本身应按 order 升序登记（展示默认顺序不会被重排）',
  )
})

console.log('[5] 来源弹层 / 过程文案复用同一标签')

check('帷幕命中：计算过程行与来源弹层都用结果里的乘区名', () => {
  const detail = detailOf({ rank: 4, staggerMultiplier: 3.5 })
  const label = detail.evaluation.result.zones.staggerMultiplier.label
  const rows = buildEventZoneDisplay(detail)
  const row = rows.find((item) => item.label === label)
  assert.ok(row, `缺少乘区行：${rows.map((item) => item.label).join(' | ')}`)
  assert.equal(row.value, '3')
  assert.ok(row.groups.length > 0, '来源分组不应为空')
  const items = buildEventValueTips(detail).staggerMultiplier.flatMap((group) => group.items)
  assert.ok(items.some((item) => item.includes(label)), `来源合计行应含乘区名：${items.join(' | ')}`)
})

check('普通命中：计算过程行仍可映射到 staggerMultiplier 来源', () => {
  const detail = detailOf({ rank: 4, name: NORMAL_SKILL, staggerMultiplier: 1.5 })
  const label = detail.evaluation.result.zones.staggerMultiplier.label
  const row = buildEventZoneDisplay(detail).find((item) => item.label === label)
  assert.ok(row, '普通命中应包含失衡易伤区行')
  assert.ok(row.groups.length > 0, '普通命中的来源分组不应为空')
})

console.log('[6] 「隐藏乘区为 1」：只滤掉等于 1 的乘区行')

check('合成行：等于 1 的乘区被滤掉，伤害行与非 1 乘区保留', () => {
  const rows = [
    { label: '烬痕区', value: '1.6', zoneValue: 1.6 },
    { label: '最终伤害区', value: '1', zoneValue: 1 },
    { label: '面板攻击力', value: '3,046', zoneValue: 3046, isDamage: true },
    { label: '期望伤害', value: '1,667,381', zoneValue: 1667381, isDamage: true },
    { label: '附加伤害（基础加法项）', value: '120' },
  ]
  assert.equal(isUnitZoneRow(rows[1]), true, '等于 1 的乘区行应判为可隐藏')
  assert.equal(isUnitZoneRow(rows[2]), false, '伤害行不按乘区判定')
  assert.deepEqual(
    filterUnitZoneRows(rows).map((row) => row.label),
    ['烬痕区', '面板攻击力', '期望伤害', '附加伤害（基础加法项）'],
  )
})

check('真实结算：自定义乘区行带 zoneValue，过滤后结果行仍在', () => {
  const rows = buildSkillCalcZoneRows(
    {
      zones: {
        scarZone: { key: 'scarZone', label: '烬痕区', group: 'custom', order: 10, value: 1.6 },
        unityZone: { key: 'unityZone', label: '一布之力区', group: 'custom', order: 20, value: 1 },
      },
    },
    'direct',
  )
  const scar = rows.find((row) => row.zoneKey === 'scarZone')
  assert.ok(scar, `自定义乘区行缺失：${rows.map((row) => row.label).join(' | ')}`)
  assert.equal(scar.zoneValue, 1.6, '自定义乘区行必须带上数值')
  assert.ok(
    rows.some((row) => row.label.startsWith('期望伤害')),
    '结果行不参与隐藏',
  )
  const kept = filterUnitZoneRows(rows)
  assert.ok(kept.some((row) => row.zoneKey === 'scarZone'), '非 1 的自定义乘区应保留')
  assert.ok(!kept.some((row) => row.zoneKey === 'unityZone'), '等于 1 的自定义乘区应隐藏')
  for (const row of rows.filter((item) => item.zoneKey === 'unityZone')) {
    assert.equal(isUnitZoneRow(row), true)
  }
})

console.log('[7] 「乘区组成」每行取各自的乘区值（下标错位回归）')

function compositionItems(detail, key) {
  return (buildEventValueTips(detail)[key] ?? [])
    .filter((group) => group.label.startsWith('乘区组成'))
    .flatMap((group) => group.items)
}

/** 取「标签 值」行的数值部分 */
function itemValue(items, label) {
  const item = items.find((text) => text.startsWith(`${label} `))
  assert.ok(item, `缺少「${label}」行：${items.join(' | ')}`)
  return Number(item.slice(label.length + 1).split(' ')[0].replace(/,/g, ''))
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 5e-4, `${actual} ≠ ${expected}`)
}

check('直伤：乘区组成含易伤区，锐爆区 / 特殊乘区各取自己的值', () => {
  const detail = detailOf({ rank: 4, staggerMultiplier: 2.5 })
  const p = detail.evaluation.result
  const items = compositionItems(detail, 'directDamageExpected')
  near(itemValue(items, '通用乘区'), p.generalMultiplier)
  near(itemValue(items, '易伤区'), p.directVulnerableMultiplier)
  near(itemValue(items, p.useSharpenFormula ? '锐爆区' : '暴击区'), p.critMultiplier)
  near(itemValue(items, '特殊乘区'), p.specialMultiplier)
  near(itemValue(items, '浸染增伤区'), p.imbueDmgMultiplier)
  near(itemValue(items, '最终伤害区'), p.finalDmgMultiplier)
  near(itemValue(items, '直伤倍率区'), p.directDmgMultZone)
})

check('异常基础：乘区组成含易伤区 / 精通区 / 等级区 / 特殊乘区且取值正确', () => {
  const anomalyFixture = r5Fixture('ordinary', 'anomalyRelease')
  const anomalyDetail = resolveSkillFlowCalculationDetail(
    anomalyFixture.context,
    null,
    anomalyFixture.hits[0],
  )
  const p = anomalyDetail.evaluation.result
  const items = compositionItems(anomalyDetail, 'anomalyBaseExpected')
  near(itemValue(items, '通用乘区'), p.generalMultiplier)
  near(itemValue(items, '易伤区'), p.anomalyVulnerableMultiplier)
  near(itemValue(items, '精通区'), p.masteryZone)
  near(itemValue(items, '等级区'), p.levelZone)
  near(itemValue(items, '特殊乘区'), p.specialMultiplier)
})

console.log('[8] 自定义乘区与内置同名时加标识（不出现两行同名乘区）')

check('自定义「最终伤害区」显示为「最终伤害区（自定义乘区）」，内置那行保持原样', () => {
  const result = {
    finalDmgMultiplier: 2,
    zones: {
      'custom:finalDamage': {
        key: 'custom:finalDamage',
        label: '最终伤害区',
        group: 'custom',
        order: 201,
        value: 1.2,
      },
      'custom:emberMark': {
        key: 'custom:emberMark',
        label: '烬痕区',
        group: 'custom',
        order: 200,
        value: 1.6,
      },
      finalDmgMultiplier: {
        key: 'finalDmgMultiplier',
        label: '最终伤害区',
        group: 'direct',
        order: 108,
        value: 2,
      },
    },
  }
  const labels = buildSkillCalcZoneRows(result, 'direct').map((row) => row.label)
  assert.ok(labels.includes('最终伤害区（自定义乘区）'), labels.join(' | '))
  // 同名乘区只剩内置那一行不带后缀
  assert.equal(labels.filter((label) => label === '最终伤害区').length, 1, labels.join(' | '))
  // 不与内置撞名的自定义乘区保持登记名
  assert.ok(labels.includes('烬痕区'), labels.join(' | '))
  assert.ok(!labels.includes('烬痕区（自定义乘区）'), labels.join(' | '))
})

console.log('[9] 自定义乘区挪到公式尾段 / 烬痕区只在挽昼在场时出现')

const tailFixture = {
  baseDamage: 1000,
  baseDamageSource: 'atk',
  defenseMultiplier: 1,
  resistanceMultiplier: 1,
  staggerMultiplier: 1,
  generalMultiplier: 1,
  specialMultiplier: 1,
  directVulnerableMultiplier: 1,
  critMultiplier: 1,
  dmgMultiplier: 1,
  directDmgMultZone: 2,
  settlementDmgMultZone: 0,
  finalDmgMultiplier: 1,
  directDamageExpected: 1000,
  useSharpenFormula: false,
  zones: {
    'custom:bangbooMight': {
      key: 'custom:bangbooMight',
      label: '一布之力区',
      group: 'custom',
      order: 202,
      value: 1.1,
    },
    'custom:emberMark': {
      key: 'custom:emberMark',
      label: '烬痕区',
      group: 'custom',
      order: 200,
      value: 2,
    },
  },
}

check('自定义乘区不再排开头：一布之力区在直伤倍率区之后、期望伤害之前', () => {
  const labels = buildSkillCalcZoneRows(tailFixture, 'direct', {
    teamAgentIds: ['sunbringer'],
  }).map((row) => row.label)
  const boo = labels.indexOf('一布之力区')
  assert.ok(boo > labels.indexOf('直伤倍率区'), labels.join(' | '))
  assert.ok(boo < labels.indexOf('期望伤害'), labels.join(' | '))
})

check('烬痕区排在所有乘区最后，仅期望伤害在其后', () => {
  const labels = buildSkillCalcZoneRows(tailFixture, 'direct', {
    teamAgentIds: ['sunbringer'],
  }).map((row) => row.label)
  assert.deepEqual(labels.slice(-2), ['烬痕区', '期望伤害'], labels.join(' | '))
})

check('烬痕区在场时给出「实际期望伤害」= 期望 ÷ 烬痕区，位于烬痕区之前', () => {
  const rows = buildSkillCalcZoneRows(tailFixture, 'direct', { teamAgentIds: ['sunbringer'] })
  const labels = rows.map((row) => row.label)
  const actual = rows.find((row) => row.label === '实际期望伤害')
  assert.ok(actual, labels.join(' | '))
  assert.equal(actual.value, '500')
  assert.equal(actual.isDamage, true)
  assert.ok(labels.indexOf('实际期望伤害') < labels.indexOf('烬痕区'))
  assert.ok(labels.indexOf('一布之力区') < labels.indexOf('实际期望伤害'))
})

check('队伍里没有挽昼：烬痕区与「实际期望伤害」都不出现', () => {
  const labels = buildSkillCalcZoneRows(tailFixture, 'direct', { teamAgentIds: ['a'] }).map(
    (row) => row.label,
  )
  assert.ok(!labels.includes('烬痕区'), labels.join(' | '))
  assert.ok(!labels.includes('实际期望伤害'), labels.join(' | '))
  assert.ok(labels.includes('一布之力区'), labels.join(' | '))
})

check('尾行拆分：烬痕区起另起一行，主行不含结果格', () => {
  const rows = buildSkillCalcZoneRows(tailFixture, 'direct', { teamAgentIds: ['sunbringer'] })
  const { main, tail } = splitZoneTailRows(rows)
  assert.deepEqual(tail.map((row) => row.label), ['烬痕区', '期望伤害'])
  assert.ok(!main.some((row) => row.label === '期望伤害'))
})

check('没有烬痕区时不拆行', () => {
  const rows = buildSkillCalcZoneRows(tailFixture, 'direct', { teamAgentIds: ['a'] })
  const { main, tail } = splitZoneTailRows(rows)
  assert.equal(tail.length, 0)
  assert.equal(main.length, rows.length)
})

console.log(`
${failed === 0 ? '✅ all passed' : '❌ failed'}（${passed} passed / ${failed} failed）`)
if (failed) process.exit(1)
