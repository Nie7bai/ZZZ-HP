/**
 * 只读审计：全库 JSON 列里是否还有退役的招式字段。
 * 只打印表名与行数，不写库。
 *
 * 用法：node scripts/audit-legacy-skill-fields.mjs
 */
import pool from '../src/config/db.js'

const RETIRED = [
  'skillSubcategories',
  'followUpSkillRules',
  'buffAnchorId',
  'buff_anchor_id',
  'skillCategory',
  'skillSubcategoryId',
  'subcategoryId',
  'countsAsFollowUp',
]

function findRetiredKeys(value) {
  const found = new Set()
  const stack = [value]
  while (stack.length) {
    const node = stack.pop()
    if (!node || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      node.forEach((item) => stack.push(item))
      continue
    }
    for (const [key, child] of Object.entries(node)) {
      if (RETIRED.includes(key)) found.add(key)
      if (child && typeof child === 'object') stack.push(child)
    }
  }
  return found
}

const [tables] = await pool.query('SHOW TABLES')
let offenders = 0
for (const table of tables.map((row) => Object.values(row)[0])) {
  let rows
  let columns
  try {
    ;[rows] = await pool.query(`SELECT * FROM \`${table}\``)
    ;[columns] = await pool.query(`SHOW COLUMNS FROM \`${table}\``)
  } catch {
    continue
  }
  if (!rows.length) continue
  const jsonColumns = columns
    .filter((column) => /json/i.test(String(column.Type)))
    .map((column) => column.Field)
  if (!jsonColumns.length) continue

  let badRows = 0
  const keys = new Set()
  for (const row of rows) {
    let rowBad = false
    for (const column of jsonColumns) {
      let value = row[column]
      if (value == null) continue
      if (typeof value === 'string') {
        try {
          value = JSON.parse(value)
        } catch {
          continue
        }
      }
      const found = findRetiredKeys(value)
      if (!found.size) continue
      rowBad = true
      found.forEach((key) => keys.add(`${column}.${key}`))
    }
    if (rowBad) badRows += 1
  }
  if (!badRows) continue
  offenders += badRows
  console.log(`${table}: ${badRows}/${rows.length} 行 → ${[...keys].join(', ')}`)
}

console.log(offenders === 0 ? '✅ 全库 JSON 列无退役字段' : `❌ 仍有 ${offenders} 行待迁移`)
await pool.end()
process.exitCode = offenders === 0 ? 0 : 1
