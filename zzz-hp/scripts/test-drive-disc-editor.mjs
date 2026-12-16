import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
const { testAgent, testSlot } = await import('./_effectPipelineHarness.mjs')
const { createPinia } = await import('pinia')
const { createEmptyAffixCounts } = await import('../src/types/calculatorPanel.ts')
const agent = testAgent('owner')
const piece = {
  id: 'p',
  slot: 2,
  setId: 'a',
  main: 'atkFlat',
  rank: 'B',
  level: 0,
  mainValue: 28,
  subs: [{ key: 'pen', upgrades: 0 }],
}
const slot = { ...testSlot('owner'), discBuild: { individual: true, pieces: [piece], extraPairs: [] } }
const payload = []
let view
const previousDocument = globalThis.Document
try {
  globalThis.Document = window.Document
  view = await mountCalculatorComponent(
    'UnifiedPresetPicker',
    {
      agents: [agent],
      wengines: [],
      driveDiscs: [{ id: 'a', name: '套装A' }],
      teamSlots: [slot],
      activeSlot: 0,
      open: false,
      slotPanels: { owner: { active: 'affixDerived', affixCounts: createEmptyAffixCounts() } },
      onConfirm: (data) => payload.push(data),
    },
    createPinia(),
  )
  const click = async (selector, index = 0) => {
    const el = document.querySelectorAll(selector)[index]
    assert.ok(el, selector)
    el.click()
    await view.settle()
  }
  await view.setProps({ open: true })
  await click('.tab-btn', 3)
  assert.equal(document.querySelectorAll('.disc-editor article').length, 1)
  await click('.disc-editor button', 0)
  assert.equal(document.querySelectorAll('.disc-editor article').length, 0)
  await click('.disc-editor button', 1)
  assert.equal(document.querySelectorAll('.disc-editor article').length, 1)
  await click('.disc-editor article button', 0)
  assert.ok(document.querySelector('.confirm-btn').disabled)
  assert.equal(slot.discBuild.pieces[0].id, 'p')
  await click('.disc-editor article button', 1)
  await click('.confirm-btn')
  assert.deepEqual(payload[0].discBuild.pieces, [])
  assert.equal(payload[0].externalPanel.atk, agent.basePanel.atk)
  assert.equal(slot.discBuild.pieces.length, 1)
  await view.setProps({ open: false })
  await view.setProps({ open: true })
  await click('.tab-btn', 3)
  const change = async (selector, value, event = 'change') => {
    const el = document.querySelector(selector)
    assert.ok(el, selector)
    el.value = value
    el.dispatchEvent(new Event(event, { bubbles: true }))
    await view.settle()
  }
  await click('.disc-editor article button', 0)
  await change('[aria-label="套装"]', 'a')
  await change('[aria-label="品质"]', 'B')
  await change('.disc-editor article input', '0', 'input')
  await change('[aria-label="当前主属性"]', '28', 'input')
  await click('.disc-editor article button', 2)
  await change('[aria-label="副属性"]', 'pen')
  assert.equal(document.querySelector('.confirm-btn').disabled, false)
  await click('.confirm-btn')
  const replaced = payload[1].discBuild.pieces[0]
  assert.notEqual(replaced.id, piece.id)
  assert.deepEqual({ ...replaced, id: 'p' }, piece)
  assert.equal(payload[1].externalPanel.atk, agent.basePanel.atk + 28)
  const { createEmptyBuffStatModifiers } = await import('../src/utils/calculatorUi.ts')
  const driveDiscs = ['a','b','c'].map((id,i)=>({
    id, name:id, twoPieceMods:{...createEmptyBuffStatModifiers(), critRate:1<<i},
  }))
  await view.setProps({ open:false, driveDiscs, teamSlots:[{...testSlot('owner'), twoPieceDriveDiscId:'a'}] })
  await view.setProps({ open:true })
  await click('.tab-btn',3)
  await change('[aria-label="追加两件套1"]','b')
  await change('[aria-label="追加两件套2"]','c')
  await click('.disc-editor button',1)
  await click('.disc-editor button',0)
  await click('.confirm-btn')
  assert.deepEqual(payload[2].discBuild.extraPairs,['b','c'])
  assert.equal(payload[2].externalPanel.critRate,agent.basePanel.critRate+7)
  console.log('drive-disc-editor OK')
} finally {
  if (previousDocument) globalThis.Document = previousDocument
  else delete globalThis.Document
  view?.unmount()
  await disposeStatsDomHarness()
}
