/**
 * 启动时集中触发各 service 的 schema 自愈（CREATE/ALTER）。
 * 完整建表仍以 init_schema.sql 为准；此处收敛「散落 ensure」的入口。
 */
import { ensureSeasonContentTrashTable } from '../services/seasonContentTrashService.js'
import { ensureSameNameBuffEffectConsistency } from '../utils/sameNameBuffEffects.js'
import { ensureSkillLibrarySchema } from '../services/skillLibraryService.js'

export async function ensureRuntimeSchema() {
  await ensureSeasonContentTrashTable()
  // 招式库结构与公共属性异常招式：从读取路径移出，只在显式迁移入口执行
  await ensureSkillLibrarySchema()
  // 跨期同名环境 Buff 结构化增益补齐（进程内只跑一次）
  await ensureSameNameBuffEffectConsistency()
}
