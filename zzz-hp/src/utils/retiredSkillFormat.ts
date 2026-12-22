export { containsRetiredSkillData } from '@shared/skillTargets.js'
import { carriesSkillConditions, findRetiredSkillField } from '@shared/skillTargets.js'
import { isLegacyGroupPreparation } from '@shared/skillFlowArchive.js'

export const RETIRED_SKILL_DATA_MESSAGE = '文件包含已退役的招式小类数据。请先离线转换，再导入。'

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
  const walk = (node: unknown, key?: string): unknown => {
    if (Array.isArray(node)) return node.map(child => walk(child, key))
    if (!node || typeof node !== 'object') return node
    if (key === 'prepared' && isLegacyGroupPreparation(node)) return node
    const record = node as Record<string, unknown>
    const keepRetired = carriesSkillConditions(record)
    const out: Record<string, unknown> = {}
    for (const [field, child] of Object.entries(record)) {
      if (!keepRetired && findRetiredSkillField({ [field]: child }) != null) continue
      out[field] = walk(child, field)
    }
    return out
  }
  return walk(value) as T
}
