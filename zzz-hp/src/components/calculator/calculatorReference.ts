import {
  BUFF_APPLY_TARGET_LABELS, CONVERT_FROM_OPTIONS,
  type BuffEffect, type BuffEffectBlock, type CalculatorBuffData,
} from '@/types/calculator'
import {
  AGENT_MINDSCAPE_RANKS, REFINEMENT_RANKS, SUPPORT_STAT_OPTIONS, WENGINE_ADVANCED_STAT_FIELDS,
  getMindscapeNote,
} from '@/utils/calculatorUi'
import {
  convertSummaryLabel, formatApplyProfessionLabel, formatApplySituationLabel, formatElementFilterLabel,
  getEffectSkillTargets, formatSkillTargetBracket, formatTeamProfessionGateLabel,
} from '@/utils/buffEffect'
import { anomalyTypeOfStat, damageTypeLabel, damageTypesOf } from '@/utils/buffDamageTypes'
import { buffStatDisplayLabel, buffStatLabelOf, buffStatUnitOf } from '@/utils/buffStatZones'
import { formatCalcDecimal } from '@/utils/calcNumberFormat'
import { allPairIds } from '@/utils/driveDiscBuild'
import { skillTargetIcon } from '@/utils/skillTargetIcons'
import type { SkillTypeIconInfo } from '@/utils/skillTypeIcons'
import type { TeamSlot } from './DamageCalcPage.vue'

export const sourceTypes = { agent: '角色', wengine: '音擎', bangboo: '邦布', disc: '驱动盘' } as const
export type SourceType = keyof typeof sourceTypes
export type ReferenceData = Pick<CalculatorBuffData, 'agents' | 'wengines' | 'bangboos' | 'driveDiscs'>

interface ReferenceGroup {
  rank: number
  note: string
  blocks: BuffEffectBlock[]
}
export interface ReferenceEntry {
  kind: SourceType
  id: string
  name: string
  avatar: string | null
  profession?: string
  element?: string
  rarity?: string
  meta: string
  note?: string
  summary?: string
  groups: ReferenceGroup[]
}
export interface ReferenceHit {
  entry: ReferenceEntry
  rank: number
  block: BuffEffectBlock
  effect: BuffEffect
  key: string
  label: string
  target: string
  condition: string
  skills: string[]
  skillItems: { key: string; label: string; icon?: SkillTypeIconInfo }[]
  limits: string
  amount: string
  explanation: string
}

export function rankText(kind: SourceType, rank: number) {
  if (kind === 'agent') return rank + ' 影'
  if (kind === 'disc') return rank ? rank + ' 件套' : '全部'
  return rank ? '精 ' + rank : '固定'
}

function group(rank: number, blocks?: BuffEffectBlock[], effects?: BuffEffect[], note = ''): ReferenceGroup {
  // 旧资料可能只有扁平效果。保留只有注释的块，不将空块伪装成增益。
  const rows = blocks?.length ? blocks : effects?.length ? [{ id: 'flat', name: '', effects }] : []
  return { rank, note, blocks: rows.filter(b => b.effects.length || b.note?.trim()) }
}

export function referenceCatalog(data: ReferenceData): Record<SourceType, ReferenceEntry[]> {
  const real = (item: { id: string }) => item.id && item.id !== 'none'
  return {
    agent: data.agents.filter(real).map(a => ({
      kind: 'agent', id: a.id, name: a.name, avatar: a.avatar_image, note: a.note,
      element: a.element, profession: a.profession, meta: [a.element, a.profession].filter(Boolean).join(' · '),
      summary: a.supportNeeds.map(id => SUPPORT_STAT_OPTIONS.find(o => o.id === id)?.label ?? id).join('、') || '未设置',
      groups: AGENT_MINDSCAPE_RANKS.map(rank => {
        const pack = a.mindscapeBuffs[rank]
        return group(rank, pack?.effectBlocks, pack?.effects, getMindscapeNote(a, rank))
      }),
    })),
    wengine: data.wengines.filter(real).map(w => {
      const stats = []
      if (w.baseAtk || !w.baseDef) stats.push('基础攻击 ' + w.baseAtk)
      if (w.baseDef) stats.push('基础防御 ' + w.baseDef)
      for (const field of WENGINE_ADVANCED_STAT_FIELDS) {
        const value = w.advancedStats[field.key]
        if (value) stats.push(field.label + ' ' + formatCalcDecimal(value) + (field.unit === 'percent' ? '%' : ''))
      }
      return {
        kind: 'wengine', id: w.id, name: w.name, avatar: w.avatar_image, note: w.note,
        profession: w.profession, rarity: w.rarity, meta: w.rarity + ' 级 · ' + (w.profession || '未分类'),
        summary: stats.join('　'),
        groups: [group(0, w.fixedBuffs.effectBlocks, w.fixedBuffs.effects),
          ...REFINEMENT_RANKS.map(rank => {
            const pack = w.refinementBuffs[rank - 1]
            return group(rank, pack?.effectBlocks, pack?.effects)
          })],
      }
    }),
    bangboo: data.bangboos.filter(real).map(b => ({
      kind: 'bangboo', id: b.id, name: b.name, avatar: b.avatar_image, meta: '邦布',
      groups: [group(0, b.effectBlocks, b.effects),
        ...REFINEMENT_RANKS.map(rank => group(rank, b.refinementEffectBlocks?.[rank - 1], b.refinementEffects[rank - 1]))],
    })),
    disc: data.driveDiscs.filter(real).map(d => ({
      kind: 'disc', id: d.id, name: d.name, avatar: d.avatar_image, meta: '驱动盘 · 套装',
      groups: [group(2, d.twoPieceEffectBlocks, d.twoPieceEffects, d.twoPieceNote),
        group(4, d.fourPieceBuffs.effectBlocks, d.fourPieceBuffs.effects, d.fourPieceNote)],
    })),
  }
}

// 同一件装备可以在多名队员身上出现，默认预览优先跟随编辑中的角色。
export function teamReferences(slots: TeamSlot[], active: number, bangboo: string, refinement: number) {
  const result: Record<SourceType, Map<string, number>> = {
    agent: new Map(), wengine: new Map(), bangboo: new Map(), disc: new Map(),
  }
  for (const slot of [...slots.filter((_, i) => i !== active), slots[active]]) {
    if (!slot?.agentId) continue
    result.agent.set(slot.agentId, slot.rank)
    if (slot.wengineId && slot.wengineId !== 'none') result.wengine.set(slot.wengineId, slot.wengineRefine)
    const four = slot.fourPieceDriveDiscId
    for (const id of allPairIds(four, slot.twoPieceDriveDiscId, slot.discBuild)) {
      result.disc.set(id, id === four ? 4 : 2)
    }
  }
  if (bangboo && bangboo !== 'none') result.bangboo.set(bangboo, refinement)
  return result
}

export function visibleGroups(entry: ReferenceEntry, rank: number, cumulative: boolean) {
  return entry.groups.filter(g => {
    if (entry.kind === 'agent') return cumulative ? g.rank <= rank : g.rank === rank
    if (entry.kind === 'disc') return !rank || g.rank === rank
    return g.rank === 0 || g.rank === rank
  })
}

const attributeNames: Record<string, string> = {
  critDmg: '暴击伤害', critRate: '暴击率', reduceDefense: '防御力降低', dmgBonus: '伤害加成',
}

export function attributeName(stat: string) {
  // 两项共用「异常掌控」这个名称，筛选时需要分清数值与百分比。
  if (stat === 'anomalyControl' || stat === 'anomalyControlPercent') return buffStatDisplayLabel(stat)
  return attributeNames[stat] ?? buffStatLabelOf(stat)
}

function effectText(effect: BuffEffect) {
  const explicit = damageTypesOf(effect)
  const inferred = anomalyTypeOfStat(effect.stat)
  const types = explicit.length ? explicit : inferred ? [inferred] : []
  const targets = effect.skillTargetsPendingReview ? [] : getEffectSkillTargets(effect)
  const skills = targets.map(formatSkillTargetBracket)
  const skillItems = targets.map((target) => ({
    key: target.kind === 'skill' ? `skill:${target.skillId}` : `type:${target.skillType}`,
    label: formatSkillTargetBracket(target),
    icon: skillTargetIcon(target),
  }))
  const limits = [
    effect.skillTargetsPendingReview ? '招式待补' : '',
    types.map(damageTypeLabel).join('、'), formatApplySituationLabel(effect),
    formatApplyProfessionLabel(effect), formatElementFilterLabel(effect), formatTeamProfessionGateLabel(effect),
  ].filter(Boolean).join(' · ')
  const condition = [skills.join(''), limits].filter(Boolean).join(' · ')
  const unit = buffStatUnitOf(effect.stat) === 'flat' ? '' : '%'
  const signed = (v: number) => (v > 0 ? '+' : '') + formatCalcDecimal(v) + unit
  let amount = signed(effect.value ?? 0)
  let explanation = ''
  if (effect.kind === 'stacked') {
    amount = signed(effect.valuePerStack ?? 0) + '/层'
    explanation = [effect.maxStacks != null ? '上限 ' + effect.maxStacks + ' 层' : '',
      effect.defaultStacks != null ? '默认 ' + effect.defaultStacks + ' 层' : ''].filter(Boolean).join(' · ')
  } else if (effect.kind === 'convert') {
    const c = effect.convert
    amount = '转模'
    const level = CONVERT_FROM_OPTIONS.find(o => o.id === c?.ratioLevelSource)
    explanation = [
      convertSummaryLabel(c), c?.cap != null ? '上限 ' + formatCalcDecimal(c.cap) + unit : '',
      c?.ratioLevelSource ? '随' + (level?.label || '技能等级') + '变化' : '',
      c?.ratioPercentPerLevel ? '每级比例变化 ' + c.ratioPercentPerLevel + '%' : '',
      c?.capPerLevel ? '每级上限变化 ' + c.capPerLevel + unit : '',
    ].filter(Boolean).join(' · ')
  } else if (effect.teamProfession && effect.teamProfessionValues?.some(n => n != null)) {
    const values = effect.teamProfessionValues.flatMap((n, i) => n == null ? [] : [{ count: i + 1, value: signed(n) }])
    amount = values.length === 1 ? values[0]!.value : '按人数'
    explanation = values.map(v => v.count + ' 人 ' + v.value).join(' · ')
  }
  return { label: attributeName(effect.stat), target: BUFF_APPLY_TARGET_LABELS[effect.applyTarget ?? 'self'], condition, skills, skillItems, limits, amount, explanation }
}

export function referenceRows(entry: ReferenceEntry, groups: ReferenceGroup[]): ReferenceHit[] {
  return groups.flatMap(({ rank, blocks }) => blocks.flatMap((block, index) =>
    block.effects.map((effect, position) => ({
      entry, rank, block, effect,
      key: [entry.kind, entry.id, rank, index, position].join('/'),
      ...effectText(effect),
    })),
  ))
}

const aliases: Record<string, string> = {
  爆伤: 'critDmg', 暴伤: 'critDmg', 暴击伤害: 'critDmg', 暴击率: 'critRate', 爆率: 'critRate',
  减防: 'reduceDefense', 降防: 'reduceDefense', 防御力降低: 'reduceDefense',
  增伤: 'dmgBonus', 伤害加成: 'dmgBonus', 穿透率: 'penRate', 抗穿: 'resPen',
}

export function matchesReference(row: ReferenceHit, tokens: string[]) {
  const { entry, effect } = row
  // 先按明确属性键匹配，避免“爆伤”同时命中“锐爆伤害”。
  const text = [entry.name, entry.id, entry.meta, sourceTypes[entry.kind], rankText(entry.kind, row.rank),
    row.block.name, row.target, row.label, buffStatLabelOf(effect.stat), row.condition, row.explanation,
  ].join(' ').toLowerCase()
  return tokens.every(token => Object.hasOwn(aliases, token) ? aliases[token] === effect.stat : text.includes(token))
}
