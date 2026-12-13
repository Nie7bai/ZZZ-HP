/** 代理人 60 级防御区常数 */
export const DEFENSE_LEVEL_CONSTANT = 794

/**
 * 危局常用对照防御。
 *
 * 2026-12-01 需求方改为精确值 952.8（原 953），与 `enemyInputPresets.ts` 的高防档位一致。
 * 标识符与接口字段名（`hp_converted_953` 等）沿用历史命名，值以本常量为准。
 */
export const REFERENCE_DEFENSE_953 = 952.8

/**
 * 界面上的换算文案：跟着 `REFERENCE_DEFENSE_953` 走，别在模板里写死数字。
 * 952.8 与 1382.8 在小数位上不同，写死过一次就会出现「标签 953、实际按 952.8 算」。
 */
export const HP_CONVERTED_LABEL = `${REFERENCE_DEFENSE_953}防御换算`

/** 表格 / 徽标里的短标签（与 `HP_CONVERTED_LABEL` 同源） */
export const HP_CONVERTED_TAG = String(REFERENCE_DEFENSE_953)

/**
 * 将给定防御下的血量换算为参照防御（952.8）时的等效血量。
 * 按同等有效血量：HP × (794 + DEF) / (794 + 参照防御)
 */
export function convertHpToDefense953(
  hp: number,
  defense: number,
  levelConstant = DEFENSE_LEVEL_CONSTANT,
  referenceDefense = REFERENCE_DEFENSE_953,
): number {
  const hpValue = Number(hp)
  const defValue = Number(defense)
  if (!Number.isFinite(hpValue) || hpValue < 0) return 0
  if (!Number.isFinite(defValue) || defValue < 0) return hpValue
  return (hpValue * (levelConstant + defValue)) / (levelConstant + referenceDefense)
}

export function roundConvertedHp(value: number): number {
  return Math.round(value)
}
