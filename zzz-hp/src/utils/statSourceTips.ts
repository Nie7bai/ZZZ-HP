import type { BuffStatKey, BuffStatModifiers } from '@/types/calculator'
import type { PanelStats } from '@/types/calculatorPanel'
import type { BuffModSource } from '@/utils/panelBuffCalc'
import { BUFF_STAT_FIELDS, buffStatFieldLabel } from '@/utils/calculatorUi'
import { buffStatLabelOf } from '@/utils/buffStatZones'
import { CALC_NUMBER_PRECISION, roundCalc } from '@/utils/calcNumberFormat'

export interface StatSourceGroup {
  label: string
  items: string[]
  /** 加减过程组占满整行展示 */
  fullWidth?: boolean
}

function formatSigned(value: number) {
  if (value > 0) return `+${value}`
  return String(value)
}

function formatProcessNumber(value: number, precision = CALC_NUMBER_PRECISION) {
  if (!Number.isFinite(value)) return String(value)
  if (Number.isInteger(value)) return String(value)
  return roundCalc(value, precision).toFixed(precision)
}

function fieldLabel(key: BuffStatKey) {
  const field = BUFF_STAT_FIELDS.find((item) => item.key === key)
  return field ? buffStatFieldLabel(field) : buffStatLabelOf(key)
}

function valueUnitSuffix(key: BuffStatKey) {
  const field = BUFF_STAT_FIELDS.find((item) => item.key === key)
  if (!field) return ''
  if (key === 'anomalyDuration') return 's'
  return field.unit === 'percent' ? '%' : ''
}

function collectItemsFromMods(mods: BuffStatModifiers, keys: BuffStatKey[]) {
  const items: string[] = []
  for (const key of keys) {
    const value = mods[key]
    if (!value) continue
    items.push(`${fieldLabel(key)} ${formatSigned(value)}`)
  }
  return items
}

function resolveExternalKey(
  key: BuffStatKey,
  externalPanel: PanelStats,
  externalKeyMap?: Partial<Record<BuffStatKey, keyof PanelStats | null>>,
): keyof PanelStats | null {
  if (externalKeyMap && key in externalKeyMap) {
    return externalKeyMap[key] ?? null
  }
  return (key as keyof PanelStats) in externalPanel ? (key as keyof PanelStats) : null
}

/** 生成「局外 + 各来源 ± 贡献 = 合计」的加减过程 */
export function buildAdditiveProcessItems(options: {
  key: BuffStatKey
  externalPanel: PanelStats
  sources: BuffModSource[]
  externalKeyMap?: Partial<Record<BuffStatKey, keyof PanelStats | null>>
  /** 传入则用于等式右侧，否则用局外 + 各来源加总 */
  finalValue?: number
}): string[] {
  const mapped = resolveExternalKey(options.key, options.externalPanel, options.externalKeyMap)
  if (mapped == null) return []

  const unit = valueUnitSuffix(options.key)
  const base = options.externalPanel[mapped]
  if (base == null) return ['局外基数未知']
  const steps: string[] = []
  const terms: string[] = []

  steps.push(`局外基数 ${formatProcessNumber(base)}${unit}`)
  terms.push(formatProcessNumber(base))

  for (const source of options.sources) {
    const value = source.mods[options.key]
    if (!value) continue
    steps.push(`${source.label} ${formatSigned(value)}${unit}`)
    terms.push(formatSigned(value))
  }

  if (terms.length <= 1) return []

  const total =
    options.finalValue ??
    base + options.sources.reduce((sum, source) => sum + (source.mods[options.key] ?? 0), 0)

  steps.push(`${terms.join(' ')} = ${formatProcessNumber(total)}${unit}`)
  return steps
}

/** 局内攻击力：局外 × (1 + 局内攻击%) + 固定攻击 */
export function buildAtkPanelProcessItems(options: {
  externalAtk: number
  finalAtk: number
  sources: BuffModSource[]
}): string[] {
  let totalPercent = 0
  let totalFlat = 0
  const steps: string[] = [`局外攻击 ${formatProcessNumber(options.externalAtk)}`]

  for (const source of options.sources) {
    const pct = source.mods.inCombatAtkPercent
    const flat = source.mods.atk
    if (pct) {
      steps.push(`${source.label} 局内攻击力 ${formatSigned(pct)}%`)
      totalPercent += pct
    }
    if (flat) {
      steps.push(`${source.label} 攻击力（数值） ${formatSigned(flat)}`)
      totalFlat += flat
    }
  }

  if (!totalPercent && !totalFlat) return []

  const afterPercent = options.externalAtk * (1 + totalPercent / 100)

  if (totalPercent) {
    steps.push(
      `${formatProcessNumber(options.externalAtk)} × (1 + ${formatProcessNumber(totalPercent)}%) = ${formatProcessNumber(afterPercent)}`,
    )
  }

  if (totalFlat) {
    const baseForFlat = totalPercent ? afterPercent : options.externalAtk
    steps.push(
      `${formatProcessNumber(baseForFlat)} + ${formatProcessNumber(totalFlat)} = ${formatProcessNumber(options.finalAtk)}`,
    )
  } else if (totalPercent) {
    steps[steps.length - 1] = `${formatProcessNumber(options.externalAtk)} × (1 + ${formatProcessNumber(totalPercent)}%) = ${formatProcessNumber(options.finalAtk)}`
  }

  return steps
}

/** 局内防御力：局外 × (1 + 局内防御%) + 固定防御 */
export function buildDefPanelProcessItems(options: {
  externalDef: number
  finalDef: number
  sources: BuffModSource[]
}): string[] {
  let totalPercent = 0
  let totalFlat = 0
  const steps: string[] = [`局外防御 ${formatProcessNumber(options.externalDef)}`]

  for (const source of options.sources) {
    const pct = source.mods.inCombatDefPercent
    const flat = source.mods.def
    if (pct) {
      steps.push(`${source.label} 局内防御力 ${formatSigned(pct)}%`)
      totalPercent += pct
    }
    if (flat) {
      steps.push(`${source.label} 防御力（数值） ${formatSigned(flat)}`)
      totalFlat += flat
    }
  }

  if (!totalPercent && !totalFlat) return []

  const afterPercent = options.externalDef * (1 + totalPercent / 100)

  if (totalPercent) {
    steps.push(
      `${formatProcessNumber(options.externalDef)} × (1 + ${formatProcessNumber(totalPercent)}%) = ${formatProcessNumber(afterPercent)}`,
    )
  }

  if (totalFlat) {
    const baseForFlat = totalPercent ? afterPercent : options.externalDef
    steps.push(
      `${formatProcessNumber(baseForFlat)} + ${formatProcessNumber(totalFlat)} = ${formatProcessNumber(options.finalDef)}`,
    )
  } else if (totalPercent) {
    steps[steps.length - 1] = `${formatProcessNumber(options.externalDef)} × (1 + ${formatProcessNumber(totalPercent)}%) = ${formatProcessNumber(options.finalDef)}`
  }

  return steps
}

/** 敌方基础 + 战斗增益 的加减过程 */
export function buildEnemyCombatProcessItems(options: {
  baseLabel: string
  baseValue: number
  sources: BuffModSource[]
  buffKey?: BuffStatKey
  /** 多个 Buff 字段按顺序加算（易伤/减伤分路径） */
  buffKeys?: BuffStatKey[]
  /** 从合计中扣减的字段（减伤类，过程里显示为负） */
  subtractKeys?: BuffStatKey[]
  finalValue: number
  resultLabel?: string
}): string[] {
  const steps: string[] = []
  const terms: string[] = []
  const addKeys = options.buffKeys ?? (options.buffKey ? [options.buffKey] : [])
  const subKeys = options.subtractKeys ?? []

  steps.push(`${options.baseLabel} ${formatProcessNumber(options.baseValue)}`)
  terms.push(formatProcessNumber(options.baseValue))

  for (const key of addKeys) {
    for (const source of options.sources) {
      const value = source.mods[key]
      if (!value) continue
      steps.push(`${source.label}·${fieldLabel(key)} ${formatSigned(value)}%`)
      terms.push(`${formatSigned(value)}%`)
    }
  }
  for (const key of subKeys) {
    for (const source of options.sources) {
      const value = source.mods[key]
      if (!value) continue
      steps.push(`${source.label}·${fieldLabel(key)} ${formatSigned(-value)}%`)
      terms.push(`${formatSigned(-value)}%`)
    }
  }

  if (terms.length <= 1) return []

  const label = options.resultLabel ?? '合计'
  steps.push(`${terms.join(' ')} = ${label} ${formatProcessNumber(options.finalValue)}`)
  return steps
}

function appendAdditiveProcessGroup(
  groups: StatSourceGroup[],
  items: string[],
) {
  if (!items.length) return
  groups.push({ label: '加减过程', items, fullWidth: true })
}

/** 按指定 Buff 字段汇总：局外面板基数 + 各增益来源贡献 + 加减过程 */
export function buildStatSourceGroups(options: {
  keys: BuffStatKey[]
  externalPanel: PanelStats
  sources: BuffModSource[]
  /** 局外面板字段映射；默认与 keys 同名且存在于 PanelStats */
  externalKeyMap?: Partial<Record<BuffStatKey, keyof PanelStats | null>>
  extraGroups?: StatSourceGroup[]
  /** 传入则写入加减过程等式右侧 */
  finalValues?: Partial<Record<BuffStatKey, number>>
  /** 是否附加加减过程，默认 true */
  showAdditiveProcess?: boolean
  /** 已按来源拆分的局外值，取代汇总行。加减过程仍以完整局外面板为基数。 */
  externalSources?: BuffModSource[]
  /** 局外面板组的标题，默认「局外面板」；需要写明是谁的面板时覆盖 */
  externalLabel?: string
  /** 追加到局外面板组的额外条目（如穿透值这类不来自 Buff 字段的局外面板输入） */
  externalExtraItems?: string[]
}): StatSourceGroup[] {
  const groups: StatSourceGroup[] = []
  const externalItems: string[] = []
  const showProcess = options.showAdditiveProcess !== false

  for (const key of options.keys) {
    const mapped = resolveExternalKey(key, options.externalPanel, options.externalKeyMap)

    if (mapped == null) continue
    const value = options.externalPanel[mapped]
    if (!value) continue
    externalItems.push(`${fieldLabel(key)} ${value}`)
  }

  const extraItems = options.externalExtraItems ?? []
  if (options.externalSources) {
    for (const source of options.externalSources) {
      const items = collectItemsFromMods(source.mods, options.keys)
      if (items.length) groups.push({ label: source.label, items })
    }
  } else if (externalItems.length || extraItems.length) {
    groups.push({
      label: options.externalLabel ?? '局外面板',
      items: [...externalItems, ...extraItems],
    })
  }

  if (options.extraGroups?.length) {
    groups.push(...options.extraGroups)
  }

  for (const source of options.sources) {
    const items = collectItemsFromMods(source.mods, options.keys)
    if (!items.length) continue
    groups.push({ label: source.label, items })
  }

  if (showProcess) {
    const processItems: string[] = []
    for (const key of options.keys) {
      const keyItems = buildAdditiveProcessItems({
        key,
        externalPanel: options.externalPanel,
        sources: options.sources,
        externalKeyMap: options.externalKeyMap,
        finalValue: options.finalValues?.[key],
      })
      if (!keyItems.length) continue
      if (options.keys.length > 1) {
        processItems.push(`${fieldLabel(key)}：`)
      }
      processItems.push(...keyItems)
    }
    appendAdditiveProcessGroup(groups, processItems)
  }

  return groups
}
