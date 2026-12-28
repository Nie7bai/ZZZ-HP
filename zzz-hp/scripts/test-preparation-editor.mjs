import assert from 'node:assert/strict'
import test from 'node:test'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const { createPresetFlowEntries } = await import('@/utils/flowIds')
const dialog = window.HTMLDialogElement.prototype
dialog.showModal ??= function () { this.open = true }
dialog.close ??= function () { this.open = false }
const pinia = createPinia()
const store = useCalculatorBuffStore(pinia)
const agents = [{ id: 'a', name: '甲', element: '火' }]
store.presetSkills = ['A','B','C'].map(id => ({ id, name: id, source: 'preset', agentId: 'a', element: '火',
  damageType: 'normal', skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 100 }))
store.presetSkillGroups = [{ id: 'g', name: '连续技', source: 'preset', agentId: 'a',
  members: ['A','B','A'].map((skillId, order) => ({ skillId, order, count: order === 1 ? 3 : 1, includeInFlow: true })) }]
store.refreshPresetSkillGroups = async () => {}
let view, slotWrites
async function mount(prepared = [], flow = [], arcade = true) {
  view?.unmount()
  slotWrites = 0
  view = await mountCalculatorComponent('SkillFlowSection', {
    workspace: arcade ? { section: 'flow', flows: [], schemeId: 's', flowId: 'first', navigate() {} } : undefined,
    agents, teamSlots: [{ agentId: 'a' }, {}, {}], slots: [{ prepared, flow }, ...[1,2].map(() => ({ prepared: [], flow: [] }))],
    flowEditable: true, flowGeneration: 1, editedSlotIndex: 0, blankRows: [],
    'onUpdate:slots': value => { slotWrites++; view.state.slots = value },
  }, pinia)
}
const slot = () => view.state.slots[0]
async function click(selector) {
  const button = view.one(selector)
  assert.ok(button, selector)
  button.click()
  await view.settle()
}
try {
  await test('移除正在使用的准备项保留原出招', async () => {
    const flow = [{ id: 'r', skillId: 'A', skillSource: 'preset', ownerAgentId: 'a', count: 1, staggerPhase: 'normal', critMode: 'expected' }]
    const original = structuredClone(flow)
    await mount([{ id: 'p', skillId: 'A', skillSource: 'preset' }], flow)
    await click('.flow-stage-tab')
    await click('[aria-label="移除 A"]')
    assert.deepEqual(slot().prepared, [])
    assert.deepEqual(slot().flow, original)
  })
  await test('重复单加同一招式只准备一次', async () => {
    await mount()
    await click('.flow-stage-tab')
    await click('.add-prepared-btn')
    await click('.add-prepared-btn')
    assert.equal(slot().prepared.length, 1)
    await click('.af-library .af-foot button')
    assert.deepEqual(slot().prepared.map(item => item.skillId), ['A','B','C'])
    await click('.af-prepared .af-pill')
    await click('.af-prepared .mini-btn')
    await click('.af-prepared .mini-btn')
    assert.equal(new Set(slot().flow.map(entry => entry.id)).size, 2)
    const before = JSON.stringify(slot().flow)
    await click('.flow-stage-tab')
    await click('.af-prepared .af-foot button')
    assert.match(view.one('.scheme-confirm-msg').textContent, /所有流程.*不受影响/)
    await click('.scheme-confirm-ok')
    assert.deepEqual(slot().prepared, [])
    assert.equal(JSON.stringify(slot().flow), before)
  })
  await test('空准备列表直接插入预设', async () => {
    await mount()
    assert.match(view.text(), /连续技/, '流程页应展示可用预设')
    await click('.flow-preset-insert')
    assert.equal(slotWrites, 1, '首次向空槽插入预设应整批通知父级')
    assert.deepEqual(slot().flow.map(r => r.skillId), ['A','B','B','B','A'])
    assert.deepEqual(slot().prepared, [])
  })
  await test('预览按钮位于插入预设前，弹窗内按流程行只读展示且不可用成员标红', async () => {
    await mount()
    assert.equal(view.all('.flow-preset-preview-panel').length, 0, '默认不展开预览')
    const buttons = view.all('.flow-presets button').map(button => button.textContent.trim())
    const previewIndex = buttons.indexOf('预览')
    const insertIndex = buttons.indexOf('插入预设')
    assert.ok(previewIndex >= 0 && insertIndex > previewIndex, '预览按钮应在插入预设之前')
    await click('.flow-preset-preview-btn')
    let panel = view.one('.flow-preset-preview-panel')
    assert.ok(panel, '点击预览应打开弹窗')
    let summary = panel.querySelector('.flow-preset-preview-summary').textContent.replace(/\s+/g, ' ')
    assert.match(summary, /共 5 行 · 仅展示，不参与计算/)
    let rows = panel.querySelectorAll('.flow-preset-preview-list .sf-card')
    assert.equal(rows.length, 5)
    assert.deepEqual([...rows].map(row => row.querySelector('.sf-name')?.textContent.trim()), ['A', 'B', 'B', 'B', 'A'])
    assert.deepEqual([...rows].map(row => row.querySelector('.af-step')?.textContent.trim()),
      ['×1', '×1', '×1', '×1', '×1'])
    assert.ok([...rows].every(row => !row.classList.contains('sf-card--skip')))
    assert.equal(panel.querySelectorAll('.flow-preset-preview-list input, .flow-preset-preview-list button').length, 0,
      '预览只是展示，不提供可操作控件')
    view.one('[aria-label="关闭预设预览"]').click()
    await view.settle()
    assert.equal(view.all('.flow-preset-preview-panel').length, 0, '关闭后弹窗消失')

    const group = store.presetSkillGroups[0]
    store.presetSkillGroups = [{ ...group, members: [...group.members,
      { skillId: 'missing', order: 3, count: 2, includeInFlow: true }] }]
    await view.settle()
    await click('.flow-preset-preview-btn')
    panel = view.one('.flow-preset-preview-panel')
    summary = panel.querySelector('.flow-preset-preview-summary').textContent.replace(/\s+/g, ' ')
    assert.match(summary, /共 7 行/)
    assert.match(summary, /1 个成员不可用/)
    rows = panel.querySelectorAll('.flow-preset-preview-list .sf-card')
    assert.equal(rows.length, 7)
    assert.equal(panel.querySelectorAll('.flow-preset-preview-list .sf-card--skip').length, 2)
    assert.match(rows[5].textContent, /missing/)
    assert.match(rows[5].textContent, /招式不存在或不可用/)
    store.presetSkillGroups = [group]
  })
  await test('公共预设按当前角色元素校验，预览与插入拦截指向同一成员', async () => {
    const groups = store.presetSkillGroups
    const skills = store.presetSkills
    try {
      store.presetSkills = [...skills, { ...skills[0], agentId: '', id: 'ice', element: '冰' }]
      store.presetSkillGroups = [{ ...groups[0], agentId: '', members: [{ skillId: 'ice', count: 2, order: 0 }] }]
      for (const arcade of [true, false]) {
        await mount([], [], arcade)
        assert.equal(view.one('.flow-preset-insert').disabled, true)
        await click('.flow-preset-preview-btn')
        const panel = document.querySelector('.flow-preset-preview-panel')
        assert.match(panel.querySelector('[role="alert"]').textContent, /第 1 个成员.*不适用于该角色/)
        assert.match(panel.querySelector('.flow-preset-preview-summary').textContent, /1 个成员不可用/)
        assert.equal(panel.querySelectorAll('.sf-card--skip').length, 2)
        assert.equal(slotWrites, 0)
      }
    } finally {
      store.presetSkills = skills
      store.presetSkillGroups = groups
    }
  })
  await test('组栏允许移除整组并保留组外出招', async () => {
    await mount([], [
      { id: 'g1', skillId: 'A', skillSource: 'preset', ownerAgentId: 'a', count: 1, staggerPhase: 'normal', critMode: 'expected', editorGroupId: 'grp' },
      { id: 'g2', skillId: 'B', skillSource: 'preset', ownerAgentId: 'a', count: 1, staggerPhase: 'normal', critMode: 'expected', editorGroupId: 'grp' },
      { id: 'solo', skillId: 'C', skillSource: 'preset', ownerAgentId: 'a', count: 1, staggerPhase: 'normal', critMode: 'expected' },
    ])
    await click('.flow-group-remove')
    assert.deepEqual(slot().flow.map(row => row.id), ['solo'])
  })
  await test('预设重复插入各自编组，删除模板和解散不改变出招', async () => {
    const prep = [{ id: 'p', skillId: 'C', skillSource: 'preset' }]
    const group = store.presetSkillGroups[0]
    store.presetSkillGroups = [{ ...group, id: 'other', agentId: 'other' }, group]
    await mount(prep)
    assert.equal(view.all('.flow-presets option').length, 1)
    await click('.flow-preset-insert')
    await click('.flow-preset-insert')
    assert.equal(slotWrites, 2)
    const entries = slot().flow
    assert.deepEqual(entries.map(r => r.skillId), ['A','B','B','B','A','A','B','B','B','A'])
    assert.equal(new Set(entries.map(r => r.id)).size, 10)
    assert.equal(new Set(entries.map(r => r.editorGroupId)).size, 2)
    assert.ok(entries.every(r => r.editorGroupId && r.count === 1 && r.skillSource === 'preset' &&
      r.ownerAgentId === 'a' && !('preparedId' in r) && !('skillGroupId' in r)))
    const snapshot = JSON.parse(JSON.stringify(entries))
    store.presetSkillGroups = []
    await view.settle()
    assert.deepEqual(slot().flow, snapshot)
    assert.equal(view.all('.flow-editor-group').length, 2)
    await click('.flow-group-dissolve')
    for (const row of snapshot.slice(0, 5)) delete row.editorGroupId
    assert.deepEqual(slot().flow, snapshot)
    assert.deepEqual(slot().prepared.map(p => p.skillId), ['C'])
    store.presetSkillGroups = [group]
  })
  await test('编号冲突重试，无法分配时不写入', () => {
    const create = generate => createPresetFlowEntries(store.presetSkillGroups[0], store.findSkill, 'a', '火',
      new Set(['blank', 'second-slot']), new Set(['g']), generate)
    const ids = ['g', 'new-group', 'blank', 'second-slot', 'a', 'a', 'b', 'c', 'd', 'e']
    const entries = create(() => ids.shift())
    assert.deepEqual(entries.map(r => r.id), ['a','b','c','d','e'])
    assert.ok(entries.every(r => r.editorGroupId === 'new-group'))
    assert.throws(() => create(() => 'collision'), /唯一编号/)
  })
  await test('缺归属的异常行用所属槽位显示默认角色', async () => {
    const skill = store.presetSkills[0]
    const previous = skill.damageType
    try {
      skill.damageType = 'disorder'
      await mount([], [{ id: 'without-owner', skillId: 'A', skillSource: 'preset', count: 1 }])
      await click('.sf-list--flow .af-name')
      assert.deepEqual(Array.from(view.host.querySelectorAll('.agent-row select'), select =>
        select.selectedOptions[0]?.textContent), ['默认（甲）', '默认（甲）'])
    } finally { skill.damageType = previous }
  })
  await test('读取期间切换流程、模板变更或失效都不写入', async () => {
    await mount()
    const pending = Promise.withResolvers()
    store.refreshPresetSkillGroups = () => pending.promise
    await click('.flow-preset-insert')
    await view.setProps({ flowGeneration: 2 })
    pending.resolve()
    await view.settle()
    assert.match(view.text(), /流程已切换/)
    assert.deepEqual(slot().flow, [])
    store.refreshPresetSkillGroups = async () => { store.presetSkillGroups[0].members[1].count++ }
    await click('.flow-preset-insert')
    assert.match(view.text(), /预设已变更/)
    assert.deepEqual(slot().flow, [])
    store.refreshPresetSkillGroups = async (options) => { if (options?.refreshSkills) store.presetSkills = store.presetSkills.filter(s => s.id !== 'B') }
    await click('.flow-preset-insert')
    assert.match(view.text(), /连续技.*第 2 个成员.*B.*不可用/)
    assert.equal(view.one('.flow-preset-insert').disabled, true)
    assert.equal(slotWrites, 0)
    assert.deepEqual(slot().flow, [])
  })
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
