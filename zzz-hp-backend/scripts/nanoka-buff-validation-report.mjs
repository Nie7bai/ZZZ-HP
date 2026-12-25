/**
 * 只读基线。使用冻结的本地快照，不从部署环境载入管理员资料。
 * node --permission --allow-fs-read=* scripts/nanoka-buff-validation-report.mjs [--details]
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { scanSnapshot, buildLearningIndex } from '../src/services/nanoka/nanokaBuffLearning.js'
import { algorithmVersion, validationCatalog, scoreFixed } from '../src/services/nanoka/nanokaBuffValidation.js'
import { evaluateLearning } from './nanoka-buff-learning-report.mjs'

export function validationReport(snapshot, details = false) {
  const scan = scanSnapshot(snapshot)
  const index = buildLearningIndex(scan)
  const { cards, active, suspended } = validationCatalog(index)
  const history = evaluateLearning(snapshot)
  const lists = Object.fromEntries(['可启用', '缺少证据', '有冲突', '超出表达能力'].map((label) => {
    const rows = cards.filter((card) => card.status === label)
    return [label, { total: rows.length, ...(details ? { rows } : {}) }]
  }))
  const issues = scan.samples.filter((s) => s.status === '待核' || s.status === '特殊处理')
  const gaps = Object.entries(Object.groupBy(issues, (s) => s.reason)).map(([reason, records]) => ({
    reason, effects: records.length, objects: new Set(records.map((s) => s.source)).size,
  }))
  return {
    algorithm: algorithmVersion(), snapshot: scan.snapshot, candidates: index.version,
    purpose: '离线历史回归与证据缺口，不包含部署中的管理员反馈或独立验收资料',
    lists, gaps, active: active.size, suspended, history: {
      ...history.baseline, suggested: history.suggestionsOnly.fieldCounts,
      simulatedEdits: history.simulation.applied, simulatedChanges: history.simulation.delta,
    },
    acceptance: { evidence: 0, positive: 0, negative: 0, verifiedImprovements: 0,
      scores: scoreFixed([]), reason: '独立样本为空，准确率与召回率均不可评估' },
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { details: { type: 'boolean' } } })
  const snapshot = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
  const report = validationReport(snapshot, values.details)
  console.log(JSON.stringify(report, null, 2))
  if (report.history.all.errors.length || report.history.simulatedChanges.lost.length ||
    report.active || report.lists['可启用'].total) process.exitCode = 1
}
