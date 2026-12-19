import type { AttributeComparison } from '@/utils/affixAttributeLimits'

/** 只筛选额外提醒。用户主动设置的约束用 comparison.rows 原样展示。 */
export function visibleAttributeWarnings(
  warnings: AttributeComparison['rows'] = [],
  limits: AttributeComparison['rows'] = [],
) {
  return warnings.filter(
    (warning) =>
      (warning.before != null || warning.after != null) &&
      !limits.some((limit) => !limit.eventId && limit.key === warning.key),
  )
}
