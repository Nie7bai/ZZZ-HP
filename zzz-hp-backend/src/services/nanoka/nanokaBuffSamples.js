import { createHash } from 'node:crypto'

export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const objectKey = (source) => source.kind + '/' + source.objectId

// 仅在主对照集内合并同对象、换名换数值后正文相同的来源。不能按效果条数投票。
export function groupSources(rows) {
  const parent = new Map(rows.map((r) => [r.object, r.object]))
  const first = new Map()
  const root = (id) => parent.get(id) === id ? id : root(parent.get(id))
  const duplicates = []
  for (const row of rows) {
    const prior = first.get(row.textPattern)
    if (!prior) first.set(row.textPattern, row)
    else {
      duplicates.push([prior.id, row.id])
      parent.set(root(row.object), root(prior.object))
    }
  }
  for (const row of rows) row.group = root(row.object)
  return { objects: parent.size, groups: new Set(rows.map((r) => r.group)).size, duplicates }
}

export function textPattern(body, name) {
  return createHash('sha256').update(body.split(name).join('主体').replace(/[\s，；·。！？：、「」,;!?“”【】‘’"']/g, '')
    .replace(/\d+(?:\.\d+)?/g, '#')).digest('hex')
}

// 下标始终是原文的 UTF-16 偏移，供前端直接 slice。保留重复子句的位置，避免按句序认领。
export function normalizeSource(raw) {
  let text = ''
  const offsets = []
  for (const line of raw.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    if (/^\s*\[关键字\]/.test(line[0])) continue
    const skip = line[0].match(/^\s*原文[：:]\s*/)?.[0].length ?? 0
    for (let i = skip; i < line[0].length; i++) {
      const ch = line[0][i]
      if (ch !== '\n' && /\s/.test(ch)) continue
      const normalized = ch.normalize('NFKC').replace(/,/g, '，').replace(/[\n;]/g, '。')
      text += normalized
      for (let n = 0; n < normalized.length; n++) offsets.push(line.index + i)
    }
  }
  return { text, offsets }
}

export function sourceDocument(input) {
  const { kind, objectId, name, slot, raw } = input
  const { text, offsets } = normalizeSource(raw)
  const version = digest([kind, objectId, slot, raw])
  const fragments = []
  for (const match of text.matchAll(/[^。！？!?]+/g)) {
    const start = offsets[match.index]
    const end = offsets[match.index + match[0].length - 1] + 1
    const numbers = []
    for (const token of match[0].matchAll(/\d+(?:\.\d+)?(?:%|点|秒|层|次)?/g)) {
      const pos = match.index + token.index
      const before = match[0].slice(0, token.index)
      const after = match[0].slice(token.index + token[0].length)
      const unit = token[0].match(/[点%秒层次]$/)?.[0] ?? ''
      let role = 'amount'
      if (before.lastIndexOf('[') > before.lastIndexOf(']') || (name && name.includes(token[0]) && before.endsWith(name.split(token[0])[0]))) role = 'name'
      else if (unit === '秒') role = 'duration'
      else if (unit === '次') role = 'count'
      else if (unit === '层') role = /(?:最多|至多|上限)[^，]*$/.test(before) ? 'maxStacks' : 'layer'
      else if (/^(?:的)?(?:攻击力|最大生命值|防御力).*伤害|^倍率/.test(after) && unit === '%') role = 'multiplier'
      else if (/(?:大于|超过|超出|高于|达到)(?:等于)?$/.test(before) && !/每(?:超过|超出)$/.test(before)) role = 'threshold'
      else if (/每(?:超过|超出|拥有|有|满)?$/.test(before)) role = 'step'
      else if (/(?:最多|至多|最高|上限|合计|不超过)[^，]*$/.test(before)) role = 'cap'
      else if (/获得|消耗|恢复|持有/.test(before.split('，').at(-1)) && /^(?:个|枚|份|\[)/.test(after)) role = 'resource'
      numbers.push({ role, unit, value: parseFloat(token[0]), start: offsets[pos], end: offsets[pos + token[0].length - 1] + 1 })
    }
    fragments.push({ text: match[0], start, end, numbers })
  }
  return { kind, objectId, name, slot, raw, version, fragments, text, offsets }
}

function shape(e) {
  return digest([e.stat, e.kind, e.applyTarget, e.applySituation, e.applyProfession,
    e.elementFilter, e.conditions, e.scope, e.skillTargets, e.teammateProfessions,
    e.teamProfession, e.teamProfessionValues, e.convert?.from, e.convert?.panelSource])
}

export function compensationIndices(effects) {
  const used = new Set()
  effects.forEach((e, i) => {
    if (e.kind !== 'fixed' || e.applyTarget !== 'team' || e.value <= 0) return
    const j = effects.findIndex((other, index) => !used.has(index) && other.applyTarget === 'self' &&
      other.value === -e.value && shape({ ...other, applyTarget: 'team' }) === shape(e))
    if (j >= 0) { used.add(i); used.add(j) }
  })
  return used
}

const skeleton = (doc) => doc.text.replace(/\d+(?:\.\d+)?/g, '#').replace(/[。]+$/, '')
const numberValue = (e) => e.kind === 'stacked' ? e.valuePerStack : e.value

/** 结构唯一且五档数值同列才支持定位。档位、效果行号和同值本身都不能证明对齐。 */
export function alignRanks(siblings, first, effect) {
  if (siblings.length !== 5) return { reason: '精炼缺档' }
  const rows = []
  for (const rank of siblings) {
    const matches = rank.filter((block) => skeleton(block.doc) === skeleton(first.doc))
    if (matches.length !== 1) return { reason: '精炼缺句、重复或原文结构变化' }
    const block = matches[0]
    const effects = block.effects.filter((other) => shape(other) === shape(effect))
    if (effects.length !== 1 || block.marked) return { reason: '精炼目标、限制或效果结构不唯一' }
    rows.push({ numbers: block.doc.fragments.flatMap((f) => f.numbers), effect: effects[0] })
  }
  if (effect.kind === 'convert') return { reason: '转模需逐参数验证' }
  const columns = rows[0].numbers.filter((number, index) => number.role === 'amount' &&
    rows.every((row) => row.numbers[index]?.role === 'amount' && row.numbers[index].unit === number.unit &&
      row.numbers[index].value === numberValue(row.effect)))
  return columns.length === 1 ? { start: columns[0].start, values: rows.map((r) => numberValue(r.effect)) }
    : { reason: columns.length ? '同值对应多列' : '未找到一致的数值列' }
}

function sourceSlot(kind, index, name) {
  if (kind === 'wengine') return index ? 'refinement-' + index : 'fixed'
  if (index) return 'talent-' + index
  if (/核心/.test(name)) return 'core'
  if (/额外能力/.test(name)) return 'extra'
  return 'skill-' + name
}

export function snapshotBlocks(snapshot) {
  const blocks = []
  const skills = Object.groupBy(snapshot.skills ?? [], (s) => s.agentId)
  for (const kind of ['agent', 'wengine']) {
    for (const obj of kind === 'agent' ? snapshot.agents : snapshot.wengines) {
      const slots = kind === 'agent' ? obj.mindscapeBuffs : [obj.fixedBuffs, ...obj.refinementBuffs]
      const ranks = slots.map((slot, i) => (slot?.effectBlocks ?? []).map((b, j) => {
        const label = b.name ?? ''
        const slotName = sourceSlot(kind, i, label)
        let raw = b.note ?? ''
        let fallback = false
        if (!raw.trim() && kind === 'agent' && slot.effectBlocks.length === 1 && i > 0 && typeof obj.mindscapeNotes?.[i] === 'string') {
          raw = obj.mindscapeNotes[i]
          fallback = Boolean(raw)
        }
        if (!raw.trim() && slotName.startsWith('skill-')) {
          const found = (skills[obj.id] ?? []).filter((s) => s.name === label)
          if (found.length === 1 && found[0].note) { raw = found[0].note; fallback = true }
        }
        const doc = sourceDocument({ kind, objectId: obj.id, name: obj.name, slot: slotName, raw })
        const marked = raw.includes('[关键字]') || /nanoka/i.test(b.id) ||
          b.effects.some((e) => /nanoka/i.test(String(e.origin) + e.id))
        const body = raw.replace(/^原文[：:]\s*/gm, '').trim()
        const higher = kind === 'wengine' && i > 1
        const block = {
          id: [kind, obj.id, i, j].join('/'), blockId: b.id ?? digest([label, body]), object: objectKey(doc),
          doc, label, marked, higher, fallback, effects: b.effects,
          primary: !higher && !marked && !fallback && b.effects.length > 0 && /\d/.test(body),
          textPattern: textPattern(body, obj.name), compensation: compensationIndices(b.effects),
        }
        blocks.push(block)
        return block
      }))
      if (kind === 'wengine') {
        for (const block of ranks[1] ?? []) block.columns = block.effects.map((e) => alignRanks(ranks.slice(1), block, e))
      }
    }
  }
  const grouping = groupSources(blocks.filter((b) => b.primary))
  const groups = new Map(blocks.filter((b) => b.group).map((b) => [b.object, b.group]))
  for (const block of blocks) block.group = groups.get(block.object) ?? block.object
  return { blocks, grouping, groups }
}
