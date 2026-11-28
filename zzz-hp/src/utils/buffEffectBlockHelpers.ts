import type { BuffEffect, BuffEffectBlock } from '@/types/calculator'
import { getEffectSkillTargets } from '@/utils/buffEffect'
import { damageTypesOf, sameDamageTypes } from '@/utils/buffDamageTypes'

/**
 * 效果块身份匹配（跨精炼同步同身份效果用）
 */
export function sameBuffEffectIdentity(a: BuffEffect, b: BuffEffect) {
  return (
    a.stat === b.stat &&
    a.kind === b.kind &&
    sameDamageTypes(damageTypesOf(a), damageTypesOf(b)) &&
    a.applyTarget === b.applyTarget &&
    a.skillTargetsPendingReview === b.skillTargetsPendingReview &&
    JSON.stringify(getEffectSkillTargets(a)) === JSON.stringify(getEffectSkillTargets(b))
  )
}

/** 精炼效果块：保证第一块默认名为 精N（不覆盖用户已改过的名字） */
export function ensureRefinementFirstBlockName(
  blocks: BuffEffectBlock[],
  rank: number,
): BuffEffectBlock[] {
  if (!blocks.length) return blocks
  const first = blocks[0]!
  const trimmed = first.name?.trim() ?? ''
  // 仅补空名或占位「效果块 / 效果块 N」；用户自定义名称一律保留
  if (!trimmed || /^效果块(\s*\d+)?$/.test(trimmed)) {
    first.name = `精${rank}`
  }
  if (typeof first.note !== 'string') first.note = ''
  return blocks
}
