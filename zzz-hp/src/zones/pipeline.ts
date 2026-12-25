import { ADDITIONAL_DAMAGE_LABEL } from '@shared/skillDefinition.js'

/** 仅投影事件已求出的阶段值。 */
export type StageKind = 'source' | 'multiplier' | 'combine' | 'final'

/** 阶段类型展示名（用户端与管理端共用，避免两处各写一份） */
export const STAGE_KIND_LABELS: Record<StageKind, string> = {
  source: '基础',
  multiplier: '乘数',
  combine: '合并',
  final: '结算',
}

export interface StageDefinition {
  id: string
  kind: StageKind
  label: string
  group: string
  order: number
  /** 求值模块白名单名；只用于配置与展示，求值仍按阶段 id 映射现有数值 */
  module?: string
  /** 依赖的阶段 id（final 汇总用） */
  inputs?: readonly string[]
}

export interface DamageChainDefinition {
  id: string
  label: string
  appliesTo: {
    damageKinds: readonly string[]
    /** 基础伤害来源（atk/def/pierce）；缺省 = 不限 */
    baseDamageSources?: readonly string[]
  }
  stages: readonly StageDefinition[]
}

export interface StageTraceEntry extends StageDefinition {
  value: number
}

const DIRECT_STAGE_IDS = ['base', 'dmg', 'defense', 'resistance', 'stagger', 'vulnerable', 'crit', 'directMult', 'settlement', 'pierce', 'imbue', 'sharpen', 'special', 'finalDmg'] as const
const ANOMALY_STAGE_IDS = ['base', 'dmg', 'defense', 'resistance', 'stagger', 'vulnerable', 'mastery', 'level', 'mutation', 'dmgBonus', 'mult', 'crit', 'special', 'finalDmg'] as const
const RADIANCE_SELF_STAGE_IDS = ['selfAtk', 'selfMastery', 'specialLevel', 'mutation', 'defense', 'resistance', 'vulnerable', 'stagger', 'radianceBonus', 'radianceMult', 'crit', 'special', 'finalDmg'] as const

/** 异常类子链路：阶段集合与取值逻辑相同，只有子类阶段的语义标签随子类变化。 */
interface AnomalySubChainSpec {
  /** 链路 id 与伤害类型 id 一致（`attributeAnomaly` 等） */
  id: string
  label: string
  /** 子类增伤区展示名 */
  bonusLabel: string
  /** 子类倍率区展示名 */
  multLabel: string
  /** 子类暴击区展示名 */
  critLabel: string
}

const ANOMALY_SUB_CHAIN_SPECS: readonly AnomalySubChainSpec[] = Object.freeze([
  { id: 'attributeAnomaly', label: '属性异常链路', bonusLabel: '属性异常增伤区', multLabel: '属性异常倍率区', critLabel: '属性异常暴击区' },
  { id: 'anomalyRelease', label: '异放链路', bonusLabel: '异放增伤区', multLabel: '异放倍率区', critLabel: '异放暴击区' },
  { id: 'disorder', label: '紊乱链路', bonusLabel: '紊乱增伤区', multLabel: '紊乱倍率区', critLabel: '紊乱暴击区' },
  { id: 'turbulence', label: '乱流链路', bonusLabel: '乱流增伤区', multLabel: '乱流倍率区', critLabel: '乱流暴击区' },
  // 基础耀变（非蕾米本人）：与其它异常子类同构，只是子类阶段换成耀变口径
  { id: 'radiance', label: '耀变链路', bonusLabel: '耀变增伤区', multLabel: '耀变倍率区', critLabel: '耀变暴击区' },
  { id: 'additionalDamage', label: `${ADDITIONAL_DAMAGE_LABEL}链路`, bonusLabel: '紊乱增伤区', multLabel: `${ADDITIONAL_DAMAGE_LABEL}倍率区（已并入基值）`, critLabel: '紊乱暴击区' },
])

/** 异常通用链路 id：未命中任何子链路时的兜底（子类取值仍按 `anomalySubKind`） */
export const GENERIC_ANOMALY_CHAIN_ID = 'anomaly'

const ANOMALY_SUB_CHAIN_IDS: ReadonlySet<string> = new Set(ANOMALY_SUB_CHAIN_SPECS.map((spec) => spec.id))

function buildAnomalyChain(spec: AnomalySubChainSpec): DamageChainDefinition {
  const group = spec.id
  return {
    id: spec.id,
    label: spec.label,
    appliesTo: { damageKinds: [spec.id] },
    stages: [
      { id: 'base', kind: 'source', label: '异常基础伤害', group, order: 10, module: 'anomalyBase' },
      { id: 'dmg', kind: 'multiplier', label: '增伤区', group, order: 20, module: 'percentSum' },
      { id: 'defense', kind: 'multiplier', label: '防御区', group, order: 30, module: 'defenseMultiplier' },
      { id: 'resistance', kind: 'multiplier', label: '抗性区', group, order: 40, module: 'resistanceMultiplier' },
      { id: 'stagger', kind: 'multiplier', label: '失衡易伤区', group, order: 45, module: 'stagger' },
      { id: 'vulnerable', kind: 'multiplier', label: '易伤区', group, order: 50, module: 'vulnerable' },
      { id: 'mastery', kind: 'multiplier', label: '精通区', group, order: 60, module: 'masteryZone' },
      { id: 'level', kind: 'multiplier', label: '等级区', group, order: 70, module: 'levelZone' },
      { id: 'mutation', kind: 'multiplier', label: '异化系数区', group, order: 75, module: 'mutationZone' },
      { id: 'dmgBonus', kind: 'multiplier', label: spec.bonusLabel, group, order: 80, module: 'subtypeBonus' },
      { id: 'mult', kind: 'multiplier', label: spec.multLabel, group, order: 90, module: 'subtypeMult' },
      { id: 'crit', kind: 'multiplier', label: spec.critLabel, group, order: 100, module: 'crit' },
      { id: 'special', kind: 'multiplier', label: '特殊乘区', group, order: 110, module: 'specialMult' },
      { id: 'finalDmg', kind: 'multiplier', label: '最终伤害区', group, order: 115, module: 'finalDmgBonus' },
      { id: 'final', kind: 'final', label: '期望伤害', group, order: 120, module: 'product', inputs: ANOMALY_STAGE_IDS },
    ],
  }
}

/** 内置链路定义：阶段顺序、展示名与模块名。数值仍由 damageCalc 现有链路产生。 */
export const BUILT_IN_DAMAGE_CHAINS: readonly DamageChainDefinition[] = Object.freeze([
  {
    id: 'direct',
    label: '纯直伤链路',
    appliesTo: { damageKinds: ['direct'], baseDamageSources: ['atk', 'def'] },
    stages: [
      { id: 'base', kind: 'source', label: '基础伤害', group: 'direct', order: 10, module: 'baseDamage' },
      { id: 'dmg', kind: 'multiplier', label: '增伤区', group: 'direct', order: 20, module: 'percentSum' },
      { id: 'defense', kind: 'multiplier', label: '防御区', group: 'direct', order: 30, module: 'defenseMultiplier' },
      { id: 'resistance', kind: 'multiplier', label: '抗性区', group: 'direct', order: 40, module: 'resistanceMultiplier' },
      { id: 'stagger', kind: 'multiplier', label: '失衡易伤区', group: 'direct', order: 45, module: 'stagger' },
      { id: 'vulnerable', kind: 'multiplier', label: '易伤区', group: 'direct', order: 50, module: 'vulnerable' },
      { id: 'crit', kind: 'multiplier', label: '暴击区', group: 'direct', order: 60, module: 'crit' },
      { id: 'directMult', kind: 'multiplier', label: '直伤倍率区', group: 'direct', order: 70, module: 'directMult' },
      { id: 'settlement', kind: 'multiplier', label: '决算倍率区', group: 'direct', order: 80, module: 'settlementMult' },
      { id: 'pierce', kind: 'multiplier', label: '贯穿增伤区', group: 'direct', order: 90, module: 'pierceBonus' },
      { id: 'sharpen', kind: 'multiplier', label: '锐化伤害提升区', group: 'direct', order: 100, module: 'sharpenBonus' },
      { id: 'imbue', kind: 'multiplier', label: '浸染增伤区', group: 'direct', order: 105, module: 'imbueBonus' },
      { id: 'special', kind: 'multiplier', label: '特殊乘区', group: 'direct', order: 110, module: 'specialMult' },
      { id: 'finalDmg', kind: 'multiplier', label: '最终伤害区', group: 'direct', order: 115, module: 'finalDmgBonus' },
      { id: 'final', kind: 'final', label: '期望伤害', group: 'direct', order: 120, module: 'product', inputs: DIRECT_STAGE_IDS },
    ],
  },
  {
    id: 'sharpen',
    label: '锋御·锐化链路',
    appliesTo: { damageKinds: ['sharpen'], baseDamageSources: ['def'] },
    stages: [
      { id: 'base', kind: 'source', label: '防御力基础', group: 'sharpen', order: 10, module: 'baseDamage' },
      { id: 'dmg', kind: 'multiplier', label: '增伤区', group: 'sharpen', order: 20, module: 'percentSum' },
      { id: 'defense', kind: 'multiplier', label: '防御区', group: 'sharpen', order: 30, module: 'defenseMultiplier' },
      { id: 'resistance', kind: 'multiplier', label: '抗性区', group: 'sharpen', order: 40, module: 'resistanceMultiplier' },
      { id: 'stagger', kind: 'multiplier', label: '失衡易伤区', group: 'sharpen', order: 45, module: 'stagger' },
      { id: 'vulnerable', kind: 'multiplier', label: '易伤区', group: 'sharpen', order: 50, module: 'vulnerable' },
      { id: 'crit', kind: 'multiplier', label: '锐爆区', group: 'sharpen', order: 60, module: 'sharpenCrit' },
      { id: 'directMult', kind: 'multiplier', label: '直伤倍率区', group: 'sharpen', order: 70, module: 'directMult' },
      { id: 'sharpen', kind: 'multiplier', label: '锐化伤害提升区', group: 'sharpen', order: 100, module: 'sharpenBonus' },
      { id: 'imbue', kind: 'multiplier', label: '浸染增伤区', group: 'sharpen', order: 105, module: 'imbueBonus' },
      { id: 'special', kind: 'multiplier', label: '特殊乘区', group: 'sharpen', order: 110, module: 'specialMult' },
      { id: 'finalDmg', kind: 'multiplier', label: '最终伤害区', group: 'sharpen', order: 115, module: 'finalDmgBonus' },
      { id: 'final', kind: 'final', label: '期望伤害', group: 'sharpen', order: 120, module: 'product', inputs: ['base', 'dmg', 'defense', 'resistance', 'stagger', 'vulnerable', 'crit', 'directMult', 'sharpen', 'imbue', 'special', 'finalDmg'] },
    ],
  },
  {
    id: 'pierce',
    label: '命破链路',
    appliesTo: { damageKinds: ['direct'], baseDamageSources: ['pierce'] },
    stages: [
      { id: 'base', kind: 'source', label: '贯穿力基础', group: 'direct', order: 10, module: 'baseDamage' },
      { id: 'dmg', kind: 'multiplier', label: '增伤区', group: 'direct', order: 20, module: 'percentSum' },
      { id: 'defense', kind: 'multiplier', label: '防御区', group: 'direct', order: 30, module: 'defenseMultiplier' },
      { id: 'resistance', kind: 'multiplier', label: '抗性区', group: 'direct', order: 40, module: 'resistanceMultiplier' },
      { id: 'stagger', kind: 'multiplier', label: '失衡易伤区', group: 'direct', order: 45, module: 'stagger' },
      { id: 'vulnerable', kind: 'multiplier', label: '易伤区', group: 'direct', order: 50, module: 'vulnerable' },
      { id: 'crit', kind: 'multiplier', label: '暴击区', group: 'direct', order: 60, module: 'crit' },
      { id: 'directMult', kind: 'multiplier', label: '直伤倍率区', group: 'direct', order: 70, module: 'directMult' },
      { id: 'settlement', kind: 'multiplier', label: '决算倍率区', group: 'direct', order: 80, module: 'settlementMult' },
      { id: 'pierce', kind: 'multiplier', label: '贯穿增伤区', group: 'direct', order: 90, module: 'pierceBonus' },
      { id: 'imbue', kind: 'multiplier', label: '浸染增伤区', group: 'direct', order: 105, module: 'imbueBonus' },
      { id: 'special', kind: 'multiplier', label: '特殊乘区', group: 'direct', order: 110, module: 'specialMult' },
      { id: 'finalDmg', kind: 'multiplier', label: '最终伤害区', group: 'direct', order: 115, module: 'finalDmgBonus' },
      { id: 'final', kind: 'final', label: '期望伤害', group: 'direct', order: 120, module: 'product', inputs: ['base', 'dmg', 'defense', 'resistance', 'stagger', 'vulnerable', 'crit', 'directMult', 'settlement', 'pierce', 'imbue', 'special', 'finalDmg'] },
    ],
  },
  {
    id: GENERIC_ANOMALY_CHAIN_ID,
    label: '异常通用链路',
    appliesTo: { damageKinds: ['attributeAnomaly', 'anomalyRelease', 'disorder', 'turbulence', 'radiance', 'additionalDamage'] },
    stages: [
      { id: 'base', kind: 'source', label: '异常基础伤害', group: 'anomaly', order: 10, module: 'anomalyBase' },
      { id: 'dmg', kind: 'multiplier', label: '增伤区', group: 'anomaly', order: 20, module: 'percentSum' },
      { id: 'defense', kind: 'multiplier', label: '防御区', group: 'anomaly', order: 30, module: 'defenseMultiplier' },
      { id: 'resistance', kind: 'multiplier', label: '抗性区', group: 'anomaly', order: 40, module: 'resistanceMultiplier' },
      { id: 'stagger', kind: 'multiplier', label: '失衡易伤区', group: 'anomaly', order: 45, module: 'stagger' },
      { id: 'vulnerable', kind: 'multiplier', label: '易伤区', group: 'anomaly', order: 50, module: 'vulnerable' },
      { id: 'mastery', kind: 'multiplier', label: '精通区', group: 'anomaly', order: 60, module: 'masteryZone' },
      { id: 'level', kind: 'multiplier', label: '等级区', group: 'anomaly', order: 70, module: 'levelZone' },
      { id: 'mutation', kind: 'multiplier', label: '异化系数区', group: 'anomaly', order: 75, module: 'mutationZone' },
      { id: 'dmgBonus', kind: 'multiplier', label: '子类增伤区', group: 'anomaly', order: 80, module: 'subtypeBonus' },
      { id: 'mult', kind: 'multiplier', label: '子类倍率区', group: 'anomaly', order: 90, module: 'subtypeMult' },
      { id: 'crit', kind: 'multiplier', label: '子类暴击区', group: 'anomaly', order: 100, module: 'crit' },
      { id: 'special', kind: 'multiplier', label: '特殊乘区', group: 'anomaly', order: 110, module: 'specialMult' },
      { id: 'finalDmg', kind: 'multiplier', label: '最终伤害区', group: 'anomaly', order: 115, module: 'finalDmgBonus' },
      { id: 'final', kind: 'final', label: '期望伤害', group: 'anomaly', order: 120, module: 'product', inputs: ANOMALY_STAGE_IDS },
    ],
  },
  ...ANOMALY_SUB_CHAIN_SPECS.map(buildAnomalyChain),
  {
    id: 'radiance-self',
    label: '蕾米埃尔本人耀变链路',
    appliesTo: { damageKinds: ['radiance'] },
    stages: [
      { id: 'selfAtk', kind: 'source', label: '局内攻击力', group: 'radianceSelf', order: 10, module: 'panel.atk' },
      { id: 'selfMastery', kind: 'multiplier', label: '局内精通区', group: 'radianceSelf', order: 20, module: 'masteryZone' },
      { id: 'specialLevel', kind: 'multiplier', label: '特殊等级区', group: 'radianceSelf', order: 30, module: 'specialLevelZone' },
      { id: 'mutation', kind: 'multiplier', label: '异化系数区', group: 'radianceSelf', order: 40, module: 'mutationZone' },
      { id: 'defense', kind: 'multiplier', label: '防御区', group: 'radianceSelf', order: 50, module: 'defenseMultiplier' },
      { id: 'resistance', kind: 'multiplier', label: '抗性区', group: 'radianceSelf', order: 60, module: 'resistanceMultiplier' },
      { id: 'vulnerable', kind: 'multiplier', label: '易伤区', group: 'radianceSelf', order: 70, module: 'vulnerable' },
      { id: 'stagger', kind: 'multiplier', label: '失衡易伤区', group: 'radianceSelf', order: 80, module: 'stagger' },
      { id: 'radianceBonus', kind: 'multiplier', label: '耀变增伤区', group: 'radianceSelf', order: 90, module: 'subtypeBonus' },
      { id: 'radianceMult', kind: 'multiplier', label: '耀变倍率区', group: 'radianceSelf', order: 100, module: 'subtypeMult' },
      { id: 'crit', kind: 'multiplier', label: '耀变暴击区', group: 'radianceSelf', order: 110, module: 'crit' },
      { id: 'special', kind: 'multiplier', label: '特殊乘区', group: 'radianceSelf', order: 120, module: 'specialMult' },
      { id: 'finalDmg', kind: 'multiplier', label: '最终伤害区', group: 'radianceSelf', order: 125, module: 'finalDmgBonus' },
      { id: 'final', kind: 'final', label: '期望伤害', group: 'radianceSelf', order: 130, module: 'product', inputs: RADIANCE_SELF_STAGE_IDS },
    ],
  },
])

const CHAIN_BY_ID = new Map(BUILT_IN_DAMAGE_CHAINS.map((chain) => [chain.id, chain]))

export function getDamageChain(id: string): DamageChainDefinition | null {
  return CHAIN_BY_ID.get(id) ?? null
}

export function resolveDamageChainId(options: {
  damageKind: string
  isSelfRadiance?: boolean
  baseDamageSource?: string | null
  useSharpen?: boolean
}): string {
  if (options.damageKind === 'normal') return 'direct'
  if (options.damageKind === 'pierce') return 'pierce'
  if (options.isSelfRadiance && options.damageKind === 'radiance') return 'radiance-self'
  if (options.damageKind === 'sharpen') return 'sharpen'
  if (ANOMALY_SUB_CHAIN_IDS.has(options.damageKind)) return options.damageKind
  if (options.useSharpen) return 'sharpen'
  if (options.damageKind === 'direct') {
    return options.baseDamageSource === 'pierce' ? 'pierce' : 'direct'
  }
  return GENERIC_ANOMALY_CHAIN_ID
}

export function buildStageTrace(
  chainId: string,
  values: Record<string, number | undefined | null>,
  stages?: readonly StageDefinition[],
): { chainId: string; stages: StageTraceEntry[] } {
  const definitions = stages ?? getDamageChain(chainId)?.stages ?? []
  const entries: StageTraceEntry[] = []
  for (const definition of definitions) {
    const value = values[definition.id]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    entries.push({ ...definition, value })
  }
  return { chainId, stages: entries }
}
