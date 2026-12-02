/**
 * 紊乱 / 乱流的倍率修正作用于「倍率区整体」（基础 + 时间 × 补偿），而不是只作用于基础分量。
 * 运行：npx vite-node scripts/test-mult-factor-zone.mjs
 */
import { computeDamageResult } from '../src/utils/damageCalc.ts'
import { normalizeSkillMultiplierDefinition } from '../../zzz-hp-backend/src/shared/skillDefinition.js'
import { makePanel } from './_effectPipelineHarness.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { buildEventValueTips } from '../src/utils/eventDamageSourceTips.ts'

let passed = 0
let failed = 0
function nearly(a, b, eps = 1e-9) {
  return Math.abs(a - b) <= eps
}
function check(name, actual, expected, eps = 1e-9) {
  const ok = nearly(actual, expected, eps)
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}: ${actual} == ${expected}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}: actual=${actual} expected=${expected}`)
  }
}
function section(title) {
  console.log(`\n=== ${title} ===`)
}

const enemy = {
  defense: 794,
  resistanceType: 'normal',
  vulnerableMultiplier: 1,
  staggerMultiplier: 1,
  specialMultiplier: 1,
  level: 60,
}
const combat = {
  combatVulnerable: 0,
  combatStaggerVulnerable: 0,
  combatSpecial: 0,
}

function basePanel(extra = {}) {
  return makePanel({
    atk: 1000,
    dmgBonus: 0,
    penRate: 0,
    pen: 0,
    resPen: 0,
    reduceDefense: 0,
    ignoreDefense: 0,
    mastery: 300,
    ...extra,
  })
}

function runDamage(damageType, panel, extraInput = {}) {
  return computeDamageResult({
    finalPanel: panel,
    piercePower: 0,
    baseDamageSource: 'atk',
    isMbMainAgent: false,
    enemyInput: enemy,
    ...combat,
    staggerPhase: 'stagger',
    ownerAgentLevel: 60,
    eventDamageType: damageType,
    ...(damageType === 'direct' ? {} : {
      anomalySubKind: damageType, triggerFinalPanel: panel, triggerAgentElement: '冰', triggerAgentLevel: 60,
    }),
    ...extraInput,
  })
}

function runDisorder(panel, extraInput = {}) {
  return runDamage('disorder', panel, extraInput)
}

// 面板：紊乱基础倍率 450% · 补偿 7.5%/秒 · 持续时间 9.8 → 冰 floor = 9
const base = { disorderBaseMult: 450, disorderCompMult: 7.5, anomalyDuration: 9.8 }

section('1. 默认修正 ×1：结果与旧口径一致')
{
  const r = runDisorder(basePanel(base))
  check('有效持续时间', r.effectiveAnomalyDuration, 9)
  check('修正默认 1', r.disorderMultFactor, 1)
  check('基础分量 4.5', r.disorderBaseMultRatio, 4.5)
  check('倍率区 = 4.5 + 9 × 0.075', r.disorderZone, 4.5 + 9 * 0.075)
}

section('2. 面板紊乱倍率修正 150%：乘在倍率区上（含时间补偿）')
{
  const r = runDisorder(
    basePanel({ ...base, disorderBaseMultFactor: 150 }),
  )
  const baseOnly = 4.5
  const comp = 9 * 0.075
  check('修正 1.5', r.disorderMultFactor, 1.5)
  check('基础分量不受修正影响', r.disorderBaseMultRatio, baseOnly)
  check('倍率区 = (基础 + 时间 × 补偿) × 1.5', r.disorderZone, (baseOnly + comp) * 1.5)
  check(
    '倍率区不等于「基础 × 1.5 + 补偿」',
    Math.abs(r.disorderZone - (baseOnly * 1.5 + comp)) > 1e-6 ? 1 : 0,
    1,
  )
}

section('3. 事件基础与招式修正分别取值')
{
  const panel = basePanel({ ...base, disorderBaseMult: 600 })
  const r = runDisorder(panel, { skillMultiplierCorrectionPercent: 200, isPolarDisorder: true })
  check('基础分量取事件面板 6', r.disorderBaseMultRatio, 6)
  check('修正 = 招式 2 × 面板 1', r.disorderMultFactor, 2)
  check('倍率区 = (6 + 9 × 0.075) × 2', r.disorderZone, (6 + 9 * 0.075) * 2)
  check('极性紊乱', r.hasPolarDisorder, true)
}

section('3b. 招式修正保留百分数，求值只除一次 100')
{
  const input = normalizeSkillMultiplierDefinition({ damageType: 'disorder', multiplierMode: 'event', baseMult: 0, multiplierCorrectionPercent: 15 })
  check('规范化后为 15%', input.multiplierCorrectionPercent, 15)
  const result = runDisorder(basePanel(base), { skillMultiplierCorrectionPercent: input.multiplierCorrectionPercent })
  check('计算用到的修正是 0.15', result.disorderMultFactor, 0.15)
}

section('4. 招式手填最终倍率区：修正同样乘在倍率区上')
{
  const panel = basePanel(base)
  const r = runDisorder(panel, {
    disorderZoneMultOverride: 500,
    skillMultiplierCorrectionPercent: 120,
  })
  check('修正 = 招式 1.2 × 面板 1', r.disorderMultFactor, 1.2)
  check('倍率区 = 填写值 5 × 1.2', r.disorderZone, 5 * 1.2)
  check('结果标出本次采用最终倍率', r.disorderUsesFinalMultiplierZone, true)
}

section('5. 乱流：同一口径（修正乘倍率区整体）')
{
  const turb = { turbulenceBaseMult: 1250, turbulenceCompMult: 7.5, anomalyDuration: 9.8 }
  const plain = runDamage('turbulence', basePanel(turb))
  check('乱流默认修正 1', plain.turbulenceMultFactor, 1)
  check('乱流基础分量 12.5', plain.turbulenceBaseMultRatio, 12.5)
  check('乱流倍率区 = 12.5 + 9 × 0.075', plain.turbulenceZone, 12.5 + 9 * 0.075)

  const boosted = runDamage(
    'turbulence',
    basePanel({ ...turb, turbulenceBaseMultFactor: 200 }),
  )
  const comp = 9 * 0.075
  check('乱流修正 2', boosted.turbulenceMultFactor, 2)
  check('乱流基础分量不受修正影响', boosted.turbulenceBaseMultRatio, 12.5)
  check('乱流倍率区 = (基础 + 时间 × 补偿) × 2', boosted.turbulenceZone, (12.5 + comp) * 2)
  check(
    '乱流倍率区不等于「基础 × 2 + 补偿」',
    Math.abs(boosted.turbulenceZone - (12.5 * 2 + comp)) > 1e-6 ? 1 : 0,
    1,
  )
}

section('6. 乱流招式手填最终倍率区：修正同样乘在倍率区上')
{
  const r = runDamage('turbulence', basePanel({
    turbulenceBaseMult: 1250,
    turbulenceCompMult: 7.5,
    anomalyDuration: 9.8,
  }), {
    turbulenceZoneMultOverride: 800,
    skillMultiplierCorrectionPercent: 150,
  })
  check('乱流修正 = 招式 1.5 × 面板 1', r.turbulenceMultFactor, 1.5)
  check('乱流倍率区 = 填写值 8 × 1.5', r.turbulenceZone, 8 * 1.5)
  check('结果标出本次采用最终倍率', r.turbulenceUsesFinalMultiplierZone, true)
}

section('7. 事件倍率、决算三态与独立极性')
{
  const directPanel = basePanel({
    directDmgMult: 500,
    settlementDmgMult: 300,
    directDmgMultFactor: 100,
  })
  const enabled = runDamage('direct', directPanel, { intrinsicMultipliers: { settlementDmgMult: 0 } })
  check('开启决算对象仍用事件直伤倍率 5', enabled.directDmgMultZone, 5)
  check('开启决算对象且填 0 保持 0', enabled.settlementDmgMultZone, 0)
  const disabled = runDamage('direct', directPanel)
  check('关闭决算对象读取事件面板 3', disabled.settlementDmgMultZone, 3)

  const overridden = runDamage('direct', basePanel({
    directDmgMult: 250,
    settlementDmgMult: 40,
    directDmgMultFactor: 80,
  }), { intrinsicMultipliers: { settlementDmgMult: 40 } })
  check('事件直伤倍率：2', overridden.directDmgMultZone, 2)
  check('事件决算与直伤共用面板修正：0.32', overridden.settlementDmgMultZone, 0.32)
  const corrected = runDamage('direct', directPanel, { skillMultiplierCorrectionPercent: 15 })
  check('直伤修正 15% 只乘一次', corrected.directDmgMultZone, 0.75)
  check('原决算修正和直伤一致', corrected.settlementDmgMultZone, 0.45)

  const releasePanel = basePanel({ anomalyReleaseMult: 50, anomalyReleaseMultFactor: 100 })
  const release = runDamage('anomalyRelease', releasePanel)
  check('按事件取异放面板倍率', release.anomalyReleaseMultZone, 0.5)

  const polar = runDisorder(basePanel(base), { skillMultiplierCorrectionPercent: 3, isPolarDisorder: true })
  check('极性标记判为极性', polar.hasPolarDisorder, true)
  check('紊乱修正 3% 求值为 ×0.03', polar.disorderMultFactor, 0.03)
  check('紊乱基础取事件面板', polar.disorderBaseMultRatio, 4.5)
  const notPolar = runDisorder(basePanel({ ...base, disorderBaseMultFactor: 80 }), { skillMultiplierCorrectionPercent: 3 })
  check('非默认修正不影响极性判定', notPolar.hasPolarDisorder, false)
}

section('8. 详情使用实际求值的基础与极小修正')
{
  for (const [damageType, bases] of [
    ['direct', [['directDmgMultZone', 250], ['settlementDmgMultZone', 40]]],
    ['anomalyRelease', [['anomalyReleaseMultZone', 340]]],
  ]) {
    const f = eventFixture({ damageType, effects: [], panels: {
      owner: makePanel({ directDmgMult: 250, settlementDmgMult: 40, anomalyReleaseMult: 340 }),
      power: makePanel(),
    } })
    const hit = { ...f.hits[0], skill: { ...f.hits[0].skill, multiplierMode: 'event',
      multiplierCorrectionPercent: 0.001, intrinsicMultipliers: { settlementDmgMult: 40 } } }
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(f, { contextInput: { hits: [hit] } }))
    const detail = runtime.getHitDetail(hit)
    const numbers = runtime.getHitNumbers(hit)
    const tips = buildEventValueTips(detail)
    check(`${damageType} 流程与详情同一实际伤害`, numbers.perHit, detail.evaluation.perHit)
    for (const [zone, base] of bases) {
      const lines = tips[zone].flatMap(group => group.items).join('\n')
      check(`${zone} 数值显示按原精度舍入`, detail.evaluation.result[zone], 0)
      check(`${zone} 保留真实基础 ${base}%`, lines.includes(`max(0, ${base}%)`), true)
      check(`${zone} 使用换算后的修正`, lines.includes('× 招式修正 0.00001'), true)
    }
  }
}

console.log(`\n${failed === 0 ? 'all passed' : `${failed} failed`}：passed=${passed} failed=${failed}`)
if (failed > 0) process.exit(1)
