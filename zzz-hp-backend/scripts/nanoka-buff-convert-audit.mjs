/**
 * 只读两份 nanoka-buff-replay.mjs --details 的结果，逐项解释转模差异。
 * node scripts/nanoka-buff-convert-audit.mjs before.json after.json
 * 保留原报告的严格匹配。近似项只供排查，不能用于学习、改分或生成增益。
 */
import { readFileSync } from 'node:fs'
import { compare } from './nanoka-buff-replay.mjs'

const conversionFields = ['from', 'panelSource', 'initialBase', 'ratioPercent', 'cap', 'defaultBase',
  'ratioLevelSource', 'ratioPercentPerLevel', 'capPerLevel']
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function differences(expected, actual) {
  const fields = conversionFields.filter((_, i) => expected.value[i] !== actual.value[i])
  const scope = Object.keys(expected).filter((k) => k !== 'value' && !same(expected[k], actual[k]))
  return [...fields, ...scope]
}

function reason(fields) {
  if (fields.length === 1 && fields[0] === 'defaultBase') return '仅默认输入值'
  if (fields.every((f) => f === 'defaultBase' || f === 'panelSource')) return '取值面板或兼有默认值差异'
  if (fields.some((f) => conversionFields.includes(f) && f !== 'panelSource' && f !== 'defaultBase')) return '来源、门槛、比例或上限有差异'
  return '受益范围或触发条件有差异'
}

function inspectRow(row) {
  // 先锁定回放中已有的精确配对。剩余项按同属性、同来源、元素与差异字段数排序，
  // 优先分配最接近的候选。一次只解释一条，尤其不能用一条预测解释多个元素或档位。
  const used = new Set(row.matches.map((m) => m.prediction))
  const results = new Map()
  for (const { index, prediction } of row.matches) {
    if (row.expected[index].kind === 'convert') results.set(index, { reason: '一致', prediction, fields: [] })
  }
  const pairs = []
  for (const [index, e] of row.expected.entries()) {
    if (e.kind !== 'convert' || results.has(index)) continue
    for (const [prediction, p] of row.actual.entries()) {
      if (used.has(prediction) || p.kind !== 'convert' || p.stat !== e.stat) continue
      const fields = differences(e, p)
      const rank = (fields.includes('from') ? 32 : 0) + (fields.includes('elements') ? 16 : 0) +
        (fields.includes('team') ? 8 : 0) + fields.length
      pairs.push({ index, prediction, fields, rank })
    }
  }
  pairs.sort((a, b) => a.rank - b.rank || a.index - b.index || a.prediction - b.prediction)
  for (const { index, prediction, fields } of pairs) {
    if (results.has(index) || used.has(prediction)) continue
    used.add(prediction)
    results.set(index, { reason: reason(fields), prediction, fields, candidate: row.actual[prediction] })
  }
  return results
}

const counts = (items) => Object.fromEntries(Object.entries(Object.groupBy(items, (r) => r.reason))
  .map(([key, group]) => [key, group.length]))

export function auditConversions(before, after) {
  compare(before, after) // 拒绝口径、快照或历史效果不同的报告
  const old = new Map(before.rows.map((row) => [row.id, row]))
  const items = []
  for (const row of after.rows) {
    const prior = old.get(row.id)
    if (prior.error || row.error) throw Error('解析异常，不能按无候选统计 ' + row.id)
    const a = inspectRow(prior)
    const b = inspectRow(row)
    for (const [index, expected] of row.expected.entries()) {
      if (expected.kind !== 'convert') continue
      items.push({
        id: row.id, index, expected, primary: row.primary,
        before: a.get(index) ?? { reason: '没有可配对的同属性转模' },
        after: b.get(index) ?? { reason: '没有可配对的同属性转模' },
      })
    }
  }
  const unmatched = items.filter((item) => item.before.reason !== '一致')
  return {
    snapshot: after.snapshot, conversionFields, total: items.length,
    before: counts(items.map((item) => item.before)), after: counts(items.map((item) => item.after)),
    priorMisses: counts(unmatched.map((item) => item.after)),
    lost: items.filter((i) => i.before.reason === '一致' && i.after.reason !== '一致').map((i) => [i.id, i.index]),
    items,
  }
}

if (import.meta.main) {
  const files = process.argv.slice(2)
  if (files.length !== 2) throw Error('需要两份含 --details 的回放报告')
  console.log(JSON.stringify(auditConversions(...files.map((file) => JSON.parse(readFileSync(file, 'utf8')))), null, 2))
}
