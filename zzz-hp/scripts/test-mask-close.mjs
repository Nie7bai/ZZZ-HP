/**
 * 弹窗遮罩点击关闭判定测试（「按下在弹窗里、拖到遮罩上松手」不许关）。
 *
 * 回归：遮罩原来用 `@click.self` 关窗。按 DOM 规范，`click` 派发给 mousedown 与 mouseup
 * 两个目标的**最近公共祖先** —— 在弹窗里按下、拖到遮罩上松开时，click 的 target 就是遮罩，
 * `@click.self` 成立 → 弹窗被误关（拖选文字、拖滑块出界松手都会触发）。
 *
 * 现在改成记 pointerdown 落点 + click 落点，两者都在遮罩上才关。
 *
 * 运行：npx vite-node scripts/test-mask-close.mjs
 */
import { parse } from '@vue/compiler-sfc'
import fs from 'node:fs'
import path from 'node:path'
import { shouldCloseOnMaskClick, useMaskClose } from '../src/composables/useMaskClose.ts'

let failed = 0
let passed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

console.log('遮罩点击关闭判定（纯函数）：')

check(
  '按下在遮罩 + 释放在遮罩 → 关',
  shouldCloseOnMaskClick({ pressedOnMask: true, releasedOnMask: true }) === true,
  '真正点了一下遮罩，要能关',
)

check(
  '按下在弹窗内 + 释放在遮罩 → 不关',
  shouldCloseOnMaskClick({ pressedOnMask: false, releasedOnMask: true }) === false,
  '本次修的 bug：拖选文字 / 拖滑块出界松手',
)

check(
  '按下在遮罩 + 释放在弹窗内 → 不关',
  shouldCloseOnMaskClick({ pressedOnMask: true, releasedOnMask: false }) === false,
  '从遮罩上按下、拖回弹窗里松手，也不该关',
)

check(
  '按下与释放都不在遮罩 → 不关',
  shouldCloseOnMaskClick({ pressedOnMask: false, releasedOnMask: false }) === false,
  '弹窗内部普通点击',
)

// ---------------------------------------------------------------------------
// useMaskClose：用最小对象模拟事件（只要 target / currentTarget，不需要 DOM 库）
// ---------------------------------------------------------------------------

const maskEl = { id: 'mask' }
const cardEl = { id: 'card' }

/** 造一个假事件：target = 事件实际落在的元素，currentTarget = 绑事件的元素（遮罩） */
function fakeEvent(target) {
  return { target, currentTarget: maskEl }
}

/** 新建一个带计数的实例 */
function makeInstance() {
  const counter = { closed: 0 }
  const handlers = useMaskClose(() => {
    counter.closed += 1
  })
  return { counter, handlers }
}

/** 模拟一次完整手势：先 pointerdown（落在 downOn），再 click（落在 upOn） */
function gesture(handlers, downOn, upOn) {
  handlers.onMaskPointerDown(fakeEvent(downOn))
  handlers.onMaskClick(fakeEvent(upOn))
}

console.log('\nuseMaskClose 手势（按下 + 松开两个落点）：')

{
  const { counter, handlers } = makeInstance()
  gesture(handlers, maskEl, maskEl)
  check('按下在遮罩 + 释放在遮罩 → 关一次', counter.closed === 1, `closed=${counter.closed}`)
}

{
  const { counter, handlers } = makeInstance()
  gesture(handlers, cardEl, maskEl)
  check(
    '按下在弹窗内 + 释放在遮罩 → 不关（本次修的 bug）',
    counter.closed === 0,
    `closed=${counter.closed}`,
  )
}

{
  const { counter, handlers } = makeInstance()
  gesture(handlers, maskEl, cardEl)
  check('按下在遮罩 + 释放在弹窗内 → 不关', counter.closed === 0, `closed=${counter.closed}`)
}

{
  // 真实浏览器中从遮罩拖进内容区时，两端的公共祖先仍是 click.target。
  const { counter, handlers } = makeInstance()
  const mask = { ownerDocument: { elementFromPoint: (x, y) => x === 40 && y === 50 ? cardEl : mask } }
  const down = { target: mask, currentTarget: mask, clientX: 5, clientY: 5 }
  handlers.onMaskPointerDown(down)
  handlers.onMaskClick({ ...down, clientX: 40, clientY: 50 })
  check('click 归到遮罩但实际松手在弹窗内 → 不关', counter.closed === 0)
  handlers.onMaskClick(down)
  check('拖入后没有重新按下 → 不关', counter.closed === 0)
  handlers.onMaskPointerDown(down)
  handlers.onMaskClick(down)
  check('拖入后正常点击遮罩 → 只关一次', counter.closed === 1)
}

{
  // 原生 dialog 的背景和内边距都可能将事件派发到 dialog 本身。
  let closed = 0
  const handlers = useMaskClose(() => { closed++ }, event => event.clientX < 10)
  const outside = { ...fakeEvent(maskEl), clientX: 5 }
  const inside = { ...fakeEvent(maskEl), clientX: 20 }
  for (const [down, up] of [[inside, outside], [outside, inside], [inside, inside]]) {
    handlers.onMaskPointerDown(down)
    handlers.onMaskClick(up)
  }
  check('原生弹窗双向拖拽及点击内部都不关', closed === 0)
  handlers.onMaskPointerDown(outside)
  handlers.onMaskClick(outside)
  check('原生弹窗背景点击只关一次', closed === 1)
}

console.log('\n连续两次：不关之后状态必须复位：')

{
  // 第一次「弹窗内按下 → 遮罩上松开」不关；复位后再来一次规范的遮罩点击，仍能关
  const { counter, handlers } = makeInstance()
  gesture(handlers, cardEl, maskEl)
  const afterFirst = counter.closed
  gesture(handlers, maskEl, maskEl)
  check(
    '第一次不关 → 第二次「按下+释放都在遮罩」仍能关',
    afterFirst === 0 && counter.closed === 1,
    `第一次后 closed=${afterFirst}，第二次后 closed=${counter.closed}`,
  )
}

{
  // 更严格的复位检查：一次手势结束后（哪怕没关）按下态必须清掉。
  // 否则「遮罩上按下 → 拖回弹窗松手」留下的 true，会让**下一次没有 pointerdown 的 click**
  // 误判成「按下在遮罩」而误关。
  const { counter, handlers } = makeInstance()
  gesture(handlers, maskEl, cardEl)
  handlers.onMaskClick(fakeEvent(maskEl))
  check(
    '一次手势后按下态复位：后续只有 click（无 pointerdown）不会误关',
    counter.closed === 0,
    `closed=${counter.closed}`,
  )
}

{
  // onClose 本身抛错也不能把按下态留在那儿
  let thrown = 0
  const handlers = useMaskClose(() => {
    thrown += 1
    throw new Error('boom')
  })
  try {
    gesture(handlers, maskEl, maskEl)
  } catch {
    /* 预期抛出 */
  }
  let secondClosed = false
  try {
    handlers.onMaskClick(fakeEvent(maskEl))
  } catch {
    secondClosed = true
  }
  check(
    'onClose 抛错后按下态也已复位（不会连带第二次误关）',
    thrown === 1 && secondClosed === false,
    `onClose 调用 ${thrown} 次`,
  )
}

// ---------------------------------------------------------------------------
// 源码契约：遮罩不许再退回 @click.self，且全部改成了 pointerdown + click
// ---------------------------------------------------------------------------

console.log('\n源码契约（防止改回去）：')

function collectVueFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collectVueFiles(full, out)
    else if (entry.name.endsWith('.vue')) out.push(full)
  }
  return out
}

const vueFiles = collectVueFiles(path.resolve('src'))
const offenders = []
const mismatches = []
let pairedSites = 0
let flowMasks = 0
let flowDialogs = 0
let layerMasks = 0

function inspect(node, file) {
  if (node.tag === 'SkillFlowDialog' && file.endsWith('SkillFlowSection.vue')) flowDialogs++
  const handlers = (node.props ?? []).filter(prop => prop.name === 'on')
  const down = handlers.find(prop => prop.arg?.content === 'pointerdown')?.exp?.content
  const click = handlers.find(prop => prop.arg?.content === 'click')?.exp?.content
  if (/^on\w*MaskPointerDown$/.test(down) || /^on\w*MaskClick$/.test(click)) {
    if (!down || !click || down.replace(/PointerDown$/, 'Click') !== click) {
      mismatches.push(path.relative('.', file) + ':' + node.loc.start.line)
    } else {
      pairedSites++
      if (file.endsWith('SkillFlowDialog.vue')) flowMasks++
      if (file.endsWith('ArcadeLayer.vue')) layerMasks++
    }
  }
  for (const child of node.children ?? []) inspect(child, file)
}

for (const file of vueFiles) {
  const source = fs.readFileSync(file, 'utf8')
  if (source.includes('@click.self')) offenders.push(file)
  if (!/MaskPointerDown|MaskClick|<SkillFlowDialog\b/.test(source)) continue
  const { descriptor, errors } = parse(source, { filename: file })
  if (errors.length) throw errors[0]
  inspect(descriptor.template.ast, file)
}

check(
  '全仓库不再有 @click.self',
  offenders.length === 0,
  offenders.length ? `仍在用：${offenders.map((f) => path.relative('.', f)).join('、')}` : '',
)
check('每处遮罩在同一个元素上绑定同一组按下与点击处理器', !mismatches.length, mismatches.join('、'))
// 原有 32 处中的 5 个流程弹窗共用经典版和 1E 两个分支，另有独立的 ArcadeLayer。
check('流程弹窗保留五个调用点和两种遮罩', flowDialogs === 5 && flowMasks === 2,
  `调用点=${flowDialogs}，遮罩=${flowMasks}`)
check('ArcadeLayer 原生弹窗接入双落点判断', layerMasks === 1)
check('保留其余 27 处成对绑定', pairedSites - flowMasks - layerMasks === 27, `总计 ${pairedSites} 处`)

console.log(`\n结果：${passed} PASS / ${failed} FAIL`)
if (failed > 0) process.exitCode = 1
