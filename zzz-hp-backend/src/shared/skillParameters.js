/** 原样保留来源单位，缺值不能变成零。 */
export const parameterFields = {
  stunRatio: 'stun_ratio',
  stunRatioGrowth: 'stun_ratio_growth',
  spRecovery: 'sp_recovery',
  spRecoveryGrowth: 'sp_recovery_growth',
  rpRecovery: 'rp_recovery',
  rpRecoveryGrowth: 'rp_recovery_growth',
}

/** @param {any} value */
export function normalizeSkillParameters(value) {
  if (value == null) return null
  if (typeof value === 'string') value = JSON.parse(value)
  if (!['collected', 'missing', 'multiple', 'unmatched', 'manual', 'changed'].includes(value?.status)) {
    throw new Error('招式采集状态无效')
  }
  const fields = Object.keys(parameterFields).map(key => {
    const raw = value[key]
    if (raw == null || raw === '') return [key, null]
    if (!Number.isFinite(raw)) throw new Error('招式参数必须为有限数值或留空')
    return [key, raw]
  })
  return { status: value.status, ...Object.fromEntries(fields) }
}

/** @param {any} value */
export function parameterSignature(value) {
  return value == null ? null : JSON.stringify(normalizeSkillParameters(value))
}
