/**
 * 离线诊断。按来源组留一，基础结果、仅展示建议、模拟采用分开计数。
 * node scripts/nanoka-buff-learning-report.mjs [--details]
 * 不加载管理员反馈、运行配置或数据库。不执行自动填入。
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'
import { normalizeSource, sourceDocument } from '../src/services/nanoka/nanokaBuffSamples.js'
import { buildLearningIndex, reviewBatch, scanSnapshot, suggest } from '../src/services/nanoka/nanokaBuffLearning.js'
import { compare, replay } from './nanoka-buff-replay.mjs'

function simulate(result, suggestions) {
  const effects = structuredClone(result.effects)
  const edits = []
  for (const diff of suggestions) {
    if (diff.state !== '待人工核对' || diff.proposed == null || diff.field === 'activation') continue
    const candidate = effects.find((item) => item.layerC?.id === diff.target)
    if (!candidate?.layerC || candidate.blocked || !candidate.recorded || !candidate.mapping.ok) continue
    // 单字段实验不能凭空创建缺少必要参数的叠层或转模。
    const e = candidate.layerC
    if (diff.field === 'kind' || (diff.field === 'value' && e.kind !== 'fixed') ||
        (['valuePerStack', 'maxStacks'].includes(diff.field) && e.kind !== 'stacked')) continue
    if (diff.field.startsWith('convert.')) {
      if (!e.convert) continue
      e.convert[diff.field.split('.')[1]] = diff.proposed
    } else e[diff.field] = diff.proposed
    edits.push({ target: diff.target, field: diff.field, from: diff.old, to: diff.proposed, rule: diff.version })
  }
  return { effects, edits }
}

export function evaluateLearning(snapshot, details = false) {
  const scan = scanSnapshot(snapshot)
  const index = buildLearningIndex(scan)
  const batch = reviewBatch(index)
  // 预测只收到原文、来源身份及同组排除标记。历史目标只在 replay 的比较阶段使用。
  const identity = new Map(scan.blocks.map(({ id, doc, group }) => [id, {
    kind: doc.kind, objectId: doc.objectId, slot: doc.slot, name: doc.name, group,
  }]))
  const base = replay(snapshot)
  const traces = []
  const simulated = replay(snapshot, (input, id) => {
    const result = simplifyText(input)
    const origin = identity.get(id)
    const doc = sourceDocument({ ...origin, raw: input.text })
    const current = result.effects.flatMap((item) => {
      if (!item.layerC) return []
      const sentence = result.sentences[item.unitIndex]?.rawSentence ?? ''
      const value = normalizeSource(sentence).text
      const matches = doc.fragments.filter((part) => part.text === value)
      return [{ ...item.layerC, sourceStart: matches.length === 1 ? matches[0].start : -1 }]
    })
    const { differences } = suggest(index, doc, current, origin.group, false)
    if (!differences.length) return result
    const { effects, edits } = simulate(result, differences)
    traces.push({ id, excluded: origin.group, edits, differences: differences.map((d) => ({
      start: d.start, end: d.end, field: d.field, old: d.old, proposed: d.proposed,
      state: d.state, sources: d.sources, rule: d.version,
    })) })
    return { effects }
  })
  const delta = compare(base, simulated)
  const predictions = traces.flatMap((r) => r.differences)
  const counts = (items, field) => Object.fromEntries(Object.entries(Object.groupBy(items, field)).map(([k, a]) => [k, a.length]))
  const summary = (report) => ({ all: report.all, primary: report.primary })
  return {
    snapshot: index.scan.snapshot, version: index.version, purpose: 'development-regression', automatic: false,
    grouping: scan.grouping, status: counts(scan.samples, (s) => s.status),
    refinements: counts(scan.blocks.flatMap((b) => b.columns ?? []), (c) => c.reason ?? '唯一数值列'),
    candidates: batch.filter((b) => b.eligible).length, review: batch.length,
    baseline: summary(base), suggestionsOnly: { ...summary(base), blocks: traces.length,
      fieldCounts: counts(predictions, (p) => p.state), changes: 0 },
    simulation: { ...summary(simulated), applied: traces.flatMap((t) => t.edits).length, delta },
    ...(details ? { batch, traces, samples: scan.samples.map(({ point, ...s }) => ({
      ...s, relation: point?.structure, numbers: point?.fragment.numbers,
    })) } : {}),
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { details: { type: 'boolean' } } })
  const snapshot = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
  const report = evaluateLearning(snapshot, values.details)
  console.log(JSON.stringify(report, null, 2))
  if (report.baseline.all.errors.length || report.simulation.all.errors.length) process.exitCode = 1
}
