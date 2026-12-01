/**
 * `migrate-skill-multiplier-format.mjs` 的规划口径测试。
 *
 * 样本取自 P7 切换前的现用库真实行（`sk-miyabi-direct-muz2i0us` 等），
 * 断言值等于切换后现网实际写入的值，因此这组用例同时锁定「迁移口径」与「幂等」。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  TARGET_COLUMNS,
  buildMigrationPlan,
  planSkillRow,
} from './migrate-skill-multiplier-format.mjs'

/** 迁移前的旧格式行：倍率列还是 SQL NULL，读作 null。 */
function legacyRow(overrides) {
  return {
    id: 'sk-x',
    agent_id: 'miyabi',
    name: '样例',
    damage_type: 'direct',
    skill_types: '[]',
    base_mult: 0,
    base_mult_factor: 100,
    settlement_mult: 0,
    sort_order: 0,
    element: '',
    owner_group_id: null,
    note: '',
    mult_source: null,
    damage_percentage: null,
    damage_percentage_growth: null,
    radiance_talent_key: null,
    intrinsic_multipliers: null,
    creation_source: 'manual',
    cloned_from_skill_id: null,
    multiplier_mode: null,
    multiplier_talent_level_key: null,
    multiplier_correction_percent: null,
    is_polar_disorder: null,
    clone_relation_mode: 'none',
    definition_revision: null,
    clone_source_revision: null,
    ...overrides,
  }
}

const LEGACY_FIXED = legacyRow({
  id: 'sk-miyabi-direct-muz2i0us',
  agent_id: 'miyabi',
  name: '霜灼·破',
  element: '冰',
  base_mult: 1500,
})

const LEGACY_GROWTH = legacyRow({
  id: 'sk-alexandrina-nk-1211001-一段',
  agent_id: 'alexandrina',
  name: '普通攻击：痛打呆子·一段',
  skill_types: '["basic"]',
  base_mult: 88,
  element: '电',
  mult_source: 'nanoka',
  damage_percentage: 4400,
  damage_percentage_growth: 400,
  creation_source: 'nanoka',
})

const LEGACY_EVENT = legacyRow({
  id: 'sk-alexandrina-disorder-muz33lnx',
  agent_id: 'alexandrina',
  name: '紊乱',
  damage_type: 'disorder',
  base_mult: 0,
})

/** 切换后已是现行格式的行：倍率列齐全，再跑一次必须 0 变更。 */
const CURRENT_FIXED = legacyRow({
  id: 'sk-current-fixed',
  base_mult: 500,
  intrinsic_multipliers: '{"settlementDmgMult":0}',
  multiplier_mode: 'fixed',
  multiplier_talent_level_key: null,
  multiplier_correction_percent: 100,
  is_polar_disorder: 0,
})

test('旧固定行按 baseMult 迁成 fixed，修正 100、非极性', () => {
  const item = planSkillRow(LEGACY_FIXED)
  assert.equal(item.status, 'changed')
  assert.equal(item.isLegacy, true)
  assert.deepEqual(item.target, {
    multiplier_mode: 'fixed',
    multiplier_talent_level_key: null,
    multiplier_correction_percent: 100,
    is_polar_disorder: 0,
    base_mult: 1500,
    intrinsic_multipliers: null,
    damage_percentage: null,
    damage_percentage_growth: null,
  })
})

test('旧成长行迁成 growth 并保留天赋键与成长百分比', () => {
  const item = planSkillRow(LEGACY_GROWTH)
  assert.equal(item.status, 'changed')
  assert.deepEqual(item.target, {
    multiplier_mode: 'growth',
    multiplier_talent_level_key: 'basic',
    multiplier_correction_percent: 100,
    is_polar_disorder: 0,
    base_mult: 88,
    intrinsic_multipliers: null,
    damage_percentage: 4400,
    damage_percentage_growth: 400,
  })
})

test('baseMult 为 0 的行按事件取值，baseMult 归零', () => {
  const item = planSkillRow(LEGACY_EVENT)
  assert.equal(item.status, 'changed')
  assert.equal(item.target.multiplier_mode, 'event')
  assert.equal(item.target.base_mult, 0)
  assert.equal(item.target.damage_percentage, null)
})

test('已现行行不改写，也不重写已有决算对象', () => {
  const item = planSkillRow(CURRENT_FIXED)
  assert.equal(item.status, 'unchanged')
  assert.equal(item.isLegacy, false)
  assert.deepEqual(item.changed, {})
})

test('重复规划幂等：应用目标值后再规划为 0 变更', () => {
  for (const row of [LEGACY_FIXED, LEGACY_GROWTH, LEGACY_EVENT, CURRENT_FIXED]) {
    const first = planSkillRow(row)
    const applied = { ...row, ...first.target }
    const second = planSkillRow(applied)
    assert.equal(second.status, 'unchanged', `${row.id} 二次规划应为无变更`)
    assert.deepEqual(second.changed, {})
  }
})

test('只写倍率列，其余列不进入目标', () => {
  const item = planSkillRow(LEGACY_GROWTH)
  assert.deepEqual(Object.keys(item.target).sort(), [...TARGET_COLUMNS].sort())
})

test('整表规划统计旧行、待迁移与无需迁移的数量', () => {
  const { plan, report } = buildMigrationPlan([
    LEGACY_FIXED,
    LEGACY_GROWTH,
    LEGACY_EVENT,
    CURRENT_FIXED,
  ])
  assert.equal(plan.length, 3)
  assert.equal(report.legacyRows, 3)
  assert.equal(report.currentRows, 1)
  assert.equal(report.unchangedRows, 1)
  assert.equal(report.rejected.length, 0)
  assert.deepEqual(report.modeCounts, { fixed: 1, growth: 1, event: 1 })
  assert.deepEqual(report.summary.willUpdate, 3)
})

test('无法判定为成长的旧行按固定迁移，并显式报出被清空的成长字段', () => {
  // 有成长百分比、但没有技能等级类别：按固定取值，成长字段会被清空。
  // 口径按 Spec 执行，脚本必须把「丢了哪些字段」报出来，不能静默丢数据。
  const row = legacyRow({
    id: 'sk-no-talent-key',
    base_mult: 88,
    damage_percentage: 4400,
    damage_percentage_growth: 400,
    skill_types: '[]',
  })
  const item = planSkillRow(row)
  assert.equal(item.status, 'changed')
  assert.equal(item.target.multiplier_mode, 'fixed')
  assert.equal(item.target.damage_percentage, null)
  assert.deepEqual(item.droppedGrowthFields, ['damage_percentage', 'damage_percentage_growth'])

  const { report } = buildMigrationPlan([row])
  assert.equal(report.summary.droppedGrowth, 1)
  assert.deepEqual(report.droppedGrowth, [
    { id: 'sk-no-talent-key', fields: ['damage_percentage', 'damage_percentage_growth'] },
  ])
})

test('数据自相矛盾的行按拒绝上报，不进入写库计划', () => {
  // 事件模式却带非 0 baseMult：转换无法判断该信哪个，必须拒绝而不是猜一个写进去。
  const broken = legacyRow({ id: 'sk-broken', multiplier_mode: 'event', base_mult: 500 })
  const item = planSkillRow(broken)
  assert.equal(item.status, 'rejected')
  assert.equal(item.target, null)
  assert.deepEqual(item.changed, {})
  assert.deepEqual(
    item.reasons.map((reason) => reason.field),
    ['baseMult'],
  )
  const { plan, report } = buildMigrationPlan([broken])
  assert.equal(plan.length, 0)
  assert.equal(report.rejected.length, 1)
})

test('非法模式值按「未写」处理，仍能从倍率字段迁出', () => {
  // 库里存着非法模式串时，读取侧守卫同样判为旧行；迁移按缺列处理即可自愈。
  const odd = legacyRow({ id: 'sk-odd-mode', multiplier_mode: 'bogus', base_mult: 420 })
  const item = planSkillRow(odd)
  assert.equal(item.status, 'changed')
  assert.equal(item.target.multiplier_mode, 'fixed')
  assert.equal(item.target.base_mult, 420)
})
