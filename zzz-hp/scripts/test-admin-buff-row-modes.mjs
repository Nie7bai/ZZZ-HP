import { cloneEffectInstance } from '../src/utils/buffEffect.ts'
/**
 * 共享效果行的两种模式没有互相污染（Spec §7.2 第 9 项、§7.3 第 9 项）。
 *
 * 为什么要这条：额外 Buff 复用增益库的 `AdminBuffEffectRow`，只加了 `contextMode='extra'`。
 * 管理端（增益库）用的是**缺省模式**，所以只要缺省模式下的控件一个都没被 extra 分支吃掉、
 * extra 专属控件又全部被 `isExtraMode` 关住，增益库的行为就没有回归 —— 这一条可以直接对源码断言，
 * 不需要登录后台手点。
 *
 * 运行：npx vite-node scripts/test-admin-buff-row-modes.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUFF_APPLY_TARGET_LABELS } from '../src/types/calculator.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcRoot = path.join(here, '..', 'src')
const rowPath = path.join(srcRoot, 'components/admin/calculator/AdminBuffEffectRow.vue')
const source = readFileSync(rowPath, 'utf8')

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

/** 取某个标记所在的模板片段（用于断言"这个控件在什么条件下渲染"） */
function linesAround(needle, before = 14, after = 6) {
  const lines = source.split(/\r?\n/)
  const index = lines.findIndex((line) => line.includes(needle))
  if (index < 0) return null
  return lines.slice(Math.max(0, index - before), index + after).join('\n')
}

/** 从标记所在行取到该 `<label>` 闭合为止（避免把紧随其后的另一分支也算进来） */
function labelBlockOf(needle, before = 2) {
  const lines = source.split(/\r?\n/)
  const index = lines.findIndex((line) => line.includes(needle))
  if (index < 0) return null
  const end = lines.findIndex((line, i) => i > index && line.includes('</label>'))
  if (end < 0) return null
  return lines.slice(Math.max(0, index - before), end + 1).join('\n')
}

console.log('\n[1] 缺省模式（增益库）不受影响')
{
  check(
    'contextMode 是可选属性，缺省即 catalog',
    /contextMode\?: 'catalog' \| 'extra'/.test(source),
  )
  check(
    'isExtraMode 严格等于 contextMode === "extra"',
    /const isExtraMode = computed\(\(\) => props\.contextMode === 'extra'\)/.test(source),
  )
  check(
    '没有把 contextMode 的默认值写成 extra',
    !/contextMode[^\n]*default[^\n]*extra/.test(source) &&
      !/withDefaults[\s\S]{0,200}contextMode/.test(source),
  )

  const catalogOnly = [
    ['class="effect-actions"', 'v-if="!isExtraMode"'],
    ['class="row-warn"', '!isExtraMode'],
    ['class="member-line"', '!isExtraMode'],
    ['badge badge-group', '!isExtraMode'],
    ['v-if="!isExtraMode && showEnabledDefault"', '!isExtraMode'],
  ]
  for (const [needle, gate] of catalogOnly) {
    const block = linesAround(needle)
    check(
      `「${needle}」在缺省模式仍然渲染（条件含 ${gate}）`,
      !!block && block.includes(gate),
      block ? '' : '没找到该控件',
    )
  }

  // 正式目标来自共享目录，有角色提供者时可选择仅队友。
  const targetBlock = linesAround('v-model="applyTarget"', 10, 12)
  check('增益库「目标」下拉仍在（v-model=applyTarget）', !!targetBlock)
  check(
    '「目标」使用共享目录，包含自身 / 全队 / 仅队友 / 单角色增益',
    !!targetBlock && targetBlock.includes('in applyTargetOptions') &&
      Object.values(BUFF_APPLY_TARGET_LABELS).join('/') === '自身/全队/仅队友/单角色增益',
    targetBlock ? '' : '未取到片段',
  )
  check(
    '「目标」仍受 lockApplyTarget 控制',
    !!targetBlock && targetBlock.includes('v-else-if="!lockApplyTarget"'),
  )
}

console.log('\n[2] extra 专属控件只在 extra 模式出现')
{
  const applyBlock = labelBlockOf('<span>作用对象</span>', 3)
  check('「作用对象」被 isExtraMode 关住', !!applyBlock && applyBlock.includes('v-if="isExtraMode"'))
  check(
    '「作用对象」选项含全队与槽位（不是只有自身/全队两项）',
    !!applyBlock && applyBlock.includes('slotOptions'),
    applyBlock ? '' : '未取到片段',
  )
  const sourceSlotBlock = linesAround('<span>来源槽位</span>', 8, 4)
  check(
    '「来源槽位」只在额外增益中显示，所有转模均可选来源槽位',
    !!sourceSlotBlock &&
      sourceSlotBlock.includes('v-if="isExtraMode') &&
      !sourceSlotBlock.includes("manual"),
    sourceSlotBlock ? '' : '未取到片段',
  )

  // 用户侧与管理侧的"生效目标"不是同一套：额外 Buff 只有 全队 / 槽位1–3，没有「自身」
  check(
    '额外 Buff 的「作用对象」里没有「自身」选项（与管理端刻意不同）',
    !!applyBlock && !applyBlock.includes('value="self"') && !applyBlock.includes('>自身<'),
    applyBlock ? '' : '未取到片段',
  )
  check(
    '「作用对象」第一个选项固定是全队',
    !!applyBlock && applyBlock.includes('>全队<'),
    applyBlock ? '' : '未取到片段',
  )
}

console.log('\n[3] 只有额外 Buff 编辑器用 extra 模式')
{
  const callers = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      const stat = statSync(full)
      if (stat.isDirectory()) walk(full)
      else if (/\.(vue|ts)$/.test(name)) {
        const text = readFileSync(full, 'utf8')
        if (/AdminBuffEffectRow/.test(text) && full !== rowPath) callers.push({ full, text })
      }
    }
  }
  walk(srcRoot)
  const extraCallers = callers.filter((item) => /context-mode="extra"/.test(item.text))
  check('存在调用方引用共享效果行', callers.length > 0, `${callers.length} 个`)
  check(
    '用 extra 模式的只有 ExtraBuffGainEditor',
    extraCallers.length === 1 && extraCallers[0].full.endsWith('ExtraBuffGainEditor.vue'),
    extraCallers.map((item) => path.basename(item.full)).join(',') || '（无）',
  )
  check(
    '其余调用方保持缺省（不传 contextMode）',
    callers
      .filter((item) => !extraCallers.includes(item))
      .every((item) => !/context-mode=/.test(item.text)),
  )
}

console.log('\n[4] 同一招式编辑入口的实际交互与保存往返')
{
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<main id="app"></main>')
  const globals = new Map()
  for (const key of ['window', 'document', 'Element', 'SVGElement', 'Document', 'ShadowRoot', 'Node', 'HTMLElement']) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === 'window' ? dom.window : dom.window[key],
    })
  }
  try {
    const vue = await import('vue')
    const { createRenderer, h, nextTick, ref } = vue
    const { nodeOps, patchProp } = await import('@vue/runtime-dom')
    const { createPinia } = await import('pinia')
    const { parse, compileScript } = await import('@vue/compiler-sfc')
    const { default: ts } = await import('typescript')
    const { loadVueSetupImports } = await import('./_vueSetupHarness.mjs')
    const { useCalculatorBuffStore } = await import('../src/stores/calculatorBuffs.ts')
    const { buildEffectRows } = await import('../src/utils/buffEffectRows.ts')
    const { createEmptyBuffEffect, normalizeBuffEffect, formatSkillTargetBracket } = await import('../src/utils/buffEffect.ts')
    const { createExtraBuffGain, normalizeExtraGains } = await import('../src/utils/extraBuffCalc.ts')
    const { normalizeSkillIntrinsicMultipliers } = await import('../../zzz-hp-backend/src/shared/skillDefinition.js')
    const document = dom.window.document
    const { createApp } = createRenderer({
      ...nodeOps, patchProp,
      createElement: (tag) => document.createElement(tag),
      createText: (value) => document.createTextNode(value),
      createComment: (value) => document.createComment(value),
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
    async function compile(filename, components = {}) {
      const url = new URL(`../src/components/${filename}.vue`, import.meta.url)
      const imports = await loadVueSetupImports(url)
      const { descriptor } = parse(readFileSync(url, 'utf8'), { filename: fileURLToPath(url) })
      const script = compileScript(descriptor, { id: filename, inlineTemplate: true })
      const code = ts.transpileModule(script.content, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText
      const module = { exports: {} }
      new Function('require', 'module', 'exports', code)((name) => {
        if (name === 'vue') return vue
        if (name in imports) return imports[name]
        if (name in components) return { __esModule: true, default: components[name] }
        throw new Error(`未提供组件依赖 ${name}`)
      }, module, module.exports)
      return module.exports.default
    }
    const EffectRow = await compile('admin/calculator/AdminBuffEffectRow', {
      '@/components/calculator/AttributePicker.vue': await compile('calculator/AttributePicker'),
      '@/components/admin/calculator/AdminBuffSkillTargets.vue': await compile('admin/calculator/AdminBuffSkillTargets'),
      '@/components/common/NumberStepper.vue': await compile('common/NumberStepper'),
    })
    const IntrinsicFields = await compile('calculator/SkillIntrinsicMultipliersFields')
    const a = { id: 'r8-skill-a', name: '同名招式', agentId: 'owner', source: 'preset', damageType: 'normal', skillTypes: ['basic'], baseMult: 100,
      multiplierMode: 'fixed', multiplierTalentLevelKey: null, multiplierCorrectionPercent: 100, isPolarDisorder: false }
    const pinia = createPinia()
    const store = useCalculatorBuffStore(pinia)
    const fetchBefore = globalThis.fetch
    globalThis.fetch = async (url) => {
      const key = String(url)
      let data
      if (key.endsWith('/skills')) data = [
        a,
        { ...a, id: 'r8-skill-b' },
        { ...a, id: 'r9-skill-c', name: '队友招式', agentId: 'teammate' },
        { ...a, id: 'r0-public-x', name: '公共招式', agentId: '' },
      ]
      else if (key.endsWith('/skill-groups') || key.endsWith('/damage-event-modes')) data = []
      else if (key === '/api/calculator-buffs') data = { agents: [] }
      else throw new Error(`未提供测试请求 ${key}`)
      return new Response(JSON.stringify({ code: 200, data }), { status: 200 })
    }
    try {
      await store.loadAll()
      check('实际读档完成后招式目录就绪', store.skillTargetCatalogReady === true)
    } finally {
      globalThis.fetch = fetchBefore
    }
    const clickButton = async (root, label) => {
      const matches = [...root.querySelectorAll('button')].filter(button => button.textContent.trim() === label)
      if (matches.length !== 1) throw new Error(`预期一个「${label}」按钮，实际 ${matches.length} 个`)
      matches[0].click()
      await nextTick()
    }
    /** 招式选择器是固定遮罩上的弹窗：查找要落在弹窗里，而不是行内的按钮区。 */
    const dialog = (root) => {
      const found = root.querySelector('.buff-picker-modal')
      if (!found) throw new Error('招式选择器弹窗没有打开')
      return found
    }
    const tabLabels = (root) => [...dialog(root).querySelectorAll('.picker-tab')].map((button) => button.textContent.trim())
    const searchInDialog = async (root, query) => {
      const input = dialog(root).querySelector('input[aria-label="搜索招式"]')
      input.value = query
      input.dispatchEvent(new dom.window.Event('input'))
      await nextTick()
      return [...dialog(root).querySelectorAll('.skill-option')]
    }
    const mount = (mode, effect, agentId) => {
      const row = ref(buildEffectRows([effect])[0])
      const root = dom.window.document.createElement('div')
      dom.window.document.querySelector('#app').append(root)
      const app = createApp({ setup: () => () => h(EffectRow, { row: row.value, contextMode: mode, agentId }) })
      app.use(pinia)
      app.mount(root)
      return { root, effect: row.value.effects[0], close: () => { app.unmount(); root.remove() } }
    }
    const scope = mount('catalog', createEmptyBuffEffect({
      id: 'choice', applyTarget: 'single', stat: 'critRate', value: 10, singleGroup: '月光',
    }), 'owner')
    const selected = scope.root.querySelector('select option[value="single"]')
    check('编辑只显示单角色增益范围，不选择队员', selected?.selected && selected.textContent === '单角色增益' &&
      !scope.root.querySelector('.single-recipient') && !('singleRecipients' in scope.effect))
    check('编辑往返保留状态分组', normalizeBuffEffect(JSON.parse(JSON.stringify(scope.effect))).singleGroup === '月光')
    scope.close()
    store.replaceWorkingSkills([{...a,id:'private-local',source:'custom'}])
    await nextTick()
    const missingOfficial = {kind:'skill',skillId:'private-local'}
    check('官方目标缺失时摘要不能冒用自建招式名称', formatSkillTargetBracket(missingOfficial) === '[指定招式]')
    check('自建目标摘要显示本方案名称', formatSkillTargetBracket({...missingOfficial,skillSource:'custom'}) === '[' + a.name + ']')

    for (const mode of ['catalog', 'extra']) {
      const initial = createEmptyBuffEffect({ id: 'from-old-pending', stat: 'dmgBonus', value: 20,
        skillTargets: [], skillTargetsPendingReview: true })
      const save = (effect) => {
        if (mode === 'catalog') return normalizeBuffEffect(JSON.parse(JSON.stringify(effect)))
        const input = [createExtraBuffGain({ id: 'r8-card', applySlot: 'team', effects: [effect] })]
        return normalizeExtraGains(JSON.parse(JSON.stringify(input))).gains[0].effects[0]
      }

      initial.note = '只改备注'
      let repairing = mount(mode, save(initial))
      check(`${mode} 保存备注后仍显示待补`, repairing.root.querySelector('.target-warning')?.textContent === '招式目标待补')
      check(`${mode} 弹窗未打开时行内不留选择器`,
        repairing.root.querySelector('.buff-picker-modal') === null && repairing.root.querySelector('.skill-option') === null)
      await clickButton(repairing.root, '＋ 添加')
      await clickButton(dialog(repairing.root), '指定招式')
      const local = await searchInDialog(repairing.root, 'private-local')
      check(mode + ' 自建招式候选范围', local.length === (mode === 'extra' ? 1 : 0))
      if (mode === 'extra') {
        local[0].querySelector('input[type="checkbox"]').click()
        await nextTick()
        await clickButton(dialog(repairing.root), '添加条件')
        const target = save(repairing.effect).skillTargets[0]
        check('额外 Buff 自建目标保留来源', target.skillId === 'private-local' && target.skillSource === 'custom')
        repairing.close()
        repairing = mount(mode, save(initial))
        await clickButton(repairing.root, '＋ 添加')
        await clickButton(dialog(repairing.root), '指定招式')
      }
      const candidates = await searchInDialog(repairing.root, a.id)
      check(`${mode} 搜 ID 区分同名招式`, candidates.length === 1 && candidates[0].textContent.includes(a.id))
      check(`${mode} 未勾选时不能提交`, dialog(repairing.root).querySelector('.primary')?.disabled === true)
      candidates[0].querySelector('input[type="checkbox"]').click()
      await nextTick()
      await clickButton(dialog(repairing.root), '添加条件')
      check(`${mode} 提交后关闭弹窗`, dom.window.document.querySelector('.buff-picker-modal') === null)
      const saved = save(repairing.effect)
      repairing.close()
      const reopened = mount(mode, saved)
      check(`${mode} 保存重开后只限制指定 ID`,
        !reopened.effect.skillTargetsPendingReview && reopened.effect.skillTargets?.[0]?.skillId === a.id &&
        reopened.root.querySelector('.skill-chip')?.getAttribute('title') === a.id)
      await clickButton(reopened.root, '不限招式')
      const cleared = save(reopened.effect)
      check(`${mode} 不限招式往返保留数值和空数组`,
        cleared.value === 20 && !cleared.skillTargetsPendingReview && cleared.skillTargets?.length === 0)
      reopened.close()
      const unknown = save(createEmptyBuffEffect({ id: 'missing-skill', stat: 'dmgBonus', value: 20,
        skillTargets: [{ kind: 'skill', skillId: 'unavailable-skill' }] }))
      const missing = mount(mode, unknown)
      check(`${mode} 未载入的指定 ID 仍保存并显示无效`,
        missing.effect.skillTargets[0].skillId === 'unavailable-skill' &&
        missing.root.querySelector('.skill-chip.is-invalid')?.textContent.includes('无效'))
      missing.close()

      const multi = mount(mode, save(createEmptyBuffEffect({
        id: 'r8-multi', stat: 'dmgBonus', value: 20, skillTargets: [{ kind: 'skillType', skillType: 'basic' }],
      })))
      await clickButton(multi.root, '＋ 添加')
      await clickButton(dialog(multi.root), '指定招式')
      check(`${mode} 无归属角色时只有三个分页`, tabLabels(multi.root).join(',') === '招式类型,指定招式,公共招式')
      const multiOptions = await searchInDialog(multi.root, 'r8-skill')
      check(`${mode} 多个候选一次列出`, multiOptions.length === 2)
      for (const option of multiOptions) option.querySelector('input[type="checkbox"]').click()
      await nextTick()
      await clickButton(dialog(multi.root), '添加 2 条条件')
      const multiSkillIds = (multi.effect.skillTargets ?? [])
        .filter((item) => item.kind === 'skill').map((item) => item.skillId).sort().join(',')
      check(`${mode} 多选一次加入两条指定招式`,
        multi.effect.skillTargets?.length === 3 && multiSkillIds === 'r8-skill-a,r8-skill-b')
      await clickButton(multi.root, '＋ 添加')
      await clickButton(dialog(multi.root), '指定招式')
      const addedOptions = await searchInDialog(multi.root, 'r8-skill')
      check(`${mode} 已添加的招式标为已添加且不可重复勾选`,
        addedOptions.length === 2 && addedOptions.every((option) =>
          option.classList.contains('is-added') && option.querySelector('input[type="checkbox"]').disabled))
      multi.close()

      const scoped = mount(mode, save(createEmptyBuffEffect({
        id: 'r9-scoped', stat: 'dmgBonus', value: 20, skillTargets: [{ kind: 'skillType', skillType: 'basic' }],
      })), 'owner')
      await clickButton(scoped.root, '＋ 添加')
      check(`${mode} 有归属角色时多出「指定其他人招式」`,
        tabLabels(scoped.root).join(',') === '招式类型,指定招式,指定其他人招式,公共招式')
      await clickButton(dialog(scoped.root), '指定招式')
      check(`${mode} 「指定招式」不列其他角色的招式`, (await searchInDialog(scoped.root, 'r9-skill')).length === 0)
      check(`${mode} 「指定招式」不列公共招式`, (await searchInDialog(scoped.root, 'r0-public')).length === 0)
      await clickButton(dialog(scoped.root), '指定其他人招式')
      const otherOptions = await searchInDialog(scoped.root, 'r9-skill')
      check(`${mode} 「指定其他人招式」只列其他角色的招式`,
        otherOptions.length === 1 && otherOptions[0].textContent.includes('r9-skill-c'))
      await clickButton(dialog(scoped.root), '公共招式')
      const publicOptions = await searchInDialog(scoped.root, 'r0-public')
      check(`${mode} 「公共招式」只列无归属角色的招式`,
        publicOptions.length === 1 && publicOptions[0].textContent.includes('r0-public-x'))
      check(`${mode} 「公共招式」不列有名角色招式`, (await searchInDialog(scoped.root, 'r8-skill')).length === 0)
      scoped.close()
    }

    // 计算页用真实选择器检查同一状态的下拉联动。头像、提示等子组件不参与选择。
    const empty = () => null
    const Picker = await compile('calculator/BuffEffectPickerModal', {
      '@/components/common/InfoTip.vue': empty, './ArcadeLayer.vue': empty, './ArcadeBuffNote.vue': empty,
      './ArcadeIcon.vue': empty, '@/components/calculator/CalculatorAvatar.vue': empty,
      '@/components/calculator/BuffRichText.vue': empty, '@/components/calculator/BuffNoteParagraphs.vue': empty,
      '@/components/common/NumberStepper.vue': empty,
    })
    const { createEmptyMultiSlotBuffSelection } = await import('../src/utils/panelBuffCalc.ts')
    const teamSlots = [{ agentId: 'a' }, { agentId: 'b' }, {}]
    const slotOptions = ['甲', '乙', '空位'].map((label, index) => ({ label, index }))
    const effects = [0, 1].map(rank => ({
      effect: cloneEffectInstance(createEmptyBuffEffect({ applyTarget: 'single', singleGroup: '月光', id: 'gain',
        stat: 'critRate', value: 10, enabledDefault: true }), 'agent-0-'+rank, 'block', teamSlots[0].agentId),
      sourceKey: 'agent-0-' + rank, providerSlot: 0, group: '单角色增益', blockName: '月光', providerName: '甲',
    }))
    const multi = ref(createEmptyMultiSlotBuffSelection())
    const pickerRoot = document.createElement('div')
    document.querySelector('#app').append(pickerRoot)
    const picker = createApp({ render: () => h(Picker, { embedded: true, effects, multiSelection: multi.value, slotOptions, teamSlots }) })
    picker.mount(pickerRoot)
    const [first, second] = pickerRoot.querySelectorAll('select.single-recipient')
    const switches = [...pickerRoot.querySelectorAll('button[role="switch"]')]
    check('未选时开关不可用，下拉菜单只提供已入队角色', switches.length === 2 && switches.every(b => b.disabled) &&
      first?.options.length === 3 && second?.value === '')
    first.value = '1'
    first.dispatchEvent(new dom.window.Event('change'))
    await nextTick()
    check('选一人后同一状态联动', second.value === '1' && switches.every(b => !b.disabled))
    second.value = ''
    second.dispatchEvent(new dom.window.Event('change'))
    await nextTick()
    check('清空后同一状态一起停用', first.value === '' && switches.every(b => b.disabled))
    picker.unmount()
    pickerRoot.remove()

    const values = ref()
    const fieldsRoot = document.createElement('div')
    document.querySelector('#app').append(fieldsRoot)
    const form = createApp({ render: () => h(IntrinsicFields, {
      modelValue: values.value, 'onUpdate:modelValue': (next) => { values.value = next },
    }) })
    form.mount(fieldsRoot)
    const toggle = fieldsRoot.querySelector('input[type="checkbox"]')
    check('未启用固有倍率时保持省略', values.value === undefined && !fieldsRoot.querySelector('input[type="number"]'))
    toggle.click()
    await nextTick()
    const numeric = [...fieldsRoot.querySelectorAll('input[type="number"]')]
    check('启用后只编辑决算倍率，初始为 0', numeric.length === 1 && values.value.settlementDmgMult === 0)
    numeric[0].value = '40'
    numeric[0].dispatchEvent(new dom.window.Event('input'))
    await nextTick()
    check('决算倍率可填写并保留 40%', normalizeSkillIntrinsicMultipliers(values.value).settlementDmgMult === 40)
    numeric[0].value = '0'
    numeric[0].dispatchEvent(new dom.window.Event('input'))
    await nextTick()
    check('决算明确填 0 时保留已启用的 0', values.value.settlementDmgMult === 0 &&
      normalizeSkillIntrinsicMultipliers(values.value).settlementDmgMult === 0)
    toggle.click()
    await nextTick()
    check('显式取消后再次省略固有倍率', values.value === undefined && !fieldsRoot.querySelector('input[type="number"]'))
    form.unmount()
    fieldsRoot.remove()
  } finally {
    dom.window.close()
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
}

console.log(`\n结果：${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
