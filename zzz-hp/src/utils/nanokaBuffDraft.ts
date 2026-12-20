import type { NanokaApplyRow, NanokaBuffKind, NanokaKeywordAnchors, NanokaKeywordConvert, NanokaKeywordSlots } from '@/api/nanokaBuffs'
import type { BuffEffect, BuffEffectBlock, BuffSkillTarget } from '@/types/calculator'
import { formatSkillTargetBracket, normalizeBuffEffect } from '@/utils/buffEffect'

/** 关键字负责来源与解析，效果草稿沿用正式库的 BuffEffect / BuffEffectBlock。 */
export interface NanokaDraftKeyword {
  learning?: NanokaApplyRow['learning']
  key: string
  itemSlot: string
  itemSlotLabel: string
  source: string
  containerIndex: number | null
  title: string
  rawText: string
  origin: string
  slots: NanokaKeywordSlots
  convert: NanokaKeywordConvert | null
  anchors: NanokaKeywordAnchors
  skillDesc: NanokaApplyRow['skillDesc']
  gain: BuffEffect | null
  recorded: boolean
  included: boolean
  blocked: boolean
  dirty: Record<string, boolean>
  /** 一条预测可能拆出多项。保存全部子项及各自改动，避免代表行覆盖其余值。 */
  children?: { effect: BuffEffect; dirty: string[] }[]
}

export type NanokaDraftSlots = Record<string, BuffEffectBlock[]>

export function replaceNanokaKeywordSkillTargets(
  row: NanokaDraftKeyword,
  targets: BuffSkillTarget[],
  skillNames: ReadonlyMap<string, string>,
  confirmPending = false,
) {
  if (!row.anchors.ok && (!confirmPending || !targets.some((target) => target.kind === 'skill'))) return
  const nextTargets = targets.map((target) => ({ ...target }))
  row.anchors = {
    ok: true,
    labels: nextTargets.map((target) => target.kind === 'skill'
      ? skillNames.get(target.skillId) ?? target.skillId
      : formatSkillTargetBracket(target).slice(1, -1)),
    skillTargets: nextTargets,
    pendingTargets: [],
    reason: '',
  }
  row.recorded = true
}

/** 数字输入框返回字符串。留空表示不设限或未提供，手动输入的 0 必须保留。 */
export function setNanokaConvertNumber(convert: NanokaKeywordConvert, slotId: string, value: unknown) {
  const num = value == null || String(value).trim() === '' ? null : Number(value)
  const optional = num != null && Number.isFinite(num) ? num : null
  if (slotId === 'convertRatio') convert.convertRatio = optional ?? '无法提取'
  else if (slotId === 'convertInitialBase' || slotId === 'convertDefaultBase' || slotId === 'convertCap') {
    convert[slotId] = optional
  }
}

export function nanokaDraftSlot(kind: NanokaBuffKind, row: Pick<NanokaDraftKeyword, 'source' | 'containerIndex'>): string {
  return kind === 'wengine' && row.source === 'fixed' ? 'fixed' : String(row.containerIndex ?? 0)
}

export function createNanokaBuffDraft(kind: NanokaBuffKind, rows: NanokaDraftKeyword[]): NanokaDraftSlots {
  const slots: NanokaDraftSlots = {}
  for (const row of rows) {
    if (!row.recorded || !row.anchors.ok || row.anchors.pendingTargets?.length || row.blocked || !row.included || !row.gain) continue
    const blocks = (slots[nanokaDraftSlot(kind, row)] ??= [])
    const blockId = `nanoka-${row.itemSlot}`
    let block = blocks.find((item) => item.id === blockId)
    if (!block) {
      block = { id: blockId, name: row.title || row.itemSlotLabel, note: row.rawText, enabledDefault: true, effects: [] }
      blocks.push(block)
    }
    // origin 仅在草稿内关联关键字；派生/拆分效果会保留它，提交时换回来源说明。
    block.effects.push({ ...clone(row.gain), id: row.key, origin: row.key })
  }
  return slots
}

const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value))

const same = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)

/** 共享组件直接编辑嵌套字段，解析前按实际差异记录人工修改，删除后不自动复活。 */
export function rememberNanokaDraftEdits(slots: NanokaDraftSlots, rows: NanokaDraftKeyword[]) {
  const effects = Object.values(slots).flatMap((blocks) => blocks.flatMap((block) => block.effects))
  for (const row of rows) {
    const matches = effects.filter((effect) => effect.origin === row.key)
    const previous = row.children ?? []
    row.children = matches.map((effect) => {
      const dirty = new Set(previous.find((item) => item.effect.id === effect.id)?.dirty)
      for (const field of new Set([...Object.keys(row.gain ?? {}), ...Object.keys(effect)])) {
        if (field === 'id' || field === 'origin') continue
        const key = field as keyof BuffEffect
        if (!same(row.gain?.[key], effect[key])) dirty.add(field)
      }
      return { effect: clone(effect), dirty: [...dirty] }
    })
    if (!matches.length) {
      if (row.gain && row.recorded && !row.blocked) row.included = false
      continue
    }
    const representative = matches.find((effect) => effect.id === row.key) ?? matches[0]!
    for (const name of row.children.find((item) => item.effect.id === representative.id)?.dirty ?? []) {
      row.dirty[name] = true
    }
    row.gain = { ...clone(representative), id: row.key, origin: row.origin }
  }
}

/** 只更新解析拥有的字段；手动拆分、增删块、改名、备注和分组全部保留。 */
export function refreshNanokaBuffDraft(kind: NanokaBuffKind, slots: NanokaDraftSlots, rows: NanokaDraftKeyword[]) {
  const byKey = new Map(rows.map((row) => [row.key, row]))
  const represented = new Set<string>()
  for (const blocks of Object.values(slots)) {
    for (const block of blocks) {
      block.effects = block.effects.map((effect) => {
        const row = byKey.get(effect.origin ?? '')
        if (!row?.gain || row.blocked) return effect
        represented.add(row.key)
        const child = row.children?.find((item) => item.effect.id === effect.id)
        const next = { ...effect } as Record<string, unknown>
        for (const field of new Set([...Object.keys(effect), ...Object.keys(row.gain)])) {
          if (['id', 'origin', 'groupId'].includes(field) || (child ? child.dirty.includes(field) : row.dirty[field])) continue
          next[field] = clone(row.gain[field as keyof BuffEffect])
        }
        return normalizeBuffEffect(next) ?? effect
      })
    }
  }
  const additions = createNanokaBuffDraft(kind, rows.filter((row) => !represented.has(row.key)))
  for (const [slot, blocks] of Object.entries(additions)) {
    const existing = (slots[slot] ??= [])
    for (const block of blocks) {
      const target = existing.find((item) => item.id === block.id)
      if (target) target.effects.push(...block.effects)
      else existing.push(block)
    }
  }
}

export function nanokaDraftApplyRows(kind: NanokaBuffKind, slots: NanokaDraftSlots, rows: NanokaDraftKeyword[]): NanokaApplyRow[] {
  const byKey = new Map(rows.map((row) => [row.key, row]))
  return Object.entries(slots).flatMap(([slot, blocks]) => blocks.flatMap((block) => block.effects.flatMap((effect) => {
    const row = byKey.get(effect.origin ?? '')
    if (row && (row.blocked || !row.recorded || !row.anchors.ok || row.anchors.pendingTargets?.length)) return []
    return [{
      key: effect.id,
      ...(row?.learning ? { learning: row.learning } : {}),
      slot: row?.itemSlot ?? `manual-${slot}`,
      slotLabel: row?.itemSlotLabel ?? (slot === 'fixed' ? '基础效果' : kind === 'agent' ? `${slot} 影` : `精炼 ${Number(slot) + 1}`),
      source: slot === 'fixed' ? 'fixed' : row?.source ?? (kind === 'agent' ? 'talent' : 'refinement'),
      containerIndex: slot === 'fixed' ? null : Number(slot),
      rawText: row?.rawText ?? '',
      keywordSlots: row?.slots,
      convert: row?.convert ?? null,
      effect: { ...clone(effect), origin: row?.origin ?? '' },
      block: { id: block.id, name: block.name, note: block.note ?? '', enabledDefault: block.enabledDefault !== false },
      // 权威目标来自最终效果，保留解析信息用于写入前检查。
      anchors: row && !row.dirty.skillTargets &&
        !row.children?.some((child) => child.effect.id === effect.id && child.dirty.includes('skillTargets')) ? row.anchors : null,
      skillDesc: row?.skillDesc,
    }]
  })))
}
