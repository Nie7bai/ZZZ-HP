import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { buildEffectRows } from '../src/utils/buffEffectRows.ts'
import { BUFF_STAT_ZONES } from '../src/utils/buffStatZones.ts'
import { CONVERT_FROM_OPTIONS } from '../src/types/calculator.ts'
import { affixTargetPickerSummary, groupsForAffixTargetTiming } from '../src/utils/affixTargetBranches.ts'
import { filterAttributes, groupAttributes } from '../src/utils/attributeCategories.ts'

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
async function checkZoneTabs() {
  assert.deepEqual([...document.querySelectorAll('.timings button')].map(b => b.textContent), ['局外', '局内'])
  const inside = ids()
  await click('.timings button[value="panel"]')
  const outside = ids()
  assert.deepEqual(outside, ['zone:externalAtkPercent', 'zone:externalDefPercent', 'zone:externalHpPercent'])
  assert.deepEqual([...outside, ...inside].sort(), BUFF_STAT_ZONES.map(z => z.id).sort())
  await search('攻击')
  assert.deepEqual(ids(), ['zone:externalAtkPercent'])
  await click('.timings button[value="gain"]')
  assert.ok(ids().includes('zone:inCombatAtkPercent'))
  assert.ok(!ids().includes('zone:externalAtkPercent'))
}
async function search(text) {
  const input = document.querySelector('.attribute-dialog input')
  input.value = text
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await view.settle()
}
try {
  const catalogs = { zone: groupAttributes(BUFF_STAT_ZONES), gain: groupsForAffixTargetTiming('gain'),
    panel: groupsForAffixTargetTiming('panel'), from: groupAttributes(CONVERT_FROM_OPTIONS) }
  const lookup = (source, text) => filterAttributes(catalogs[source], text).flatMap(g => g.options)
  const issues = []
  for (const [source, groups] of Object.entries(catalogs)) {
    for (const item of groups.flatMap(g => g.options)) {
      if (/（数值）.*（数值）|%%/.test(item.label)) issues.push(item.label)
      if (!lookup(source, item.label).some(o => o.id === item.id)) issues.push('无法按名称搜索 ' + item.id)
    }
    for (const alias of ['精通', '异常精通']) {
      const id = source === 'from' ? 'mastery' : source + ':mastery'
      if (!lookup(source, alias).some(o => o.id === id && o.label === '异常精通')) issues.push(source + ' ' + alias)
    }
    for (const [key, name] of [['atk', '固定攻击力'], ['hp', '固定生命值'], ['def', '固定防御力']]) {
      const hit = lookup(source, name)
      if (source === 'from') assert.equal(hit.length, 0)
      else if (hit.length !== 1 || hit[0].label !== name || hit[0].id !== source + ':' + key + (source === 'panel' ? 'Flat' : '')) issues.push(source + ' ' + name)
    }
  }
  assert.deepEqual(issues, [])
  for (const source of ['gain', 'zone']) {
    for (const word of ['能量回复效率（数值）', '能量恢复效率（数值）']) {
      assert.deepEqual(lookup(source, word).map(o => o.id), [source + ':energyRegenFlat'])
    }
    assert.ok(lookup(source, '攻击力（数值）').some(o => o.id === source + ':atk'))
    assert.ok(lookup(source, '固定攻击力').every(o => !o.id.includes('Percent')))
  }
  assert.ok(affixTargetPickerSummary('gain:atk').endsWith('固定攻击力'))
  assert.ok(affixTargetPickerSummary('gain:mastery').endsWith('异常精通'))
  assert.ok(affixTargetPickerSummary('gain:energyRegenFlat').endsWith('能量回复效率（数值）'))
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
  await checkZoneTabs()
  assert.equal(JSON.stringify(cards), before)
  await search('不存在的属性')
  assert.equal(ids().length, 0)
  await search('异常精通')
  assert.deepEqual(ids(), ['zone:mastery'])
  await search('固定攻击力')
  assert.deepEqual(ids(), ['zone:atk'])
  await search('暴击伤害')
  assert.ok(ids().includes('zone:critDmg'))
  await click('.attribute-dialog header button')
  assert.equal(JSON.stringify(cards), before)
  await click('.zone-picker .attribute-trigger')
  await click('.timings button[value="panel"]')
  await click('.properties button[value="zone:externalAtkPercent"]')
  assert.equal(cards[0].effects[0].stat, 'externalAtkPercent')
  await click('.zone-picker .attribute-trigger')
  assert.equal(document.querySelector('.timings [aria-pressed=true]').value, 'panel')
  await click('.timings button[value="gain"]')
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
  await checkZoneTabs()
  assert.equal(chosen, undefined)
  assert.match(view.one('.convert-preview').textContent, /固定攻击力/)
  await click('.timings button[value="panel"]')
  await search('防御')
  await click('.properties button[value="zone:externalDefPercent"]')
  assert.equal(chosen, 'zone:externalDefPercent')
  await click('.zone-picker .attribute-trigger')
  await search('异常类增伤')
  await click('.properties button[value="zone:anomalyDmg"]')
  assert.equal(chosen, 'zone:anomalyDmg')
  await click('.conversion-source .attribute-trigger')
  assert.deepEqual(ids(), CONVERT_FROM_OPTIONS.map(o => o.id).sort())
  await click('.timings button[value="gain"]')
  assert.equal(row.effects[0].convert.panelSource, 'external')
  await click('.properties button[value="atk"]')
  assert.equal(row.effects[0].convert.panelSource, 'final')
  assert.match(view.one('.conversion-source .attribute-trigger').textContent, /局内/)
  await click('.conversion-source .attribute-trigger')
  await click('.timings button[value="panel"]')
  await click('.attribute-dialog header button')
  assert.equal(row.effects[0].convert.panelSource, 'final')
  await click('.conversion-source .attribute-trigger')
  await click('.timings button[value="manual"]')
  await click('.properties button[value="atk"]')
  assert.equal(row.effects[0].convert.panelSource, 'manual')
  await click('.conversion-source .attribute-trigger')
  await click('.timings button[value="panel"]')
  await search('普通攻击等级')
  await click('.properties button[value="skillLevelBasic"]')
  assert.equal(row.effects[0].convert.from, 'skillLevelBasic')
  assert.equal(row.effects[0].convert.panelSource, 'external')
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
    await search('异常精通')
    assert.deepEqual(ids(), [timing + ':mastery'])
    await search('固定攻击力')
    assert.deepEqual(ids(), [timing === 'panel' ? 'panel:atkFlat' : 'gain:atk'])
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
