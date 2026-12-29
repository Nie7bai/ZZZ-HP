import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import {
  inventoryStorage,
  mergeInventory,
  decodeInventory,
  encodeInventory,
  changeInventory,
  occupiedBy,
  equipDisc,
} from '../src/utils/discInventory.ts'
const piece = {
  slot: 2,
  id: 'p',
  setId: 'A',
  rank: 'B',
  level: 0,
  main: 'atkFlat',
  mainValue: 28,
  subs: [{ key: 'pen', upgrades: 0 }],
}
const item = { piece, locked: false }
const other = { piece: { ...piece, id: 'p2' }, locked: false }
const factory = new IDBFactory()
const a = inventoryStorage(factory),
  b = inventoryStorage(factory)
const empty = await a.read()
assert.equal(empty.items.length, 0)
const first = await a.save(empty.revision, [item, other])
assert.equal(first.items.length, 2)
await assert.rejects(b.save(empty.revision, []))
const saved = await b.read()
assert.deepEqual(saved, first)
const pack = encodeInventory(saved.items)
assert.deepEqual(decodeInventory(pack), saved.items)
assert.equal(mergeInventory(saved.items, decodeInventory(pack)).added, 0)
assert.throws(() => mergeInventory(saved.items, [{ ...item, piece: { ...piece, mainValue: 30 } }]))
assert.throws(() => decodeInventory(pack.replace('"level": 0', '"level": 44')))
assert.throws(() => mergeInventory([], [item, item]))
const locked = changeInventory(saved.items, 'p', { ...item, locked: true })
assert.throws(() => changeInventory(locked, 'p', null))
assert.throws(() => changeInventory(locked, 'p', { ...item, piece: { ...piece, mainValue: 30 } }))
const build = { individual: true, pieces: [], extraPairs: [] }
const equipped = equipDisc(build, piece)
assert.equal(build.pieces.length, 0)
assert.equal(occupiedBy([{ discBuild: equipped }, {}], 1, 'p'), 0)
assert.equal(occupiedBy([{ discBuild: equipped }, {}], 0, 'p'), -1)
const { isUsableScheme } = await import('../src/utils/schemeQuarantine.ts')
const oldScheme = { id: 'old', name: '旧配置', savedAt: 1, slots: [], panelState: {}, teamSlots: [{}] }
const slotWith = (discBuild, agentId = 'a') => ({
  agentId, discBuild,
  twoPieceDriveDiscId: 'none',
  fourPieceDriveDiscId: 'none',
})
assert.equal(isUsableScheme(oldScheme), true)
const oldManual = slotWith({ ...build, pieces: [piece] })
const mixed = { ...oldScheme, teamSlots: [slotWith(equipped), slotWith(equipDisc(build, other.piece),'b')] }
assert.equal(isUsableScheme({ ...oldScheme, teamSlots: [oldManual] }), true)
assert.equal(
  isUsableScheme({ ...oldScheme, teamSlots: [slotWith(equipped), slotWith(equipped,'b')] }),
  false,
)
assert.equal(isUsableScheme(JSON.parse(JSON.stringify(mixed))), true)
const changed = changeInventory(first.items, 'p', { ...item, piece: { ...piece, mainValue: 30 } })
assert.equal(changed[0].piece.mainValue, 30)
assert.equal(mixed.teamSlots[0].discBuild.pieces[0].mainValue, 28)
const next = await a.save(first.revision, changeInventory(first.items, 'p', null))
assert.equal(next.items.length, 1)
assert.equal(isUsableScheme(JSON.parse(JSON.stringify(mixed))), true)
assert.equal(equipped.pieces[0].mainValue, 28)
assert.equal(equipDisc(equipped, other.piece).pieces.length, 1)
const { eventFixture, eventRuntimeInput } = await import('./_eventElementHarness.mjs')
const { compareEquippedDiscs } = await import('../src/utils/discTrial.ts')
const { computeExternalPanelFromTeamSlot } = await import('../src/utils/affixPanelCalc.ts')
const { createBuffCalculationRuntime } = await import('../src/utils/skillFlowCalculation.ts')
const { createEmptyBuffStatModifiers } = await import('../src/utils/calculatorUi.ts')
const { discSelection, discInputs } = await import('../src/utils/driveDiscBuild.ts')
const f = eventFixture({ damageType: 'normal', effects: [] })
const firstPiece = { ...piece, slot: 1, id: 'one', main: 'hpFlat', mainValue: 200 }
const oldBuild = equipDisc(equipped, firstPiece)
const replacement = { ...other.piece, setId: 'B', mainValue: 30 }
const candidate = equipDisc(oldBuild, replacement)
const discs = ['A', 'B'].map((id) => ({
  id,
  name: id,
  twoPieceMods: { ...createEmptyBuffStatModifiers(), externalAtkPercent: 20 },
}))
function makeInput(b) {
  const { fourPieceDriveDiscId, twoPieceDriveDiscId } = discSelection(b.pieces)
  const slot = { ...f.teamSlots[0], fourPieceDriveDiscId, twoPieceDriveDiscId, discBuild: b }
  const teamSlots = [slot, f.teamSlots[1]]
  const owner = computeExternalPanelFromTeamSlot({
    slot,
    agents: f.agents,
    wengines: [],
    driveDiscs: discs,
  })
  return eventRuntimeInput(f, {
    contextInput: {
      teamSlots,
      driveDiscs: discs,
      driveDiscMainStats: discInputs(b.pieces),
      activeSlotPanels: { ...f.panels, owner },
    },
  })
}
function actual(input) {
  const runtime = createBuffCalculationRuntime(input)
  return input.contextInput.hits.reduce((n, h) => n + runtime.getHitDetail(h).evaluation.total, 0)
}
const original = makeInput(oldBuild)
const trial = compareEquippedDiscs(original, 0, candidate, () => {})
assert.equal(trial.before, actual(original))
assert.equal(trial.after, actual(makeInput(candidate)))
assert.ok(trial.before > trial.after && trial.after > 0)
assert.equal(original.contextInput.teamSlots[0].twoPieceDriveDiscId, 'A')
original.contextInput.teamSlots[1].discBuild = equipDisc(build, replacement)
assert.throws(() => compareEquippedDiscs(original, 0, candidate, () => {}), /队友/)
delete original.contextInput.teamSlots[0].discBuild
assert.throws(() => compareEquippedDiscs(original, 0, candidate, () => {}), /逐盘/)
const withSource = { ...item, source: { provider: 'external', externalId: 'one' } }
assert.throws(() => mergeInventory([withSource], [{ ...other, source: withSource.source }]))
assert.deepEqual(await b.read(), next)
const prev = IDBObjectStore.prototype.put
try {
  IDBObjectStore.prototype.put = function () {
    throw Error('write error')
  }
  await assert.rejects(a.save(next.revision, []), /write error/)
} finally {
  IDBObjectStore.prototype.put = prev
}
assert.deepEqual(await a.read(), next)
// 标签外层可选字段：读写、导入导出往返、非法拦截、冲突校验、锁定保护及与方案快照隔离
const tagged = { piece: { ...piece, id: 'tagged-1' }, locked: false, tag: '扫盘' }
const taggedSaved = await a.save(next.revision, mergeInventory(next.items, [tagged]).items)
assert.equal(taggedSaved.items.find((x) => x.piece.id === 'tagged-1')?.tag, '扫盘')
const taggedPack = encodeInventory(taggedSaved.items)
assert.deepEqual(decodeInventory(taggedPack), taggedSaved.items)
assert.equal('tag' in equipDisc(build, tagged.piece).pieces[0], false)
assert.throws(() => mergeInventory([], [{ ...tagged, tag: '' }]))
assert.throws(() => mergeInventory([], [{ ...tagged, tag: '   ' }]))
assert.throws(() => mergeInventory([], [{ ...tagged, tag: '一二三四五六七八九十一二三四五六七八九十一' }]))
assert.throws(() => mergeInventory([], [{ ...tagged, tag: 123 }]))
assert.throws(() => mergeInventory(taggedSaved.items, [{ ...tagged, tag: '自定义' }]))
const lockedTagged = changeInventory(taggedSaved.items, 'tagged-1', { ...tagged, locked: true })
assert.throws(() => changeInventory(lockedTagged, 'tagged-1', { ...tagged, locked: true, tag: '改标' }), /解锁/)
const unlockedTagged = changeInventory(lockedTagged, 'tagged-1', { ...tagged, locked: false })
const renamedTagged = changeInventory(unlockedTagged, 'tagged-1', { ...tagged, locked: false, tag: '雅专属' })
assert.equal(renamedTagged.find((x) => x.piece.id === 'tagged-1')?.tag, '雅专属')
const clearedItem = { piece: tagged.piece, locked: false }
const clearedTagged = changeInventory(renamedTagged, 'tagged-1', clearedItem)
assert.equal(clearedTagged.find((x) => x.piece.id === 'tagged-1')?.tag, undefined)
console.log('inventory OK', trial)
