// 只核对界面选择、导航和配置回写。鼠标拖动、定位与真实几何尺寸在浏览器验收。
import assert from 'node:assert/strict'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const { createDefaultDamageEnemyInput, normalizeDamageEnemyInput } = await import('@/utils/enemyResistance')
const { editFlowBuffRange } = await import('@/utils/flowBuffEditing')
const prototype = window.HTMLDialogElement.prototype
prototype.showModal ??= function () { this.open = true }
prototype.close ??= function () { this.open = false }
const oldFetch = globalThis.fetch
let view
async function click(selector, index = 0) {
  const button = view.all(selector)[index]
  assert.ok(button && !button.disabled, selector)
  button.click()
  await view.settle()
}
function period(id) {
  return {
    id, phase: '第' + id + '期', version: '3.0',
    enemies: ['甲', '乙'].map((bossName, i) => ({
      bossName, room: String(i + 1), recordId: i + 1, fieldBuff: { name: bossName + '场地', text: '只有说明' },
    })),
    buffs: [3, 1].map(buffIndex => ({ buffIndex, name: '选项' + buffIndex, recordId: buffIndex, lines: ['说明'] })),
  }
}
try {
  const namedCard = '/boss_image/秽息妖鬼·名可名.png'
  view = await mountCalculatorComponent('ArcadeEnemyAvatar', { image: namedCard })
  const avatar = () => view.one('.bc-emblem img')
  assert.equal(avatar().getAttribute('src'), encodeURI(namedCard))
  avatar().dispatchEvent(new window.Event('error'))
  await view.settle()
  assert.equal(avatar().getAttribute('src'), '/boss_image/10.png')
  Object.defineProperties(avatar(), { naturalWidth: { value: 484 }, naturalHeight: { value: 668 } })
  avatar().dispatchEvent(new window.Event('load'))
  await view.settle()
  assert.ok(avatar().classList.contains('bc-poster-crop'))
  await view.setProps({ image: '/boss_image/other.png' })
  assert.ok(!avatar().classList.contains('bc-poster-crop'))
  avatar().dispatchEvent(new window.Event('error'))
  await view.settle()
  assert.ok(view.one('.bc-emblem svg'))
  await view.setProps({ image: namedCard })
  assert.equal(avatar().getAttribute('src'), encodeURI(namedCard))
  view.unmount()
  view = null

  globalThis.fetch = async () => Response.json({ code: 200, data: {
    items: [{ boss_name: '基础', id: 33 }], total: 1,
  } })
  const selections = []
  const season = {
    seasonId: 's', version: '3.0', phase: '第三期', frontiers: [{ id:'f', title:'第五防线', rooms: [{
      id:'r', roomBuff: { name:'场地', recordId: 10, lines:['待配置'] },
      battleRooms:[{ id:'b', waves:[{ enemies:[{ id:3, name:'小怪' },{ id:4, name:'首领', isBoss:true }] }] }],
    }] }],
  }
  view = await mountCalculatorComponent('ArcadeMonsterPicker', {
    manual: false, context: { crisis: [period('1'), period('2')], defense: [season], mode:'none',
      enemy:createDefaultDamageEnemyInput(), periodId:'', frontierId:'', error:'' },
    onApply: result => selections.push(result),
  })
  await view.settle()
  const primary = '.arc-layer-foot .arc-primary'
  const modes = '.bc-picker-tools .bc-segment button'
  await click(modes, 2)
  assert.equal(view.all('.bc-three button').length, 3)
  assert.equal(view.all('.bc-three button')[1].disabled, true)
  assert.equal(view.one(primary).disabled, true)
  await click('.bc-three button', 2)
  await click('.bc-roster button', 1)
  assert.match(view.one('.bc-auto').textContent, /乙场地效果待录入/)
  assert.match(view.one('.bc-three [aria-pressed=true]').textContent, /选项3/)
  await click(primary)
  const chosen = normalizeDamageEnemyInput(selections.at(-1).enemy)
  assert.equal(chosen.battleTarget.choiceId, 3)
  assert.equal(chosen.battleTarget.periodId, '2')
  assert.equal(chosen.bossName, '乙')
  const phase = view.one('.bc-period select')
  phase.selectedIndex = 1
  phase.dispatchEvent(new window.Event('change'))
  await view.settle()
  assert.equal(view.one(primary).disabled, true)
  assert.equal(view.one('.bc-three [aria-pressed=true]'), null)
  await click(modes, 1)
  await click('.bc-roster button', 1)
  assert.equal(view.one('.bc-three'), null)
  await click(primary)
  assert.equal(selections.at(-1).enemy.bossName, '小怪')
  assert.equal(selections.at(-1).target.field.ready, false)
  assert.equal(selections.at(-1).choice, undefined)
  await click(modes, 0)
  await click(primary)
  assert.equal(selections.at(-1).mode, 'none')
  assert.equal(selections.at(-1).enemy.battleTarget, undefined)
  await click('.arc-layer-head .arc-btn')
  await click(primary)
  assert.equal(selections.at(-1).enemy.bossSource, 'manual')
  view.unmount()
  view = null
  console.log('PASS 三种目标、场地待录入、同一期换首领保留单选、换期重选与自定义')

  const rows = ['a','b','c'].map(key => ({ key, entryId:key, kind:'skill', label:key }))
  const calls = []
  const board = {
    rows, columns:[{ key:'x', label:'增益', tipTitle:'效果', groupKey:'other', groupLabel:'其它' }],
    entries:new Map(rows.map(r => [r.key, { id:r.key }])),
    states:{ 'a|x':'on', 'b|x':'na', 'c|x':'off' }, enabled:new Set(['x']), editable:true,
    effects:new Map([['x', { effect:{ kind:'stacked', maxStacks:7 }, sourceKey:'agent-1' }]]),
    parameters: () => ({ stacks: 1, amount: 0 }),
    apply:(...args) => calls.push(args),
  }
  view = await mountCalculatorComponent('ArcadeFlowBuffTable', {
    board, title:'测试流程', members:[{ name:'一号' }], active:0,
  })
  const foot = view.one('.bt-foot')
  await click('.bt-node')
  assert.deepEqual(calls.pop(), [['a'], 'x', 'off'])
  assert.equal(view.one('.bt-settings'), null)
  await click('.bt-node', 2)
  assert.deepEqual(calls.pop(), [['c'], 'x', 'on'])
  await click('.bt-node', 1)
  assert.ok(view.one('.bt-settings[open]'))
  await click('.arc-dismiss')
  await click('.bt-scroll tbody th button', 0)
  await click('.bt-tools .arc-primary')
  await click('.bt-node', 2)
  await click('.bt-table .bc-segment button', 1)
  assert.equal(view.one('.bt-foot'), foot)
  assert.equal(view.all('td.selected').length, 3)
  await click('.bt-actions .arc-btn', 1)
  assert.deepEqual(calls.pop(), [['a', 'c'], 'x', 'off'])
  assert.equal(calls.length, 0)
  console.log('PASS 单击直切、锁定提示、按区间跳过锁定、换向复用底栏')

  const changed = editFlowBuffRange(board,['a','b'],'x',{ key:'stacksByEffectId', value:2 })
  assert.deepEqual([...changed.keys()], ['a'])
  assert.equal(board.entries.get('a').buffOverrides, undefined)
  const withStacks = { ...board, entries:changed }
  const closed = editFlowBuffRange(withStacks, ['a'], 'x', 'off')
  const reopened = editFlowBuffRange({ ...board, entries:closed }, ['a'], 'x', 'on')
  assert.equal(reopened.get('a').buffOverrides.stacksByEffectId.x, 2)
  assert.equal(editFlowBuffRange({ ...board, entries:reopened }, ['a'], 'x', 'inherit').get('a').buffOverrides, null)
  console.log('PASS 关闭再开启保留层数，恢复继承只重置目标设置')
} finally {
  globalThis.fetch = oldFetch
  view?.unmount()
  await disposeStatsDomHarness()
}
