import { collectSchemeRefs as collectReferences } from '@shared/skillFlowArchive.js'
import { allEditableSchemeSlots, normalizeStoredFlows } from './skillFlowVariants'
import {
  migrateAttributeAnomalyNamingDeep,
  migrateAttributeAnomalyNoteText,
  migrateAttributeAnomalyTypeValue,
} from '@/utils/attributeAnomalyMigration'
/**
 * 方案包：收集引用、招式/组指纹、合并改写。
 * 不读写 localStorage；IO 在 damageCalcHistory.ts。
 */
import type { BuffEffect, Skill, SkillGroup, SkillGroupMember } from '@/types/calculator'
import type {
  DamageCalcHistoryEntry,
  DamageCalcWorkingDraft,
} from '@/types/damageCalcHistory'
import { groupFingerprint, skillDefinitionFingerprint } from '@shared/schemeValidation.js'
import { stableJson } from '@shared/personalSkill.js'
import { createCustomSkillGroupId, normalizeSkillGroup } from '@/utils/skillGroup'

const SCHEME_KEY_PREFIX = 's:'

function normFolder(folder: string): string {
  if (!folder) return ''
  let next = String(folder).replace(/\\/g, '/')
  if (next === '/' || next === '') return ''
  if (next[0] !== '/') next = '/' + next
  return next.replace(/\/+$/, '')
}

function schemePath(folder: string, name: string): string {
  const dir = normFolder(folder)
  const trimmed = (name || '').trim()
  if (dir === '') return '/' + trimmed
  return dir + '/' + trimmed
}

export function schemeStorageKey(folder: string, name: string): string {
  return SCHEME_KEY_PREFIX + schemePath(folder, name)
}

/** 自建招式比较复用方案校验的定义指纹，包含私有归属。 */
export function skillFingerprint(skill: Skill): string {
  return skillDefinitionFingerprint({
    ...skill,
    damageType: migrateAttributeAnomalyTypeValue(skill.damageType),
    note: migrateAttributeAnomalyNoteText(String(skill.note ?? '').trim()),
  })
}

function fnv1a32(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** 从传入原 ID 与定义确定性派生换号候选；同一输入重开后仍是同一序列。 */
function remapCandidateSkillId(incomingId: string, fingerprint: string, attempt: number): string {
  const seed = `${incomingId}\n${fingerprint}`
  const first = fnv1a32(seed).toString(36)
  const second = fnv1a32(`${seed}\n${attempt}`).toString(36)
  return `skill-${first}-${second}`
}

export { groupFingerprint }

export function schemeContentFingerprint(entry: DamageCalcHistoryEntry): string {
  const {
    id: _id,
    savedAt: _savedAt,
    order: _order,
    name: _name,
    origin: _origin,
    sharedPresetId: _sharedPresetId,
    ...rest
  } = entry
  return stableJson(migrateAttributeAnomalyNamingDeep(rest))
}

export function parseSkillGroupList(raw: unknown): SkillGroup[] | null {
  if (raw == null) return []
  if (!Array.isArray(raw)) return null
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => normalizeSkillGroup(item))
    .filter((item): item is SkillGroup => item != null)
}

export function collectSchemeRefs(schemes: Record<string, DamageCalcHistoryEntry | DamageCalcWorkingDraft>): {
  skillIds: Set<string>
  customSkillIds: Set<string>
  presetSkillIds: Set<string>
} {
  const { skillIds, customSkillIds, presetSkillIds } = collectReferences(schemes)
  return { skillIds, customSkillIds, presetSkillIds }
}

export function collectExportWarnings(input: {
  schemes: Record<string, DamageCalcHistoryEntry>
  customSkills: Skill[]
}): string[] {
  const customIds = new Set(input.customSkills.map((item) => item.id))
  const warnings: string[] = []
  for (const [path, entry] of Object.entries(input.schemes)) {
    const label = entry?.name || path
    for (const slot of allEditableSchemeSlots(entry)) {
      for (const prepared of slot.prepared ?? []) {
        const skillId = String(prepared.skillId ?? '').trim()
        if (prepared.skillSource === 'custom' && skillId && !customIds.has(skillId)) {
          warnings.push(`方案「${label}」引用自建招式 ${skillId}，本机库没有`)
        }
      }
    }
  }
  return [...new Set(warnings)]
}

function mintGroupId(agentId: string, used: Set<string>): string {
  let id = createCustomSkillGroupId(agentId || 'all')
  let n = 0
  while (used.has(id)) {
    id = `${createCustomSkillGroupId(agentId || 'all')}-${n++}`.slice(0, 64)
  }
  used.add(id)
  return id
}

function selectRemappedSkillId(
  incomingId: string,
  fingerprint: string,
  reservedIds: Set<string>,
  selectedIds: Set<string>,
  byId: Map<string, Skill>,
): string {
  for (let attempt = 0; attempt < 10000; attempt++) {
    const candidate = remapCandidateSkillId(incomingId, fingerprint, attempt)
    if (reservedIds.has(candidate) || selectedIds.has(candidate)) continue
    const occupant = byId.get(candidate)
    if (occupant) {
      // 上次换号写下的同一原 ID 定义：重导时继续复用该候选。
      if (skillFingerprint(occupant) === fingerprint) return candidate
      continue
    }
    return candidate
  }
  throw new Error(`无法为招式 ${incomingId} 生成不冲突的候选 ID`)
}

export function mergeCustomSkills(
  local: Skill[],
  incoming: Skill[],
  presetIds: ReadonlySet<string> = new Set(),
): {
  skills: Skill[]
  idMap: Record<string, string>
  added: number
  remapped: number
  privateGroupIds: Set<string>
} {
  const idMap: Record<string, string> = Object.create(null) as Record<string, string>
  const byId = new Map(local.map((item) => [item.id, item]))
  const reservedIds = new Set([...presetIds, ...incoming.map((skill) => skill.id.trim())])
  const selectedIds = new Set<string>()
  const next = [...local]
  const privateGroupIds = new Set<string>()
  let added = 0
  let remapped = 0
  for (const skill of incoming) {
    const incomingId = String(skill.id ?? '').trim()
    if (!incomingId) continue
    if (skill.ownerGroupId) privateGroupIds.add(skill.ownerGroupId)
    const fingerprint = skillFingerprint(skill)
    const occupant = byId.get(incomingId)
    if (occupant) {
      if (skillFingerprint(occupant) === fingerprint) {
        idMap[incomingId] = incomingId
        continue
      }
      const newId = selectRemappedSkillId(incomingId, fingerprint, reservedIds, selectedIds, byId)
      selectedIds.add(newId)
      idMap[incomingId] = newId
      remapped++
      if (byId.has(newId)) continue
      const written = { ...skill, id: newId, source: 'custom' as const }
      next.push(written)
      byId.set(newId, written)
      added++
      continue
    }
    const written = { ...skill, id: incomingId, source: 'custom' as const }
    next.push(written)
    byId.set(incomingId, written)
    idMap[incomingId] = incomingId
    added++
  }
  return { skills: next, idMap, added, remapped, privateGroupIds }
}

function rewriteGroupMembers(group: SkillGroup, skillIdMap: Record<string, string>): SkillGroup {
  const members: SkillGroupMember[] = (group.members ?? []).map((item) => {
    const oldId = String(item.skillId ?? '')
    return { ...item, skillId: skillIdMap[oldId] || oldId }
  })
  return { ...group, members, source: 'custom' }
}

export function mergeCustomGroups(input: {
  local: SkillGroup[]
  incoming: SkillGroup[]
  skillIdMap: Record<string, string>
  presetIds: Set<string>
}): { groups: SkillGroup[]; idMap: Record<string, string>; added: number; remapped: number } {
  const idMap: Record<string, string> = Object.create(null)
  const used = new Set([...input.local.map((item) => item.id), ...input.presetIds])
  const byFp = new Map<string, string>()
  const byId = new Map(input.local.map((item) => [item.id, item]))
  for (const group of input.local) byFp.set(groupFingerprint(group), group.id)
  for (const presetId of input.presetIds) idMap[presetId] = presetId
  const next = [...input.local]
  let added = 0
  let remapped = 0
  for (const raw of input.incoming) {
    const incomingId = String(raw.id ?? '').trim()
    if (!incomingId) continue
    if (input.presetIds.has(incomingId)) {
      idMap[incomingId] = incomingId
      continue
    }
    const group = rewriteGroupMembers(raw, input.skillIdMap)
    const fp = groupFingerprint(group)
    const occupant = byId.get(incomingId)
    if (occupant && groupFingerprint(occupant) === fp) {
      idMap[incomingId] = incomingId
      continue
    }
    const existingFpId = byFp.get(fp)
    if (existingFpId) {
      idMap[incomingId] = existingFpId
      continue
    }
    if (used.has(incomingId)) {
      const newId = mintGroupId(group.agentId, used)
      const written = { ...group, id: newId, source: 'custom' as const }
      next.push(written)
      byId.set(newId, written)
      byFp.set(fp, newId)
      idMap[incomingId] = newId
      added++
      remapped++
      continue
    }
    const written = { ...group, source: 'custom' as const }
    next.push(written)
    used.add(incomingId)
    byId.set(incomingId, written)
    byFp.set(fp, incomingId)
    idMap[incomingId] = incomingId
    added++
  }
  return { groups: next, idMap, added, remapped }
}

function mapId(map: Record<string, string>, id: string | null | undefined): string {
  const raw = String(id ?? '').trim()
  if (!raw) return raw
  return map[raw] || raw
}

function rewriteEffectSkillTargets(
  effect: BuffEffect,
  skillIdMap: Record<string, string>,
): BuffEffect {
  const targets = effect?.skillTargets
  if (!Array.isArray(targets)) return effect
  let changed = false
  const next = targets.map((target) => {
    const record = target as { kind?: unknown; skillId?: unknown }
    if (record?.kind !== 'skill') return target
    const oldId = String(record.skillId ?? '')
    const newId = mapId(skillIdMap, oldId)
    if (newId === oldId) return target
    changed = true
    return { ...record, skillId: newId }
  })
  return changed ? { ...effect, skillTargets: next as BuffEffect['skillTargets'] } : effect
}

/** 换号同步方案额外 Buff 的指定招式目标；效果 ID、顺序、类型项与待补标记保持原值。 */
function rewritePanelExtraGains(
  panelState: DamageCalcHistoryEntry['panelState'],
  skillIdMap: Record<string, string>,
): DamageCalcHistoryEntry['panelState'] {
  const gains = panelState?.extraGains
  if (!Array.isArray(gains)) return panelState
  let changed = false
  const nextGains = gains.map((gain) => {
    if (!gain || !Array.isArray(gain.effects)) return gain
    let gainChanged = false
    const effects = gain.effects.map((effect) => {
      const rewritten = rewriteEffectSkillTargets(effect, skillIdMap)
      if (rewritten !== effect) gainChanged = true
      return rewritten
    })
    if (!gainChanged) return gain
    changed = true
    return { ...gain, effects }
  })
  return changed ? { ...panelState, extraGains: nextGains } : panelState
}


export function rewriteScheme(
  entry: DamageCalcHistoryEntry,
  skillIdMap: Record<string, string>,
): DamageCalcHistoryEntry {
  const scheme = normalizeStoredFlows(entry, { skillIdMap })
  if (scheme.flowVariants === undefined) scheme.slots ??= []
  scheme.panelState = rewritePanelExtraGains(entry.panelState, skillIdMap)
  return scheme
}

export function uniqueSchemeName(existing: Set<string>, desired: string): string {
  if (!existing.has(desired)) return desired
  let candidate = `${desired}-复制`
  if (!existing.has(candidate)) return candidate
  let i = 2
  candidate = `${desired}-复制${i}`
  while (existing.has(candidate)) {
    i++
    candidate = `${desired}-复制${i}`
  }
  return candidate
}

export function groupsForCustomStore(groups: SkillGroup[], presetIds: Set<string>): SkillGroup[] {
  return groups
    .filter((item) => !presetIds.has(item.id))
    .map((item) => ({ ...item, source: 'custom' as const }))
}

export function countMissingCustomRefs(input: {
  schemes: Record<string, DamageCalcHistoryEntry>
  customSkills: Skill[]
}) {
  const skillIds = new Set(input.customSkills.map((item) => item.id))
  let missingSkillCount = 0
  for (const entry of Object.values(input.schemes)) {
    for (const slot of allEditableSchemeSlots(entry)) {
      for (const prepared of slot.prepared ?? []) {
        const skillId = String(prepared.skillId ?? '').trim()
        if (prepared.skillSource === 'custom' && skillId && !skillIds.has(skillId)) missingSkillCount++
      }
    }
  }
  return missingSkillCount
}
