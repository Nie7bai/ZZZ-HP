import { convertPanelSource } from '@shared/convertSource.js'
import type { DamageEventCritMode, StaggerPhase } from '@/types/calculator'
import { AGENT_ELEMENTS } from '@/constants/agentElements'
import type {
  FlowBlankRow,
  SchemeFlowStorage,
  SchemeSlot,
  SkillFlowVariant,
  SkillFlowVariantArchive,
} from '@/types/damageCalcHistory'
import { containsRetiredSkillData } from './retiredSkillFormat'

export type EditableSkillFlowVariant = Extract<SkillFlowVariant, { kind: 'editable' }>
export type IsolatedSkillFlowVariant = Extract<SkillFlowVariant, { kind: 'isolated' }>

const record = (value: unknown): value is Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value)
const stringFields = (value: Record<string, unknown>, fields: string[]) =>
  fields.every(key => value[key] == null || typeof value[key] === 'string')
const list = (value: unknown, check: (item: Record<string, unknown>) => boolean) =>
  value == null || (Array.isArray(value) && value.every(item => record(item) && check(item)))

function usableBuffOverride(value: unknown): boolean {
  if (value == null) return true
  if (!record(value)) return false
  return ['disabledBlockIds', 'disabledEffectIds'].every(key =>
    value[key] == null || (Array.isArray(value[key]) && (value[key] as unknown[]).every(id => typeof id === 'string')),
  ) && (value.stacksByEffectId == null || (record(value.stacksByEffectId)
    && Object.values(value.stacksByEffectId).every(finiteNumber)))
}

const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
function usablePreparedExtraMods(value: unknown): boolean {
  if (value == null) return true
  if (!record(value)) return false
  const fields = ['baseMult', 'settlementMult', 'dmgBonus', 'critRate', 'critDmg'] as const
  return fields.every(key => value[key] == null || finiteNumber(value[key]))
}

const flowRowOptions = [
  ['staggerPhase', '失衡状态', ['normal', 'stagger'] satisfies StaggerPhase[]],
  ['elementOverride', '元素指定', AGENT_ELEMENTS],
  ['critMode', '暴击模式', ['expected', 'noCrit', 'fullCrit'] satisfies DamageEventCritMode[]],
] as const

function invalidFlowRowOption(row: unknown): string | undefined {
  if (!record(row)) return undefined
  for (const [key, title, allowed] of flowRowOptions) {
    const value = row[key]
    if (value != null && !(allowed as readonly unknown[]).includes(value)) return title
  }
  return undefined
}

/** 普通行和组内段使用同一合法值口径；不把非法值悄悄降级成继承。 */
function invalidFlowOption(slots: unknown): string | undefined {
  if (!Array.isArray(slots)) return undefined
  for (const [slotIndex, slot] of slots.entries()) {
    if (!record(slot) || !Array.isArray(slot.flow)) continue
    for (const [rowIndex, row] of slot.flow.entries()) {
      if (!record(row)) continue
      const position = `槽位 ${slotIndex + 1} 第 ${rowIndex + 1} 行`
      const option = invalidFlowRowOption(row)
      if (option) return `${position}的${option}无效`
      if (!Array.isArray(row.memberOverrides)) continue
      for (const member of row.memberOverrides) {
        if (!record(member)) continue
        const memberOption = invalidFlowRowOption(member)
        if (!memberOption) continue
        const identity = [member.memberKey, member.skillId].find(key => typeof key === 'string' && key.trim())
        return `${position}技能组招式${identity ? `（${identity}）` : ''}的${memberOption}无效`
      }
    }
  }
  return undefined
}

const agentKeys = ['anomalyPowerAgentId', 'triggerAgentId']
const validMember = (row: Record<string, unknown>) =>
  stringFields(row, ['memberKey', 'skillId', ...agentKeys])

/** 校验编辑器会直接使用的结构，缺失的招式引用仍是可以在编辑器里处理的。 */
function usableSlots(value: unknown): value is SchemeSlot[] {
  return Array.isArray(value) && value.length <= 3 && value.every(slot =>
    record(slot) &&
    Array.isArray(slot.prepared) &&
    Array.isArray(slot.flow) &&
    list(slot.prepared, row =>
      typeof row.id === 'string' && stringFields(row, ['skillId', 'skillGroupId', 'alias', 'skillSource', ...agentKeys])
      && usablePreparedExtraMods(row.extraMods) && list(row.memberAgents, validMember),
    ) &&
    list(slot.flow, row =>
      typeof row.id === 'string' && typeof row.preparedId === 'string' && finiteNumber(row.count) &&
      stringFields(row, ['ownerAgentId', ...agentKeys])
      && usableBuffOverride(row.buffOverrides)
      && list(row.memberOverrides, member => validMember(member)
        && (member.count == null || finiteNumber(member.count)) && usableBuffOverride(member.buffOverrides)),
    ) &&
    new Set(slot.prepared.map(row => row.id)).size === slot.prepared.length &&
    new Set(slot.flow.map(row => row.id)).size === slot.flow.length,
  ) && new Set(value.flatMap(slot => slot.flow.map((row: { id: string }) => row.id))).size
    === value.reduce((count, slot) => count + slot.flow.length, 0)
}

function usableBlankRows(value: unknown, slots: SchemeSlot[]): value is FlowBlankRow[] {
  if (!Array.isArray(value)) return false
  const ids = new Set(slots.flatMap(slot => slot.flow.map(entry => entry.id)))
  for (const item of value) {
    if (!record(item) || typeof item.id !== 'string' || !item.id || ids.has(item.id) ||
      typeof item.note !== 'string' || typeof item.slotIndex !== 'number' || !Number.isInteger(item.slotIndex) ||
      item.slotIndex < 0 || item.slotIndex >= 3 ||
      typeof item.after !== 'number' || !Number.isSafeInteger(item.after) || item.after < 0) return false
    ids.add(item.id)
  }
  return true
}

function isolated(raw: unknown, id: string, name: string, reason: string): IsolatedSkillFlowVariant {
  return { id, name, kind: 'isolated', reason, rawJson: JSON.stringify(raw) ?? 'null' }
}

/** 每条独立解析，隔离项的 JSON 字符串不受旧字段转换、导出清洗、合并映射影响。 */
export function normalizeFlowVariantArchive(value: unknown): SkillFlowVariantArchive {
  if (!record(value) || !Array.isArray(value.variants) || value.variants.length === 0) {
    return { activeId: null, variants: [isolated(value, 'isolated-1', '损坏的流程存档', '流程列表结构无效')] }
  }
  const ids = new Set<string>()
  const reserved = new Set(value.variants.flatMap(item => record(item) && typeof item.id === 'string' ? [item.id] : []))
  const variants = value.variants.map((raw, index): SkillFlowVariant => {
    const item = record(raw) ? raw : null
    const preferredId = typeof item?.id === 'string' && item.id.trim() ? item.id : null
    const name = typeof item?.name === 'string' && item.name.trim() ? item.name : `流程 ${index + 1}`
    let id = preferredId
    if (!id || ids.has(id)) {
      let suffix = index + 1
      while (reserved.has(`isolated-${suffix}`) || ids.has(`isolated-${suffix}`)) suffix++
      id = `isolated-${suffix}`
      ids.add(id)
      return isolated(raw, id, name, preferredId ? '流程编号重复' : '缺少流程编号')
    }
    ids.add(id)
    if (item?.kind === 'isolated' && typeof item.rawJson === 'string' && typeof item.reason === 'string') {
      return { id, name, kind: 'isolated', rawJson: item.rawJson, reason: item.reason }
    }
    const invalidOption = item?.kind === 'editable' ? invalidFlowOption(item.slots) : undefined
    if (invalidOption) return isolated(raw, id, name, invalidOption)
    if (item?.kind !== 'editable' || !usableSlots(item.slots)) {
      return isolated(raw, id, name, '准备阶段或流程结构无效')
    }
    if (containsRetiredSkillData(item.slots)) return isolated(raw, id, name, '使用已退役的招式数据')
    if (item.blankRows != null && !usableBlankRows(item.blankRows, item.slots)) {
      return isolated(raw, id, name, '流程空白行格式无效')
    }
    return { id, name, kind: 'editable', slots: item.slots,
      ...(item.blankRows?.length ? { blankRows: item.blankRows } : {}) }
  })
  const editable = variants.filter(row => row.kind === 'editable')
  return { activeId: editable.find(row => row.id === value.activeId)?.id ?? editable[0]?.id ?? null, variants }
}

/** 恢复与迁移共用。仅缺省时继承，显式清空的流程属于草稿。 */
export function inheritMissingDraftFlows<T extends SchemeFlowStorage>(draft: T, scheme?: SchemeFlowStorage | null): T {
  if (!scheme || draft.slots !== undefined || draft.flowVariants !== undefined) return draft
  if (scheme.flowVariants !== undefined) return { ...draft, flowVariants: scheme.flowVariants }
  if (scheme.slots !== undefined) return { ...draft, slots: scheme.slots }
  return draft
}

/** 老存档允许略去空数组，仍按同一套编排规则校验；损坏时保留补齐前的原文。 */
export function normalizeLegacyFlowSlots(slots: unknown): SkillFlowVariantArchive {
  const variant = { id: 'initial', name: '流程 1', kind: 'editable', slots }
  const filled = slots == null ? [] : Array.isArray(slots)
    ? slots.map(slot => record(slot) ? { ...slot, prepared: slot.prepared ?? [], flow: slot.flow ?? [] } : slot)
    : slots
  const normalized = normalizeFlowVariantArchive({
    activeId: variant.id,
    variants: [{ ...variant, slots: filled }],
  })
  const initial = normalized.variants[0]
  if (initial?.kind === 'isolated') initial.rawJson = JSON.stringify(variant)
  return normalized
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
  return value.flowVariants !== undefined
    ? normalizeFlowVariantArchive(value.flowVariants).variants.filter(isEditableFlow).flatMap(row => row.slots)
    : value.slots ?? []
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
  rewrite?: (slots: SchemeSlot[]) => SchemeSlot[],
): T {
  const { slots, flowVariants, ...rest } = isolateInvalidLegacyFlowOptions(value)
  cleanStoredConversionFields(rest)
  function normalizeSlots(input: SchemeSlot[]) {
    const normalized = input.map(slot => ({
      ...slot,
      flow: (slot.flow ?? []).map(row => {
        const clean = normalizeRow(row)
        return clean.memberOverrides
          ? { ...clean, memberOverrides: clean.memberOverrides.map(normalizeRow) }
          : clean
      }),
    }))
    return rewrite ? rewrite(normalized) : normalized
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

export function splitSharedPreparation(archive: SkillFlowVariantArchive): {
  archive: SkillFlowVariantArchive
  prepared: SharedPreparation
} {
  const prepared: SharedPreparation = [[], [], []]
  const editable = archive.variants.filter(isEditableFlow)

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
  const variants = archive.variants.map(row => isEditableFlow(row)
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

export function flowArchiveForStorage(
  archive: SkillFlowVariantArchive, prepared: SharedPreparation,
): SkillFlowVariantArchive {
  return {
    ...archive,
    variants: archive.variants.map(row => isEditableFlow(row)
      ? { ...row, slots: slotsWithSharedPreparation(row.slots, prepared) } : row),
  }
}
