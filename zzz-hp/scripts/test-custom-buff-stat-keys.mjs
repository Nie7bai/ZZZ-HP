import assert from 'node:assert/strict'

import {
  BUFF_STAT_KEYS,
  addStat,
  createEmptyBuffEffect,
  isCustomBuffStatKey,
  normalizeBuffEffect,
  resolveEffectsToMods,
} from '../src/utils/buffEffect.ts'
import {
  BUFF_STAT_ZONES,
  buffStatLabelOf,
  buffStatUnitOf,
  buffStatZoneOf,
  findBuffStatZoneById,
} from '../src/utils/buffStatZones.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'

let passed = 0
let failed = 0
function check(name, run) {
  try {
    run()
    passed += 1
    console.log(`  PASS  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL  ${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

console.log('[1] 自定义键格式')

check('合法 slug 通过', () => {
  assert.equal(isCustomBuffStatKey('custom:finalDamageRatio'), true)
  assert.equal(isCustomBuffStatKey('custom:elite_dmg-bonus.1'), true)
})

check('中文 / 空 slug / 数字开头 / 超长拒绝', () => {
  assert.equal(isCustomBuffStatKey('custom:中文'), false)
  assert.equal(isCustomBuffStatKey('custom:'), false)
  assert.equal(isCustomBuffStatKey('custom:1abc'), false)
  assert.equal(isCustomBuffStatKey(`custom:${'a'.repeat(65)}`), false)
})

check('内置键不是 custom', () => {
  assert.equal(isCustomBuffStatKey('dmgBonus'), false)
  assert.equal(isCustomBuffStatKey(undefined), false)
  assert.equal(BUFF_STAT_KEYS.some((key) => isCustomBuffStatKey(key)), false)
})

console.log('[2] addStat')

check('custom 缺失时初始化并写入', () => {
  const mods = addStat(createEmptyBuffStatModifiers(), 'custom:finalDamageRatio', 30)
  assert.equal(mods.custom.finalDamageRatio, 30)
})

check('custom 同键累加', () => {
  let mods = addStat(createEmptyBuffStatModifiers(), 'custom:finalDamageRatio', 30)
  mods = addStat(mods, 'custom:finalDamageRatio', -12.5)
  assert.equal(mods.custom.finalDamageRatio, 17.5)
})

check('内置键写入不受 custom 影响', () => {
  let mods = addStat(createEmptyBuffStatModifiers(), 'dmgBonus', 40)
  mods = addStat(mods, 'custom:finalDamageRatio', 30)
  assert.equal(mods.dmgBonus, 40)
  assert.equal(mods.custom.finalDamageRatio, 30)
  assert.equal(mods.critRate, 0)
})

check('custom 键不影响内部内置键计数', () => {
  assert.equal(
    BUFF_STAT_KEYS.every((key) => key !== 'finalDamageRatio'),
    true,
    '自定义键不应出现在内置键列表里',
  )
})

console.log('[3] 自定义乘区注册')


check('注册后 BUFF_STAT_ZONES 包含自定义乘区', () => {
  const zone = findBuffStatZoneById('zone:custom:finalDamageRatio')
  assert.ok(zone, '未找到自定义乘区')
  assert.deepEqual(BUFF_STAT_ZONES.filter(item => item.id === zone.id), [zone], '乘区列表只登记一次且与查询结果一致')
  assert.deepEqual(
    { label: zone.label, tier: zone.tier, stat: zone.stat },
    { label: '最终伤害比例', tier: 3, stat: 'custom:finalDamageRatio' },
  )
})

check('buffStatZoneOf 命中 custom 前缀反查', () => {
  const zone = buffStatZoneOf('custom:finalDamageRatio')
  assert.equal(zone?.id, 'zone:custom:finalDamageRatio')
})

check('custom 键的 label / unit 回落注册表与 %', () => {
  assert.equal(buffStatLabelOf('custom:finalDamageRatio'), '最终伤害比例')
  assert.equal(buffStatUnitOf('custom:finalDamageRatio'), 'percent')
  assert.equal(buffStatLabelOf('dmgBonus'), '增伤')
})

console.log('[4] 效果应用')

check('custom stat 的效果写入 mods.custom.finalDamageRatio = 30', () => {
  const effect = createEmptyBuffEffect({
    id: 'eff-custom-1',
    applyTarget: 'self',
    kind: 'fixed',
    stat: 'custom:finalDamageRatio',
    value: 30,
  })
  const mods = resolveEffectsToMods([effect], { applyTarget: 'self' })
  assert.equal(mods.custom.finalDamageRatio, 30)
  assert.equal(mods.dmgBonus, 0)
})

check('内置效果与 custom 效果并行加总', () => {
  const custom = createEmptyBuffEffect({
    id: 'eff-custom-2',
    applyTarget: 'team',
    kind: 'fixed',
    stat: 'custom:finalDamageRatio',
    value: 15,
  })
  const builtin = createEmptyBuffEffect({
    id: 'eff-builtin-1',
    applyTarget: 'team',
    kind: 'fixed',
    stat: 'dmgBonus',
    value: 20,
  })
  const mods = resolveEffectsToMods([custom, builtin], { applyTarget: 'team' })
  assert.equal(mods.custom.finalDamageRatio, 15)
  assert.equal(mods.dmgBonus, 20)
})

console.log('[5] 读写不丢 custom stat')

check('normalizeBuffEffect 保留 custom stat', () => {
  const effect = normalizeBuffEffect({
    id: 'eff-custom-3',
    applyTarget: 'self',
    kind: 'fixed',
    stat: 'custom:finalDamageRatio',
    value: 30,
  })
  assert.equal(effect?.stat, 'custom:finalDamageRatio')
  assert.equal(effect?.value, 30)
})

check('非法 custom 前缀回落 dmgBonus（旧兼容口径）', () => {
  const effect = normalizeBuffEffect({
    id: 'eff-custom-4',
    applyTarget: 'self',
    kind: 'fixed',
    stat: 'custom:中文',
    value: 30,
  })
  assert.equal(effect?.stat, 'dmgBonus')
})


console.log(`\n${failed === 0 ? '✅ all passed' : '❌ failed'}（${passed} passed / ${failed} failed）`)
if (failed) process.exit(1)
