import assert from 'node:assert/strict'
import { mountCalculatorComponent, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { createPinia, disposePinia } from 'pinia'
import { useCalculatorBuffStore } from '../src/stores/calculatorBuffs.ts'

window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
const pinia = createPinia()
const store = useCalculatorBuffStore(pinia)
const originalFetch = globalThis.fetch
const calls = []
let view
async function click(selector, label) {
  const target = view.all(selector).find(el => !label || el.textContent.trim() === label)
  assert.ok(target && !target.disabled, label || selector)
  target.click()
  await view.settle()
}
async function input(selector, value) {
  const field = view.one(selector)
  field.value = value
  field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  await view.settle()
}

try {
  // 只接收夹具的保存请求。预览、对照、选择和成员编排不应发请求。
  globalThis.fetch = async (url, init) => {
    assert.equal(init?.method, 'PUT')
    const body = JSON.parse(init.body)
    calls.push({ url, body })
    return new Response(JSON.stringify({ code: 200, data: { ...body, definitionRevision: 'next' } }))
  }
  store.localArchiveStatus = 'ready'
  const main = {
    id: 'one', source: 'preset', name: '甲', agentId: '', damageType: 'normal', skillTypes: ['basic'],
    creationSource: 'manual', baseMult: 300, definitionRevision: 'rev-1', multiplierMode: 'growth',
    multiplierTalentLevelKey: 'basic', damagePercentage: 10000, damagePercentageGrowth: 1000,
  }
  const other = { ...main, id: 'two', name: '乙', damagePercentage: 18000 }
  store.presetSkills = [main, other]
  await store.upsertPresetSkillGroupDoc({
    id: 'group', source: 'preset', agentId: '', name: '组一',
    members: [{ skillId: 'one', count: 1, order: 0, includeInFlow: true }],
  })
  calls.length = 0
  view = await mountCalculatorComponent('../admin/calculator/AdminSkillLibraryPanel', {}, {
    install(app) {
      app.use(pinia)
      app.component('RouterLink', { render: () => null })
    },
  })
  const tab = label => click('.skill-tabs button', label)
  const pick = label => click('.skill-picker .list-item .skill-line strong', label)
  const name = '.skill-pane:not(.readonly) input[placeholder="显示名称"]'
  await click('.skill-catalog .list-name', '甲')
  await tab('基础资料')
  await input(name, '甲的草稿')
  await click('.admin-actions button', '对照模式')
  await click('[aria-label="切换对照招式"]')
  await pick('乙')
  assert.equal(view.one(name).value, '甲的草稿')
  assert.equal(view.one('.readonly input[placeholder="显示名称"]').readOnly, true)
  assert.equal(view.one('.readonly .skill-definition-fields').disabled, true)
  await tab('倍率')
  await input('.level-control select', '5')
  assert.deepEqual(view.all('.rate-banner strong').map(el => el.textContent), ['140%', '220%'])
  assert.match(view.one('.skill-tabs strong').textContent, /-80 个百分点/)
  await click('.editor-form .dark-action', '16 级预览')
  assert.equal(view.all('.level-table button').length, 16)
  await click('.level-table button:nth-of-type(7)')
  await click('dialog[open] [aria-label="关闭"]')
  await click('.swap')
  await click('dialog[open] .secondary-btn', '取消')
  await click('.admin-actions button', '返回目录')
  assert.equal(view.one('.skill-growth-levels [aria-pressed=true] strong').textContent, '160%')
  assert.equal(view.one(name).value, '甲的草稿')
  assert.equal(calls.length, 0)
  await click('.skill-foot .primary-btn')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.id, main.id)
  assert.equal(calls[0].body.name, '甲的草稿')
  assert.equal(calls[0].body.damagePercentage, 10000)
  assert.equal(store.findSkill(other.id).name, '乙')
  await click('.admin-actions button', '对照模式')
  await tab('失衡与回复')
  await click('.swap')
  assert.equal(view.one(name).value, '乙')
  assert.equal(view.one('.skill-tabs [aria-pressed=true]').textContent, '失衡与回复')

  await click('.editor-form .dark-action', '克隆为新招式')
  await click('.admin-sections button', '技能组')
  await click('dialog[open] .primary-btn', '放弃修改')
  assert.doesNotMatch(view.one('.skill-feedback').textContent, /未保存/, '弃用的克隆草稿不会让技能组显示脏状态')
  await click('.skill-order .dark-action', '组资料')
  await input('.skill-info-dialog input[placeholder="如：血华誓·锻星"]', '更名')
  await click('dialog[open] .secondary-btn', '取消')
  assert.equal(view.one('.skill-order h2').textContent, '组一')
  await input('.pool-tools input', '乙')
  await click('.skill-pool .primary-btn')
  await click('.skill-pool .primary-btn')
  assert.equal(view.all('.skill-order .member-row').length, 3)
  await click('.member-actions [aria-label="增加次数"]')
  await click('.member-actions [aria-label="下移"]')
  await click('.member-actions [aria-label="移除本段"]')
  assert.equal(calls.length, 1)
  await click('.skill-foot .primary-btn')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, '/api/calculator-buffs/skill-groups')
  assert.deepEqual(calls[1].body.members, [
    { skillId: 'one', count: 2, order: 0, includeInFlow: true },
    { skillId: 'two', count: 1, order: 1, includeInFlow: true },
  ])
  console.log('招式库目录、草稿保护、只读对照、共享等级、技能组编排及保存通过')
} finally {
  globalThis.fetch = originalFetch
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
