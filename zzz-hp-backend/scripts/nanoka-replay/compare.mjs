import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'
import { readFixture, useFullResponses } from '../fixtures/nanoka/index.mjs'
import { mapAgentDetail, mapWengineDetail } from '../../src/services/nanoka/nanokaBasicsMapper.js'
import { checkSkills } from './skills.mjs'
import { checkBuffs } from './buffs.mjs'

// 只复核有受控样本的对象。新角色仅在索引中列出，不声称已验证其详情。
const samples = [
  ['character-index'],
  ...['1011', '1031', '1041', '1611', '1631', '1641'].map(id => ['char', id]),
  ...['13005', '13022', '14001', '14164'].map(id => ['weapon', id]),
]

export function compareResponses(directory, version) {
  const changes = [], reviews = [], errors = []
  const originals = samples.map(([kind, id]) => readFixture(kind, id))
  useFullResponses(directory, version)

  function run(label, action) {
    const review = message => reviews.push(`${label} · ${message}`)
    const verified = (field, before, expected, actual) => {
      if (!Number.isFinite(expected) || expected !== actual) {
        errors.push(`${label} · ${field} 应为 ${expected}，解析为 ${actual}`)
      } else if (before !== expected) {
        changes.push(`${label} · ${field}  ${before} → ${expected}`)
      }
    }
    try {
      return action({ review, verified })
    } catch (error) {
      errors.push(`${label} · ${error.message}`)
    }
  }

  const current = samples.map(([kind, id]) => run(id ?? '角色索引', () => readFixture(kind, id)))
  const index = current[0]
  if (index) run('角色索引', ({ review }) => {
    const base = originals[0]
    for (const [id, meta] of Object.entries(base)) {
      const next = index[id]
      if (!Object.hasOwn(index, id)) {
        review(`移除 ${id} ${meta.zh}`)
        continue
      }
      assert.ok(next?.code && next.zh, `${id} 索引缺少代号或中文名`)
      for (const key of Object.keys(meta)) {
        assert.ok(next[key] != null, `${id} 缺少 ${key}`)
        if (!equal(meta[key], next[key])) review(`${id} ${key}  ${meta[key]} → ${next[key]}`)
      }
    }
    for (const id of Object.keys(index)) {
      if (Object.hasOwn(base, id)) continue
      assert.ok(index[id]?.zh && index[id].code, `新增角色 ${id} 的索引不完整`)
      review(`新增 ${id} ${index[id].zh}（仅核对索引）`)
    }
  })

  for (const [i, [kind, id]] of samples.entries()) {
    const detail = current[i], base = originals[i]
    if (!id || !detail) continue
    const label = `${id} ${base.name}`
    run(label, ({ review }) => {
      for (const key of ['name', 'code_name', 'rarity', 'weapon_type', 'element_type']) {
        if (!(key in base)) continue
        assert.ok(detail[key] != null, `缺少 ${key}`)
        if (!equal(base[key], detail[key])) review(`${key} 变更：${JSON.stringify(detail[key])}`)
      }
    })
    if (kind === 'char') {
      run(label, report => {
        assert.ok(index?.[id]?.code && index[id].zh, '角色索引缺少代号或中文名')
        checkAgent(id, base, detail, index[id], report)
      })
      if (base.skill) run(label, report => checkSkills(id, base, detail, report))
    } else {
      run(label, report => checkWeapon(id, base, detail, report))
    }
    if (base.passive || id === '14164') run(label, report => checkBuffs(id, base, detail, report))
  }

  console.log(`Nanoka 3.4 → ${version}（固定基准已通过，复核 6 个角色、4 件音擎及角色索引）`)
  for (const [label, rows] of [['已验算的数值变化', changes], ['待人工确认', reviews], ['输入或解析异常', errors]]) {
    console.log(`${label}：${rows.length}`)
    for (const row of rows) console.log('  ' + row)
  }
  console.log('复核结果：' + (errors.length ? '失败' : reviews.length ? '待人工确认' : '通过'))
  return errors.length ? 1 : reviews.length ? 2 : 0
}

// 使用原始等级、属性编号和单位独立核算，不能把缺字段当成零。
function number(object, key) {
  assert.ok(Number.isFinite(object?.[key]), `${key} 缺失或不是有限数值`)
  return object[key]
}

const bonuses = {
  12101: ['atk', 1], 12201: ['impact', 1], 20101: ['critRate', 100],
  21101: ['critDmg', 100], 30501: ['energyRegen', 1], 31401: ['anomalyControl', 1],
}

function panel(detail) {
  const { stats, level, extra_level } = detail
  const last = Object.values(level).find(phase => phase.level_max === 60)
  const growth = (key, field) => Math.trunc(number(stats, key) + 59 * number(stats, field) / 10000 + number(last, key))
  const expected = {
    hp: growth('hp_max', 'hp_growth'), atk: growth('attack', 'attack_growth'), def: growth('defence', 'defence_growth'),
    critRate: number(stats, 'crit') / 100, critDmg: number(stats, 'crit_damage') / 100,
    mastery: number(stats, 'element_mystery'), impact: number(stats, 'break_stun'),
    anomalyControl: number(stats, 'element_abnormal_power'), penRate: number(stats, 'pen_rate') / 100,
    energyRegen: number(stats, 'sp_recover'), rpRegen: number(stats, 'rp_recover'),
    epRegen: number(stats, 'ep_recover'), sharpenCritDmgBonus: number(stats, 'sharp_critical_damage') / 100,
  }
  const final = Object.values(extra_level).find(phase => phase.max_level === 60)
  for (const bonus of Object.values(final.extra)) {
    const [key, scale] = bonuses[bonus.prop]
    expected[key] += number(bonus, 'value') / scale
  }
  return expected
}

const labels = {
  hp: '生命值', atk: '攻击力', def: '防御力', critRate: '暴击率', critDmg: '暴击伤害', mastery: '异常精通',
  impact: '冲击力', anomalyControl: '异常掌控', energyRegen: '能量自动回复', penRate: '穿透率',
  baseAtk: '基础攻击力', baseDef: '基础防御力', externalDefPercent: '防御力百分比',
  anomalyControlPercent: '异常掌控百分比', sharpenCritDmgBonus: '初始锐爆伤害',
}

function checkAgent(id, base, detail, indexMeta, { review, verified }) {
  const mapped = mapAgentDetail({ detail, nanokaId: id, indexMeta })
  assert.ok(mapped.id && mapped.element && mapped.profession, '未能解析角色代号、元素或职业')
  if (indexMeta.zh !== detail.name || !Object.hasOwn(detail.weapon_type, indexMeta.type) ||
      !Object.hasOwn(detail.element_type, indexMeta.element) || detail.rarity !== indexMeta.rank) {
    review('角色索引与详情中的名称、职业、元素或稀有度不一致')
  }
  for (const key of ['level', 'extra_level']) {
    assert.ok(detail[key] && Object.keys(detail[key]).length, `缺少 ${key}`)
    if (!equal(Object.keys(base[key]), Object.keys(detail[key]))) review(`${key} 阶段变化`)
  }
  const extra = Object.values(detail.extra_level).find(phase => phase.max_level === 60)?.extra
  const oldExtra = Object.values(base.extra_level).at(-1).extra
  assert.ok(extra && Object.keys(extra).length, '缺少满突破数据')
  for (const [prop, bonus] of Object.entries(oldExtra)) {
    assert.ok(extra[prop], `缺少突破属性 ${bonus.name}`)
    for (const key of ['prop', 'name', 'format']) {
      if (extra[prop][key] !== bonus[key]) return review(`突破属性 ${prop} 的 ${key} 改变`)
    }
  }
  if (Object.keys(extra).length !== Object.keys(oldExtra).length) return review('出现新突破属性')
  const before = panel(base)
  for (const [key, value] of Object.entries(panel(detail))) {
    verified(labels[key] ?? key, before[key], value, mapped.basePanel[key])
  }
}

const secondary = {
  '能量自动回复': 'energyRegen', '防御力百分比': 'externalDefPercent',
  '暴击率': 'critRate', '异常掌控': 'anomalyControlPercent',
}

function weaponValues(detail) {
  const stars = detail.stars?.[5]
  const rate = number(detail.level?.[60], 'rate') / 10000
  const primary = Math.floor(number(detail.base_property, 'value') * (1 + rate + number(stars, 'star_rate') / 10000))
  const sub = number(detail.rand_property, 'value') * (1 + number(stars, 'rand_rate') / 10000)
  const defense = detail.base_property.name === '基础防御力'
  return { baseAtk: defense ? 0 : primary, baseDef: defense ? primary : 0, sub: sub / 100 }
}

function checkWeapon(id, base, detail, { review, verified }) {
  const mapped = mapWengineDetail({ detail, nanokaId: id })
  for (let level = 1; level <= 5; level++) {
    assert.ok(mapped.refinementTexts[level - 1]?.trim(), `精炼 ${level} 缺少描述`)
    if (id !== '14164' && base.talents[level].desc !== detail.talents[level].desc) review(`精炼 ${level} 文案变更`)
  }
  const before = weaponValues(base), expected = weaponValues(detail)
  for (const field of ['base_property', 'rand_property']) {
    for (const key of ['name', 'name2', 'format']) {
      assert.ok(detail[field][key], `缺少 ${field}.${key}`)
      if (detail[field][key] !== base[field][key]) return review(`${field} 的 ${key} 改变`)
    }
  }
  for (const key of ['baseAtk', 'baseDef']) verified(labels[key], before[key], expected[key], mapped[key])
  const key = secondary[detail.rand_property.name2]
  verified(labels[key], before.sub, expected.sub, mapped.advancedStats[key])
}
