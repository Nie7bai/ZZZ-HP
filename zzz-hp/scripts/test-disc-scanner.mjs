import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { previewScannerFile } from '../src/utils/discScanner.ts'
import {
  inventoryStorage,
  mergeInventory,
  encodeInventory,
  decodeInventory,
} from '../src/utils/discInventory.ts'

const sets = [{ name: '荆棘玫瑰', id: 'SuitThornedRose' }]
const disc = {
  序号: 1,
  名称: '棘刺玫瑰',
  槽位: 1,
  品质: 'S',
  等级: 15,
  最大等级: 15,
  主属性: { 生命值: 2200 },
  副属性: [{ 攻击力: '6%' }, { 暴击率: '4.8%' }, { 暴击伤害: '14.4%' }, { 攻击力: 38 }],
}
const preview = (rows, inventory = []) => previewScannerFile(JSON.stringify(rows), sets, inventory)
const scan = preview([
  disc,
  { ...disc, 序号: 2 },
  { ...disc, 序号: 3, 槽位: 5, 主属性: { 火属性伤害加成: '30%' } },
])
assert.deepEqual(scan.errors, [])
assert.equal(scan.added.length, 3)
assert.ok(scan.added.every((entry) => entry.tag === '扫盘'))
assert.equal(scan.added[2].piece.element, '火')
assert.deepEqual(scan.added[0].piece.subs, [
  { key: 'atkPercent', upgrades: 1 },
  { key: 'critRate', upgrades: 1 },
  { key: 'critDmg', upgrades: 2 },
  { key: 'atkFlat', upgrades: 1 },
])
scan.added[0].locked = true
const db = inventoryStorage(new IDBFactory())
await db.save(0, mergeInventory([], scan.added).items)
const { items } = await db.read()
assert.deepEqual(items, decodeInventory(encodeInventory(scan.added)))
const reordered = { ...disc, 序号: 52, 副属性: [...disc.副属性].reverse() }
const matchedPreview = preview([reordered, disc], items)
assert.equal(matchedPreview.added.length, 0)
assert.equal(matchedPreview.matched.length, 2)
assert.ok(matchedPreview.matched.every((entry) => entry.tag === '扫盘'))
assert.equal(preview([disc, reordered, disc], items).added.length, 1)
assert.equal(items[0].locked, true)
const invalid = preview([
  disc,
  ...[
    { 名称: '未知' },
    { 主属性: { 生命值: 2199 } },
    { 槽位: 8 },
    { 副属性: [{ 攻击力: 20 }] },
    { 副属性: [] },
    { 槽位: 4, 主属性: { 攻击力: '30%' } },
    { 主属性: { 生命值: '2200%' } },
  ].map((p) => ({ ...disc, ...p })),
])
assert.equal(invalid.errors.length, 7)
assert.equal(invalid.added.length, 1)
for (const [槽位, 主属性, main] of [
  [2, { 攻击力: 316 }, 'atkFlat'],
  [3, { 防御力: 184 }, 'defFlat'],
  [4, { 生命值: '30%' }, 'externalHpPercent'],
  [5, { 穿透率: '24%' }, 'penRate'],
  [6, { 能量自动回复: '60%' }, 'energyRegen'],
]) {
  const result = preview([
    {
      ...disc,
      槽位,
      主属性,
      副属性: [{ 攻击力: '6%' }, { 暴击率: '4.8%' }, { 暴击伤害: '14.4%' }, { 穿透值: 9 }],
    },
  ])
  assert.deepEqual(result.errors, [])
  assert.equal(result.added[0].piece.main, main)
}
assert.throws(() => preview([]))
const partialLevel = preview([
  {
    ...disc,
    槽位: 3,
    等级: 9,
    主属性: { 防御力: 128 },
    副属性: [{ 暴击伤害: '9.6%' }, { 攻击力: 19 }, { 穿透值: 9 }, { 生命值: '6%' }],
  },
])
assert.deepEqual(partialLevel.errors, [])
assert.equal(partialLevel.added[0].piece.mainValue, 128)
assert.equal(partialLevel.added[0].piece.level, 9)
console.log('Scanner import, multiplicity and inventory persistence passed')
