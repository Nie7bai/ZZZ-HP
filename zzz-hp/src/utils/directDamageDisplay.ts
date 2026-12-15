import { skillZonesForDisplay } from '@/utils/skillCalcZones'
import type { DamageEventCritMode } from '@/types/calculator'
import type { PanelStats } from '@/types/calculatorPanel'
import type { DamageCalcResult } from '@/utils/damageCalc'
import { multFactorPercentToRatio } from '@/utils/multFactorPercent'
import { pickEventCritMultiplier, pickEventDamage } from '@/utils/damageEvent'
import { customZoneLabel, customZoneResults, orderCustomZonesForDisplay, zoneLabel } from '@/zones/display'
import type { SkillMultiplierSource } from '@/utils/skillIntrinsicMultipliers'

export interface DirectFormulaTerm {
  label: string
  value: string
  tipsKey: string
}

export interface AlignedDirectFormulaGroup {
  key: 'directDamageExpected'
  title: string
  terms: DirectFormulaTerm[]
  /** 基础链后与各倍率区相乘再加算（直伤 + 决算） */
  sumMultZones?: DirectFormulaTerm[]
  baseChainValue?: number
  result: string
}

/**
 * 锐爆区明细文案（锋御专用，与常规暴击区口径不同）。
 * B = 锐爆伤害加成%/100（无内置基础值）；r = clamp(暴击率%/100, 0, 2)。
 * B 与 r 均直接取自结算结果，保证展示与引擎计算同源，不会各算一套。
 */
export function buildSharpenCritZoneLines(
  p: DamageCalcResult,
  formatNumber: (value: number, precision?: number) => string,
): string[] {
  const B = p.sharpenCritDmgRatio
  const r = p.critRateRatio
  const lines = [
    `锐爆伤害加成 ${formatNumber(B * 100, 2)}% → B = ${formatNumber(B, 4)}`,
    `暴击率 ${formatNumber(r * 100, 2)}% → r = ${formatNumber(r, 4)}（上限 200%）`,
  ]
  if (r <= 1) {
    lines.push(
      `锐爆区 = 1 + r × B = 1 + ${formatNumber(r, 4)} × ${formatNumber(B, 4)} = ${formatNumber(p.sharpenCritZone, 4)}`,
    )
  } else {
    const overflow = r - 1
    const left = 1 + B
    const right = 1 + B * overflow
    lines.push(
      '锐爆区 = (1 + B) × [1 + B × (r − 1)]（首段必暴，溢出段再判一次）',
      `= (1 + ${formatNumber(B, 4)}) × [1 + ${formatNumber(B, 4)} × ${formatNumber(overflow, 4)}]`,
      `= ${formatNumber(left, 4)} × ${formatNumber(right, 4)} = ${formatNumber(p.sharpenCritZone, 4)}`,
    )
  }
  return lines
}

function directDamageType(result: DamageCalcResult) {
  return result.useSharpenFormula ? 'sharpen' : result.baseDamageSource === 'pierce' ? 'pierce' : 'normal'
}

export function computeDirectBaseChain(p: DamageCalcResult, critMode: DamageEventCritMode = 'expected'): number {
  if (critMode === 'expected' && p.directChainBase != null) return p.directChainBase
  const critMultiplier = pickEventCritMultiplier(p, directDamageType(p), critMode)
  const pathMultiplier = p.useSharpenFormula ? p.sharpenDmgMultiplier : p.pierceDmgMultiplier
  const customMultiplier = customZoneResults(p).reduce((product, zone) => product * zone.value, 1)
  return (
    p.generalMultiplier *
    Math.max(0, p.directVulnerableMultiplier) *
    critMultiplier *
    Math.max(0, p.specialMultiplier) *
    Math.max(0, p.imbueDmgMultiplier) *
    Math.max(0, pathMultiplier) *
    Math.max(0, p.finalDmgMultiplier) *
    customMultiplier
  )
}

export function buildDirectBaseChainFactorLabels(p: DamageCalcResult): string[] {
  const parts = [
    String(p.generalMultiplier),
    String(p.directVulnerableMultiplier),
    String(p.critMultiplier),
    String(p.specialMultiplier),
    String(p.imbueDmgMultiplier),
  ]
  if (p.useSharpenFormula) {
    parts.push(String(p.sharpenDmgMultiplier))
  } else if (p.baseDamageSource === 'pierce') {
    parts.push(String(p.pierceDmgMultiplier))
  }
  parts.push(String(p.finalDmgMultiplier))
  // 自定义乘区排在最后、烬痕最后一道（与计算过程格子行序一致）
  parts.push(...orderCustomZonesForDisplay(customZoneResults(p)).map((zone) => String(zone.value)))
  return parts
}

export function buildAlignedDirectFormulaGroup(
  p: DamageCalcResult,
  formatFormulaNumber: (value: number, precision?: number) => string,
  formatNumber: (value: number) => string,
  resultValue?: string,
  critMode: DamageEventCritMode = 'expected',
): AlignedDirectFormulaGroup {
  p = skillZonesForDisplay(p)
  const baseTerms: DirectFormulaTerm[] = [
    {
      label: zoneLabel(p, 'generalMultiplier', '通用乘区'),
      value: formatFormulaNumber(p.generalMultiplier, 2),
      tipsKey: 'generalMultiplier',
    },
    {
      label: zoneLabel(p, 'vulnerableMultiplier', '易伤区'),
      value: formatFormulaNumber(p.directVulnerableMultiplier),
      tipsKey: 'directVulnerableMultiplier',
    },
    {
      label: p.useSharpenFormula
        ? zoneLabel(p, 'sharpenCritZone', '锐爆区')
        : zoneLabel(p, 'critMultiplier', '暴击区'),
      value: formatFormulaNumber(pickEventCritMultiplier(p, directDamageType(p), critMode)),
      tipsKey: 'critMultiplier',
    },
    {
      label: zoneLabel(p, 'specialMultiplier', '特殊乘区'),
      value: formatFormulaNumber(p.specialMultiplier),
      tipsKey: 'specialMultiplier',
    },
    {
      label: zoneLabel(p, 'imbueDmgMultiplier', '浸染增伤区'),
      value: formatFormulaNumber(p.imbueDmgMultiplier),
      tipsKey: 'imbueDmgMultiplier',
    },
  ]
  if (p.useSharpenFormula) {
    baseTerms.push({
      label: zoneLabel(p, 'sharpenDmgMultiplier', '锐化伤害提升区'),
      value: formatFormulaNumber(p.sharpenDmgMultiplier),
      tipsKey: 'sharpenDmgMultiplier',
    })
  } else if (p.baseDamageSource === 'pierce') {
    baseTerms.push({
      label: zoneLabel(p, 'pierceDmgMultiplier', '贯穿增伤区'),
      value: formatFormulaNumber(p.pierceDmgMultiplier),
      tipsKey: 'pierceDmgMultiplier',
    })
  }
  baseTerms.push({
    label: zoneLabel(p, 'finalDmgMultiplier', '最终伤害区'),
    value: formatFormulaNumber(p.finalDmgMultiplier),
    tipsKey: 'finalDmgMultiplier',
  })

  baseTerms.push(...customZoneResults(p).map((zone) => ({
    label: customZoneLabel(zone),
    value: formatFormulaNumber(zone.value),
    tipsKey: zone.key,
  })))

  const directZone: DirectFormulaTerm = {
    label: zoneLabel(p, 'directDmgMultZone', '直伤倍率区'),
    value: formatFormulaNumber(p.directDmgMultZone),
    tipsKey: 'directDmgMultZone',
  }
  const settlementZone: DirectFormulaTerm | null =
    p.settlementDmgMultZone > 0
      ? {
          label: zoneLabel(p, 'settlementDmgMultZone', '决算倍率区'),
          value: formatFormulaNumber(p.settlementDmgMultZone),
          tipsKey: 'settlementDmgMultZone',
        }
      : null

  if (!settlementZone) {
    return {
      key: 'directDamageExpected',
      title: '公式',
      terms: [...baseTerms, directZone],
      result: resultValue ?? formatNumber(pickEventDamage(p, directDamageType(p), critMode)),
    }
  }

  return {
    key: 'directDamageExpected',
    title: '公式',
    terms: baseTerms,
    sumMultZones: [directZone, settlementZone],
    baseChainValue: computeDirectBaseChain(p, critMode),
    result: resultValue ?? formatNumber(pickEventDamage(p, directDamageType(p), critMode)),
  }
}

function readPanelFactor(value: number | undefined | null): number {
  return multFactorPercentToRatio(value) || 1
}

/** 展示正式求值采用的基础和修正，保留小倍率的舍入边界。 */
export function formatEvaluatedSkillMultiplier(
  label: string,
  source: SkillMultiplierSource,
  zone: number,
): string {
  const relation = source.zone === zone ? '=' : '≈'
  return `${label} max(0, ${source.basePercent}%) × 招式修正 ${source.skillFactor} × 面板修正 ${source.panelFactor} ${relation} ${zone}`
}

export function formatDirectDmgMultZoneFormula(
  panel: PanelStats,
  zone: number,
  source?: SkillMultiplierSource,
): string {
  if (source) return formatEvaluatedSkillMultiplier('直伤倍率区', source, zone)
  return `直伤倍率区 max(0, ${panel.directDmgMult}%) × 直伤倍率修正 ${readPanelFactor(panel.directDmgMultFactor)} = ${zone}`
}

export function formatSettlementDmgMultZoneFormula(
  panel: PanelStats,
  zone: number,
  source?: SkillMultiplierSource,
): string {
  if (source) return formatEvaluatedSkillMultiplier('决算倍率区', source, zone)
  return `决算倍率区 max(0, ${panel.settlementDmgMult}%) × 直伤倍率修正 ${readPanelFactor(panel.directDmgMultFactor)} = ${zone}`
}

export function buildDirectDamageExpectedProcessItems(
  p: DamageCalcResult,
  formatFormulaNumber: (value: number, precision?: number) => string,
  formatNumber: (value: number) => string,
): string[] {
  p = skillZonesForDisplay(p)
  const split = p.directSplit
  if (split) {
    return formatSplitProcess(p, split, computeDirectBaseChain(p), formatFormulaNumber, formatNumber)
  }

  const factors = buildDirectBaseChainFactorLabels(p).map((item) => formatFormulaNumber(Number(item)))
  factors.push(formatFormulaNumber(p.directDmgMultZone))
  return [`${factors.join(' × ')} ≈ ${formatNumber(p.directDamageExpected)}`]
}

export function formatSplitProcess(
  p: DamageCalcResult,
  split: NonNullable<DamageCalcResult['directSplit']>,
  base: number,
  decimal: (value: number) => string,
  integer?: (value: number) => string,
): string[] {
  const { direct, settlement, expected } = split
  const total = decimal(expected)
  const rounded = integer?.(p.directDamageExpected)
  return [
    '基础链 ' + decimal(base),
    decimal(base) + ' × ' + decimal(p.directDmgMultZone) + ' ≈ ' + decimal(direct),
    decimal(base) + ' × ' + decimal(p.settlementDmgMultZone) + ' ≈ ' + decimal(settlement),
    decimal(direct) + ' + ' + decimal(settlement) + ' ≈ ' + total +
      (rounded && rounded !== total ? ' → 取整 ' + rounded : ''),
  ]
}
