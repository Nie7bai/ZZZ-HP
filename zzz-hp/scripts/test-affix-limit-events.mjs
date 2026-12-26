import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { fixedEffect } from './_effectPipelineHarness.mjs'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { inventoryStorage } from '../src/utils/discInventory.ts'
import { checkResolvedFlow, resolveFlow } from '../src/utils/resolvedHit.ts'
import { normalizeFlowVariantArchive, activeFlowVariant } from '../src/utils/skillFlowVariants.ts'
import { createBuffCalculationRuntime, evaluateFlowHitMaps } from '../src/utils/skillFlowCalculation.ts'
import { calculateFixedDamageComparisonRow } from '../src/utils/fixedDamageComparison.ts'
import { optimizeDamageComparisonRow } from '../src/utils/damageComparisonOptimization.ts'

globalThis.indexedDB = new IDBFactory()
globalThis.history = window.history
globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} }
const pinia = createPinia()
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
await router.push('/')

const f = eventFixture({ damageType: 'normal', effects: [fixedEffect('fixed', 'atk', 500)],
  skillDefinition: { multiplierMode: 'fixed', baseMult: 100, name: '普攻' } })
const skills = {
  [f.skill.id]: f.skill,
  zero: { ...f.skill, id: 'zero', name: '零伤', baseMult: 0 },
  other: { ...f.skill, id: 'other', name: '队友', agentId: 'power' },
}
const driveDiscs = [{ id: 'set', name: '套装', twoPieceMods: createEmptyBuffStatModifiers(), twoPieceEffects: [] }]
const slotPanels = { owner: { active: 'affixDerived', affixDerivedPanel: f.panels.owner },
  power: { active: 'imported', importedPanel: f.panels.power } }
function resolveVariant({ id, name, slots }) {
  const options = { teamSlots: f.teamSlots, slots, findSkill: id => skills[id] }
  const resolved = resolveFlow(options)
  const problem = checkResolvedFlow(options, resolved)
  return { id, name, slots, hits: resolved.hits, resolve: () => ({ hits: problem ? [] : resolved.hits, problem }) }
}
function flow(flowId, counts) {
  const prepared = skillId => ({ id: skillId, skillId, skillSource: 'custom' })
  const row = (id, index, preparedId = f.skill.id) => ({
    id, preparedId, ownerAgentId: skills[preparedId].agentId, count: counts[index], staggerPhase: 'normal',
    // 只有甲的第二行享受 +500 攻击，可识别错用相邻行、局外面板或另一套流程的同号行。
    buffOverrides: flowId === '甲' && index === 1 ? undefined : f.hits[0].buffOverride,
  })
  const slots = [
    { prepared: [prepared(f.skill.id), prepared('zero')], flow: [row('r0', 0), row('r1', 1), row('r2', 2, 'zero')] },
    { prepared: [prepared('other')], flow: [row('partner', 3, 'other')] },
  ]
  return resolveVariant({ id: flowId, name: flowId, slots })
}
const mixed = flow('甲', [1, 0, 1, 1])
const positive = flow('甲', [1, 1, 1, 1])
const second = flow('乙', [1, 2, 1, 1])
const empty = flow('乙', [0, 0, 0, 0])
const runtimeInput = hits => eventRuntimeInput(f, { contextInput: { hits, driveDiscs } })
function current(flow, flowGeneration) {
  return {
    hits: flow.hits, flowGeneration,
    optimizerFlows: [{ ...flow, current: true }, { ...(flow.id === '甲' ? second : mixed), current: false }],
    inventoryBridge: { token: flow.id, source: () => ({ input: runtimeInput(flow.hits), sync() {} }) },
  }
}

let view
async function click(selector, text = '') {
  const el = view.all(selector).find(el => el.textContent.includes(text))
  assert.ok(el && !el.disabled, selector + ' ' + text)
  el.click()
  await view.settle()
}
async function edit(selector, value, event = 'change') {
  const el = view.one(selector)
  assert.ok(el && !el.disabled, selector)
  el.value = value
  assert.equal(el.value, value)
  el.dispatchEvent(new window.Event(event, { bubbles: true }))
  await view.settle()
}
async function solve() {
  await click('.solve-primary')
  const end = Date.now() + 10000
  while (!view.one('.solve-primary') && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(view.one('.solve-primary'), view.text().slice(-250))
}

try {
  const input = runtimeInput(mixed.hits)
  const comparison = { context: input.contextInput, panelSources: slotPanels, skills, flows: [mixed, second] }
  const row = { id: 'test', flowId: mixed.id, rank: 0, wengineId: 'none', refine: 1 }
  const fixed = calculateFixedDamageComparisonRow(comparison, 0, row)
  const { map } = evaluateFlowHitMaps(createBuffCalculationRuntime(input), mixed.hits)
  assert.deepEqual(Object.keys(map), ['r0', 'r2', 'partner'])
  assert.equal(map.r2, 0)
  assert.deepEqual(fixed.analysis.lines.map(line => [line.hit.id, line.total]), Object.entries(map))
  const optimize = (eventId, flowId = mixed.id) => optimizeDamageComparisonRow(comparison, 0, { ...row, flowId }, {
    constraintFlowId: mixed.id, startFrom: 'append', budget: 1,
    entries: [{ id: 'attack', group: '副词条', target: 'panel:atkFlat', perRoll: 20, cap: 1, rollCost: 1 }],
    attributeLimits: [{ key: 'atk', mode: 'min', threshold: 1, eventId }],
  }, { signal: new AbortController().signal })
  for (const eventId of ['r1', 'partner']) await assert.rejects(optimize(eventId), /约束来源不可用/)
  await assert.rejects(optimize('r2', second.id), /约束来源不可用/)
  const zero = (await optimize('r2')).allocation.comparison.rows[0]
  assert.deepEqual([zero.before, zero.after], [1000, 1020])
  const archive = JSON.stringify({ activeId: mixed.id, variants: [mixed, second].map(({ id, name, slots }) =>
    ({ id, name, kind: 'editable', slots })) })
  const reopened = resolveVariant(activeFlowVariant(normalizeFlowVariantArchive(JSON.parse(archive))))
  assert.equal(reopened.hits[1].count, 0)

  const mains = ['hpFlat', 'atkFlat', 'defFlat', 'critDmg', 'penRate', 'energyRegen']
  await inventoryStorage().save(0, mains.map((main, index) => ({
    locked: false, piece: { id: main, slot: index + 1, rank: 'B', level: 0, setId: 'set', main,
      mainValue: index === 1 ? 28 : 1, subs: [{ key: 'pen', upgrades: 0 }] },
  })))
  const observations = {}
  for (const target of ['理论求解', '库存求解']) {
    const inventory = target === '库存求解'
    view = await mountCalculatorComponent('OptimalAffixAllocSection', {
      agents: f.agents, teamSlots: f.teamSlots, wengines: [], driveDiscs, bangboos: [],
      selectedBangbooId: 'none', bangbooRefine: 1, activeSlotPanels: f.panels, slotPanels,
      extraGains: f.extraGains, enemyInput: f.context.enemyInput, editedSlotIndex: 0, staggerPhase: 'normal',
      damageKind: 'direct', active: true, environmentBuffs: [], ...current(mixed, 0),
    }, app => { app.use(pinia); app.use(router) })
    await click('.analysis-tabs button', '最优求解')
    if (inventory) await click('.solver-switch button', target)
    else await edit('.alloc-fields input[type=number]', '1')
    await click('.theory-loadout summary')
    await click('.theory-loadout input[type=checkbox]')
    const editor = inventory ? '.inventory .member' : '.attribute-limits'
    await click(editor + ' summary')
    await click(editor + ' button', '添加限制')
    const scope = '[aria-label="比较范围"]'
    const options = () => [...view.one(scope).options].map(option => [option.value, option.text])
    const candidates = options()
    await view.setProps(current(positive, 0))
    await edit(scope, 'r1')
    await edit('[aria-label="属性"]', 'atk')
    await edit('[aria-label="属性限值"]', '1', 'input')
    await view.setProps(current(mixed, 0))
    assert.equal(view.one(scope).value, 'r1')
    assert.equal(view.one('[aria-label="属性限值"]').value, '1')
    const selected = view.one(scope).selectedOptions[0]
    const stale = {
      candidates, label: selected.text, unavailable: selected.disabled,
      disabled: view.one('.solve-primary').disabled,
      prompt: view.all('[role=status]').some(el => el.textContent.includes('重选')),
    }
    if (!stale.disabled) {
      await solve()
      stale.submitted = view.one('.err')?.textContent ?? view.text().match(/实算 \d+ 套.{0,80}/)?.[0]
    }
    observations[target] = stale
    await view.setProps(current(positive, 0))
    assert.equal(view.one(scope).value, 'r1')
    assert.match(view.one(scope).selectedOptions[0].text, /第 2 次/)
    await solve()
    assert.ok(view.one('.overview'), view.text().slice(-300))
    assert.deepEqual(view.all('.flow-scores tbody tr').map(row => row.cells[0].textContent), ['甲', '乙'])
    assert.match(view.text(), inventory ? /第 2 次 · 普攻 · 攻击力 2528 ≥ 1 ✓/ : /第 2 次 · 普攻 攻击力 1500 → \d+（达标）/)
    await view.setProps(current(second, 1))
    assert.equal(view.one(scope), null, '切换流程不能复用同号出招的临时限制')
    await view.setProps(current(empty, 1))
    observations[target].emptyBlocked = view.one('.solve-primary').disabled && /没有可计算事件|没有正次数出招/.test(view.text())
    await view.setProps(current(mixed, 2))
    await click(editor + ' button', '添加限制')
    await edit(scope, 'r0')
    await view.setProps(current(reopened, 3))
    assert.equal(view.one(scope), null, '同流程重开时清空本页临时限制')
    await click(editor + ' button', '添加限制')
    assert.deepEqual(options(), candidates)
    view.unmount()
    view = undefined
  }
  const expected = {
    candidates: [['', '局外面板'], ['r0', '第 1 次 · 普攻'], ['r2', '第 3 次 · 零伤']],
    label: '事件已失效，请重选', unavailable: true, disabled: true, prompt: true, emptyBlocked: true,
  }
  assert.deepEqual(observations, { 理论求解: expected, 库存求解: expected })
  console.log('PASS 经典版两类求解的事件属性限制、失效提示、同号流程与正次数零伤')
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
