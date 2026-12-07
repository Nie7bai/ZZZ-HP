/**
 * 自定义乘区增益键（`custom:<key>`）：前端 Buff 效果 → 后端扁平修饰表的纯函数口径。
 *
 * 覆盖：
 * - `effectsToFlatMods` 把 custom stat 写入 `custom` map（百分点加总）；
 * - `flatModsToEffects` 反向还原效果；
 * - `normalizeEffectList` 允许合法 `custom:<slug>`，非法前缀整条拒绝（不静默回落 dmgBonus）；
 * - 内置键行为不变。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BUFF_STAT_KEYS,
  createEmptyBuffStatModifiers,
  isCustomBuffStatKey,
  normalizeBuffStatModifiers,
} from '../src/utils/calculatorBuffFields.js'
import {
  effectsToFlatMods,
  flatModsToEffects,
  normalizeBuffEffectKind,
  normalizeEffectList,
} from '../src/services/calculatorBuffService.js'
import {
  BUFF_DAMAGE_TYPES,
  normalizeDamageTypes,
  normalizeEffectConditionsForStat,
} from '../src/utils/buffEffectConditions.js'
import {
  SkillMultiplierValidationError,
  normalizeSkillMultiplierDefinition,
  resolveSkillMultiplierDefinition,
  resolveSkillMultiplierSettings,
} from '../src/shared/skillDefinition.js'

function effect(overrides = {}) {
  return {
    id: 'eff-1',
    applyTarget: 'self',
    kind: 'fixed',
    stat: 'custom:eliteDmgBonus',
    value: 30,
    enabledDefault: true,
    ...overrides,
  }
}

test('isCustomBuffStatKey：合法 slug 通过，内置键与非法格式拒绝', () => {
  assert.equal(isCustomBuffStatKey('custom:eliteDmgBonus'), true)
  assert.equal(isCustomBuffStatKey('custom:elite_dmg-bonus.1'), true)
  assert.equal(isCustomBuffStatKey('custom:中文'), false)
  assert.equal(isCustomBuffStatKey('custom:'), false)
  assert.equal(isCustomBuffStatKey('custom:1abc'), false)
  assert.equal(isCustomBuffStatKey(`custom:${'a'.repeat(65)}`), false)
  assert.equal(isCustomBuffStatKey('dmgBonus'), false)
  assert.equal(isCustomBuffStatKey(''), false)
  assert.equal(isCustomBuffStatKey(null), false)
})

test('BUFF_STAT_KEYS 仍只含内置键', () => {
  assert.equal(BUFF_STAT_KEYS.includes('custom:eliteDmgBonus'), false)
  assert.equal(
    BUFF_STAT_KEYS.every((key) => !isCustomBuffStatKey(key)),
    true,
  )
})

test('effectsToFlatMods：custom stat → custom.eliteDmgBonus = 30', () => {
  const mods = effectsToFlatMods([effect()], 'self')
  assert.equal(mods.custom.eliteDmgBonus, 30)
  assert.equal(mods.dmgBonus, 0)
})

test('effectsToFlatMods：多条 custom 效果按 key 加总，内置键并行不受影响', () => {
  const mods = effectsToFlatMods(
    [
      effect(),
      effect({ id: 'eff-2', value: 12.5 }),
      effect({ id: 'eff-3', stat: 'dmgBonus', value: 5 }),
    ],
    'self',
  )
  assert.equal(mods.custom.eliteDmgBonus, 42.5)
  assert.equal(mods.dmgBonus, 5)
})

test('effectsToFlatMods：非本 applyTarget 不计入', () => {
  const mods = effectsToFlatMods([effect({ applyTarget: 'team' })], 'self')
  assert.equal(mods.custom?.eliteDmgBonus, undefined)
})

test('flatModsToEffects：custom map 还原为 `custom:<key>` 效果', () => {
  const mods = createEmptyBuffStatModifiers()
  mods.custom = { eliteDmgBonus: 30, atkPercentBonus: -8 }
  const effects = flatModsToEffects(mods, 'self')
  const byStat = Object.fromEntries(effects.map((item) => [item.stat, item.value]))
  assert.equal(byStat['custom:eliteDmgBonus'], 30)
  assert.equal(byStat['custom:atkPercentBonus'], -8)
  assert.equal(byStat.dmgBonus, undefined)
})

test('effectsToFlatMods → flatModsToEffects 往返保持 custom 值', () => {
  const mods = effectsToFlatMods([effect()], 'self')
  const effects = flatModsToEffects(mods, 'self')
  assert.equal(effects.find((item) => item.stat === 'custom:eliteDmgBonus')?.value, 30)
})

test('normalizeEffectList：合法 custom stat 保留，不回落 dmgBonus', () => {
  const [normalized] = normalizeEffectList([effect()])
  assert.equal(normalized.stat, 'custom:eliteDmgBonus')
  assert.equal(normalized.value, 30)
})

test('normalizeEffectList：非法 custom 前缀整条拒绝', () => {
  for (const stat of ['custom:', 'custom:中文', 'custom:1abc', 'custom:bad key']) {
    const list = normalizeEffectList([effect({ stat })])
    assert.deepEqual(list, [], `stat=${stat} 应被拒绝`)
  }
})

test('normalizeEffectList：未知内置键仍回落 dmgBonus（旧行为不变）', () => {
  const [normalized] = normalizeEffectList([effect({ stat: 'notARealStat' })])
  assert.equal(normalized.stat, 'dmgBonus')
})

test('normalizeBuffStatModifiers：合法 custom map 保留，非法键剔除', () => {
  const mods = normalizeBuffStatModifiers({
    dmgBonus: 10,
    custom: { eliteDmgBonus: 30, '中文': 5, bad: Number.NaN },
  })
  assert.equal(mods.dmgBonus, 10)
  assert.deepEqual(mods.custom, { eliteDmgBonus: 30 })
})

test('normalizeBuffStatModifiers：无 custom 时不落 custom 键', () => {
  const mods = normalizeBuffStatModifiers({ dmgBonus: 10 })
  assert.equal('custom' in mods, false)
})

test('normalizeBuffEffectKind：additionalDamage 与未知种类显式无效，缺省沿用 fixed', () => {
  for (const value of [undefined, null, '']) {
    assert.equal(normalizeBuffEffectKind(value), 'fixed')
  }
  for (const kind of ['fixed', 'stacked', 'convert']) {
    assert.equal(normalizeBuffEffectKind(kind), kind)
  }
  for (const kind of ['additionalDamage', 'mystery', 'Fixed']) {
    assert.equal(normalizeBuffEffectKind(kind), null, `${kind} 应判为无效`)
  }
})

test('normalizeEffectList：退役 additionalDamage 丢弃，同组合法效果与 ID 保留', () => {
  const effects = normalizeEffectList([
    effect({ id: 'eff-old-3200', kind: 'additionalDamage', value: 3200 }),
    effect({ id: 'eff-keep-30', value: 30 }),
    effect({ id: 'eff-unknown', kind: 'mystery', value: 5 }),
    effect({ id: 'eff-default', kind: undefined, value: 0.5 }),
  ])
  assert.deepEqual(effects.map((item) => item.id), ['eff-keep-30', 'eff-default'])
  assert.equal(effects.every((item) => item.kind === 'fixed'), true)
  assert.equal(effectsToFlatMods(effects, 'self').custom.eliteDmgBonus, 30.5)
  // 旧 3200% 附加倍率整条退役，不再贡献任何面板数值
  const retiredMods = effectsToFlatMods(
    normalizeEffectList([effect({ kind: 'additionalDamage', value: 3200 })]),
    'self',
  )
  assert.equal(retiredMods.custom?.eliteDmgBonus, undefined)
})

test('normalizeEffectList：无效种类先过滤，不因其它条件非法整组报错', () => {
  const effects = normalizeEffectList([
    { id: 'eff-retired', kind: 'additionalDamage', stat: 'dmgBonus', value: 3200, skillTargets: 'not-an-array' },
    { id: 'eff-keep', kind: 'fixed', stat: 'dmgBonus', value: 10 },
  ])
  assert.deepEqual(effects.map((item) => item.id), ['eff-keep'])
  // 合法种类仍走既有校验
  assert.throws(
    () => normalizeEffectList([
      { id: 'eff-bad', kind: 'fixed', stat: 'dmgBonus', value: 10, skillTargets: 'not-an-array' },
    ]),
    /skillTargets 必须是数组/,
  )
})

test('附加伤害招式：固定倍率 0 与独立修正往返，事件/成长模式被拒', () => {
  const definition = normalizeSkillMultiplierDefinition({
    damageType: 'additionalDamage',
    multiplierMode: 'fixed',
    baseMult: 0,
    multiplierCorrectionPercent: 80,
  })
  assert.deepEqual(definition, {
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: null,
    baseMult: 0,
    multiplierCorrectionPercent: 80,
    isPolarDisorder: false,
  })
  assert.deepEqual(
    resolveSkillMultiplierDefinition({
      damageType: 'additionalDamage',
      multiplierMode: 'fixed',
      baseMult: 0,
      multiplierCorrectionPercent: 80,
    }),
    definition,
  )
  for (const request of [
    { damageType: 'additionalDamage', multiplierMode: 'event', baseMult: 0 },
    {
      damageType: 'additionalDamage',
      multiplierMode: 'growth',
      multiplierTalentLevelKey: 'basic',
      damagePercentage: 1000,
      damagePercentageGrowth: 10,
    },
  ]) {
    assert.throws(() => normalizeSkillMultiplierDefinition(request), (error) => {
      assert.ok(error instanceof SkillMultiplierValidationError)
      assert.equal(error.field, 'multiplierMode')
      assert.match(error.message, /附加伤害招式只支持固定倍率/)
      return true
    })
  }
  // 读取事件模式残留时按固定模式处理，不把已存倍率归零
  assert.deepEqual(
    resolveSkillMultiplierSettings({
      damageType: 'additionalDamage',
      multiplierMode: 'event',
      baseMult: 3200,
    }),
    { multiplierMode: 'fixed', multiplierTalentLevelKey: null },
  )
  assert.equal(
    resolveSkillMultiplierDefinition({
      damageType: 'additionalDamage',
      multiplierMode: 'event',
      baseMult: 3200,
      multiplierCorrectionPercent: 80,
    }).baseMult,
    3200,
  )
  // 其它类型的原模式不变
  assert.equal(
    normalizeSkillMultiplierDefinition({
      damageType: 'disorder',
      multiplierMode: 'event',
      baseMult: 0,
    }).multiplierMode,
    'event',
  )
})

test('增益条件：additionalDamage 可作为伤害类型条件读写，原类型顺序不变', () => {
  assert.equal(BUFF_DAMAGE_TYPES.includes('additionalDamage'), true)
  assert.deepEqual(
    normalizeDamageTypes(['additionalDamage', 'anomalyRelease', 'bogus']),
    ['anomalyRelease', 'additionalDamage'],
  )
  assert.deepEqual(
    normalizeEffectConditionsForStat({ damageTypes: ['additionalDamage'] }, undefined, 'dmgBonus'),
    { damageTypes: ['additionalDamage'] },
  )
  const [normalized] = normalizeEffectList([
    effect({ id: 'eff-condition', conditions: { damageTypes: ['additionalDamage'] } }),
  ])
  assert.equal(normalized.id, 'eff-condition')
  assert.deepEqual(normalized.conditions, { damageTypes: ['additionalDamage'] })
})
