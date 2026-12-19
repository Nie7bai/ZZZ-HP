import { eventFixture, eventRuntimeInput } from './_eventElementHarness.mjs'
import { createBuffCalculationRuntime } from '../src/utils/skillFlowCalculation.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import assert from 'node:assert/strict'
import {
  damageAnalysisFixture,
  disposeStatsDomHarness,
  mountCalculatorComponent,
  mountStatsPanel,
} from './_skillFlowStatsDomHarness.mjs'
import {
  damageComposition,
  buildSkillFlowDamageAnalysis,
  filterSkillFlowDamageLines,
  skillFlowDamageCrossRows,
  skillFlowDamageSlices,
  skillFlowSkillContributions,
  skillFlowSliceAtPoint,
} from '../src/utils/skillFlowDamageAnalysis.ts'

import { captureSkillFlowDamageSnapshot, normalizeSkillFlowDamageSnapshot } from '../src/utils/skillFlowDamageRecordComparison.ts'
import { buildSkillFlowDamageAnalysisFromSnapshot } from '../src/utils/skillFlowDamageRecordAnalysis.ts'

// 内存 DOM 只模拟原生 dialog 的开关，实际显示逻辑仍由 ArcadeLayer 驱动。
const dialogPrototype = window.HTMLDialogElement.prototype
dialogPrototype.showModal ??= function () { this.open = true }
dialogPrototype.close ??= function () { this.open = false }

let passed = 0
function check(name, action) {
  action()
  passed += 1
  console.log(`PASS ${name}`)
}
const fixture = damageAnalysisFixture()
fixture.hits[0].skill.skillTypes = ['basic', 'dash']
fixture.hits[1].skill.skillTypes = ['basic', 'followUp', 'destruction']
fixture.hits[4].skill.skillTypes = ['chain', 'destruction', 'followUp']
const analysis = buildSkillFlowDamageAnalysis({ ...fixture, slotCount: 2 })
check('类型×失衡交叉表的行、列与总伤守恒', () => {
  const rows = skillFlowDamageCrossRows(analysis.lines)
  assert.deepEqual(
    rows.map((row) => [row.id, row.normal, row.stagger, row.total]),
    [
      ['normal', 110, 20, 130],
      ['turbulence', 30, 40, 70],
    ],
  )
  assert.equal(
    rows.reduce((sum, row) => sum + row.total, 0),
    200,
  )
  assert.equal(rows[1].staggerRatio, 40 / 70)
})
check('筛选为交集，部分招式仍以完整个人/全队总伤作分母', () => {
  const filter = { damageType: 'turbulence', staggerPhase: 'stagger' }
  assert.deepEqual(
    filterSkillFlowDamageLines(analysis.lines, filter).map((line) => line.hit.id),
    ['t2'],
  )
  const rows = skillFlowSkillContributions(analysis, null, filter)
  assert.equal(rows[0].total, 40)
  assert.equal(rows[0].personalRatio, 0.4)
  assert.equal(rows[0].teamRatio, 0.2)
  assert.equal(rows[0].count, 4)
  assert.equal(analysis.total, 200)
})
check('大类筛选、互斥条件与空结果', () => {
  assert.equal(
    skillFlowSkillContributions(analysis, null, { damageKind: 'direct' }).reduce(
      (sum, row) => sum + row.total,
      0,
    ),
    130,
  )
  assert.deepEqual(
    skillFlowSkillContributions(analysis, null, { damageKind: 'direct', damageType: 'turbulence' }),
    [],
  )
  assert.deepEqual(skillFlowDamageCrossRows([]), [])
})
check('饼图扇区命中从顶部顺时针，不依赖图例出现顺序', () => {
  const slices = skillFlowDamageSlices(analysis.lines, 'type')
  assert.equal(skillFlowSliceAtPoint(slices, 0, -10).id, 'normal')
  assert.equal(skillFlowSliceAtPoint(slices, 10, 0).id, 'normal')
  assert.equal(skillFlowSliceAtPoint(slices, -10, 0).id, 'turbulence')
  assert.equal(skillFlowSliceAtPoint(slices, 0, 0), null)
  assert.equal(skillFlowSliceAtPoint([], 10, 0), null)
})

check('仅追加攻击与毁伤优先，同级按原顺序，10% 也归其他', () => {
  const groups = damageComposition(analysis.lines, 'skill')
  assert.deepEqual(analysis.lines.map(groups.idFor), ['basic', 'followUp', 'turbulence', 'turbulence', 'destruction'])
  const merged = damageComposition(analysis.lines, 'skill', true)
  assert.equal(merged.slices.find(item => item.id === 'other').total, 30)
  assert.equal(merged.slices.reduce((sum, item) => sum + item.total, 0), 200)
  assert.equal(skillFlowDamageCrossRows(analysis.lines, merged).find(row => row.id === 'other').stagger, 20)
})

check('新记录读回保留标签顺序，旧记录保留原伤害', () => {
  const snapshot = captureSkillFlowDamageSnapshot(analysis, ['a', 'b'])
  const read = () => buildSkillFlowDamageAnalysisFromSnapshot(
    normalizeSkillFlowDamageSnapshot(JSON.parse(JSON.stringify(snapshot)), 200))
  const restored = read()
  assert.deepEqual(restored.lines[1].hit.skill.skillTypes, ['basic', 'followUp', 'destruction'])
  for (const line of snapshot.lines) delete line.skillTypes
  const legacy = read()
  assert.equal(legacy.total, 200)
  assert.equal(legacy.lines[0].hit.skill.skillTypes, undefined)
  const small = legacy.lines.map(line => ({ ...line, total: line.damageType === 'normal' ? 100 : 1 }))
  assert.equal(damageComposition(small, 'type', true).slices.find(slice => slice.id === 'other').total, 2)
})

let mounted
try {
  const f = eventFixture({ mode: 'ordinary', damageType: 'normal',
    effects: [
      createEmptyBuffEffect({ id: 'fixed', stat: 'atk', value: 500, enabledDefault: true, applyTarget: 'team' }),
      createEmptyBuffEffect({ id: 'bonus', stat: 'dmgBonus', value: 40, enabledDefault: true, applyTarget: 'team' }),
    ],
    skillDefinition: { multiplierMode: 'fixed', baseMult: 100 } })
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(f))
  const hits = [f.hits[0], { ...f.hits[1], count: 3 }]
  mounted = await mountStatsPanel({
    teamSlots: f.teamSlots, agents: f.agents, activeSlotIndex: 0, hits,
    slots: [{ prepared: [], flow: hits.map(h => ({ id: h.id })) }, { prepared: [], flow: [] }],
    hitDamages: { [hits[1].id]: runtime.getHitNumbers(hits[1]).total },
    buffAnalysisRuntime: runtime, buffEffects: f.items, flowGeneration: 1,
    resolveFlowProblem: () => '找不到招式或技能组 missing-skill',
  })
  assert.equal(mounted.one('.buffs-inline tbody'), null)
  mounted.one('.analysis-toggle').click()
  await mounted.settle()
  assert.match(mounted.one('.buffs-inline').textContent, /missing-skill/)
  assert.match(mounted.one('.buffs-inline').textContent, /未结算 1 段/)
  assert.equal(mounted.all('.buffs-inline .info-tip-host').length, 1)
  assert.match(mounted.one('.buffs-inline thead').textContent, /覆盖伤害/)
  assert.doesNotMatch(mounted.one('.buff-controls').textContent, /次命中|总伤/)
  await mounted.clickText('[aria-label="增益来源"] button', f.agents[0].name)
  await mounted.clickText('[aria-label="角色增益分类"] button', '角色增益')
  assert.equal(mounted.all('.buffs-inline tbody tr').length, 2)
  assert.deepEqual(mounted.all('.buff-effect-amount').map(el => el.textContent.trim()).sort(), ['+40%', '+500'])
  await mounted.clickText('.buff-select-all', '全选当前列表')
  assert.equal(mounted.all('.buff-select[aria-pressed="true"]').length, 2)
  await mounted.clickText('.buff-select-all', '取消当前全选')
  assert.equal(mounted.all('.buff-select[aria-pressed="true"]').length, 0)
  assert.equal(mounted.one('.arc-receipt'), null)
  await mounted.clickText('.buff-select-all', '全选当前列表')
  await mounted.settle()
  assert.match(mounted.one('.arc-receipt .buff-summary-head').textContent, /2 项增益合计/)
  await mounted.clickText('[aria-label="增益来源"] button', '其他来源')
  assert.equal(mounted.all('.buffs-inline tbody tr').length, 0)
  assert.equal(mounted.one('.buff-select-all').disabled, true)
  assert.match(mounted.one('.arc-receipt .buff-summary-head').textContent, /2 项增益合计/)
  assert.equal(mounted.all('.buff-result button').some(button => button.textContent.includes('试算所选')), false)
  check('当前流程合算两项，分别显示移除损失和加回提升', () => {
    assert.ok(mounted.one('.arc-receipt'))
    assert.match(mounted.one('.arc-receipt .arc-delta').textContent.replace(/\s+/g, ' '), /移除后全队伤害减少\s*[\d,]+/)
    assert.match(mounted.one('.arc-receipt').textContent.replace(/\s+/g, ' '), /当前 [\d,]+ → 移除后 [\d,]+/)
  })
  assert.match(mounted.one('.buff-percent-pair').textContent, /移除\s*−[\d.]+%\s*加回\s*\+[\d.]+%/)
  assert.equal(mounted.all('.arc-receipt button').length, 0)
  await mounted.setProps({ flowGeneration: 2 })
  assert.equal(mounted.one('.buffs-inline tbody'), null)
  mounted.unmount()
  mounted = await mountCalculatorComponent('FlowBuffAnalysis', {
    analysis: buildSkillFlowDamageAnalysis({
      slotCount: 2, hits: [hits[1]], slots: [{ flow: [hits[1]] }, { flow: [] }],
      hitDamages: { [hits[1].id]: runtime.getHitNumbers(hits[1]).total },
    }),
    team: f.agents, runtime, effects: f.items,
  })
  mounted.one('.arc-buff-open').click()
  await mounted.settle()
  check('新版弹窗复用多选试算界面，关闭不保留试算', () => {
    assert.equal(mounted.all('dialog .info-tip-host').length, 1)
    assert.equal(mounted.all('dialog tbody .buff-select').length, 2)
    mounted.one('dialog tbody .buff-select').click()
  })
  await mounted.settle()
  assert.equal(mounted.all('dialog tbody .buff-select[aria-pressed="true"]').length, 1)
  assert.ok(mounted.one('.arc-receipt .buff-percent-pair'))
  mounted.one('[aria-label="关闭增益分析"]').click()
  await mounted.settle()
  assert.equal(mounted.one('dialog'), null)
  mounted.one('.arc-buff-open').click()
  await mounted.settle()
  check('重新打开仅显示试算提示，不保留勾选或上次的结果', () => {
    assert.match(mounted.one('dialog .buff-placeholder').textContent, /选择增益即可查看伤害变化/)
    assert.equal(mounted.all('dialog .buff-select[aria-pressed="false"]').length, 2)
    assert.equal(mounted.one('dialog .buff-select[aria-pressed="true"]'), null)
    assert.equal(mounted.one('dialog .arc-receipt'), null)
    assert.equal(mounted.one('dialog .buff-percent-pair'), null)
  })
  mounted.unmount()
  mounted = await mountStatsPanel(fixture)
  check('真实组件有交叉表，默认没有筛选', () => {
    assert.ok(mounted.one('[aria-label="招式类型与失衡交叉分析"]'))
    assert.equal(mounted.one('[aria-label="当前招式筛选"]'), null)
  })
  await mounted.clickText('[aria-label="构成维度"] button', '招式类型')
  await mounted.clickLabel('筛选招式类型：追加攻击')
  assert.match(mounted.one('[aria-label="当前招式筛选"]').textContent, /命中 1 段/)
  mounted.one('.merge-small input').click()
  await mounted.settle()
  await mounted.clickLabel('筛选招式类型：其他')
  assert.match(mounted.one('[aria-label="当前招式筛选"]').textContent, /命中 2 段/)
  await mounted.clickLabel('其他 · 失衡期，筛选招式')
  assert.match(mounted.one('[aria-label="当前招式筛选"]').textContent, /命中 1 段/)
  await mounted.clickLabel('其他 · 失衡期，筛选招式')
  mounted.one('.merge-small input').click()
  await mounted.settle()
  await mounted.clickText('[aria-label="构成维度"] button', '伤害类型')
  assert.equal(mounted.one('[aria-label="当前招式筛选"]'), null)
  assert.ok(mounted.one('[aria-label="伤害类型与失衡交叉分析"]'))
  await mounted.clickLabel('筛选伤害类型：乱流')
  check('点击图例筛出乱流，并保留完整图表和分母', () => {
    assert.equal(mounted.all('.sf-analysis-table tbody > tr').length, 1)
    assert.ok(mounted.one('.sf-analysis-table').textContent.includes('70.00%'))
    assert.ok(mounted.one('.sf-analysis-table').textContent.includes('35.00%'))
    assert.ok(mounted.one('.sf-stats-pies').textContent.includes('200'))
    assert.equal(mounted.state.activeSlotIndex, 1)
  })
  check('选中的伤害类型对应柱体保持上浮，饼图也保持选中态', () => {
    const rows = mounted.all('.sf-analysis-bar-row')
    assert.equal(
      rows[0].querySelectorAll('.sf-analysis-bar > button[aria-pressed="true"]').length,
      1,
      '乱流只在角色甲这一行有一段',
    )
    assert.equal(
      rows[1].querySelectorAll('.sf-analysis-bar > button[aria-pressed="true"]').length,
      0,
      '角色乙没有乱流，不应上浮',
    )
    assert.equal(mounted.all('.sf-pie.is-selected').length, 1)
  })
  await mounted.clickLabel('筛选失衡状态：失衡期')
  check('状态与类型交集筛选', () => {
    assert.ok(mounted.one('.sf-analysis-table').textContent.includes('40.00%'))
    assert.ok(mounted.one('.sf-analysis-table').textContent.includes('20.00%'))
    assert.ok(mounted.one('[aria-label="当前招式筛选"]').textContent.includes('命中 1 段'))
  })
  await mounted.clickLabel('移除筛选：乱流')
  check('移除单项保留失衡条件', () => {
    assert.equal(mounted.all('.sf-analysis-table tbody > tr').length, 2)
    assert.ok(mounted.one('[aria-label="当前招式筛选"]').textContent.includes('失衡期'))
  })
  await mounted.clickText('.sf-analysis-filter-bar button', '清除全部筛选')
  await mounted.clickLabel('乱流 · 非失衡，筛选招式')
  check('交叉表单元格同时筛选类型和状态', () => {
    assert.ok(mounted.one('.sf-analysis-table').textContent.includes('30.00%'))
    assert.ok(mounted.one('.sf-analysis-table').textContent.includes('15.00%'))
  })
  await mounted.clickLabel('乱流 · 非失衡，筛选招式')
  check('再次点击同一交叉格取消筛选', () =>
    assert.equal(mounted.one('[aria-label="当前招式筛选"]'), null),
  )
  await mounted.clickLabel('筛选角色甲 · 乱流')
  check('角色条形片段切换分析范围，编辑者保持角色乙', () => {
    assert.ok(mounted.one('.sf-analysis-ranking h4').textContent.includes('角色甲'))
    assert.equal(mounted.state.activeSlotIndex, 1)
    assert.ok(mounted.one('.sf-stats-num.current').textContent.includes('100'))
  })
  await mounted.clickLabel('筛选失衡状态：失衡期')
  await mounted.clickText('.sf-analysis-scope button', '2 · 角色乙')
  check('筛选空结果有清除入口，不回落成全部招式', () => {
    assert.equal(mounted.one('.sf-analysis-table'), null)
    assert.ok(mounted.one('.sf-analysis-ranking').textContent.includes('没有符合当前筛选'))
    assert.ok(mounted.one('[aria-label="当前招式筛选"]'))
  })
  await mounted.setProps({ teamSlots: [{ agentId: 'new-a' }, { agentId: 'b' }] })
  check('编队换人时清除旧筛选', () =>
    assert.equal(mounted.one('[aria-label="当前招式筛选"]'), null),
  )
  mounted.unmount()

  const workspace = {
    section: 'stat', schemeId: 's1', flowId: 'f1',
    flows: [{ id: 'f1', name: '第一轮' }, { id: 'f2', name: '第二轮' }],
    scrollTop() {},
  }
  mounted = await mountStatsPanel({ ...fixture, workspace })
  check('新版默认显示实时总伤，记录库收起', () => {
    assert.equal(mounted.one('.arc-score strong').textContent, '200')
    assert.equal(mounted.one('dialog[aria-label="记录库"]').open, false)
    assert.equal(mounted.one('.sf-rec-scroll').style.display, 'none')
    assert.equal(mounted.one('.arc-tools [aria-haspopup="dialog"]').getAttribute('aria-expanded'), 'false')
  })
  await mounted.clickText('.arc-info .arc-switch button', '招式类型')
  mounted.one('.arc-info .merge-small input').click()
  await mounted.settle()
  assert.match(mounted.one('.arc-key').textContent, /其他/)
  mounted.all('.arc-legend button').find(button => button.textContent.includes('其他')).click()
  await mounted.settle()
  assert.match(mounted.one('.arc-filter').textContent, /30/)
  assert.equal(mounted.one('.arc-score strong').textContent, '200')
  mounted.one('.arc-info .merge-small input').click()
  await mounted.settle()
  await mounted.clickText('.arc-info .arc-switch button', '伤害类型')
  const disorder = mounted.all('.arc-legend button').find(button => button.textContent.includes('乱流'))
  assert.ok(disorder, '按名称选择乱流，排序不影响筛选')
  disorder.click()
  await mounted.settle()
  mounted.all('.arc-phases button').find(button => button.textContent.includes('失衡期')).click()
  await mounted.settle()
  check('新版类型与失衡筛选联动，不改变编辑角色与总伤', () => {
    assert.equal(mounted.all('button.arc-rank-row').length, 1)
    assert.equal(mounted.one('button.arc-rank-row strong').textContent, '40')
    assert.equal(mounted.one('.arc-score strong').textContent, '200')
    assert.equal(mounted.state.activeSlotIndex, 1)
  })
  mounted.one('button.arc-rank-row').click()
  await mounted.settle()
  check('逐招明细只展开所选范围的段', () => {
    assert.equal(mounted.all('.arc-hit').length, 1)
    assert.match(mounted.one('.arc-hit').textContent, /失衡期/)
  })
  await mounted.clickText('.arc-back', '返回构成')
  assert.ok(mounted.one('.arc-pie'))
  await mounted.clickText('.arc-tools button', '记录当前')
  await mounted.setProps({
    workspace: { ...workspace, flowId: 'f2' }, flowGeneration: 2,
    hitDamages: { ...fixture.hitDamages, b: 120 },
  })
  await mounted.clickText('.arc-toolbar nav button', '记录对比')
  check('切换流程后，刚保存的完整结果为基准，实时流程为对照', () => {
    assert.deepEqual(mounted.all('.sf-record-total strong').map(x => x.textContent), ['200', '220'])
    assert.match(mounted.one('.sf-record-selectors select').selectedOptions[0].textContent, /第一轮/)
  })
  mounted.one('.sf-record-selectors button').click()
  await mounted.settle()
  assert.deepEqual(mounted.all('.sf-record-total strong').map(x => x.textContent), ['220', '200'])
  await mounted.clickText('.arc-toolbar nav button', '流程伤害')
  mounted.one('.arc-tools button[aria-expanded]').click()
  await mounted.settle()
  assert.ok(mounted.one('dialog[open][aria-label="记录库"] .sf-rec-scroll'))
  mounted.one('.sf-rec-row[data-saved="true"]').click()
  await mounted.settle()
  check('查看历史快照不覆盖当前，再回到实时结果', () => {
    assert.equal(mounted.one('.arc-score strong').textContent, '200')
    assert.ok(mounted.one('.arc-live.frozen'))
    assert.equal(mounted.one('dialog[aria-label="记录库"]').open, false)
    assert.equal(mounted.one('.sf-rec-scroll').style.display, 'none')
    assert.equal(mounted.one('.arc-tools [aria-haspopup="dialog"]').getAttribute('aria-expanded'), 'false')
  })
  await mounted.clickText('.arc-snapshot button', '回到当前')
  assert.equal(mounted.one('.arc-score strong').textContent, '220')
  await mounted.setProps({ workspace: undefined })
  check('切回经典版使用同一份当前伤害', () => {
    assert.equal(mounted.one('.arc-analysis'), null)
    assert.equal(mounted.one('.sf-stats-num.team').textContent, '220')
  })
} finally {
  mounted?.unmount()
  await disposeStatsDomHarness()
}
console.log(`\n${passed} 项交叉分析与图表筛选回归通过（内存 DOM，不替代浏览器观感）`)
