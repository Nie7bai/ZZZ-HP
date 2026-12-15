import type {
  AgentBuffDoc,
  SkillDamageType,
  SkillIntrinsicMultipliers,
} from '@/types/calculator'
import type { PanelStats } from '@/types/calculatorPanel'
import {
  defaultAnomalyMultByElement,
  defaultDisorderStats,
  defaultTurbulenceStats,
} from '@/utils/calculatorUi'
import { multFactorPercentToRatio } from '@/utils/multFactorPercent'
import { normalizeSkillIntrinsicMultipliers } from '@shared/skillDefinition.js'

/**
 * 单个倍率区的实际来源（Spec §3.3、P3a 第 2 项）：实际基础%、招式修正倍率、
 * 面板修正倍率与最终乘区。`usesPanelBase` 表示基础取自事件面板。
 */
export interface SkillMultiplierSource {
  basePercent: number
  skillFactor: number
  panelFactor: number
  usesPanelBase: boolean
  zone: number
}

/** 直伤、决算、异放三个倍率区的实际来源。 */
export interface SkillMultiplierSources {
  direct: SkillMultiplierSource
  settlement: SkillMultiplierSource
  anomalyRelease: SkillMultiplierSource
  /** 紊乱基础倍率是否取自事件面板（新格式恒为 true，保留原消费者字段） */
  disorderFromPanel: boolean
}

export interface ResolvedSkillMults {
  /** 决算基础%：固有决算对象存在时取其 settlementDmgMult，否则取事件面板 */
  settlementBasePercent: number
  /** 决算倍率区：基础 × 面板直伤倍率修正 × 招式倍率修正 */
  settlementDmgMultZone: number
  /** 招式倍率修正倍率（multiplierCorrectionPercent / 100，缺省 1） */
  correctionFactor: number
  /** 本事件实际倍率区与取值记录：只生成一次，数值与详情共用 */
  sources: SkillMultiplierSources
}

function readFactor(value: number | undefined | null, fallback = 1): number {
  return multFactorPercentToRatio(value) || fallback
}

/**
 * 招式倍率修正%（Spec §2.2、§3.2 第 1 项）：缺省 100，直接 ÷100，
 * 绕过旧小数乘数兼容。非有限或非正输入按 100 处理（写入侧已校验）。
 */
export function resolveSkillMultiplierCorrectionFactor(
  value: number | undefined | null,
): number {
  const percent = Number(value)
  if (value == null || !Number.isFinite(percent) || percent <= 0) return 1
  return percent / 100
}

export function unsetSkillMult(value: number | undefined | null): boolean {
  return !Number.isFinite(Number(value)) || Number(value) === 0
}
/** 属性异常、紊乱和乱流的默认基础倍率。 */
export function resolveInherentSkillMultPercent(options: {
  damageType: SkillDamageType
  agent?: AgentBuffDoc | null
  /** 公共属性异常等：招式自带元素，优先于角色元素 */
  element?: string | null
}): number | null {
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
 * 未填写固有倍率时，是否依赖异常强度提供者属性（异放转模等）。
 * 此类展示「待选择 / 等待选择异常强度提供者」，不展示「面板」。
 */
export function skillMultNeedsAnomalyPowerProvider(damageType: SkillDamageType): boolean {
  return damageType === 'anomalyRelease'
}

/** 决算启用状态对象：只承载 settlementDmgMult，缺省 0（Spec §2.2）。 */
export function createDefaultIntrinsicMultipliers(): SkillIntrinsicMultipliers {
  return { settlementDmgMult: 0 }
}

/**
 * 规范化 Skill.intrinsicMultipliers（Spec §2.2）：只承载决算启用状态。
 * 缺失或非有限的基础值回落 0，null 转为 0；非对象（含 null / undefined）
 * 返回 undefined，读写两端都据此保持省略。
 */
export function normalizeIntrinsicMultipliers(
  value: unknown,
): SkillIntrinsicMultipliers | undefined {
  return normalizeSkillIntrinsicMultipliers(value) as SkillIntrinsicMultipliers | undefined
}

/**
 * 事件级决算倍率覆写并入固有决算：非空值覆写基础值。
 * 直伤 / 异放 / 紊乱的旧固有基础与修正已退役（Spec §2.2、§3.1），不再合并。
 */
export function mergeIntrinsicMultipliersOverrides(
  intrinsic: SkillIntrinsicMultipliers,
  overrides: { settlementDmgMult?: number | null } | null | undefined,
): SkillIntrinsicMultipliers {
  const normalized = normalizeIntrinsicMultipliers(intrinsic) ?? createDefaultIntrinsicMultipliers()
  if (!overrides) return normalized
  return {
    ...normalized,
    settlementDmgMult: overrides.settlementDmgMult ?? normalized.settlementDmgMult,
  }
}
/**
 * 本事件的决算倍率区与三类倍率来源。
 *
 * - 决算基础：`intrinsicMultipliers` 存在时取 settlementDmgMult（含明确的 0，
 *   压住面板回退）；缺省时取事件面板的 settlementDmgMult（Spec §3.3 第 1 项）。
 * - 直伤 / 异放基础取各自实际面板（直伤用招式持有者、异放用异常类触发者），
 *   面板修正与招式倍率修正各乘一次（Spec §3.2）。百分数 → 比率只在此处换算一次。
 * - 招式因子只进入本事件实际伤害类型的倍率区：直伤与决算共用直伤修正，
 *   异放只在其为实际类型时乘入；并行求值的其他类型不乘（Spec §3.2 第 2 项）。
 * - 直伤 / 决算 / 异放三个倍率区只在这里生成一次，调用方按 `sources` 取值，
 *   不再重复计算同一数值。
 */
export function resolveSkillMults(options: {
  /** 直伤与决算倍率区所用的面板（招式持有者） */
  directPanel: Pick<PanelStats, 'directDmgMult' | 'directDmgMultFactor' | 'settlementDmgMult'>
  /** 异放倍率区所用的面板（异常类触发者） */
  anomalyReleasePanel: Pick<PanelStats, 'anomalyReleaseMult' | 'anomalyReleaseMultFactor'>
  intrinsicMultipliers?: SkillIntrinsicMultipliers | null
  correctionPercent?: number | null
  /** 本事件实际伤害类型：招式因子只进入它（以及直伤共用的决算）倍率区 */
  activeDamageType?: SkillDamageType
}): ResolvedSkillMults {
  const correctionFactor = resolveSkillMultiplierCorrectionFactor(options.correctionPercent)
  const intrinsic = normalizeIntrinsicMultipliers(options.intrinsicMultipliers)
  const directPanel = options.directPanel
  const releasePanel = options.anomalyReleasePanel
  const activeDamageType = options.activeDamageType
  const directSkillFactor =
    activeDamageType === 'normal' || activeDamageType === 'pierce' || activeDamageType === 'sharpen'
      ? correctionFactor
      : 1
  const releaseSkillFactor = activeDamageType === 'anomalyRelease' ? correctionFactor : 1

  const directPanelFactor = readFactor(directPanel.directDmgMultFactor)
  const directBasePercent = directPanel.directDmgMult
  const directDmgMultZone =
    Math.max(0, directBasePercent / 100) * directPanelFactor * directSkillFactor

  const settlementBasePercent = intrinsic
    ? intrinsic.settlementDmgMult
    : directPanel.settlementDmgMult
  const settlementDmgMultZone =
    Math.max(0, settlementBasePercent / 100) * directPanelFactor * directSkillFactor

  const releasePanelFactor = readFactor(releasePanel.anomalyReleaseMultFactor)
  const releaseBasePercent = releasePanel.anomalyReleaseMult
  const anomalyReleaseMultZone =
    Math.max(0, releaseBasePercent / 100) * releasePanelFactor * releaseSkillFactor

  return {
    settlementBasePercent,
    settlementDmgMultZone,
    correctionFactor,
    sources: {
      direct: {
        basePercent: directBasePercent,
        skillFactor: directSkillFactor,
        panelFactor: directPanelFactor,
        usesPanelBase: true,
        zone: directDmgMultZone,
      },
      settlement: {
        basePercent: settlementBasePercent,
        skillFactor: directSkillFactor,
        panelFactor: directPanelFactor,
        usesPanelBase: intrinsic == null,
        zone: settlementDmgMultZone,
      },
      anomalyRelease: {
        basePercent: releaseBasePercent,
        skillFactor: releaseSkillFactor,
        panelFactor: releasePanelFactor,
        usesPanelBase: true,
        zone: anomalyReleaseMultZone,
      },
      disorderFromPanel: true,
    },
  }
}
