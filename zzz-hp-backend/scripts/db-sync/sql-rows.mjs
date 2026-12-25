const mysqlEscapes = { n: '\n', r: '\r', t: '\t', b: '\b', 0: '\0', Z: '\x1a' }

export function sqlRows(text, table) {
  const statements = text.replace(/^[ \t]*--[^\n]*\n/gm, '')
  const start = /\b(?:INSERT(?: IGNORE)?|REPLACE)\s+INTO\s+\x60?(\w+)\x60?\s*\(([^)]+)\)\s+VALUES\s*/gi
  const literal = /'((?:[^'\\]|\\[\s\S]|'')*)'|(NULL\b|[-+]?\d+(?:\.\d+)?)/iy
  const rows = []

  for (const match of statements.matchAll(start)) {
    if (match[1].toLowerCase() !== table) continue
    const columns = match[2].split(',').map(column => column.trim().replace(/\x60/g, ''))
    let offset = match.index + match[0].length
    const skipSpace = () => {
      while (/\s/.test(statements[offset] ?? '')) offset++
    }

    do {
      if (statements[offset++] !== '(') throw new Error('无法读取 ' + table + ' 种子行')
      const row = {}
      for (const [index, column] of columns.entries()) {
        skipSpace()
        literal.lastIndex = offset
        const value = literal.exec(statements)
        if (!value) throw new Error('无法读取 ' + table + '.' + column + ' 的种子值')
        row[column] = value[1] === undefined
          ? (value[2].toUpperCase() === 'NULL' ? null : Number(value[2]))
          : value[1].replace(/''|\\([\s\S])/g, (escaped, symbol) =>
              escaped === "''" ? "'" : (mysqlEscapes[symbol] ?? symbol))
        offset = literal.lastIndex
        skipSpace()
        if (statements[offset++] !== (index === columns.length - 1 ? ')' : ',')) {
          throw new Error(table + ' 种子列数不符')
        }
      }
      rows.push(row)
      skipSpace()
      if (statements[offset] !== ',') break
      offset++
      skipSpace()
    } while (true)
  }
  if (rows.length === 0) throw new Error('找不到 ' + table + ' 种子行')
  return rows
}
