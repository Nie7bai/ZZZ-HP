import {
  BUFF_DAMAGE_TYPE_GROUPS,
  BUFF_DAMAGE_TYPE_OPTIONS,
  type AnomalyDamageSubKind,
  type SkillTypeId,
  type BuffDamageType,
  type StaggerPhase,
} from '@/types/calculator'
import { isDirectSkillType, isSkillDamageType } from '@shared/skillDefinition.js'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'
import type { SchemeSlot } from '@/types/damageCalcHistory'
import type { ResolvedHit } from '@/utils/resolvedHit'

/** 颜色按类型固定，个人/全队、饼图/堆叠图共用，不按出现顺序分配。 */
const DAMAGE_TYPE_COLORS: Record<BuffDamageType, string> = {
  normal: '#c9a55c',
  pierce: '#70a9b5',
  sharpen: '#c277a1',
  attributeAnomaly: '#4caf8a',
  turbulence: '#e08a3c',
  disorder: '#9b7ed9',
  radiance: '#d46a6a',
  anomalyRelease: '#5b8def',
  additionalDamage: '#c08457',
}

export interface SkillFlowDamageSlice {
  id: string
  name: string
  total: number
  ratio: number
  color: string
}

export interface SkillFlowDamageLine {
  hit: ResolvedHit
  slotIndex: number
  flowEntryId: string
  flowEntryIndex: number
  total: number
  perHit: number
  damageType: BuffDamageType
}

export interface SkillFlowDamageSlot {
  slotIndex: number
  total: number
  lines: SkillFlowDamageLine[]
  uncomputedCount: number
}

export interface SkillFlowDamageAnalysis {
  total: number
  slots: SkillFlowDamageSlot[]
  lines: SkillFlowDamageLine[]
}

export interface SkillFlowSkillContribution {
  id: string
  slotIndex: number
  skillId: string
  name: string
  count: number
  total: number
  personalRatio: number
  teamRatio: number
  lines: SkillFlowDamageLine[]
}

export interface SkillFlowDamageFilter {
  matchesGroup?: (line: SkillFlowDamageLine) => boolean
  damageType?: BuffDamageType | null
  damageKind?: 'direct' | 'anomaly' | null
  staggerPhase?: StaggerPhase | null
}

export interface SkillFlowDamageCrossRow {
  id: string
  name: string
  color: string
  normal: number
  stagger: number
  total: number
  staggerRatio: number
}

export function filterSkillFlowDamageLines(
  lines: readonly SkillFlowDamageLine[],
  filter: SkillFlowDamageFilter = {},
): SkillFlowDamageLine[] {
  return lines.filter(
    (line) =>
      (!filter.matchesGroup || filter.matchesGroup(line)) &&
      (!filter.damageType || line.damageType === filter.damageType) &&
      (!filter.damageKind || line.hit.damageKind === filter.damageKind) &&
      (!filter.staggerPhase || line.hit.staggerPhase === filter.staggerPhase),
  )
}

const skillColors: Record<SkillTypeId, string> = {
  basic: '#d8a328', dodge: '#6589cf', dash: '#36aacf', dodgeCounter: '#4bba80',
  assist: '#ab88c0', special: '#dd824b', specialBasic: '#8baa41', specialEnhanced: '#cf5787',
  chain: '#6c60c6', ultimate: '#ef5143', followUp: '#188c88', destruction: '#99554a',
}

export type CompositionDimension = 'type' | 'skill'
export type SkillCompositionKey = SkillTypeId | AnomalyDamageSubKind | 'untyped'

/** 招式图标和饼图共用合并小项前的分类。同级按录入顺序，不展开隐含父类型。 */
export function skillCompositionKey(
  damageType: BuffDamageType,
  types: readonly SkillTypeId[] | null | undefined,
): SkillCompositionKey {
  if (!isSkillDamageType(damageType)) return 'untyped'
  if (!isDirectSkillType(damageType)) return damageType
  return types?.find(type => type === 'followUp' || type === 'destruction')
    ?? types?.find(type => Object.hasOwn(skillColors, type))
    ?? 'untyped'
}

function compositionKey(line: SkillFlowDamageLine, dimension: CompositionDimension) {
  return dimension === 'type' ? line.damageType : skillCompositionKey(line.damageType, line.hit.skill.skillTypes)
}

const compositionOptions = [
  ...BUFF_DAMAGE_TYPE_OPTIONS.map(({ id, label }) => ({ id, name: label, color: DAMAGE_TYPE_COLORS[id] })),
  ...SKILL_TYPE_OPTIONS.map(({ id, label }) => ({ id, name: label, color: skillColors[id] })),
  { id: 'untyped', name: '未分类', color: '#907e70' },
]

export function compositionLabel(id: string) {
  return compositionOptions.find(option => option.id === id)?.name ?? '其他'
}

export function damageComposition(
  lines: readonly SkillFlowDamageLine[],
  dimension: CompositionDimension = 'type',
  mergeSmall = false,
) {
  const totals = new Map<string, number>()
  let total = 0
  for (const line of lines) {
    const id = compositionKey(line, dimension)
    totals.set(id, (totals.get(id) ?? 0) + line.total)
    total += line.total
  }
  const merged = new Set<string>()
  const slices: SkillFlowDamageSlice[] = []
  let other = 0
  for (const option of compositionOptions) {
    const value = totals.get(option.id) ?? 0
    if (!value) continue
    if (mergeSmall && value / total <= 0.1) {
      merged.add(option.id)
      other += value
    } else slices.push({ ...option, total: value, ratio: value / total })
  }
  if (other) slices.push({ id: 'other', name: '其他', color: '#858991', total: other, ratio: other / total })
  function idFor(line: SkillFlowDamageLine) {
    const key = compositionKey(line, dimension)
    return merged.has(key) ? 'other' : key
  }
  return { slices, idFor }
}

export function skillFlowDamageCrossRows(
  lines: readonly SkillFlowDamageLine[],
  composition = damageComposition(lines),
): SkillFlowDamageCrossRow[] {
  return composition.slices.map((slice) => {
    const typeLines = lines.filter((line) => composition.idFor(line) === slice.id)
    const stagger = typeLines.reduce(
      (sum, line) => sum + (line.hit.staggerPhase === 'stagger' ? line.total : 0),
      0,
    )
    return {
      id: slice.id,
      name: slice.name,
      color: slice.color,
      normal: slice.total - stagger,
      stagger,
      total: slice.total,
      staggerRatio: slice.total > 0 ? stagger / slice.total : 0,
    }
  })
}

/** conic-gradient 从正上方顺时针开始；坐标为相对圆心的像素。 */
export function skillFlowSliceAtPoint(
  slices: readonly SkillFlowDamageSlice[],
  x: number,
  y: number,
): SkillFlowDamageSlice | null {
  if (!slices.length || (x === 0 && y === 0)) return null
  const turn = ((Math.atan2(x, -y) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI)
  let cursor = 0
  for (const slice of slices) {
    cursor += slice.ratio
    if (turn < cursor) return slice
  }
  return slices[slices.length - 1] ?? null
}

/** 一行只对应同号命中。保留真实的零伤，缺失结果返回 null。 */
export function sumHitDamagesForEntry(
  hitDamages: Record<string, number> | null | undefined,
  entryId: string,
): number | null {
  if (!hitDamages || !Object.hasOwn(hitDamages, entryId)) return null
  const amount = hitDamages[entryId]
  return amount != null && Number.isFinite(amount) && amount >= 0 ? amount : null
}

/**
 * 只读取正式流程中的已结算段。hitDamages 已包含段次数，不能再乘 count；
 * 按流程行号读取本次出招的结果。
 * 归属按流程所在槽位，不按异常强度提供者或触发者重新分账。
 */
export function buildSkillFlowDamageAnalysis(input: {
  slotCount: number
  slots?: SchemeSlot[]
  hits?: ResolvedHit[]
  hitDamages?: Record<string, number>
}): SkillFlowDamageAnalysis {
  const slots: SkillFlowDamageSlot[] = Array.from({ length: input.slotCount }, (_, slotIndex) => ({
    slotIndex,
    total: 0,
    lines: [],
    uncomputedCount: 0,
  }))
  const hits = new Map((input.hits ?? []).map(hit => [hit.id, hit]))
  for (const slot of slots) {
    const flow = input.slots?.[slot.slotIndex]?.flow ?? []
    for (const [flowEntryIndex, entry] of flow.entries()) {
      const hit = hits.get(entry.id)
      const total = sumHitDamagesForEntry(input.hitDamages, entry.id)
      if (!hit || total == null) {
        if (!hit || hit.count > 0) slot.uncomputedCount++
        continue
      }
      if (hit.count <= 0) continue
      hits.delete(entry.id)
      slot.lines.push({
        hit,
        slotIndex: slot.slotIndex,
        flowEntryId: entry.id,
        flowEntryIndex,
        total,
        perHit: total / hit.count,
        damageType: hit.damageKind === 'direct' ? hit.directSubKind : hit.anomalySubKind,
      })
      slot.total += total
    }
  }
  return {
    total: slots.reduce((sum, slot) => sum + slot.total, 0),
    slots,
    lines: slots.flatMap((slot) => slot.lines),
  }
}

export function skillFlowDamageSlices(
  lines: readonly SkillFlowDamageLine[],
  dimension: 'type' | 'category' | 'stagger',
): SkillFlowDamageSlice[] {
  const options =
    dimension === 'type'
      ? BUFF_DAMAGE_TYPE_OPTIONS.map((item) => ({
          id: item.id,
          name: item.label,
          color: DAMAGE_TYPE_COLORS[item.id],
        }))
      : dimension === 'category'
        ? BUFF_DAMAGE_TYPE_GROUPS.map((group, index) => ({
            id: group.id,
            name: group.label,
            color: index === 0 ? DAMAGE_TYPE_COLORS.normal : DAMAGE_TYPE_COLORS.anomalyRelease,
          }))
        : [
            { id: 'normal', name: '非失衡', color: '#c9a55c' },
            { id: 'stagger', name: '失衡期', color: '#5b8def' },
          ]
  const totals = new Map<string, number>()
  let total = 0
  for (const line of lines) {
    const key =
      dimension === 'type'
        ? line.damageType
        : dimension === 'stagger'
          ? line.hit.staggerPhase
          : // 大类维度：分组 id 用 `BUFF_DAMAGE_TYPE_GROUPS` 的 id（异常类 = `anomalyClass`），
            // 但不能拿它当 `damageKind` 比对 —— 类的语义值仍是 `anomaly`
            line.hit.damageKind === 'direct'
            ? 'direct'
            : 'anomalyClass'
    totals.set(key, (totals.get(key) ?? 0) + line.total)
    total += line.total
  }
  return options
    .map((option) => {
      const value = totals.get(option.id) ?? 0
      return { ...option, total: value, ratio: total > 0 ? value / total : 0 }
    })
    .filter((slice) => slice.total > 0)
}

/** 同槽位同招式 id 合并，不同出招仍逐行保留在 lines 里。 */
export function skillFlowSkillContributions(
  analysis: SkillFlowDamageAnalysis,
  slotIndex: number | null,
  filter: SkillFlowDamageFilter = {},
): SkillFlowSkillContribution[] {
  const groups = new Map<string, SkillFlowSkillContribution>()
  for (const line of filterSkillFlowDamageLines(analysis.lines, filter)) {
    if (slotIndex != null && line.slotIndex !== slotIndex) continue
    const id = JSON.stringify([line.slotIndex, line.hit.skill.id])
    let group = groups.get(id)
    if (!group) {
      group = {
        id,
        slotIndex: line.slotIndex,
        skillId: line.hit.skill.id,
        name: line.hit.skill.name,
        count: 0,
        total: 0,
        personalRatio: 0,
        teamRatio: 0,
        lines: [],
      }
      groups.set(id, group)
    }
    group.lines.push(line)
    group.count += line.hit.count
    group.total += line.total
  }
  for (const group of groups.values()) {
    const personalTotal = analysis.slots[group.slotIndex]?.total ?? 0
    group.personalRatio = personalTotal > 0 ? group.total / personalTotal : 0
    group.teamRatio = analysis.total > 0 ? group.total / analysis.total : 0
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.total - a.total || a.slotIndex - b.slotIndex || a.name.localeCompare(b.name, 'zh-CN'),
  )
}
