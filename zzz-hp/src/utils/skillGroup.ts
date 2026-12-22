import { compareGroupMembers, inspectSchemeDefinitions, normalizedGroupMembers } from '@shared/schemeValidation.js'
import { definitionId } from '@shared/skillFlowArchive.js'
import {
  formatLegacyDecodeIssues,
  LegacyStorageDecodeError,
  parseLegacyStorageJson,
} from '@/utils/legacyStorageDecode'
import type { LegacyStorageDecodeIssue } from '@/utils/legacyStorageDecode'
import type { SkillGroup, SkillGroupMember, SkillSource } from '@/types/calculator'

export function sortSkillGroupMembers(members: SkillGroupMember[]): SkillGroupMember[] {
  return [...members].sort(compareGroupMembers)
}

export function normalizeSkillGroup(raw: Record<string, unknown>): SkillGroup | null {
  const id = definitionId(raw.id)
  const name = String(raw.name ?? '').trim()
  if (!id || !name) return null
  const members = normalizedGroupMembers(raw.members).map(member => ({ ...member, includeInFlow: true }))
  const sourceRaw = String(raw.source ?? 'preset')
  const source: SkillSource = sourceRaw === 'custom' ? 'custom' : 'preset'
  return {
    id,
    agentId: String(raw.agentId ?? '').trim(),
    name,
    note: raw.note == null ? '' : String(raw.note),
    source,
    members,
  }
}

export function createCustomSkillGroupId(agentId: string): string {
  const stamp = Date.now().toString(36)
  const prefix = agentId || 'all'
  return `sg-custom-${prefix}-${stamp}`.slice(0, 64)
}

/** 计算页自建组：source=custom，或历史 id 前缀 */
export function isCustomSkillGroup(group: Pick<SkillGroup, 'id' | 'source'>): boolean {
  if ((group.source ?? '') === 'custom') return true
  return String(group.id ?? '').startsWith('sg-custom-')
}

/**
 * 把 `zzz-hp-skill-groups-custom` 的原始值解码为自建技能组（纯函数，不读写存储）。
 *
 * 复用既有校验：`normalizeSkillGroup` 负责字段归一化与组成员排序。
 *
 * - `raw` 为 null 表示键缺失，返回空列表；已存在但为空串、损坏 JSON、非数组容器或
 *   无效记录（非对象、缺 ID / 名称）抛 `LegacyStorageDecodeError`，带来源键与索引 / 组 ID；
 */
export function decodeLegacyCustomSkillGroups(raw: string | null, originals?: Map<string, unknown>): SkillGroup[] {
  if (raw == null) return []
  if (raw === '') {
    throw new LegacyStorageDecodeError(
      'customSkillGroups',
      '已存在的值为空字符串，无法解释为自建技能组列表',
    )
  }
  const parsed = parseLegacyStorageJson(raw, 'customSkillGroups')
  if (!Array.isArray(parsed)) {
    throw new LegacyStorageDecodeError('customSkillGroups', '自建技能组存储不是数组')
  }
  const groups: SkillGroup[] = []
  const issues: LegacyStorageDecodeIssue[] = []
  parsed.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      issues.push({ index, message: '自建技能组记录必须是对象' })
      return
    }
    const record = item as Record<string, unknown>
    const group = normalizeSkillGroup(record)
    if (!group) {
      issues.push({
        index,
        id: String(record.id ?? '').trim() || undefined,
        message: '自建技能组缺少 ID 或名称',
      })
      return
    }
    groups.push({ ...group, source: 'custom' as const })
  })
  if (issues.length) {
    throw new LegacyStorageDecodeError(
      'customSkillGroups',
      formatLegacyDecodeIssues(issues),
      issues,
    )
  }
  const definitions = inspectSchemeDefinitions({ skillGroups: parsed })
  if (definitions.issue) throw new LegacyStorageDecodeError('customSkillGroups', definitions.issue)
  const unique: SkillGroup[] = []
  for (const [id, index] of definitions.originalGroupIndices) {
    originals?.set(id, parsed[index])
    unique.push(groups[index]!)
  }
  return unique
}
