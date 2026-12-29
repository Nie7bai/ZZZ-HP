import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { createEmptyBuffEffect, packFromBlocks } from '../src/utils/buffEffect.ts'
import { createGameAffixLibraryEntries } from '../src/utils/gameAffixRules.ts'
import { computeExternalPanelFromTeamSlot } from '../src/utils/affixPanelCalc.ts'
import { createDefaultAffixDriveDiscMainStats, createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { createEmptyBuffStatModifiers, createEmptySelfTeamBuffs, createEmptyWengineAdvancedStats } from '../src/utils/calculatorUi.ts'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'

const prepared = [{ id: 'p', skillId: 'event-skill', skillSource: 'custom' }]
const move = { id: 'hit', ownerAgentId: 'owner', skillId: 'event-skill', skillSource: 'custom', count: 1, critMode: 'expected', staggerPhase: 'stagger' }
const f = eventFixture({ damageType: 'normal', prepared, flow: [move], effects: [],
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
  skills: { [f.skill.id]: f.skill },
}
const original = JSON.stringify(inputs)
const role = { slot: 0, id: 'owner', name: '示例角色', rank: 0, wengineId: weapon.id, refine: 3, profession: '强攻' }
const changes = []
const view = await mountCalculatorComponent('FixedDamageComparison', {
  open: true, session: 1, suspended: false, activeSlot: 0, activeFlow: 'a',
  roles: [role], wengines: [
    { ...weapon, rarity: 'S' },
    { id: 'beta', name: '测试乙', profession: '强攻', rarity: 'A', avatar_image: '/images/test-beta.webp' },
    { id: 'gamma', name: '测试丙', profession: '支援', rarity: 'B' },
  ], flows: inputs.flows.map(({ id, name }) => ({ id, name })),
  fingerprint: (flowIds) => JSON.stringify(flowIds),
  capture: (flowIds) => { changes.push([...flowIds]); return inputs },
  affixPreset: () => ({ constraintFlowId: 'a', attributeLimits: [{ eventId: move.id, key: 'atk', mode: 'min', threshold: 1 }], libraryName: '游戏默认', entries: [{ id: 'attack', group: '副词条', label: '固定攻击',
    target: 'panel:atkFlat', perRoll: 10, rollCost: 1, cap: 30 }], budget: 5 }),
})

async function select(index, value) {
  const select = view.all('.comparison-controls > label > select')[index]
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await view.settle()
}

async function calculateRefinements() {
  assert.ok(!view.one('.primary').disabled)
  view.one('.primary').click()
  await view.settle()
  for (let n = 0; n < 200 && view.all('.result-numbers').length !== 5; n++) {
    await new Promise(resolve => setTimeout(resolve, 10))
    await view.settle()
  }
  assert.equal(view.all('.result-numbers').length, 5, view.text())
}

async function run(flowId, count, bonus = 0) {
  await calculateRefinements()
  const expected = Array.from({ length: 5 }, (_, i) => {
    const slots = teamSlots.map((slot, index) => index === 0 ? { ...slot, wengineRefine: i + 1 } : slot)
    const { hits } = resolveFlow({ slots: makeSlots(count), teamSlots: slots, findSkill: () => f.skill })
    const formal = createBuffCalculationRuntime({ ...runtimeInput, externalPanelPolicy: 'configured',
      mainExternal: bonus ? { ...f.panels.owner, atk: f.panels.owner.atk + bonus } : null, sourceExtraGains: [], contextInput: { ...context, teamSlots: slots, hits },
    })
    return formal.getHitNumbers(hits[0]).total
  })
  assert.ok(expected.every((total, i) => !i || total > expected[i - 1]))
  assert.deepEqual(changes.at(-1), [flowId])
  const flowName = inputs.flows.find(flow => flow.id === flowId).name
  assert.deepEqual(view.all('.result-head > span:first-of-type').map(node => node.textContent), Array(5).fill(flowName))
  assert.deepEqual(view.all('.result-head strong').map(node => node.textContent), ['精 1', '精 2', '精 3', '精 4', '精 5'])
  assert.equal(view.all('.result-head')[0].textContent.includes('基准'), true)
  assert.deepEqual(view.all('.result-numbers strong').map(node => node.textContent),
    expected.map(total => Math.round(total).toLocaleString('zh-CN')),
    'each row, including equipped refine 3, matches the independent configured-panel result')
  const expectedDelta = '+' + ((expected[4] - expected[0]) / expected[0] * 100).toFixed(2) + '%'
  assert.ok(view.all('.result-numbers')[4].textContent.includes(expectedDelta))
}

async function checkFlowChange(flowId, count) {
  const status = () => view.one('.comparison-actions [role="status"]')
  const scopeLabel = () => view.one('[aria-label="报告查看范围"] > span').textContent
  const results = () => view.all('.result-card').map(card => card.textContent)
  const previous = results()
  const captures = changes.length
  assert.equal(previous.length, 5)
  assert.equal(scopeLabel(), '查看范围')
  assert.equal(view.one('[role="status"].notice'), null)

  await select(2, flowId)
  assert.equal(status().textContent.trim(), '条件已改变 · 请重新计算')
  assert.ok(status().classList.contains('notice'))
  assert.equal(scopeLabel(), view.state.arcade ? '上次结果' : '查看范围')
  assert.equal(view.one('.primary').textContent.trim(), '重新计算')
  assert.equal(changes.length, captures, '切换流程不应自动重算')
  assert.deepEqual(results(), previous, '重算前保留上次的流程名、五档伤害和基准差值')

  await run(flowId, count)
  assert.equal(changes.length, captures + 1)
  assert.equal(scopeLabel(), '查看范围')
  assert.equal(view.one('[role="status"].notice'), null)
  if (view.state.arcade) assert.equal(status().textContent.trim(), '本次试算已完成 5 / 5 项')
  else assert.equal(status(), null)
}

async function checkReportScope() {
  const partner = { ...role, slot: 1, id: teamSlots[1].agentId, name: '未出手的队友', wengineId: 'none' }
  const solo = structuredClone(inputs)
  solo.context.teamSlots[1].agentId = ''
  const { capture, fingerprint } = view.state
  const withPartner = { roles: [role, partner], capture, fingerprint }
  const withoutPartner = {
    roles: [role], fingerprint: ids => 'solo:' + fingerprint(ids),
    capture: ids => { changes.push([...ids]); return solo },
  }
  const buttons = () => view.all('[aria-label="报告查看范围"] button[aria-pressed]')
  const selected = () => buttons().filter(button => button.getAttribute('aria-pressed') === 'true').map(button => button.textContent)
  async function toggle(name) {
    buttons().find(button => button.textContent === name).click()
    await view.settle()
  }

  await view.setProps(withPartner)
  await run('b', 2)
  await toggle(partner.name)
  await calculateRefinements()
  assert.deepEqual(selected(), [partner.name], '在队但没有出手的槽位仍可单独查看')
  const totals = () => view.all('.result-numbers strong').map(node => node.textContent)
  assert.deepEqual(totals(), Array(5).fill('0'))
  const captures = changes.length
  await view.setProps(withoutPartner)
  assert.equal(changes.length, captures)
  assert.match(view.text(), /条件已改变/)
  assert.deepEqual(selected(), [partner.name], '过期报告保留原队员和查看范围')
  assert.deepEqual(totals(), Array(5).fill('0'))
  await run('b', 2)
  assert.deepEqual(selected(), ['全队'], '唯一选中的槽位离队，重算后恢复全队')
  assert.deepEqual(buttons().map(button => button.textContent), ['全队', role.name])

  await view.setProps(withPartner)
  await run('b', 2)
  assert.deepEqual(selected(), ['全队'], '队友回归不恢复旧筛选')
  await toggle(role.name)
  await toggle(partner.name)
  await view.setProps(withoutPartner)
  assert.deepEqual(selected(), [role.name, partner.name])
  await run('b', 2)
  assert.deepEqual(selected(), [role.name], '只保留仍在新报告里的槽位')
  await toggle(role.name)
  assert.deepEqual(selected(), ['全队'], '取消剩余选择后没有隐藏的筛选项')
  await view.setProps({ roles: [role], capture, fingerprint })
  await run('b', 2)
  console.log('PASS 报告重算时保留有效查看范围，移除离队槽位，原报告不变')
}

try {
  assert.equal(view.all('.rank-selector input').length, 7)
  view.one('.comparison-affix-options input').click()
  await view.settle()
  await select(1, 'refine')
  assert.match(view.text(), /音擎提升/)
  assert.match(view.text(), /基准：精 1/)
  assert.ok(view.one('.comparison-affix-options input').checked)
  const start = view.one('.comparison-affix-options select')
  assert.equal(start.options.length, 3)
  assert.equal(start.value, 'reallocate')
  const budget = view.one('.comparison-affix-options input[type="number"]')
  async function changeMode(value) {
    start.value = value
    start.dispatchEvent(new Event('change', { bubbles: true }))
    await view.settle()
  }
  async function editBudget(value) {
    budget.value = String(value)
    budget.dispatchEvent(new Event('input', { bubbles: true }))
    await view.settle()
  }
  assert.equal(budget.value, '')
  assert.ok(view.one('.primary').disabled)
  assert.match(view.text(), /请填写总词条预算/)
  await changeMode('append')
  assert.equal(budget.value, '1')
  assert.match(view.text(), /新增有效词条数/)
  await editBudget(0)
  assert.ok(view.one('.primary').disabled)
  await editBudget(5)
  await changeMode('rebuild')
  assert.equal(budget.value, '')
  assert.ok(view.one('.primary').disabled)
  await editBudget(28)
  await editBudget('')
  assert.ok(view.one('.primary').disabled)
  await editBudget(28)
  await changeMode('reallocate')
  assert.equal(budget.value, '28')
  await changeMode('append')
  assert.equal(budget.value, '5')
  assert.match(view.text(), /全队总伤害/)
  await select(1, 'rank')
  const other = view.all('.comparison-row select')[1]
  other.value = 'b'
  other.dispatchEvent(new Event('change', { bubbles: true }))
  await view.settle()
  view.one('.primary').click()
  for (let i = 0; i < 200 && view.all('.result-numbers').length !== 6; i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
    await view.settle()
  }
  assert.match(view.all('.result-card')[1].textContent, /约束来源不可用/)
  assert.equal(view.all('.result-numbers').length, 6, view.text())
  await select(1, 'refine')
  assert.equal(view.one('.comparison-affix-options select').value, 'append')
  await run('a', 1, 50)
  assert.match(view.one('.budget-summary').textContent, /新增预算 5 条 · 实际追加 5 条/)
  await changeMode('rebuild')
  assert.equal(budget.value, '28')
  assert.match(view.one('.budget-summary').textContent, /新增预算 5 条/)
  await changeMode('append')
  view.one('.comparison-affix-options input').click()
  await view.settle()
  assert.equal(view.all('select').length, 3, 'one common flow, no per-row flow or baseline selector')
  await run('a', 1)
  await checkFlowChange('b', 2)
  await checkReportScope()
  await view.setProps({ arcade: true })
  await checkFlowChange('a', 1)
  // 1E 重算完成后自动显示报告，回到配置再继续测试经典版选择器的焦点恢复。
  assert.equal(view.one('.arc-trial-switch').textContent.trim(), '调整配置')
  view.one('.arc-trial-switch').click()
  await view.settle()
  await view.setProps({ arcade: false })
  assert.equal(view.one('.config-toggle').getAttribute('aria-expanded'), 'true')
  console.log('PASS 经典版和 1E 切换流程时保留上次结果，重新计算后更新五档伤害并清除提示')
  assert.equal(JSON.stringify(inputs), original)
  await view.setProps({ roles: [{ ...role, wengineId: 'none' }] })
  assert.ok(view.one('.primary').disabled)
  assert.match(view.text(), /装备可用音擎/)
  await view.setProps({ roles: [role] })
  await select(1, 'wengine')
  assert.match(view.text(), /添加音擎/)
  assert.equal(view.all('.comparison-row').length, 1)
  const dialog = () => document.querySelector('[role="dialog"][aria-label="添加音擎"]')
  const cell = name => [...dialog().querySelectorAll('.item-cell')].find(node => node.querySelector('.item-name').textContent === name)
  const chip = name => [...dialog().querySelectorAll('.chip')].find(node => node.textContent.trim() === name)
  const pickerClick = async node => { node.click(); await view.settle() }
  const search = async value => {
    const input = dialog().querySelector('input[type="search"]')
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await view.settle()
  }
  await pickerClick(view.one('.picker-compact'))
  assert.equal(document.activeElement, dialog().querySelector('input[type="search"]'))
  assert.equal(chip('强攻').getAttribute('aria-pressed'), 'true')
  assert.equal(cell('示例音擎').disabled, true)
  assert.equal(cell('测试丙'), undefined)
  assert.ok(cell('测试乙').querySelector('img'), 'catalog avatar appears on the card')
  await pickerClick(chip('A'))
  await pickerClick(cell('测试乙'))
  assert.equal(cell('测试乙').getAttribute('aria-pressed'), 'true')
  await pickerClick(chip('A'))
  await pickerClick(chip('支援'))
  await search('测试丙')
  await pickerClick(cell('测试丙'))
  assert.equal(view.all('.comparison-row').length, 1, 'draft selections do not directly mutate comparison rows')
  assert.match(dialog().querySelector('footer').textContent, /已选 2 项/)
  await pickerClick(dialog().querySelector('.picker-confirm'))
  assert.equal(dialog(), null)
  assert.equal(document.activeElement, view.one('.picker-compact'))
  assert.deepEqual(view.all('.comparison-row strong').map(node => node.textContent), ['示例音擎 · 3 精', '测试乙 · 1 精', '测试丙 · 1 精'])

  await pickerClick(view.one('.picker-compact'))
  assert.equal(cell('测试乙').disabled, true)
  assert.equal(dialog().querySelector('.picker-confirm').disabled, true)
  await pickerClick(cell('无音擎'))
  dialog().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await view.settle()
  assert.equal(dialog(), null)
  assert.equal(view.all('.comparison-row').length, 3, 'cancel does not add the pending candidate')
  await pickerClick(view.one('.picker-compact'))
  assert.equal(cell('无音擎').getAttribute('aria-pressed'), 'false')
  await pickerClick(cell('无音擎'))
  await pickerClick(dialog().querySelector('.picker-confirm'))
  assert.equal(view.all('.comparison-row strong').at(-1).textContent, '无音擎')
  const singleEvents = []
  const single = await mountCalculatorComponent('EquipPickerModal', {
    open: true, title: '原单选选择器', items: [{ id: 's', name: '单选项目' }],
    onSelect: id => singleEvents.push(id), 'onUpdate:open': open => singleEvents.push(open),
  })
  try {
    const singleDialog = document.querySelector('[aria-label="原单选选择器"]')
    assert.equal(singleDialog.querySelector('footer'), null)
    await pickerClick(singleDialog.querySelector('.item-cell'))
    assert.deepEqual(singleEvents, ['s', false], 'existing single-select pickers still select and close in one click')
  } finally {
    single.unmount()
  }
  console.log('PASS weapon picker: avatar cards, filters, cross-filter multi-select, duplicates, cancel, non-equipped candidate, and original single-select')

  await select(1, 'rank')
  assert.equal(view.all('.rank-selector input').length, 7)
  console.log('PASS real comparison component: fixed weapon and flow, all 5 refinements vs refine 1, numeric parity, safe mode switches')

  // 只给没出手的队友追加自身攻击，流程临时面板不应改变音擎精炼提升。
  const partner = { ...role, slot: 1, id: teamSlots[1].agentId }
  const support = structuredClone(weapon)
  for (const pack of support.refinementBuffs) for (const effect of pack.effects) effect.applyTarget = 'team'
  const supportInput = structuredClone(inputs)
  supportInput.context.wengines = [support]
  supportInput.context.teamSlots[0].wengineId = 'none'
  Object.assign(supportInput.context.teamSlots[1], { rank: 0, wengineId: support.id, wengineRefine: 3 })
  supportInput.panelSources[partner.id] = { active: 'imported', importedPanel: f.panels[partner.id] }
  supportInput.flows[0].panelOverride.mainExternal.atk = 2000
  const refineTest = await mountCalculatorComponent('FixedDamageComparison', {
    open: true, session: 1, suspended: false, activeSlot: 0, activeFlow: 'a',
    roles: [{ ...role, wengineId: 'none' }, partner], wengines: [support], flows: [{ id: 'a', name: '原版' }],
    fingerprint: () => 'refine', capture: () => supportInput,
    affixPreset: () => ({ entries: [{ id: 'attack', group: '副词条', label: '固定攻击',
      target: 'panel:atkFlat', perRoll: 19, rollCost: 1, cap: 0, enabledByDefault: true }],
      rollLimits: [{ entryId: 'attack', mode: 'fixed', count: 1 }], budget: 1, libraryName: '测试' }),
  })
  try {
    async function setOption(control, value) {
      control.value = value
      control.dispatchEvent(new Event('change', { bubbles: true }))
      await refineTest.settle()
    }
    await setOption(refineTest.all('.comparison-controls > label > select')[0], '1')
    await setOption(refineTest.all('.comparison-controls > label > select')[1], 'refine')
    refineTest.one('.comparison-affix-options input').click()
    await refineTest.settle()
    await setOption(refineTest.one('.comparison-affix-options select'), 'append')
    refineTest.one('.primary').click()
    for (let i = 0; i < 200 && refineTest.all('.result-numbers').length !== 5; i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
      await refineTest.settle()
    }
    const totals = refineTest.all('.result-numbers strong').map(n => Number(n.textContent.replaceAll(',', '')))
    assert.deepEqual(totals, [941, 960, 978, 997, 1016])
    assert.match(refineTest.text(), /7\.97%/)
  } finally { refineTest.unmount() }

  const equipped = structuredClone(inputs)
  const ctx = equipped.context
  ctx.driveDiscs = ['A', 'B'].map(id => ({
    id, name: id, twoPieceMods: createEmptyBuffStatModifiers(), twoPieceEffects: [], fourPieceBuffs: { effects: [] },
  }))
  const slot = ctx.teamSlots[0]
  Object.assign(slot, { fourPieceDriveDiscId: 'A', twoPieceDriveDiscId: 'B' })
  const source = { active: 'affixDerived', affixCounts: createEmptyAffixCounts(),
    affixDriveDiscMainStats: createDefaultAffixDriveDiscMainStats() }
  source.affixDerivedPanel = computeExternalPanelFromTeamSlot({ ...ctx, slot, overrideAffix: source })
  equipped.panelSources.owner = source
  ctx.activeSlotPanels = { ...ctx.activeSlotPanels, owner: source.affixDerivedPanel }
  const entries = createGameAffixLibraryEntries()
  const trial = await mountCalculatorComponent('FixedDamageComparison', {
    open: true, session: 1, suspended: false, activeSlot: 0, activeFlow: 'a',
    roles: [role], wengines: [weapon], flows: [{ id: 'a', name: '原版' }],
    fingerprint: () => 'fixed', capture: () => equipped,
    affixPreset: () => ({ libraryName: '游戏默认', entries, budget: 1, extraCost: 2, searchPreset: 'fast' }),
  })
  try {
    // 0/1 影技能与增益相同，当前档位也不能单独使用 9999 攻击的候选面板。
    assert.equal(equipped.flows[0].panelOverride.mainExternal.atk, 9999)
    const rankBoxes = trial.all('.rank-selector input')
    for (const [rank, box] of rankBoxes.entries()) if (box.checked !== (rank <= 1)) box.click()
    await trial.settle()
    trial.one('.primary').click()
    for (let i = 0; i < 200 && trial.all('.result-numbers').length < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
      await trial.settle()
    }
    const totals = trial.all('.result-numbers strong').map(node => node.textContent)
    assert.equal(totals.length, 2)
    assert.equal(totals[0], totals[1], '固定配装不能只给原档位使用候选面板')
    if (trial.state.arcade) {
      trial.one('.arc-trial-switch').click()
      await trial.settle()
    }
    for (const box of trial.all('.rank-selector input').slice(1)) if (box.checked) box.click()
    trial.one('.comparison-affix-options input').click()
    await trial.settle()
    async function calculate() {
      trial.one('.primary').click()
      await trial.settle()
      for (let i = 0; i < 300 && !trial.all('.primary').length; i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
        await trial.settle()
      }
      return trial.one('.result-card').textContent
    }
    const total = trial.one('.comparison-affix-options input[type="number"]')
    assert.equal(total.value, '')
    total.value = '1'
    total.dispatchEvent(new Event('input', { bubbles: true }))
    await trial.settle()
    assert.match(await calculate(), /总预算 1 条，主副属性冲突需占用 6 条/)
    total.value = '6'
    total.dispatchEvent(new Event('input', { bubbles: true }))
    await trial.settle()
    assert.match(await calculate(), /总预算 6 条 · 冲突占用 6 条 · 实际分配副词条 0 条/)
    const mode = trial.one('.comparison-affix-options select')
    mode.value = 'rebuild'
    mode.dispatchEvent(new Event('change', { bubbles: true }))
    await trial.settle()
    const summary = await calculate()
    const match = summary.match(/总预算 6 条 · 冲突占用 (\d+) 条 · 实际分配副词条 (\d+) 条/)
    assert.ok(match, summary)
    assert.equal(Number(match[1]) + Number(match[2]), 6)
    assert.equal(Number(match[1]) % 2, 0)
    console.log('PASS comparison budget, configurable conflict cost, zero substats and rebuild accounting')
  } finally {
    trial.unmount()
  }
} finally {
  view.unmount()
  await disposeStatsDomHarness()
}
