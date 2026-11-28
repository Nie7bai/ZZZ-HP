import type {
  AgentBuffDoc,
  BuffEffect,
  SkillDamageType,
  SkillIntrinsicMultipliers,
  SkillSubcategory,
} from '@/types/calculator'
import type { PanelStats } from '@/types/calculatorPanel'
import { collectEffectsFromPack, getEffectSkillTargets } from '@/utils/buffEffect'
import {
  defaultAnomalyMultByElement,
  defaultDisorderStats,
  defaultTurbulenceStats,
} from '@/utils/calculatorUi'
import { multFactorPercentToRatio } from '@/utils/multFactorPercent'

export interface SkillMultiplierSource {
  basePercent: number
  skillFactor: number
  panelFactor: number
  usesPanelBase: boolean
  zone: number
}

export interface SkillMultiplierSources {
  direct: SkillMultiplierSource
  settlement: SkillMultiplierSource
  anomalyRelease: SkillMultiplierSource
  disorderFromPanel: boolean
}

export interface ResolvedSkillMults {
  directDmgMultZone: number
  /** 决算倍率区（直伤大类下的独立伤害分量） */
  settlementDmgMultZone: number
  anomalyReleaseMultZone: number
  /** 紊乱基础倍率分量（不含倍率修正、不含持续时间补偿） */
  disorderBaseMultRatio: number
  /** 紊乱倍率修正（小类修正 × 面板修正），直接乘在紊乱倍率区上 */
  disorderMultFactor: number
  hasPolarDisorder: boolean
  sources?: SkillMultiplierSources
}

function readFactor(value: number | undefined | null, fallback = 1): number {
  return multFactorPercentToRatio(value) || fallback
}

/**
 * 招式小类的倍率修正：**一律按百分比**（1 = ×1%，3 = ×3%，100 = ×1）。
 * 不走面板的「≤10 视为旧倍率 ×100」兼容，否则 1% / 3% 会被放大成 ×1 / ×3。
 */
function readSkillSubcategoryFactorPercent(value: number | undefined | null, fallback = 1): number {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num / 100 : fallback
}

/**
 * 运行时读法：`SkillSubcategory` 对象来自 store，倍率修正**已经是比率**（1 = ×1）。
 *
 * DB 里存百分点（100 = ×1），「百分点 → 比率」只在 `normalizeSkillSubcategoryMultFields`
 * 导入 store 时做一次。计算 / 展示若再除一次 100，15% 会变成 0.0015（柳的极性紊乱就是这样被算小的）。
 */
export function readRuntimeSkillSubcategoryMults(
  value: Partial<SkillSubcategory> | null | undefined,
): Pick<
  SkillSubcategory,
  | 'directDmgMult'
  | 'settlementDmgMult'
  | 'anomalyReleaseMult'
  | 'disorderMult'
  | 'directDmgMultFactor'
  | 'anomalyReleaseMultFactor'
  | 'disorderMultFactor'
> {
  const defaults = createDefaultSkillSubcategoryMults()
  const num = (raw: unknown, fallback: number) =>
    Number.isFinite(Number(raw)) ? Number(raw) : fallback
  const factor = (raw: unknown, fallback: number) => {
    const parsed = num(raw, fallback)
    return parsed > 0 ? parsed : fallback
  }
  return {
    directDmgMult: num(value?.directDmgMult, defaults.directDmgMult),
    settlementDmgMult: num(value?.settlementDmgMult, defaults.settlementDmgMult),
    anomalyReleaseMult: num(value?.anomalyReleaseMult, defaults.anomalyReleaseMult),
    disorderMult: num(value?.disorderMult, defaults.disorderMult),
    directDmgMultFactor: factor(value?.directDmgMultFactor, 1),
    anomalyReleaseMultFactor: factor(value?.anomalyReleaseMultFactor, 1),
    disorderMultFactor: factor(value?.disorderMultFactor, 1),
  }
}

export function unsetSkillMult(value: number | undefined | null): boolean {
  return !Number.isFinite(Number(value)) || Number(value) === 0
}

/** 伤害类型 → 招式限定 Buff 上常见的倍率 stat */
function skillMultStatForDamageType(
  damageType: SkillDamageType,
): BuffEffect['stat'] | null {
  switch (damageType) {
    case 'direct':
      return 'directDmgMult'
    case 'attributeAnomaly':
      return 'attributeAnomalyMult'
    case 'anomalyRelease':
      return 'anomalyReleaseMult'
    case 'disorder':
      return 'disorderBaseMult'
    case 'turbulence':
      return 'turbulenceBaseMult'
    case 'radiance':
      return 'radianceMult'
    default:
      return null
  }
}

/** 招式填写倍率为 0 时，增益锚点小类表字段能提供的对应倍率% */
export function resolveAnchorSkillMultPercent(
  damageType: SkillDamageType,
  subcategory: SkillSubcategory | null | undefined,
): number | null {
  if (!subcategory) return null
  const sub = normalizeSkillSubcategoryMultFields(subcategory)
  switch (damageType) {
    case 'direct':
      return unsetSkillMult(sub.directDmgMult) ? null : sub.directDmgMult
    case 'anomalyRelease':
      return unsetSkillMult(sub.anomalyReleaseMult) ? null : sub.anomalyReleaseMult
    case 'disorder':
      return unsetSkillMult(sub.disorderMult) ? null : sub.disorderMult
    // 属性异常 / 乱流 / 耀变：小类表无对应字段
    default:
      return null
  }
}

/**
 * 蕾米埃尔等：倍率录在「限定某锚点」的角色 Buff 上（如 radianceMult + skillTargets），
 * 不在小类表字段里。按锚点从角色影画/效果块里取固有倍率%。
 */
export function resolveAnchorSkillBoundMultPercent(options: {
  damageType: SkillDamageType
  buffAnchorId?: string | null
  subcategory?: SkillSubcategory | null
  agent?: AgentBuffDoc | null
}): number | null {
  const anchorId = options.buffAnchorId?.trim()
  const agent = options.agent
  const stat = skillMultStatForDamageType(options.damageType)
  if (!anchorId || !agent || !stat) return null

  const anchorCategory = options.subcategory?.categoryId ?? null
  let best: number | null = null

  for (const pack of agent.mindscapeBuffs ?? []) {
    for (const effect of collectEffectsFromPack(pack)) {
      if (effect.stat !== stat) continue
      if (!getEffectSkillTargets(effect).length) continue
      const value = Number(effect.value)
      if (unsetSkillMult(value)) continue
      const targets = getEffectSkillTargets(effect)
      const hit = targets.some((target) => {
        if ('kind' in target) return false
        if (target.subcategoryId) return target.subcategoryId === anchorId
        // 整大类限定：锚点所属大类一致才算挂上
        return Boolean(anchorCategory) && target.category === anchorCategory
      })
      if (!hit) continue
      best = best == null ? value : Math.max(best, value)
    }
  }
  return best
}

/** 展示用：小类表固有 → 角色招式限定 Buff 固有 */
export function resolveDisplayedAnchorMultPercent(options: {
  damageType: SkillDamageType
  buffAnchorId?: string | null
  subcategory?: SkillSubcategory | null
  agent?: AgentBuffDoc | null
}): number | null {
  const fromSub = resolveAnchorSkillMultPercent(options.damageType, options.subcategory)
  if (fromSub != null) return fromSub
  return resolveAnchorSkillBoundMultPercent(options)
}

/**
 * 展示/回填用固有倍率%：小类表 → 招式限定 Buff → 属性默认（异常/紊乱/乱流）。
 * 异放无固有时返回 null（等属性转模）。
 */
export function resolveInherentSkillMultPercent(options: {
  damageType: SkillDamageType
  buffAnchorId?: string | null
  subcategory?: SkillSubcategory | null
  agent?: AgentBuffDoc | null
  /** 公共属性异常等：招式自带元素，优先于角色元素 */
  element?: string | null
}): number | null {
  const fromAnchor = resolveDisplayedAnchorMultPercent(options)
  if (fromAnchor != null) return fromAnchor

  const element = (options.element || options.agent?.element || '').trim()
  const agentKey = options.agent?.id || options.agent?.name || ''

  switch (options.damageType) {
    case 'attributeAnomaly': {
      const value = defaultAnomalyMultByElement(element)
      return unsetSkillMult(value) ? null : value
    }
    case 'disorder': {
      const value = defaultDisorderStats(element, agentKey).disorderBaseMult
      return unsetSkillMult(value) ? null : value
    }
    case 'turbulence': {
      const value = defaultTurbulenceStats(element, agentKey).turbulenceBaseMult
      return unsetSkillMult(value) ? null : value
    }
    default:
      return null
  }
}

/**
 * 未填写、锚点也无固有倍率时，是否依赖异常强度提供者属性（异放转模等）。
 * 此类展示「待选择 / 等待选择异常强度提供者」，不展示「面板」。
 */
export function skillMultNeedsAnomalyPowerProvider(damageType: SkillDamageType): boolean {
  return damageType === 'anomalyRelease'
}

export function createDefaultSkillSubcategoryMults(): Pick<
  SkillSubcategory,
  | 'directDmgMult'
  | 'settlementDmgMult'
  | 'anomalyReleaseMult'
  | 'disorderMult'
  | 'directDmgMultFactor'
  | 'anomalyReleaseMultFactor'
  | 'disorderMultFactor'
> {
  return {
    directDmgMult: 100,
    settlementDmgMult: 0,
    anomalyReleaseMult: 0,
    disorderMult: 0,
    directDmgMultFactor: 100,
    anomalyReleaseMultFactor: 100,
    disorderMultFactor: 100,
  }
}

export function normalizeSkillSubcategoryMultFields(
  value: Partial<SkillSubcategory> | null | undefined,
): Pick<
  SkillSubcategory,
  | 'directDmgMult'
  | 'settlementDmgMult'
  | 'anomalyReleaseMult'
  | 'disorderMult'
  | 'directDmgMultFactor'
  | 'anomalyReleaseMultFactor'
  | 'disorderMultFactor'
> {
  const defaults = createDefaultSkillSubcategoryMults()
  if (!value || typeof value !== 'object') return defaults
  return {
    directDmgMult: Number.isFinite(Number(value.directDmgMult))
      ? Number(value.directDmgMult)
      : defaults.directDmgMult,
    settlementDmgMult: Number.isFinite(Number(value.settlementDmgMult))
      ? Number(value.settlementDmgMult)
      : defaults.settlementDmgMult,
    anomalyReleaseMult: Number.isFinite(Number(value.anomalyReleaseMult))
      ? Number(value.anomalyReleaseMult)
      : defaults.anomalyReleaseMult,
    disorderMult: Number.isFinite(Number(value.disorderMult))
      ? Number(value.disorderMult)
      : defaults.disorderMult,
    directDmgMultFactor: readSkillSubcategoryFactorPercent(value.directDmgMultFactor, 1),
    anomalyReleaseMultFactor: readSkillSubcategoryFactorPercent(
      value.anomalyReleaseMultFactor,
      1,
    ),
    disorderMultFactor: readSkillSubcategoryFactorPercent(value.disorderMultFactor, 1),
  }
}

/** 固有倍率修正的储存单位是百分点，0 / 非有限值按 ×1（100）处理。 */
function readIntrinsicFactorPercent(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 100
}

/**
 * 规范化 Skill.intrinsicMultipliers（Spec §2.3）。
 *
 * 基础倍率保持百分点：directDmgMult 缺失回落 100，其余三项回落 0；
 * null 走旧小类读法转为 0。三个修正缺失 / 0 回落 100。
 * 非对象（含 null / undefined）返回 undefined，读写两端都据此保持省略。
 */
export function normalizeIntrinsicMultipliers(
  value: unknown,
): SkillIntrinsicMultipliers | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const readBase = (key: keyof SkillIntrinsicMultipliers, fallback: number) => {
    const num = Number(raw[key])
    return Number.isFinite(num) ? num : fallback
  }
  return {
    directDmgMult: readBase('directDmgMult', 100),
    settlementDmgMult: readBase('settlementDmgMult', 0),
    anomalyReleaseMult: readBase('anomalyReleaseMult', 0),
    disorderMult: readBase('disorderMult', 0),
    directDmgMultFactor: readIntrinsicFactorPercent(raw.directDmgMultFactor),
    anomalyReleaseMultFactor: readIntrinsicFactorPercent(raw.anomalyReleaseMultFactor),
    disorderMultFactor: readIntrinsicFactorPercent(raw.disorderMultFactor),
  }
}

/**
 * 已归一化的旧小类（基础 = 百分点，修正 = 比率）→ 固有倍率储存对象（全百分点）。
 *
 * P2C 在旧锚点资料齐备、且招式尚无新值时调用；P3 求值只读 Skill.intrinsicMultipliers。
 * 不变更入参；无入参返回 undefined。复用 `readRuntimeSkillSubcategoryMults` 的旧四值读法。
 */
export function intrinsicMultipliersFromNormalizedSkillSubcategory(
  value: Partial<SkillSubcategory> | null | undefined,
): SkillIntrinsicMultipliers | undefined {
  if (!value || typeof value !== 'object') return undefined
  const normalized = readRuntimeSkillSubcategoryMults(value)
  const ratioToPercent = (ratio: number) => ratio * 100
  return {
    directDmgMult: normalized.directDmgMult,
    settlementDmgMult: normalized.settlementDmgMult,
    anomalyReleaseMult: normalized.anomalyReleaseMult,
    disorderMult: normalized.disorderMult,
    directDmgMultFactor: ratioToPercent(normalized.directDmgMultFactor),
    anomalyReleaseMultFactor: ratioToPercent(normalized.anomalyReleaseMultFactor),
    disorderMultFactor: ratioToPercent(normalized.disorderMultFactor),
  }
}

/**
 * 招式倍率覆写并入小类：只合并「倍率%」数值，不合并倍率修正。
 * 招式 baseMultFactor 只应写到面板一侧；若同时写入小类，resolveSkillMults
 * 会再乘 panelFactor，造成同一修正平方。
 */
export function mergeSkillSubcategoryMultOverrides(
  sub: SkillSubcategory,
  overrides: {
    directDmgMult?: number | null
    settlementDmgMult?: number | null
    directDmgMultFactor?: number | null
    anomalyReleaseMult?: number | null
    anomalyReleaseMultFactor?: number | null
    disorderBaseMult?: number | null
    disorderBaseMultFactor?: number | null
  },
): SkillSubcategory {
  return {
    ...sub,
    directDmgMult: overrides.directDmgMult ?? sub.directDmgMult,
    settlementDmgMult: overrides.settlementDmgMult ?? sub.settlementDmgMult,
    anomalyReleaseMult: overrides.anomalyReleaseMult ?? sub.anomalyReleaseMult,
    disorderMult: overrides.disorderBaseMult ?? sub.disorderMult,
  }
}

/**
 * 事件级倍率覆写并入固有倍率：非零基础值覆写对应固有基础分量。
 * 修正仍只由固有对象与面板承载，避免同一修正重复相乘。
 */
export function mergeIntrinsicMultipliersOverrides(
  intrinsic: SkillIntrinsicMultipliers,
  overrides: {
    directDmgMult?: number | null
    settlementDmgMult?: number | null
    anomalyReleaseMult?: number | null
    disorderBaseMult?: number | null
  } | null | undefined,
): SkillIntrinsicMultipliers {
  const normalized = normalizeIntrinsicMultipliers(intrinsic)
  if (!normalized) return normalized ?? intrinsic
  if (!overrides) return normalized
  return {
    ...normalized,
    directDmgMult: overrides.directDmgMult ?? normalized.directDmgMult,
    settlementDmgMult: overrides.settlementDmgMult ?? normalized.settlementDmgMult,
    anomalyReleaseMult: overrides.anomalyReleaseMult ?? normalized.anomalyReleaseMult,
    disorderMult: overrides.disorderBaseMult ?? normalized.disorderMult,
  }
}

/** 以实际采用的基础百分数与修正计算倍率；仅详情需要来源输入。 */
export function resolveSkillMults(
  panel: PanelStats,
  subcategory?: SkillSubcategory | null,
  options?: {
    intrinsicMultipliers?: SkillIntrinsicMultipliers | null
    includeSources?: boolean
  },
): ResolvedSkillMults {
  const intrinsic = normalizeIntrinsicMultipliers(options?.intrinsicMultipliers)
  // 旧小类传入已归一化的比率，新的固有倍率保留百分点至本次求值。
  const sub = intrinsic
    ? {
        ...intrinsic,
        directDmgMultFactor: intrinsic.directDmgMultFactor / 100,
        anomalyReleaseMultFactor: intrinsic.anomalyReleaseMultFactor / 100,
        disorderMultFactor: intrinsic.disorderMultFactor / 100,
      }
    : readRuntimeSkillSubcategoryMults(subcategory)

  const panelDirectFactor = readFactor(panel.directDmgMultFactor)
  const directFromPanel = unsetSkillMult(sub.directDmgMult)
  const directMult = directFromPanel ? panel.directDmgMult : sub.directDmgMult
  const directDmgMultZone =
    Math.max(0, directMult / 100) * sub.directDmgMultFactor * panelDirectFactor
  const settlementDmgMultZone =
    Math.max(0, sub.settlementDmgMult / 100) * sub.directDmgMultFactor * panelDirectFactor

  const panelReleaseFactor = readFactor(panel.anomalyReleaseMultFactor)
  const releaseFromPanel = unsetSkillMult(sub.anomalyReleaseMult)
  const releaseMult = releaseFromPanel ? panel.anomalyReleaseMult : sub.anomalyReleaseMult
  const anomalyReleaseMultZone =
    Math.max(0, releaseMult / 100) * sub.anomalyReleaseMultFactor * panelReleaseFactor

  const panelDisorderFactor = readFactor(panel.disorderBaseMultFactor)
  const disorderFromPanel = unsetSkillMult(sub.disorderMult)
  const disorderBaseMultRatio = Math.max(
    0,
    (disorderFromPanel ? panel.disorderBaseMult : sub.disorderMult) / 100,
  )
  const disorderMultFactor = sub.disorderMultFactor * panelDisorderFactor

  const hasPolarDisorder =
    !unsetSkillMult(sub.disorderMult) || Math.abs(sub.disorderMultFactor - 1) > 1e-9

  return {
    directDmgMultZone,
    settlementDmgMultZone,
    anomalyReleaseMultZone,
    disorderBaseMultRatio,
    disorderMultFactor,
    hasPolarDisorder,
    ...(options?.includeSources ? {
      sources: {
        direct: {
          basePercent: directMult,
          skillFactor: sub.directDmgMultFactor,
          panelFactor: panelDirectFactor,
          usesPanelBase: directFromPanel,
          zone: directDmgMultZone,
        },
        settlement: {
          basePercent: sub.settlementDmgMult,
          skillFactor: sub.directDmgMultFactor,
          panelFactor: panelDirectFactor,
          usesPanelBase: false,
          zone: settlementDmgMultZone,
        },
        anomalyRelease: {
          basePercent: releaseMult,
          skillFactor: sub.anomalyReleaseMultFactor,
          panelFactor: panelReleaseFactor,
          usesPanelBase: releaseFromPanel,
          zone: anomalyReleaseMultZone,
        },
        disorderFromPanel,
      },
    } : {}),
  }
}
