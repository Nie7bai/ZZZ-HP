import { migrateAttributeAnomalyNamingDeep } from '@/utils/attributeAnomalyMigration'
import type {
  Skill,
  SkillDamageType,
  SkillTypeId,
} from '@/types/calculator'
import { mapEventKindToCalc } from '@/utils/damageEvent'
import { normalizeIntrinsicMultipliers } from '@/utils/skillIntrinsicMultipliers'
import { SKILL_TALENT_LEVEL_KEYS } from '@shared/skillDefinition.js'

const CUSTOM_KEY = 'zzz-hp-skill-library-custom'

// ===================== 自定义招式（浏览器，全局一份） =====================

function normalizeSkill(raw: Record<string, unknown>): Skill | null {
  const id = String(raw.id ?? '').trim()
  if (!id) return null
  const damageType = String(raw.damageType ?? 'direct') as SkillDamageType
  const isAnomaly = mapEventKindToCalc(damageType).damageKind === 'anomaly'
  const skillTypes = Array.isArray(raw.skillTypes)
    ? raw.skillTypes.map((item) => String(item) as SkillTypeId)
    : []
  const ownerGroupId =
    raw.ownerGroupId == null || raw.ownerGroupId === '' ? null : String(raw.ownerGroupId)
  const intrinsicMultipliers = normalizeIntrinsicMultipliers(raw.intrinsicMultipliers)
  const multiplierMode = raw.multiplierMode === 'fixed' || raw.multiplierMode === 'growth'
    ? raw.multiplierMode
    : undefined
  const multiplierTalentLevelKey = multiplierMode === 'growth'
    ? SKILL_TALENT_LEVEL_KEYS.find(key => key === raw.multiplierTalentLevelKey) ?? null
    : null
  return {
    id,
    name: String(raw.name ?? '').trim() || '未命名招式',
    agentId: String(raw.agentId ?? ''),
    source: 'custom',
    damageType,
    skillTypes: isAnomaly ? [] : skillTypes,
    baseMult: Number(raw.baseMult) || 0,
    baseMultFactor: raw.baseMultFactor != null && Number.isFinite(Number(raw.baseMultFactor))
      ? Number(raw.baseMultFactor)
      : undefined,
    settlementMult: raw.settlementMult != null && Number.isFinite(Number(raw.settlementMult))
      ? Number(raw.settlementMult)
      : undefined,
    ...(intrinsicMultipliers ? { intrinsicMultipliers } : {}),
    multSource: raw.multSource === 'nanoka' ? 'nanoka' : null,
    damagePercentage: raw.damagePercentage != null && Number.isFinite(Number(raw.damagePercentage))
      ? Number(raw.damagePercentage)
      : undefined,
    damagePercentageGrowth: raw.damagePercentageGrowth != null && Number.isFinite(Number(raw.damagePercentageGrowth))
      ? Number(raw.damagePercentageGrowth)
      : undefined,
    ...(multiplierMode ? { multiplierMode, multiplierTalentLevelKey } : {}),
    radianceTalentKey:
      raw.radianceTalentKey === 'basic' ||
      raw.radianceTalentKey === 'dodge' ||
      raw.radianceTalentKey === 'assist' ||
      raw.radianceTalentKey === 'special' ||
      raw.radianceTalentKey === 'chainUltimate'
        ? raw.radianceTalentKey
        : null,
    element: raw.element == null || raw.element === '' ? '' : String(raw.element),
    ownerGroupId,
    note: typeof raw.note === 'string' ? raw.note.trim() : '',
  }
}

export function loadCustomSkills(): Skill[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const parsed = migrateAttributeAnomalyNamingDeep(JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? '[]'))
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map(normalizeSkill)
      .filter((item): item is Skill => item !== null)
  } catch {
    return []
  }
}

export function saveCustomSkills(list: Skill[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list))
  } catch {
    /* 配额超限时静默，与方案库一致 */
  }
}

/** 导出/导入用。`raw` 不是数组时返回 null（调用方应中止，不要清空本地库）。 */
export function parseCustomSkillList(raw: unknown): Skill[] | null {
  if (raw == null) return []
  const migrated = migrateAttributeAnomalyNamingDeep(raw)
  if (!Array.isArray(migrated)) return null
  return migrated
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(normalizeSkill)
    .filter((item): item is Skill => item !== null)
}

export function replaceCustomSkills(list: Skill[]): Skill[] {
  saveCustomSkills(list)
  return list
}

export function createCustomSkillId(): string {
  return `skill-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function upsertCustomSkill(skill: Skill): Skill[] {
  const list = loadCustomSkills()
  const index = list.findIndex((item) => item.id === skill.id)
  if (index >= 0) list[index] = { ...skill, source: 'custom' }
  else list.push({ ...skill, source: 'custom' })
  saveCustomSkills(list)
  return list
}

export function removeCustomSkill(id: string): Skill[] {
  const list = loadCustomSkills().filter((item) => item.id !== id)
  saveCustomSkills(list)
  return list
}
