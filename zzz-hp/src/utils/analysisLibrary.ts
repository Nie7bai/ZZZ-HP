import type { DriveDiscBuffDoc } from '@/types/calculator'
import {
  AFFIX_LIBRARY_STORE_VERSION, createDefaultAffixLibraryState,
  formatAffixPerRoll, isAffixLibraryEntryEnabled, resolveAffixLibrary,
  isGainTarget, normalizeAffixScopeForSkillTargets, resolveAffixEntrySkillTargets,
  type AffixLibraryEntry, type AffixLibrarySet, type AffixLibraryStorage,
} from './affixLibrary'
import { createGameAffixLibraryEntries, GAME_AFFIX_SUBSTAT_ENTRY_CAP_DEFAULT } from './gameAffixRules'

export const GAME_LIBRARY_ID = 'game'
export const CUSTOM_LIBRARY_ID = 'custom'
export const SET_GROUPS = { four: '4件套', two: '2件套' } as const
export const MAIN_GROUPS = ['4号位', '5号位', '6号位']
const gameEntries = createGameAffixLibraryEntries().filter(e => e.group !== SET_GROUPS.two)
function conditionKey(entry: AffixLibraryEntry) {
  if (!isGainTarget(entry.target)) return ''
  const { skillTargets, skillTargetsPendingReview } = resolveAffixEntrySkillTargets(entry)
  return JSON.stringify([
    entry.applySituation ?? 'global',
    normalizeAffixScopeForSkillTargets(entry.scope, skillTargets, skillTargetsPendingReview),
    skillTargetsPendingReview,
    skillTargets.map(t => t.kind === 'skill' ? 'skill:' + t.skillId : 'type:' + t.skillType).sort(),
  ])
}

export function findDuplicateAnalysisEntry(candidate: AffixLibraryEntry, custom: AffixLibraryEntry[]) {
  const conditions = conditionKey(candidate)
  return [...gameEntries, ...custom].find(entry =>
    entry.id !== candidate.id && entry.group === candidate.group &&
    entry.target === candidate.target && entry.perRoll === candidate.perRoll &&
    conditionKey(entry) === conditions)
}

const statGroups = ['副词条', ...MAIN_GROUPS]
const groups = [...statGroups, SET_GROUPS.four, SET_GROUPS.two].map(name => ({
  name, cap: name === '副词条' ? 0 : 1,
}))
export const entryCap = (group: string) => group === '副词条' ? GAME_AFFIX_SUBSTAT_ENTRY_CAP_DEFAULT : 1
const empty = () => createDefaultAffixLibraryState('empty')
export const analysisLibraryStorage: AffixLibraryStorage = {
  key: 'zzz-hp-analysis-libraries-v2',
  initial: () => ({
    version: AFFIX_LIBRARY_STORE_VERSION, activeId: GAME_LIBRARY_ID,
    sets: [
      { id: GAME_LIBRARY_ID, name: '游戏默认', state: empty(), createdAt: 0, updatedAt: 0 },
      { id: CUSTOM_LIBRARY_ID, name: '自定义', state: { ...empty(), groups }, createdAt: 0, updatedAt: 0 },
    ],
  }),
  validate(store) {
    const [game, custom] = store.sets
    return store.sets.length === 2 && game?.id === GAME_LIBRARY_ID && game.name === '游戏默认' &&
      JSON.stringify(game.state) === JSON.stringify(empty()) &&
      custom?.id === CUSTOM_LIBRARY_ID && custom.name === '自定义' && custom.state.origin === 'empty' &&
      custom.state.customEntries.every(e => /^custom:\d+$/.test(e.id) && groups.some(g => g.name === e.group))
  },
}

export function resolveAnalysisLibrary(set: AffixLibrarySet, discs: DriveDiscBuffDoc[]) {
  const enabled = (id: string) => set.id === GAME_LIBRARY_ID ||
    isAffixLibraryEntryEnabled(set.state, { id, enabledByDefault: true })
  const defaults = gameEntries.filter(e => enabled(e.id))
  const custom = resolveAffixLibrary(set.state).map(e => ({ ...e, cap: entryCap(e.group), rollCost: 1 }))
  const driveSets = discs.filter(d => d.id !== 'none')
  const slots = (kind: 'four' | 'two') => [
    ...driveSets.filter(d => enabled(kind + ':' + d.id)).map(({ id, name }) => ({ id, name })),
    ...custom.filter(e => e.group === SET_GROUPS[kind]).map(e => ({ id: e.id, name: e.label })),
  ]
  const choices = [
    ...statGroups.map(name => ({
      name,
      items: gameEntries.filter(e => e.group === name).map(e => ({
        id: e.id, label: e.label, detail: name === '副词条' ? formatAffixPerRoll(e.target, e.perRoll) : '', enabled: enabled(e.id),
      })),
    })),
    ...(['four', 'two'] as const).map(kind => ({
      name: SET_GROUPS[kind],
      items: driveSets.map(d => ({
        id: kind + ':' + d.id, label: d.name, enabled: enabled(kind + ':' + d.id),
        detail: kind === 'four' ? d.fourPieceNote : d.twoPieceNote,
      })),
    })),
  ]
  const benefits = [...defaults, ...custom]
  return {
    choices, defaults, custom, sets: { four: slots('four'), two: slots('two') },
    groups, benefits, append: benefits.filter(e => e.group === '副词条'),
  }
}
