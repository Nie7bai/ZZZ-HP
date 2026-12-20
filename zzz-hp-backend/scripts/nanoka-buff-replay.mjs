/**
 * 离线回放。只读项目快照，解析输入不带历史效果。输出的是结构一致性，不是准确率。
 * node scripts/nanoka-buff-replay.mjs [--details] [--compare 上一次的明细.json]
 * --details 结果可重定向到仓库外。相同快照与口径才能比较。
 */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { normalizeEffectApplyTarget, normalizeEffectConditionsForStat } from '../src/utils/buffEffectConditions.js'

const distinct = (values) => [...new Set(values)].sort()
const sorted = (values) => Array.isArray(values) ? distinct(values) : []
const signature = (value) => createHash('sha256').update(value).digest('hex')

// 不比较原始 id、展示分组、备注、默认层数与开关。旧 scope 与新版条件按正式口径归一。
function structure(effect) {
  const e = effect
  const c = e.convert ?? {}
  const value = e.kind === 'convert'
    ? [c.from, c.panelSource, c.initialBase ?? 0, c.ratioPercent, c.cap ?? null, c.defaultBase ?? null,
      c.ratioLevelSource ?? null, c.ratioPercentPerLevel ?? 0, c.capPerLevel ?? 0]
    : e.kind === 'stacked' ? [e.valuePerStack, e.maxStacks] : e.value
  return {
    stat: e.stat, kind: e.kind, value,
    target: normalizeEffectApplyTarget(e.applyTarget),
    situation: e.applySituation || 'global',
    elements: sorted(e.elementFilter),
    damage: sorted(normalizeEffectConditionsForStat(e.conditions, e.scope, e.stat)?.damageTypes),
    skills: sorted(e.skillTargets?.map((t) => [t.kind, t.skillId, t.skillType].join('.'))),
    pendingSkills: Boolean(e.skillTargetsPendingReview),
    profession: e.applyProfession || null, teammates: sorted(e.teammateProfessions),
    team: e.teamProfession ? [e.teamProfession, e.teamProfessionValues ?? null, e.teamProfessionMinCount ?? null] : null,
  }
}

function evaluateBlock({ block, input, id, primary, parser }) {
  const expected = block.effects.map(structure)
  let keywords
  try {
    keywords = parser(input).effects
  } catch (error) {
    return { id, primary, expected, error: error.message, actual: [], matches: [] }
  }
  const actual = keywords
    .filter((k) => k.recorded && k.layerC && k.mapping.ok && k.anchors.ok && !k.anchors.pendingTargets?.length && !k.blocked)
    .map((k) => ({ ...structure(k.layerC), missing: k.unableSlots ?? [] }))
  // 一条预测最多抵一条历史记录。相同结构优先配没有缺失标记的候选。
  const remaining = actual.map(({ missing, ...fields }, index) => ({ index, key: JSON.stringify(fields), missing }))
    .sort((a, b) => a.missing.length - b.missing.length)
  const matches = []
  expected.forEach((effect, index) => {
    const key = JSON.stringify(effect)
    const pos = remaining.findIndex((candidate) => candidate.key === key)
    if (pos >= 0) matches.push({ index, prediction: remaining.splice(pos, 1)[0].index })
  })
  return { id, primary, expected, actual, matches }
}

function summarize(rows) {
  const count = (field) => rows.reduce((n, row) => n + row[field].length, 0)
  const byKind = {}
  for (const kind of ['fixed', 'stacked', 'convert']) {
    const expected = rows.flatMap((r) => r.expected).filter((e) => e.kind === kind).length
    const matched = rows.reduce((n, r) => n + r.matches.filter((m) => r.expected[m.index].kind === kind).length, 0)
    byKind[kind] = { expected, matched }
  }
  return {
    blocks: rows.length, expected: count('expected'), predictions: count('actual'), matched: count('matches'),
    withoutMissing: rows.reduce((n, r) => n + r.matches.filter((m) => !r.actual[m.prediction].missing.length).length, 0),
    exactBlocks: rows.filter((r) => r.matches.length === r.expected.length && r.actual.length === r.expected.length).length,
    byKind,
    errors: rows.filter((r) => r.error).map(({ id, error }) => ({ id, error })),
  }
}

// 仅在主对照集内合并同对象、换名换数值后正文相同的来源。不能按效果条数投票。
function groupSources(rows) {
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

// 只列出同块、限制完全相同的全队正值和自身等额反向项。保持原始结构得分不变。
function checkCompensation({ expected, actual }) {
  const key = ({ value, target, missing, ...fields }) => JSON.stringify(fields)
  const used = new Set()
  const results = []
  expected.forEach((team, i) => {
    if (team.kind !== 'fixed' || team.target !== 'team' || !(team.value > 0)) return
    const self = expected.findIndex((item, j) => !used.has(j) && item.target === 'self' &&
      item.value === -team.value && key(team) === key(item))
    if (self === -1) return
    used.add(self)
    const candidates = actual.filter((item) => key(team) === key(item))
    const owner = candidates.filter((item) => item.target !== 'teammates').reduce((sum, item) => sum + item.value, 0)
    const others = candidates.filter((item) => item.target !== 'self').reduce((sum, item) => sum + item.value, 0)
    results.push({ pair: [i, self], expected: [0, team.value], actual: [owner, others],
      matched: owner === 0 && others === team.value })
  })
  return results
}

const originalText = (note) => (note ?? '').split('\n').filter((s) => !/^\s*\[关键字\]/.test(s))
  .join('\n').replace(/^原文[：:]\s*/gm, '').trim()

export function replay(snapshot, parser = simplifyText) {
  const rows = []
  const excluded = { empty: 0, noNumbers: 0, higherRanks: 0, marked: 0 }
  const exclusions = []
  const compensation = []
  const skills = Object.groupBy(snapshot.skills, (s) => s.agentId)
  for (const type of ['agent', 'wengine']) {
    const agent = type === 'agent'
    for (const obj of agent ? snapshot.agents : snapshot.wengines) {
      const slots = agent ? obj.mindscapeBuffs : [obj.fixedBuffs, ...obj.refinementBuffs]
      const agentSkills = agent ? skills[obj.id] ?? [] : []
      const corePassiveText = agent ? originalText(slots[0]?.effectBlocks.find((b) => b.name.includes('核心'))?.note) : ''
      slots.forEach((slot, i) => slot.effectBlocks.forEach((block, j) => {
        const id = [type, obj.id, i, j].join('/')
        const exclude = (reason) => {
          excluded[reason]++
          exclusions.push({ id, reason })
        }
        if (!block.effects.length) return exclude('empty')
        const raw = block.note ?? ''
        const body = originalText(raw)
        if (!/\d/.test(body)) return exclude('noNumbers')
        const marked = raw.includes('[关键字]') || /nanoka/i.test(block.id) ||
          block.effects.some((e) => /nanoka/i.test(String(e.origin) + e.id))
        const higher = !agent && i > 1
        if (higher) exclude('higherRanks')
        else if (marked) exclude('marked')
        const primary = !higher && !marked
        const input = {
          text: body,
          selfNames: agent ? [obj.name] : ['装备者', obj.name],
          agentId: agent ? obj.id : '', skills: agentSkills,
          emberMarkContext: agent ? { profession: obj.profession, skills: agentSkills, corePassiveText } : {},
        }
        const result = evaluateBlock({ id, primary, input, block, parser })
        result.object = [type, obj.id].join('/')
        result.textPattern = signature(body.split(obj.name).join('主体')
          .replace(/[\s，；·。！？：、「」,;!?“”【】‘’"']/g, '').replace(/\d+(?:\.\d+)?/g, '#'))
        for (const check of checkCompensation(result)) compensation.push({ id, ...check })
        rows.push(result)
      }))
    }
  }
  const primary = rows.filter((r) => r.primary)
  const { objects, groups, duplicates } = groupSources(primary)
  return {
    protocol: 1, snapshot: signature(JSON.stringify(snapshot)), excluded,
    usage: 'development-regression', holdoutGroups: [],
    all: summarize(rows), primary: { objects, groups, duplicateTexts: duplicates.length, ...summarize(primary) },
    compensation, duplicates, exclusions, rows,
  }
}

export function compare(before, current) {
  if (before.protocol !== current.protocol || before.snapshot !== current.snapshot || !Array.isArray(before.rows)) {
    throw Error('需要相同口径和快照的 --details 报告')
  }
  const added = [], lost = [], changed = []
  const previous = new Map(before.rows.map((r) => [r.id, r]))
  if (previous.size !== current.rows.length) throw Error('效果块数量不一致')
  for (const row of current.rows) {
    const old = previous.get(row.id)
    if (!old || JSON.stringify(old.expected) !== JSON.stringify(row.expected)) throw Error('历史记录不一致 ' + row.id)
    if (JSON.stringify(old.actual) !== JSON.stringify(row.actual) || old.error !== row.error) changed.push(row.id)
    row.expected.forEach((effect, index) => {
      const was = old.matches.some((m) => m.index === index)
      const now = row.matches.some((m) => m.index === index)
      if (was !== now) (now ? added : lost).push([row.id, index, effect.stat])
    })
  }
  return { added, lost, changed }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { details: { type: 'boolean' }, compare: { type: 'string' } } })
  const data = readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8')
  const report = replay(JSON.parse(data))
  const sources = ['nanokaBuffExtractor.js', 'nanokaBuffScaling.js']
  const files = sources.map((name) => {
    try {
      return [name, signature(readFileSync(new URL('../src/services/nanoka/' + name, import.meta.url)))]
    } catch (err) {
      if (err.code === 'ENOENT' && name === 'nanokaBuffScaling.js') return [name, null]
      throw err
    }
  })
  report.parser = Object.fromEntries(files)
  if (values.compare) {
    const delta = compare(JSON.parse(readFileSync(values.compare, 'utf8')), report)
    report.delta = { added: delta.added.length, lost: delta.lost.length, changed: delta.changed.length, regressions: delta.lost }
    if (values.details) report.changes = delta
  }
  if (!values.details) {
    delete report.rows
    delete report.duplicates
    delete report.exclusions
  }
  console.log(JSON.stringify(report, null, 2))
  if (report.all.errors.length) process.exitCode = 1
}
