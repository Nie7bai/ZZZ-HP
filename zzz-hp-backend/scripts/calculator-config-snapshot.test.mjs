import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { convertSnapshot } from './migrate-damage-zone-config.mjs'
import baseline from './legacy-damage-zone-baseline.json' with { type: 'json' }
import { assertCurrentCalculatorSnapshot } from '../src/utils/calculatorConfigSnapshot.js'
import { fixedStatKeys, damageZoneRegistry } from '../src/shared/damageZoneRegistry.js'
import { normalizeBuffStatModifiers } from '../src/utils/calculatorBuffFields.js'

const current = JSON.parse(
  readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'),
)
test('转换只移除已核对的配置，业务条目和快照均保留', () => {
  assertCurrentCalculatorSnapshot(current)
  assert.equal(convertSnapshot(current), current)
  const original = { ...current, ...baseline }
  assert.deepEqual(convertSnapshot(original), current)
  assert.throws(() => assertCurrentCalculatorSnapshot(original), /migrate-damage-zone-config/)
  for (const k of Object.keys(baseline)) {
    assert.throws(() => assertCurrentCalculatorSnapshot({ [k]: [] }))
    const partial = { ...original }
    delete partial[k]
    assert.throws(() => convertSnapshot(partial))
  }
  for (const row of baseline.zoneDefinitions) {
    for (const stat of row.stats)
      assert.equal(damageZoneRegistry.stats['custom:' + stat.key].storageKey, stat.key)
  }
})

test('固定字段不重复，含冲击力百分比，每个字段归一化后保留独立数值', () => {
  assert.ok(fixedStatKeys.includes('impactPercent'))
  assert.equal(new Set(fixedStatKeys).size, fixedStatKeys.length)
  const modifiers = Object.fromEntries(fixedStatKeys.map((key, index) => [key, index + 2]))
  assert.deepEqual(normalizeBuffStatModifiers(modifiers), modifiers)
})

test('未知定义、来源变化、禁用和链路覆盖在转换前拒绝', () => {
  for (const edit of [
    (c) => c.zoneDefinitions.push({ zoneKey: 'other' }),
    (c) => (c.zoneDefinitions[0].providers = 'team'),
    (c) => (c.zoneSchemes[0].enabled = false),
    (c) => (c.zoneSchemes[0].rules[0].action = 'disable'),
    (c) => c.damageChains.push({ chainKey: 'direct', stages: [{ disabled: true }] }),
  ]) {
    const config = structuredClone(baseline)
    edit(config)
    const original = structuredClone(config)
    assert.throws(() => convertSnapshot(config), /配置不符/)
    assert.deepEqual(config, original)
  }
})

test('安装、启动及导出不再创建或查询旧表', () => {
  for (const path of [
    '../init_schema.sql',
    '../src/bootstrap/ensureRuntimeSchema.js',
    '../src/app.js',
    'export-calculator-buffs.mjs',
  ]) {
    assert.doesNotMatch(
      readFileSync(new URL(path, import.meta.url), 'utf8'),
      /calculator_(zone_|damage_chain)|calculator(Chain|Zone)|ensure(Zone|Chain)Schema|buildZoneConfigSnapshot/,
    )
  }
})

test('导入建表只在连接选定的库执行，不切回默认业务库', () => {
  const ddl=readFileSync(new URL('../create_calculator_buff_tables.sql',import.meta.url),'utf8')
  assert.doesNotMatch(ddl,/^\s*USE\s+/im)
  const cli=readFileSync(new URL('./import-calculator-buffs.mjs',import.meta.url),'utf8')
  assert.match(cli,/pool\.getConnection\(\)/)
  assert.doesNotMatch(cli,/multipleStatements|createConnection\(/)
  assert.ok(cli.indexOf('SELECT DATABASE() AS db') > 0)
  assert.ok(cli.indexOf('SELECT DATABASE() AS db') < cli.indexOf('await conn.query(sql)'))
})

test('蜃炎梦火精 1–5 的灼息锐化效果均限定火属性', () => {
  const weapon = current.wengines.find((item) => item.id === 'Dragonfire_Mirage')
  assert.equal(weapon.refinementBuffs.length, 5)
  for (const [index, pack] of weapon.refinementBuffs.entries()) {
    for (const effects of [pack.effects, pack.effectBlocks.flatMap((block) => block.effects)]) {
      const sharpen = effects.filter((effect) => effect.stat === 'sharpenDmgBonus')
      assert.equal(sharpen.length, 1, '精 ' + (index + 1))
      assert.deepEqual(sharpen[0].elementFilter, ['火'], '精 ' + (index + 1))
      assert.equal(sharpen[0].value, 10 + index * 1.5)
    }
  }
})

test('云霓孤光与朔月裁霜精 1–5 保留正确属性限制和各档数值', () => {
  for (const [id, stat, element, field, values] of [
    ['cloudcleave-radiance', 'resPen', '物理', 'value', [20, 22, 24, 26, 28]],
    ['Frostfall_Sickle', 'dmgBonus', '冰', 'valuePerStack', [20, 23, 26, 29, 32]],
  ]) {
    const weapon = current.wengines.find((item) => item.id === id)
    assert.equal(weapon.refinementBuffs.length, 5)
    for (const [index, pack] of weapon.refinementBuffs.entries()) {
      for (const effects of [pack.effects, pack.effectBlocks.flatMap((block) => block.effects)]) {
        const rows = effects.filter((effect) => effect.stat === stat)
        assert.equal(rows.length, 1, id + ' 精 ' + (index + 1))
        assert.deepEqual(rows[0].elementFilter, [element])
        assert.equal(rows[0][field], values[index])
      }
    }
  }
})
