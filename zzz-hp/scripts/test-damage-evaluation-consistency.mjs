import assert from 'node:assert/strict'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { calculateFixedDamageComparisonRow } from '../src/utils/fixedDamageComparison.ts'
import { buildAlignedDirectFormulaGroup, buildDirectDamageExpectedProcessItems } from '../src/utils/directDamageDisplay.ts'
import { buildOptimalEvalContext, clearAffixEvalCache, evaluateAffixCounts, evaluateAffixCountsForSweep, evaluateAffixCountsWithCacheInfo } from '../src/utils/optimalAffixAlloc.ts'
import { extraGainFromLibraryEntry } from '../src/utils/affixLibrary.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { createEmptyMultiSlotBuffSelection } from '../src/utils/panelBuffCalc.ts'
import { chooseRecipient } from '../src/utils/singleBuffRecipient.ts'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { extraCard, makePanel, testAgent } from './_effectPipelineHarness.mjs'

const prepared = [{ id: 'prepared', skillId: 'event-skill', skillSource: 'custom' }]
const flow = [{ id: 'row', ownerAgentId: 'owner', skillId: 'event-skill', skillSource: 'custom', count: 1, staggerPhase: 'normal', critMode: 'expected' }]
const panels = { owner: makePanel({ atk: 2000, def: 1000, critRate: 50, critDmg: 100 }), power: makePanel({ atk: 2300, mastery: 300 }) }
function fixture(damageType, options = {}) {
  return eventFixture({
    agents: ['owner', 'power', 'other'].map(id => testAgent(id)),
    damageType, panels, effects: [], flow: flow.map(row => ({ ...row, anomalyPowerAgentId: 'power' })), skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
    enemyInput: { defense: 794 }, ...options,
  })
}
function input(f, mainSlotIndex, overrides = {}) {
  return eventRuntimeInput(f, { contextInput: { mainSlotIndex, ...overrides } })
}
function read(f, slot, overrides) {
  const r = createBuffCalculationRuntime(input(f, slot, overrides))
  const hit = f.hits[0]
  const numbers = r.getHitNumbers(hit)
  const detail = r.getHitDetail(hit)?.evaluation
  assert.equal(numbers?.total, detail?.total)
  return detail
}
let failures = 0
function check(name, run) {
  try { run(); console.log('PASS', name) }
  catch (err) { failures++; console.error('FAIL', name, err.message, err.stack.split('\n').find(line => line.includes('test-damage-evaluation'))) }
}

const attackCounts = atkFlat => ({ ...createEmptyAffixCounts(), atkFlat })

function assertAttackOrders(ctx) {
  const expected = [0, 10].map(n => {
    clearAffixEvalCache()
    return evaluateAffixCounts(ctx, attackCounts(n)).grandTotal
  })
  for (const evaluate of [evaluateAffixCountsForSweep, evaluateAffixCounts]) {
    for (const order of [[0, 1], [1, 0]]) {
      clearAffixEvalCache()
      for (const i of order) assert.equal(evaluate(ctx, attackCounts(i * 10)).grandTotal, expected[i])
    }
  }
  return expected
}

for (const mode of ['ordinary', 'extra-team', 'extra', 'single']) {
  check('B1 ' + mode + ' 跨槽转模在正逆序下均与独算相同', () => {
    const single = mode === 'single'
    const effects = [createEmptyBuffEffect({
      id: 'cross', stat: 'dmgBonus', kind: 'convert', applyTarget: single ? 'single' : 'team', enabledDefault: true,
      singleTeammateOnly: single,
      convert: { from: 'atk', panelSource: 'external', ratioPercent: 10, initialBase: 0, cap: null },
    })]
    const f = fixture('normal', { prepared, effects, mode: single ? 'ordinary' : mode, sourceSlot: 1 })
    if (!single) {
      const expected = assertAttackOrders(buildOptimalEvalContext(input(f, 1).contextInput))
      assert.ok(expected[1] > expected[0] && expected[0] > 0)
      return
    }
    const slotBuffSelections = createEmptyMultiSlotBuffSelection()
    for (const recipient of [0, 2, null, 0]) {
      chooseRecipient(slotBuffSelections.team, f.items[0].effect, f.teamSlots, 1, recipient)
      const ctx = buildOptimalEvalContext(input(f, 1, { slotBuffSelections }).contextInput)
      const expected = recipient === 0 ? [4950, 5235] : [1500, 1500]
      // 改选后的第一次试算也不应命中上个人选的缓存。
      assert.equal(evaluateAffixCounts(ctx, attackCounts(0)).grandTotal, expected[0])
      assert.deepEqual(assertAttackOrders(ctx), expected)
    }
  })
}

// 1 号独自出手，2 号只提供队伍异化系数。1 号的直伤可复用，异常伤害会随试算档位变化。
function teammateTrial(kind) {
  const f = fixture(kind, {
    agents: [testAgent('owner', { element: kind === 'turbulence' ? '风' : '火' }), testAgent('power', { element: '流明' })],
    panels: {
      owner: makePanel({ atk: 1500, mastery: 100, attributeAnomalyMult: 100, anomalyReleaseMult: 100, turbulenceBaseMult: 100, disorderBaseMult: 100 }),
      power: makePanel({ atk: 2000 }),
    },
    flow, enemyInput: undefined,
  })
  return buildOptimalEvalContext(input(f, 1, { slotBuffSelections: createEmptyMultiSlotBuffSelection() }).contextInput)
}

function assertGainOrders(ctx, gain, expected) {
  const counts = createEmptyAffixCounts()
  const trial = index => evaluateAffixCountsWithCacheInfo(ctx, counts, undefined, undefined, index ? [gain] : [])
  for (const i of [0, 1]) {
    clearAffixEvalCache()
    assert.equal(trial(i).value.grandTotal, expected[i])
  }
  for (const order of [[0, 1], [1, 0]]) {
    clearAffixEvalCache()
    for (const i of order) {
      assert.equal(trial(i).value.grandTotal, expected[i])
      assert.equal(trial(i).cacheHit, true)
    }
    assert.equal(evaluateAffixCountsForSweep(ctx, counts).grandTotal, expected[0])
  }
}

const mutationGain = extraGainFromLibraryEntry({
  id: 'mutation', target: 'gain:mutationCoeff', perRoll: 20, label: '异化系数', scope: 'general',
}, 1)
for (const kind of ['attributeAnomaly', 'anomalyRelease', 'turbulence', 'disorder', 'additionalDamage']) {
  check('B1 异化词条变化影响队友 ' + kind, () => {
    assertGainOrders(teammateTrial(kind), mutationGain, kind === 'additionalDamage' ? [91, 109] : [1363, 1636])
  })
}
for (const applySlot of [0, 'team']) {
  check('B1 手工卡片不污染其他候选与扫掠 ' + applySlot, () => {
    const gain = extraCard('manual', { value: 20 }, { applySlot, sourceSlot: 1 })
    assertGainOrders(teammateTrial('normal'), gain, [699, 839])
  })
}
check('B1 试算槽的异化词条不妨碍无关直伤复用', () => {
  const ctx = teammateTrial('normal')
  clearAffixEvalCache()
  const base = evaluateAffixCountsForSweep(ctx, createEmptyAffixCounts())
  const added = evaluateAffixCounts(ctx, createEmptyAffixCounts(), undefined, undefined, [mutationGain])
  assert.equal(base.grandTotal, 699)
  assert.equal(added.eventLines[0], base.eventLines[0])
})

check('B2 等级区不随编辑槽变化', () => {
  const f = fixture('attributeAnomaly')
  for (const level of [40, 60]) {
    const opts = { enemyInput: { ...f.context.enemyInput, level }, activeSlotPanels: { ...panels, other: makePanel() } }
    const totals = [1, 0, 2].map(slot => {
      const d = read(f, slot, opts)
      assert.equal(d.result.levelZoneAgentLevel, level)
      assert.equal(d.result.levelZone, Math.trunc((1 + (level - 1) / 59) * 10000) / 10000)
      const ctx = buildOptimalEvalContext(input(f, slot, opts).contextInput)
      assert.equal(evaluateAffixCounts(ctx, createEmptyAffixCounts()).grandTotal, d.total)
      return d.total
    })
    assert.ok(totals[0] > 0)
    assert.equal(new Set(totals).size, 1)
  }
})

check('B2 等级转模采用实际等级，旧转模面板不影响任一槽位', () => {
  for (const mode of ['ordinary', 'extra']) {
    const f = fixture('normal', {
      mode, prepared, sourceSlot: 1,
      effects: [createEmptyBuffEffect({
        id: 'level-source', kind: 'convert', stat: 'dmgBonus', enabledDefault: true, applyTarget: 'team',
        convert: { from: 'level', panelSource: 'external', ratioPercent: 100, initialBase: 0, cap: null },
      })],
    })
    for (const slot of [0, 1, 2]) {
      for (const power of [undefined, { level: 30 }]) {
        const opts = {
          enemyInput: { ...f.context.enemyInput, level: 40 },
          convertSlotPanels: { owner: { level: 20 }, power },
        }
        const runtime = createBuffCalculationRuntime(input(f, slot, opts))
        const expected = 1.4
        assert.equal(runtime.getHitNumbers(f.hits[0]).result.dmgMultiplier, expected)
        assert.equal(runtime.getHitDetail(f.hits[0]).evaluation.result.dmgMultiplier, expected)
        assert.equal(runtime.getGlobalPanelSources(0)[1].external.level, 40)
      }
    }
  }
})

check('B3 无关编辑槽缺面板不丢事件，必要角色仍须有面板', () => {
  for (const kind of ['normal', 'attributeAnomaly']) {
    const f = fixture(kind)
    const baseline = read(f, 0).total
    assert.ok(baseline > 0)
    assert.equal(read(f, 2)?.total, baseline)
    assert.equal(read(f, 2, { convertSlotPanels: { other: { atk: 1200 } } })?.total, baseline)
    assert.equal(read(f, 1, { activeSlotPanels: { power: panels.power } }), undefined)
    if (kind === 'attributeAnomaly') assert.equal(read(f, 0, { activeSlotPanels: { owner: panels.owner } }), undefined)
  }
})

check('B3 固定对比可在无关的空编辑槽下读取同一击', () => {
  const f = fixture('normal', { prepared })
  const result = calculateFixedDamageComparisonRow({
    context: input(f, 2).contextInput, skills: { [f.skill.id]: f.skill },
    panelSources: { owner: { active: 'imported', importedPanel: panels.owner } },
    flows: [{ id: 'a', name: 'A', slots: [{ prepared, flow }, { prepared: [], flow: [] }, { prepared: [], flow: [] }] }],
  }, 0, { id: 'row', rank: 0, wengineId: 'none', refine: 1, flowId: 'a' })
  assert.equal(result.detail(f.hits[0].id).evaluation.total, read(f, 0).total)
})

check('B4 通用乘区与实际弱伤一致，异常不扣弱伤', () => {
  const effects = [createEmptyBuffEffect({ id: 'penalty', stat: 'dmgPenalty', value: 40, enabledDefault: true })]
  for (const kind of ['normal', 'pierce', 'sharpen', 'attributeAnomaly']) {
    const original = read(fixture(kind), 0)
    const { result, perHit } = read(fixture(kind, { effects }), 0)
    const factor = kind === 'attributeAnomaly' ? 1 : 0.6
    assert.equal(perHit, Math.round(original.perHit * factor))
    assert.equal(result.generalMultiplier, original.result.generalMultiplier * factor)
    if (kind === 'normal') {
      assert.equal(perHit, 900)
      assert.equal(buildAlignedDirectFormulaGroup(result, String, String).terms[0].value, '600')
      assert.match(buildDirectDamageExpectedProcessItems(result, String, String)[0], /^600 × .* ≈ 900$/)
    }
  }
})
if (failures) process.exitCode = 1
