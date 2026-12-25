import assert from 'node:assert/strict'
import test from 'node:test'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const { resolveFlow, resolveEventElement } = await import('@/utils/resolvedHit')
const { duplicateFlowSlots, flowArchiveForStorage, splitSharedPreparation, slotsWithSharedPreparation } =
  await import('@/utils/skillFlowVariants')
const dialog = window.HTMLDialogElement.prototype
dialog.showModal ??= function () { this.open = true }
dialog.close ??= function () { this.open = false }
const agents = ['a', 'b', 'c'].map((id, i) => ({ id, name: ['甲','乙','丙'][i], element: '火' }))
const teamSlots = agents.map(agent => ({ agentId: agent.id }))
const pinia = createPinia()
const store = useCalculatorBuffStore(pinia)
const basic = { id: 'basic', name: '普攻', source: 'preset', agentId: 'a', element: '火',
  damageType: 'normal', skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 100 }
store.presetSkills = [basic, { ...basic, id: 'dual', name: '异放', damageType: 'anomalyRelease' }]
const prepared = [{ id: 'p', skillSource: 'preset', skillId: 'basic' }, { id: 'q', skillSource: 'preset', skillId: 'basic', alias: '普攻二' },
  { id: 'x', skillSource: 'preset', skillId: 'dual', anomalyPowerAgentId: 'a', triggerAgentId: 'a' }]
const row = (id, patch = {}) => ({ id, preparedId: 'p', ownerAgentId: 'a', count: 1,
  staggerPhase: 'normal', critMode: 'expected', ...patch })
const slotsFor = (flow, second = []) => duplicateFlowSlots([
  { prepared, flow }, { prepared, flow: second }, { prepared: [], flow: [] },
])
const workspace = { section: 'flow', flows: [], schemeId: 's', flowId: 'first', navigate() {} }
let view
const slots = () => view.state.slots
const rows = () => slots()[view.state.editedSlotIndex].flow
const hits = () => resolveFlow({ slots: slots(), teamSlots, findSkill: store.findSkill }).hits
const card = index => view.all('.sf-list--flow .sf-card:not(.af-blank)')[index]
const groups = () => view.all('.flow-editor-group')
const field = (key, i = 0) => groups()[i]?.querySelector('select[data-field="' + key + '"]')
const mixed = key => field(key).selectedOptions[0]?.disabled
async function click(node, label) {
  assert.ok(node && !node.disabled, label ?? '操作应当可用')
  node.click()
  await view.settle()
}
async function select(...indices) {
  for (const i of indices) await click(card(i)?.querySelector('input.flow-pick'), '普通出招可逐行勾选成组')
}
const create = () => click(view.one('.flow-group-create'))
const append = (i = 0) => click(groups()[i].querySelector('.flow-group-append'))
const dissolve = (i = 0) => click(groups()[i].querySelector('.flow-group-dissolve'))
async function set(control, value) {
  assert.ok(control)
  control.value = value
  assert.equal(control.value, value)
  control.dispatchEvent(new Event('change', { bubbles: true }))
  await view.settle()
}
async function mount(slots, arcade = true) {
  view?.unmount()
  view = await mountCalculatorComponent('SkillFlowSection', {
    workspace: arcade ? workspace : undefined, agents, teamSlots, slots, flowEditable: true,
    flowGeneration: 1, editedSlotIndex: 0, blankRows: [],
    'onUpdate:slots': value => { view.state.slots = value },
    'onUpdate:blankRows': value => { view.state.blankRows = value },
    'onUpdate:editedSlotIndex': value => { view.state.editedSlotIndex = value },
  }, pinia)
}
async function ordinary(arcade) {
  const original = [row('A'), row('B', { preparedId: 'q', staggerPhase: 'stagger' }),
    row('A3', { buffOverrides: { disabledEffectIds: ['extra'] } }), row('C'), row('D')]
  await mount(slotsFor(original), arcade)
  const before = hits()
  await select(0, 1)
  await create()
  assert.equal(groups().length, 1)
  const id = rows()[0].editorGroupId
  assert.ok(id && rows()[1].editorGroupId === id)
  assert.deepEqual(rows(), original.map((entry, i) => i < 2 ? { ...entry, editorGroupId: id } : entry))
  assert.deepEqual(hits(), before)
  assert.ok(mixed('staggerPhase'))
  assert.match(groups()[0].textContent, /失衡不同/)
  assert.equal(field('elementOverride').value, '')
  assert.ok(!mixed('elementOverride'))
  assert.equal(field('anomalyPowerAgentId'), null)
  assert.equal(field('triggerAgentId'), null)
  assert.ok(card(0).querySelector('input.sf-count'))
  assert.ok(card(2).querySelector('input.sf-count'))
  await set(field('staggerPhase'), 'stagger')
  assert.doesNotMatch(groups()[0].textContent, /失衡不同/)
  assert.equal(field('staggerPhase').value, 'stagger')
  const phase = () => card(1).querySelector(arcade ? '.af-phase' : '.sf-stagger input')
  await click(phase())
  assert.ok(mixed('staggerPhase'))
  assert.deepEqual(rows().slice(0, 2).map(r => r.staggerPhase), ['stagger', 'normal'])
  await click(phase())
  await click(card(0).querySelector(arcade ? '.af-name' : '.mini-btn'))
  await set(document.querySelector('.detail-element-select'), '火')
  await click(document.querySelector('[aria-label="关闭详情"]'))
  assert.deepEqual(hits().slice(0, 2).map(h => resolveEventElement(h, agents)), ['火', '火'])
  assert.ok(mixed('elementOverride'))
  assert.match(groups()[0].textContent, /元素不同/)
  assert.equal(field('staggerPhase').value, 'stagger')
  await set(field('elementOverride'), '')
  assert.ok(!mixed('elementOverride'))
  assert.ok(!('elementOverride' in rows()[0]))
  await select(3, 4)
  await append()
  assert.deepEqual(rows().map(r => r.staggerPhase), ['stagger','stagger','normal','normal','normal'])
  assert.ok(mixed('staggerPhase'))
  await click(card(0).querySelector('.flow-group-leave'))
  await click(card(4).querySelector('.mini-btn.danger'))
  await set(field('elementOverride'), '冰')
  assert.deepEqual(rows().map(r => [r.id, r.elementOverride]), [['A', undefined], ['B','冰'], ['A3',undefined], ['C','冰']])
  assert.deepEqual(rows()[2], original[2])
  const grouped = duplicateFlowSlots(slots())[0].flow
  const finalHits = hits()
  await dissolve()
  for (const r of grouped) delete r.editorGroupId
  assert.deepEqual(rows(), grouped)
  assert.deepEqual(hits(), finalHits)
  assert.equal(groups().length, 0)
  console.log('PASS K1 真实勾选、批改、详情单改、追加、撤出、删除、解散', arcade ? '1E' : '经典')
}
async function anomaly() {
  const exception = { disabledEffectIds: ['e'], stacksByEffectId: { s: 3 } }
  const original = [row('X', { preparedId: 'x', anomalyPowerAgentId: 'a', triggerAgentId: 'b', buffOverrides: exception }),
    row('Y', { preparedId: 'x', anomalyPowerAgentId: 'c', triggerAgentId: 'a' }),
    row('Z'), row('W', { preparedId: 'x' })]
  await mount(slotsFor(original))
  const actors = () => hits().map(h => [h.anomalyPowerAgentId, h.triggerAgentId])
  const editActor = async (index, role, id) => {
    await click(card(index).querySelector('.af-name'))
    await set(view.all('.agent-row select')[role], id)
    await click(view.one('[aria-label="关闭详情"]'))
  }
  await select(0,1,2)
  await create()
  const provider = 'anomalyPowerAgentId'
  const trigger = 'triggerAgentId'
  assert.ok(mixed(provider) && mixed(trigger))
  assert.match(groups()[0].textContent, /异常强度提供者不同.*触发者不同/)
  await set(field(provider), 'b')
  assert.ok(!mixed(provider) && mixed(trigger))
  assert.equal(field(provider).value, 'b')
  assert.deepEqual(actors().slice(0,2), [['b','b'],['b','a']])
  await set(field(trigger), 'c')
  assert.doesNotMatch(groups()[0].textContent, /不同/)
  assert.equal(field(trigger).value, 'c')
  assert.deepEqual(actors(), [['b','c'],['b','c'],[null,null],['a','a']])
  const batched = hits()
  assert.ok(!(provider in rows()[2]) && !(trigger in rows()[2]))
  assert.deepEqual(rows()[3], original[3])
  assert.deepEqual(slots()[0].prepared, prepared)
  await editActor(1, 1, 'a')
  assert.ok(mixed(trigger) && !mixed(provider))
  assert.equal(rows()[0].triggerAgentId, 'c')
  assert.deepEqual(rows()[0].buffOverrides, exception)
  await set(field('elementOverride'), '冰')
  await set(field('elementOverride'), '')
  await set(field(provider), '')
  await set(field(trigger), '')
  for (const r of rows()) assert.ok(!(provider in r) && !(trigger in r) && !('elementOverride' in r))
  Object.assign(slots()[0].prepared[2], { anomalyPowerAgentId: 'c', triggerAgentId: 'b' })
  await view.settle()
  assert.equal(field(provider).value, '')
  assert.deepEqual(actors(), [['c','b'],['c','b'],[null,null],['c','b']])
  Object.assign(slots()[0].prepared[2], prepared[2])
  for (const i of [0, 1]) {
    await editActor(i, 0, 'b')
    await editActor(i, 1, 'c')
  }
  assert.deepEqual(hits(), batched)
  console.log('PASS K2 双代理人分别混合、逐项批改、仅改适用成员、单改等效、清除覆盖随默认')
}

async function counts() {
  const input = [row('A'), row('B'), row('C'), row('zero', { count: 0 }), row('two', { count: 2 })]
  await mount(slotsFor(input))
  const before = hits()
  await select(3, 4)
  await create()
  assert.equal(groups().length, 1)
  const id = rows()[3].editorGroupId
  assert.ok(id && rows()[4].editorGroupId === id)
  assert.deepEqual(rows().slice(3, 5).map(r => r.count), [0, 2])
  assert.deepEqual(hits(), before)
  const countInput = card(4).querySelector('input.sf-count')
  assert.ok(countInput, '组内行仍可改次数')
  countInput.value = '3'
  countInput.dispatchEvent(new Event('change', { bubbles: true }))
  await view.settle()
  assert.equal(rows()[4].count, 3)
  assert.equal(rows()[4].editorGroupId, id)
  assert.equal(hits().find(hit => hit.id === 'two')?.count, 3)
  await select(2)
  await append()
  assert.equal(rows()[2].editorGroupId, id)
  assert.deepEqual(rows().map(r => r.id), ['A', 'B', 'C', 'zero', 'two'])
  assert.ok(view.one('.flow-group-create').disabled)
  assert.deepEqual(hits().map(hit => hit.count), [1, 1, 1, 0, 3])
  await click(card(3).querySelector('.danger'))
  assert.equal(groups().length, 1)
  await click(card(3).querySelector('.danger'))
  assert.equal(groups().length, 1)
  await click(card(2).querySelector('.danger'))
  assert.equal(groups().length, 0, '删除末组成员后组自动清理')
  assert.deepEqual(rows().map(r => r.id), ['A', 'B'])
  console.log('PASS K3 多次数与零次数出招可成组、追加，组内可改次数且不影响整组身份')
}

async function collapse() {
  const original = [row('A'), row('B', { preparedId: 'x' }), row('C')]
  await mount(slotsFor(original))
  await select(0, 1)
  await create()
  const toggle = () => groups()[0].querySelector('.flow-group-toggle')
  const toggleText = () => toggle().textContent.trim()
  assert.equal(toggleText(), '收起')
  assert.equal(toggle().getAttribute('aria-expanded'), 'true')
  await click(toggle())
  assert.equal(toggleText(), '展开')
  assert.equal(toggle().getAttribute('aria-expanded'), 'false')
  assert.equal(card(0).style.display, 'none')
  assert.equal(card(1).style.display, 'none')
  assert.notEqual(card(2).style.display, 'none')
  assert.equal(groups().length, 1)
  await click(toggle())
  assert.equal(toggleText(), '收起')
  assert.notEqual(card(0).style.display, 'none')
  assert.notEqual(card(1).style.display, 'none')
  await click(toggle())
  await select(2)
  await append()
  assert.equal(toggleText(), '收起', '追加到收起的组后自动展开')
  assert.notEqual(card(2).style.display, 'none')
  await click(toggle())
  await dissolve()
  assert.equal(groups().length, 0)
  console.log('PASS K11 组内收放保留组栏，展开/收起切换，追加自动展开')
}

async function drag(groupIndex, seam, groupHeight = 0, gap = 0) {
  const grip = groups()[groupIndex].querySelector('.flow-group-grip')
  assert.equal(grip.draggable, true)
  const list = view.one('.sf-list--flow')
  let top = 0
  for (const el of list.children) {
    const height = el.matches('.sf-card') ? 30 : el.matches('.flow-editor-group') ? groupHeight : gap
    const rect = { top, bottom: top + height, height }
    el.getBoundingClientRect = () => rect
    top += height
  }
  const target = list.querySelectorAll('.sf-insert-slot')[seam]
  const dispatch = (node, type) => node.dispatchEvent(new MouseEvent(type,
    { bubbles: true, cancelable: true, clientY: target.getBoundingClientRect().top + gap / 2 }))
  assert.equal(dispatch(grip, 'dragstart'), true)
  await view.settle()
  assert.equal(dispatch(list, 'dragover'), false)
  await view.settle()
  assert.ok(target.classList.contains('is-active'), '高亮必须跟随真实插入缝')
  assert.equal(dispatch(list, 'drop'), false)
  dispatch(grip, 'dragend')
  await view.settle()
}
async function moveAndCopy() {
  const flow = [row('X', { preparedId: 'x', buffOverrides: { disabledEffectIds: ['off'] } }),
    row('Y', { preparedId: 'x', triggerAgentId: 'b' }), row('Z'), row('T')]
  await mount(slotsFor(flow))
  await select(0,1)
  await create()
  const [x,y,z,t] = duplicateFlowSlots(slots())[0].flow
  await drag(0,4)
  assert.deepEqual(rows(), [z,t,x,y])
  const copy = duplicateFlowSlots(slots())
  await dissolve()
  const archive = splitSharedPreparation(flowArchiveForStorage({ activeId: 'main', variants: [
    { id: 'main', name: '原套', kind: 'editable', slots: slots() },
    { id: 'copy', name: '副本', kind: 'editable', slots: copy },
  ] }, [prepared, prepared, []]))
  const variants = archive.archive.variants
  const reopen = async (index, flowGeneration) => {
    await view.setProps({ slots: slotsWithSharedPreparation(variants[index].slots, archive.prepared), flowGeneration })
  }
  await reopen(0, 2)
  assert.equal(groups().length, 0)
  assert.deepEqual(rows(), [z, t, ...flow.slice(0,2)])
  await click(card(2).querySelector('.af-phase'))
  await select(0)
  await reopen(1, 3)
  assert.ok(view.one('.flow-group-create').disabled)
  assert.deepEqual(rows(), [z,t,x,y])
  assert.equal(groups().length, 1)
  await set(field('elementOverride'), '冰')
  await reopen(0, 4)
  assert.equal(rows()[2].staggerPhase, 'stagger')
  assert.ok(!rows()[2].elementOverride)
  assert.deepEqual(rows()[2].buffOverrides, flow[0].buffOverrides)
  console.log('PASS K2 拖动整组至末尾，复制、解散、保存格式重开、切换编辑不串改')
}

async function separateGroups() {
  const member = (id, editorGroupId, staggerPhase = 'normal') => row(id, { editorGroupId, staggerPhase })
  const other = [member('U','g','stagger'), member('V','g')].map(r => ({ ...r, ownerAgentId: 'b' }))
  const h = [member('H1','h','stagger'), member('H2','h','stagger')]
  await mount(slotsFor([member('G1','g'), ...h, member('G2','g'), row('out')], other))
  assert.equal(groups().length, 2)
  assert.notEqual(card(0).querySelector('.flow-group-leave').textContent, card(1).querySelector('.flow-group-leave').textContent)
  assert.equal(field('staggerPhase').value, 'normal')
  assert.equal(field('staggerPhase',1).value, 'stagger')
  await set(field('staggerPhase'), 'stagger')
  await select(4)
  await view.setProps({ editedSlotIndex: 1 })
  assert.equal(groups().length, 1)
  assert.ok(mixed('staggerPhase'))
  assert.ok(view.one('.flow-group-create').disabled)
  await view.setProps({ editedSlotIndex: 0, blankRows: [
    { id: 'blank', slotIndex: 0, after: 1, note: '备注' },
    { id: 'other', slotIndex: 1, after: 1, note: '保留' },
  ] })
  assert.equal(field('staggerPhase').value, 'stagger')
  assert.equal(view.one('.af-blank .flow-pick'), null)
  await set(field('elementOverride'), '冰')
  await drag(0,6)
  assert.deepEqual(rows().map(r => r.id), ['H1','H2','out','G1','G2'])
  assert.equal(view.state.blankRows.find(r => r.id === 'blank').after, 0)
  assert.equal(view.state.blankRows.find(r => r.id === 'other').after, 1)
  await dissolve(1)
  assert.deepEqual(rows().slice(0,2), h)
  assert.deepEqual(rows().slice(-2).map(r => [r.editorGroupId, r.elementOverride]), [[undefined,'冰'],[undefined,'冰']])
  assert.deepEqual(slots()[1].flow, other)
  await view.setProps({ editedSlotIndex: 1 })
  assert.ok(mixed('staggerPhase'))
  console.log('PASS K6 同号跨槽、同槽多组、非相邻成员和空白行')
}
async function unavailableFlows() {
  const { normalizeSingleFlow, flowVariantRecoveryFile } = await import('@/utils/skillFlowVariants')
  const source = '本机工作草稿'
  const raw = slotsFor([row('old')])
  raw[0].prepared[0].skillGroupId = 'legacy-g'
  const archive = normalizeSingleFlow(raw)
  assert.equal(archive.activeId, null)
  for (const arcade of [true, false]) {
    let file
    const controls = await mountCalculatorComponent('SkillFlowVariantControls', {
      archive, busy: false, viewing: true, arcade, source,
      onRecover: variant => { file = JSON.parse(flowVariantRecoveryFile(variant, source)) },
    })
    try {
      assert.match(controls.text(), /不可用/)
      await click(controls.one(arcade ? '.af-recovery' : 'summary'))
      assert.match(controls.text(), /旧技能组.*自行重建.*legacy-g/)
      await click(controls.one('.variant-isolated button'))
      assert.equal(file.source, source)
      assert.deepEqual(file.raw.slots, raw)
    } finally {
      controls.unmount()
    }
  }
  console.log('PASS K5 两种布局无可编辑流程仍可取回旧组原文')
}
try {
  await ordinary(true)
  await ordinary(false)
  await anomaly()
  await counts()
  await collapse()
  await moveAndCopy()
  await separateGroups()
  await unavailableFlows()
  for (const arcade of [true, false]) {
    await test('旧档同号异源的招式不能用预设代替、回填代理人或显示成已准备 ' + arcade, async () => {
      const slots = slotsFor([row('old')])
      slots[0].prepared = [{ id: 'p', skillId: 'dual', skillSource: 'custom' }]
      await mount(slots, arcade)
      await view.settle()
      assert.deepEqual(view.state.slots[0].prepared, slots[0].prepared)
      assert.match(card(0).textContent, /来源冲突.*dual/)
      assert.doesNotMatch(card(0).textContent, /异放/)
    })
    await test('组栏换行后按真实缝定位 ' + arcade, async () => {
      const member = (id, editorGroupId) => row(id, { editorGroupId, preparedId: 'x' })
      await mount(slotsFor([row('A'), row('B'), member('G1', 'g'), member('G2', 'g'),
        member('M1', 'm'), member('M2', 'm')]), arcade)
      await drag(1, 2, 110, arcade ? 0 : 8)
      assert.deepEqual(rows().map(r => r.id), ['A','B','M1','M2','G1','G2'])
    })
    await test('同槽换人清除临时勾选，已建组不变 ' + arcade, async () => {
      await mount(slotsFor([row('A'), row('B'), row('C'), row('D', { editorGroupId: 'g' })]), arcade)
      await select(0)
      await view.setProps({ teamSlots: [{ agentId: 'd' }, ...teamSlots.slice(1)],
        agents: [...agents, { id: 'd', name: '丁', element: '风' }] })
      await select(1, 2)
      await create()
      assert.equal(rows()[0].editorGroupId, undefined)
      assert.ok(rows()[1].editorGroupId && rows()[1].editorGroupId === rows()[2].editorGroupId)
      assert.equal(rows()[3].editorGroupId, 'g')
    })
    await test('旧行沿用历史失衡口径，单行编辑和组栏能看出差异 ' + arcade, async () => {
      const { normalizeSingleFlow } = await import('@/utils/skillFlowVariants')
      const original = [row('A'), row('B')]
      delete original[0].staggerPhase
      await mount(normalizeSingleFlow(slotsFor(original)).variants[0].slots, arcade)
      await select(0, 1)
      await create()
      assert.ok(mixed('staggerPhase'))
      assert.deepEqual(hits().map(h => h.staggerPhase), ['stagger', 'normal'])
      await set(field('staggerPhase'), 'normal')
      assert.deepEqual(hits().map(h => h.staggerPhase), ['normal', 'normal'])
    })
  }
} finally {
  view?.unmount()
  disposePinia(pinia)
  await disposeStatsDomHarness()
}
