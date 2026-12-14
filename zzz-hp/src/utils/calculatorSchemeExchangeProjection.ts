import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'

export interface SchemeExchangeProjection {
  schemes: Record<string, DamageCalcHistoryEntry>
  currentId: string | null
  renamed: { folder: string; name: string; exportedName: string }[]
}

/** 交换包仍使用 v4/v5 的路径键；本机 UUID 只用于选择这次应导出的行。 */
export function projectLocalSchemesForExchange(
  selected: Record<string, DamageCalcHistoryEntry>,
  currentId: string | null,
  keyFor: (folder: string, name: string) => string,
): SchemeExchangeProjection {
  const schemes: Record<string, DamageCalcHistoryEntry> = {}
  const rows = Object.entries(selected)
  const reserved = new Set(rows.map(([, row]) => keyFor(row.folder, row.name)))
  const used = new Set<string>()
  const renamed: SchemeExchangeProjection['renamed'] = []
  let exportedCurrent: string | null = null
  for (const [localId, row] of rows) {
    let name = row.name
    let key = keyFor(row.folder, name)
    if (used.has(key)) {
      let suffix = 2
      do {
        name = `${row.name} (${suffix++})`
        key = keyFor(row.folder, name)
      } while (used.has(key) || reserved.has(key))
      renamed.push({ folder: row.folder, name: row.name, exportedName: name })
    }
    used.add(key)
    schemes[key] = { ...row, id: key, name }
    if (currentId === localId) exportedCurrent = key
  }
  return { schemes, currentId: exportedCurrent, renamed }
}
