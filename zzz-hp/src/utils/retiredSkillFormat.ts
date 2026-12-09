import { findRetiredSkillField } from '@shared/skillTargets.js'

export const RETIRED_SKILL_DATA_MESSAGE = '文件包含已退役的招式小类数据。请先离线转换，再导入。'

/**
 * 只有这两处会被导入侧**读取**，退役字段留在这里必须是错误：
 * - 效果对象（`stat` + `kind`）：招式条件决定结算范围；
 * - 词条条目（`target` + `effectJson`/`perRoll`）：条件决定词条落在哪些招式。
 *
 * 其余位置（例如旧扁平格式的 `extraGains`）里的退役字段不参与任何计算 ——
 * `normalizeExtraGain` 第一关就按「缺 `effects` 数组」丢弃整张卡片 —— 留着只会
 * 让整包导入被一票否决。导出侧因此改为**剥掉**而不是原样带出。
 */
function carriesSkillConditions(value: Record<string, unknown>): boolean {
  // 现行 BuffEffect 一定带 kind（fixed/stacked/convert）；旧扁平额外
  // 增益只有 stat + value、没有 kind，那种记录读取时按「缺 effects」整张丢弃。
  if (typeof value.kind === 'string' && typeof value.stat === 'string') return true
  return typeof value.target === 'string' &&
    (value.effectJson != null || value.perRoll !== undefined)
}

/** 仅在显式导入时识别旧格式，避免旧限定被当作不限招式。 */
export function containsRetiredSkillData(value: unknown): boolean {
  const pending = [value]
  const seen = new WeakSet<object>()
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    if (Array.isArray(node)) {
      for (const item of node) pending.push(item)
    } else {
      const record = node as Record<string, unknown>
      if (carriesSkillConditions(record) && findRetiredSkillField(record) != null) return true
      for (const item of Object.values(record)) pending.push(item)
    }
  }
  return false
}

/**
 * 剥掉**不承载招式条件**的位置上的退役字段，供导出使用。
 *
 * 为什么要剥：`containsRetiredSkillData` 命中一处就整包拒绝，而旧扁平 `extraGains`
 * 里的 `skillCategory` 早就被读取路径丢弃（见上）。原样导出会让用户导出一次就再也
 * 导不回去 —— 2026-12-01 用户遇到的正是这个。
 *
 * 只处理不承载条件的记录：效果对象与词条条目上的退役字段一律保留，让导入侧继续报错，
 * 不把真正的旧数据洗成看似合法的数据。
 */
export function stripInertRetiredSkillFields<T>(value: T): T {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node
    const record = node as Record<string, unknown>
    const keepRetired = carriesSkillConditions(record)
    const out: Record<string, unknown> = {}
    for (const [field, child] of Object.entries(record)) {
      if (!keepRetired && findRetiredSkillField({ [field]: child }) != null) continue
      out[field] = walk(child)
    }
    return out
  }
  return walk(value) as T
}
