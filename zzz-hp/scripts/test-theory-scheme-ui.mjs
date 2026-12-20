import assert from 'node:assert/strict'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const dialog = window.HTMLDialogElement.prototype
dialog.showModal ??= function () { this.open = true }
dialog.close ??= function () { this.open = false }
const writes = []
let finishSave
const view = await mountCalculatorComponent('TheoryResultActions', {
  agentName: '测试角色', arcade: true, selection: null,
  prepare(selected) {
    return {
      description: '本次分配', folder: '/样例', suggestedName: '新的配装',
      apply: () => writes.push(['apply', selected.mode]),
      async saveAs(name) {
        if (name === '原方案') throw new Error('同名方案')
        writes.push(['copy', name])
        return new Promise(resolve => { finishSave = resolve })
      },
    }
  },
  onApplied: () => writes.push(['applied']),
})
const button = name => view.all('button').find(el => el.textContent.trim() === name)
async function click(name) {
  assert.ok(!button(name).disabled, name)
  button(name).click()
  await view.settle()
}
async function rename(text) {
  const input = view.one('input')
  input.value = text
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await view.settle()
}
try {
  for (const name of ['另存为新方案', '应用到当前角色']) assert.ok(button(name).disabled)
  await view.setProps({ selection: { mode: 'append' } })
  await click('应用到当前角色')
  await click('取消')
  assert.deepEqual(writes, [])
  await click('另存为新方案')
  await view.setProps({ selection: null })
  assert.equal(view.one('dialog[open]'), null, '条件变更时取消旧确认')
  await view.setProps({ selection: { mode: 'reallocate' } })
  await click('另存为新方案')
  assert.equal(view.one('input').value, '新的配装')
  await rename(' ')
  assert.ok(button('确认另存').disabled)
  await rename('原方案')
  await click('确认另存')
  assert.equal(view.one('[role=alert]').textContent, '同名方案')
  await rename(' 另一方案 ')
  await click('确认另存')
  assert.ok(button('确认另存').disabled)
  button('确认另存').click()
  finishSave('另存成功')
  await view.settle()
  assert.equal(view.one('dialog[open]'), null)
  assert.deepEqual(writes, [['copy', '另一方案']])
  await view.setProps({ selection: { mode: 'rebuild' } })
  await click('应用到当前角色')
  await click('确认应用')
  assert.deepEqual(writes, [['copy', '另一方案'], ['apply', 'rebuild'], ['applied']])
  console.log('PASS 理论求解应用、另存、失效、取消、空名、失败重试和重复提交保护')
} finally {
  view.unmount()
  await disposeStatsDomHarness()
}
