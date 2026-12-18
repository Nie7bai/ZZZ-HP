import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { loadVueSetupImports } from './_vueSetupHarness.mjs'

const dom = new JSDOM('<main id="test-app"></main>', { url: 'http://localhost/' })
const globals = new Map()
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'SVGElement', 'HTMLElement', 'Node', 'localStorage', 'sessionStorage']) {
  globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] })
}
let app
const originalFetch = globalThis.fetch
try {
  const vue = await import('vue')
  const { nextTick, createRenderer } = vue
  const { nodeOps, patchProp } = await import('@vue/runtime-dom')
  const { parse, compileScript } = await import('@vue/compiler-sfc')
  const { default: ts } = await import('typescript')
  const source = new URL('../src/components/admin/calculator/AdminSkillLibraryPanel.vue', import.meta.url)
  async function compile(url, children = {}) {
    const imports = await loadVueSetupImports(url)
    const { descriptor } = parse(readFileSync(url, 'utf8'), { filename: fileURLToPath(url) })
    const script = compileScript(descriptor, { id: url.pathname.split('/').at(-1), inlineTemplate: true })
    const code = ts.transpileModule(script.content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText
    const compiled = { exports: {} }
    new Function('require', 'module', 'exports', code)((name) => {
      if (name === 'vue') return vue
      if (name in imports) return imports[name]
      if (name in children) return { __esModule: true, default: children[name] }
      if (name.endsWith('.css')) return {}
      if (name.endsWith('.vue')) return { __esModule: true, default: { render: () => null } }
      throw new Error('未提供组件依赖 ' + name)
    }, compiled, compiled.exports)
    return { component: compiled.exports.default, imports }
  }
  const children = {}
  for (const path of [
    'components/admin/calculator/AgentFuzzySelect.vue',
    'components/calculator/SkillIntrinsicMultipliersFields.vue',
  ]) {
    children['@/' + path] = (await compile(new URL('../src/' + path, import.meta.url))).component
  }
  const { component, imports } = await compile(source, children)
  const { useCalculatorBuffStore } = imports['@/stores/calculatorBuffs']
  const { createPinia } = imports.pinia
  const { resolveFlow } = await import('../src/utils/resolvedHit.ts')
  const { createBuffCalculationRuntime } = await import('../src/utils/skillFlowCalculation.ts')
  const { createDefaultAffixDriveDiscMainStats } = await import('../src/types/calculatorPanel.ts')
  const { dummyBangboo, makePanel, testAgent, testSlot } = await import('./_effectPipelineHarness.mjs')
  const { document } = dom.window
  const { createApp } = createRenderer({
    ...nodeOps, patchProp,
    createElement: (tag) => document.createElement(tag),
    createText: (value) => document.createTextNode(value),
    createComment: (value) => document.createComment(value),
    querySelector: (selector) => document.querySelector(selector),
    insertStaticContent(value, parent, anchor) {
      const template = document.createElement('template')
      template.innerHTML = value
      const fragment = template.content
      const first = fragment.firstChild
      const last = fragment.lastChild
      parent.insertBefore(fragment, anchor)
      return [first, last]
    },
  })
  const pinia = createPinia()
  const store = useCalculatorBuffStore(pinia)
  const primary = {
    skillParameters: { status: 'multiple', stunRatio: null, stunRatioGrowth: null,
      spRecovery: 0, spRecoveryGrowth: 0, rpRecovery: null, rpRecoveryGrowth: null },
    id: 'source-dom', source: 'preset', agentId: '', name: '实际组件来源招式',
    damageType: 'normal', skillTypes: ['basic'], baseMult: 310, definitionRevision: 'before',
    creationSource: 'nanoka', cloneRelationMode: 'none',
    multiplierMode: 'growth', multiplierTalentLevelKey: 'basic',
    damagePercentage: 20000, damagePercentageGrowth: 1000,
  }
  const pending = { ...primary, id: 'pending-dom', name: '仍待选择的招式', creationSource: null,
    definitionRevision: 'pending-r1', damagePercentage: 31510, damagePercentageGrowth: 1910 }
  store.presetSkills = [primary, pending]
  const owner = 'clone-dom-agent'
  const teamSlots = [testSlot(owner)]
  const skillTalentLevelsByAgent = { [owner]: { basic: 12 } }
  function settleFlow(skillIds, group = null) {
    const prepared = skillIds.map(skillId => ({ id: 'prepare-' + skillId, skillId }))
    if (group) prepared.push({ id: 'prepare-group', skillGroupId: group.id })
    const flow = prepared.map(item => ({
      id: 'flow-' + item.id, preparedId: item.id, count: 1, staggerPhase: 'normal',
    }))
    const { hits, missingSkillIds } = resolveFlow({
      slots: [{ prepared, flow }], teamSlots, skillTalentLevelsByAgent, findSkill: store.findSkill,
      findSkillGroup: id => id === group?.id ? group : null,
    })
    const runtime = createBuffCalculationRuntime({
      contextInput: {
        isMb: false, teamSlots, agents: [testAgent(owner)], wengines: [], bangboo: dummyBangboo(),
        bangbooRefine: 1, driveDiscs: [], mainSlotIndex: 0,
        driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
        enemyInput: { level: 60, defense: 953, resistanceType: 'normal', vulnerableMultiplier: 1,
          staggerMultiplier: 2, specialMultiplier: 1 },
        baseDamageSource: 'atk', activeSlotPanels: { [owner]: makePanel() }, hits, skillTalentLevelsByAgent,
      },
      externalPanelPolicy: 'configured', mainExternal: null, sourceExtraGains: [],
    })
    const events = hits.map((hit) => {
      const detail = runtime.getHitDetail(hit)?.evaluation
      const numbers = runtime.getHitNumbers(hit)
      assert.ok(detail && numbers)
      assert.equal(detail.result.directDmgMultZone, hit.effectiveBaseMult / 100)
      assert.equal(detail.perHit, numbers.perHit)
      return { hitId: hit.id, skillId: hit.skill.id, baseMult: hit.effectiveBaseMult, perHit: numbers.perHit }
    })
    return { events, missingSkillIds }
  }
  const requests = []
  let nextError = ''
  let serverCreated = 0
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    const method = init?.method
    const body = init?.body ? JSON.parse(init.body) : null
    requests.push({ target, method, body })
    let status = 200
    let data
    if (method === 'PUT' && target.endsWith('/calculator-buffs/skills')) {
      if (nextError) {
        const message = nextError
        nextError = ''
        return new Response(JSON.stringify({ code: 400, message }), { status: 400 })
      }
      if (body.id) {
        const existing = store.presetSkills.find(skill => skill.id === body.id)
        assert.ok(existing, '只能在夹具中更新存在招式')
        data = { ...existing, ...body, definitionRevision: 'edited-' + requests.length }
      } else {
        serverCreated += 1
        data = { ...body, id: 'copy-dom-' + serverCreated, definitionRevision: 'created-' + serverCreated }
      }
    } else if (method === 'DELETE' && target.startsWith('/api/calculator-buffs/skills/')) {
      data = { id: decodeURIComponent(target.split('/').at(-1)) }
    } else if (!method && target.endsWith('/calculator-buffs/skills')) {
      data = store.presetSkills
    } else {
      status = 500
      data = { error: '未提供测试请求 ' + method + ' ' + target }
    }
    return new Response(JSON.stringify({ code: status, data }), { status })
  }
  app = createApp(component)
  app.use(pinia)
  app.mount(dom.window.document.querySelector('#test-app'))
  const list = () => [...document.querySelectorAll('button.list-item')]
  const panelNode = () => document.querySelector('form.editor-form')
  const findButton = (label) => [...panelNode().querySelectorAll('button')].find(button => button.textContent.trim() === label)
  async function click(button) {
    assert.ok(button, '实际组件已显示目标按钮')
    button.click()
    await new Promise(resolve => setImmediate(resolve))
    await nextTick()
  }
  async function selectSkill(name) {
    await click(list().find(button => button.querySelector('.list-name').textContent.trim() === name))
  }
  const setInput = async (input, value, event = 'input') => {
    assert.ok(input, '实际组件已显示目标输入')
    input.value = value
    input.dispatchEvent(new dom.window.Event(event, { bubbles: true }))
    await nextTick()
  }
  const choose = (mode) => click(panelNode().querySelector('input[type=radio][value=' + mode + ']'))
  const levels = () => [...panelNode().querySelectorAll('.skill-growth-levels li strong')].map(item => item.textContent)
  const save = (label) => click(findButton(label))

  await selectSkill(primary.name)
  const panel = panelNode()
  assert.ok(panel?.textContent.includes('编辑招式'), '实际点击应进入编辑区')
  assert.match(panel.textContent, /多组参数/)
  const rawInputs = () => [...panelNode().querySelectorAll('.parameter-panel input[type=number]')]
  assert.deepEqual(rawInputs().map(input => input.value), ['', '', '0', '0', '', ''])
  const actualButton = findButton('克隆为新招式')
  assert.ok(actualButton, 'K1 管理招式库已选中 A，应出现克隆入口')
  assert.match(panel.textContent, /取自 Nanoka/)
  assert.deepEqual([levels().length, levels()[0], levels()[11], levels()[13], levels()[15]], [16, '200%', '310%', '330%', '350%'])
  assert.match(panel.textContent, /200%\s*\+\s*10 个百分点 × \(12 − 1\) = 310%/)
  const firstLevelInput = [...panel.querySelectorAll('label.field')]
    .find(label => label.textContent.includes('一级倍率')).querySelector('input')
  await setInput(firstLevelInput, '0')
  assert.equal(levels()[0], '0%')
  assert.match(panel.textContent, /该等级的基础倍率是 0%/)
  await setInput(firstLevelInput, '200')
  await click(actualButton)
  assert.match(panel.textContent, /持续跟随/)
  assert.match(panel.textContent, /一次克隆/)
  assert.equal(findButton('创建副本').disabled, true)
  await choose('snapshot')
  assert.equal(panel.querySelector('fieldset.skill-definition-fields').disabled, false)
  await click(findButton('取消克隆'))
  assert.equal(store.presetSkills.length, 2)
  assert.equal(requests.length, 0)

  await click(findButton('克隆为新招式'))
  await choose('snapshot')
  await setInput(panelNode().querySelector('input[placeholder=显示名称]'), '一次克隆 C')
  const originalGrowth = [...panelNode().querySelectorAll('label.field')].find(label => label.textContent.includes('每级增量')).querySelector('input')
  await setInput(originalGrowth, '')
  await save('创建副本')
  assert.match(panelNode().querySelector('[role=alert]').textContent, /每级增量/)
  assert.equal(requests.length, 0, '成长表单无效时不触发写请求')
  await setInput(originalGrowth, '10')
  nextError = '源招式已更新，请重新打开新建草稿'
  await save('创建副本')
  assert.match(panelNode().querySelector('[role=alert]').textContent, /重新打开新建草稿/)
  assert.equal(store.presetSkills.length, 2)
  assert.equal(requests[0].body.cloneSourceRevision, 'before')
  await save('创建副本')
  const clone = store.presetSkills.find(skill => skill.name === '一次克隆 C')
  assert.equal(clone.creationSource, 'clone')
  assert.equal(clone.clonedFromSkillId, primary.id)
  assert.notEqual(clone.id, primary.id)
  assert.equal(levels()[11], '310%')
  assert.match(panelNode().textContent, /来源未变化/)
  assert.deepEqual(settleFlow([primary.id, clone.id]).events.map(event => event.baseMult), [310, 310])

  await selectSkill(primary.name)
  await selectSkill(clone.name)
  assert.equal(findButton('克隆为新招式'), undefined)
  await setInput([...panelNode().querySelectorAll('label.field')].find(label => label.textContent.includes('每级增量')).querySelector('input'), '12')
  assert.equal(levels()[11], '332%')
  await save('保存修改')
  assert.equal(store.presetSkills.find(skill => skill.id === clone.id).damagePercentageGrowth, 1200)
  assert.equal(store.presetSkills.find(skill => skill.id === primary.id).damagePercentageGrowth, 1000)
  assert.deepEqual(settleFlow([primary.id, clone.id]).events.map(event => event.baseMult), [310, 332])
  await selectSkill(primary.name)
  const first = [...panelNode().querySelectorAll('label.field')].find(label => label.textContent.includes('一级倍率')).querySelector('input')
  await setInput(rawInputs()[0], '1950')
  await setInput(rawInputs()[1], '90')
  assert.doesNotMatch(panelNode().textContent, /已人工核对/)
  const protection = () => panelNode().querySelector('input[aria-label="禁止 Nanoka 覆盖"]')
  assert.equal(protection().checked, false)
  await click(protection())
  await save('保存修改')
  await selectSkill(primary.name)
  assert.deepEqual(rawInputs().map(input => input.value), ['1950', '90', '0', '0', '', ''])
  assert.match(panelNode().textContent, /手动修改/)
  assert.equal(protection().checked, true)
  await click(protection())
  await save('保存修改')
  await selectSkill(primary.name)
  assert.equal(protection().checked, false)
  assert.match(panelNode().textContent, /手动修改/)
  assert.deepEqual(settleFlow([primary.id, clone.id]).events.map(event => event.baseMult), [310, 332])
  await setInput(first, '225')
  await save('保存修改')
  await selectSkill(clone.name)
  assert.match(panelNode().textContent, /已断开/)
  assert.deepEqual(settleFlow([primary.id, clone.id]).events.map(event => event.baseMult), [335, 332])

  await selectSkill(primary.name)
  await click(findButton('克隆为新招式'))
  await choose('follow')
  await setInput(panelNode().querySelector('input[placeholder=显示名称]'), '持续跟随 B')
  assert.equal(panelNode().querySelector('fieldset.skill-definition-fields').disabled, true)
  assert.equal(panelNode().querySelector('input[placeholder=显示名称]').matches(':disabled'), false)
  assert.equal(levels()[15], '375%')
  await save('创建副本')
  const follower = store.presetSkills.find(skill => skill.name === '持续跟随 B')
  assert.equal(follower.cloneRelationMode, 'follow')
  assert.equal(follower.cloneSourceRevision, null)
  assert.equal(findButton('克隆为新招式'), undefined)
  const group = {
    id: 'mixed-clones', name: '两种副本同组', agentId: owner, source: 'preset',
    members: [follower, clone].map((skill, order) => ({ skillId: skill.id, order, count: 1, includeInFlow: true })),
  }
  const flowBeforeDelete = settleFlow([primary.id, follower.id, clone.id], group)
  assert.deepEqual(flowBeforeDelete.events.map(event => event.baseMult), [335, 335, 332, 335, 332])

  await selectSkill(primary.name)
  let approve = false
  let confirmation = ''
  dom.window.confirm = value => { confirmation = value; return approve }
  await save('删除')
  assert.match(confirmation, /持续跟随「持续跟随 B」.*暂不可用/)
  assert.match(confirmation, /一次克隆「一次克隆 C」.*可继续使用/)
  assert.equal(store.presetSkills.length, 4)
  approve = true
  await save('删除')
  assert.equal(store.presetSkills.length, 3)
  const flowAfterDelete = settleFlow([primary.id, follower.id, clone.id], group)
  assert.deepEqual(flowAfterDelete.missingSkillIds, [primary.id, follower.id])
  assert.deepEqual(flowAfterDelete.events, flowBeforeDelete.events.filter(event => event.skillId === clone.id))
  assert.ok(!store.skillsForAgent(owner).some(skill => skill.id === follower.id))
  assert.ok(!store.skillsSelectableForGroup(owner, group.id).some(skill => skill.id === follower.id))
  await selectSkill(follower.name)
  assert.match(panelNode().textContent, /源招式缺失，暂不可用/)
  assert.equal(levels().length, 0)
  await selectSkill(clone.name)
  assert.match(panelNode().textContent, /源招式缺失/)
  assert.equal(levels()[11], '332%')
  const multiplierSelect = [...panelNode().querySelectorAll('label.field')].find(label => label.textContent.includes('倍率模式')).querySelector('select')
  await setInput(multiplierSelect, 'fixed', 'change')
  const fixed = [...panelNode().querySelectorAll('label.field')].find(label => label.textContent.includes('基础倍率%')).querySelector('input')
  await setInput(fixed, '275')
  await save('保存修改')
  await selectSkill(pending.name)
  await setInput(panelNode().querySelector('select[aria-label=创建来源]'), 'nanoka', 'change')
  await save('保存修改')
  assert.deepEqual(
    [requests.at(-1).body.damagePercentage, requests.at(-1).body.damagePercentageGrowth],
    [31510, 1910], '只补录来源时，不改变原始成长参数',
  )
  assert.equal(store.presetSkills.find(skill => skill.id === pending.id).creationSource, 'nanoka')
  await selectSkill(clone.name)
  assert.match(panelNode().textContent, /源招式缺失/)
  assert.equal(store.presetSkills.find(skill => skill.id === clone.id).baseMult, 275)
  assert.equal(store.presetSkills.find(skill => skill.id === clone.id).cloneSourceRevision, 'before')
  assert.deepEqual(settleFlow([follower.id, clone.id], group).events.map(event => event.baseMult), [275, 275])
  console.log('K1/K3/K4/K6/K10/K11 实际 Vue 交互、请求、读回、提示和流程结算通过')

  app.unmount()
  app = null
  const confirmDialog = await compile(new URL('../src/components/admin/AdminConfirmDialog.vue', import.meta.url))
  const collection = await compile(new URL('../src/components/admin/calculator/AdminNanokaCollectPanel.vue', import.meta.url), {
    '@/components/admin/AdminConfirmDialog.vue': confirmDialog.component,
  })
  const eligible = store.findSkill(pending.id)
  const expect = { baseMult: eligible.baseMult, damagePercentage: eligible.damagePercentage,
    damagePercentageGrowth: eligible.damagePercentageGrowth, multiplierMode: 'growth', multiplierTalentLevelKey: 'basic' }
  const overwrite = { id: eligible.id, name: eligible.name, from: eligible.baseMult, to: 550, expect,
    previousMultiplierMode: 'growth', previousMultiplierTalentLevelKey: 'basic',
    doc: { ...eligible, baseMult: 550, damagePercentage: 33000, damagePercentageGrowth: 2000 } }
  const plans = {
    'preview-1': { create: [], overwrite: [overwrite], existingManual: [] },
    'preview-2': { create: [], overwrite: [], existingManual: [{
      id: clone.id, name: clone.name, damageType: 'normal', creationSource: 'clone',
      localBaseMult: 275, importedBaseMult: 550, reason: '克隆招式受保护，保留现有倍率',
    }] },
  }
  const scanEntries = [
    { id: 'scan-eligible', name: '可覆盖角色', skillCount: 1, nanokaSkillCount: 1 },
    { id: 'scan-protected', name: '仅有受保护招式', skillCount: 1, nanokaSkillCount: 0 },
  ]
  const applied = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    const respond = data => new Response(JSON.stringify(data))
    if (target.endsWith('/agent-skill-gaps?includeExisting=1')) return respond({ code: 200, data: scanEntries })
    if (target === 'https://static.nanoka.cc/manifest.json') return respond({ zzz: { latest: 'fixture-build' } })
    if (target === 'https://static.nanoka.cc/zzz/fixture-build/character.json') {
      return respond({ 'preview-1': { code: scanEntries[0].id }, 'preview-2': { code: scanEntries[1].id } })
    }
    if (/^https:\/\/static\.nanoka\.cc\/zzz\/fixture-build\/zh\/character\/preview-[12]\.json$/.test(target)) return respond({})
    if (target === '/api/admin/nanoka/collect-skills') {
      const { nanokaId } = JSON.parse(init.body)
      const plan = { skipSame: [], pending: [], unmatchedLocal: [], ...plans[nanokaId] }
      return respond({ code: 200, data: { supportsSelection: true, plan } })
    }
    if (target === '/api/admin/nanoka/apply-skills') {
      applied.push(JSON.parse(init.body))
      return respond({ code: 200, data: { created: 0, updated: 1, skipped: 0,
        details: [{ id: eligible.id, ok: true }], plan: { skipSame: [] } } })
    }
    throw new Error('未提供采集夹具请求 ' + target)
  }
  app = createApp(collection.component)
  app.provide(collection.imports['vue-router'].routerKey, {})
  app.mount(document.querySelector('#test-app'))
  const button = label => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
  await click(button('招式倍率'))
  await click(button('扫描'))
  await click(document.querySelector('.skill-toggle input'))
  await click(button('全选当前列表'))
  await click(button('采集并预览（2）'))
  const review = document.querySelector('.skill-review-row')
  assert.match(review.textContent, /一级 315\.1% · 每级 19\.1 个百分点 → 按技能等级成长 · 普通攻击 · 一级 330% · 每级 20 个百分点/)
  assert.equal(review.querySelector('input').checked, false)
  const protectedRow = document.querySelector('.skill-protected-row')
  assert.match(protectedRow.textContent, /克隆招式受保护，保留现有倍率/)
  assert.equal(protectedRow.querySelector('input'), null)
  assert.equal(applied.length, 0)
  assert.equal(button('录入勾选内容（0 条）').disabled, true)
  await click(review.querySelector('input'))
  await click(button('录入勾选内容（1 条）'))
  assert.equal(applied.length, 0)
  await click(document.querySelector('.confirm-dialog .confirm-btn-primary'))
  assert.deepEqual(applied.map(item => [item.nanokaId, item.selection]), [
    ['preview-1', [{ id: eligible.id, action: 'overwrite', expect }]],
  ])
  console.log('K6 实际采集面板显示倍率变化、仅受保护结果，并只提交确认勾选的可覆盖项')
} finally {
  app?.unmount()
  globalThis.fetch = originalFetch
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else delete globalThis[key]
  }
  dom.window.close()
}
