import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { createEmptyBuffEffect, packFromBlocks } from '../src/utils/buffEffect.ts'
import { createEmptySelfTeamBuffs, createEmptyWengineAdvancedStats } from '../src/utils/calculatorUi.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'

const prepared = [{ id: 'p', skillId: 'event-skill', skillSource: 'custom' }]
const move = { id: 'hit', ownerAgentId: 'owner', preparedId: 'p', count: 1, critMode: 'expected', staggerPhase: 'stagger' }
const f = eventFixture({ damageType: 'direct', prepared, flow: [move], effects: [],
  skillDefinition: { multiplierMode: 'fixed', baseMult: 100 },
})
const weapon = {
  id: 'alpha', name: '示例音擎', profession: '强攻', baseAtk: 500,
  advancedStats: createEmptyWengineAdvancedStats(), fixedBuffs: createEmptySelfTeamBuffs(),
  refinementBuffs: Array.from({ length: 5 }, (_, i) => packFromBlocks([{
    id: 'refine', name: '精炼攻击', effects: [
      createEmptyBuffEffect({ id: 'refine-atk', applyTarget: 'self', stat: 'atk', value: 10 + i * 20, enabledDefault: true }),
    ],
  }])),
}
const teamSlots = f.teamSlots.map((slot, i) => i === 0
  ? { ...slot, rank: 0, wengineId: weapon.id, wengineRefine: 3 } : slot)
const runtimeInput = eventRuntimeInput(f, { contextInput: { teamSlots, wengines: [weapon] } })
const { hits: _sourceHits, ...context } = runtimeInput.contextInput
const makeSlots = count => [{ prepared, flow: [{ ...move, count }] }, { prepared: [], flow: [] }]
const cachedPanel = { ...f.panels.owner, atk: 9999 }
const inputs = {
  context,
  flows: [
    { id: 'a', name: '原版', slots: makeSlots(1), panelOverride: { mainExternal: cachedPanel, sourceExtraGains: [] } },
    { id: 'b', name: '试验版', slots: makeSlots(2) },
  ],
  panelSources: { owner: { active: 'imported', importedPanel: f.panels.owner } },
  skills: { [f.skill.id]: f.skill }, skillGroups: {},
}
const original = JSON.stringify(inputs)
const role = { slot: 0, id: 'owner', name: '示例角色', rank: 0, wengineId: weapon.id, refine: 3 }
const changes = []
const view = await mountCalculatorComponent('FixedDamageComparison', {
  open: true, session: 1, suspended: false, activeSlot: 0, activeFlow: 'a',
  roles: [role], wengines: [weapon], flows: inputs.flows.map(({ id, name }) => ({ id, name })),
  fingerprint: (flowIds) => JSON.stringify(flowIds),
  capture: (flowIds) => { changes.push([...flowIds]); return inputs },
  affixPreset: () => ({ rules: 'ordinary', entries: [], budget: 5 }),
})

async function select(index, value) {
  const select = view.all('.comparison-controls > label > select')[index]
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await view.settle()
}

async function run(flowId, count) {
  assert.ok(!view.one('.primary').disabled)
  view.one('.primary').click()
  await view.settle()
  for (let n = 0; n < 200 && view.all('.result-numbers').length !== 5; n++) {
    await new Promise(resolve => setTimeout(resolve, 10))
    await view.settle()
  }
  const expected = Array.from({ length: 5 }, (_, i) => {
    const slots = teamSlots.map((slot, index) => index === 0 ? { ...slot, wengineRefine: i + 1 } : slot)
    const { hits } = resolveFlow({ slots: makeSlots(count), teamSlots: slots, findSkill: () => f.skill })
    const formal = createBuffCalculationRuntime({ ...runtimeInput, externalPanelPolicy: 'configured',
      mainExternal: null, sourceExtraGains: [], contextInput: { ...context, teamSlots: slots, hits },
    })
    return formal.getHitNumbers(hits[0]).total
  })
  assert.ok(expected.every((total, i) => !i || total > expected[i - 1]))
  assert.deepEqual(changes.at(-1), [flowId])
  assert.deepEqual(view.all('.result-head strong').map(node => node.textContent), ['精 1', '精 2', '精 3', '精 4', '精 5'])
  assert.equal(view.all('.result-head')[0].textContent.includes('基准'), true)
  assert.deepEqual(view.all('.result-numbers strong').map(node => node.textContent),
    expected.map(total => Math.round(total).toLocaleString('zh-CN')),
    'each row, including equipped refine 3, matches the independent configured-panel result')
  const expectedDelta = '+' + ((expected[4] - expected[0]) / expected[0] * 100).toFixed(2) + '%'
  assert.ok(view.all('.result-numbers')[4].textContent.includes(expectedDelta))
}

try {
  assert.equal(view.all('.rank-selector input').length, 7)
  view.one('.comparison-affix-options input').click()
  await view.settle()
  await select(1, 'refine')
  assert.match(view.text(), /音擎提升/)
  assert.match(view.text(), /基准：精 1/)
  assert.equal(view.one('.comparison-affix-options'), null, 'no independently optimized loadout contaminates precision comparison')
  assert.equal(view.all('select').length, 3, 'one common flow, no per-row flow or baseline selector')
  await run('a', 1)
  await select(2, 'b')
  assert.match(view.text(), /已过期/)
  await run('b', 2)
  assert.equal(JSON.stringify(inputs), original)
  await view.setProps({ roles: [{ ...role, wengineId: 'none' }] })
  assert.ok(view.one('.primary').disabled)
  assert.match(view.text(), /装备可用音擎/)
  await view.setProps({ roles: [role] })
  await select(1, 'wengine')
  assert.match(view.text(), /添加音擎/)
  assert.equal(view.all('.comparison-row').length, 1)
  await select(1, 'rank')
  assert.equal(view.all('.rank-selector input').length, 7)
  console.log('PASS real comparison component: fixed weapon and flow, all 5 refinements vs refine 1, numeric parity, safe mode switches')
} finally {
  view.unmount()
  await disposeStatsDomHarness()
}
