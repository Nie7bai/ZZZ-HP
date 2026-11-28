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
  /** 紊乱倍率修正（固有修正 × 面板修正），直接乘在紊乱倍率区上 */
  disorderMultFactor: number
  hasPolarDisorder: boolean
  sources?: SkillMultiplierSources
}

function readFactor(value: number | undefined | null, fallback = 1): number {
  return multFactorPercentToRatio(value) || fallback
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

export function createDefaultIntrinsicMultipliers(): SkillIntrinsicMultipliers {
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

/** 固有倍率修正的储存单位是百分点，0 / 非有限值按 ×1（100）处理。 */
function readIntrinsicFactorPercent(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 100
}

/**
 * 规范化 Skill.intrinsicMultipliers（Spec §2.3）。
 *
 * 基础倍率保持百分点：directDmgMult 缺失回落 100，其余三项回落 0；
 * null 的基础值转为 0。三个修正缺失 / 0 回落 100。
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
  intrinsicMultipliers: SkillIntrinsicMultipliers,
  options?: { includeSources?: boolean },
): ResolvedSkillMults {
  const intrinsic = normalizeIntrinsicMultipliers(intrinsicMultipliers) ?? createDefaultIntrinsicMultipliers()
  const skillMults = {
    ...intrinsic,
    directDmgMultFactor: intrinsic.directDmgMultFactor / 100,
    anomalyReleaseMultFactor: intrinsic.anomalyReleaseMultFactor / 100,
    disorderMultFactor: intrinsic.disorderMultFactor / 100,
  }

  const panelDirectFactor = readFactor(panel.directDmgMultFactor)
  const directFromPanel = unsetSkillMult(skillMults.directDmgMult)
  const directMult = directFromPanel ? panel.directDmgMult : skillMults.directDmgMult
  const directDmgMultZone =
    Math.max(0, directMult / 100) * skillMults.directDmgMultFactor * panelDirectFactor
  const settlementDmgMultZone =
    Math.max(0, skillMults.settlementDmgMult / 100) * skillMults.directDmgMultFactor * panelDirectFactor

  const panelReleaseFactor = readFactor(panel.anomalyReleaseMultFactor)
  const releaseFromPanel = unsetSkillMult(skillMults.anomalyReleaseMult)
  const releaseMult = releaseFromPanel ? panel.anomalyReleaseMult : skillMults.anomalyReleaseMult
  const anomalyReleaseMultZone =
    Math.max(0, releaseMult / 100) * skillMults.anomalyReleaseMultFactor * panelReleaseFactor

  const panelDisorderFactor = readFactor(panel.disorderBaseMultFactor)
  const disorderFromPanel = unsetSkillMult(skillMults.disorderMult)
  const disorderBaseMultRatio = Math.max(
    0,
    (disorderFromPanel ? panel.disorderBaseMult : skillMults.disorderMult) / 100,
  )
  const disorderMultFactor = skillMults.disorderMultFactor * panelDisorderFactor

  const hasPolarDisorder =
    !unsetSkillMult(skillMults.disorderMult) || Math.abs(skillMults.disorderMultFactor - 1) > 1e-9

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
          skillFactor: skillMults.directDmgMultFactor,
          panelFactor: panelDirectFactor,
          usesPanelBase: directFromPanel,
          zone: directDmgMultZone,
        },
        settlement: {
          basePercent: skillMults.settlementDmgMult,
          skillFactor: skillMults.directDmgMultFactor,
          panelFactor: panelDirectFactor,
          usesPanelBase: false,
          zone: settlementDmgMultZone,
        },
        anomalyRelease: {
          basePercent: releaseMult,
          skillFactor: skillMults.anomalyReleaseMultFactor,
          panelFactor: panelReleaseFactor,
          usesPanelBase: releaseFromPanel,
          zone: anomalyReleaseMultZone,
        },
        disorderFromPanel,
      },
    } : {}),
  }
}
