import assert from 'node:assert/strict'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const { testAgent, testSlot } = await import('./_effectPipelineHarness.mjs')
const { createPinia } = await import('pinia')
const { createEmptyAffixCounts } = await import('../src/types/calculatorPanel.ts')
const { AGENT_ELEMENTS } = await import('../src/constants/agentElements.ts')
const { createEmptyBuffStatModifiers } = await import('../src/utils/calculatorUi.ts')
const { IDBFactory } = await import('fake-indexeddb')
const prototype = window.HTMLDialogElement.prototype
prototype.showModal ??= function () { this.open = true }
prototype.close ??= function () { this.open = false }
const previousDb = globalThis.indexedDB
const previousDocument = globalThis.Document
const pieces = [
  { id: 'b2', slot: 2, setId: 'set', main: 'atkFlat', rank: 'B', level: 0, mainValue: 28,
    subs: [{ key: 'critRate', upgrades: 0 }] },
  { id: 's5', slot: 5, setId: 'set', main: 'dmgBonus', element: '火', rank: 'S', level: 15,
    subs: [{ key: 'critRate', upgrades: 2 }, { key: 'atkFlat', upgrades: 1 },
      { key: 'pen', upgrades: 0 }, { key: 'critDmg', upgrades: 1 }] },
]
const original = JSON.stringify(pieces)
const slot = { ...testSlot('owner'), twoPieceDriveDiscId: 'set', discBuild: { individual: true, pieces, extraPairs: [] } }
const confirmations = []
const trials = []
const one = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const fifth = () => all('.slot-panel-entry label').find(label => label.textContent.includes('5 号盘主属性')).querySelector('select')
async function chooseFifth(value) {
  const field = fifth()
  field.value = value
  assert.equal(field.value, value)
  field.dispatchEvent(new window.Event('change', { bubbles: true }))
  await view.settle()
}
let view
async function click(selector) {
  const el = one(selector)
  assert.ok(el && !el.disabled, selector)
  el.click()
  await view.settle()
}
async function press(label) {
  for (let i = 0; i < 80; i++) {
    const el = all('button:enabled').find(button => button.textContent.trim() === label)
    if (el) {
      el.click()
      await view.settle()
      return
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('不可点击 ' + label)
}
try {
  globalThis.indexedDB = new IDBFactory()
  globalThis.Document = window.Document
  view = await mountCalculatorComponent('UnifiedPresetPicker', {
    arcade: true, initialTab: 'panel', open: false, agents: [testAgent('owner')], wengines: [],
    driveDiscs: [{ id: 'set', name: '测试套装', avatar_image: '/drive_disc/test.webp', twoPieceMods: createEmptyBuffStatModifiers() }],
    teamSlots: [{ ...slot, panelSources: { active: 'affixDerived', affixCounts: { ...createEmptyAffixCounts(), pen: 99 } } }], activeSlot: 0,
    onConfirm: value => confirmations.push(value),
    trialDiscs: build => {
      trials.push(build.pieces.map(p => p.id))
      return { before: 100, after: 110 }
    },
  }, createPinia())
  await view.setProps({ open: true })
  assert.equal(all('.equipped-discs li').length, 6)
  assert.equal(all('.equipped-discs .vacant').length, 4)
  assert.match(one('.equipped-discs li:nth-child(2)').textContent, /攻击力\+28/)
  assert.match(one('.equipped-discs li:nth-child(5)').textContent, /火增伤\+30%/)
  assert.equal(all('.disc-rolls dt').length, 10)
  assert.equal(one('.roll-total'), null)
  assert.doesNotMatch(one('.disc-overview').textContent, /总词条数|有效词条/)
  assert.doesNotMatch(one('.summary-text').textContent, /词条\s*\d+\s*条/)
  assert.match(one('.summary-text .disc-set-icon img').src, /test.webp/)
  const highlighted = () => all('.disc-rolls .common-stat dt').map(dt => dt.textContent)
  assert.deepEqual(highlighted(), ['局外大攻击', '暴击', '爆伤'])
  for (const [profession, expected] of [
    ['异常', ['局外大攻击', '精通']], ['锋御', ['局外大防御', '暴击', '爆伤']],
    ['命破', ['局外大生命', '暴击', '爆伤']], ['击破', ['局外大攻击', '暴击', '爆伤']],
    ['支援', ['攻击力', '局外大攻击']], ['防护', ['局外大生命', '局外大防御']],
    ['未定', []], ['强攻', ['局外大攻击', '暴击', '爆伤']],
  ]) {
    await view.setProps({ agents: [testAgent('owner', { profession })] })
    assert.deepEqual(highlighted(), expected, profession)
  }
  const modeHeading = one('.disc-modes').textContent
  assert.doesNotMatch(modeHeading + one('.summary-text').textContent, /\d\s*\/\s*6/)
  assert.match(one('.disc-rolls').textContent, /暴击4 条\s*\+8%/)
  assert.match(one('.disc-rolls').textContent, /攻击力2 条\s*\+38/)
  assert.equal(one('.disc-overview :is(input,select), .disc-editor article, .inventory-picker'), null)
  await press('调整驱动盘')
  assert.equal(all('.disc-positions img').length, 2)
  await press('手动录入')
  assert.ok(one('.disc-adjust .primary').disabled)
  await press('取消')
  assert.match(one('.disc-rolls').textContent, /暴击4 条/)
  await press('调整驱动盘')
  await click('.disc-positions button:nth-child(2)')
  assert.equal(all('.disc-editor article').length, 1)
  assert.match(one('.disc-editor-position [aria-label="套装"]').getAttribute('style'), /test.webp/)
  assert.equal(all('.piece-subs .common-stat').length, 1)
  assert.equal(one('[aria-label="仓库位置"]'), null)
  await press('卸下')
  await press('试算换盘')
  assert.deepEqual(trials, [['s5']])
  assert.match(one('.disc-adjust-status').textContent, /100 → 110/)
  await press('手动录入')
  assert.doesNotMatch(one('.disc-adjust-status').textContent, /100 → 110/)
  await press('取消')
  await press('调整驱动盘')
  await click('.disc-positions button:nth-child(2)')
  await press('收录到仓库')
  await press('卸下')
  await press('从仓库选盘')
  await press('放入草稿')
  assert.ok(one('.disc-editor fieldset:disabled'))
  await click('.disc-positions button:nth-child(5)')
  await press('卸下')
  await press('完成调整')
  assert.match(one('.disc-rolls').textContent, /暴击1 条/)
  assert.equal(confirmations.length, 0)
  assert.equal(JSON.stringify(pieces), original)
  await press('汇总词条')
  assert.equal(one('.disc-modes strong').textContent, '驱动盘')
  assert.equal(one('.disc-overview'), null)
  assert.equal(all('.disc-editor ~ .panel-block input[type=number]:enabled').length, 10)
  assert.doesNotMatch(one('.summary-text').textContent, /词条\s*\d+\s*条/)
  assert.equal(all('.slot-panel-entry .field.common-stat').length, 3)
  await press('逐盘录入')
  assert.equal(one('.disc-modes').textContent, modeHeading)
  assert.doesNotMatch(one('.summary-text').textContent, /\d\s*\/\s*6/)
  assert.match(one('.disc-rolls').textContent, /暴击1 条/)
  await press('确认修改')
  assert.deepEqual(confirmations[0].discBuild.pieces, [{ ...pieces[0], inventory: true }])
  assert.deepEqual(confirmations[0].panelSources.affixCounts, createEmptyAffixCounts())
  assert.equal(JSON.stringify(pieces), original)

  async function reopenSummary(stat, discBuild) {
    await view.setProps({ open: false })
    const sources = { active: 'affixDerived', affixDriveDiscMainStats: { slot5MainStat: stat } }
    await view.setProps({ teamSlots: [{ ...slot, discBuild, panelSources: sources }], open: true })
  }
  await reopenSummary('', undefined)
  assert.equal(fifth().value, '')
  assert.deepEqual([...fifth().options].map(o => o.text.trim()).filter(text => text.includes('增伤')),
    AGENT_ELEMENTS.map(e => e + '增伤 30%'))
  const selectCount = all('.slot-panel-entry select').length
  await chooseFifth('火')
  await chooseFifth('冰')
  assert.equal(all('.slot-panel-entry select').length, selectCount)
  assert.doesNotMatch(one('.disc-editor').textContent, /5 号位增伤|通用/)
  await press('逐盘录入')
  await press('汇总词条')
  assert.equal(fifth().value, '冰')
  await press('确认修改')
  assert.equal(confirmations[1].panelSources.affixDriveDiscMainStats.slot5MainStat, 'dmgBonus')
  assert.deepEqual(confirmations[1].discBuild, { individual: false, pieces: [], extraPairs: [], element: '冰' })
  await reopenSummary('dmgBonus', confirmations[1].discBuild)
  assert.equal(fifth().value, '冰')
  await chooseFifth('penRate')
  await press('确认修改')
  assert.equal(confirmations[2].panelSources.affixDriveDiscMainStats.slot5MainStat, 'penRate')
  assert.equal(confirmations[2].discBuild, undefined)
  assert.equal(confirmations[1].discBuild.element, '冰')
  await reopenSummary('dmgBonus', undefined)
  assert.equal(fifth().value, '电')
  await press('确认修改')
  assert.equal(confirmations[3].discBuild.element, '电')
  console.log('PASS 5 号盘在同一下拉框选具体元素，兼容旧值、切换、清除和回显')
  console.log('PASS 逐盘只读汇总、混合品质、单盘调整、试算、取消、入库与角色草稿隔离')
} finally {
  if (previousDb) globalThis.indexedDB = previousDb
  else delete globalThis.indexedDB
  if (previousDocument) globalThis.Document = previousDocument
  else delete globalThis.Document
  view?.unmount()
  await disposeStatsDomHarness()
}
