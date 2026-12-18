import { formatAttributeUnit } from './attributeCategories'
import { readPanelSourceValue } from '@shared/panelSourceValue.js'
import { fixedFields } from '@shared/damageZoneRegistry.js'
import type {
  AgentBasePanel,
  AgentMindscapeRankBuffs,
  BuffStatKey,
  BuffStatModifiers,
  WengineAdvancedStats,
} from '@/types/calculator'
import {
  flatModsToEffects,
  normalizeBuffEffectBlocks,
  normalizeBuffEffects,
  packFromBlocks,
  packFromEffects,
  wrapEffectsAsBlocks,
} from '@/utils/buffEffect'
import { normalizeBuffMultFactorDelta } from '@/utils/multFactorPercent'
import type { AgentElement } from '@/constants/agentElements'

export { AGENT_ELEMENTS, type AgentElement } from '@/constants/agentElements'

export const AGENT_ROLES = ['强攻', '击破', '异常', '支援', '防护', '命破', '锋御'] as const
export const WENGINE_RARITIES = ['S', 'A', 'B'] as const
export type WengineRarity = (typeof WENGINE_RARITIES)[number]

export type AgentRole = (typeof AGENT_ROLES)[number]

/** 音擎职业与角色一致时增益才生效；任一方职业为空时放行（兼容未填数据） */
export function isWengineProfessionMatch(
  agentProfession: string | null | undefined,
  wengineProfession: string | null | undefined,
) {
  const agent = String(agentProfession ?? '').trim()
  const wengine = String(wengineProfession ?? '').trim()
  if (!agent || !wengine) return true
  return agent === wengine
}

export const AGENT_MINDSCAPE_RANKS = [0, 1, 2, 3, 4, 5, 6] as const
export const REFINEMENT_RANKS = [1, 2, 3, 4, 5] as const
export type RefinementRank = (typeof REFINEMENT_RANKS)[number]

export const SUPPORT_STAT_OPTIONS = [
  { id: 'hp', label: '生命值' },
  { id: 'atk', label: '攻击力' },
  { id: 'critRate', label: '暴击率' },
  { id: 'critDmg', label: '暴击伤害' },
  { id: 'dmgBonus', label: '增伤' },
  { id: 'penRate', label: '穿透率' },
  { id: 'pen', label: '穿透值' },
  { id: 'resPen', label: '抗穿' },
] as const

export const BUFF_STAT_FIELDS: {
  key: BuffStatKey
  label: string
  unit: 'percent' | 'flat' | 'factor'
  hint: string
}[] = fixedFields as { key: BuffStatKey; label: string; unit: 'percent' | 'flat' | 'factor'; hint: string }[]

/** 招式专属字段（管理端招式 scope 可选） */
export const SKILL_BUFF_STAT_KEYS: BuffStatKey[] = ['skillDmgBonus', 'skillMultiplierBonus']

export const GENERAL_BUFF_STAT_FIELDS = BUFF_STAT_FIELDS.filter(
  (field) => !SKILL_BUFF_STAT_KEYS.includes(field.key),
)

export const SKILL_BUFF_STAT_FIELDS = BUFF_STAT_FIELDS.filter((field) =>
  SKILL_BUFF_STAT_KEYS.includes(field.key),
)

/** 角色面板异常倍率% 默认值（与公共招式 baseMult 同一套数字，招式侧不再额外乘） */
export const ANOMALY_MULT_BY_ELEMENT: Record<AgentElement, number> = {
  冰: 500,
  物理: 713,
  火: 50,
  电: 125,
  以太: 62.5,
  风: 1250,
  流明: 0,
}

export function defaultAnomalyMultByElement(element: string): number {
  return ANOMALY_MULT_BY_ELEMENT[element as AgentElement] ?? 0
}

export function isMiyabiAgent(agentIdOrName = ''): boolean {
  const text = agentIdOrName.trim().toLowerCase()
  return text === 'miyabi' || text.includes('星见雅') || text.includes('miyabi')
}

export function defaultDisorderCompMultByElement(element: string, agentIdOrName = ''): number {
  if (element === '风') return 0
  if (isMiyabiAgent(agentIdOrName)) return 75
  const disorderCompByElement: Record<string, number> = {
    物理: 7.5,
    冰: 7.5,
    火: 50,
    电: 125,
    以太: 62.5,
  }
  return disorderCompByElement[element] ?? 0
}

/** 紊乱相关默认值（按属性；星见雅单独处理） */
export function defaultDisorderStats(
  element: string,
  agentIdOrName = '',
): {
  disorderBaseMult: number
  anomalyDuration: number
  disorderCompMult: number
} {
  if (element === '风') {
    return { disorderBaseMult: 0, anomalyDuration: 30, disorderCompMult: 0 }
  }
  if (isMiyabiAgent(agentIdOrName)) {
    return { disorderBaseMult: 600, anomalyDuration: 20, disorderCompMult: 75 }
  }
  return {
    disorderBaseMult: 450,
    anomalyDuration: 10,
    disorderCompMult: defaultDisorderCompMultByElement(element, agentIdOrName),
  }
}

/** 乱流相关默认值（补偿倍率数值与紊乱相同但字段独立） */
export function defaultTurbulenceStats(
  element: string,
  agentIdOrName = '',
): {
  turbulenceBaseMult: number
  turbulenceCompMult: number
} {
  if (isMiyabiAgent(agentIdOrName)) {
    return {
      turbulenceBaseMult: 0,
      turbulenceCompMult: defaultDisorderCompMultByElement(element, agentIdOrName),
    }
  }
  const turbulenceBaseByElement: Record<string, number> = {
    物理: 800,
    冰: 1300,
    火: 900,
    电: 650,
    以太: 650,
  }
  return {
    turbulenceBaseMult: turbulenceBaseByElement[element] ?? 0,
    turbulenceCompMult: defaultDisorderCompMultByElement(element, agentIdOrName),
  }
}

/**
 * 紊乱/乱流有效持续时间：先按属性换算（火/以太 ÷ 0.5），再向下取整。
 * 与对照站 ⌊t⌋ / ⌊t/0.5⌋ 口径一致。
 */
export function effectiveAnomalyDuration(duration: number, element: string): number {
  const safe = Number.isFinite(duration) ? Math.max(0, duration) : 0
  if (element === '火' || element === '以太') return Math.floor(safe / 0.5)
  return Math.floor(safe)
}

export function buffStatFieldLabel(field: (typeof BUFF_STAT_FIELDS)[number]) {
  return formatAttributeUnit(field.label, field.unit)
}

export function normalizeTwoPieceMods(value: unknown): BuffStatModifiers {
  const mods = normalizeBuffStatModifiers(value)
  if (!mods.externalHpPercent && mods.inCombatHpPercent) {
    mods.externalHpPercent = mods.inCombatHpPercent
  }
  if (!mods.externalAtkPercent && mods.inCombatAtkPercent) {
    mods.externalAtkPercent = mods.inCombatAtkPercent
  }
  if (!mods.externalDefPercent && mods.inCombatDefPercent) {
    mods.externalDefPercent = mods.inCombatDefPercent
  }
  mods.inCombatHpPercent = 0
  mods.inCombatAtkPercent = 0
  mods.inCombatDefPercent = 0
  return mods
}

export function hasNonZeroBuffMods(mods: BuffStatModifiers): boolean {
  return BUFF_STAT_FIELDS.some((field) => mods[field.key] !== 0)
}

export function normalizeWengineRarity(value: unknown): WengineRarity {
  if (value === 'S' || value === 'A' || value === 'B') return value
  return 'A'
}

export function createEmptyBuffStatModifiers(): BuffStatModifiers {
  return {
    hp: 0,
    inCombatHpPercent: 0,
    inCombatAtkPercent: 0,
    inCombatDefPercent: 0,
    externalHpPercent: 0,
    externalAtkPercent: 0,
    externalDefPercent: 0,
    atk: 0,
    def: 0,
    dmgBonus: 0,
    critRate: 0,
    critDmg: 0,
    penRate: 0,
    reduceDefense: 0,
    resPen: 0,
    mastery: 0,
    impactPercent: 0,
    anomalyControl: 0,
    anomalyControlPercent: 0,
    energyRegen: 0,
    energyRegenFlat: 0,
    pierce: 0,
    pierceDmgBonus: 0,
    imbueDmgBonus: 0,
    finalDmgBonus: 0,
    sharpenDmgBonus: 0,
    sharpenCritDmgBonus: 0,
    dmgPenalty: 0,
    vulnerable: 0,
    directVulnerable: 0,
    anomalyVulnerable: 0,
    dmgReduction: 0,
    directDmgReduction: 0,
    anomalyDmgReduction: 0,
    globalStaggerVulnerable: 0,
    staggerVulnerable: 0,
    staggerVulnerableOnly: 0,
    disorderStaggerFloor: 0,
    special: 0,
    attributeAnomalyCritRate: 0,
    attributeAnomalyCritDmg: 0,
    attributeAnomalyDmgBonus: 0,
    anomalyReleaseDmgBonus: 0,
    anomalyReleaseCritRate: 0,
    anomalyReleaseCritDmg: 0,
    turbulenceCritRate: 0,
    turbulenceCritDmg: 0,
    radianceCritRate: 0,
    radianceCritDmg: 0,
    disorderCritRate: 0,
    disorderCritDmg: 0,
    anomalyReleaseMult: 0,
    directDmgMult: 0,
    settlementDmgMult: 0,
    attributeAnomalyMult: 0,
    disorderBaseMult: 0,
    anomalyDuration: 0,
    disorderCompMult: 0,
    turbulenceBaseMult: 0,
    turbulenceCompMult: 0,
    disorderDmgBonus: 0,
    turbulenceDmgBonus: 0,
    skillDmgBonus: 0,
    skillMultiplierBonus: 0,
    directDmgMultFactor: 0,
    attributeAnomalyMultFactor: 0,
    anomalyReleaseMultFactor: 0,
    disorderBaseMultFactor: 0,
    turbulenceBaseMultFactor: 0,
    radianceMult: 0,
    radianceDmgBonus: 0,
    radianceResPen: 0,
    specialMult: 0,
    mutationCoeff: 0,
    radianceMultFactor: 0,
    specialMultFactor: 0,
    mutationCoeffFactor: 0,
    custom: {},
  }
}

export function createEmptySelfTeamBuffs(): AgentMindscapeRankBuffs {
  return packFromEffects([])
}

export function createEmptyMindscapeBuffs() {
  return AGENT_MINDSCAPE_RANKS.map(() => createEmptySelfTeamBuffs())
}

export function createEmptyMindscapeNotes(): string[] {
  return AGENT_MINDSCAPE_RANKS.map(() => '')
}

export function normalizeMindscapeNotes(value: unknown): string[] {
  if (!Array.isArray(value)) return createEmptyMindscapeNotes()
  return AGENT_MINDSCAPE_RANKS.map((_, index) =>
    typeof value[index] === 'string' ? value[index] : '',
  )
}

export function getMindscapeNote(agent: { mindscapeNotes?: string[] }, rank: number): string {
  const clampedRank = Math.min(6, Math.max(0, Math.round(rank)))
  return agent.mindscapeNotes?.[clampedRank]?.trim() ?? ''
}

export function createEmptyRefinementMods() {
  return REFINEMENT_RANKS.map(() => createEmptyBuffStatModifiers())
}

export function createEmptyWengineRefinementBuffs(): AgentMindscapeRankBuffs[] {
  return REFINEMENT_RANKS.map(() => createEmptySelfTeamBuffs())
}

function readNumber(value: unknown) {
  const num = Number(value)
  return Number.isFinite(num) ? num : 0
}

const BUFF_MULT_FACTOR_KEYS: BuffStatKey[] = [
  'directDmgMultFactor',
  'attributeAnomalyMultFactor',
  'anomalyReleaseMultFactor',
  'disorderBaseMultFactor',
  'turbulenceBaseMultFactor',
  'radianceMultFactor',
  'specialMultFactor',
  'mutationCoeffFactor',
]

export function normalizeBuffStatModifiers(value: unknown): BuffStatModifiers {
  const empty = createEmptyBuffStatModifiers()
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return empty
  }
  const entry = value as Record<string, unknown>
  const result = { ...empty }
  for (const field of BUFF_STAT_FIELDS) {
    const raw = readNumber(entry[field.key])
    if (BUFF_MULT_FACTOR_KEYS.includes(field.key)) {
      result[field.key] = normalizeBuffMultFactorDelta(raw)
    } else {
      result[field.key] = raw
    }
  }
  if (readNumber(entry.externalAtkPercent) && !result.inCombatAtkPercent) {
    result.inCombatAtkPercent = readNumber(entry.externalAtkPercent)
  }
  if (readNumber(entry.externalDefPercent) && !result.inCombatDefPercent) {
    result.inCombatDefPercent = readNumber(entry.externalDefPercent)
  }
  return result
}

export function normalizeSelfTeamBuffs(value: unknown): AgentMindscapeRankBuffs {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entry = value as Record<string, unknown>
    if (Array.isArray(entry.effectBlocks) && entry.effectBlocks.length > 0) {
      return packFromBlocks(normalizeBuffEffectBlocks(entry.effectBlocks))
    }
    if (Array.isArray(entry.effects) && entry.effects.length > 0) {
      return packFromEffects(normalizeBuffEffects(entry.effects))
    }
    if (entry.selfMods || entry.teamMods) {
      const selfMods = normalizeBuffStatModifiers(entry.selfMods)
      const teamMods = normalizeBuffStatModifiers(entry.teamMods)
      return packFromEffects([
        ...flatModsToEffects(selfMods, 'self'),
        ...flatModsToEffects(teamMods, 'team'),
      ])
    }
    if (entry.selfBuffs || entry.teamBuffs) {
      return packFromEffects([
        ...flatModsToEffects(normalizeBuffStatModifiers(entry.selfBuffs), 'self'),
        ...flatModsToEffects(normalizeBuffStatModifiers(entry.teamBuffs), 'team'),
      ])
    }
    const mods = normalizeBuffStatModifiers(entry)
    if (hasNonZeroBuffMods(mods)) {
      return packFromEffects(flatModsToEffects(mods, 'self'))
    }
  }
  return createEmptySelfTeamBuffs()
}

export function normalizeWengineRefinementBuffs(value: unknown): AgentMindscapeRankBuffs[] {
  const empty = createEmptyWengineRefinementBuffs()
  if (!Array.isArray(value)) return empty
  return REFINEMENT_RANKS.map((_, index) => normalizeSelfTeamBuffs(value[index] ?? {}))
}

/**
 * 倍率类字段：叠加规则是「百分点增量」直接加算，而非乘算。
 *
 */
export function mergeBuffStatModifiers(
  target: BuffStatModifiers,
  source: BuffStatModifiers,
): BuffStatModifiers {
  const result = { ...target }
  for (const field of BUFF_STAT_FIELDS) {
    const value = Number(source[field.key])
    if (Number.isFinite(value)) result[field.key] += value
  }
  // 自定义乘区增益键（Phase 3b）：按 key 加算，非法值忽略
  const custom = { ...(target.custom ?? {}) }
  for (const [key, value] of Object.entries(source.custom ?? {})) {
    const amount = Number(value)
    if (!Number.isFinite(amount)) continue
    custom[key] = (custom[key] ?? 0) + amount
  }
  result.custom = custom
  return result
}

/** 影画增益按阶叠加：N 影包含 0～N 影全部条目 */
export function collectMindscapeRankBuffs(
  mindscapeBuffs: AgentMindscapeRankBuffs[],
  rank: number,
): AgentMindscapeRankBuffs {
  const clampedRank = Math.min(6, Math.max(0, Math.round(rank)))
  const blocks: import('@/types/calculator').BuffEffectBlock[] = []

  for (let index = 0; index <= clampedRank; index++) {
    const rankBuffs = mindscapeBuffs[index] ?? createEmptySelfTeamBuffs()
    const rankBlocks =
      rankBuffs.effectBlocks?.length > 0
        ? rankBuffs.effectBlocks
        : wrapEffectsAsBlocks(rankBuffs.effects ?? [])
    for (const block of rankBlocks) {
      blocks.push({
        ...block,
        id: `r${index}-${block.id}`,
        name: `${index}影 · ${block.name?.trim() || '效果块'}`,
      })
    }
  }

  return packFromBlocks(blocks)
}

/** 仅取指定影画阶的增益，不含低阶叠加 */
export function getMindscapeRankOnlyBuffs(
  mindscapeBuffs: AgentMindscapeRankBuffs[],
  rank: number,
): AgentMindscapeRankBuffs {
  const clampedRank = Math.min(6, Math.max(0, Math.round(rank)))
  return mindscapeBuffs[clampedRank] ?? createEmptySelfTeamBuffs()
}


const resourceFields = [
  { key: 'rpRegen', label: 'RP 回复', unit: 'flat' },
  { key: 'epRegen', label: 'EP 回复', unit: 'flat' },
] as const

export function resourceRecoveryRows(base?: AgentBasePanel) {
  return resourceFields.map(({ key, label }) => ({ key, label, value: base?.[key] ?? '未知' }))
}

export const AGENT_BASE_PANEL_FIELDS: {
  key: keyof AgentBasePanel
  label: string
  unit: 'flat' | 'percent'
}[] = [
  { key: 'hp', label: '基础生命值', unit: 'flat' },
  { key: 'atk', label: '基础攻击力', unit: 'flat' },
  { key: 'def', label: '基础防御力', unit: 'flat' },
  { key: 'critRate', label: '初始暴击率', unit: 'percent' },
  { key: 'critDmg', label: '初始爆伤', unit: 'percent' },
  { key: 'sharpenCritDmgBonus', label: '初始锐爆伤害', unit: 'percent' },
  { key: 'mastery', label: '初始精通', unit: 'flat' },
  { key: 'impact', label: '基础冲击力', unit: 'flat' },
  { key: 'anomalyControl', label: '初始异常掌控', unit: 'flat' },
  { key: 'energyRegen', label: '初始 SP 能量回复效率', unit: 'percent' },
  ...resourceFields,
  { key: 'penRate', label: '初始穿透率', unit: 'percent' },
  { key: 'dmgBonus', label: '初始伤害加成', unit: 'percent' },
  { key: 'pen', label: '初始穿透值', unit: 'flat' },
  { key: 'attributeAnomalyCritRate', label: '初始属性异常暴击', unit: 'percent' },
  { key: 'attributeAnomalyCritDmg', label: '初始属性异常爆伤', unit: 'percent' },
  { key: 'attributeAnomalyDmgBonus', label: '初始属性异常增伤', unit: 'percent' },
  { key: 'directDmgMult', label: '初始直伤倍率', unit: 'percent' },
  { key: 'attributeAnomalyMult', label: '初始属性异常倍率', unit: 'percent' },
  { key: 'disorderBaseMult', label: '初始紊乱基础倍率', unit: 'percent' },
  { key: 'anomalyDuration', label: '初始异常持续时间', unit: 'flat' },
  { key: 'disorderCompMult', label: '初始紊乱补偿倍率', unit: 'percent' },
  { key: 'turbulenceBaseMult', label: '初始乱流基础倍率', unit: 'percent' },
  { key: 'turbulenceCompMult', label: '初始乱流补偿倍率', unit: 'percent' },
  { key: 'disorderDmgBonus', label: '初始紊乱增伤', unit: 'percent' },
  { key: 'turbulenceDmgBonus', label: '初始乱流增伤', unit: 'percent' },
  { key: 'radianceMult', label: '初始耀变倍率', unit: 'percent' },
  { key: 'radianceDmgBonus', label: '初始耀变增伤', unit: 'percent' },
  { key: 'radianceResPen', label: '初始耀变抗性穿透', unit: 'percent' },
  { key: 'specialMult', label: '初始特殊倍率', unit: 'percent' },
  { key: 'mutationCoeff', label: '初始异化系数', unit: 'percent' },
]

export const WENGINE_ADVANCED_STAT_FIELDS: {
  key: keyof WengineAdvancedStats
  label: string
  unit: 'flat' | 'percent'
}[] = [
  { key: 'critRate', label: '暴击', unit: 'percent' },
  { key: 'critDmg', label: '爆伤', unit: 'percent' },
  { key: 'impactPercent', label: '冲击力', unit: 'percent' },
  { key: 'anomalyControlPercent', label: '异常掌控', unit: 'percent' },
  { key: 'energyRegen', label: '能量恢复效率', unit: 'percent' },
  { key: 'mastery', label: '精通', unit: 'flat' },
  { key: 'externalAtkPercent', label: '局外攻击力', unit: 'percent' },
  { key: 'externalHpPercent', label: '局外生命力', unit: 'percent' },
  { key: 'externalDefPercent', label: '局外防御力', unit: 'percent' },
  { key: 'penRate', label: '穿透率', unit: 'percent' },
]

export function numericStatFieldLabel(label: string, unit: 'flat' | 'percent') {
  return unit === 'percent' ? `${label}%` : label
}

export function createEmptyAgentBasePanel(): AgentBasePanel {
  return {
    hp: 0,
    atk: 0,
    def: 0,
    critRate: 0,
    critDmg: 0,
    sharpenCritDmgBonus: 0,
    mastery: 0,
    impact: null,
    anomalyControl: null,
    energyRegen: null,
    rpRegen: null,
    epRegen: null,
    penRate: 0,
    dmgBonus: 0,
    pen: 0,
    attributeAnomalyCritRate: 0,
    attributeAnomalyCritDmg: 0,
    attributeAnomalyDmgBonus: 0,
    directDmgMult: 100,
    attributeAnomalyMult: 0,
    disorderBaseMult: 0,
    anomalyDuration: 0,
    disorderCompMult: 0,
    turbulenceBaseMult: 0,
    turbulenceCompMult: 0,
    disorderDmgBonus: 0,
    turbulenceDmgBonus: 0,
    radianceMult: 0,
    radianceDmgBonus: 0,
    radianceResPen: 0,
    specialMult: 100,
    mutationCoeff: 0,
  }
}

export function createEmptyWengineAdvancedStats(): WengineAdvancedStats {
  return {
    critRate: 0,
    critDmg: 0,
    impactPercent: 0,
    anomalyControlPercent: 0,
    energyRegen: 0,
    mastery: 0,
    externalAtkPercent: 0,
    externalHpPercent: 0,
    externalDefPercent: 0,
    penRate: 0,
  }
}

export function normalizeAgentBasePanel(value: unknown): AgentBasePanel {
  const empty = createEmptyAgentBasePanel()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return empty
  const entry = value as Record<string, unknown>
  const result = { ...empty }
  for (const field of AGENT_BASE_PANEL_FIELDS) {
    result[field.key] = readNumber(entry[field.key])
  }
  for (const key of ['impact', 'anomalyControl', 'energyRegen', 'rpRegen', 'epRegen'] as const) {
    result[key] = readPanelSourceValue(entry[key])
  }
  // 旧数据缺省直伤倍率时按 100%（×1）处理
  if (entry.directDmgMult == null) {
    result.directDmgMult = 100
  }
  if (entry.specialMult == null) {
    result.specialMult = 100
  }
  return result
}

export function normalizeWengineAdvancedStats(value: unknown): WengineAdvancedStats {
  const empty = createEmptyWengineAdvancedStats()
  empty.impactPercent = null
  if (!value || typeof value !== 'object' || Array.isArray(value)) return empty
  const entry = value as Record<string, unknown>
  const result = { ...empty }
  for (const field of WENGINE_ADVANCED_STAT_FIELDS) {
    result[field.key] = readNumber(entry[field.key])
  }
  result.impactPercent = readPanelSourceValue(entry.impactPercent)
  return result
}
