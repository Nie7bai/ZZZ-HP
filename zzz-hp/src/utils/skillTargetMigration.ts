import type {
  BuffEffect,
  BuffEffectBlock,
  BuffSkillTarget,
  LegacyBuffSkillTarget,
  Skill,
  SkillCalcContext,
  SkillSubcategory,
  SkillTypeId,
  StoredBuffSkillTarget,
} from '@/types/calculator'
import type { ExtraBuffGain } from '@/types/extraBuff'
import { effectTargetsSkill, normalizeNewBuffSkillTarget } from '@/utils/buffEffect'
import {
  buildSkillMatchCoords,
  firstSkillCategoryCoord,
  skillTypeFromLegacyPublicSubcategory,
  skillTypesIncludeFollowUp,
} from '@/utils/skillTypes'

/**
 * 旧招式条件迁移核心（Spec v0.10 §3.1）。
 *
 * 只使用旧小类/类型的显式 ID 与招式库的 `buffAnchorId`，不按名称猜测。
 * 索引在批次开始时建立一次：每个招式的匹配上下文只构造一次，
 * 每个旧目标的实际命中与新目标命中也只计算一次并缓存。
 */
export type LegacySkillTargetSource =
  | 'whole-category'
  | 'public-type-mapping'
  | 'specific-legacy-target'

export interface LegacySkillTargetMigration {
  legacyTarget: LegacyBuffSkillTarget
  source: LegacySkillTargetSource
  newTargets: BuffSkillTarget[]
  /** 旧判定 `effectTargetsSkill` 在该目标下实际命中的招式 ID */
  legacyMatchedSkillIds: string[]
  /** 新目标单独匹配到的招式 ID，用于逐项证明无扩张、无丢失 */
  newMatchedSkillIds: string[]
  missing: boolean
  missingReason?: 'no-matching-skill' | 'unsupported-whole-category'
}

export interface SkillTargetMigrationIndex {
  skills: readonly Skill[]
  contexts: readonly { skillId: string; context: SkillCalcContext }[]
  subcategoryById: Map<string, SkillSubcategory>
  legacyTargetCache: Map<string, LegacySkillTargetMigration>
  newTargetMatchCache: Map<string, string[]>
}

export interface LegacySkillTargetsMigration {
  skillTargets: BuffSkillTarget[]
  skillTargetsPendingReview: boolean
  byTarget: LegacySkillTargetMigration[]
  missingTargets: LegacyBuffSkillTarget[]
}

export type EffectSkillTargetMigrationSource =
  | 'new-targets'
  | 'pending-review'
  | 'legacy-targets'
  | 'unlimited'

export interface EffectSkillTargetMigration {
  source: EffectSkillTargetMigrationSource
  skillTargets: StoredBuffSkillTarget[]
  skillTargetsPendingReview: boolean
  byTarget: LegacySkillTargetMigration[]
  missingTargets: LegacyBuffSkillTarget[]
}

/** §3.1.1 整类条件可落到的招式类型；`other` 没有对应类型，按具体旧目标处理。 */
const WHOLE_CATEGORY_SKILL_TYPE: Partial<Record<string, SkillTypeId>> = {
  basic: 'basic',
  dodge: 'dodge',
  assist: 'assist',
  special: 'special',
  chain: 'chain',
  ultimate: 'ultimate',
  destruction: 'destruction',
  follow_up: 'followUp',
}

const probeEffect = (targets: StoredBuffSkillTarget[]): BuffEffect =>
  ({
    id: 'skill-target-migration-probe',
    kind: 'fixed',
    stat: 'dmgBonus',
    value: 0,
    scope: ['general'],
    skillTargets: targets,
  }) as BuffEffect

function buildSkillMigrationContext(
  skill: Skill,
  subcategoryById: Map<string, SkillSubcategory>,
): SkillCalcContext {
  const anchorId = skill.buffAnchorId?.trim() || null
  const anchorCategory = anchorId
    ? (subcategoryById.get(anchorId)?.categoryId ?? null)
    : null
  const coords = buildSkillMatchCoords({
    skillTypes: skill.skillTypes ?? [],
    buffAnchorId: anchorId,
    buffAnchorCategory: anchorCategory,
  })
  const categoryCoord = firstSkillCategoryCoord(coords)
  return {
    damageKind: 'direct',
    categoryId: categoryCoord?.category ?? 'basic',
    subcategoryId: categoryCoord?.subcategoryId ?? null,
    coords,
    skillId: skill.id,
    skillTypes: skill.skillTypes ?? [],
    isFollowUp: skillTypesIncludeFollowUp(skill.skillTypes),
    generic: false,
  }
}

export function buildSkillTargetMigrationIndex(input: {
  skills: readonly Skill[]
  skillSubcategories: readonly SkillSubcategory[]
}): SkillTargetMigrationIndex {
  const subcategoryById = new Map(
    input.skillSubcategories.map((subcategory) => [String(subcategory.id), subcategory]),
  )
  const contexts = input.skills.map((skill) => ({
    skillId: skill.id,
    context: buildSkillMigrationContext(skill, subcategoryById),
  }))
  return {
    skills: input.skills,
    contexts,
    subcategoryById,
    legacyTargetCache: new Map(),
    newTargetMatchCache: new Map(),
  }
}

function normalizeLegacyTarget(
  target: LegacyBuffSkillTarget | null | undefined,
): LegacyBuffSkillTarget | null {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return null
  const category = typeof target.category === 'string' ? target.category.trim() : ''
  if (!category) return null
  const rawSubcategoryId = (target as { subcategoryId?: unknown }).subcategoryId
  const subcategoryId =
    rawSubcategoryId == null || rawSubcategoryId === ''
      ? null
      : String(rawSubcategoryId)
  return { category, subcategoryId } as LegacyBuffSkillTarget
}

function legacyTargetKey(target: LegacyBuffSkillTarget): string {
  return `${target.category}|${target.subcategoryId ?? ''}`
}
function matchSkillIds(
  index: SkillTargetMigrationIndex,
  targets: StoredBuffSkillTarget[],
): string[] {
  if (!targets.length) return []
  const key = JSON.stringify(targets)
  const cached = index.newTargetMatchCache.get(key)
  if (cached) return cached
  const effect = probeEffect(targets)
  const matched = index.contexts
    .filter((entry) => effectTargetsSkill(effect, entry.context))
    .map((entry) => entry.skillId)
  index.newTargetMatchCache.set(key, matched)
  return matched
}

function publicMappedType(
  index: SkillTargetMigrationIndex,
  category: string,
  subcategoryId: string,
): SkillTypeId | null {
  const type = skillTypeFromLegacyPublicSubcategory(subcategoryId)
  if (!type) return null
  const record = index.subcategoryById.get(subcategoryId)
  if (record?.categoryId && record.categoryId !== category) return null
  const expectedCategory =
    type === 'dash' || type === 'dodgeCounter'
      ? 'dodge'
      : type === 'specialEnhanced'
        ? 'special'
        : null
  if (expectedCategory && expectedCategory !== category) return null
  return type
}

function dedupeTargets(targets: BuffSkillTarget[]): BuffSkillTarget[] {
  const seen = new Set<string>()
  const result: BuffSkillTarget[] = []
  for (const target of targets) {
    const key = target.kind === 'skill' ? `skill|${target.skillId}` : `type|${target.skillType}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(target)
  }
  return result
}

export function resolveLegacySkillTarget(
  index: SkillTargetMigrationIndex,
  input: LegacyBuffSkillTarget,
): LegacySkillTargetMigration | null {
  const legacyTarget = normalizeLegacyTarget(input)
  if (!legacyTarget) return null
  const cacheKey = legacyTargetKey(legacyTarget)
  const cached = index.legacyTargetCache.get(cacheKey)
  if (cached) return cached

  const legacyMatchedSkillIds = matchSkillIds(index, [legacyTarget])
  const subcategoryId = legacyTarget.subcategoryId ?? null
  let source: LegacySkillTargetSource
  let newTargets: BuffSkillTarget[] = []
  let missingReason: LegacySkillTargetMigration['missingReason']

  if (subcategoryId === null) {
    source = 'whole-category'
    const skillType = WHOLE_CATEGORY_SKILL_TYPE[legacyTarget.category]
    if (skillType) {
      const typeTarget: BuffSkillTarget = { kind: 'skillType', skillType }
      const typeMatched = new Set(matchSkillIds(index, [typeTarget]))
      const supplements = legacyMatchedSkillIds
        .filter((skillId) => !typeMatched.has(skillId))
        .map((skillId): BuffSkillTarget => ({ kind: 'skill', skillId }))
      newTargets = dedupeTargets([typeTarget, ...supplements])
    } else if (legacyMatchedSkillIds.length) {
      newTargets = dedupeTargets(
        legacyMatchedSkillIds.map((skillId): BuffSkillTarget => ({ kind: 'skill', skillId })),
      )
    } else {
      missingReason = 'unsupported-whole-category'
    }
  } else {
    const mappedType = publicMappedType(index, legacyTarget.category, subcategoryId)
    if (mappedType) {
      source = 'public-type-mapping'
      const typeTarget: BuffSkillTarget = { kind: 'skillType', skillType: mappedType }
      const typeMatched = new Set(matchSkillIds(index, [typeTarget]))
      const supplements = legacyMatchedSkillIds
        .filter((skillId) => !typeMatched.has(skillId))
        .map((skillId): BuffSkillTarget => ({ kind: 'skill', skillId }))
      newTargets = dedupeTargets([typeTarget, ...supplements])
    } else {
      source = 'specific-legacy-target'
      if (legacyMatchedSkillIds.length) {
        newTargets = dedupeTargets(
          legacyMatchedSkillIds.map((skillId): BuffSkillTarget => ({ kind: 'skill', skillId })),
        )
      } else {
        missingReason = 'no-matching-skill'
      }
    }
  }

  const newMatchedSkillIds = matchSkillIds(index, newTargets)
  const result: LegacySkillTargetMigration = {
    legacyTarget,
    source,
    newTargets,
    legacyMatchedSkillIds,
    newMatchedSkillIds,
    missing: newTargets.length === 0,
    ...(missingReason ? { missingReason } : {}),
  }
  index.legacyTargetCache.set(cacheKey, result)
  return result
}

export function migrateLegacySkillTargets(
  index: SkillTargetMigrationIndex,
  legacyTargets: readonly (LegacyBuffSkillTarget | null | undefined)[],
): LegacySkillTargetsMigration {
  const byTarget: LegacySkillTargetMigration[] = []
  const newTargets: BuffSkillTarget[] = []
  for (const target of legacyTargets) {
    const result = resolveLegacySkillTarget(index, target as LegacyBuffSkillTarget)
    if (!result) continue
    byTarget.push(result)
    newTargets.push(...result.newTargets)
  }
  const deduped = dedupeTargets(newTargets)
  return {
    skillTargets: deduped,
    skillTargetsPendingReview: legacyTargets.length > 0 && deduped.length === 0,
    byTarget,
    missingTargets: byTarget.filter((entry) => entry.missing).map((entry) => entry.legacyTarget),
  }
}
/**
 * 效果级迁移入口。
 *
 * - `skillTargetsPendingReview: true` 原样保留（待补优先，含残留目标）。
 * - 已有合法新格式目标：原样保留，忽略残留旧项。
 * - 旧数组（含 `[]` 加旧单项别名）按 §3.1 转换；全部无法映射时置待补。
 * - 条目与兼容来源都无目标：不限招式。
 */
export function resolveEffectSkillTargetMigration(
  index: SkillTargetMigrationIndex,
  effect: Pick<
    BuffEffect,
    'skillTargets' | 'skillCategory' | 'skillSubcategoryId' | 'skillTargetsPendingReview'
  >,
): EffectSkillTargetMigration {
  const storedTargets = Array.isArray(effect.skillTargets) ? effect.skillTargets : []
  if (effect.skillTargetsPendingReview === true) {
    return {
      source: 'pending-review',
      skillTargets: storedTargets,
      skillTargetsPendingReview: true,
      byTarget: [],
      missingTargets: [],
    }
  }

  const newTargets = storedTargets.flatMap((value) => {
    const target = normalizeNewBuffSkillTarget(value)
    return target ? [target] : []
  })
  if (newTargets.length) {
    return {
      source: 'new-targets',
      skillTargets: newTargets,
      skillTargetsPendingReview: false,
      byTarget: [],
      missingTargets: [],
    }
  }

  const legacyFromArray = storedTargets
    .map((target) => normalizeLegacyTarget(target as LegacyBuffSkillTarget))
    .filter((target): target is LegacyBuffSkillTarget => Boolean(target))
  const legacyAlias = normalizeLegacyTarget({
    category: effect.skillCategory,
    subcategoryId: effect.skillSubcategoryId,
  } as LegacyBuffSkillTarget)
  const legacyTargets = legacyFromArray.length
    ? legacyFromArray
    : legacyAlias
      ? [legacyAlias]
      : []

  if (!legacyTargets.length) {
    return {
      source: 'unlimited',
      skillTargets: [],
      skillTargetsPendingReview: false,
      byTarget: [],
      missingTargets: [],
    }
  }

  const migration = migrateLegacySkillTargets(index, legacyTargets)
  return {
    source: 'legacy-targets',
    skillTargets: migration.skillTargets,
    skillTargetsPendingReview: migration.skillTargetsPendingReview,
    byTarget: migration.byTarget,
    missingTargets: migration.missingTargets,
  }
}

/**
 * 资料载入期：把一个已加载的效果转换为内存新版定义（Spec §1.5、§2.2、§3.1）。
 *
 * 纯函数，不改入参：没有旧目标需转换（新目标 / 已待补 / 不限招式）时原样返回；
 * 旧目标转换成功转成新目标并清除旧别名；转换后无有效目标则写空数组 + 待补。
 * 效果 id、数值、作用对象等其余字段全部保留。
 */
export function migrateLoadedEffectSkillTargets(
  index: SkillTargetMigrationIndex,
  effect: BuffEffect,
): BuffEffect {
  const migration = resolveEffectSkillTargetMigration(index, effect)
  if (migration.source !== 'legacy-targets') return effect
  const next: BuffEffect = {
    ...effect,
    skillTargets: migration.skillTargets,
    skillSubcategoryId: null,
  }
  delete next.skillCategory
  if (migration.skillTargetsPendingReview) next.skillTargetsPendingReview = true
  else delete next.skillTargetsPendingReview
  return next
}

/** 资料载入期：批量转换效果块，块 id / 名称 / 备注与未变化的效果引用保持原样。 */
export function migrateLoadedEffectBlockSkillTargets(
  index: SkillTargetMigrationIndex,
  blocks: readonly BuffEffectBlock[],
): BuffEffectBlock[] {
  let changed = false
  const next = blocks.map((block) => {
    let blockChanged = false
    const effects = block.effects.map((effect) => {
      const migrated = migrateLoadedEffectSkillTargets(index, effect)
      if (migrated !== effect) blockChanged = true
      return migrated
    })
    if (!blockChanged) return block
    changed = true
    return { ...block, effects }
  })
  return changed ? next : [...blocks]
}

/**
 * 额外 Buff 兼容转换的共用纯入口（P5 / P7 接回草稿、方案与页面读入时复用）。
 * 卡片 id / 名称 / 槽位保持不变，只替换发生旧目标转换的效果。
 */
export function migrateExtraGainSkillTargets(
  index: SkillTargetMigrationIndex,
  gain: ExtraBuffGain,
): ExtraBuffGain {
  if (!gain || !Array.isArray(gain.effects)) return gain
  let changed = false
  const effects = gain.effects.map((effect) => {
    if (!effect || typeof effect !== 'object') return effect
    const migrated = migrateLoadedEffectSkillTargets(index, effect)
    if (migrated !== effect) changed = true
    return migrated
  })
  return changed ? { ...gain, effects } : gain
}

export function migrateExtraGainsSkillTargets(
  index: SkillTargetMigrationIndex,
  gains: readonly ExtraBuffGain[],
): ExtraBuffGain[] {
  return gains.map((gain) => migrateExtraGainSkillTargets(index, gain))
}