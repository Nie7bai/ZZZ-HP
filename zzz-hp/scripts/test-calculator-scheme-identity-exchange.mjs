import assert from 'node:assert/strict'
import { buildDamageCalcHistoryPack, schemeKey } from '../src/utils/damageCalcHistory.ts'
import { SCHEME_STORE_VERSION, MULTI_FLOW_SCHEME_PACK_VERSION } from '../src/types/damageCalcHistory.ts'

const uuid = (value) => `00000000-0000-4000-8000-00000000000${value}`
const folder = '/实验'
const scheme = (id, name) => ({
  id, name, folder, savedAt: 1, order: 0, teamSlots: [], activeSlot: 0,
  selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'optimal',
  panelState: { externalPanel: {}, enemyInput: {} }, slots: [],
})
const input = {
  store: {
    version: SCHEME_STORE_VERSION, dirs: { [folder]: { createdAt: 1, order: 0 } },
    schemes: {
      [uuid(1)]: scheme(uuid(1), '方案'),
      [uuid(2)]: { ...scheme(uuid(2), '方案'), flowVariants: [] },
      [uuid(3)]: scheme(uuid(3), '方案 (2)'),
    },
  },
  currentSchemeId: uuid(2),
  customSkills: [],
  customGroups: [],
}
const all = buildDamageCalcHistoryPack(input)
assert.equal(all.version, MULTI_FLOW_SCHEME_PACK_VERSION)
assert.deepEqual(Object.keys(all.schemes).sort(), ['方案', '方案 (2)', '方案 (3)'].map((name) => schemeKey(folder, name)).sort())
assert.equal(all.currentId, schemeKey(folder, '方案 (3)'))
assert.equal(all.schemes[all.currentId].id, all.currentId)
assert.ok(all.warnings.some((warning) => warning.includes('方案 (3)')))
assert.equal(input.store.schemes[uuid(2)].id, uuid(2))
assert.equal(input.store.schemes[uuid(2)].name, '方案')
assert.ok(!JSON.stringify(all).includes(uuid(2)))

const one = buildDamageCalcHistoryPack({ ...input, schemeIds: [uuid(1)] })
assert.equal(one.version, SCHEME_STORE_VERSION)
assert.deepEqual(Object.keys(one.schemes), [schemeKey(folder, '方案')])
assert.equal(one.currentId, null)
console.log('exchange v4/v5: local UUID selection, path-key output, duplicate names and current ID pass')
