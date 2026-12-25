import type { NanokaBuffItem, NanokaPrefillResult } from '@/api/nanokaBuffs'
import type { NanokaDraftSlots } from './nanokaBuffDraft'
import type { LinkedKeyword } from './nanokaBuffSource'

// 请求前和响应后都检查一次。槽位已有预测或可能含有手动补录时不增加效果。
export function availableForPrefill(items: NanokaBuffItem[], rows: LinkedKeyword[], draft: NanokaDraftSlots) {
  const known = new Set(rows.map((row) => row.key))
  return items.filter((item) => {
    if (item.effects.length || !item.rawText.trim() || rows.some((row) => row.itemSlot === item.slot)) return false
    const target = item.source === 'fixed' ? 'fixed' : String(item.containerIndex ?? 0)
    return !(draft[target] ?? []).some((block) => block.id === 'nanoka-' + item.slot ||
      block.effects.some((e) => !e.origin || !known.has(e.origin)))
  })
}

export function prefillRows<T extends LinkedKeyword>(
  request: Map<string, string>, result: NanokaPrefillResult, items: NanokaBuffItem[], existing: T[],
  draft: NanokaDraftSlots, removed: ReadonlySet<string>,
  toRow: (keyword: NanokaPrefillResult['predictions'][number]['keyword'], item: NanokaBuffItem) => T,
): T[] {
  if (!result.writable) return []
  const free = availableForPrefill(items, existing, draft)
  const rows: T[] = []
  for (const { slot, keyword, proof } of result.predictions) {
    const item = free.find((i) => i.slot === slot)
    if (!item || item.rawText !== request.get(slot) || result.predictions.filter((p) => p.slot === slot).length !== 1) continue
    const row = toRow(keyword, item)
    if (!row.gain || !row.recorded || row.blocked || !row.anchors.ok || removed.has(row.identity)) continue
    // 漏提原本没有预测。不能把自己的预填再当成人工补录。
    rows.push({ ...row, prediction: null, learning: proof })
  }
  return rows
}

export function stalePrefill(items: NanokaBuffItem[], rows: LinkedKeyword[]) {
  return rows.find((r) => r.learning && r.included &&
    (r.needsReview || items.find((i) => i.slot === r.itemSlot)?.rawText !== r.rawText))
}
