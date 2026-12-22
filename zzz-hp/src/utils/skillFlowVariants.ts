import { convertPanelSource } from '@shared/convertSource.js'
import {
  invalidFlowOption, isLegacyGroupPreparation, ordinaryFlowSlots, normalizeSlotSkillReferences,
  normalizeFlowVariantArchive as readArchive, normalizeLegacyFlowSlots as readLegacySlots,
} from '@shared/skillFlowArchive.js'
import type {
  SchemeFlowStorage,
  SchemeSlot,
  SkillFlowVariant,
  SkillFlowVariantArchive,
} from '@/types/damageCalcHistory'

export type EditableSkillFlowVariant = Extract<SkillFlowVariant, { kind: 'editable' }>
export type IsolatedSkillFlowVariant = Extract<SkillFlowVariant, { kind: 'isolated' }>

const record = (value: unknown): value is Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value)

export const normalizeFlowVariantArchive = readArchive as (value: unknown) => SkillFlowVariantArchive
export const normalizeLegacyFlowSlots = readLegacySlots as (slots: unknown) => SkillFlowVariantArchive

/** 恢复与迁移共用。仅缺省时继承，显式清空的流程属于草稿。 */
export function inheritMissingDraftFlows<T extends SchemeFlowStorage>(draft: T, scheme?: SchemeFlowStorage | null): T {
  if (!scheme || draft.slots !== undefined || draft.flowVariants !== undefined) return draft
  if (scheme.flowVariants !== undefined) return { ...draft, flowVariants: scheme.flowVariants }
  if (scheme.slots !== undefined) return { ...draft, slots: scheme.slots }
  return draft
}

/** 旧单流程先保留原文再进入旧字段清洗；健康旧格式不改写。 */
export function isolateInvalidLegacyFlowOptions<T extends SchemeFlowStorage>(value: T): T {
  if (value.flowVariants !== undefined || !invalidFlowOption(value.slots)) return value
  const { slots, ...rest } = value
  return { ...rest, flowVariants: normalizeLegacyFlowSlots(slots) } as T
}

/** 同版本旧库的只读投影。只识别流程边界，不清洗正文或回写 IndexedDB。 */
export function inspectStoredFlows<T extends SchemeFlowStorage>(value: T): T {
  if (value.flowVariants === undefined) return isolateInvalidLegacyFlowOptions(value)
  const { slots: _legacy, ...rest } = value
  return { ...rest, flowVariants: normalizeFlowVariantArchive(value.flowVariants) } as T
}

export function isEditableFlow(variant: SkillFlowVariant): variant is EditableSkillFlowVariant {
  return variant.kind === 'editable'
}

export function activeFlowVariant(archive: SkillFlowVariantArchive): EditableSkillFlowVariant | undefined {
  return archive.variants.find((row): row is EditableSkillFlowVariant => isEditableFlow(row) && row.id === archive.activeId)
}

export function activeSchemeSlots(value: SchemeFlowStorage): SchemeSlot[] | undefined {
  const inspected = inspectStoredFlows(value)
  return ordinaryFlowSlots(inspected.flowVariants !== undefined
    ? activeFlowVariant(inspected.flowVariants)?.slots ?? [] : inspected.slots)
}

/** 列表摘要只数当前套，依赖收集则遍历所有健康套。 */
export function allEditableSchemeSlots(value: SchemeFlowStorage | null | undefined): SchemeSlot[] {
  if (!value) return []
  const inspected = inspectStoredFlows(value)
  const slots = inspected.flowVariants !== undefined
    ? inspected.flowVariants.variants.filter(isEditableFlow).flatMap(row => row.slots)
    : inspected.slots ?? []
  return normalizeSlotSkillReferences(ordinaryFlowSlots(slots)) as SchemeSlot[]
}

// 只清理旧方案中的转模指定值，保留同名自定义数据、面板、层数、启停和隔离原文。
function cleanStoredConversionFields(rest: Record<string, unknown>) {
  delete rest.convertSlotPanels
  function selection(value: unknown) {
    if (!record(value)) return value
    const { convertInputs: _discard, ...state } = value
    return state
  }
  const multi = rest.multiSlotBuffSelection
  if (record(multi)) {
    const cleaned = { ...multi }
    if (multi.team) cleaned.team = selection(multi.team)
    if (record(multi.bySlot)) {
      cleaned.bySlot = Object.fromEntries(Object.entries(multi.bySlot).map(([id, state]) => [id, selection(state)]))
    }
    rest.multiSlotBuffSelection = cleaned
  }
  const panel = rest.panelState
  if (record(panel) && Array.isArray(panel.extraGains)) {
    const extraGains = panel.extraGains.map(card => {
      if (!record(card) || !Array.isArray(card.effects)) return card
      const effects = card.effects.map(effect => {
        if (!record(effect) || !record(effect.convert)) return effect
        const { defaultBase: _discard, ...convert } = effect.convert
        if (convert.panelSource === 'manual') convert.panelSource = convertPanelSource('manual', convert.from, String(effect.note ?? ''))
        return { ...effect, convert }
      })
      return { ...card, effects }
    })
    rest.panelState = { ...panel, extraGains }
  }
}

// 校验后再移除退役的覆盖和表示自动/继承的空元素。
function normalizeRow<T extends { elementOverride?: unknown; buffOverrides?: unknown }>(item: T): T {
  const copy = { ...item }
  if (item.elementOverride == null) delete copy.elementOverride
  if (record(item.buffOverrides) && Object.hasOwn(item.buffOverrides, 'convertInputsByEffectId')) {
    const { convertInputsByEffectId: _discard, ...override } = item.buffOverrides
    copy.buffOverrides = Object.keys(override).length ? override : null
  }
  return copy
}

/** 草稿、方案和方案包共用。先隔离，再标准化可编辑数据，最后才允许改写招式引用。 */
export function normalizeStoredFlows<T extends SchemeFlowStorage>(
  value: T,
  references?: 'beforeFormulaCheck' | { skillIdMap: Record<string, string>; groupIdMap: Record<string, string> },
): T {
  const { slots, flowVariants, ...rest } = inspectStoredFlows(value)
  cleanStoredConversionFields(rest)
  function normalizeSlots(input: SchemeSlot[]) {
    // 初次解码仍须保留原始引用，公式校验后才可将正常流程的编号写实。
    const normalized = input.map(slot => ({
      ...slot,
      flow: (slot.flow ?? []).map(normalizeRow),
    }))
    return references === 'beforeFormulaCheck' ? normalized : normalizeSlotSkillReferences(normalized, references)
  }
  if (flowVariants === undefined) {
    // 缺失的草稿流程需从命名方案恢复，不能写成显式空流程。
    return (slots == null ? rest : { ...rest, slots: normalizeSlots(slots) }) as T
  }
  const variants = flowVariants.variants.map(row => isEditableFlow(row) ? { ...row, slots: normalizeSlots(row.slots) } : row)
  return { ...rest, flowVariants: { ...flowVariants, variants } } as T
}

export function flowVariantRecoveryFile(variant: IsolatedSkillFlowVariant, source?: string): string {
  let raw: unknown = variant.rawJson
  try {
    raw = JSON.parse(variant.rawJson)
  } catch {
    // 即使隔离信封里的原文不是 JSON，也把原始字符留给用户追溯。
  }
  return JSON.stringify({
    type: 'zzz-hp-skill-flow-recovery',
    version: 1,
    source: source || '方案或草稿来源未知',
    id: variant.id,
    name: variant.name,
    reason: variant.reason,
    raw,
    ...(JSON.stringify(raw) !== variant.rawJson ? { rawJson: variant.rawJson } : {}),
  }, null, 2)
}

export function uniqueFlowName(variants: SkillFlowVariant[], base: string): string {
  const names = new Set(variants.map(row => row.name))
  if (!names.has(base)) return base
  let n = 2
  while (names.has(`${base} (${n})`)) n++
  return `${base} (${n})`
}

export function duplicateFlowSlots(slots: SchemeSlot[]): SchemeSlot[] {
  return JSON.parse(JSON.stringify(slots)) as SchemeSlot[]
}

// 各套共享可编辑准备项。退役项保留在原套 slots[].prepared，不进入编辑列表。
export type SharedPreparation = SchemeSlot['prepared'][]

export function splitSharedPreparation(
  archive: SkillFlowVariantArchive,
): {
  archive: SkillFlowVariantArchive
  prepared: SharedPreparation
} {
  const prepared: SharedPreparation = [[], [], []]
  const inspected = normalizeFlowVariantArchive(archive)
  const normalized = inspected.variants.map(row => isEditableFlow(row)
    ? { ...row, slots: normalizeSlotSkillReferences(row.slots) as SchemeSlot[] } : row)
  const editable = normalized.filter(isEditableFlow)

  // 保留正常 ID；改号只能使用未被其他条目或尚未解析的引用占用的 ID。
  const taken = prepared.map((_, index) => new Set(editable.flatMap(row => {
    const slot = row.slots[index]
    return slot ? [...slot.prepared.map(item => item.id), ...slot.flow.map(item => item.preparedId)] : []
  })))
  const canonical = prepared.map(() => new Map<string, Map<string, string>>())
  // 旧准备项原样留在所属套的槽位里。换号时避开这些编号，防止跨套误接。
  const legacyIds = prepared.map((_, index) => new Set(editable.flatMap(row =>
    row.slots[index]?.prepared.filter(isLegacyGroupPreparation).map(item => item.id) ?? [])))
  const nextId = (index: number, origin: string) => {
    const ids = taken[index]!
    let serial = 2
    while (ids.has(origin + '~' + serial)) serial++
    const generated = origin + '~' + serial
    ids.add(generated)
    return generated
  }
  const mappings = new Map(editable.map(row => [row.id, row.slots.map((slot, index) => {
    const remap = new Map<string, string>()
    for (const item of slot.prepared) {
      if (isLegacyGroupPreparation(item)) continue
      let matching = canonical[index]!.get(item.id)
      if (!matching) {
        matching = new Map()
        canonical[index]!.set(item.id, matching)
      }
      const key = JSON.stringify(item, (_, value: unknown) => record(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
      let id = matching.get(key)
      if (id === undefined) {
        id = matching.size || legacyIds[index]!.has(item.id) ? nextId(index, item.id) : item.id
        matching.set(key, id)
        prepared[index]!.push({ ...item, id })
      }
      remap.set(item.id, id)
    }
    return remap
  })]))

  const missing = prepared.map(() => new Map<string, string>())
  const variants = normalized.map(row => isEditableFlow(row)
    ? { ...row, slots: prepared.map((_, index): SchemeSlot => {
        const remap = mappings.get(row.id)?.[index]
        const flow = (row.slots[index]?.flow ?? []).map(item => {
          let preparedId = remap?.get(item.preparedId)
          if (preparedId === undefined && canonical[index]!.has(item.preparedId)) {
            // 原本就缺失：不能因为另一个流程有同 ID 招式，就悄悄算成别的招式。
            preparedId = missing[index]!.get(item.preparedId) ?? nextId(index, item.preparedId)
            missing[index]!.set(item.preparedId, preparedId)
          }
          return preparedId === undefined || item.preparedId === preparedId ? item : { ...item, preparedId }
        })
        return { prepared: row.slots[index]?.prepared.filter(isLegacyGroupPreparation) ?? [], flow }
      }) }
    : row)
  return { archive: { ...inspected, variants }, prepared }
}

export function slotsWithSharedPreparation(slots: SchemeSlot[], prepared: SharedPreparation): SchemeSlot[] {
  return prepared.map((items, index) => ({ prepared: items, flow: slots[index]?.flow ?? [] }))
}

export function flowArchiveForStorage(
  archive: SkillFlowVariantArchive, prepared: SharedPreparation,
): SkillFlowVariantArchive {
  const variants = archive.variants.map(row => {
    if (!isEditableFlow(row)) return row
    const slots = slotsWithSharedPreparation(row.slots, prepared).map((slot, index) => {
      const retained = row.slots[index]?.prepared.filter(isLegacyGroupPreparation) ?? []
      return retained.length ? { ...slot, prepared: [...slot.prepared, ...retained] } : slot
    })
    return { ...row, slots }
  })
  return normalizeFlowVariantArchive({ ...archive, variants })
}
