/**
 * 官方预设词条条目的版本化效果模板（`effect_json`）。
 *
 * 前端权威在 `zzz-hp/src/utils/affixEffectTemplate.ts`。这里只服务端回填 / 写库用，
 * 规则必须对得上：十格形态的 panel: 字段 → count；其余 panel:/gain: → effect spec。
 */

export const AFFIX_EFFECT_TEMPLATE_VERSION = 1

import { normalizeBuffScopes, normalizeBuffSkillTargets } from '../services/calculatorBuffService.js'

const PERCENT_OF_BASE_FIELDS = new Set(['anomalyControl', 'energyRegen'])

function normalizeScopeForSkillTargets(scope, targets, pendingReview) {
  const normalized = normalizeBuffScopes(scope)
  if (pendingReview || targets.length > 0) return normalized
  const withoutSkillMarker = normalized.filter((item) => item !== 'skill')
  return normalizeBuffScopes(withoutSkillMarker.length ? withoutSkillMarker : ['general'])
}

function conditionsFromEntry(entry) {
  const conditions = {}
  if (entry.applySituation) conditions.applySituation = entry.applySituation
  // 作用域**数组口径**（读时兼容单值字符串；含 general 只留 general）
  const topTargets = Array.isArray(entry.skillTargets) ? entry.skillTargets : undefined
  const topPending = entry.skillTargetsPendingReview === true
  const targets = topPending
    ? []
    : normalizeBuffSkillTargets(topTargets) ??
      normalizeBuffSkillTargets(entry.skillCategory
        ? [{ category: entry.skillCategory, subcategoryId: entry.skillSubcategoryId }]
        : [])
  if (entry.scope !== undefined) {
    conditions.scope = normalizeScopeForSkillTargets(entry.scope, targets, topPending)
  }
  if (topTargets !== undefined || topPending || entry.skillCategory) {
    conditions.skillTargets = targets
  }
  if (topPending) {
    conditions.skillTargetsPendingReview = true
  }
  return conditions
}

export function buildAffixEffectTemplate(entry) {
  const target = String(entry?.target ?? '').trim()
  const COUNT_FIELDS = new Set([
    'hpFlat',
    'hpPercent',
    'atkFlat',
    'atkPercent',
    'defFlat',
    'defPercent',
    'pen',
    'critRate',
    'critDmg',
  ])
  if (target.startsWith('panel:')) {
    const field = target.slice('panel:'.length)
    if (COUNT_FIELDS.has(field)) {
      return {
        version: AFFIX_EFFECT_TEMPLATE_VERSION,
        allocation: 'count',
        legacyTarget: target,
      }
    }
  }
  if (!target.startsWith('panel:') && !target.startsWith('gain:')) return null
  const field = target.slice(target.indexOf(':') + 1)
  if (!field) return null
  return {
    version: AFFIX_EFFECT_TEMPLATE_VERSION,
    allocation: 'effect',
    legacyTarget: target,
    spec: {
      version: 1,
      stat: field,
      operation: PERCENT_OF_BASE_FIELDS.has(field) ? 'percentOfBase' : 'add',
      stage: target.startsWith('gain:') ? 'combatPreConvert' : 'external',
      beneficiary: 'self',
      conditions: conditionsFromEntry(entry),
    },
  }
}

export function parseAffixEffectTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.version !== AFFIX_EFFECT_TEMPLATE_VERSION) return null
  if (typeof raw.legacyTarget !== 'string' || !raw.legacyTarget) return null
  if (raw.allocation === 'count') {
    return {
      version: AFFIX_EFFECT_TEMPLATE_VERSION,
      allocation: 'count',
      legacyTarget: raw.legacyTarget,
    }
  }
  if (raw.allocation !== 'effect' || !raw.spec || typeof raw.spec !== 'object') return null
  return {
    version: AFFIX_EFFECT_TEMPLATE_VERSION,
    allocation: 'effect',
    legacyTarget: raw.legacyTarget,
    spec: raw.spec,
  }
}
