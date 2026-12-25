import { formatAttributeUnit } from './attributeCategories'
import { damageZoneRegistry } from '@shared/damageZoneRegistry.js'
/** 条目目录及伤害类型限制由共享登记生成。 */
import type { BuffDamageType, BuffStatKey, CustomBuffStatKey } from '@/types/calculator'
import { createDefaultExternalPanel } from '@/types/calculatorPanel'
import {
  ANOMALY_DAMAGE_TYPES,
  BUFF_DAMAGE_TYPE_IDS,
  anomalyTypeOfStat as anomalyTypeOfStatBase,
  isAnomalyDamageType,
} from '@/utils/buffDamageTypes'
import { BUFF_STAT_FIELDS, buffStatFieldLabel } from '@/utils/calculatorUi'

export type BuffStatZoneTier = 1 | 2 | 3

export interface BuffStatZone {
  id: string
  label: string
  tier: BuffStatZoneTier
  /** 类1/类3：单一字段（类3 追加的自定义乘区为 `custom:<key>`） */
  stat?: BuffStatKey | CustomBuffStatKey
  /** 类2：第二级类型 → 字段（5 个） */
  statsByType?: Partial<Record<BuffDamageType, BuffStatKey>>
  /** 类1：锁定的伤害类型（灰显不可改） */
  lockedTypes?: BuffDamageType[]
  /** 类2：允许的伤害类型；类1/3 缺省 = 全部 8 项 */
  allowedTypes?: BuffDamageType[]
}

/**
 * 面板字段（`PanelStats` 的键）。
 *
 * 附加伤害的来源属性直接读触发者的**局内面板** `panel[stat]`，只有这些键能取到值；
 * `局外生命值` / `局内攻击力` / `易伤` 这类纯增益乘区键不在面板上，配成来源会恒为 0。
 */
const PANEL_STAT_KEYS = new Set<string>(Object.keys(createDefaultExternalPanel()))

export function isPanelStatKey(stat: string | null | undefined): boolean {
  return Boolean(stat && PANEL_STAT_KEYS.has(stat))
}

export const BUFF_STAT_ZONES = damageZoneRegistry.options as readonly BuffStatZone[]

const ZONE_BY_ID = new Map<string, BuffStatZone>()

/** stat → { zone, type }（类2 的 5 个子类字段都能反查） */
const ZONE_BY_STAT = new Map<string, { zone: BuffStatZone; type?: BuffDamageType }>()

function indexZone(zone: BuffStatZone): void {
  ZONE_BY_ID.set(zone.id, zone)
  if (zone.stat) ZONE_BY_STAT.set(zone.stat, { zone })
  for (const [type, stat] of Object.entries(zone.statsByType ?? {})) {
    if (stat) ZONE_BY_STAT.set(stat, { zone, type: type as BuffDamageType })
  }
}

for (const zone of BUFF_STAT_ZONES) indexZone(zone)

export function findBuffStatZoneById(id: string | null | undefined): BuffStatZone | null {
  if (!id) return null
  return ZONE_BY_ID.get(id) ?? null
}

export function buffStatZoneOf(stat: string | null | undefined): BuffStatZone | null {
  if (!stat) return null
  return ZONE_BY_STAT.get(stat)?.zone ?? null
}

/** 「属性」展示名：内置字段 → 字段 label；自定义键 → 注册表 zone label；再回落键名 */
export function buffStatLabelOf(stat: string | null | undefined): string {
  if (!stat) return ''
  const field = BUFF_STAT_FIELDS.find((item) => item.key === stat)
  if (field) return field.label
  const zone = buffStatZoneOf(stat)
  if (zone) return zone.label
  return stat.startsWith('custom:') ? stat.slice('custom:'.length) : String(stat)
}

/**
 * 展示用属性名（含单位）：内置字段 → `字段 label + 单位`；自定义乘区 → 登记名 + `%` / `（数值）`。
 *
 * 计算器侧「角色增益详细 / 增益来源明细 / 额外 Buff 摘要」以前只查 `BUFF_STAT_FIELDS`，
 * 自定义乘区键（如 `custom:emberMarkRatio`）会原样露出内部键名；统一走这里。
 */
export function buffStatDisplayLabel(stat: string | null | undefined): string {
  if (!stat) return ''
  const field = BUFF_STAT_FIELDS.find((item) => item.key === stat)
  if (field) return buffStatFieldLabel(field)
  const label = buffStatLabelOf(stat)
  return formatAttributeUnit(label, buffStatUnitOf(stat))
}

/** 「属性」单位：内置字段取其 unit；自定义键回落 `percent`（界面显示 `%`） */
export function buffStatUnitOf(
  stat: string | null | undefined,
): 'percent' | 'flat' | 'factor' {
  const field = BUFF_STAT_FIELDS.find((item) => item.key === stat)
  return field?.unit ?? 'percent'
}

/** 类2：stat 对应的第二级类型；类1/类3 返回 null */
export function anomalyTypeOfStat(
  stat: BuffStatKey | CustomBuffStatKey | null | undefined,
): BuffDamageType | null {
  return anomalyTypeOfStatBase(stat)
}

export function isAnomalySubtypeStat(
  stat: BuffStatKey | CustomBuffStatKey | null | undefined,
): boolean {
  return Boolean(stat && anomalyTypeOfStat(stat))
}

/** 类2 的 5 个 stat（按类型顺序）；类1/3 返回空数组 */
export function anomalyStatsOfZone(zone: BuffStatZone): BuffStatKey[] {
  if (!zone.statsByType) return []
  return ANOMALY_DAMAGE_TYPES.map((type) => zone.statsByType?.[type]).filter(
    (stat): stat is BuffStatKey => Boolean(stat),
  )
}

/** 该类允许选择的第二级类型 */
export function allowedDamageTypesOf(zone: BuffStatZone): BuffDamageType[] {
  if (zone.lockedTypes) return [...zone.lockedTypes]
  if (zone.allowedTypes) return [...zone.allowedTypes]
  return [...BUFF_DAMAGE_TYPE_IDS]
}

/** 类1 锁死；类2/3 可勾 */
export function isZoneTypeLocked(zone: BuffStatZone): boolean {
  return Boolean(zone.lockedTypes?.length)
}

/** 某类型在类2 里对应的字段；类1/3 返回 zone.stat */
export function statForZoneType(
  zone: BuffStatZone,
  type: BuffDamageType | null | undefined,
): BuffStatKey | CustomBuffStatKey | undefined {
  if (zone.statsByType) {
    if (!type) return undefined
    return zone.statsByType[type]
  }
  return zone.stat
}

export interface ZoneStatRow {
  type?: BuffDamageType
  stat: BuffStatKey | CustomBuffStatKey
}

/**
 * 一行 → 数据层 N 条。
 *
 * - 类2：按勾选类型各一条；空选择 = 全部 5 条。
 * - 类1/类3：永远一条（类型只进 conditions，不改字段）。
 */
export function statRowsForZone(
  zone: BuffStatZone,
  selectedTypes: readonly BuffDamageType[] | null | undefined,
): ZoneStatRow[] {
  if (!zone.statsByType) {
    return zone.stat ? [{ stat: zone.stat }] : []
  }
  const allowed = allowedDamageTypesOf(zone)
  const picked = (selectedTypes ?? []).filter((type) => allowed.includes(type))
  const types = picked.length ? picked : allowed
  const out: ZoneStatRow[] = []
  for (const type of types) {
    const stat = zone.statsByType?.[type]
    if (stat) out.push({ type, stat })
  }
  return out
}

/** 类2 按 stat 集合反推类型集（保持界面顺序） */
export function zoneTypesOfStats(
  zone: BuffStatZone,
  stats: readonly (BuffStatKey | CustomBuffStatKey)[],
): BuffDamageType[] {
  if (!zone.statsByType) return []
  const statSet = new Set(stats)
  return ANOMALY_DAMAGE_TYPES.filter((type) => {
    const stat = zone.statsByType?.[type]
    return stat ? statSet.has(stat) : false
  })
}

/** 类2 是否覆盖全部 5 项 */
export function zoneHasAllAnomalyTypes(
  zone: BuffStatZone,
  stats: readonly (BuffStatKey | CustomBuffStatKey)[],
): boolean {
  if (!zone.statsByType) return false
  const selected = zoneTypesOfStats(zone, stats)
  return selected.length === ANOMALY_DAMAGE_TYPES.length
}

/** 类2 的“族”标识（用于老数据启发式聚合 / 合并校验） */
export function zoneFamilyKey(zone: BuffStatZone): string {
  return zone.statsByType ? `family:${zone.id}` : `stat:${zone.stat ?? zone.id}`
}

/** 判断一个类型是否允许在该 zone 选（类1 锁定 / 类2 只许异常） */
export function zoneAllowsType(zone: BuffStatZone, type: BuffDamageType): boolean {
  return allowedDamageTypesOf(zone).includes(type)
}

/** 兼容旧调用：异常类 5 项判断 */
export { isAnomalyDamageType }
