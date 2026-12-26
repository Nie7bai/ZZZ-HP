import { boundTargetIds, collectSchemeRefs as collectReferences } from '@shared/skillFlowArchive.js'
import { normalizeStoredFlows } from './skillFlowVariants'
/**
 * 方案包：收集引用、招式/组指纹、合并改写。
 * 不读写 localStorage；IO 在 damageCalcHistory.ts。
 */
import type { BuffEffect, Skill, SkillGroup, SkillGroupMember } from '@/types/calculator'
import type {
  DamageCalcHistoryEntry,
  DamageCalcWorkingDraft,
} from '@/types/damageCalcHistory'
import { groupFingerprint } from '@shared/schemeValidation.js'
import { stableJson, skillDefinitionFingerprint } from '@shared/personalSkill.js'
import { normalizeSkillGroup } from '@/utils/skillGroup'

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
  return skillDefinitionFingerprint(skill)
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
  return stableJson(rest)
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

// 仅用于保留导入包里的历史资料，不能通过此路径创建可编辑的组。
function reserveArchiveGroupId(used: Set<string>): string {
  let suffix = used.size
  while (used.has('archived-group-' + suffix)) suffix++
  const id = 'archived-group-' + suffix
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
  reservedReferences: Iterable<string> = [],
): {
  skills: Skill[]
  idMap: Record<string, string>
  added: number
  remapped: number
  privateGroupIds: Set<string>
} {
  const idMap: Record<string, string> = Object.create(null) as Record<string, string>
  const byId = new Map(local.map((item) => [item.id, item]))
  const reservedIds = new Set([...presetIds, ...reservedReferences, ...incoming.map((skill) => skill.id.trim())])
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
      const newId = reserveArchiveGroupId(used)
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
  const bound = boundTargetIds(effect)
  let changed = false
  const next = targets.map((target) => {
    const record = target as { kind?: unknown; skillId?: unknown }
    if (record?.kind !== 'skill') return target
    const oldId = String(record.skillId ?? '')
    if (!bound.has(oldId.trim())) return target
    const newId = mapId(skillIdMap, oldId)
    if (newId === oldId) return target
    changed = true
    return { ...record, skillId: newId }
  })
  if (!changed) return effect
  return {
    ...effect, skillTargets: next as BuffEffect['skillTargets'],
    pendingCustomSkillRefs: effect.pendingCustomSkillRefs?.map(ref => ({
      ...ref, skillId: mapId(skillIdMap, ref.skillId),
    })),
  }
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


export function rewriteScheme<T extends DamageCalcHistoryEntry | DamageCalcWorkingDraft>(
  entry: T,
  skillIdMap: Record<string, string>,
): T {
  const scheme = normalizeStoredFlows(entry, { skillIdMap })
  if ('name' in entry && scheme.flowVariants === undefined) scheme.slots ??= []
  if (entry.panelState) scheme.panelState = rewritePanelExtraGains(entry.panelState, skillIdMap)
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

export function countUnboundPreparations(entries: DamageCalcHistoryEntry[]) {
  return entries.reduce((count, entry) => count + (entry.preparation ?? []).reduce(
    (total, items) => total + items.filter(item => item.unboundReason).length, 0), 0)
}
