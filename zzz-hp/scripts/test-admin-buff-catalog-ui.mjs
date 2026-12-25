import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { effectScope, ref } from 'vue'
import { createEmptyBuffEffect, createEmptyBuffEffectBlock } from '../src/utils/buffEffect.ts'
import { useAdminBuffFormState } from '../src/components/admin/calculator/useAdminBuffFormState.ts'

window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
const pinia = createPinia()
const scope = effectScope()
let view
async function click(selector) {
  const target = document.querySelector(selector)
  assert.ok(target, selector)
  target.click()
  await view.settle()
}

try {
  const form = ref({ ranks: [1, 2] })
  const saving = ref(false)
  const { saveState, markSaved } = scope.run(() => useAdminBuffFormState(form, saving))
  form.value.ranks[0]++
  assert.equal(saveState.value, 'dirty')
  form.value.ranks[0]--
  assert.equal(saveState.value, 'clean', '改回原值')
  form.value = { ranks: [3, 4] }
  assert.equal(saveState.value, 'clean', '切换编辑对象')
  form.value.ranks[1]++
  saving.value = true
  assert.equal(saveState.value, 'saving')
  form.value.ranks[0]++
  saving.value = false
  markSaved()
  assert.equal(saveState.value, 'dirty', '提交期间编辑其他档位仍有改动')
  form.value.ranks[0]--
  assert.equal(saveState.value, 'clean', '只标记已提交内容')

  const block = createEmptyBuffEffectBlock({
    name: '核心被动：示例',
    note: '提升穿透率，等同于自身25%穿透率+12%。',
    effects: [
      createEmptyBuffEffect({ stat: 'penRate', kind: 'fixed', value: 12 }),
      createEmptyBuffEffect({ stat: 'penRate', kind: 'convert',
        convert: { from: 'penRate', panelSource: 'final', ratioPercent: 25, initialBase: 0, cap: 18 } }),
    ],
  })
  view = await mountCalculatorComponent('../admin/calculator/AdminBuffEffectEditor', {
    modelValue: [block], singleDetail: true,
  }, pinia)
  assert.equal(view.one('.buff-group-title strong').textContent, '示例')
  assert.equal(view.all('.buff-leaf').length, 2)
  assert.equal(view.all('.effect-row').length, 1)
  assert.match(view.one('.buff-selected').textContent, /固定/)
  assert.equal(view.one('.buff-description mark').textContent, '+12%')
  await click('[aria-label="同块下一条效果"]')
  assert.match(view.one('.buff-leaf[aria-current=true]').textContent, /转模/)
  assert.equal(view.one('.buff-description mark').textContent, '25%')
  assert.equal(view.all('.effect-row').length, 1)
  await click('.buff-leaf:first-child')
  assert.match(view.one('.buff-selected').textContent, /固定/)

  await click('.buff-choice[aria-label="属性限定"]')
  await click('dialog[open] .buff-choices button:nth-child(2)')
  await click('dialog[open] .buff-choices button:nth-child(3)')
  assert.equal(view.all('dialog[open] .buff-choices [aria-pressed=true]').length, 2)
  await click('dialog[open] .primary-btn')
  assert.equal(view.one('dialog[open]'), null)
  await click('.buff-detail .buff-heading button')
  const name = view.one('dialog[open] input')
  name.value = '已取消的修改'
  name.dispatchEvent(new window.Event('input', { bubbles: true }))
  await click('dialog[open] .secondary-btn')
  assert.equal(view.one('.buff-detail h2').textContent, '示例')
  view.state.modelValue[0].note = '穿透率12%，上限12%。'
  await view.settle()
  assert.equal(view.one('.buff-description mark'), null, '同值有歧义时不高亮')

  // 两条原属性相同。第一条改成多成员属性后，下一步操作仍应作用于第一条。
  await click('.zone-picker .attribute-trigger')
  await click('.attribute-dialog button[value="zone:anomalyDmg"]')
  assert.match(view.one('.buff-selected h3').textContent, /异常类增伤/)
  assert.equal(view.one('.buff-leaf[aria-current=true]'), view.one('.buff-leaf'))
  await click('.effect-actions button:last-child')
  await click('.buff-leaf:nth-child(2)')
  await click('.buff-choice[aria-label="伤害类型"]')
  const dialog = view.one('dialog[open]')
  const sheet = view.one('.buff-sheet')
  sheet.scrollTop = 80
  await click('dialog[open] .buff-choices button:nth-child(3)')
  assert.ok(view.one('dialog[open]') === dialog, '拆开后重新多选要保留原弹窗')
  assert.equal(sheet.scrollTop, 80, '分组变化不重置详情区滚动位置')
  await click('dialog[open] .buff-choices button:nth-child(4)')
  assert.equal(view.all('dialog[open] .buff-choices [aria-pressed=true]').length, 3)
  await click('dialog[open] .primary-btn')
  assert.equal(view.one('.buff-leaf[aria-current=true]'), view.all('.buff-leaf')[1])
  assert.match(view.one('.buff-choice[aria-label="伤害类型"]').textContent, /乱流、紊乱、耀变/)
  await click('.buff-leaf:last-child')
  assert.match(view.one('.buff-selected').textContent, /转模/)
  assert.equal(sheet.scrollTop, 0, '切换至其他行才复位滚动位置')
  console.log('管理端单条增益编辑、条件、备注和未保存提示通过')
} finally {
  view?.unmount()
  scope.stop()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
