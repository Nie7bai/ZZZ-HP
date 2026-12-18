import type { DriveDiscBuffDoc } from '@/types/calculator'
import {
  AFFIX_LIBRARY_STORE_VERSION, AFFIX_PRESET_GROUPS, createDefaultAffixLibraryState,
  formatAffixPerRoll, isAffixLibraryEntryEnabled, resolveAffixLibrary,
  type AffixLibrarySet, type AffixLibraryStorage, type AffixLibraryStore,
} from './affixLibrary'
import { createGameAffixLibraryEntries } from './gameAffixRules'

export const GAME_LIBRARY_ID = 'game'
const gameName = '游戏默认'
const gameEntries = createGameAffixLibraryEntries().filter(e => e.group !== '2件套')
const groups = AFFIX_PRESET_GROUPS.filter(g => g.name !== '2件套')
const ungrouped = '未分组'
const empty = () => createDefaultAffixLibraryState('empty')

export const analysisLibraryStorage: AffixLibraryStorage = {
  key: 'zzz-hp-analysis-libraries-v1',
  initial: () => ({
    version: AFFIX_LIBRARY_STORE_VERSION, activeId: GAME_LIBRARY_ID,
    sets: [{ id: GAME_LIBRARY_ID, name: gameName, state: empty(), createdAt: 0, updatedAt: 0 }],
  }),
  validate(store: AffixLibraryStore) {
    return store.sets[0]?.id === GAME_LIBRARY_ID && store.sets.every(({ id, name, state }) => {
      if (id === GAME_LIBRARY_ID) return name === gameName && JSON.stringify(state) === JSON.stringify(empty())
      return name !== gameName && state.origin === 'empty' &&
        state.customEntries.every(e => /^custom:\d+$/.test(e.id)) &&
        state.groups.every(g => !['manage', '__ungrouped__', ungrouped, '4件套', ...AFFIX_PRESET_GROUPS.map(p => p.name)].includes(g.name))
    })
  },
}

export function resolveAnalysisLibrary(set: AffixLibrarySet, discs: DriveDiscBuffDoc[]) {
  const enabled = (id: string) => set.id === GAME_LIBRARY_ID ||
    isAffixLibraryEntryEnabled(set.state, { id, enabledByDefault: true })
  const defaults = gameEntries.filter(e => enabled(e.id))
  // 空组在底层表示临时条目。用户已保存的自由条目也要进收益表和求解，不设组额度。
  const custom = resolveAffixLibrary(set.state).map(e => e.group ? e : { ...e, group: ungrouped })
  const driveSets = discs.filter(d => d.id !== 'none')
  const slots = (kind: 'four' | 'two') => driveSets.filter(d => enabled(kind + ':' + d.id))
  const choices = [
    ...groups.map(g => ({
      name: g.name,
      items: gameEntries.filter(e => e.group === g.name).map(e => ({
        id: e.id, label: e.label, detail: formatAffixPerRoll(e.target, e.perRoll), enabled: enabled(e.id),
      })),
    })),
    ...(['four', 'two'] as const).map(kind => ({
      name: kind === 'four' ? '四件套' : '两件套',
      items: driveSets.map(d => ({
        id: kind + ':' + d.id, label: d.name, enabled: enabled(kind + ':' + d.id),
        detail: kind === 'four' ? d.fourPieceNote : d.twoPieceNote,
      })),
    })),
  ]
  return {
    choices, defaults, custom, sets: { four: slots('four'), two: slots('two') },
    groups: [...groups, ...set.state.groups, { name: ungrouped, cap: 0 }],
    benefits: [...defaults, ...custom],
    append: [...defaults.filter(e => e.group === '副词条'), ...custom],
  }
}
