/** 旧方案的全局、行级、组与成员转模数值全部失效，显示和结算必须同源。 */
import { flowTuning } from '../src/utils/flowBuffEditing.ts'
import {
  collectAllBuffEffects,
  collectPanelBuffMods,
  resolveCollectedEffectParameters,
  invalidateBuffCatalogCache,
} from '../src/utils/panelBuffCalc.ts'
import { buildFlowBuffEffectText, buildFlowBuffEffectTexts, isFlowBuffOverrideEmpty, setFlowBuffEffectDisabled } from '../src/utils/flowBuffTable.ts'
import { resolveConvertValue } from '../src/utils/buffEffect.ts'
import { convertEffect, dummyBangboo, makePanelCtx, testAgent, testSlot } from './_effectPipelineHarness.mjs'

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const EFFECT_ID = 'conv-atk-10'

/** 收集产物里的实例 id（`sourceKey::blockId::effectId`）—— 勾选状态与转模输入都按它存 */
function instancedId(ctx, suffix = EFFECT_ID) {
  const item = collectAllBuffEffects(ctx).find((entry) => entry.effect.id.endsWith(suffix))
  return item ? item.effect.id : null
}

/** 一个「读局外」的转模：攻击 10% → 攻击 */
function buildAgent() {
  const agent = testAgent('a', { name: '甲' })
  const effect = convertEffect(EFFECT_ID, 'atk', {
    from: 'atk',
    panelSource: 'external',
    ratioPercent: 10,
    initialBase: 0,
    cap: null,
    defaultBase: null,
  })
  agent.mindscapeBuffs[0] = {
    effectBlocks: [{ id: 'blk', name: '测', effects: [effect] }],
    effects: [effect],
    selfMods: {},
    teamMods: {},
  }
  return agent
}

function buildCtx(extra = {}) {
  const agent = buildAgent()
  return makePanelCtx({
    teamSlots: [testSlot('a')],
    agents: [agent],
    bangboo: dummyBangboo(),
    mainSlotIndex: 0,
    extraGains: [],
    // 面板：攻击 2000 → 转模 10% = 200
    panelSourceValues: { external: { atk: 2000 }, final: { atk: 2000 } },
    ...extra,
  })
}

function textOf(ctx, id) {
  const texts = buildFlowBuffEffectTexts(collectAllBuffEffects(ctx), {
    selection: null,
    contextKind: 'global',
    configurationParameters: Object.fromEntries(collectAllBuffEffects(ctx).map(item=>[item.effect.id,resolveCollectedEffectParameters(item,ctx)])),
    slotIndex: 0,
    attrDefaults: { atk: 2000 },
    panelSourceValues: ctx.panelSourceValues,
  })
  return texts[id] ?? ''
}

console.log('\n[1] 无手填：结算与表格文本都按面板值')
{
  invalidateBuffCatalogCache()
  const ctx = buildCtx()
  const id = instancedId(ctx)
  check('收集到转模条目', Boolean(id), String(id))
  const atk = collectPanelBuffMods(ctx).atk
  check('结算 atk=200', atk === 200, `实际 ${atk}`)
  const text = textOf(ctx, id)
  check('表格文本含 200', text.includes('200'), text)
}

console.log('\n[2] 旧全局值 3000 被忽略，取面板 2000')
{
  invalidateBuffCatalogCache()
  const probe = buildCtx()
  const id = instancedId(probe)
  const globalSelection = {
    enabledIds: {},
    stacksByEffectId: {},
    convertInputs: { [id]: 3000 },
    manualTouchedIds: {},
  }
  invalidateBuffCatalogCache()
  const ctx = buildCtx({ buffSelection: globalSelection })
  const atk = collectPanelBuffMods(ctx).atk
  check('结算 atk=200', atk === 200, String(atk))
  const text = textOf(ctx, id)
  check('表格文本同样取面板', text.includes('200'), text)
}

console.log('\n[3] 旧行值 5000 和旧全局值 3000 都不生效')
{
  invalidateBuffCatalogCache()
  const probe = buildCtx()
  const id = instancedId(probe)
  const globalSelection = {
    enabledIds: {},
    stacksByEffectId: {},
    convertInputs: { [id]: 3000 },
    manualTouchedIds: {},
  }
  invalidateBuffCatalogCache()
  const rowCtx = buildCtx({
    buffSelection: globalSelection,
    rowBuffOverride: { convertInputsByEffectId: { [id]: 5000 } },
  })
  const rowAtk = collectPanelBuffMods(rowCtx).atk
  check('行级结算 atk=200', rowAtk === 200, String(rowAtk))

  invalidateBuffCatalogCache()
  const panelCtx = buildCtx({ buffSelection: globalSelection })
  const panelAtk = collectPanelBuffMods(panelCtx).atk
  check('行级残留不污染面板', panelAtk === 200, String(panelAtk))
}

console.log('\n[4] 技能等级来源：手填基数不生效（共享函数忽略）')
{
  invalidateBuffCatalogCache()
  const agent = testAgent('a', { name: '甲' })
  const effect = convertEffect('conv-level', 'dmgBonus', {
    from: 'skillLevelBasic',
    panelSource: 'external',
    ratioPercent: 10,
    initialBase: 0,
    cap: null,
    defaultBase: null,
  })
  agent.mindscapeBuffs[0] = {
    effectBlocks: [{ id: 'blk', name: '测', effects: [effect] }],
    effects: [effect],
    selfMods: {},
    teamMods: {},
  }
  const ctx = makePanelCtx({
    teamSlots: [testSlot('a')],
    agents: [agent],
    bangboo: dummyBangboo(),
    mainSlotIndex: 0,
    extraGains: [],
    skillTalentLevelsByAgent: { a: { basic: 12 } },
    buffSelection: {
      enabledIds: {},
      stacksByEffectId: {},
      convertInputs: { 'conv-level': 3000 },
      manualTouchedIds: {},
    },
  })
  const mods = collectPanelBuffMods(ctx)
  check('等级 12 × 10% = 1.2（不吃手填 3000）', Math.abs((mods.dmgBonus ?? 0) - 1.2) < 1e-6, `实际 ${mods.dmgBonus}`)
}

console.log('\n[5] G1 单元格按行取事件值（列级说明保留全局）')
{
  invalidateBuffCatalogCache()
  const probe = buildCtx()
  const id = instancedId(probe)
  const globalSelection = {
    enabledIds: {},
    stacksByEffectId: {},
    convertInputs: { [id]: 3000 },
    manualTouchedIds: {},
  }
  invalidateBuffCatalogCache()
  const ctx = buildCtx({ buffSelection: globalSelection })
  const items = collectAllBuffEffects(ctx)
  const textOptions = {
    contextKind: 'global',
    configurationParameters: Object.fromEntries(items.map(item=>[item.effect.id,resolveCollectedEffectParameters(item,ctx)])),
    selection: globalSelection,
    slotIndex: 0,
    attrDefaults: { atk: 2000 },
    panelSourceValues: ctx.panelSourceValues,
  }
  const item = items.find((entry) => entry.effect.id === id)
  const columnText = buildFlowBuffEffectTexts(items, textOptions)[id]
  const rowOverride = {convertInputsByEffectId:{[id]:5000}}
  const rowText = buildFlowBuffEffectText(item, {...textOptions, contextKind:'event',effectAmounts:{[id]:collectPanelBuffMods({...ctx,rowBuffOverride:rowOverride}).atk}}, rowOverride)
  check('列级说明按面板', columnText.includes('200'), columnText)
  check('行级事件按面板', rowText.includes('200'), rowText)
}

console.log('\n[6] G2 单独写回同组行，忽略旧手填基数')
{
  const first = { editorGroupId: 'g', count: 1, buffOverrides: { convertInputsByEffectId: { conv: 5000 }, stacksByEffectId: { stk: 4 } } }
  const second = { editorGroupId: 'g', count: 1, buffOverrides: { convertInputsByEffectId: { conv: 7000 }, stacksByEffectId: { stk: 1 } } }
  check('仅含旧基数时等价于没有例外', isFlowBuffOverrideEmpty({convertInputsByEffectId: {conv: 5000}}))
  setFlowBuffEffectDisabled({ entry: second, effectId: 'conv', blockKey: 'block', siblingEffectIds: [], disabled: true })
  check('第一行保留自己的层数', first.buffOverrides.stacksByEffectId.stk === 4)
  check('写回不复制旧手填值', !second.buffOverrides.convertInputsByEffectId)
  check('第二行保留自己的层数', second.buffOverrides.stacksByEffectId.stk === 1)
  check('写回没有改动第一行原始记录', first.buffOverrides.convertInputsByEffectId.conv === 5000 && !first.buffOverrides.disabledEffectIds)
}

console.log('\n[7] 旧手动来源与面板来源都读实际技能等级')
{
  const effect = convertEffect('conv-level-manual', 'dmgBonus', {
    from: 'skillLevelBasic',
    panelSource: 'manual',
    ratioPercent: 10,
    initialBase: 0,
    cap: null,
    defaultBase: 30,
  })
  const manualValue = resolveConvertValue(effect, {}, undefined, { basic: 12 })
  check('旧技能等级转模也取 12 级', Math.abs(manualValue - 1.2) < 1e-6, String(manualValue))
  const nonManual = convertEffect('conv-level-ext', 'dmgBonus', {
    from: 'skillLevelBasic',
    panelSource: 'external',
    ratioPercent: 10,
    initialBase: 0,
    cap: null,
    defaultBase: null,
  })
  const levelValue = resolveConvertValue(nonManual, {}, undefined, { basic: 12 })
  check('非 manual 仍按等级 12 × 10% = 1.2（忽略手填）', Math.abs(levelValue - 1.2) < 1e-6, `实际 ${levelValue}`)
}

console.log('\n[8] 同一转模配置：常规增益与额外 Buff 结果一致（§7.2 第 23 项）')
{
  const { createExtraBuffGain } = await import('../src/utils/extraBuffCalc.ts')
  const { createEmptyBuffEffect } = await import('../src/utils/buffEffect.ts')

  const sharedConvert = {
    from: 'atk',
    panelSource: 'external',
    ratioPercent: 10,
    initialBase: 0,
    cap: null,
    defaultBase: null,
  }

  invalidateBuffCatalogCache()
  const normalCtx = buildCtx()
  const normalMods = collectPanelBuffMods(normalCtx)

  invalidateBuffCatalogCache()
  const extraCtx = makePanelCtx({
    teamSlots: [testSlot('a')],
    agents: [testAgent('a')],
    bangboo: dummyBangboo(),
    mainSlotIndex: 0,
    panelSourceValues: { external: { atk: 2000 }, final: { atk: 2000 } },
    extraGains: [
      createExtraBuffGain({
        id: 'equiv-conv',
        name: '等价转模',
        applySlot: 0,
        sourceSlot: 0,
        effects: [
          createEmptyBuffEffect({
            id: 'equiv-conv-eff',
            kind: 'convert',
            stat: 'atk',
            convert: sharedConvert,
          }),
        ],
      }),
    ],
  })
  const extraMods = collectPanelBuffMods(extraCtx)
  check(
    '常规与额外 Buff 的攻击增量相同（都是 200）',
    normalMods.atk === 200 && extraMods.atk === 200,
    `常规 ${normalMods.atk} / 额外 ${extraMods.atk}`,
  )
}

console.log('\n[七类修复 R4–R6] 真实成员组件及预览边界')
{
  const { mountVueSetup } = await import('./_vueSetupHarness.mjs')
  const { nextTick } = await import('vue')
  const imports = {
    '@/utils/panelBuffCalc': await import('../src/utils/panelBuffCalc.ts'),
    '@/utils/buffEffect': await import('../src/utils/buffEffect.ts'),
    '@/utils/flowBuffTable': await import('../src/utils/flowBuffTable.ts'),
    '@/utils/calculatorUi': await import('../src/utils/calculatorUi.ts'),
    '@/utils/buffStatZones': await import('../src/utils/buffStatZones.ts'),
    '@/utils/calcNumberFormat': await import('../src/utils/calcNumberFormat.ts'),
    '@/utils/skillTalentLevels': await import('../src/utils/skillTalentLevels.ts'),
    '@/composables/useMaskClose': await import('../src/composables/useMaskClose.ts'),
  }
  const effect = convertEffect('component-convert', 'atk', { from: 'atk', panelSource: 'manual', ratioPercent: 10, defaultBase: 3000, initialBase: 0, cap: null })
  const stacked = imports['@/utils/buffEffect'].createEmptyBuffEffect({ id: 'component-stack', stat: 'atk', kind: 'stacked', valuePerStack: 10, defaultStacks: 2, maxStacks: 5, enabledDefault: true })
  const item = { effect, sourceKey: 'agent-0-0', blockId: 'component-block', blockName: '测', group: '角色', providerSlot: 0, applicableSlots: [0] }
  const initial = { convertInputsByEffectId: { [effect.id]: 5000 }, stacksByEffectId: { [stacked.id]: 4 } }
  const parametersForDraft = rowOverride => {
    const ctx=makePanelCtx({rowBuffOverride:rowOverride, panelSourceValues: { final: { atk: 2300 } }})
    return Object.fromEntries([item,{...item,effect:stacked}].map(i=>[i.effect.id,resolveCollectedEffectParameters(i,ctx)]))
  }
  const mounted = mountVueSetup(new URL('../src/components/calculator/SkillBuffOverrideModal.vue', import.meta.url), {
    imports, expose: ['stacksModel', 'convertBaseModel', 'convertResult', 'effectResultText', 'restoreEffectInherit'],
    props: { effects: [item], open: true, override: initial,
      globalStacksFor: () => 2,
      // 真实页面会给的「待选配置参数」：本夹具用共享解析器按草稿 override 现算（不是 UI 自算）
      convertResolveInputs: (_slotIndex, rowOverride) => ({
        contextKind: 'global',
        attrDefaults: {},
        configurationParameters: parametersForDraft(rowOverride),
      }) },
  })
  try {
    check('R4 原行手填值不生效', mounted.vm.convertBaseModel(item) === 2300)
    check('R4 组件结果来自面板', mounted.vm.convertResult(item) === 230)
    check('R4 真实组件层数取本行 4', mounted.vm.stacksModel(stacked) === 4)
    check('R4 真实组件叠层摘要显示 40', mounted.vm.effectResultText({ ...item, effect: stacked }).includes('40'))
    mounted.props.override = { convertInputsByEffectId: { [effect.id]: 7000 } }
    await nextTick()
    check('R4 成员旧值不影响面板', mounted.vm.convertResult(item) === 230)
    mounted.vm.restoreEffectInherit(effect)
    await nextTick()
    check('R4 恢复继承后仍为 230', mounted.vm.convertResult(item) === 230)
    check('R4 恢复没有改写原始记录', initial.convertInputsByEffectId[effect.id] === 5000)
  } finally { mounted.unmount() }
  const extraMounted = mountVueSetup(new URL('../src/components/calculator/SkillBuffOverrideModal.vue', import.meta.url), {
    imports, expose: ['stacksModel', 'convertBaseModel', 'convertResult', 'effectResultText'],
    props: { effects: [], open: true, override: initial,
      globalStacksFor: () => 9,
      // 真实页面会给的「待选配置参数」：本夹具用共享解析器按草稿 override 现算（不是 UI 自算）
      convertResolveInputs: (_slotIndex, rowOverride) => ({
        contextKind: 'global',
        attrDefaults: {},
        configurationParameters: parametersForDraft(rowOverride),
      }) },
  })
  try {
    const extra = { ...item, effect: { ...effect, extraGain: true } }
    check('R4 额外 Buff 成员也取面板', extraMounted.vm.convertBaseModel(extra) === 2300 && extraMounted.vm.convertResult(extra) === 230)
    check('R4 额外 Buff 层数和摘要取本行', extraMounted.vm.stacksModel({ ...stacked, extraGain: true }) === 4 && extraMounted.vm.effectResultText({ ...item, effect: { ...stacked, extraGain: true } }) === '攻击力（数值） + 40')
    extraMounted.props.override = { stacksByEffectId: { [stacked.id]: 8 } }
    await nextTick()
    check('R6 真实弹窗摘要按最大层数夹紧', extraMounted.vm.effectResultText({ ...item, effect: { ...stacked, extraGain: true } }) === '攻击力（数值） + 50')
  } finally { extraMounted.unmount() }
  const extraItem = { ...item, effect: { ...effect, extraGain: true }, sourceKey: 'extra-component', extraGainSourceSlot: 1 }
  const previewContext=makePanelCtx({buffSelection:{enabledIds:{},stacksByEffectId:{},convertInputs:{[effect.id]:9000}},attrValues:{atk:1000}})
  const configOptions=i=>({contextKind:'global',selection:null,slotIndex:0,configurationParameters:{[i.effect.id]:resolveCollectedEffectParameters(i,previewContext)}})
  check('R2 预览忽略额外 Buff 的选择器残留', buildFlowBuffEffectText(extraItem, configOptions(extraItem)).replace(/\s+/g, '').endsWith('0'))
  const emptySource = { ...extraItem, effect: { ...extraItem.effect, convert: { ...effect.convert, panelSource: 'external' } } }
  check('R5 空来源不能回落受益者攻击', buildFlowBuffEffectText(emptySource, configOptions(emptySource)).endsWith(' 0'))
  for (const [stacks, expected] of [[8, 50], [1.33, 13.3], [0, 0]]) {
    for (const extraGain of [false, true]) {
      const stackItem={...item,effect:{...stacked,extraGain}}
      const ctx=makePanelCtx({rowBuffOverride:{stacksByEffectId:{[stacked.id]:stacks}}})
      const text = buildFlowBuffEffectText(stackItem,{contextKind:'global',selection:null,slotIndex:0,configurationParameters:{[stacked.id]:resolveCollectedEffectParameters(stackItem,ctx)}})
      // 文本格式已统一到 formatCalcSigned（`+ 50` 带空格），比对时忽略空白
      check(`R6 ${extraGain ? '额外' : '普通'} ${stacks} 层显示 ${expected}`, text.replace(/\s+/g, '').endsWith(`${expected ? '+' : ''}${expected}`), text)
    }
  }
}

console.log('\n[七类修复 R2/R5] 页面默认同步与事件来源面板的真实接线')
{
  const { bindVueFunctions, mountVueSetup } = await import('./_vueSetupHarness.mjs')
  const { ref, nextTick } = await import('vue')
  const core = await import('../src/utils/panelBuffCalc.ts')
  const buff = await import('../src/utils/buffEffect.ts')
  const { buildSkillContextFromHit, resolveEventElement } = await import('../src/utils/resolvedHit.ts')
  const pageUrl = new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url)
  const state = core.createEmptyMultiSlotBuffSelection()
  const normal = convertEffect('sync-normal', 'atk', { from: 'atk', panelSource: 'manual', ratioPercent: 10, defaultBase: 1000 })
  const effects = [normal, { ...normal, id: 'extra', extraGain: true }, { ...normal, id: 'teammates', applyTarget: 'teammates' }].map(effect => ({ effect, sourceKey: 'agent-0-0' }))
  core.mergeDefaultBuffSelectionIntoMulti(state, 0, effects, core.buildDefaultBuffSelection(effects))
  check('旧默认值不会写入全局或任一角色槽位', !JSON.stringify(state).includes('convertInputs'))
  check('层数之外的输入动作被拒绝', !flowTuning({ effect: normal }))

  const { r5Fixture, eventRuntimeInput } = await import('./_eventElementHarness.mjs')
  const { resolveEventBuffPreviewInputs, resolveConfigurationParameters } = await import('../src/utils/optimalAffixAlloc.ts')
  const { createBuffCalculationRuntime, evaluateSkillFlowHit, resolveSkillFlowCalculationDetail } = await import('../src/utils/skillFlowCalculation.ts')
  for (const mode of ['ordinary', 'extra-slot']) for (const damageType of ['normal', 'anomalyRelease']) {
    const fixture = r5Fixture(mode, damageType)
    const { context, hits, items, agents } = fixture
    const hit = hits[0], convertItem = items.find(item => item.effect.id.endsWith('convert'))
    const override = hit.buffOverride
    const runtime=createBuffCalculationRuntime(eventRuntimeInput(fixture))
    const panel = bindVueFunctions(new URL('../src/components/calculator/PanelCalcSection.vue', import.meta.url), ['getEventBuffPreviewInputs'], {
      props:{flowCalculationRuntime:runtime},
    })
    // 组件对页面暴露的「待选配置参数」入口：本文用**真实的共享解析**按同一份上下文算，
    // 与 PanelCalcSection.getConfigurationParametersForSlot 同语义（它不是被测对象，是输入供给）
    panel.getConfigurationParametersForSlot = (slotIndex) => {
      const shared = resolveConfigurationParameters(context, hit, slotIndex)
      return shared
    }
    const page = bindVueFunctions(pageUrl, ['buffConvertResolveInputsForSlot', 'flowBuffEffectTextFor'], {
      hits: ref(hits), agents: ref(agents), buildSkillContextFromHit, resolveEventElement,
      activeSlot: ref(0), collectedEffectsForFlowTable: ref(items), flowBuffTextOptions: ref({ selection: null, slotIndex: 0 }), buildFlowBuffEffectText,
      panelCalcSectionRef: ref(panel),
      flowCalculationRuntime:ref(runtime),configurationCalculationRuntime:ref(runtime),
    })
    check(`R5 ${mode} ${damageType} 同一有效事件复用预览结果`, panel.getEventBuffPreviewInputs(0, hit, override) === panel.getEventBuffPreviewInputs(0, hit, override))
    const actual = evaluateSkillFlowHit(context, null, hit, true)
    const detailed = resolveSkillFlowCalculationDetail(context, null, hit).evaluation
    const total = damageType === 'normal' ? actual.finalPanel.dmgBonus : actual.defenseTriggerFinalPanel.anomalyReleaseMult
    check(`R5 ${mode} ${damageType} 独立实际计算 A 正确`, total === (damageType === 'normal' ? 100 : 150))
    check(`R5 ${mode} ${damageType} 详情与计算同源`, JSON.stringify(actual.result) === JSON.stringify(detailed.result))
    check(`R5 ${mode} ${damageType} 真实页面 A 文本为100`, page.flowBuffEffectTextFor(convertItem.effect.id, override, hit.id).replace(/\s+/g, '').endsWith('+100'))
    check(`R5 ${mode} ${damageType} 真实页面 B 文本为150`, page.flowBuffEffectTextFor(convertItem.effect.id, null, hits[1].id).replace(/\s+/g, '').endsWith('+150'))
    check(`R5 ${mode} ${damageType} 缺事件不冒充有效行`, page.flowBuffEffectTextFor(convertItem.effect.id, {}, 'missing-event').includes('当前事件不可结算'))
    const imports = {
      '@/utils/panelBuffCalc': core, '@/utils/buffEffect': buff,
      '@/utils/flowBuffTable': await import('../src/utils/flowBuffTable.ts'),
      '@/utils/calculatorUi': await import('../src/utils/calculatorUi.ts'),
      '@/utils/buffStatZones': await import('../src/utils/buffStatZones.ts'),
      '@/utils/calcNumberFormat': await import('../src/utils/calcNumberFormat.ts'),
      '@/utils/skillTalentLevels': await import('../src/utils/skillTalentLevels.ts'),
      '@/composables/useMaskClose': await import('../src/composables/useMaskClose.ts'),
    }
    const mounted = mountVueSetup(new URL('../src/components/calculator/SkillBuffOverrideModal.vue', import.meta.url), {
      imports, expose: ['convertResult', 'effectResultText'], props: { effects: items, open: true, override: null, rowKey: hit.id, convertResolveInputs: page.buffConvertResolveInputsForSlot },
    })
    try {
      check(`R5 ${mode} ${damageType} 弹窗初值150`, mounted.vm.convertResult(convertItem) === 150)
      mounted.props.override = override
      await nextTick()
      check(`R5 ${mode} ${damageType} 弹窗实时改来源100`, mounted.vm.convertResult(convertItem) === 100)
      check(`R5 ${mode} ${damageType} 弹窗贡献与独立详情对应`, mounted.vm.effectResultText(convertItem).replace(/\s/g, '').includes('+100'), mounted.vm.effectResultText(convertItem))
      const eid = convertItem.effect.id
      mounted.props.override = { ...override, convertInputsByEffectId: { [eid]: 0 } }
      await nextTick()
      check(`R5 ${mode} ${damageType} 忽略旧零值`, mounted.vm.convertResult(convertItem) === 100 && evaluateSkillFlowHit(context, null, { ...hit, buffOverride: mounted.props.override }, true).breakdown.totalMods[convertItem.effect.stat] === 100)
    } finally { mounted.unmount() }
  }

  const { r3Fixture } = await import('./_eventElementHarness.mjs')
  for (const mode of ['ordinary', 'extra-slot', 'extra-team']) {
    const f = r3Fixture(mode)
    const hit = f.hits[0], item = f.items.find(candidate => candidate.effect.id.endsWith('release'))
    const inputs = (_slot, rowOverride) => resolveEventBuffPreviewInputs(f.context, null, { ...hit, buffOverride: rowOverride }, 0)
    const mounted = mountVueSetup(new URL('../src/components/calculator/SkillBuffOverrideModal.vue', import.meta.url), {
      imports: {
        '@/utils/panelBuffCalc': core, '@/utils/buffEffect': buff,
        '@/utils/flowBuffTable': await import('../src/utils/flowBuffTable.ts'),
        '@/utils/calculatorUi': await import('../src/utils/calculatorUi.ts'),
        '@/utils/buffStatZones': await import('../src/utils/buffStatZones.ts'),
        '@/utils/calcNumberFormat': await import('../src/utils/calcNumberFormat.ts'),
        '@/utils/skillTalentLevels': await import('../src/utils/skillTalentLevels.ts'),
        '@/composables/useMaskClose': await import('../src/composables/useMaskClose.ts'),
      }, expose: ['convertResult'], props: { effects: f.items, open: true, override: null, convertResolveInputs: inputs },
    })
    try {
      check(`R3 ${mode} 跨元素真实弹窗贡献1.2`, mounted.vm.convertResult(item) === 1.2)
      mounted.props.override = { disabledEffectIds: [item.effect.id] }
      await nextTick()
      check(`R3 ${mode} 关闭后弹窗/实际贡献同时归零`, mounted.vm.convertResult(item) === 0 && evaluateSkillFlowHit(f.context, null, { ...hit, buffOverride: mounted.props.override }).defenseTriggerFinalPanel.anomalyReleaseMult === 50)
    } finally { mounted.unmount() }
  }
}

console.log(`\n结果：${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
