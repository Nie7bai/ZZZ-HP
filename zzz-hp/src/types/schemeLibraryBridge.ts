/**
 * 计算页父组件与方案库子组件之间的可等待接口结果。
 *
 * 保存 / 覆盖 / 加载都等 IndexedDB 事务实际成功后，父组件才通过 `ok` 告知子组件；
 * 子组件据此决定是否清掉输入、关闭弹窗或提示成功，避免「提示成功但没落盘」。
 */
export interface SchemeSaveOutcome {
  ok: boolean
  /** 面向用户的结果说明；失败时说明实际原因 */
  message?: string
}

/** 覆盖时的版本冲突视图：保留同一次写入内容，提供重新读取与明确重试 */
export interface SchemeSaveConflictView {
  id: string
  name: string
  message: string
}