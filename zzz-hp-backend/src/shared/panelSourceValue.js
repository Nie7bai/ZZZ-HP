/** 面板原始值。空输入与明确录入的 0 必须区分。 */
export function readPanelSourceValue(raw) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

/** 局外词条和局内增益各自用于按角色基础值折算的键。 */
export const panelPercentFields = /** @type {const} */ (['anomalyControl', 'energyRegen', 'impact'])
export const gainPercentFields = /** @type {const} */ (['anomalyControlPercent', 'energyRegen', 'impactPercent'])
