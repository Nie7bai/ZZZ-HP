import assert from 'node:assert/strict'
import {
  GAME_AFFIX_STORAGE_KEY, createGameAffixLibraryEntries, gameAffixGroupCaps,
  loadGameAffixRulesSettings, saveGameAffixRulesSettings, clampGameExtraCost,
} from '../src/utils/gameAffixRules.ts'
import { fixedSubstatRules } from '../src/utils/theoryLoadout.ts'
import { createDefaultAffixDriveDiscMainStats } from '../src/types/calculatorPanel.ts'
import { resolveAnalysisLibrary, analysisLibraryStorage } from '../src/utils/analysisLibrary.ts'

const entries = createGameAffixLibraryEntries()
const mains = createDefaultAffixDriveDiscMainStats()
const caps = gameAffixGroupCaps(30)
assert.equal(caps['副词条'], 30)
for (const group of ['4号位','5号位','6号位','2件套']) assert.equal(caps[group], 1)
assert.equal(clampGameExtraCost(-1), 0)
assert.equal(clampGameExtraCost(33), 20)
const subs = entries.filter(e => e.group === '副词条')
assert.ok(subs.length && subs.every(e => e.cap === 30))
const attack = subs.find(e => e.id === 'substat:atkPercent')
const custom = { ...attack, id: 'custom:5', perRoll: 4 }
const active = [...subs, custom]
const fixed = { ...mains, slot5MainStat: 'externalAtkPercent', slot6MainStat: 'externalAtkPercent' }
for (const cost of [0, 1, 3]) {
  const result = fixedSubstatRules(active, 30, fixed, cost)
  assert.equal(result.availableRolls, 30 - 3 * cost)
  for (const id of [attack.id, custom.id]) assert.equal(result.entries.find(e => e.id === id).cap, 20)
  assert.equal(result.entries.find(e => e.id === 'substat:critDmg').cap, 25)
}
assert.equal(fixedSubstatRules([{ ...custom, cap: 10 }], 30, fixed).entries.length, 0)
assert.deepEqual(fixedSubstatRules(active, 30).entries, active)
const store = analysisLibraryStorage.initial()
const before = resolveAnalysisLibrary(store.sets[0], []).append
let raw = JSON.stringify({ enabledIds: [], substatEntryCap: 1, extraCost: 3 })
const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem(key) { assert.equal(key, GAME_AFFIX_STORAGE_KEY); return raw },
  setItem(key, value) { assert.equal(key, GAME_AFFIX_STORAGE_KEY); raw = value },
} })
try {
  assert.deepEqual(loadGameAffixRulesSettings(), { extraCost: 3 })
  assert.deepEqual(resolveAnalysisLibrary(store.sets[0], []).append, before)
  saveGameAffixRulesSettings({ extraCost: 0 })
  assert.deepEqual(JSON.parse(raw), { extraCost: 0 })
  assert.equal(loadGameAffixRulesSettings().extraCost, 0)
} finally {
  if (saved) Object.defineProperty(globalThis, 'localStorage', saved)
  else delete globalThis.localStorage
}
console.log('PASS fixed mains, cumulative cap taxes, shared settings and retired preferences')
