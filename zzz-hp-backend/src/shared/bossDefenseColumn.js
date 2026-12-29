/** boss / boss_info.defense：一位小数精度（2026-12-01 口径：476.2 / 952.8 / 1588）。 */
export const DEFENSE_COLUMN_DECIMAL = 'DECIMAL(8,1)'
export const DEFENSE_COLUMN_COMMENT = '防御力（一位小数：476.2 / 952.8 / 1588）'

/**
 * 把 information_schema.COLUMNS 的查询结果整理成防御列信息。
 * @param {Record<string, unknown> | null | undefined} row
 */
export function normalizeDefenseColumnInfo(row) {
  if (!row) return null
  const dataType = String(row.dataType ?? row.DATA_TYPE ?? '').trim().toLowerCase()
  if (!dataType) return null
  const precision = row.numericPrecision ?? row.NUMERIC_PRECISION
  const scale = row.numericScale ?? row.NUMERIC_SCALE
  return {
    dataType,
    numericPrecision: precision == null ? null : Number(precision),
    numericScale: scale == null ? null : Number(scale),
  }
}

/**
 * 是否需要升级为至少 DECIMAL(8,1)。
 * 只看 `DATA_TYPE === 'decimal'` 会漏掉小数位为 0 的旧列（477 → 476.2 会被舍入成 476）。
 * @param {{ dataType: string, numericPrecision?: number | null, numericScale?: number | null } | null | undefined} column
 */
export function defenseColumnNeedsUpgrade(column) {
  if (!column) return false
  if (column.dataType !== 'decimal') return true
  const precision = Number(column.numericPrecision)
  const scale = Number(column.numericScale)
  return !(Number.isFinite(precision) && precision >= 8 && Number.isFinite(scale) && scale >= 1)
}

/** @param {ReturnType<typeof normalizeDefenseColumnInfo>} column */
export function defenseColumnTypeLabel(column) {
  if (!column) return null
  if (column.dataType !== 'decimal') return column.dataType
  const precision = Number.isFinite(column.numericPrecision) ? column.numericPrecision : '?'
  const scale = Number.isFinite(column.numericScale) ? column.numericScale : '?'
  return `decimal(${precision},${scale})`
}
