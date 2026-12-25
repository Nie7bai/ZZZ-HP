import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { keysOf, tables } from './catalog.mjs'

// 只消除存储表示差别。缺失、空值、零值和数组顺序仍有各自的含义。
function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]))
  }
  return value
}
export const digest = data => createHash('sha256').update(JSON.stringify(stable(data))).digest('hex')
export function keyFor(table, row) {
  const parts = keysOf(table).map(k => row[k])
  if (parts.some(k => k == null || k === '')) throw new Error(table + ' 缺少业务主键')
  return JSON.stringify(parts)
}

const jsonText = new Set(['members', 'skill_types', 'intrinsic_multipliers'])
function columnValue(table, k, value) {
  if (value == null) return value
  const type = tables[table].fields[k]
  if (type.startsWith('decimal')) {
    const number = Number(value)
    if (!Number.isFinite(number)) throw new Error(table + '.' + k + ' 数值不合法')
    return number
  }
  if (type.startsWith('json') || jsonText.has(k)) {
    const doc = typeof value === 'string' ? JSON.parse(value) : value
    if (table === 'character' && k === 'raw_json') {
      const { updatedAt, ...data } = doc
      return data
    }
    return doc
  }
  return value
}

function keyed(table, rows) {
  const map = new Map()
  for (const row of rows) {
    const id = keyFor(table, row)
    if (map.has(id)) throw new Error(table + ' 重复业务主键 ' + id)
    map.set(id, Object.fromEntries(tables[table].columns.map(k => [k, columnValue(table, k, row[k])])))
  }
  return map
}

export function inspect(expected, actual) {
  const report = {}, actions = [], local = {}, target = {}
  for (const table of Object.keys(tables)) {
    const want = keyed(table, expected[table])
    const have = keyed(table, actual[table])
    const result = { source: want.size, database: have.size, missing: [], extra: [], changed: [] }
    for (const [id, row] of want) {
      if (!have.has(id)) {
        result.missing.push(id)
        actions.push({ table, kind: 'insert', row })
        continue
      }
      const current = have.get(id)
      const fields = Object.keys(row).filter(k => !isDeepStrictEqual(current[k], row[k]))
      if (!fields.length) continue
      result.changed.push({ key: id, fields })
      actions.push({ table, kind: 'update', row, fields })
    }
    for (const [id, row] of have) {
      if (want.has(id)) continue
      result.extra.push(id)
      actions.push({ table, kind: 'delete', row })
    }
    report[table] = result
    local[table] = Object.fromEntries(have)
    target[table] = Object.fromEntries(want)
  }
  return { tables: report, actions, actualHash: digest(local), expectedHash: digest(target) }
}

export function decide({ differences, lastVerified, empty, accept, confirmation }) {
  if (!differences) return 'current'
  if (accept) {
    if (accept !== confirmation) throw new Error('差异确认码已变化，请重新核对')
    return 'confirmed'
  }
  return empty || lastVerified ? 'safe' : 'conflict'
}
