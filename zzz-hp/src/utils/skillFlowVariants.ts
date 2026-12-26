import {
  invalidFlowOption, normalizePreparationReferences, normalizeSlotSkillReferences,
  normalizeFlowVariantArchive as readArchive, normalizeSingleFlow as readSingleSlots,
} from '@shared/skillFlowArchive.js'
import type {
  SchemeFlowStorage,
  FlowSlot, SchemeSlot,
  SkillFlowVariant,
  SkillFlowVariantArchive,
} from '@/types/damageCalcHistory'

export type EditableSkillFlowVariant = Extract<SkillFlowVariant, { kind: 'editable' }>
export type IsolatedSkillFlowVariant = Extract<SkillFlowVariant, { kind: 'isolated' }>

const record = (value: unknown): value is Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value)

export const normalizeFlowVariantArchive = readArchive as (value: unknown) => SkillFlowVariantArchive
export const normalizeSingleFlow = readSingleSlots as (slots: unknown) => SkillFlowVariantArchive

/** 恢复部分草稿。仅缺省时继承，显式清空的流程属于草稿。 */
export function inheritMissingDraftFlows<T extends SchemeFlowStorage>(draft: T, scheme?: SchemeFlowStorage | null): T {
  if (scheme && draft.preparation === undefined && scheme.preparation) draft = { ...draft, preparation: scheme.preparation }
  if (!scheme || draft.slots !== undefined || draft.flowVariants !== undefined) return draft
  if (scheme.flowVariants !== undefined) return { ...draft, flowVariants: scheme.flowVariants }
  if (scheme.slots !== undefined) return { ...draft, slots: scheme.slots }
  return draft
}

/** 单流程的非法选项原样隔离，健康单流程不改写。 */
export function isolateInvalidFlowOptions<T extends SchemeFlowStorage>(value: T): T {
  if (value.flowVariants !== undefined || !invalidFlowOption(value.slots)) return value
  const { slots, ...rest } = value
  return { ...rest, flowVariants: normalizeSingleFlow(slots) } as T
}

/** 当前格式的只读投影。只识别流程边界，不清洗正文或回写 IndexedDB。 */
export function inspectStoredFlows<T extends SchemeFlowStorage>(value: T): T {
  if (value.flowVariants === undefined) return isolateInvalidFlowOptions(value)
  const { slots: _legacy, ...rest } = value
  return { ...rest, flowVariants: normalizeFlowVariantArchive(value.flowVariants) } as T
}

export function isEditableFlow(variant: SkillFlowVariant): variant is EditableSkillFlowVariant {
  return variant.kind === 'editable'
}

export function activeFlowVariant(archive: SkillFlowVariantArchive): EditableSkillFlowVariant | undefined {
  return archive.variants.find((row): row is EditableSkillFlowVariant => isEditableFlow(row) && row.id === archive.activeId)
}

export function activeSchemeSlots(value: SchemeFlowStorage): FlowSlot[] | undefined {
  const inspected = inspectStoredFlows(value)
  return inspected.flowVariants !== undefined
    ? activeFlowVariant(inspected.flowVariants)?.slots ?? [] : inspected.slots
}

/** 列表摘要只数当前套，依赖收集则遍历所有健康套。 */
export function allEditableSchemeSlots(value: SchemeFlowStorage | null | undefined): FlowSlot[] {
  if (!value) return []
  const inspected = inspectStoredFlows(value)
  const slots = inspected.flowVariants !== undefined
    ? inspected.flowVariants.variants.filter(isEditableFlow).flatMap(row => row.slots)
    : inspected.slots ?? []
  return normalizeSlotSkillReferences(slots) as FlowSlot[]
}

function normalizeRow<T extends { elementOverride?: unknown; buffOverrides?: unknown }>(item: T): T {
  const copy = { ...item }
  if (item.elementOverride == null) delete copy.elementOverride
  if (record(item.buffOverrides) && Array.isArray(item.buffOverrides.disabledBlockIds) &&
      !item.buffOverrides.disabledBlockIds.length) {
    const { disabledBlockIds: _discard, ...override } = item.buffOverrides
    copy.buffOverrides = Object.keys(override).length ? override : null
  }
  return copy
}

/** 草稿、方案和方案包共用。先隔离，再标准化可编辑数据，最后才允许改写招式引用。 */
export function normalizeStoredFlows<T extends SchemeFlowStorage>(
  value: T,
  references?: { skillIdMap: Record<string, string> },
): T {
  const { slots, flowVariants, ...rest } = inspectStoredFlows(value)
  if (rest.preparation) rest.preparation = normalizePreparationReferences(rest.preparation, references)
  function normalizeSlots(input: FlowSlot[]) {
    const normalized = input.map(slot => ({
      ...slot,
      flow: (slot.flow ?? []).map(normalizeRow),
    }))
    return normalizeSlotSkillReferences(normalized, references)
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

export function duplicateFlowSlots(slots: FlowSlot[]): FlowSlot[] {
  return JSON.parse(JSON.stringify(slots)) as FlowSlot[]
}

export type SharedPreparation = SchemeSlot['prepared'][]

export function slotsWithSharedPreparation(slots: FlowSlot[], prepared: SharedPreparation): SchemeSlot[] {
  return prepared.map((items, index) => ({ prepared: items, flow: slots[index]?.flow ?? [] }))
}
