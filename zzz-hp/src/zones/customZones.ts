import { parseSourceKeySlotIndex, type PanelBuffBreakdown } from '@/utils/panelBuffCalc'
import { damageZoneRegistry } from '@shared/damageZoneRegistry.js'

export type ZoneProviderMode = 'owner' | 'team' | 'all'
export type ZoneInputs = Partial<Record<ZoneProviderMode, Record<string, number>>>
export interface ScaledPercentZoneInputs {
  basePercent: number
  scalingPercent: number
  unboundedFactor: number
}
export interface ZoneFactor {
  key: string
  label: string
  value: number
  order: number
  percentInput?: number
  scaledPercentInputs?: ScaledPercentZoneInputs
}

type Registry = typeof damageZoneRegistry
function productStats(registry: Registry) {
  const keys = new Set(registry.products.flatMap(node =>
    Object.values(node.inputs).flatMap(ref => ref.kind === 'stat' ? [ref.key] : []),
  ))
  return [...keys].map(key => registry.stats[key]!)
}
const registeredInputs = productStats(damageZoneRegistry)

/** 按登记键取同一事件的条目。短键只用于读取存储字典。 */
export function buildZoneInputs(
  breakdown: PanelBuffBreakdown,
  ownerSlot: number,
  registry = damageZoneRegistry,
): ZoneInputs {
  const all: Record<string, number> = {}
  const owner: Record<string, number> = {}
  const team: Record<string, number> = {}
  const fields = registry === damageZoneRegistry ? registeredInputs : productStats(registry)
  const sources = zoneSchemeNeedsProviderTracking(registry)
    ? breakdown.zoneSources ?? breakdown.sources : []
  for (const field of fields) {
    const { key, storageKey } = field
    const stat = key as Exclude<keyof PanelBuffBreakdown['totalMods'], 'custom'>
    const value = storageKey
      ? breakdown.combatMods.custom[storageKey]
      : breakdown.combatMods[key as keyof typeof breakdown.combatMods] ?? breakdown.totalMods[stat]
    if (typeof value === 'number') all[key] = value
    for (const source of sources) {
      const slot = source.sourceOptions?.sourceSlotIndex ?? parseSourceKeySlotIndex(source.key)
      if (slot == null) continue
      const amount = storageKey ? source.mods.custom?.[storageKey] : source.mods[stat]
      if (amount == null || !Number.isFinite(amount)) continue
      for (const bucket of slot === ownerSlot ? [team, owner] : [team]) {
        bucket[key] = field.merge === 'max'
          ? Math.max(bucket[key] ?? field.defaultValue, amount)
          : (bucket[key] ?? 0) + amount
      }
    }
  }
  return { all, team, owner }
}

export function zoneSchemeNeedsProviderTracking(registry = damageZoneRegistry) {
  return registry.products.some((n) => n.providers !== 'all')
}

/** 同一来源过滤后的数值只在这里折算。依赖节点的输出可被多个下游复用。 */
export function evaluateZoneProducts(
  type: string,
  aggregate: Record<string, number> = {},
  byProvider?: ZoneInputs | null,
  registry = damageZoneRegistry,
): ZoneFactor[] {
  const products = registry.formulas[type]?.products
  if (!products) throw new Error('未知伤害公式 ' + type)
  const values = new Map<string, ZoneFactor>()
  function evaluate(key: string): ZoneFactor {
    const previous = values.get(key)
    if (previous) return previous
    const n = registry.nodes[key]!
    const mods = byProvider?.[n.providers] ?? (n.providers === 'all' ? aggregate : {})
    let basePercent = 0
    let scalingPercent = 0
    for (const [name, ref] of Object.entries(n.inputs) as [string, { kind: string; key: string }][]) {
      const field = registry.stats[ref.key]!
      const v =
        ref.kind === 'node'
          ? evaluate(ref.key).value
          : (mods[ref.key] ?? mods[field.storageKey ?? ref.key] ?? field.defaultValue)
      if (name.startsWith('scale')) scalingPercent += v
      else basePercent += v
    }
    const unboundedFactor = 1 + (basePercent / 100) * (1 + scalingPercent / 100)
    const factor: ZoneFactor = {
      key,
      label: n.label,
      order: n.order,
      value: Math.max(n.floor ?? -Infinity, Math.min(n.cap ?? Infinity, unboundedFactor)),
      ...(n.algorithm === 'scaledPercentSum'
        ? { scaledPercentInputs: { basePercent, scalingPercent, unboundedFactor } }
        : { percentInput: basePercent }),
    }
    values.set(key, factor)
    return factor
  }
  return products.map((item: { key: string }) => evaluate(item.key))
}
