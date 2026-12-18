import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { buildEffectRows } from '../src/utils/buffEffectRows.ts'
import { BUFF_STAT_ZONES } from '../src/utils/buffStatZones.ts'
import { CONVERT_FROM_OPTIONS } from '../src/types/calculator.ts'
import { groupsForAffixTargetTiming } from '../src/utils/affixTargetBranches.ts'
import { groupAttributes } from '../src/utils/attributeCategories.ts'

// jsdom 缺少原生 dialog 的顶层展示 API，焦点和遮罩另用浏览器验证。
window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
const pinia = createPinia()
let view
async function click(selector) {
  const el = document.querySelector(selector)
  assert.ok(el, selector)
  el.click()
  await view.settle()
}
function ids() {
  return [...document.querySelectorAll('.properties button')].map(b => b.value).sort()
}
async function search(text) {
  const input = document.querySelector('.attribute-dialog input')
  input.value = text
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await view.settle()
}
try {
  for (const list of [BUFF_STAT_ZONES, CONVERT_FROM_OPTIONS]) {
    const grouped = groupAttributes(list)
    assert.deepEqual(grouped.flatMap(g => g.options.map(o => o.id)).sort(), list.map(o => o.id).sort())
    assert.equal(grouped.some(g => g.id === 'other'), false)
  }
  assert.equal(groupAttributes([{ id: 'zone:custom:future', label: '未来条目' }])[0].options[0].label, '未来条目')
  let cards
  view = await mountCalculatorComponent('ExtraBuffGainEditor', {
    modelValue: [], 'onUpdate:modelValue': value => { cards = value },
  }, pinia)
  await click('.add-btn')
  const before = JSON.stringify(cards)
  await click('.zone-picker .attribute-trigger')
  assert.deepEqual(ids(), BUFF_STAT_ZONES.map(z => z.id).sort())
  await search('不存在的属性')
  assert.equal(ids().length, 0)
  await search('暴击伤害')
  assert.ok(ids().includes('zone:critDmg'))
  await click('.attribute-dialog header button')
  assert.equal(JSON.stringify(cards), before)
  await click('.zone-picker .attribute-trigger')
  await search('穿透率')
  await click('.properties button[value="zone:penRate"]')
  assert.equal(cards[0].effects[0].stat, 'penRate')
  view.unmount()

  let chosen
  const row = buildEffectRows([createEmptyBuffEffect({ stat: 'atk', kind: 'convert' })])[0]
  view = await mountCalculatorComponent('../admin/calculator/AdminBuffEffectRow', {
    row, onChangeZone: id => { chosen = id },
  }, pinia)
  await click('.zone-picker .attribute-trigger')
  await search('异常类增伤')
  await click('.properties button[value="zone:anomalyDmg"]')
  assert.equal(chosen, 'zone:anomalyDmg')
  await click('.conversion-source .attribute-trigger')
  assert.deepEqual(ids(), CONVERT_FROM_OPTIONS.map(o => o.id).sort())
  await search('普通攻击等级')
  await click('.properties button[value="skillLevelBasic"]')
  assert.equal(row.effects[0].convert.from, 'skillLevelBasic')
  view.unmount()

  for (const timing of ['panel', 'gain']) {
    let picked
    view = await mountCalculatorComponent('AffixTargetBranchSelect', {
      modelValue: timing + ':critRate', allowCustom: true, 'onUpdate:modelValue': value => { picked = value },
    })
    assert.equal(view.all('button').length, 1)
    assert.equal(view.one('select'), null)
    await click('.attribute-trigger')
    const other = timing === 'panel' ? 'gain' : 'panel'
    await click('.timings button[value="' + other + '"]')
    assert.equal(picked, undefined)
    assert.deepEqual(ids(), groupsForAffixTargetTiming(other).flatMap(g => g.options.map(o => o.id)).sort())
    await click('.attribute-dialog header button')
    assert.equal(picked, undefined)
    assert.equal(view.one('.attribute-trigger').value, timing + ':critRate')
    await click('.attribute-trigger')
    assert.deepEqual(ids(), groupsForAffixTargetTiming(timing).flatMap(g => g.options.map(o => o.id)).sort())
    assert.ok(!ids().includes('panel:reduceDefense'))
    await search('穿透率')
    await click('.properties button[value="' + timing + ':penRate"]')
    assert.equal(picked, timing + ':penRate')
    await click('.attribute-trigger')
    await search('穿透率')
    await click('.timings button[value="' + other + '"]')
    await click('.properties button[value="' + other + ':penRate"]')
    assert.equal(picked, other + ':penRate')
    view.unmount()
  }
  console.log('PASS 增益库、额外 Buff、转模来源、局内外词条选项与搜索回写')
} finally {
  if (view?.host.isConnected) view.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
