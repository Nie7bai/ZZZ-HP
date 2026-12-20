// 离线核对两次 nanoka-agent-coverage.mjs --details 输出。只读给定文件，输出写到标准输出。
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { buildLearningIndex, scanSnapshot, suggest } from '../src/services/nanoka/nanokaBuffLearning.js'
import { sourceDocument, objectKey } from '../src/services/nanoka/nanokaBuffSamples.js'

const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const keys = report => new Map(report.characters.flatMap(c => c.rows.map(r => [r.id, r])))
const source = report => report.characters.map(c => [c.nanokaId, c.items.map(i => [i.slot, i.rawText])])
const tally = (data, key) => Object.fromEntries(Object.entries(Object.groupBy(data, key)).map(([k, items]) => [k, items.length]))
const changed = row => row.prediction ? Object.keys(row.expected).filter(k =>
  !isDeepStrictEqual(row.expected[k], row.prediction.shape[k])) : []

export function reviewGaps(before, after, snapshot) {
  if (!isDeepStrictEqual(source(before), source(after))) throw Error('前后原文或来源顺序发生变化')
  const original = keys(before), current = keys(after)
  if (original.size !== before.all.total || current.size !== after.all.total || current.size !== original.size) {
    throw Error('历史记录重复或样本量发生变化')
  }
  const index = buildLearningIndex(scanSnapshot(snapshot))
  const cases = []
  const sources = new Map()
  for (const character of after.characters) for (const row of character.rows) {
    const old = original.get(row.id)
    if (!old || !isDeepStrictEqual(old.expected, row.expected) || !isDeepStrictEqual(row.slots, old.slots)) {
      throw Error('记录或历史目标发生变化 ' + row.id)
    }
    if (!['stat', 'conditions'].includes(old.reason)) continue
    const [, objectId] = row.id.split('/')
    const references = []
    for (const item of character.items.filter(item => row.slots.includes(item.slot))) {
      const key = JSON.stringify([objectId, item.slot])
      if (!sources.has(key)) {
        const doc = sourceDocument({ objectId, kind: 'agent', name: character.name, slot: item.slot, raw: item.rawText })
        const excluded = index.groups.get(objectKey(doc)) ?? objectKey(doc)
        const result = suggest(index, doc, [], excluded)
        const groups = new Set()
        const related = result.examples.map(ex => {
          if (ex.source === objectKey(doc) || ex.group === excluded || groups.has(ex.group)) {
            throw Error('出现同源或重复案例 ' + key)
          }
          groups.add(ex.group)
          return { name: ex.name, slot: ex.slot, reason: ex.reason, status: ex.status, group: ex.group }
        })
        sources.set(key, { key, name: character.name, slot: item.slot, related, warnings: result.warnings })
      }
      references.push(key)
    }
    // 跨块同值只能提示回查，不修改原有匹配、也不计入通过数。
    const otherSlots = row.reason !== 'stat' ? [] : character.items.filter(i => !row.slots.includes(i.slot) &&
      i.effects.some(k => k.shape?.stat === row.expected.stat && k.shape.kind === row.expected.kind &&
        isDeepStrictEqual(k.shape.value, row.expected.value))).map(i => i.slot)
    cases.push({ id: row.id, name: character.name, slot: row.slot, was: old.reason, now: row.reason,
      fieldsBefore: changed(old), fieldsNow: changed(row), otherSlots, references })
  }
  const transitions = Object.fromEntries(['stat', 'conditions'].map(t => [t, tally(cases.filter(c => c.was === t), c => c.now)]))
  const lost = [...original.values()].filter(o => o.reason === 'exact' && current.get(o.id).reason !== 'exact').map(o => o.id)
  const blocks = [...sources.values()]
  return { transitions, lost, cases, blocks, stats: {
    blocks: blocks.length, found: blocks.filter(b => b.related.length).length,
    structural: blocks.filter(b => b.related.some(r => r.reason.startsWith('机制相似'))).length,
    aligned: blocks.filter(b => b.related.some(r => ['已核实', '可对齐'].includes(r.status))).length,
    crossSlot: cases.filter(c => c.otherSlots.length).length,
    conditionFields: tally(cases.filter(c => c.was === 'conditions').flatMap(c => c.fieldsBefore), key => key),
  } }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , old, fresh] = process.argv
  if (!old || !fresh) throw Error('请提供前后两份带明细的离线覆盖报告')
  console.log(JSON.stringify(reviewGaps(read(old), read(fresh), read(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url))), null, 2))
}
