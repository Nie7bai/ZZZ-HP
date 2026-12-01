/** 代理人 60 级防御区常数 */
export const DEFENSE_LEVEL_CONSTANT = 794

/**
 * 危局常用对照防御。
 *
 * 2026-12-01 需求方改为精确值 952.8（原 953），与前端预设档位一致。
 * 标识符与接口字段名（`hp_converted_953` 等）沿用历史命名，值以本常量为准。
 */
export const REFERENCE_DEFENSE_953 = 952.8

/**
 * 将给定防御下的血量换算为参照防御（952.8）时的等效血量。
 * 按同等有效血量：HP × (794 + DEF) / (794 + 参照防御)
 */
export function convertHpToDefense953(
  hp,
  defense,
  levelConstant = DEFENSE_LEVEL_CONSTANT,
  referenceDefense = REFERENCE_DEFENSE_953,
) {
  const hpValue = Number(hp)
  const defValue = Number(defense)
  if (!Number.isFinite(hpValue) || hpValue < 0) return 0
  if (!Number.isFinite(defValue) || defValue < 0) return hpValue
  return (hpValue * (levelConstant + defValue)) / (levelConstant + referenceDefense)
}

export function roundConvertedHp(value) {
  return Math.round(Number(value) || 0)
}
