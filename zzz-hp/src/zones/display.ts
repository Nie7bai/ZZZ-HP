import { formatCalcDecimal, formatZoneDecimal } from '@/utils/calcNumberFormat'
import { ZONE_DEFINITION_BY_KEY, ZONE_DEFINITIONS } from './catalog'
import type { ZoneResult } from './types'

/**
 * 带乘区结果的展示对象（即 `DamageCalcResult` 里可选附加的 `zones`）。
 * 只读取，不参与计算。
 */
export interface ZoneLabelSource {
  zones?: Record<string, ZoneResult> | undefined
}

/**
 * 乘区展示名：
 * 1. 优先取 `result.zones[key].label` —— 帷幕易伤等动态名称已在结果构建时覆盖；
 * 2. 其次取调用方给的 fallback（兼容没有 `zones` 的旧对象 / 局部结构）；
 * 3. 最后退回乘区注册表的默认名，避免展示层再硬编码一份名称。
 */
export function zoneLabel(
  result: ZoneLabelSource | null | undefined,
  key: string,
  fallback?: string,
): string {
  const label = result?.zones?.[key]?.label
  if (label) return label
  if (fallback) return fallback
  return ZONE_DEFINITION_BY_KEY.get(key)?.label ?? key
}

/**
 * 乘区展示顺序：按注册表 `order` 升序。
 * 只排序、不增删；记录形状先 `Object.values(result.zones)` 再传入。
 */
export function sortZonesByCatalog<T extends { order: number }>(zones: readonly T[]): T[] {
  return [...zones].sort((a, b) => a.order - b.order)
}

/** 烬痕区的方案键（挽昼核心被动提供的独立乘区） */
export const EMBER_MARK_ZONE_KEY = 'custom:emberMark'
/** 烬痕区的唯一提供者：队伍里有她时该乘区才有意义 */
export const EMBER_MARK_ZONE_AGENT_ID = 'sunbringer'

/** 独立乘区在展示里的顺序：其余保持登记顺序，烬痕固定最后（与计算过程格子同口径） */
export function orderCustomZonesForDisplay(zones: readonly ZoneResult[]): ZoneResult[] {
  const others = zones.filter((zone) => zone.key !== EMBER_MARK_ZONE_KEY)
  const ember = zones.find((zone) => zone.key === EMBER_MARK_ZONE_KEY)
  return ember ? [...others, ember] : [...others]
}

/** 已进入本次结算的独立乘区，按配置顺序展示各自的倍率。 */
export function customZoneResults(result: ZoneLabelSource | null | undefined): ZoneResult[] {
  return sortZonesByCatalog(Object.values(result?.zones ?? {}).filter((zone) => zone.group === 'custom'))
}

/** 同名项按输入属性区分，避免用登记来源命名。 */
export function customZoneLabel(zone: { label: string }): string {
  return zone.label === '最终伤害区' ? '最终伤害区（最终伤害比例）' : zone.label
}

export function formatCustomZoneFormula(zone: ZoneResult | undefined): string | undefined {
  if (zone?.percentInput != null) {
    const raw = zone.unboundedFactor ?? zone.value
    const formula = '1 + (' + formatCalcDecimal(zone.percentInput) + '%) = ' + formatCalcDecimal(raw)
    return zone.value === raw ? formula : formula + '，限幅后 ' + formatCalcDecimal(zone.value)
  }
  const inputs = zone?.scaledPercentInputs
  if (!zone || !inputs) return undefined
  const { basePercent, scalingPercent, unboundedFactor } = inputs
  const formula = `1 + ${formatCalcDecimal(basePercent)}% × (1 + ${formatCalcDecimal(scalingPercent)}%) = ${formatCalcDecimal(unboundedFactor)}`
  return zone.value === unboundedFactor ? formula : `${formula}，限幅后 ${formatCalcDecimal(zone.value)}`
}

/** 阶段展示行（用户端只读「完整计算链路」） */
export interface PipelineStageDisplayRow {
  id: string
  kind: 'source' | 'multiplier' | 'combine' | 'final'
  label: string
  /** 已格式化的值：伤害类取整，乘数保留小数 */
  valueText: string
  /** 追加说明（如紊乱失衡易伤下限）：有值时在值后面单独显示 */
  note?: string
}

const DAMAGE_VALUE_STAGES = new Set(['base', 'selfAtk', 'final'])

function formatStageValue(value: number, isDamage: boolean): string {
  if (!Number.isFinite(value)) return '—'
  if (isDamage) return Math.round(value).toLocaleString('en-US')
  return formatZoneDecimal(value)
}

/**
 * 把 `result.pipeline.stages` 转成用户端展示行（只读）。
 * 保留原来的阶段顺序，并为本次结算使用的独立乘区各显示一项。
 */
export function buildPipelineStageRows(
  result: Pick<import('@/utils/damageCalc').DamageCalcResult, 'pipeline' | 'zones'> | null | undefined,
): PipelineStageDisplayRow[] {
  const stages = result?.pipeline?.stages ?? []
  const staggerFloor = result?.pipeline?.staggerFloor
  const staggerBase = result?.pipeline?.staggerBase
  const staggerFloorProviders = result?.pipeline?.staggerFloorProviders ?? []
  const rows: PipelineStageDisplayRow[] = stages.map((stage) => {
    const isDamage = DAMAGE_VALUE_STAGES.has(stage.id)
    // 紊乱失衡易伤下限：链路里直接把「原值 → 抬后」和取 max 的依据写出来
    if (stage.id === 'stagger' && staggerFloor != null && Number.isFinite(staggerFloor)) {
      const base = Number.isFinite(staggerBase) ? Number(staggerBase) : stage.value
      return {
        id: stage.id,
        kind: stage.kind,
        label: stage.label,
        valueText: `${formatStageValue(base, isDamage)} → ${formatStageValue(stage.value, isDamage)}`,
        note: `紊乱失衡易伤下限 ${formatStageValue(staggerFloor, false)}（${[
          ...staggerFloorProviders,
          '取 max',
        ].join('，')}）`,
      }
    }
    return {
      id: stage.id,
      kind: stage.kind,
      label: stage.label,
      valueText: formatStageValue(stage.value, isDamage),
    }
  })
  const customRows = customZoneResults(result).map((zone) => ({
    id: zone.key,
    kind: 'multiplier' as const,
    label: customZoneLabel(zone),
    valueText: formatCustomZoneFormula(zone) ?? formatStageValue(zone.value, false),
  }))
  // 阶段行与乘区行同 id 时：保留乘区行（带公式）
  const customIds = new Set(customRows.map((row) => row.id))
  const rowsWithoutDup = rows.filter((row) => !customIds.has(row.id))
  const resultIndex = rowsWithoutDup.findIndex((row) => row.kind === 'final')
  rowsWithoutDup.splice(resultIndex === -1 ? rowsWithoutDup.length : resultIndex, 0, ...customRows)
  return rowsWithoutDup
}
