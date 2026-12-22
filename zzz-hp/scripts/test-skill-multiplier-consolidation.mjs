import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { loadVueSetupImports } from './_vueSetupHarness.mjs'
import {
  CustomSkillValidationError,
  loadCustomSkills,
  normalizeCustomSkillBatchForWrite,
  parseCustomSkillList,
  removeCustomSkill,
  replaceCustomSkills,
  upsertCustomSkill,
} from '../src/utils/skillLibrary.ts'
import { exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { IDBFactory as PackFixtureFactory } from 'fake-indexeddb'
import { createCalculatorStorage as createPackFixture } from '../src/utils/calculatorStorage.ts'

let packSeq = 0
function packFixture() {
  const storage = createPackFixture({ factory: new PackFixtureFactory(), databaseName: 'skill-pack-fixture-' + (++packSeq) })
  return {
    storage,
    load: (text, mode = 'replace') => importDamageCalcHistoryIntoStorage(text, { storage, mode }),
    dump: () => exportDamageCalcHistoryFromStorage([], { storage }),
  }
}
import { schemeStorageKey } from '../src/utils/schemePack.ts'

const data = JSON.parse(readFileSync(new URL(
  '../../zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json',
  import.meta.url,
), 'utf8'))
const yanagi = data.skills.find(skill => skill.id === 'sk-yanagi-disorder-mv0l7pqa')
const kafka = data.skills.find(skill => skill.id === 'sk-avatar_female_size03_kafka_en-disorder-mwx8u61p')
const hugo = data.skills.find(skill => skill.id === 'sk-hugo-nk-1291009-main')
const settlement = data.agents.flatMap(agent => agent.mindscapeBuffs ?? [])
  .flatMap(rank => rank.effectBlocks ?? [])
  .flatMap(block => block.effects ?? [])
  .find(effect => effect.id === 'eff-ms4hn7kg-sa5uie')
assert.ok(yanagi && kafka && hugo && settlement, '发布快照应包含回归使用的真实招式和增益')

let failures = 0
let ran = 0
const scope = new Set((process.env.SKILL_MULTIPLIER_TEST_SCOPE ?? '').split(',').filter(Boolean))
async function check(label, action) {
  if (scope.size && !scope.has(label.split(' ')[0])) return
  ran += 1
  try {
    await action()
    console.log('PASS', label)
  } catch (error) {
    failures += 1
    console.error('FAIL', label, error)
  }
}

async function readAdminMultiplierMode(skill, switchToAdditionalDamage = false) {
  const dom = new JSDOM('<main id="test-app"></main>', { url: 'http://localhost/' })
  const globals = new Map()
  for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'SVGElement', 'HTMLElement', 'Node', 'localStorage', 'sessionStorage']) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === 'window' ? dom.window : dom.window[key],
    })
  }
  const originalFetch = globalThis.fetch
  let app
  try {
    globalThis.fetch = async () => {
      throw new Error('招式管理组件夹具未声明网络响应')
    }
    const vue = await import('vue')
    const { nodeOps, patchProp } = await import('@vue/runtime-dom')
    const { parse, compileScript } = await import('@vue/compiler-sfc')
    const { default: ts } = await import('typescript')
    const source = new URL('../src/components/admin/calculator/AdminSkillLibraryPanel.vue', import.meta.url)
    const imports = await loadVueSetupImports(source)
    const { descriptor } = parse(readFileSync(source, 'utf8'), { filename: fileURLToPath(source) })
    const script = compileScript(descriptor, { id: 'skill-multiplier-admin-regression', inlineTemplate: true })
    const code = ts.transpileModule(script.content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText
    const compiled = { exports: {} }
    new Function('require', 'module', 'exports', code)((name) => {
      if (name === 'vue') return vue
      if (name in imports) return imports[name]
      if (name.endsWith('.css')) return {}
      if (name.endsWith('.vue')) return { __esModule: true, default: { render: () => null } }
      throw new Error('未提供组件依赖 ' + name)
    }, compiled, compiled.exports)

    const { document } = dom.window
    const renderer = vue.createRenderer({
      ...nodeOps, patchProp,
      createElement: tag => document.createElement(tag),
      createText: value => document.createTextNode(value),
      createComment: value => document.createComment(value),
      querySelector: selector => document.querySelector(selector),
      insertStaticContent(value, parent, anchor) {
        const template = document.createElement('template')
        template.innerHTML = value
        const first = template.content.firstChild
        const last = template.content.lastChild
        parent.insertBefore(template.content, anchor)
        return [first, last]
      },
    })
    const pinia = imports.pinia.createPinia()
    const store = imports['@/stores/calculatorBuffs'].useCalculatorBuffStore(pinia)
    store.presetSkills = [skill]
    app = renderer.createApp(compiled.exports.default)
    app.use(pinia)
    app.mount(document.querySelector('#test-app'))
    const row = [...document.querySelectorAll('button.list-item')]
      .find(button => button.querySelector('.list-name')?.textContent.trim() === skill.name)
    assert.ok(row, '真实的招式列表应渲染柳的原始条目')
    row.click()
    await vue.nextTick()
    const editor = document.querySelector('form.editor-form')
    assert.ok(editor, '真实编辑器应已打开')
    if (switchToAdditionalDamage) {
      const type = [...editor.querySelectorAll('select')].find((select) =>
        [...select.options].some((option) => option.value === 'additionalDamage'))
      assert.equal(
        type?.querySelector('option[value="additionalDamage"]')?.textContent?.trim(),
        '精通附加伤害',
      )
      type.value = 'additionalDamage'
      type.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      await vue.nextTick()
    }
    const settings = editor.querySelector('.skill-multiplier-settings')
    const mode = settings.querySelector('select')
    const label = mode?.selectedOptions[0]?.textContent ?? settings.querySelector('output')?.textContent
    assert.ok(label?.trim(), '真实编辑器应出现当前倍率模式')
    return {
      select: label.trim(),
      row: row.textContent.trim(),
      canChangeMode: Boolean(mode),
      baseMult: settings.querySelector('input[type="number"]')?.value,
    }
  } finally {
    app?.unmount()
    globalThis.fetch = originalFetch
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    dom.window.close()
  }
}

await check('K2 实际招式库的柳条目和编辑器都显示按事件计算', async () => {
  const mode = await readAdminMultiplierMode(yanagi)
  console.log('K2 管理组件实际输出', mode.select, mode.row)
  assert.equal(mode.select, '按事件计算')
  assert.match(mode.row, /按事件计算/)
})

await check('T38 管理端附加伤害拥有独立固定倍率输入', async () => {
  const skill = data.skills.find(({ id }) => id === yanagi.id + '-additional')
  assert.ok(skill)
  const existing = await readAdminMultiplierMode(skill)
  assert.match(existing.select, /固定/)
  assert.equal(existing.canChangeMode, false)
  assert.equal(existing.baseMult, '3200')
  const switched = await readAdminMultiplierMode(yanagi, true)
  assert.match(switched.select, /固定/)
  assert.equal(switched.canChangeMode, false)
  assert.equal(switched.baseMult, '0')
})

const { resolveFlow } = await import('../src/utils/resolvedHit.ts')
const { createBuffCalculationRuntime } = await import('../src/utils/skillFlowCalculation.ts')
const { buildOptimalEvalContext, evaluateAffixCountsForSweep } = await import('../src/utils/optimalAffixAlloc.ts')
const { createDefaultAffixDriveDiscMainStats, createEmptyAffixCounts } = await import('../src/types/calculatorPanel.ts')
const { collectAllBuffEffects, invalidateBuffCatalogCache } = await import('../src/utils/panelBuffCalc.ts')
const { createEmptyBuffEffect } = await import('../src/utils/buffEffect.ts')
const { createExtraBuffGain } = await import('../src/utils/extraBuffCalc.ts')
const { disorderLabelFromResult } = await import('../src/utils/damageEvent.ts')
const { buildEventValueTips, buildEventZoneDisplay, describeEventSkillMultiplier } = await import('../src/utils/eventDamageSourceTips.ts')
const { dummyBangboo, makePanel, makePanelCtx, mindscapeWithEffects, testAgent, testSlot } = await import('./_effectPipelineHarness.mjs')
const { eventFixture, eventRuntimeInput } = await import('./_eventElementHarness.mjs')

function evaluate(skill, options = {}) {
  invalidateBuffCatalogCache()
  const ownerId = skill.agentId
  const producerId = 'p0-anomaly-provider'
  const agents = [
    testAgent(ownerId, { element: skill.damageType === 'normal' ? '冰' : '电',
      mindscapeBuffs: mindscapeWithEffects(options.effects ?? []) }),
    testAgent(producerId, { mindscapeBuffs: mindscapeWithEffects(options.providerEffects ?? []) }),
  ]
  const teamSlots = agents.map(agent => testSlot(agent.id))
  const activeSlotPanels = {
    [ownerId]: makePanel(options.ownerPanel),
    [producerId]: makePanel({
      atk: 3500,
      anomalyDuration: options.seconds ?? 4,
      disorderBaseMult: 450,
      disorderCompMult: 125,
      disorderBaseMultFactor: options.panelCorrection ?? 100,
    }),
  }
  const extraGains = options.extraGains ?? []
  const prepared = [{
    id: 'test-prepared', skillId: skill.id, anomalyPowerAgentId: producerId, triggerAgentId: ownerId,
    ...(options.preparedBase !== undefined ? { extraMods: { baseMult: options.preparedBase } } : {}),
  }]
  const current = { id: 'test-event', preparedId: 'test-prepared', count: 1, staggerPhase: 'stagger' }
  const previous = { ...current, id: 'previous-test-event' }
  if (options.disableProviderCorrection) {
    const item = collectAllBuffEffects(makePanelCtx({ teamSlots, agents, mainSlotIndex: 1, activeSlotPanels, extraGains }))
      .find(item => item.effect.stat === 'disorderBaseMultFactor' && item.effect.id.includes('p3-provider-correction'))
    assert.ok(item, '真实目录应包含该角色的倍率修正增益')
    current.buffOverrides = { disabledEffectIds: [item.effect.id] }
  }
  const flow = options.previous || options.precedingLine ? [previous, current] : [current]
  const { hits } = resolveFlow({
    slots: [{ prepared, flow }], teamSlots, findSkill: skillId => skillId === skill.id ? skill : null,
  })
  assert.equal(hits.length, flow.length)
  const contextInput = {
    isMb: false, teamSlots, agents, wengines: [], bangboo: dummyBangboo(),
    bangbooRefine: 1, driveDiscs: [], mainSlotIndex: 0,
    driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
    enemyInput: { level: 60, defense: 953, resistanceType: 'normal', vulnerableMultiplier: 1,
      staggerMultiplier: 2, specialMultiplier: 1 },
    baseDamageSource: 'atk', activeSlotPanels, hits, extraGains,
  }
  const runtime = createBuffCalculationRuntime({ contextInput,
    externalPanelPolicy: 'configured', mainExternal: null, sourceExtraGains: [], })
  const hit = hits.find(row => row.id === current.id)
  assert.ok(hit)
  const numbers = runtime.getHitNumbers(hit)
  const calculation = runtime.getHitDetail(hit)
  assert.ok(numbers && calculation)
  const detail = calculation.evaluation
  assert.equal(numbers.perHit, detail.perHit, '同一事件详情和流程伤害应相同')
  if (options.compareMultiplierSource) {
    assert.deepEqual(numbers.result.skillMultiplierEvaluation, detail.result.skillMultiplierEvaluation,
      '同一事件的数值链路与详情应留存同一倍率来源')
    assert.equal(numbers.result.skillMultiplierCorrectionRatio, detail.result.skillMultiplierCorrectionRatio)
  }
  if (options.compareAffix) {
    const candidate = evaluateAffixCountsForSweep(buildOptimalEvalContext(contextInput), createEmptyAffixCounts())
    const line = candidate.eventLines.find(row => row.eventId === hit.id)
    assert.ok(line, '词条分析实际流程应包含同一事件')
    assert.equal(line.total, detail.total, '无词条变化时，分析事件的结算与计算页应一致')
  }
  options.checkDetail?.(calculation)
  if (options.disableProviderCorrection) {
    const previousDetail = runtime.getHitDetail(hits[0])?.evaluation
    assert.ok(previousDetail)
    assert.equal(previousDetail.result.disorderMultFactor, 0.039, '另一条事件不受行级禁用影响')
  }
  return detail.result
}

await check('K2 柳在真实事件入口读取本次异常强度和有效时间', () => {
  const short = evaluate(yanagi, { checkDetail(calculation) {
    assert.deepEqual(describeEventSkillMultiplier(calculation), {
      source: '异常强度提供者的基础倍率与时间补偿', effectivePercent: '142.5%', correctionPercent: '15%',
    })
    const names = buildEventZoneDisplay(calculation).map(row => row.label)
    for (const name of ['紊乱基础倍率', '异常持续时间', '紊乱补偿倍率', '紊乱倍率区']) assert.ok(names.includes(name), name)
  } })
  const long = evaluate(yanagi, { seconds: 8 })
  const withPrevious = evaluate(yanagi, { seconds: 8, previous: true })
  console.log('K2 实际事件倍率区', short.disorderZone, long.disorderZone, withPrevious.disorderZone)
  assert.deepEqual([short.disorderZone, long.disorderZone, withPrevious.disorderZone], [1.425, 2.175, 2.175])
  assert.equal(short.hasPolarDisorder, true)
})

await check('K3 卡芙卡修正写在上方后仍按百分数乘入事件倍率', () => {
  const staged = 'baseMultFactor' in kafka
    ? { ...kafka, baseMultFactor: 3, intrinsicMultipliers: { ...kafka.intrinsicMultipliers, disorderMultFactor: 100 } }
    : { ...kafka, multiplierCorrectionPercent: 3 }
  const result = evaluate(staged, { panelCorrection: 120 })
  console.log('K3 同一真实招式走上方修正的实际乘数', result.disorderMultFactor)
  assert.equal(result.disorderMultFactor, 0.036)
})

await check('K5 雨果有真实失衡决算增益时保持三种现行结果', () => {
  const options = { effects: [settlement] }
  const enabled = evaluate(hugo, options)
  const { intrinsicMultipliers: _intrinsic, ...disabledSkill } = hugo
  const disabled = evaluate(disabledSkill, options)
  const explicit = evaluate({ ...hugo, settlementMult: 40 }, options)
  const explicitOff = evaluate({ ...disabledSkill, settlementMult: 40 }, options)
  const values = [enabled, disabled, explicit, explicitOff].map(result => result.settlementDmgMultZone)
  console.log('K5 决算倍率区', values)
  assert.deepEqual(values, [0, 10, 0.4, 0.4])
})

function withCurrentMultiplier(skill, fields) {
  const { baseMultFactor: _legacyFactor, intrinsicMultipliers: _legacyObject, ...rest } = skill
  return { ...rest, multiplierCorrectionPercent: 100, isPolarDisorder: false, ...fields }
}

await check('K1 同一事件入口区分固定、等级成长与事件倍率', () => {
  const fixed = withCurrentMultiplier(hugo, { multiplierMode: 'fixed', baseMult: 250 })
  const growth = withCurrentMultiplier(hugo, {
    multiplierMode: 'growth', multiplierTalentLevelKey: 'special',
    damagePercentage: 20000, damagePercentageGrowth: 1000,
  })
  const event = withCurrentMultiplier(hugo, { multiplierMode: 'event', baseMult: 0 })
  assert.equal(evaluate(fixed).directDmgMultZone, 2.5)
  assert.equal(evaluate(growth).directDmgMultZone, 3.1)
  assert.equal(evaluate(event, { ownerPanel: { directDmgMult: 125 } }).directDmgMultZone, 1.25)
  assert.equal(evaluate(event, { ownerPanel: { directDmgMult: 160 } }).directDmgMultZone, 1.6)
})

await check('K1 固定为零、成长为零和准备项抵消都保留倍率来源', () => {
  const fixedZero = withCurrentMultiplier(hugo, { multiplierMode: 'fixed', baseMult: 0 })
  const growthZero = withCurrentMultiplier(hugo, {
    multiplierMode: 'growth', multiplierTalentLevelKey: 'special',
    damagePercentage: -11000, damagePercentageGrowth: 1000,
  })
  for (const [skill, preparedBase, source] of [
    [fixedZero, undefined, '固定倍率'],
    [growthZero, undefined, '技能等级 Lv.12'],
    [{ ...fixedZero, baseMult: 250 }, -250, '招式倍率与准备项合计'],
  ]) {
    assert.equal(evaluate(skill, {
      preparedBase, ownerPanel: { directDmgMult: 125 }, compareAffix: true, compareMultiplierSource: true,
      checkDetail(calculation) {
        assert.equal(calculation.evaluation.result.directDmgMultZone, 0)
        assert.equal(calculation.evaluation.perHit, 0)
        assert.deepEqual(describeEventSkillMultiplier(calculation), {
          source, effectivePercent: '0%', correctionPercent: '100%',
        })
      },
    }).directDmgMultZone, 0)
  }
})

await check('K1 事件模式按事件取值，旧准备项加值不改变来源', () => {
  const skill = withCurrentMultiplier(hugo, { multiplierMode: 'event', baseMult: 0 })
  assert.equal(evaluate(skill, {
    preparedBase: 250, ownerPanel: { directDmgMult: 125 }, compareAffix: true, compareMultiplierSource: true,
    checkDetail(calculation) {
      assert.equal(calculation.evaluation.result.skillMultiplierEvaluation.source, 'event')
      assert.equal(describeEventSkillMultiplier(calculation)?.effectivePercent, '125%')
    },
  }).directDmgMultZone, 1.25)
})

await check('K1 固定零倍率通过七种实际伤害事件的求值与详情', () => {
  const panel = makePanel({
    directDmgMult: 125, attributeAnomalyMult: 125, anomalyReleaseMult: 125, radianceMult: 125,
    disorderBaseMult: 450, turbulenceBaseMult: 450, anomalyDuration: 4,
  })
  const power = testAgent('power', { element: '电' })
  for (const damageType of ['normal', 'sharpen', 'attributeAnomaly', 'anomalyRelease', 'disorder', 'turbulence', 'radiance']) {
    const radiance = damageType === 'radiance'
    const owner = testAgent('owner', radiance ? { name: '蕾米埃尔', element: '流明' } : { element: '风' })
    const fixture = eventFixture({
      damageType, effects: [], agents: [owner, power], panels: { owner: panel, power: panel },
      skillDefinition: { multiplierMode: 'fixed', baseMult: 0 },
      prepared: [{ id: 'prepared', skillId: 'event-skill', anomalyPowerAgentId: radiance ? 'owner' : 'power',
        triggerAgentId: 'owner' }],
    })
    const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture))
    const numbers = runtime.getHitNumbers(fixture.hits[0])
    const detail = runtime.getHitDetail(fixture.hits[0])
    assert.ok(numbers && detail, damageType)
    assert.equal(numbers.perHit, detail.evaluation.perHit, damageType)
    assert.equal(numbers.result.skillMultiplierEvaluation.source, 'fixed', damageType)
    assert.equal(describeEventSkillMultiplier(detail)?.effectivePercent, '0%', damageType)
  }
})

await check('K4 同一事件的极性和数值修正分别生效', () => {
  const ordinary = withCurrentMultiplier(yanagi, {
    multiplierMode: 'event', baseMult: 0, multiplierCorrectionPercent: 15,
  })
  const polar = { ...ordinary, multiplierCorrectionPercent: 100, isPolarDisorder: true }
  const ordinaryResult = evaluate(ordinary)
  const polarResult = evaluate(polar)
  assert.equal(disorderLabelFromResult(ordinaryResult), '紊乱伤害')
  assert.equal(ordinaryResult.disorderMultFactor, 0.15)
  assert.equal(disorderLabelFromResult(polarResult), '极性紊乱')
  assert.equal(polarResult.disorderMultFactor, 1)

  const sameMultiplierPolar = evaluate({ ...ordinary, isPolarDisorder: true })
  assert.equal(disorderLabelFromResult(sameMultiplierPolar), '极性紊乱')
  assert.equal(sameMultiplierPolar.disorderExpected, ordinaryResult.disorderExpected)
})

await check('K6 普通增益与额外 Buff 的真实事件修正相同，禁用只影响该行', () => {
  const effect = createEmptyBuffEffect({
    id: 'p3-provider-correction', kind: 'fixed', stat: 'disorderBaseMultFactor',
    value: 30, applyTarget: 'self', enabledDefault: true,
  })
  const skill = withCurrentMultiplier(kafka, {
    multiplierMode: 'event', baseMult: 0, multiplierCorrectionPercent: 3, isPolarDisorder: true,
  })
  for (const opts of [
    { providerEffects: [effect] },
    { extraGains: [createExtraBuffGain({ id: 'p3-extra', sourceSlot: 1, applySlot: 1, effects: [effect] })] },
  ]) {
    const checkDetail = expected => calculation => {
      const text = buildEventValueTips(calculation).disorderZone.flatMap(group => group.items)
      assert.ok(text.some(line => line.includes(`倍率修正 ${expected}%`)), text.join('\n'))
    }
    const checked = evaluate(skill, {
      ...opts, precedingLine: true, disableProviderCorrection: true, compareAffix: true, checkDetail: checkDetail(3),
    })
    assert.equal(checked.disorderMultFactor, 0.03)
    const active = evaluate(skill, { ...opts, precedingLine: true, compareAffix: true, checkDetail: checkDetail(3.9) })
    assert.equal(active.disorderMultFactor, 0.039)
  }
})

await check('K11 固定紊乱最终倍率乘入有效修正且不再受时间补偿影响', () => {
  const skill = withCurrentMultiplier(yanagi, {
    multiplierMode: 'fixed', baseMult: 800, multiplierCorrectionPercent: 25,
  })
  assert.equal(evaluate(skill, { panelCorrection: 120, seconds: 4, checkDetail(calculation) {
    assert.deepEqual(describeEventSkillMultiplier(calculation), {
      source: '固定最终倍率', effectivePercent: '240%', correctionPercent: '25%',
    })
    const names = buildEventZoneDisplay(calculation).map(row => row.label)
    for (const name of ['紊乱基础倍率', '异常持续时间', '紊乱补偿倍率']) assert.ok(!names.includes(name), name)
    const text = buildEventValueTips(calculation).disorderZone.flatMap(group => group.items).join('\n')
    assert.match(text, /本次输入 800%/)
    assert.match(text, /合计倍率修正 30%/)
  } }).disorderZone, 2.4)
  assert.equal(evaluate(skill, { panelCorrection: 120, seconds: 8 }).disorderZone, 2.4)
  assert.equal(evaluate(skill, { panelCorrection: 120, seconds: 4, preparedBase: -800,
    checkDetail(calculation) {
      assert.deepEqual(describeEventSkillMultiplier(calculation), {
        source: '招式倍率与准备项合计', effectivePercent: '0%', correctionPercent: '25%',
      })
      assert.equal(calculation.evaluation.result.skillMultiplierEvaluation.fixedFinalPercent, 0)
      assert.ok(!buildEventZoneDisplay(calculation).some(row => row.label === '异常持续时间'))
    },
  }).disorderZone, 0)
  const byEvent = { ...skill, baseMult: 0, multiplierMode: 'event' }
  assert.equal(evaluate(byEvent, { panelCorrection: 120, seconds: 4, preparedBase: 800,
    checkDetail(calculation) {
      assert.equal(describeEventSkillMultiplier(calculation)?.source, '异常强度提供者的基础倍率与时间补偿')
    },
  }).disorderZone, 2.85)
})

await check('P3 已有倍率再加准备项时，数值和详情记录实际合计来源', () => {
  const skill = withCurrentMultiplier(yanagi, {
    multiplierMode: 'fixed', baseMult: 800, multiplierCorrectionPercent: 25,
  })
  const result = evaluate(skill, { panelCorrection: 120, seconds: 4, preparedBase: 100,
    compareMultiplierSource: true,
    checkDetail(calculation) {
      assert.deepEqual(describeEventSkillMultiplier(calculation), {
        source: '招式倍率与准备项合计', effectivePercent: '270%', correctionPercent: '25%',
      })
    },
  })
  assert.equal(result.disorderZone, 2.7)
  assert.deepEqual(result.skillMultiplierEvaluation, { source: 'prepared', fixedFinalPercent: 900 })
})

await check('P3 招式修正保留精度且只进入本次事件的倍率区', () => {
  const skill = withCurrentMultiplier(hugo, {
    multiplierMode: 'fixed', baseMult: 250, multiplierCorrectionPercent: 0.001,
  })
  const options = { ownerPanel: { anomalyReleaseMult: 60, anomalyReleaseMultFactor: 100 },
    compareMultiplierSource: true }
  const result = evaluate(skill, options)
  const uncorrected = evaluate({ ...skill, multiplierCorrectionPercent: 100 }, options)
  assert.equal(result.skillMultiplierCorrectionRatio, skill.multiplierCorrectionPercent / 100)
  assert.equal(result.directDmgMultZone, 0)
  assert.equal(result.anomalyReleaseMultZone, uncorrected.anomalyReleaseMultZone)
  assert.equal(uncorrected.anomalyReleaseMultZone, 0.6)
})

function useTestStorage() {
  const dom = new JSDOM('', { url: 'http://localhost/' })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: dom.window.localStorage,
  })
  return dom.window.localStorage
}

function storageSnapshot() {
  return JSON.stringify(
    Object.fromEntries(Object.entries(localStorage).sort(([a], [b]) => a.localeCompare(b))),
  )
}

const STORAGE_CUSTOM_KEY = 'zzz-hp-skill-library-custom'

await check('P2B 现行字段、克隆版本与显式决算 0 经导入导出往返', async () => {
  const io = packFixture()
  const incoming = {
    id: 'p2b-clone', name: '克隆招式', agentId: 'p2b-agent', damageType: 'normal',
    skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 250,
    multiplierCorrectionPercent: 25, isPolarDisorder: false,
    creationSource: 'clone', cloneRelationMode: 'follow', clonedFromSkillId: 'p2b-source',
    definitionRevision: 'rev-2', cloneSourceRevision: 'rev-1',
    intrinsicMultipliers: { settlementDmgMult: 0 },
  }
  const result = (await io.load(JSON.stringify({
    type: 'zzz-hp-schemes', schemes: {}, customSkills: [incoming],
  }), 'merge'))
  assert.deepEqual(result.errors, [])
  const [stored] = (await io.storage.readFullSnapshot()).customSkills
  assert.deepEqual({
    mode: stored.multiplierMode,
    talentKey: stored.multiplierTalentLevelKey,
    correction: stored.multiplierCorrectionPercent,
    polar: stored.isPolarDisorder,
    cloneSource: stored.creationSource,
    relation: stored.cloneRelationMode,
    clonedFrom: stored.clonedFromSkillId,
    revision: stored.definitionRevision,
    sourceRevision: stored.cloneSourceRevision,
    settlement: stored.intrinsicMultipliers,
  }, {
    mode: 'fixed', talentKey: null, correction: 25, polar: false,
    cloneSource: 'clone', relation: 'follow', clonedFrom: 'p2b-source',
    revision: 'rev-2', sourceRevision: 'rev-1',
    settlement: { settlementDmgMult: 0 },
  })
  const exported = JSON.parse((await io.dump()))
  const exportedSkill = exported.customSkills.find(skill => skill.id === 'p2b-clone')
  assert.equal(exportedSkill.multiplierCorrectionPercent, 25)
  assert.equal(exportedSkill.isPolarDisorder, false)
  assert.deepEqual(exportedSkill.intrinsicMultipliers, { settlementDmgMult: 0 })
  assert.equal(exportedSkill.cloneSourceRevision, 'rev-1')
  assert.equal(exportedSkill.definitionRevision, 'rev-2')
  assert.ok(!('baseMultFactor' in exportedSkill), '导出不含退役字段')
})

await check('P2B 局部保存省略决算沿用原值，显式 null 关闭', async () => {
  useTestStorage()
  const base = {
    id: 'p2b-partial', name: '局部保存', damageType: 'normal', multiplierMode: 'fixed',
    baseMult: 250, multiplierCorrectionPercent: 25, isPolarDisorder: false,
    intrinsicMultipliers: { settlementDmgMult: 12 }, settlementMult: 40,
  }
  replaceCustomSkills([base])
  upsertCustomSkill({ id: 'p2b-partial', name: '仅改名', damageType: 'normal' })
  const [renamed] = loadCustomSkills()
  assert.equal(renamed.name, '仅改名')
  assert.equal(renamed.multiplierMode, 'fixed')
  assert.equal(renamed.multiplierCorrectionPercent, 25)
  assert.equal(renamed.settlementMult, 40, '省略的结算倍率沿用原值')
  assert.deepEqual(renamed.intrinsicMultipliers, { settlementDmgMult: 12 }, '省略决算沿用原对象')
  upsertCustomSkill({ id: 'p2b-partial', name: '关闭决算', damageType: 'normal', intrinsicMultipliers: null })
  const [closed] = loadCustomSkills()
  assert.equal('intrinsicMultipliers' in closed, false, '显式 null 关闭并清除决算对象')
})

await check('P2B 未切换的本机批次拒绝读、改单条或删除并保留原字节', async () => {
  useTestStorage()
  const legacy = {
    id: 'old-local', name: '旧本机招式', source: 'custom', damageType: 'normal',
    baseMult: 250, baseMultFactor: 80,
  }
  const current = {
    id: 'p2b-keep', name: '现行招式', damageType: 'normal', multiplierMode: 'fixed',
    baseMult: 250, multiplierCorrectionPercent: 100, isPolarDisorder: false,
  }
  const original = JSON.stringify([legacy, current], null, 2)
  localStorage.setItem(STORAGE_CUSTOM_KEY, original)
  assert.throws(() => loadCustomSkills(), /old-local.*迁移/)
  assert.throws(() => upsertCustomSkill({ ...current, name: '现行改名' }), /old-local.*迁移/)
  assert.throws(() => removeCustomSkill('p2b-keep'), /old-local.*迁移/)
  assert.equal(localStorage.getItem(STORAGE_CUSTOM_KEY), original)

  replaceCustomSkills([current])
  upsertCustomSkill({ ...current, name: '现行改名' })
  assert.equal(loadCustomSkills()[0].name, '现行改名')
  removeCustomSkill('p2b-keep')
  assert.deepEqual(loadCustomSkills(), [])
})

await check('P2B 无法合法写入时保存前拒绝且存储不变', async () => {
  useTestStorage()
  const valid = {
    id: 'p2b-valid-before', name: '现行招式', source: 'custom', damageType: 'normal',
    baseMult: 250, multiplierMode: 'fixed', multiplierCorrectionPercent: 100, isPolarDisorder: false,
  }
  replaceCustomSkills([valid])
  const before = storageSnapshot()
  assert.throws(
    () => upsertCustomSkill({
      id: 'p2b-bad', name: '固定倍率留空', damageType: 'normal', multiplierMode: 'fixed',
    }),
    error => error instanceof CustomSkillValidationError && error.issues[0].field === 'baseMult',
  )
  assert.equal(storageSnapshot(), before)
  assert.throws(
    () => upsertCustomSkill({
      id: 'p2b-bad', name: '未知模式', damageType: 'normal', multiplierMode: 'other', baseMult: 250,
    }),
    error => error instanceof CustomSkillValidationError,
  )
  assert.equal(storageSnapshot(), before, '拒绝保存时保留原存储')
})

function collectSkillIds(value, out = []) {
  if (Array.isArray(value)) {
    value.forEach(item => collectSkillIds(item, out))
    return out
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'skillId' && typeof item === 'string') out.push(item)
      else collectSkillIds(item, out)
    }
  }
  return out
}

await check('P2B 导入批次中的非对象记录按原位置报错', async () => {
  useTestStorage()
  const valid = { id: 'p2b-valid', name: '有效招式', damageType: 'normal', multiplierMode: 'event', baseMult: 0, multiplierCorrectionPercent: 100, isPolarDisorder: false }
  assert.deepEqual(parseCustomSkillList([valid]).map(skill => skill.id), ['p2b-valid'])
  assert.deepEqual(parseCustomSkillList(null), [])
  assert.throws(
    () => parseCustomSkillList([valid, 42, valid]),
    error => error instanceof CustomSkillValidationError
      && error.issues.length === 1
      && error.issues[0].index === 1,
  )
})

await check('P2B 合并按定义重写同 ID 引用并保留字段', async () => {
  const io = packFixture()
  const currentSkill = fields => ({
    id: 'p2b-shared', name: '共享直伤', damageType: 'normal', multiplierMode: 'fixed',
    baseMult: 250, multiplierCorrectionPercent: 100, isPolarDisorder: false, ...fields,
  })
  await io.storage.commitSchemeIdentityBatchV4({ customSkills: { put: normalizeCustomSkillBatchForWrite([currentSkill({}), currentSkill({ id: 'p2b-split', name: '待换号直伤' })]) } })
  const scheme = (name, skillId) => ({
    id: `s:${name}`, folder: '', name, order: 0, savedAt: 1,
    teamSlots: [{ id: 'slot-0', agentId: 'p2b-agent' }],
    panelState: {},
    slots: [{ prepared: [{ id: `${name}-prepared`, skillId }], flow: [{ id: `${name}-line`, preparedId: `${name}-prepared`, count: 1 }] }],
  })
  const result = (await io.load(JSON.stringify({
    type: 'zzz-hp-schemes',
    schemes: {
      's:同定义': scheme('同定义', 'p2b-shared'),
      's:异定义': scheme('异定义', 'p2b-split'),
    },
    customSkills: [
      currentSkill({}),
      currentSkill({ id: 'p2b-split', name: '待换号直伤', multiplierCorrectionPercent: 25 }),
    ],
  }), 'merge'))
  assert.deepEqual(result.errors, [])
  assert.equal(result.remappedSkills, 1, '异修正极性等不同定义按现行规则换号')
  const stored = (await io.storage.readFullSnapshot()).store
  const schemes = Object.values(stored.schemes)
  const sameIds = collectSkillIds(schemes.find(entry => entry.name === '同定义'))
  const splitIds = collectSkillIds(schemes.find(entry => entry.name === '异定义'))
  assert.ok(sameIds.includes('p2b-shared'), '同 ID 同定义不换号')
  const splitRef = splitIds.find(id => id !== 'p2b-split')
  assert.ok(splitRef, '异定义引用被重写到新 ID')
  const skills = (await io.storage.readFullSnapshot()).customSkills
  assert.equal(skills.filter(skill => skill.id === 'p2b-shared').length, 1)
  assert.ok(skills.some(skill => skill.id === splitRef && skill.multiplierCorrectionPercent === 25))
})

await check('P2B 合并失败不部分写入任何存储键', async () => {
  const io = packFixture()
  const legacy = {
    id: 'old-local', name: '旧本机招式', source: 'custom', damageType: 'normal',
    baseMult: 250, baseMultFactor: 80,
  }
  await io.storage.commitSchemeIdentityBatchV4({ customSkills: { put: [legacy] } })
  const before = await io.storage.readFullSnapshot()
  const result = (await io.load(JSON.stringify({
    type: 'zzz-hp-schemes',
    schemes: {
      's:新方案': {
        id: 's:新方案', folder: '', name: '新方案', order: 0, savedAt: 1,
        teamSlots: [{ id: 'slot-0', agentId: 'p2b-agent' }], panelState: {}, slots: [],
      },
    },
    customSkills: [{
      id: 'p2b-event', name: '事件直伤', damageType: 'normal', multiplierMode: 'event',
      baseMult: 0, multiplierCorrectionPercent: 100, isPolarDisorder: false,
    }],
  }), 'merge'))
  assert.ok(result.errors.length, '本机旧记录未迁移时合并失败应返回错误')
  assert.equal(result.added, 0)
  assert.deepEqual(await io.storage.readFullSnapshot(), before, '失败批次不得写入方案、组或招式')
  assert.deepEqual((await io.storage.readFullSnapshot()).store.schemes, {})
})

await check('P4c 本机旧招式存储合并导入在返回结构内报迁移且不改字节', async () => {
  const io = packFixture()
  const legacy = {
    id: 'p4c-local-legacy', name: '本机旧招式', agentId: 'p4c-agent', source: 'custom',
    damageType: 'normal', skillTypes: ['basic'], baseMult: 250, baseMultFactor: 100,
  }
  await io.storage.commitSchemeIdentityBatchV4({ customSkills: { put: [legacy] } })
  const before = await io.storage.readFullSnapshot()
  const incoming = {
    id: 'p4c-incoming-current', name: '导入现行招式', agentId: 'p4c-agent', source: 'custom',
    damageType: 'normal', skillTypes: ['basic'], baseMult: 250, multiplierMode: 'fixed',
    multiplierTalentLevelKey: null, multiplierCorrectionPercent: 100, isPolarDisorder: false,
  }
  const result = (await io.load(JSON.stringify({
    type: 'zzz-hp-schemes', schemes: {}, customSkills: [incoming],
  }), 'merge'))
  assert.equal(result.added, 0)
  assert.match(result.errors.join(' '), /自建招式数据无法写入/)
  assert.match(result.errors.join(' '), /p4c-local-legacy/)
  assert.deepEqual(await io.storage.readFullSnapshot(), before)
})
await check('K9 离线转换后的个人方案经正常导入、重开和导出仍指向同一招式', async () => {
  const { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } = await import('node:fs')
  const { spawnSync } = await import('node:child_process')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const io = packFixture()
  const name = '转换后的个人方案'
  const id = schemeStorageKey('', name)
  const skill = {
    id: 'k9-local', name: '旧自建招式', agentId: 'k9-owner', source: 'custom',
    damageType: 'normal', skillTypes: ['basic'], baseMult: 250, baseMultFactor: 100,
  }
  const group = {
    id: 'k9-group', name: '方案招式组', agentId: skill.agentId, source: 'custom',
    members: [{ skillId: skill.id, order: 0, count: 1 }],
  }
  const prepared = { id: 'k9-prepare', skillGroupId: group.id, skillSource: 'custom' }
  const scheme = {
    id, name, folder: '', savedAt: 1, order: 0,
    teamSlots: [testSlot(skill.agentId)], panelState: {},
    slots: [{ prepared: [prepared], flow: [{ id: 'k9-flow', preparedId: prepared.id, count: 1 }] }],
  }
  const ordinaryId = schemeStorageKey('', '普通出招')
  const ordinary = { ...scheme, id: ordinaryId, name: '普通出招', slots: [{
    prepared: [{ id: 'ordinary', skillId: skill.id, skillSource: 'custom' }],
    flow: [{ id: 'strike', preparedId: 'ordinary', count: 1 }],
  }] }
  const oldFile = JSON.stringify({ type: 'zzz-hp-schemes',
    schemes: { [id]: scheme, [ordinaryId]: ordinary }, customSkills: [skill], skillGroups: [group] })
  const before = await io.storage.readFullSnapshot()
  const early = (await io.load(oldFile, 'merge'))
  assert.equal(early.added, 0)
  assert.match(early.errors.join(' '), /baseMultFactor/)
  assert.deepEqual(await io.storage.readFullSnapshot(), before)

  const directory = mkdtempSync(join(tmpdir(), 'zzz-hp-skill-multiplier-'))
  const [catalogue, schemes, output] = ['catalogue.json', 'schemes.json', 'candidate.json']
    .map(filename => join(directory, filename))
  try {
    writeFileSync(catalogue, '{"skills":[]}', 'utf8')
    writeFileSync(schemes, oldFile, 'utf8')
    const cli = fileURLToPath(new URL(
      '../../zzz-hp-backend/scripts/skill-multiplier-offline-conversion.mjs', import.meta.url,
    ))
    const result = spawnSync(process.execPath, [cli,
      '--catalogue', catalogue, '--schemes', schemes, '--out', output,
    ], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
    assert.equal(result.status, 0, result.error?.message ?? result.stderr ?? result.stdout)
    const report = JSON.parse(result.stdout)
    assert.equal(report.acceptedCount, 1)
    assert.equal(report.rejectedCount, 0)
    assert.equal(readFileSync(schemes, 'utf8'), oldFile)
    assert.equal(readFileSync(catalogue, 'utf8'), '{"skills":[]}')

    const candidate = readFileSync(output, 'utf8')
    const imported = (await io.load(candidate, 'merge'))
    assert.deepEqual(imported.errors, [])
    assert.equal(imported.added, 2)
    assert.equal(imported.remappedSkills, 0)
    const [local] = (await io.storage.readCatalogSnapshot()).schemeList.filter(row => row.name === name)
    io.storage.close()
    const reopened = (await io.storage.readScheme(local.id))?.entry
    assert.ok(reopened, '按保存的方案 ID 重开')
    assert.equal(reopened.flowVariants.activeId, null)
    const [isolated] = reopened.flowVariants.variants
    assert.match(isolated.reason, /旧技能组.*自行重建/)
    assert.deepEqual(JSON.parse(isolated.rawJson).slots, scheme.slots)
    const editable = Object.values((await io.storage.readFullSnapshot()).store.schemes).find(item => item.name === ordinary.name)
    const skillAfter = (await io.storage.readFullSnapshot()).customSkills[0]
    const groupAfter = (await io.storage.readFullSnapshot()).customGroups[0]
    assert.equal(skillAfter.id, skill.id)
    assert.equal(groupAfter.id, group.id)
    const { hits, missingSkillIds } = resolveFlow({
      slots: editable.slots, teamSlots: editable.teamSlots,
      findSkill: id => id === skillAfter.id ? skillAfter : null,
    })
    assert.deepEqual(missingSkillIds, [])
    assert.deepEqual(hits.map(hit => [hit.skill.id, hit.effectiveBaseMult]), [[skill.id, 250]])
    assert.equal(evaluate(skillAfter).directDmgMultZone, 2.5)
    const exported = JSON.parse((await io.dump()))
    const exportedScheme = Object.values(exported.schemes).find(item => item.id === id)
    assert.equal(exportedScheme.flowVariants.variants[0].rawJson, isolated.rawJson)
    assert.equal(JSON.parse(isolated.rawJson).slots[0].prepared[0].skillGroupId, group.id)
    assert.equal(exported.schemes[ordinaryId].slots[0].prepared[0].skillId, skill.id)
    assert.equal(exported.skillGroups[0].members[0].skillId, skill.id)
    assert.equal(exported.customSkills[0].multiplierMode, 'fixed')
    assert.equal(Object.hasOwn(exported.customSkills[0], 'baseMultFactor'), false)

    await io.storage.commitSchemeIdentityBatchV4({ customSkills: { put: [skill] } })
    const replacement = (await io.load(candidate))
    assert.deepEqual(replacement.errors, [])
    assert.equal(replacement.added, 2)
    assert.equal((await io.storage.readFullSnapshot()).customSkills[0].id, skill.id)
    assert.ok((await io.storage.readCatalogSnapshot()).schemeList.some(row => row.name === name))
  } finally {
    for (const file of [catalogue, schemes, output]) if (existsSync(file)) unlinkSync(file)
    rmdirSync(directory)
  }
})

await check('K10 源修改后同一运行时热缓存只更新持续跟随事件', async () => {
  const { createPinia } = await import('pinia')
  const { useCalculatorBuffStore } = await import('../src/stores/calculatorBuffs.ts')
  const { hitEvalCacheDebugStats } = await import('../src/utils/hitEvalCache.ts')
  const store = useCalculatorBuffStore(createPinia())
  const source = withCurrentMultiplier(yanagi, {
    source: 'preset', creationSource: 'manual', cloneRelationMode: 'none',
    clonedFromSkillId: null, cloneSourceRevision: null, definitionRevision: 'before-source-edit',
    multiplierMode: 'event', baseMult: 0, multiplierCorrectionPercent: 15, isPolarDisorder: false,
  })
  const snapshot = {
    ...source, id: 'k10-snapshot', name: '一次克隆', creationSource: 'clone', cloneRelationMode: 'snapshot',
    clonedFromSkillId: source.id, cloneSourceRevision: source.definitionRevision, definitionRevision: 'snapshot-own-revision',
  }
  const follower = {
    ...snapshot, id: 'k10-follow', name: '持续跟随', cloneRelationMode: 'follow', definitionRevision: 'original-follower-revision',
  }
  store.presetSkills = [source, follower, snapshot]
  assert.equal(store.skillRelationState(snapshot.id), 'current')
  const changed = { ...source, multiplierCorrectionPercent: 25, isPolarDisorder: true, definitionRevision: 'after-source-edit' }
  const refreshedFollower = {
    ...follower, definitionRevision: 'updated-follower-revision', cloneSourceRevision: changed.definitionRevision,
  }
  const actors = [testAgent(source.agentId), testAgent('k10-provider')]
  const teamSlots = actors.map(actor => testSlot(actor.id))
  const slots = [{
    prepared: [follower, snapshot].map(skill => ({
      id: 'prepare-' + skill.id, skillId: skill.id, anomalyPowerAgentId: actors[1].id, triggerAgentId: actors[0].id,
    })),
    flow: [follower, snapshot].map(skill => ({ id: 'hit-' + skill.id, preparedId: 'prepare-' + skill.id, count: 1 })),
  }]
  const resolveHits = () => resolveFlow({ slots, teamSlots, findSkill: store.findSkill }).hits
  const initialHits = resolveHits()
  assert.equal(initialHits.length, 2)
  const runtime = createBuffCalculationRuntime({
    contextInput: {
      isMb: false, teamSlots, agents: actors, wengines: [], bangboo: dummyBangboo(), bangbooRefine: 1,
      driveDiscs: [], mainSlotIndex: 0, driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
      enemyInput: { level: 60, defense: 953, resistanceType: 'normal', vulnerableMultiplier: 1, staggerMultiplier: 2, specialMultiplier: 1 },
      baseDamageSource: 'atk', hits: initialHits,
      activeSlotPanels: {
        [actors[0].id]: makePanel(),
        [actors[1].id]: makePanel({ disorderBaseMult: 450, disorderCompMult: 125, disorderBaseMultFactor: 100, anomalyDuration: 4 }),
      },
    },
    externalPanelPolicy: 'configured', mainExternal: null, sourceExtraGains: [],
  })
  const initial = initialHits.map(hit => runtime.getHitNumbers(hit))
  assert.deepEqual(initial.map(entry => entry.result.disorderZone), [1.425, 1.425])
  const firstFollowerDetail = runtime.getHitDetail(initialHits[0])
  assert.equal(firstFollowerDetail.evaluation.result.hasPolarDisorder, false)
  const beforeWarm = hitEvalCacheDebugStats().hits
  initialHits.forEach((hit, index) => assert.equal(runtime.getHitNumbers(hit), initial[index]))
  assert.equal(hitEvalCacheDebugStats().hits, beforeWarm + 2)

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /\/api\/calculator-buffs\/skills$/)
    if (init?.method === 'PUT') {
      const payload = JSON.parse(init.body)
      assert.equal(payload.id, source.id)
      assert.equal(payload.multiplierCorrectionPercent, 25)
      assert.equal(payload.isPolarDisorder, true)
    }
    const data = init?.method === 'PUT' ? changed : [changed, refreshedFollower, snapshot]
    return new Response(JSON.stringify({ code: 200, data }))
  }
  try {
    await store.upsertPresetSkillDoc(changed)
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(store.skillRelationState(follower.id), 'following')
  assert.equal(store.skillRelationState(snapshot.id), 'changed')
  const afterHits = resolveHits()
  assert.deepEqual(afterHits.map(hit => hit.skill.id), [follower.id, snapshot.id])
  const after = afterHits.map(hit => runtime.getHitNumbers(hit))
  assert.deepEqual(after.map(entry => entry.result.disorderZone), [2.375, 1.425])
  assert.equal(after[1], initial[1], '一次克隆继续采用已缓存的自身定义')
  assert.deepEqual(after.map(entry => entry.result.hasPolarDisorder), [true, false])
  afterHits.forEach((hit, index) => {
    const evaluation = runtime.getHitDetail(hit)?.evaluation
    assert.equal(evaluation?.result.disorderZone, after[index].result.disorderZone)
    assert.equal(evaluation?.perHit, after[index].perHit)
  })
})

assert.ok(ran > 0, '招式倍率回归至少应执行一项')
assert.equal(failures, 0, '招式倍率事件与管理侧回归')
