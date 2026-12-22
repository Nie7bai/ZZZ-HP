import { compareGroupMembers, inspectSchemeDefinitions, normalizedGroupMembers } from '@shared/schemeValidation.js'
import { definitionId, skillGroupMemberKey as referenceKey } from '@shared/skillFlowArchive.js'
import {
  formatLegacyDecodeIssues,
  LegacyStorageDecodeError,
  parseLegacyStorageJson,
} from '@/utils/legacyStorageDecode'
import type {
  LegacyDecodeMode,
  LegacyStorageDecodeIssue,
} from '@/utils/legacyStorageDecode'
import type { SkillGroup, SkillGroupMember, SkillSource } from '@/types/calculator'

const CUSTOM_GROUPS_KEY = 'zzz-hp-skill-groups-custom'

/** 旧库成员的稳定键，供管理和追溯使用。 */
export function skillGroupMemberKey(member: Pick<SkillGroupMember, 'order' | 'skillId'>): string {
  return referenceKey(member)
}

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

export function replaceCustomSkillGroups(list: SkillGroup[]): SkillGroup[] {
  const next = list
    .map((item) => normalizeSkillGroup({ ...item, source: 'custom' } as unknown as Record<string, unknown>))
    .filter((item): item is SkillGroup => item != null)
    .map((item) => ({ ...item, source: 'custom' as const }))
  saveCustomSkillGroups(next)
  return next
}

/**
 * 把 `zzz-hp-skill-groups-custom` 的原始值解码为自建技能组（纯函数，不读写存储）。
 *
 * 复用既有校验：`normalizeSkillGroup` 负责字段归一化与组成员排序。
 *
 * - `raw` 为 null 表示键缺失，返回空列表；已存在但为空串、损坏 JSON、非数组容器或
 *   无效记录（非对象、缺 ID / 名称）抛 `LegacyStorageDecodeError`，带来源键与索引 / 组 ID；
 * - 宽松模式只给旧公开入口使用，保留原有「坏记录跳过」的容错。
 */
export function decodeLegacyCustomSkillGroups(raw: string | null, originals?: Map<string, unknown>): SkillGroup[] {
  return decodeCustomSkillGroupsCore(raw, 'strict', originals)
}

function decodeCustomSkillGroupsCore(
  raw: string | null,
  mode: LegacyDecodeMode,
  originals?: Map<string, unknown>,
): SkillGroup[] {
  const strict = mode === 'strict'
  if (raw == null) return []
  if (raw === '') {
    if (!strict) return []
    throw new LegacyStorageDecodeError(
      'customSkillGroups',
      '已存在的值为空字符串，无法解释为自建技能组列表',
    )
  }
  const parsed = parseLegacyStorageJson(raw, 'customSkillGroups')
  if (!Array.isArray(parsed)) {
    if (!strict) return []
    throw new LegacyStorageDecodeError('customSkillGroups', '自建技能组存储不是数组')
  }
  const groups: SkillGroup[] = []
  const issues: LegacyStorageDecodeIssue[] = []
  parsed.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      if (strict) issues.push({ index, message: '自建技能组记录必须是对象' })
      return
    }
    const record = item as Record<string, unknown>
    const group = normalizeSkillGroup(record)
    if (!group) {
      if (strict) {
        issues.push({
          index,
          id: String(record.id ?? '').trim() || undefined,
          message: '自建技能组缺少 ID 或名称',
        })
      }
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
  if (!strict) return groups
  const definitions = inspectSchemeDefinitions({ skillGroups: parsed })
  if (definitions.issue) throw new LegacyStorageDecodeError('customSkillGroups', definitions.issue)
  const unique: SkillGroup[] = []
  for (const [id, index] of definitions.originalGroupIndices) {
    originals?.set(id, parsed[index])
    unique.push(groups[index]!)
  }
  return unique
}

export function loadCustomSkillGroups(): SkillGroup[] {
  if (typeof localStorage === 'undefined') return []
  let raw: string | null = null
  try {
    raw = localStorage.getItem(CUSTOM_GROUPS_KEY)
  } catch {
    return []
  }
  try {
    return decodeCustomSkillGroupsCore(raw, 'lenient')
  } catch {
    return []
  }
}

function saveCustomSkillGroups(list: SkillGroup[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(CUSTOM_GROUPS_KEY, JSON.stringify(list))
  } catch {
    /* 配额超限时静默 */
  }
}

export function upsertCustomSkillGroup(group: SkillGroup): SkillGroup[] {
  const normalized = normalizeSkillGroup({ ...group, source: 'custom' } as unknown as Record<string, unknown>)
  if (!normalized) return loadCustomSkillGroups()
  const next = loadCustomSkillGroups().filter((item) => item.id !== normalized.id)
  next.push({ ...normalized, source: 'custom' })
  next.sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id))
  saveCustomSkillGroups(next)
  return next
}

export function removeCustomSkillGroup(id: string): SkillGroup[] {
  const next = loadCustomSkillGroups().filter((item) => item.id !== id)
  saveCustomSkillGroups(next)
  return next
}

/** 一行只对应同号命中。保留真实的零伤，缺失结果返回 null。 */
export function sumHitDamagesForEntry(
  hitDamages: Record<string, number> | null | undefined,
  entryId: string,
): number | null {
  if (!hitDamages || !Object.hasOwn(hitDamages, entryId)) return null
  const amount = hitDamages[entryId]
  return amount != null && Number.isFinite(amount) && amount >= 0 ? amount : null
}

export function hitBelongsToFlowEntry(hitId: string, entryId: string): boolean {
  return hitId === entryId
}
