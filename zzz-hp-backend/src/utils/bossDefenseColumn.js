/** 运行时和独立迁移共用。列升级只保证可保存小数，不推断存量数值的来源。 */
export const DEFENSE_TABLES = Object.freeze(['boss', 'boss_info'])

export async function readDefenseColumn(db, table) {
  const [rows] = await db.query(
    `SELECT DATA_TYPE AS dataType, NUMERIC_SCALE AS scale
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'defense'`,
    [table],
  )
  if (!rows.length) return null
  const type = String(rows[0].dataType).toLowerCase()
  const scale = rows[0].scale == null ? null : Number(rows[0].scale)
  const needsUpgrade = type !== 'decimal' || !(scale >= 1)
  if (needsUpgrade) {
    if (!['tinyint', 'smallint', 'mediumint', 'int', 'bigint'].includes(type) && !(type === 'decimal' && scale === 0)) {
      throw new Error(`无法安全升级 ${table}.defense，列类型为 ${type}`)
    }
    // DECIMAL(8,1) 只有七位整数。即使 MySQL 允许截断，也不能静默修改原有值。
    const [overflow] = await db.query(
      'SELECT 1 FROM ?? WHERE defense IS NULL OR defense <= -10000000 OR defense >= 10000000 LIMIT 1',
      [table],
    )
    if (overflow.length) throw new Error(`${table}.defense 存在空值或超出 DECIMAL(8,1) 的值`)
  }
  return { type, scale, needsUpgrade }
}

export async function upgradeDefenseColumn(db, table, column) {
  if (!column?.needsUpgrade) return
  await db.query(
    `ALTER TABLE ?? MODIFY COLUMN defense DECIMAL(8,1) NOT NULL DEFAULT 0
     COMMENT '防御力（一位小数：476.2 / 952.8 / 1588）'`,
    [table],
  )
}
