import type { NanokaBuffItem, NanokaBuffSentence } from '@/api/nanokaBuffs'

/** 单块与全量化简使用同一批上下文。不传预测、草稿及手动值。 */
export function simplifySources(items: NanokaBuffItem[], nanokaId: string, agentId: string) {
  return items.map(({ slot, slotLabel, source, title, containerIndex, rawText, selfNames, landing, skillDesc, skillData }) => ({
    slot, slotLabel, source, title, containerIndex, rawText, selfNames, landing, skillDesc, skillData,
    agentId, origin: 'nanoka:' + nanokaId + ':resimplify:' + slot,
  }))
}

type HasKeywords = (item: NanokaBuffItem, sentence: NanokaBuffSentence) => boolean

/** 按全部句子对齐，避免重复句或标题换行把下划线标到另一句。 */
function markSentences(item: NanokaBuffItem, unknown: Set<number>) {
  const segments: { text: string; waste: boolean }[] = []
  const chars = [...item.rawText.matchAll(/[^\s。；;]/g)]
  const text = chars.map(c => c[0]).join('')
  let index = 0
  let start = 0
  for (const sentence of item.sentences) {
    const normalized = sentence.rawSentence.replace(/[\s。；;]/g, '')
    if (!normalized || !text.startsWith(normalized, index)) return [{ text: item.rawText, waste: false }]
    index += normalized.length
    const end = chars[index]?.index ?? item.rawText.length
    segments.push({ text: item.rawText.slice(start, end), waste: unknown.has(sentence.sentenceIndex) })
    start = end
  }
  if (start < item.rawText.length) segments.push({ text: item.rawText.slice(start), waste: false })
  return segments
}

export function unrecognizedSources(items: NanokaBuffItem[], hasKeywords: HasKeywords) {
  return items.flatMap(item => {
    const empty = !item.sentences.some(s => hasKeywords(item, s))
    const wasteSentences = item.sentences.flatMap(sentence => {
      const found = hasKeywords(item, sentence)
      const reasons = new Set(sentence.waste.map(w => w.reason).filter(Boolean))
      for (const keyword of sentence.keywords) {
        if (keyword.blocked || !keyword.recorded || keyword.slots.stat === '无法提取') {
          reasons.add(keyword.dropReason || keyword.mapping?.reason || '关键字未能映射为完整增益')
        }
      }
      if (found && !reasons.size) return []
      if (!reasons.size) reasons.add('未提取到独立增益')
      return [{ sentenceIndex: sentence.sentenceIndex, text: sentence.rawSentence, reasons: [...reasons] }]
    })
    if (!item.sentences.length && item.rawText.trim()) {
      wasteSentences.push({ sentenceIndex: 0, text: item.rawText, reasons: ['未能切分原文'] })
    }
    if (!wasteSentences.length) return []
    const indices = new Set(wasteSentences.map(s => s.sentenceIndex))
    return [{
      itemKey: item.slot, empty, wasteSentences,
      sourceTag: [item.slotLabel, item.title, item.skillData?.potential && `潜能版本 ${item.skillData.potential}`].filter(Boolean).join(' · '),
      rawText: item.rawText, segments: markSentences(item, indices),
      parameters: item.skillData?.parameters ?? [],
    }]
  })
}
