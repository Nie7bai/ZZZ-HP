import { convertPanelSource } from '@shared/convertSource.js'
import {
  invalidFlowOption, normalizeSlotSkillReferences, normalizeFlowVariantArchive as readArchive, normalizeLegacyFlowSlots as readLegacySlots,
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

export function isEditableFlow(variant: SkillFlowVariant): variant is EditableSkillFlowVariant {
  return variant.kind === 'editable'
}

export function activeFlowVariant(archive: SkillFlowVariantArchive): EditableSkillFlowVariant | undefined {
  return archive.variants.find((row): row is EditableSkillFlowVariant => isEditableFlow(row) && row.id === archive.activeId)
}

export function activeSchemeSlots(value: SchemeFlowStorage): SchemeSlot[] | undefined {
  return value.flowVariants !== undefined ? activeFlowVariant(normalizeFlowVariantArchive(value.flowVariants))?.slots ?? [] : value.slots
}

/** 列表摘要只数当前套，依赖收集则遍历所有健康套。 */
export function allEditableSchemeSlots(value: SchemeFlowStorage | null | undefined): SchemeSlot[] {
  if (!value) return []
  const slots = value.flowVariants !== undefined
    ? normalizeFlowVariantArchive(value.flowVariants).variants.filter(isEditableFlow).flatMap(row => row.slots)
    : value.slots ?? []
  return normalizeSlotSkillReferences(slots) as SchemeSlot[]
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
  const { slots, flowVariants, ...rest } = isolateInvalidLegacyFlowOptions(value)
  cleanStoredConversionFields(rest)
  function normalizeSlots(input: SchemeSlot[]) {
    // 初次解码仍须保留原始引用，公式校验后才可将正常流程的编号写实。
    const normalized = input.map(slot => ({
      ...slot,
      flow: (slot.flow ?? []).map(row => {
        const clean = normalizeRow(row)
        return clean.memberOverrides
          ? { ...clean, memberOverrides: clean.memberOverrides.map(normalizeRow) }
          : clean
      }),
    }))
    return references === 'beforeFormulaCheck' ? normalized : normalizeSlotSkillReferences(normalized, references)
  }
  if (flowVariants === undefined) {
    // 缺失的草稿流程需从命名方案恢复，不能写成显式空流程。
    return (slots == null ? rest : { ...rest, slots: normalizeSlots(slots) }) as T
  }
  const archive = normalizeFlowVariantArchive(flowVariants)
  const variants = archive.variants.map(row => isEditableFlow(row) ? { ...row, slots: normalizeSlots(row.slots) } : row)
  return { ...rest, flowVariants: { ...archive, variants } } as T
}

export function flowVariantRecoveryFile(variant: IsolatedSkillFlowVariant): string {
  let raw: unknown = variant.rawJson
  try {
    raw = JSON.parse(variant.rawJson)
  } catch {
    // 即使隔离信封里的原文不是 JSON，也把原始字符留给用户追溯。
  }
  return JSON.stringify({
    type: 'zzz-hp-skill-flow-recovery',
    version: 1,
    name: variant.name,
    reason: variant.reason,
    raw,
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

// 编辑态只持有一份准备招式。存储仍输出兼容 v5 的快照，旧版读取也不会丢依赖。
export type SharedPreparation = SchemeSlot['prepared'][]

export function splitSharedPreparation(
  archive: SkillFlowVariantArchive,
  findSkillGroup?: (id: string) => import('@/types/calculator').SkillGroup | null | undefined,
): {
  archive: SkillFlowVariantArchive
  prepared: SharedPreparation
} {
  const prepared: SharedPreparation = [[], [], []]
  const normalized = archive.variants.map(row => isEditableFlow(row)
    ? { ...row, slots: normalizeSlotSkillReferences(row.slots, { findSkillGroup }) as SchemeSlot[] } : row)
  const editable = normalized.filter(isEditableFlow)

  // 保留正常 ID；改号只能使用未被其他条目或尚未解析的引用占用的 ID。
  const taken = prepared.map((_, index) => new Set(editable.flatMap(row => {
    const slot = row.slots[index]
    return slot ? [...slot.prepared.map(item => item.id), ...slot.flow.map(item => item.preparedId)] : []
  })))
  const canonical = prepared.map(() => new Map<string, Map<string, string>>())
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
      let matching = canonical[index]!.get(item.id)
      if (!matching) {
        matching = new Map()
        canonical[index]!.set(item.id, matching)
      }
      const key = JSON.stringify(item, (_, value: unknown) => record(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
      let id = matching.get(key)
      if (id === undefined) {
        id = matching.size ? nextId(index, item.id) : item.id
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
        return { prepared: [], flow }
      }) }
    : row)
  return { archive: { ...archive, variants }, prepared }
}

export function slotsWithSharedPreparation(slots: SchemeSlot[], prepared: SharedPreparation): SchemeSlot[] {
  return prepared.map((items, index) => ({ prepared: items, flow: slots[index]?.flow ?? [] }))
}

/** 资料后到时只补齐缺少的成员键，保留活动流程、未保存编辑和准备项 ID。 */
export function refreshFlowMemberReferences(
  archive: SkillFlowVariantArchive,
  prepared: SharedPreparation,
  findSkillGroup: (id: string) => import('@/types/calculator').SkillGroup | null | undefined,
): void {
  for (const variant of archive.variants) {
    if (!isEditableFlow(variant)) continue
    const slots = slotsWithSharedPreparation(variant.slots, prepared)
    const normalized = normalizeSlotSkillReferences(slots, { findSkillGroup }) as SchemeSlot[]
    normalized.forEach((slot, index) => {
      if (slot.prepared !== prepared[index]) prepared[index] = slot.prepared
      const live = variant.slots[index]
      if (live && live.flow !== slot.flow) live.flow = slot.flow
    })
  }
}

export function flowArchiveForStorage(
  archive: SkillFlowVariantArchive, prepared: SharedPreparation,
): SkillFlowVariantArchive {
  return {
    ...archive,
    variants: archive.variants.map(row => isEditableFlow(row)
      ? { ...row, slots: slotsWithSharedPreparation(row.slots, prepared) } : row),
  }
}
