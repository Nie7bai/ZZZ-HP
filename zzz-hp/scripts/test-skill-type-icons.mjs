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
    slots: [{ prepared: [{ id: 'p', skillId: 's', alias: '另一个名字' }],
      flow: [{ id: 'f', preparedId: 'p', count: 1, staggerPhase: 'normal' }] },
    { prepared: [], flow: [] }, { prepared: [], flow: [] }],
  }, pinia)
  try {
    const keys = () => view.all('.flow-grid .sf-name[data-skill-type]').map(el => el.dataset.skillType)
    assert.equal(view.all('.flow-grid .sf-name').length, 2, view.text().slice(0, 320))
    assert.deepEqual(keys(), [], '经典版不接图标')
    await view.setProps({ workspace: { section: 'flow', flows: [] } })
    assert.deepEqual(keys(), ['destruction', 'destruction'], '准备与编排共用招式类型')
    view.one('.flow-stage-tab').click()
    await view.settle()
    assert.deepEqual(keys(), ['destruction', 'destruction'], '招式库与准备一致')
    store.presetSkills = [{ ...skill, skillTypes: ['dash'] }]
    await view.settle()
    assert.deepEqual(keys(), ['dash', 'dash'])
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
  assert.equal(skillTypeIcon('group').key, 'group')
  assert.equal(skillTypeIcon(null), undefined)
  await checkCard()
  await checkEditor()
  console.log('招式图标通过：饼图分类、技能组、缺图与换图、招式库 / 准备 / 流程、经典版隔离')
} finally {
  await disposeStatsDomHarness()
}
