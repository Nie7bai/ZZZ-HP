// 只验证 1E 资料库的查询与交互，不接入计算或存档。
import assert from 'node:assert/strict'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const prototype = window.HTMLDialogElement.prototype
prototype.showModal ??= function () { this.open = true }
prototype.close ??= function () { this.open = false }

const buff = (stat, applyTarget = 'team') => ({ id: stat, kind: 'fixed', stat, value: 12, applyTarget })
const pack = (...effects) => ({ effectBlocks: [{ id: 'same', name: '效果组', note: '说明原文', effects }] })
const agents = [
  { id: 'a', name: '一号', profession: '防护', element: '电', supportNeeds: ['critDmg'],
    mindscapeNotes: ['', '第一影注释'], mindscapeBuffs: [
      pack(buff('sharpenCritDmgBonus')), pack(buff('reduceDefense'), buff('critDmg')),
      pack({ ...buff('atk'), kind: 'stacked', valuePerStack: 20, maxStacks: 3 }), pack(),
    ] },
  { id: 'b', name: '二号', profession: '锋御', element: '火', supportNeeds: [], mindscapeBuffs: [] },
]
const wengines = [{ id: 'none' }, { id: 'w', name: '锋御音擎', rarity: 'S', profession: '锋御',
  baseDef: 400, advancedStats: { externalDefPercent: 48 }, fixedBuffs: pack(buff('def')),
  refinementBuffs: [pack(buff('critRate', 'self')), pack(buff('critDmg', 'self'))] }]
const bangboos = [{ id: 'none' }, { id: 'p', name: '测试布', effects: [buff('penRate')], refinementEffects: [[buff('resPen')]] }]
const driveDiscs = ['d', 'pair'].map(id => ({
  id, name: id, twoPieceNote: '两件注释', fourPieceNote: '四件注释',
  twoPieceEffects: [buff('critRate')], fourPieceBuffs: pack(buff('mastery')),
}))
const props = { agents, wengines, bangboos, driveDiscs, active: 0, bangbooId: 'p', bangbooRefine: 1,
  slots: [{ agentId: 'a', rank: 1, wengineId: 'w', wengineRefine: 2,
    fourPieceDriveDiscId: 'd', twoPieceDriveDiscId: 'none', discBuild: { extraPairs: ['pair'] } }] }
const original = JSON.stringify(props)
let view
async function click(selector, text) {
  const item = view.all(selector).find(b => text == null || b.textContent.trim() === text)
  assert.ok(item, selector + ' ' + (text ?? ''))
  item.click()
  await view.settle()
}
async function input(selector, text) {
  const field = view.one(selector)
  field.value = text
  field.dispatchEvent(new window.Event('input', { bubbles: true }))
  await view.settle()
}
async function select(selector, value) {
  const field = view.one(selector)
  field.value = value
  field.dispatchEvent(new window.Event('change', { bubbles: true }))
  await view.settle()
}
const tab = name => click('.ref-toolbar nav button', name)
const length = selector => view.all(selector).length
try {
  view = await mountCalculatorComponent('ArcadeReference', props)
  assert.equal(length('.ref-item'), 2)
  view.one('.ref-entries').scrollTop = 37
  await tab('邦布')
  await tab('角色')
  assert.equal(view.one('.ref-entries').scrollTop, 37)
  await click('#ref-filters .ref-chips button', '锋御')
  assert.equal(length('.ref-item'), 1)
  assert.match(view.one('.ref-id').textContent, /二号/)
  await click('#ref-filters footer button', '清除条件')
  assert.equal(length('.ref-effect'), 3)
  await click('.ref-ranks input')
  assert.equal(length('.ref-effect'), 2)
  await click('.ref-track button', '2')
  assert.match(view.one('.ref-effects').textContent, /20\/层/)
  await click('.ref-track button', '3')
  assert.equal(length('.ref-only-note'), 1)
  await click('.ref-block-title button')
  assert.match(view.one('.ref-notes').textContent, /说明原文/)
  await click('.ref-notes .arc-dismiss')
  await click('.ref-scope')
  assert.equal(length('.ref-item'), 1)
  await tab('音擎')
  assert.match(view.one('.ref-overview').textContent, /基础防御 400/)
  assert.equal(length('.ref-item'), 1)
  assert.equal(length('.ref-effect'), 2)
  await click('.ref-track button', '固定')
  assert.equal(length('.ref-effect'), 1)
  await click('.ref-track button', '精 2')
  await tab('邦布')
  assert.equal(length('.ref-item'), 1)
  assert.equal(length('.ref-effect'), 2)
  await tab('驱动盘')
  assert.equal(length('.ref-item'), 2)
  await click('.ref-track button', '2 件套')
  assert.equal(length('.ref-effect'), 1)
  await tab('角色')
  assert.equal(view.one('.ref-track button[aria-pressed=true]').textContent.trim(), '3')
  await click('.ref-track button', '1')
  await click('.ref-value')
  assert.equal(length('.ref-hit'), 1)
  assert.match(view.one('.ref-hit').textContent, /防御力降低/)
  await click('.ref-facet[aria-pressed=true]')
  await input('.ref-results input', '爆伤')
  assert.equal(length('.ref-hit'), 2)
  await select('.ref-fields select[aria-label="精炼等级"]', '1')
  assert.equal(length('.ref-hit'), 1)
  await select('.ref-fields select[aria-label="精炼等级"]', '0')
  await click('.ref-facet')
  assert.equal(view.one('.ref-results input').value, '爆伤')
  await click('.ref-facet')
  assert.equal(length('.ref-hit'), 2)
  assert.ok(view.all('.ref-hit').every(b => !b.textContent.includes('锐爆')))
  await click('.ref-fields .ref-chips button', '自身')
  assert.match(view.one('.ref-hit').textContent, /锋御音擎/)
  await click('.ref-fields .ref-chips button', '自身')
  view.one('.ref-hits').scrollTop = 29
  await click('.ref-hit')
  await click('[aria-label="下一个来源"]')
  assert.match(view.one('.ref-source-layer .ref-id').textContent, /锋御音擎/)
  assert.match(view.one('.ref-match').textContent, /暴击伤害/)
  await click('.ref-return')
  assert.equal(view.one('.ref-hits').scrollTop, 29)
  await click('.ref-categories button', '角色')
  assert.equal(length('.ref-hit'), 1)
  await click('.ref-hit')
  assert.match(view.one('.ref-match').textContent, /暴击伤害/)
  assert.equal(view.one('.ref-source-layer .ref-track [aria-pressed=true]').textContent.trim(), '1')
  await click('.ref-source-layer .ref-note-btn')
  assert.match(view.one('.ref-notes').textContent, /第一影注释/)
  await click('.ref-notes .arc-dismiss')
  await click('.ref-return')
  assert.equal(length('.ref-source-layer'), 0)
  await tab('音擎')
  await tab('增益检索')
  assert.equal(view.one('.ref-results input').value, '爆伤')
  await input('.ref-results input', '减防')
  assert.equal(length('.ref-hit'), 1)
  await input('.ref-results input', '不存在')
  assert.equal(length('.ref-hit'), 0)
  await click('.ref-results .ref-empty button')
  assert.ok(length('.ref-hit') > 2)
  await click('.ref-results-footer .ref-note-btn')
  assert.match(view.one('.ref-help').textContent, /影画与精炼/)
  await click('.ref-help .arc-dismiss')
  assert.equal(JSON.stringify(props), original)
  console.log('1E 资料库通过 · 四类查阅、队内筛选、等级隔离、注释、反查定位和返回')

  view.unmount()
  view = null
  const { registerSkillTargetIconLookup } = await import('../src/utils/skillTargetIcons.ts')
  const { registerSkillNameLookup } = await import('../src/utils/buffEffect.ts')
  registerSkillNameLookup(id => (id === 'sk-a' ? '测试招式' : undefined))
  registerSkillTargetIconLookup(id => (id === 'sk-a'
    ? { damageType: 'normal', skillTypes: ['basic'], element: '火' }
    : undefined))
  view = await mountCalculatorComponent('ReferenceDetail', {
    entry: {
      kind: 'agent', id: 'icon-test', name: '测试角色', avatar: null, meta: '火 · 锋御', summary: '未设置',
      groups: [{
        rank: 0, note: '',
        blocks: [{
          id: 'icon-block', name: '核心被动',
          effects: [{
            id: 'icon-effect', kind: 'fixed', stat: 'critDmg', value: 20, applyTarget: 'self',
            skillTargets: [
              { kind: 'skill', skillId: 'sk-a' },
              { kind: 'skillType', skillType: 'basic' },
            ],
          }],
        }],
      }],
    },
    rank: 0, cumulative: false,
    'onUpdate:rank': value => { view.state.rank = value },
    'onUpdate:cumulative': value => { view.state.cumulative = value },
  })
  await view.settle()
  await click('.ref-range')
  assert.equal(length('.ref-skill-list li'), 2)
  assert.equal(length('.ref-skill-list li .skill-type-icon'), 2)
  assert.match(view.one('.ref-skill-list').textContent, /测试招式/)
  assert.match(view.one('.ref-skill-list').textContent, /普通攻击/)
  console.log('1E 资料库适用招式弹层：指定招式与类型都有图标')
} finally {
  view?.unmount()
  await disposeStatsDomHarness()
}
