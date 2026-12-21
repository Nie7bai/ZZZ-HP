import { fields, results } from './damageZoneFields.js'
import { resolveSkillDamageFormula } from './skillDefinition.js'

const stat = (key) => ({ kind: 'stat', key })
const node = (key) => ({ kind: 'node', key })
const context = (key) => ({ kind: 'context', key })
const terms = (...keys) => Object.fromEntries(keys.map((k) => [k, stat(k)]))
const links = (...keys) => Object.fromEntries(keys.map((k) => [k, node(k)]))

const panel = [
  ['attack', '攻击力', ['atk', 'inCombatAtkPercent', 'externalAtkPercent']],
  ['health', '生命值', ['hp', 'inCombatHpPercent', 'externalHpPercent']],
  ['defence', '防御力', ['def', 'inCombatDefPercent', 'externalDefPercent']],
  ['impact', '冲击力', ['impactPercent']],
  ['control', '异常掌控', ['anomalyControl', 'anomalyControlPercent']],
  ['energy', '能量自动回复', ['energyRegen', 'energyRegenFlat']],
  ['piercePower', '贯穿力', ['pierce'], ['attack', 'health']],
].map(([key, label, keys, deps = []]) => ({
  key,
  label,
  algorithm: 'panel',
  inputs: { ...terms(...keys), ...links(...deps) },
}))

const inputs = {
  baseDamage: { ...links('attack', 'health', 'piercePower', 'defence'), type: context('eventDamageType') },
  dmgMultiplier: terms('dmgBonus', 'skillDmgBonus', 'dmgPenalty'),
  defenseMultiplier: {
    ...terms('penRate', 'reduceDefense'),
    pen: context('pen'),
    defense: context('enemyInput.defense'),
    ignore: context('ignoreDefense'),
  },
  resistanceMultiplier: terms('resPen', 'radianceResPen'),
  vulnerableMultiplier: terms(
    'vulnerable',
    'directVulnerable',
    'anomalyVulnerable',
    'dmgReduction',
    'directDmgReduction',
    'anomalyDmgReduction',
  ),
  staggerMultiplier: terms(
    'globalStaggerVulnerable',
    'staggerVulnerable',
    'staggerVulnerableOnly',
    'disorderStaggerFloor',
  ),
  generalMultiplier: links(
    'baseDamage',
    'dmgMultiplier',
    'defenseMultiplier',
    'resistanceMultiplier',
    'staggerMultiplier',
  ),
  critMultiplier: terms('critRate', 'critDmg'),
  sharpenCritZone: terms('critRate', 'critDmg', 'sharpenCritDmgBonus'),
  directDmgMultZone: terms('directDmgMult', 'directDmgMultFactor', 'skillMultiplierBonus'),
  settlementDmgMultZone: terms('settlementDmgMult', 'directDmgMultFactor'),
  pierceDmgMultiplier: terms('pierceDmgBonus'),
  sharpenDmgMultiplier: terms('sharpenDmgBonus'),
  imbueDmgMultiplier: terms('imbueDmgBonus'),
  masteryZone: terms('mastery'),
  levelZone: { level: context('ownerAgentLevel') },
  specialMultiplier: terms('special'),
  specialMultZone: terms('specialMult', 'specialMultFactor'),
  finalDmgMultiplier: terms('finalDmgBonus'),
  mutationZone: terms('mutationCoeff', 'mutationCoeffFactor'),
  remielSelfInCombatAtk: links('attack'),
  remielSelfInCombatMasteryZone: terms('mastery'),
  remielSelfSpecialLevelZone: { source: context('remielSelfRadianceCalc') },
  remielSelfStandardLevelZone: links('levelZone'),
  remielSelfMutationZone: links('mutationZone'),
  remielSelfDefenseMultiplier: links('defenseMultiplier'),
  remielSelfResistanceMultiplier: links('resistanceMultiplier'),
}
export const anomalyKinds = ['attributeAnomaly', 'turbulence', 'disorder', 'radiance', 'anomalyRelease']
const CLASS1_ZONES = [
  {
    id: 'zone:pierceDmgBonus',
    label: '贯穿增伤',
    tier: 1,
    stat: 'pierceDmgBonus',
    lockedTypes: ['pierce'],
  },
  {
    id: 'zone:imbueDmgBonus',
    label: '浸染增伤',
    tier: 1,
    stat: 'imbueDmgBonus',
    lockedTypes: ['normal', 'pierce', 'sharpen'],
  },
  {
    id: 'zone:sharpenDmgBonus',
    label: '锐化伤害提升',
    tier: 1,
    stat: 'sharpenDmgBonus',
    lockedTypes: ['sharpen'],
  },
  {
    id: 'zone:mutationCoeff',
    label: '异化系数',
    tier: 1,
    stat: 'mutationCoeff',
    lockedTypes: anomalyKinds,
  },
]

const CLASS2_ZONES = [
  {
    id: 'zone:anomalyDmg',
    label: '异常类增伤',
    tier: 2,
    allowedTypes: anomalyKinds,
    statsByType: {
      attributeAnomaly: 'attributeAnomalyDmgBonus',
      turbulence: 'turbulenceDmgBonus',
      disorder: 'disorderDmgBonus',
      radiance: 'radianceDmgBonus',
      anomalyRelease: 'anomalyReleaseDmgBonus',
    },
  },
  {
    id: 'zone:attributeAnomalyCritRate',
    label: '异常类暴击率',
    tier: 2,
    allowedTypes: anomalyKinds,
    statsByType: {
      attributeAnomaly: 'attributeAnomalyCritRate',
      turbulence: 'turbulenceCritRate',
      disorder: 'disorderCritRate',
      radiance: 'radianceCritRate',
      anomalyRelease: 'anomalyReleaseCritRate',
    },
  },
  {
    id: 'zone:attributeAnomalyCritDmg',
    label: '异常类爆伤',
    tier: 2,
    allowedTypes: anomalyKinds,
    statsByType: {
      attributeAnomaly: 'attributeAnomalyCritDmg',
      turbulence: 'turbulenceCritDmg',
      disorder: 'disorderCritDmg',
      radiance: 'radianceCritDmg',
      anomalyRelease: 'anomalyReleaseCritDmg',
    },
  },
]

const groups = [...CLASS1_ZONES, ...CLASS2_ZONES]
const byStat = new Map()
for (const group of groups) {
  for (const key of group.stat ? [group.stat] : Object.values(group.statsByType)) {
    if (byStat.has(key)) throw Error('重复的条目选项 ' + key)
    byStat.set(key, group)
  }
}
function statOption(stat) {
  const labels = { impactPercent: '冲击力%', anomalyControl: '异常掌控（数值）', anomalyControlPercent: '异常掌控%' }
  return (
    byStat.get(stat.key) ?? {
      id: 'zone:' + stat.key,
      label: labels[stat.key] ?? stat.label,
      tier: 3,
      stat: stat.key,
    }
  )
}

for (const kind of anomalyKinds) {
  inputs[kind + 'DmgBonusZone'] = terms(kind + 'DmgBonus')
  inputs[kind + 'CritZone'] = terms(kind + 'CritRate', kind + 'CritDmg')
  if (kind === 'disorder' || kind === 'turbulence')
    inputs[kind + 'Zone'] = terms(
      kind + 'BaseMult',
      kind + 'BaseMultFactor',
      kind + 'CompMult',
      'anomalyDuration',
    )
  else inputs[kind + 'MultZone'] = terms(kind + 'Mult', kind + 'MultFactor')
}
inputs.disorderZone.skillCorrectionBonus = stat('custom:disorderSkillCorrectionBonus')
const curtain = {
  agentId: 'yeshunguang',
  keyword: '明心境',
  names: ['终结技：逐云惊霆', '终结技：斩妄开天', '登场技：照影'],
  threshold: 4,
  lowCap: 2.1,
  highCap: 3,
}
const algorithms = {
  generalMultiplier: (base, bonus, defense, resistance, stagger) =>
    base * bonus * defense * resistance * Math.max(0, stagger),
  additionalBase: (mastery, percent, correction) =>
    Math.round(mastery * (Math.max(0, percent) / 100) * correction),
}
const resultNodes = results.map((item) => ({
  ...item,
  algorithm: 'event',
  inputs: inputs[item.key],
  evaluate: algorithms[item.key],
  curtain: item.key === 'staggerMultiplier' ? curtain : undefined,
}))
const additionalBase = {
  key: 'additionalBase',
  evaluate: algorithms.additionalBase,
  label: '精通附加伤害基值',
  algorithm: 'event',
  inputs: { ...terms('mastery'), skill: context('skillMultiplierSource') },
}
const common = ['defenseMultiplier', 'resistanceMultiplier', 'staggerMultiplier', 'vulnerableMultiplier']
const direct = ['baseDamage', 'dmgMultiplier', ...common, 'specialMultiplier', 'imbueDmgMultiplier']
const attack = [
  ...direct,
  'critMultiplier',
  'pierceDmgMultiplier',
  'directDmgMultZone',
  'settlementDmgMultZone',
]
const anomaly = [...common, 'masteryZone', 'levelZone', 'specialMultiplier', 'mutationZone']
const families = {
  normal: attack,
  pierce: attack,
  sharpen: [...direct, 'sharpenCritZone', 'sharpenDmgMultiplier', 'directDmgMultZone'],
  additionalDamage: [
    'additionalBase',
    'dmgMultiplier',
    ...anomaly,
    'disorderDmgBonusZone',
    'disorderCritZone',
  ],
}
for (const k of anomalyKinds) {
  const mult = k === 'turbulence' || k === 'disorder' ? k + 'Zone' : k + 'MultZone'
  families[k] = ['baseDamage', 'dmgMultiplier', ...anomaly, k + 'DmgBonusZone', mult, k + 'CritZone']
}
const selfRadiance = [
  'remielSelfInCombatAtk',
  'remielSelfInCombatMasteryZone',
  'remielSelfSpecialLevelZone',
  'remielSelfMutationZone',
  'remielSelfStandardLevelZone',
  'remielSelfDefenseMultiplier',
  'remielSelfResistanceMultiplier',
  'vulnerableMultiplier',
  'staggerMultiplier',
  'radianceDmgBonusZone',
  'radianceMultZone',
  'specialMultZone',
  'specialMultiplier',
  'radianceCritZone',
]
// 保持中间值的运算顺序。普通直伤与决算共享同一基础链，按原始分量相加。
function directChain(base, vulnerable, crit, special, imbue, bonus) {
  return (
    base * Math.max(0, vulnerable) * crit * Math.max(0, special) * Math.max(0, imbue) * Math.max(0, bonus)
  )
}
const anomalyChain = (base, bonus, mult) => base * bonus * mult
const timedChain = (base, bonus, mult) => base * mult * bonus
const combine = {
  normal: directChain,
  pierce: directChain,
  sharpen: directChain,
  attributeAnomaly: anomalyChain,
  anomalyRelease: anomalyChain,
  disorder: timedChain,
  turbulence: timedChain,
  additionalDamage: (base, bonus, commonFactor) => base * commonFactor * bonus,
  radiance: (base, bonus, mult, chain, specialMult) =>
    chain
      ? base *
        chain.defenseMultiplier *
        chain.resistanceMultiplier *
        Math.max(0, chain.anomalyVulnerableMultiplier) *
        Math.max(0, chain.staggerMultiplier) *
        bonus *
        mult *
        specialMult *
        Math.max(0, chain.specialMultiplier)
      : anomalyChain(base, bonus, mult),
}
const formulaRows = Object.entries(families).map(([key, keys]) => ({
  key,
  combine: combine[key],
  ...resolveSkillDamageFormula(key),
  finals: [...keys, 'finalDmgMultiplier'],
  self: key === 'radiance' ? [...selfRadiance, 'finalDmgMultiplier'] : undefined,
}))

// 百分比条目在效果中使用完整键，存量修饰字典沿用短键。
const registeredStats = [
  ['disorderSkillCorrectionBonus', '紊乱招式修正加值'],
  ['emberMarkRatio', '烬痕比例'],
  ['emberMarkAccumulationBonus', '烬痕积攒量提升'],
  ['finalDamageRatio', '最终伤害比例'],
  ['bangbooMightRatio', '一布之力比例'],
].map(([key, label]) => ({ key: 'custom:' + key, label, unit: 'percent', storageKey: key }))
const independent = [
  {
    key: 'custom:emberMark',
    label: '烬痕区',
    algorithm: 'scaledPercentSum',
    order: 200,
    inputs: { base: stat('custom:emberMarkRatio'), scale: stat('custom:emberMarkAccumulationBonus') },
  },
  {
    key: 'custom:finalDamage',
    label: '最终伤害区',
    algorithm: 'percentSum',
    order: 201,
    inputs: { base: stat('custom:finalDamageRatio') },
  },
  {
    key: 'custom:bangbooMight',
    label: '一布之力区',
    algorithm: 'percentSum',
    order: 202,
    inputs: { base: stat('custom:bangbooMightRatio') },
  },
]
function index(rows, kind) {
  const map = Object.create(null)
  for (const item of rows) {
    if (!item.key || Object.hasOwn(map, item.key)) throw Error(kind + ' 重复或缺少键 ' + item.key)
    map[item.key] = item
  }
  return map
}
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

export function createDamageZoneRegistry({
  stats: extraStats = [],
  nodes: extraNodes = [],
  formulas: extraFormulas = [],
} = {}) {
  const stats = index(
    [...fields, ...registeredStats, ...extraStats].map((s) => ({
      option: statOption(s),
      defaultValue: 0,
      merge: s.key === 'disorderStaggerFloor' ? 'max' : 'sum',
      ...s,
    })),
    '条目',
  )
  for (const key of byStat.keys()) if (!stats[key]) throw Error('选项缺失条目 ' + key)
  const nodes = index(
    [...panel, ...resultNodes, additionalBase, ...independent, ...extraNodes].map((n) => ({
      order: 0,
      providers: 'all',
      ...n,
      ...(['percentSum', 'scaledPercentSum'].includes(n.algorithm) ? { outputUnit: 'factor' } : {}),
    })),
    '节点',
  )
  const formulas = index(
    [...formulaRows, ...extraFormulas].map((f) => ({ ...f, finals: [...f.finals], self: f.self?.slice() })),
    '公式',
  )
  const seen = new Set(),
    stack = []
  function visit(key) {
    if (seen.has(key)) return
    if (stack.includes(key)) throw Error('循环依赖 ' + [...stack, key].join(' → '))
    const n = nodes[key]
    if (!n) throw Error('缺失节点 ' + [...stack, key].join(' → '))
    if (!['event', 'panel', 'percentSum', 'scaledPercentSum'].includes(n.algorithm))
      throw Error('未知算法 ' + key)
    if (!['all', 'owner', 'team'].includes(n.providers)) throw Error(key + ' 未知来源 ' + n.providers)
    if (!n.inputs) throw Error('缺失输入 ' + key)
    stack.push(key)
    for (const ref of Object.values(n.inputs)) {
      if (ref.kind === 'node') {
        visit(ref.key)
        if (n.algorithm.endsWith('Sum') && nodes[ref.key].outputUnit !== 'percent')
          throw Error(key + ' 需要百分点，不能直接引用节点 ' + ref.key)
      } else if (ref.kind === 'stat' && !stats[ref.key]) throw Error(key + ' 缺失条目 ' + ref.key)
      else if (ref.kind === 'stat' && n.algorithm.endsWith('Sum') && stats[ref.key].unit !== 'percent')
        throw Error(key + ' 需要百分点，不能直接引用条目 ' + ref.key)
      else if (
        !['stat', 'context'].includes(ref.kind) ||
        (ref.kind === 'context' && n.algorithm.endsWith('Sum'))
      )
        throw Error(key + ' 未知输入 ' + ref.kind)
    }
    stack.pop()
    seen.add(key)
  }
  for (const key of Object.keys(nodes)) visit(key)
  const products = Object.values(nodes)
    .filter((n) => n.algorithm === 'percentSum' || n.algorithm === 'scaledPercentSum')
    .sort((a, b) => a.order - b.order)
  for (const n of products) {
    for (const type of n.appliesTo ?? Object.keys(formulas)) {
      if (!formulas[type]) throw Error(n.key + ' 未知公式 ' + type)
      formulas[type].finals.push(n.key)
      formulas[type].self?.push(n.key)
    }
  }
  for (const f of Object.values(formulas)) {
    for (const keys of [f.finals, f.self].filter(Boolean)) {
      if (new Set(keys).size !== keys.length) throw Error(f.key + ' 重复乘区')
      keys.forEach(visit)
    }
    f.products = products.filter((n) => f.finals.includes(n.key))
  }
  const options = [
    ...groups,
    ...Object.values(stats)
      .map((s) => s.option)
      .filter((o) => o.tier === 3),
  ]
  return freeze({ stats, nodes, formulas, products, options })
}
export const damageZoneRegistry = createDamageZoneRegistry()

// 锐化增伤在收集阶段就要按事件过滤，旧数据或手填条件都不能把它变成通用加成。
// 其余锁定项仍由各自的公式分支处理，不能统一排除出通用面板。
export function requiredBuffDamageTypes(stat) {
  if (stat === 'sharpenDmgBonus') return damageZoneRegistry.stats[stat].option.lockedTypes
}

export function registeredFormula(type) {
  if (!Object.hasOwn(damageZoneRegistry.formulas, type))
    throw Error('无效的招式伤害类型（原值：' + type + '）')
  return damageZoneRegistry.formulas[type]
}
export const fixedFields = Object.values(damageZoneRegistry.stats).filter((s) => !s.storageKey)
export const fixedStatKeys = fixedFields.map((s) => s.key)

export const CUSTOM_BUFF_STAT_KEY_PATTERN = /^custom:[A-Za-z][A-Za-z0-9_.-]{0,63}$/
export const factorKeys = fixedStatKeys.filter((k) => k.endsWith('Factor'))
