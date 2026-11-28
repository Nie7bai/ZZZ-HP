/**
 * 紊乱 / 乱流的倍率修正作用于「倍率区整体」（基础 + 时间 × 补偿），而不是只作用于基础分量。
 * 运行：npx vite-node scripts/test-mult-factor-zone.mjs
 */
import { computeDamageResult } from '../src/utils/damageCalc.ts'
import { mergeIntrinsicMultipliersOverrides, normalizeSkillSubcategoryMultFields, resolveSkillMults } from '../src/utils/skillSubcategoryMult.ts'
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

function runAnomalyZone(subKind, panel, extraInput = {}) {
  return computeDamageResult({
    finalPanel: panel,
    piercePower: 0,
    baseDamageSource: 'atk',
    isMbMainAgent: false,
    enemyInput: enemy,
    ...combat,
    staggerPhase: 'stagger',
    ownerAgentLevel: 60,
    anomalySubKind: subKind,
    triggerFinalPanel: panel,
    triggerAgentElement: '冰',
    triggerAgentLevel: 60,
    ...extraInput,
  })
}

function runDisorder(panel, extraInput = {}) {
  return runAnomalyZone('disorder', panel, extraInput)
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

section('3. 招式小类倍率 + 修正：基础分量与修正分离')
{
  const panel = basePanel(base)
  // 运行时对象：倍率修正已是比率（1 = ×1）；DB 的百分点在 store 导入时已除过 100
  const sub = {
    directDmgMult: 0,
    settlementDmgMult: 0,
    anomalyReleaseMult: 0,
    disorderMult: 600,
    directDmgMultFactor: 1,
    anomalyReleaseMultFactor: 1,
    disorderMultFactor: 2,
  }
  const merged = resolveSkillMults(panel, sub)
  check('基础分量取小类 6', merged.disorderBaseMultRatio, 6)
  check('修正 = 小类 2 × 面板 1', merged.disorderMultFactor, 2)
  const r = runDisorder(panel, { skillSubcategory: sub })
  check('倍率区 = (6 + 9 × 0.075) × 2', r.disorderZone, (6 + 9 * 0.075) * 2)
  check('极性紊乱', r.hasPolarDisorder, true)
}

section('3b. 小类修正单位：DB 百分点 → store 比率只除一次 100')
{
  // DB（百分点，15 = 15%）→ store 归一化（0.15）→ 计算必须仍是 0.15，不能变成 0.0015
  const dbRow = {
    directDmgMult: 0,
    settlementDmgMult: 0,
    anomalyReleaseMult: 0,
    disorderMult: 700,
    directDmgMultFactor: 100,
    anomalyReleaseMultFactor: 100,
    disorderMultFactor: 15,
  }
  const storeDoc = normalizeSkillSubcategoryMultFields(dbRow)
  check('store 里是比率 0.15', storeDoc.disorderMultFactor, 0.15)
  check('管理端 ×100 展示 15%', storeDoc.disorderMultFactor * 100, 15)
  check('计算用到的修正也是 0.15（不再二次除 100）', resolveSkillMults(basePanel(base), storeDoc).disorderMultFactor, 0.15)
}

section('4. 招式手填最终倍率区：修正同样乘在倍率区上')
{
  const panel = basePanel(base)
  const r = runDisorder(panel, {
    disorderZoneMultOverride: 500,
    disorderZoneMultFactorOverride: 120,
  })
  check('修正 = 招式 1.2 × 面板 1', r.disorderMultFactor, 1.2)
  check('倍率区 = 填写值 5 × 1.2', r.disorderZone, 5 * 1.2)
  check('基础分量 = 填写值 − 时间 × 补偿', r.disorderBaseMultRatio, 5 - 9 * 0.075)
}

section('5. 乱流：同一口径（修正乘倍率区整体）')
{
  const turb = { turbulenceBaseMult: 1250, turbulenceCompMult: 7.5, anomalyDuration: 9.8 }
  const plain = runAnomalyZone('turbulence', basePanel(turb))
  check('乱流默认修正 1', plain.turbulenceMultFactor, 1)
  check('乱流基础分量 12.5', plain.turbulenceBaseMultRatio, 12.5)
  check('乱流倍率区 = 12.5 + 9 × 0.075', plain.turbulenceZone, 12.5 + 9 * 0.075)

  const boosted = runAnomalyZone(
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
  const r = runAnomalyZone('turbulence', basePanel({
    turbulenceBaseMult: 1250,
    turbulenceCompMult: 7.5,
    anomalyDuration: 9.8,
  }), {
    turbulenceZoneMultOverride: 800,
    turbulenceZoneMultFactorOverride: 150,
  })
  check('乱流修正 = 招式 1.5 × 面板 1', r.turbulenceMultFactor, 1.5)
  check('乱流倍率区 = 填写值 8 × 1.5', r.turbulenceZone, 8 * 1.5)
  check('乱流基础分量 = 填写值 − 时间 × 补偿', r.turbulenceBaseMultRatio, 8 - 9 * 0.075)
}

section('7. 固有倍率：默认、回落、事件覆写与极性')
{
  const defaultIntrinsic = {
    directDmgMult: 100,
    settlementDmgMult: 0,
    anomalyReleaseMult: 0,
    disorderMult: 0,
    directDmgMultFactor: 100,
    anomalyReleaseMultFactor: 100,
    disorderMultFactor: 100,
  }
  const directPanel = basePanel({
    directDmgMult: 500,
    settlementDmgMult: 300,
    directDmgMultFactor: 100,
  })
  const withIntrinsic = (intrinsic, panel = directPanel, extra = {}) =>
    runAnomalyZone('attributeAnomaly', panel, { intrinsicMultipliers: intrinsic, ...extra })

  const defaults = withIntrinsic(defaultIntrinsic)
  check('固有默认直伤区 1', defaults.directDmgMultZone, 1)
  check('固有默认决算区 0', defaults.settlementDmgMultZone, 0)

  const zeroDirect = withIntrinsic({ ...defaultIntrinsic, directDmgMult: 0 })
  check('固有直伤 0 回落面板 5', zeroDirect.directDmgMultZone, 5)
  check('固有决算 0 保持 0', zeroDirect.settlementDmgMultZone, 0)

  const eventOverrides = mergeIntrinsicMultipliersOverrides(defaultIntrinsic, {
    directDmgMult: 250,
    settlementDmgMult: 40,
  })
  const overridden = withIntrinsic(eventOverrides, basePanel({
    directDmgMult: 250,
    settlementDmgMult: 40,
    directDmgMultFactor: 80,
  }))
  check('事件 baseMult 覆写固有基础：2', overridden.directDmgMultZone, 2)
  check('事件 settlementMult + baseMultFactor：0.32', overridden.settlementDmgMultZone, 0.32)

  const intrinsicFactor = withIntrinsic({ ...defaultIntrinsic, directDmgMultFactor: 15 })
  check('固有直伤修正 15% 只乘一次', intrinsicFactor.directDmgMultZone, 0.15)

  const releasePanel = basePanel({ anomalyReleaseMult: 50, anomalyReleaseMultFactor: 100 })
  const release = withIntrinsic(defaultIntrinsic, releasePanel)
  check('固有异放 0 回落面板倍率', release.anomalyReleaseMultZone, 0.5)

  const polar = withIntrinsic({ ...defaultIntrinsic, disorderMultFactor: 3 }, basePanel(base))
  check('固有紊乱修正 3% 判为极性', polar.hasPolarDisorder, true)
  check('固有紊乱修正 3% 求值为 ×0.03', polar.disorderMultFactor, 0.03)
  check('固有紊乱基础 0 回落面板基础', polar.disorderBaseMultRatio, 4.5)
  const notPolar = withIntrinsic(defaultIntrinsic, basePanel({ ...base, disorderBaseMultFactor: 80 }))
  check('固有修正 100 且面板 80 不判极性', notPolar.hasPolarDisorder, false)
}

section('8. 详情使用实际求值的基础与极小修正')
{
  const values = { directDmgMult: 250, settlementDmgMult: 40, anomalyReleaseMult: 340, disorderMult: 0,
    directDmgMultFactor: 0.001, anomalyReleaseMultFactor: 0.001, disorderMultFactor: 100 }
  for (const [damageType, bases] of [
    ['direct', [['directDmgMultZone', 250], ['settlementDmgMultZone', 40]]],
    ['anomalyRelease', [['anomalyReleaseMultZone', 340]]],
  ]) {
    const f = eventFixture({ damageType, effects: [] })
    const hit = { ...f.hits[0], skill: { ...f.hits[0].skill, intrinsicMultipliers: values } }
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
