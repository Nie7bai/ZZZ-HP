import { normalizePersonalSkill } from '@shared/personalSkill.js'
import { SkillMultiplierValidationError } from '@shared/skillDefinition.js'
import type { Skill } from '@/types/calculator'

export interface CustomSkillValidationIssue {
  index: number
  id: string
  field: string
  message: string
}

/** 个人招式批次校验失败。调用方据此拒绝写入并保留原存储。 */
export class CustomSkillValidationError extends Error {
  issues: CustomSkillValidationIssue[]

  constructor(issues: CustomSkillValidationIssue[]) {
    super(formatCustomSkillValidationIssues(issues))
    this.name = 'CustomSkillValidationError'
    this.issues = issues
  }
}

export function formatCustomSkillValidationIssues(issues: CustomSkillValidationIssue[]): string {
  return issues
    .map((issue) => {
      const id = issue.id ? `（${issue.id}）` : ''
      return `第 ${issue.index + 1} 条${id}字段 ${issue.field}：${issue.message}`
    })
    .join('；')
}

/** 严格规范化一条现行格式个人招式；`previous` 存在时按局部保存沿用省略字段。 */
export function normalizeSkillForWrite(
  raw: Record<string, unknown>,
  previous: Skill | null,
  index: number,
  importing = false,
): Skill {
  try {
    return normalizePersonalSkill(raw, previous, importing) as Skill
  } catch (error) {
    if (error instanceof SkillMultiplierValidationError) {
      throw new CustomSkillValidationError([{
        index, id: String(raw.id ?? '').trim(), field: error.field || 'skill', message: error.message,
      }])
    }
    throw error
  }
}

function throwIfInvalid(issues: CustomSkillValidationIssue[]): void {
  if (issues.length) throw new CustomSkillValidationError(issues)
}

/** 判断是否为可承载招式定义的对象记录（非数组、非 null）。 */
function isPlainSkillRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
export function normalizeCustomSkillBatchForWrite(records: unknown[]): Skill[] {
  const skills: Skill[] = []
  const issues: CustomSkillValidationIssue[] = []
  records.forEach((raw, index) => {
    if (!isPlainSkillRecord(raw)) {
      issues.push({ index, id: '', field: 'skill', message: '招式记录必须是对象' })
      return
    }
    try {
      skills.push(normalizeSkillForWrite(raw, null, index, true))
    } catch (error) {
      if (error instanceof CustomSkillValidationError) {
        issues.push(...error.issues)
        return
      }
      issues.push({
        index,
        id: String(raw.id ?? '').trim(),
        field: 'skill',
        message: error instanceof Error ? error.message : '招式数据无效',
      })
    }
  })
  throwIfInvalid(issues)
  return skills
}

/** 导出/导入用。`raw` 不是数组时返回 null；非法批次抛 `CustomSkillValidationError`。 */
export function parseCustomSkillList(raw: unknown): Skill[] | null {
  if (raw == null) return []
  if (!Array.isArray(raw)) return null
  return normalizeCustomSkillBatchForWrite(raw)
}

export function createCustomSkillId(): string {
  return `skill-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}
