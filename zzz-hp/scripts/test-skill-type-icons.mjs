// 只检查图标分类与真实组件的展示，输入为示例招式。
import assert from 'node:assert/strict'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'

const { createPinia, disposePinia } = await import('pinia')
const { useCalculatorBuffStore } = await import('@/stores/calculatorBuffs')
const { skillTypeIcon } = await import('@/utils/skillTypeIcons')
const { damageComposition } = await import('@/utils/skillFlowDamageAnalysis')
const { SKILL_TYPE_OPTIONS } = await import('@/utils/skillTypes')

function checkType(damageType, skillTypes, expected, damageKind = 'direct') {
  const icon = skillTypeIcon({ damageType, skillTypes })
  // 与记录快照一样，类型取行上的 damageType，招式本身可以只有类型列表。
  const line = { damageType, hit: { damageKind, skill: { skillTypes } }, total: 1 }
  const pie = damageComposition([line], 'skill')
  assert.equal(icon.key, expected)
  assert.equal(pie.idFor(line), icon.key)
  assert.equal(pie.slices[0].name, icon.label)
}

function checkArtwork() {
  const icon = (...skillTypes) => skillTypeIcon({ damageType: 'normal', skillTypes })
  const drawing = info => [info.src, info.viewBox]
  const types = ['basic', 'dodge', 'assist', 'specialEnhanced', 'ultimate', 'chain', 'specialBasic', 'destruction', 'followUp']
  const buttons = types.map(type => icon(type))
  assert.ok(buttons.every(button => button.src))
  assert.equal(new Set(buttons.map(button => JSON.stringify(drawing(button)))).size, types.length, '九枚图案互不重复')
  assert.equal(icon('chain').viewBox, undefined, '连携技使用独立的双箭头图标')
  assert.equal(icon('ultimate').viewBox, '1753 166 388 394', '第五枚金色旋涡属于终结技')
  // 允许以后逐个换成独立素材。仍从原图取的按键要匹配从左到右的顺序。
  const positions = buttons.filter(button => button.viewBox).map(button => Number(button.viewBox.split(' ')[0]))
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b))
  for (const alias of ['dash', 'dodgeCounter', 'special']) assert.ok(icon(alias).src)
  assert.deepEqual(drawing(icon('special', 'specialEnhanced')), drawing(icon('specialEnhanced')))
  assert.deepEqual(drawing(icon('special', 'specialBasic')), drawing(icon('specialBasic')))
}

async function checkCard() {
  const type = { key: 'specialEnhanced', label: '强化特殊技' }
  const card = await mountCalculatorComponent('SkillFlowCard', { name: '示例', typeIcon: type })
  try {
    const image = () => card.one('.skill-type-icon')
    assert.equal(image(), null, '未提供图标时不创建空图片')
    await card.setProps({ typeIcon: { ...type, src: '/first.webp' } })
    assert.equal(image().draggable, false)
    assert.equal(image().alt, type.label)
    image().dispatchEvent(new Event('error'))
    assert.equal(image().style.visibility, 'hidden')
    await card.setProps({ typeIcon: { ...type, src: '/second.webp' } })
    assert.equal(image().getAttribute('src'), '/second.webp')
    assert.equal(image().style.visibility, '')
    const frame = { ...type, src: '/controls.png', viewBox: '1322 166 389 394' }
    await card.setProps({ arcade: 'library', typeIcon: frame })
    assert.equal(image().getAttribute('viewBox'), frame.viewBox)
    image().querySelector('image').dispatchEvent(new Event('error'))
    await card.settle()
    assert.ok(card.one('.af-emblem[data-mark="bolt"]'), '按键图加载失败时原位显示符号')
    await card.setProps({ typeIcon: { ...type, src: '/third.webp' } })
    assert.equal(image().getAttribute('src'), '/third.webp', '切换到新素材后恢复图标')
  } finally {
    card.unmount()
  }
}

async function checkEditor() {
  const pinia = createPinia()
  const store = useCalculatorBuffStore(pinia)
  const skill = { id: 's', agentId: 'a', name: '示例', source: 'preset',
    damageType: 'sharpen', skillTypes: ['basic', 'destruction'], multiplierMode: 'fixed', baseMult: 1 }
  store.presetSkills = [skill]
  const view = await mountCalculatorComponent('SkillFlowSection', {
    flowEditable: true,
    teamSlots: [{ agentId: 'a' }, { agentId: '' }, { agentId: '' }],
    agents: [{ id: 'a', name: '甲' }],
    slots: [{ prepared: [{ id: 'p', skillSource: 'preset', skillId: 's', alias: '另一个名字' }],
      flow: [{ id: 'f', skillId: 's', skillSource: 'preset', count: 1, staggerPhase: 'normal' }] },
    { prepared: [], flow: [] }, { prepared: [], flow: [] }],
  }, pinia)
  try {
    const keys = () => view.all('.flow-grid .sf-name[data-skill-type]').map(el => el.dataset.skillType)
    assert.equal(view.all('.flow-grid .sf-name').length, 2, view.text().slice(0, 320))
    assert.deepEqual(keys(), [], '经典版不接图标')
    await view.setProps({ workspace: { section: 'flow', flows: [] } })
    assert.deepEqual(keys(), ['destruction', 'destruction'], '准备与编排共用招式类型')
    assert.equal(view.all('.af-emblem img.skill-type-icon').length, 2)
    view.one('.af-emblem img.skill-type-icon').dispatchEvent(new Event('error'))
    await view.settle()
    assert.equal(view.all('.af-emblem[data-mark="break"]').length, 1, '独立图加载失败时原位显示符号')
    view.one('.flow-stage-tab').click()
    await view.settle()
    assert.deepEqual(keys(), ['destruction', 'destruction'], '招式库与准备一致')
    store.presetSkills = [{ ...skill, skillTypes: ['dash'] }]
    await view.settle()
    assert.deepEqual(keys(), ['dash', 'dash'])
    assert.equal(view.all('.af-emblem .skill-type-icon').length, 2, '子类型可共用按键或使用独立图')
  } finally {
    view.unmount()
    disposePinia(pinia)
  }
}

try {
  for (const { id } of SKILL_TYPE_OPTIONS) checkType('normal', [id], id)
  checkType('pierce', ['dash', 'basic'], 'dash')
  checkType('sharpen', ['basic', 'followUp', 'destruction'], 'followUp')
  checkType('normal', ['basic', 'destruction', 'followUp'], 'destruction')
  checkType('normal', ['special', 'specialEnhanced'], 'special')
  checkType('normal', ['unknown', 'chain'], 'chain')
  for (const types of [[], undefined, ['unknown']]) checkType('normal', types, 'untyped')
  for (const kind of ['attributeAnomaly', 'turbulence', 'disorder', 'radiance', 'anomalyRelease', 'additionalDamage']) {
    checkType(kind, ['destruction'], kind, 'anomaly')
  }
  const { AGENT_ELEMENTS } = await import('@/constants/agentElements')
  const elements = AGENT_ELEMENTS.map(element => {
    const icon = skillTypeIcon({ damageType: 'attributeAnomaly', element, skillTypes: [] })
    assert.equal(icon.key, 'attributeAnomaly')
    assert.equal(icon.label, element + '属性异常')
    assert.ok(icon.src)
    return icon.src
  })
  assert.equal(new Set(elements).size, elements.length, '每个元素使用独立的异常图案')
  assert.equal(skillTypeIcon({ damageType: 'attributeAnomaly', skillTypes: [] }).src, undefined)
  assert.equal(skillTypeIcon('group').key, 'group')
  assert.equal(skillTypeIcon(null), undefined)
  checkArtwork()
  await checkCard()
  await checkEditor()
  console.log('招式图标通过：饼图分类、七种元素异常、九枚按键与子类型、技能组、缺图与换图、招式库 / 准备 / 流程、经典版隔离')
} finally {
  await disposeStatsDomHarness()
}
