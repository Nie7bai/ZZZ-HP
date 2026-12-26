import type { Skill } from '@/types/calculator'
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import { stableJson, skillDefinitionFingerprint } from '@shared/personalSkill.js'

const SCHEME_KEY_PREFIX = 's:'

function normFolder(folder: string): string {
  if (!folder) return ''
  let next = String(folder).replace(/\\/g, '/')
  if (next === '/' || next === '') return ''
  if (next[0] !== '/') next = '/' + next
  return next.replace(/\/+$/, '')
}

function schemePath(folder: string, name: string): string {
  const dir = normFolder(folder)
  const trimmed = (name || '').trim()
  if (dir === '') return '/' + trimmed
  return dir + '/' + trimmed
}

export function schemeStorageKey(folder: string, name: string): string {
  return SCHEME_KEY_PREFIX + schemePath(folder, name)
}

/** 自建招式比较复用方案校验的定义指纹，包含私有归属。 */
export function skillFingerprint(skill: Skill): string {
  return skillDefinitionFingerprint(skill)
}

export function schemeContentFingerprint(entry: DamageCalcHistoryEntry): string {
  const rest: Partial<DamageCalcHistoryEntry> = { ...entry }
  delete rest.id
  delete rest.savedAt
  delete rest.order
  delete rest.name
  delete rest.origin
  delete rest.sharedPresetId
  return stableJson(rest)
}

export function uniqueSchemeName(existing: Set<string>, desired: string): string {
  if (!existing.has(desired)) return desired
  let candidate = `${desired}-复制`
  if (!existing.has(candidate)) return candidate
  let i = 2
  candidate = `${desired}-复制${i}`
  while (existing.has(candidate)) {
    i++
    candidate = `${desired}-复制${i}`
  }
  return candidate
}
