import assert from 'node:assert/strict'
import { mountCalculatorComponent, testStorage, disposeStatsDomHarness } from './_skillFlowStatsDomHarness.mjs'
import { AFFIX_SEARCH_SETTINGS_STORAGE_KEY as key, loadAffixSearchSettings, saveAffixSearchSettings,
  effectiveAffixSearchParams, SEARCH_PRESET_ORDER, isAffixSearchPresetId } from '../src/utils/affixSearchSettings.ts'
import { resolveAffixSearchParams } from '../src/utils/affixOptimizer.ts'

const store = testStorage()
let view
try {
  const legacy = { initialCandidateThreshold: 0.61, initialCandidateFloor: 6,
    minRetainedRoutes: 2, maxRetainedRoutes: 7, routeRetentionRatio: 0.84 }
  store.setItem(key, JSON.stringify({ preset: 'custom', custom: legacy }))
  const restored = loadAffixSearchSettings()
  assert.deepEqual(restored.custom, { ...legacy, fitRounds: 3, polishPasses: 12, setTop: 3, setRefits: 2, setRounds: 2, beamWidth: 1 })
  assert.deepEqual(SEARCH_PRESET_ORDER, ['balanced', 'fine', 'custom'])
  assert.equal(isAffixSearchPresetId('fast'), false)
  const previous = { preset: 'fast', custom: legacy, advancedOpen: true }
  store.setItem(key, JSON.stringify(previous))
  const migrated = loadAffixSearchSettings()
  assert.deepEqual(migrated, { ...restored, preset: 'balanced', advancedOpen: true })
  assert.deepEqual(JSON.parse(store.getItem(key)), { ...previous, preset: 'balanced' })
  assert.deepEqual(loadAffixSearchSettings(), migrated)
  assert.deepEqual(effectiveAffixSearchParams(migrated), resolveAffixSearchParams({ searchPreset: 'balanced' }))
  for (const [preset, depth] of [['balanced', [3, 12, 2, 3, 2, 1]], ['fine', [5, 20, 3, 5, 4, 2]]]) {
    saveAffixSearchSettings({ ...restored, preset })
    assert.equal(loadAffixSearchSettings().preset, preset)
    const p = effectiveAffixSearchParams({ ...restored, preset })
    assert.deepEqual([p.fitRounds, p.polishPasses, p.setRounds, p.setTop, p.setRefits, p.beamWidth], depth)
  }
  let params = restored.custom
  view = await mountCalculatorComponent('AffixSearchAdvancedModal', {
    open: true, mode: 'append', preset: 'custom', params,
    onUpdate: patch => { params = resolveAffixSearchParams({ ...params, ...patch }) },
  })
  const fields = () => document.querySelectorAll('.search-advanced-modal input')
  assert.equal(fields().length, 8)
  await view.setProps({ mode: 'reallocate' })
  assert.match(document.querySelector('.search-advanced-modal').textContent, /重新分配/)
  assert.equal(fields().length, 8)
  await view.setProps({ mode: 'rebuild' })
  assert.equal(fields().length, 11)
  async function change(name, value) {
    const input = document.querySelector('.search-advanced-modal input[name="' + name + '"]')
    input.value = String(value)
    input.dispatchEvent(new window.Event('change'))
    await view.setProps({ params })
  }
  await change('maxRetainedRoutes', 1)
  assert.equal(params.minRetainedRoutes, 1)
  await change('initialCandidateThreshold', 22.5)
  assert.equal(params.initialCandidateThreshold, 0.225)
  for (const [name, n, expected] of [['fitRounds', 0, 1], ['polishPasses', 0, 0], ['setTop', 99, 12],
    ['setRefits', 3, 3], ['setRounds', 3, 3], ['beamWidth', 99, 8], ['beamWidth', -1, 0], ['beamWidth', 3, 3]]) {
    await change(name, n)
    assert.equal(params[name], expected)
  }
  saveAffixSearchSettings({ ...restored, custom: params })
  assert.deepEqual(loadAffixSearchSettings().custom, params)
  store.setItem(key, '{')
  assert.equal(loadAffixSearchSettings().preset, 'balanced')
  console.log('PASS 搜索预设、两种模式、边界值、旧自定义参数与重新读取')
} finally {
  view?.unmount()
  await disposeStatsDomHarness()
}
