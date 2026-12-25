/**
 * node scripts/nanoka-agent-coverage.mjs <同版离线目录> [--details] [--variants]
 * 只读 manifest.json、character-index.json、noun.json 和 <id>.json。
 * 按目录逐人走真实采集入口。历史效果只进入事后比较，不按效果反查来源。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { resolveLocalAgent } from '../src/services/nanokaBuffService.js'
import { extractAgentBuffItems, prepareAgentSources, simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { snapshotBlocks } from '../src/services/nanoka/nanokaBuffSamples.js'
import { structure } from './nanoka-buff-replay.mjs'

const normalize = s => String(s ?? '').replace(/[\s:：·!！《》「」[\]【】]/g, '')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const ready = k => k.recorded && k.layerC && k.mapping.ok && k.anchors.ok && !k.anchors.pendingTargets?.length && !k.blocked

// 自定义的招式块必须能定位到该角色的招式名或状态名，同名多段用原文佐证。
function sources(block, items) {
  const slot = block.doc.slot
  if (!slot.startsWith('skill-')) return items.filter(i => i.slot === slot)
  const title = normalize(block.label).replace(/v\d+$/i, '')
  if (!title) return []
  const skills = items.filter(i => /^(skill|potential)-/.test(i.slot))
  let hits = skills.filter(i => normalize(i.title) === title)
  if (!hits.length) hits = skills.filter(i => normalize(i.title).length >= 2 && title.endsWith(normalize(i.title)))
  if (!hits.length) hits = skills.filter(i => i.rawText.match(/\[[^\]]+\]/g)?.some(s => normalize(s) === title))
  if (hits.length < 2) return hits
  const note = normalize(block.doc.raw)
  const verified = hits.filter(i => i.sentences.some(s => {
    const text = normalize(s.rawSentence)
    return text.length >= 10 && note.includes(text)
  }))
  return verified.length === 1 ? verified : []
}

const stages = ['exact', 'conditions', 'value', 'kind', 'stat', 'source']

export function compareAgent(blocks, items) {
  const rows = blocks.flatMap(block => {
    const slots = sources(block, items).map(i => i.slot)
    return block.effects.map((e, index) => ({
      id: block.id + '/' + index, primary: block.primary, label: block.label, slot: block.doc.slot,
      expected: structure(e, block.doc.raw), slots, reason: slots.length ? 'stat' : 'source',
    }))
  })
  const candidates = items.flatMap(i => i.effects.filter(k => k.shape).map(k => ({ ...k, slot: i.slot })))
    .sort((a, b) => a.missing.length - b.missing.length)
  const available = new Set(candidates)
  // 全局优先分配完全相同的效果，不能让较早的近似匹配抢走后面的精确匹配。
  for (const reason of stages.slice(0, 4)) {
    for (const row of rows) {
      if (row.prediction || !row.slots.length) continue
      const e = row.expected
      const hit = candidates.find(c => {
        if (!available.has(c) || !row.slots.includes(c.slot) || c.shape.stat !== e.stat) return false
        if (reason === 'kind') return true
        if (c.shape.kind !== e.kind) return false
        return reason === 'value' || (reason === 'conditions' ? same(c.shape.value, e.value) : same(c.shape, e))
      })
      if (!hit) continue
      available.delete(hit)
      row.reason = reason
      row.prediction = hit
    }
  }
  return rows
}

const clue = /提升|提高|增加|降低|下降|减少|穿透|无视|加成|额外获得|额外受到/
const measurable = /攻击力|防御力|生命值|暴击|伤害|穿透|贯穿力|异常精通|异常掌控|抗性|冲击力|失衡易伤|防御|锐暴/

function collect(item) {
  return {
    slot: item.slot, title: item.title, rawText: item.rawText, potential: item.skillData?.potential || '',
    effects: item.effects.map(k => ({
      unit: k.unitIndex, text: k.sentence, stat: k.slots.stat, missing: k.unableSlots ?? [],
      review: k.reviewReasons, shape: ready(k) ? structure(k.layerC) : null, enabled: k.layerC?.enabledDefault,
      reason: k.dropReason || k.anchors?.reason || k.mapping?.reason || '',
    })),
    sentences: item.sentences.map(s => ({
      rawSentence: s.rawSentence, keywords: s.keywords.length, ready: s.keywords.filter(ready).length,
      reasons: [...new Set((s.waste ?? []).map(w => w.reason).filter(Boolean))],
      clue: clue.test(s.rawSentence) && measurable.test(s.rawSentence) && /\d/.test(s.rawSentence),
    })),
  }
}

export function summarize(rows) {
  const byReason = Object.fromEntries(stages.map(k => [k, rows.filter(r => r.reason === k).length]))
  const { exact, conditions, value, kind } = byReason
  return {
    total: rows.length, sameStat: exact + conditions + value + kind, sameValue: exact + conditions, exact,
    withoutMissing: rows.filter(r => r.reason === 'exact' && !r.prediction.missing.length).length, byReason,
  }
}

// 被动各级、同级潜能分支与潜能逐级文案单独回放，绝不把互斥档位合在一次预测或计分中。
function readVariants(input) {
  const { detail, nanokaId, termNames, agent, skills } = input
  const levels = Object.values(detail.passive.level)
  const passives = levels.map(row => {
    const part = { name: detail.name, code_name: detail.code_name, passive: { level: [row] } }
    const items = extractAgentBuffItems({ ...input, detail: part }).items.map(collect)
    return { id: row.id, level: row.level, potential: row.potential, items }
  })
  const potentials = Object.values(detail.potential_detail ?? {}).filter(row => row.desc).map(row => {
    const choices = levels.filter(p => p.potential?.map(String).includes(String(row.id)))
    const active = choices.length ? choices : levels.filter(p => !p.potential?.length || p.potential.includes(0))
    const max = active.slice().sort((a, b) => b.level - a.level)[0]
    const sources = ['core', 'extra'].map((slot, n) => ({ slot, title: max?.name?.[n], text: max?.desc?.[n] ?? '' }))
    sources.push({ slot: 'potential-' + row.id, title: row.name, text: row.desc })
    const [core, extra, source] = prepareAgentSources(sources, termNames)
    const result = simplifyText({
      ...source, termNames, origin: 'nanoka:' + nanokaId + ':' + source.slot, selfNames: [detail.name, detail.code_name].filter(Boolean),
      agentId: agent.id, skills, emberMarkContext: { corePassiveText: core.sourceContext.rawText,
        extraPassiveText: extra.sourceContext.rawText, profession: agent.profession },
    })
    return { ...collect({ ...source, ...result }), level: row.level }
  })
  return { passives, potentials }
}

export function audit(directory, snapshot, { variants = false } = {}) {
  const read = name => JSON.parse(readFileSync(join(directory, name + '.json'), 'utf8'))
  const version = read('manifest').zzz.latest
  const index = read('character-index')
  const termNames = Object.fromEntries(Object.entries(read('noun')).filter(([, v]) => typeof v?.name === 'string')
    .map(([id, v]) => [id, v.name]))
  const { agents, skills } = snapshot
  const blocks = snapshotBlocks({ agents, skills, wengines: [] }).blocks.filter(b => b.effects.length)
  const used = new Set()
  const characters = Object.entries(index).map(([nanokaId, meta]) => {
    if (!/^\d+$/.test(nanokaId)) throw Error('无效角色 ID')
    const detail = read(nanokaId)
    if (String(detail.id) !== nanokaId || !detail.name || !detail.passive || !detail.talent ||
      !Object.values(detail.skill ?? {}).some(g => g.description?.length)) throw Error('详情不完整 ' + nanokaId)
    let local
    try {
      local = resolveLocalAgent({ agents, meta, detail, nanokaId })
    } catch (error) {
      if (!error.message.includes('本地角色表里找不到')) throw error
    }
    const agent = local ? { id: local.id, name: local.name, profession: local.profession }
      : { id: 'nanoka-' + nanokaId, name: detail.name, profession: Object.values(detail.weapon_type ?? {})[0] }
    if (used.has(agent.id)) throw Error('多条详情对应同一角色 ' + agent.id)
    used.add(agent.id)
    const input = { nanokaId, detail, termNames, agent, skills: skills.filter(s => s.agentId === agent.id) }
    const items = extractAgentBuffItems(input).items.map(collect)
    const rows = compareAgent(blocks.filter(b => b.doc.objectId === agent.id), items)
    const groups = Object.values(detail.skill)
    const skillsText = groups.flatMap(g => g.description ?? [])
    const descriptions = skillsText.filter(row => row.desc || row.description).length
    const parameters = skillsText.reduce((n, row) => n + (row.param?.length ?? 0), 0)
    return { nanokaId, name: agent.name, local: Boolean(local), descriptions, parameters, items, rows,
      ...(variants ? { variants: readVariants(input) } : {}) }
  })
  const items = characters.flatMap(c => c.items)
  const rows = characters.flatMap(c => c.rows)
  const sentences = items.flatMap(i => i.sentences)
  const clues = sentences.filter(s => s.clue)
  return {
    version, roster: characters.length,
    descriptions: characters.reduce((n, c) => n + c.descriptions, 0),
    parameters: characters.reduce((n, c) => n + c.parameters, 0),
    ...(variants ? {
      passiveLevels: characters.flatMap(c => c.variants.passives).length,
      potentialTexts: characters.flatMap(c => c.variants.potentials).length,
    } : {}),
    noLocal: characters.filter(c => !c.local).map(c => c.name),
    unmatchedLocal: agents.filter(a => !used.has(a.id)).map(a => a.name),
    items: items.length, sentences: sentences.length, predictions: items.flatMap(i => i.effects).filter(k => k.shape).length,
    clues: clues.length, noPrediction: clues.filter(s => !s.ready).length, noKeywords: clues.filter(s => !s.keywords).length,
    all: summarize(rows), primary: summarize(rows.filter(r => r.primary)),
    byKind: Object.fromEntries(['fixed', 'stacked', 'convert'].map(k => [k, summarize(rows.filter(r => r.expected.kind === k))])),
    characters,
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { details: { type: 'boolean' }, variants: { type: 'boolean' } } })
  if (positionals.length !== 1) throw Error('请提供同版本 Nanoka 离线目录')
  const snapshot = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
  const report = audit(positionals[0], snapshot, values)
  if (!values.details) delete report.characters
  console.log(JSON.stringify(report, null, values.details ? 0 : 2))
}
