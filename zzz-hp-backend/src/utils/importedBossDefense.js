/** 仅供怪物业务数据导入和旧库回填使用，计算器手填值沿用原值。 */
export const DEFENSE_BACKFILL = Object.freeze([
  Object.freeze({ from: 953, to: 952.8 }),
  Object.freeze({ from: 477, to: 476.2 }),
  Object.freeze({ from: 952, to: 952.8 }),
  Object.freeze({ from: 476, to: 476.2 }),
])

export function correctImportedBossDefense(value) {
  const number = Number(value)
  return DEFENSE_BACKFILL.find(({ from }) => from === number)?.to ?? value
}

/** Nanoka 提供原始数值，按库中一位小数的精度识别旧值。 */
export function roundNanokaDefense(value) {
  const number = Number(value)
  return Number.isFinite(number) ? correctImportedBossDefense(Math.round(number * 10) / 10) : 0
}
