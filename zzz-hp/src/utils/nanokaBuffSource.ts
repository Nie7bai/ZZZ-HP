import type { NanokaBuffItem, NanokaKeywordEffect } from '@/api/nanokaBuffs'
import type { BuffEffect } from '@/types/calculator'
import type { NanokaDraftKeyword, NanokaDraftSlots } from './nanokaBuffDraft'

const normalize = (s: string) => s.normalize('NFKC').replace(/[\s。；;]/g, '')

/** 在原始正文上定位。重复句从上一句终点继续，手工改写但尚未化简的句子不作关联。 */
export function sentenceRanges(item: NanokaBuffItem) {
  const positions: number[] = []
  let compact = ''
  for (let i = 0; i < item.rawText.length; i++) {
    const ch = normalize(item.rawText[i]!)
    compact += ch
    for (let n = 0; n < ch.length; n++) positions.push(i)
  }
  let cursor = 0
  return item.sentences.map((sentence) => {
    const value = normalize(sentence.rawSentence)
    const pos = value ? compact.indexOf(value, cursor) : -1
    if (pos < 0) return null
    cursor = pos + value.length
    const start = positions[pos]!
    const end = positions[cursor - 1]! + 1
    return { start, end, fragment: item.rawText.slice(start, end), index: sentence.sentenceIndex }
  })
}

export function predictionIdentity(owner: string, item: NanokaBuffItem, effect: NanokaKeywordEffect) {
  const sentence = item.sentences.find((s) => s.sentenceIndex === effect.unitIndex)?.rawSentence ?? effect.sentence
  const source = item.skillDesc ? [item.skillDesc.category, item.skillDesc.skillName] : item.slot
  const fragment = JSON.stringify([owner, source, normalize(sentence)])
  const identity = JSON.stringify([fragment, normalize(effect.sentence), effect.slots.stat,
    effect.slots.elements, effect.slots.scope, effect.collection?.targetStat, effect.anchors.skillTargets])
  return { identity, fragment }
}

export interface LinkedKeyword extends NanokaDraftKeyword {
  identity: string
  fragment: string
  prediction: BuffEffect | null
  sentenceIndex: number
  keywordRevision: number
  needsReview?: boolean
}

/** 只在同一对象、来源、片段与子项唯一时带回人工决定。发生歧义的旧草稿留给人处理。 */
export function reconcileKeywords<T extends LinkedKeyword>(
  old: T[], fresh: T[], draft: NanokaDraftSlots, removed: ReadonlySet<string>,
): T[] {
  const group = (rows: T[]) => {
    const result = new Map<string, T[]>()
    for (const row of rows) {
      const siblings = result.get(row.identity) ?? []
      siblings.push(row)
      result.set(row.identity, siblings)
    }
    return result
  }
  const previous = group(old)
  const incoming = group(fresh)
  const retained = new Set<string>()
  // 锚点相同的重复句不能靠行号消歧。没有人工决定时保留新预测，避免重复化简后整组不可用。
  const ambiguous = new Set<string>()
  for (const [id, rows] of previous) {
    if ((rows.length > 1 || (incoming.get(id)?.length ?? 0) > 1) && rows.some((r) =>
      r.keywordRevision || r.needsReview || !r.included || r.children?.length !== 1 ||
      Object.values(r.dirty).some(Boolean))) ambiguous.add(id)
  }
  const next: T[] = []
  for (const item of fresh) {
    if (removed.has(item.identity)) continue
    const found = previous.get(item.identity)
    if (found?.length === 1 && incoming.get(item.identity)?.length === 1) {
      const row = found[0]!
      retained.add(row.key)
      // 同句重新排序仅更新位置，不用新行号覆盖人工关键字和拆分项。
      const preserved = row.keywordRevision || row.needsReview ? { ...row, sentenceIndex: item.sentenceIndex,
        rawText: item.rawText, itemSlot: item.itemSlot } : { ...item, key: row.key, included: row.included,
        dirty: row.dirty, children: row.children, prediction: row.prediction }
      next.push(preserved)
    } else if (!ambiguous.has(item.identity)) next.push(item)
  }
  const discard = new Set<string>()
  for (const row of old) {
    if (retained.has(row.key)) continue
    const manual = row.keywordRevision || row.needsReview || row.children?.length !== 1 ||
      Object.values(row.dirty).some(Boolean) || ambiguous.has(row.identity)
    if (manual && row.included && row.gain && !removed.has(row.identity)) {
      next.push({ ...row, needsReview: true, blocked: true, sentenceIndex: -1 })
    } else discard.add(row.key)
  }
  for (const block of Object.values(draft).flat()) {
    block.effects = block.effects.filter((e) => !discard.has(e.origin ?? ''))
  }
  return next
}
