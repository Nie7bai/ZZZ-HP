import { AGENT_ELEMENTS, type AgentElement } from '@/constants/agentElements'
import {
  AFFIX_PRESET_GROUPS,
  createPresetAffixLibraryEntries,
  type AffixLibraryEntry,
  type AffixLibraryGroup,
} from '@/utils/affixLibrary'

export const GAME_AFFIX_STORAGE_KEY = 'zzz-hp-game-affix-rules-v1'
export const GAME_AFFIX_EXTRA_COST_DEFAULT = 1
export const GAME_PAID_SUBSTAT_TAX = 5
export const GAME_AFFIX_SUBSTAT_ENTRY_CAP_DEFAULT = 30

export const FIFTH_BONUS_ID = 'main:slot5:dmgBonus'
export function fifthBonusId(element: AgentElement) {
  return FIFTH_BONUS_ID + ':' + element
}

// 词条库的启停开关沿用旧 ID。只在重建配装和读回它的结果时展开，避免生成多个通用面板增量。
export function expandFifthCandidates(entries: AffixLibraryEntry[], owner?: string, active?: ReadonlySet<AgentElement>) {
  const elements = AGENT_ELEMENTS.filter(element => !active || active.has(element))
    .sort((a, b) => Number(b === owner) - Number(a === owner))
  return entries.flatMap(entry => entry.id === FIFTH_BONUS_ID
    ? elements.map(element => ({ ...entry, id: fifthBonusId(element), label: element + entry.label }))
    : [entry])
}

export function createGameAffixLibraryEntries(): AffixLibraryEntry[] {
  return createPresetAffixLibraryEntries().map((entry) => {
    if (entry.group !== '副词条') return { ...entry }
    return { ...entry, cap: GAME_AFFIX_SUBSTAT_ENTRY_CAP_DEFAULT }
  })
}
export function createGameAffixGroups(maxTotalRolls: number): AffixLibraryGroup[] {
  const substatCap = Math.max(0, Math.round(maxTotalRolls))
  return AFFIX_PRESET_GROUPS.map((group) => {
    if (group.name === '副词条') return { ...group, cap: substatCap }
    // 2 件套 / 4 / 5 / 6 号位：额度锁 1，且**不消耗总词条数**（2026-09-18 用户方案「给 2456 都加上」）——
    // 用户只看副词条数，主属性 / 套装买了不该从那个数里扣；冲突条目的额外 x 仍照扣（见 affixLibrary 的字段注释）。
    if (group.name === '2件套' || group.name.endsWith('号位')) {
      return { ...group, cap: 1, excludedFromTotalRolls: true }
    }
    return { ...group }
  })
}
export function clampGameExtraCost(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0
  return Math.min(20, Math.round(value))
}

export function loadGameAffixRulesSettings() {
  try {
    const cost = JSON.parse(localStorage.getItem(GAME_AFFIX_STORAGE_KEY) ?? 'null')?.extraCost
    if (Number.isFinite(cost)) return { extraCost: clampGameExtraCost(cost) }
  } catch { /* 无法读取本地配置时使用默认占用。 */ }
  return { extraCost: GAME_AFFIX_EXTRA_COST_DEFAULT }
}

export function saveGameAffixRulesSettings(settings: { extraCost: number }): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(GAME_AFFIX_STORAGE_KEY, JSON.stringify({ extraCost: clampGameExtraCost(settings.extraCost) }))
  }
}

export function gameAffixGroupCaps(maxTotalRolls: number): Record<string, number> {
  const caps: Record<string, number> = {}
  for (const group of createGameAffixGroups(maxTotalRolls)) caps[group.name] = group.cap
  return caps
}
