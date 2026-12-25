/**
 * 弹窗遮罩点击关闭 —— 只关「按下和松开都在遮罩上」的那次点击。
 *
 * ## 为什么不能再用 `@click.self`
 *
 * 按 DOM 规范，`click` 事件派发给 **mousedown 与 mouseup 两个目标的最近公共祖先**。
 * 于是「按下在弹窗内部、拖到遮罩上松开」（拖选文字、拖滑块出界松手、拖滚动条出界松手）
 * 时，`click` 的 target 是遮罩 —— `@click.self` 成立 → 弹窗被误关。
 *
 * 记下 pointerdown 的目标。反向拖入弹窗时 click 的目标也可能是遮罩，
 * 所以还要用松手坐标核对实际落点。
 *
 * ## 状态为什么不用 `ref`
 *
 * 按下标记只参与事件回调里的判断，不参与渲染，用普通变量即可。
 * 同一个遮罩**必须**独占一个 `useMaskClose()` 实例；一个组件里有多个遮罩时
 * 各调一次，否则两处的按下态会互相串。
 */

/** 「这次点击该不该关」的判定输入 */
export interface MaskClickEnds {
  /** 按下（pointerdown）时 target 是不是遮罩本身 */
  pressedOnMask: boolean
  /** 松开（click）时 target 是不是遮罩本身 */
  releasedOnMask: boolean
}

/**
 * 纯函数：按下与松开**都在遮罩上**才关。
 *
 * 抽出来是为了能脱离 DOM 单测（`scripts/test-mask-close.mjs`）。
 */
export function shouldCloseOnMaskClick({ pressedOnMask, releasedOnMask }: MaskClickEnds): boolean {
  return pressedOnMask && releasedOnMask
}

function releasedOnMask(event: MouseEvent) {
  const mask = event.currentTarget as Element
  const doc = mask.ownerDocument
  // 内存 DOM 不提供布局命中测试，此时沿用事件目标。
  return !doc?.elementFromPoint || doc.elementFromPoint(event.clientX, event.clientY) === mask
}

/** 原生 dialog 的背景和内容区可能共用同一个事件目标，可传入额外的边界判断。 */
export function useMaskClose(onClose: () => void, outsideDialog?: (event: MouseEvent) => boolean) {
  /** 本次手势按下的位置是不是遮罩（一次手势的生命周期：pointerdown → click） */
  let pressedOnMask = false

  function onMaskPointerDown(e: PointerEvent) {
    pressedOnMask = e.target === e.currentTarget && (outsideDialog?.(e) ?? true)
  }

  function onMaskClick(e: MouseEvent) {
    const shouldClose = shouldCloseOnMaskClick({
      pressedOnMask,
      releasedOnMask: pressedOnMask && e.target === e.currentTarget &&
        (outsideDialog ? outsideDialog(e) : releasedOnMask(e)),
    })
    // 先复位再关：即使 onClose 抛错，也不会把「已按下」的记忆留到下一次点击（那样会误关）
    pressedOnMask = false
    if (shouldClose) onClose()
  }

  return { onMaskPointerDown, onMaskClick }
}
