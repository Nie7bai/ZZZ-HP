// 仅验证 1E 展示和交互。真实滚动、焦点与断点由浏览器验收。
import assert from 'node:assert/strict'
import {
  damageAnalysisFixture,
  disposeStatsDomHarness,
  mountStatsPanel,
  mountCalculatorComponent,
} from './_skillFlowStatsDomHarness.mjs'

const { buildSkillFlowDamageAnalysis } = await import('../src/utils/skillFlowDamageAnalysis.ts')
const fixture = damageAnalysisFixture()
// 故意让静态分类顺序和视觉顺序不同。
fixture.hitDamages.t1 = 1000
const workspace = {
  section: 'stat', schemeId: 'test', flowId: 'f1',
  flows: [{ id: 'f1', name: '流程 1' }],
  scrollTop() {},
}
// jsdom 只需模拟原生对话框的可见状态，避免修改业务组件的模态逻辑。
const prototype = window.HTMLDialogElement.prototype
prototype.showModal ??= function () { this.open = true }
prototype.close ??= function () { this.open = false }
let panel
try {
  panel = await mountStatsPanel({ ...fixture, workspace })
  const { one, all, settle, clickText } = panel
  async function press(selector) {
    const button = one(selector)
    assert.ok(button, selector)
    button.click()
    await settle()
  }
  const dialogs = () => all('dialog[open]').map(el => el.getAttribute('aria-label'))
  const currentRoleScore = all('.arc-score > div').find(el => el.textContent.includes('角色乙'))
  assert.ok(currentRoleScore, '保留当前角色名与伤害')
  assert.deepEqual([...currentRoleScore.querySelectorAll('b')].map(el => el.textContent), ['角色乙', '100'])
  assert.doesNotMatch(currentRoleScore.textContent, /编辑中|选中/)
  const dimensionButtons = '.arc-info .arc-switch button'
  const activeDimension = selector => one(selector + '[aria-pressed="true"]').textContent.trim()
  assert.deepEqual(all(dimensionButtons).map(button => button.textContent.trim()), ['招式类型', '伤害类型'])
  assert.equal(activeDimension(dimensionButtons), '招式类型')
  const amounts = all('.arc-legend button b:first-of-type').map(el => Number(el.textContent.replaceAll(',', '')))
  assert.ok(amounts.length > 1 && amounts[0] > amounts[1])
  const breakdownHeader = one('.arc-breakdown > header')
  assert.equal(breakdownHeader.textContent.trim(), '伤害构成')
  const staggerHeading = one('.arc-composition h4')
  assert.equal(staggerHeading.textContent.trim(), '失衡占比')
  assert.equal(staggerHeading.parentElement.querySelector('small'), null)
  assert.equal(all('.arc-phases button').length, 2)
  console.log('PASS 伤害构成精简文案，保留失衡占比和筛选')
  const pie = one('.arc-pie')
  const rank = one('.arc-rank-scroll')
  await press('.arc-legend button')
  assert.ok(one('.arc-ranking > header .arc-filter button'))
  await press('.arc-ranking .arc-filter button')
  await clickText(dimensionButtons, '伤害类型')
  assert.equal(activeDimension(dimensionButtons), '伤害类型')
  await clickText(dimensionButtons, '招式类型')
  await press('.merge-small input')
  assert.equal(one('.arc-pie'), pie)
  assert.equal(one('.arc-rank-scroll'), rank)
  console.log('PASS 图例按占比降序，筛选和分组沿用同一饼图与排行容器')

  await press('.arc-composition footer button')
  assert.deepEqual(dialogs(), ['类型与失衡交叉表'])
  await press('.sf-cross-scroll td button:not(:disabled)')
  assert.deepEqual(dialogs(), [])
  assert.equal(all('.arc-ranking .arc-filter button').length, 2)
  await press('.arc-rank-scroll button.arc-rank-row')
  assert.ok(one('.arc-breakdown > .arc-inspected'))
  assert.equal(one('.arc-rank-scroll'), rank)
  await clickText('.arc-back', '返回构成')
  assert.ok(one('.arc-composition'))
  console.log('PASS 交叉表覆盖显示，选中后回到排行，逐招明细原位返回')

  await clickText('.arc-tools button', '记录当前')
  await press('.arc-tools button[aria-haspopup="dialog"]')
  assert.deepEqual(dialogs(), ['记录库'])
  await press('.sf-rec-actions button.danger')
  assert.deepEqual(dialogs(), ['记录库', '删除记录'])
  await clickText('.arc-layer-foot button', '取消')
  assert.deepEqual(dialogs(), ['记录库'])
  await press('.sf-stats-lift-actions button.danger')
  one('dialog[data-kind="confirm"]').dispatchEvent(new window.Event('cancel', { cancelable: true }))
  await settle()
  assert.deepEqual(dialogs(), ['记录库'])
  await press('.sf-rec-row[data-saved="true"]')
  assert.deepEqual(dialogs(), [])
  await clickText('.arc-snapshot button', '回到当前')
  assert.equal(activeDimension(dimensionButtons), '招式类型')
  await panel.setProps({ workspace: undefined })
  const classicDimension = '[aria-label="构成维度"] button'
  assert.deepEqual(all(classicDimension).map(button => button.textContent.trim()), ['招式类型', '伤害类型'])
  assert.equal(activeDimension(classicDimension), '招式类型')
  assert.equal(one('.arc-layer'), null)
  assert.ok(one('.sf-rec-row[data-saved="true"]'))
  console.log('PASS 记录库、嵌套确认和取消、查看快照与返回经典版')

  panel.unmount()
  const analysis = buildSkillFlowDamageAnalysis({ ...fixture, slotCount: fixture.teamSlots.length })
  assert.ok(analysis.lines.some(line => !line.hit.skill.skillTypes))
  panel = await mountCalculatorComponent('FlowDamageModule', {
    analysis, teamSlots: fixture.teamSlots, agents: fixture.agents, workspace,
    frozen: true, activeSlotIndex: -1,
  })
  assert.equal(panel.all(dimensionButtons)[0].disabled, true)
  assert.equal(panel.one(dimensionButtons + '[aria-pressed="true"]').textContent.trim(), '伤害类型')
  await panel.setProps({ frozen: false })
  assert.equal(panel.one(dimensionButtons + '[aria-pressed="true"]').textContent.trim(), '招式类型')
  console.log('PASS 旧记录回退伤害类型，回到实时仍默认招式类型')
} finally {
  panel?.unmount()
  await disposeStatsDomHarness()
}
