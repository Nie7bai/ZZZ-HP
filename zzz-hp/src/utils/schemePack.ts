import { allEditableSchemeSlots, isolateInvalidLegacyFlowOptions, mapEditableFlowSlots } from './skillFlowVariants'
import { normalizeFlowEventElements } from '@/utils/resolvedHit'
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
  FlowEntry,
  SchemeSlot,
  FlowGroupMemberOverride,
  PreparedSkill,
  SchemeFolderMeta,
  SchemeStore,
} from '@/types/damageCalcHistory'
import { normalizeSkillIntrinsicMultipliers } from '@shared/skillDefinition.js'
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

function schemeKeyToPath(key: string): string {
  let path = key || ''
  while (path.startsWith(SCHEME_KEY_PREFIX)) path = path.slice(SCHEME_KEY_PREFIX.length)
  return path.replace(/\/?s:\/?/g, '/')
}

function parentFolder(path: string): string {
  const i = String(path || '').lastIndexOf('/')
  if (i <= 0) return ''
  return path.slice(0, i)
}

function baseName(path: string): string {
  const i = String(path || '').lastIndexOf('/')
  return i >= 0 ? path.slice(i + 1) : path
}

function stableJson(value: unknown): string {
  if (value == null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  const record = value as Record<string, unknown>
  // 显式 undefined 与 JSON 落盘后的缺失键等价：否则同一份方案重读后指纹会变，重导被当成新方案。
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
}

function normalizedOptionalNumber(value: unknown): number | null {
  if (value == null) return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function normalizedPositiveNumber(value: unknown): number | null {
  const num = normalizedOptionalNumber(value)
  return num != null && num > 0 ? num : null
}

function intrinsicMultipliersFingerprint(value: Skill['intrinsicMultipliers']): unknown {
  const normalized = normalizeSkillIntrinsicMultipliers(value)
  return normalized ?? null
}

/**
 * 招式定义身份（Spec v0.10 §3.4.1）：不含 `id`、来源、归属组与旧锚点。
 * 同定义不同 ID 仍是不同招式；全默认 `intrinsicMultipliers` 与省略不同。
 */
export function skillFingerprint(
  skill: Pick<
    Skill,
    | 'name'
    | 'agentId'
    | 'element'
    | 'damageType'
    | 'skillTypes'
    | 'note'
    | 'baseMult'
    | 'settlementMult'
    | 'intrinsicMultipliers'
    | 'multSource'
    | 'damagePercentage'
    | 'damagePercentageGrowth'
    | 'radianceTalentKey'
    | 'multiplierMode'
    | 'multiplierTalentLevelKey'
    | 'multiplierCorrectionPercent'
    | 'isPolarDisorder'
  >,
): string {
  const types = [...new Set((skill.skillTypes ?? []).map(String))].sort()
  return stableJson({
    name: String(skill.name ?? '').trim(),
    agentId: String(skill.agentId ?? ''),
    element: String(skill.element ?? ''),
    damageType: String(migrateAttributeAnomalyTypeValue(skill.damageType ?? 'direct')),
    skillTypes: types,
    note: migrateAttributeAnomalyNoteText(String(skill.note ?? '').trim()),
    baseMult: Number(skill.baseMult) || 0,
    settlementMult: normalizedOptionalNumber(skill.settlementMult),
    intrinsicMultipliers: intrinsicMultipliersFingerprint(skill.intrinsicMultipliers),
    multSource: skill.multSource ?? null,
    damagePercentage: normalizedOptionalNumber(skill.damagePercentage),
    damagePercentageGrowth: normalizedOptionalNumber(skill.damagePercentageGrowth),
    radianceTalentKey: skill.radianceTalentKey ?? null,
    multiplierMode: skill.multiplierMode ?? null,
    multiplierTalentLevelKey: skill.multiplierMode === 'growth' ? skill.multiplierTalentLevelKey ?? null : null,
    multiplierCorrectionPercent: normalizedPositiveNumber(skill.multiplierCorrectionPercent) ?? 100,
    isPolarDisorder: skill.isPolarDisorder === true,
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

function normalizedOwnerGroupId(value: unknown): string | null {
  const text = value == null ? '' : String(value).trim()
  return text ? text : null
}

export function groupFingerprint(group: SkillGroup): string {
  const members = [...(group.members ?? [])]
    .map((item) => ({
      skillId: String(item.skillId ?? ''),
      order: Number(item.order) || 0,
      count: Number(item.count) || 1,
    }))
    .sort((a, b) => a.order - b.order || a.skillId.localeCompare(b.skillId))
  return stableJson({
    name: String(group.name ?? '').trim(),
    agentId: String(group.agentId ?? ''),
    note: String(group.note ?? '').trim(),
    members,
  })
}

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

export function collectSchemeRefs(schemes: Record<string, DamageCalcHistoryEntry>): {
  skillIds: Set<string>
  groupIds: Set<string>
} {
  const skillIds = new Set<string>()
  const groupIds = new Set<string>()
  for (const entry of Object.values(schemes)) {
    for (const slot of allEditableSchemeSlots(entry)) {
      for (const prepared of slot.prepared ?? []) {
        const skillId = String(prepared.skillId ?? '').trim()
        const groupId = String(prepared.skillGroupId ?? '').trim()
        if (skillId) skillIds.add(skillId)
        if (groupId) groupIds.add(groupId)
        for (const member of prepared.memberAgents ?? []) {
          const memberSkillId = String(member.skillId ?? '').trim()
          if (memberSkillId) skillIds.add(memberSkillId)
        }
      }
      for (const flow of slot.flow ?? []) {
        for (const override of flow.memberOverrides ?? []) {
          const skillId = String(override.skillId ?? '').trim()
          if (skillId) skillIds.add(skillId)
        }
      }
    }
    const extraGains = entry.panelState?.extraGains
    for (const gain of Array.isArray(extraGains) ? extraGains : []) {
      for (const effect of Array.isArray(gain?.effects) ? gain.effects : []) {
        for (const target of Array.isArray(effect?.skillTargets) ? effect.skillTargets : []) {
          const record = target as { kind?: unknown; skillId?: unknown }
          if (record?.kind !== 'skill') continue
          const skillId = String(record.skillId ?? '').trim()
          if (skillId) skillIds.add(skillId)
        }
      }
    }
  }
  return { skillIds, groupIds }
}

export function collectExportWarnings(input: {
  schemes: Record<string, DamageCalcHistoryEntry>
  customSkills: Skill[]
  knownGroups: SkillGroup[]
}): string[] {
  const { skillIds, groupIds } = collectSchemeRefs(input.schemes)
  const customIds = new Set(input.customSkills.map((item) => item.id))
  const groupById = new Map(input.knownGroups.map((item) => [item.id, item]))
  const warnings: string[] = []
  for (const [path, entry] of Object.entries(input.schemes)) {
    const label = entry?.name || path
    for (const slot of allEditableSchemeSlots(entry)) {
      for (const prepared of slot.prepared ?? []) {
        const skillId = String(prepared.skillId ?? '').trim()
        const groupId = String(prepared.skillGroupId ?? '').trim()
        if (prepared.skillSource === 'custom' && skillId && !customIds.has(skillId)) {
          warnings.push(`方案「${label}」引用自建招式 ${skillId}，本机库没有`)
        }
        if (groupId && !groupById.has(groupId)) {
          warnings.push(`方案「${label}」引用技能组 ${groupId}，本机找不到组文档`)
        }
      }
    }
  }
  for (const groupId of groupIds) {
    const group = groupById.get(groupId)
    if (!group) continue
    for (const member of group.members ?? []) {
      const skillId = String(member.skillId ?? '').trim()
      if (skillId) skillIds.add(skillId)
    }
  }
  return [...new Set(warnings)]
}

export function buildExportedSkillGroups(input: {
  customGroups: SkillGroup[]
  knownGroups: SkillGroup[]
  schemes: Record<string, DamageCalcHistoryEntry>
}): SkillGroup[] {
  const { groupIds } = collectSchemeRefs(input.schemes)
  const byId = new Map<string, SkillGroup>()
  for (const group of input.customGroups) byId.set(group.id, group)
  for (const group of input.knownGroups) {
    if (groupIds.has(group.id) && !byId.has(group.id)) byId.set(group.id, group)
  }
  return [...byId.values()]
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

/** 同包重复 ID 预校验（Spec §3.4.4）：定义及 ownerGroupId 一致才折叠。 */
export function dedupeIncomingCustomSkills(incoming: Skill[]): {
  skills: Skill[]
  conflictIds: string[]
} {
  const byId = new Map<string, Skill>()
  const skills: Skill[] = []
  const conflictIds: string[] = []
  for (const skill of incoming) {
    const id = String(skill.id ?? '').trim()
    if (!id) continue
    const existing = byId.get(id)
    if (!existing) {
      byId.set(id, skill)
      skills.push(skill)
      continue
    }
    const sameDefinition = skillFingerprint(existing) === skillFingerprint(skill)
    const sameOwner =
      normalizedOwnerGroupId(existing.ownerGroupId) === normalizedOwnerGroupId(skill.ownerGroupId)
    if (!sameDefinition || !sameOwner) conflictIds.push(id)
  }
  return { skills, conflictIds: [...new Set(conflictIds)] }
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
): {
  skills: Skill[]
  idMap: Record<string, string>
  added: number
  remapped: number
  writtenIds: string[]
} {
  const idMap: Record<string, string> = Object.create(null) as Record<string, string>
  const byId = new Map(local.map((item) => [item.id, item]))
  const reservedIds = new Set(incoming.map((skill) => skill.id.trim()))
  const selectedIds = new Set<string>()
  const next = [...local]
  const writtenIds: string[] = []
  let added = 0
  let remapped = 0
  for (const skill of incoming) {
    const incomingId = String(skill.id ?? '').trim()
    if (!incomingId) continue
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
      writtenIds.push(newId)
      added++
      continue
    }
    const written = { ...skill, id: incomingId, source: 'custom' as const }
    next.push(written)
    byId.set(incomingId, written)
    idMap[incomingId] = incomingId
    writtenIds.push(incomingId)
    added++
  }
  return { skills: next, idMap, added, remapped, writtenIds }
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
  const idMap: Record<string, string> = {}
  const used = new Set([...input.local.map((item) => item.id), ...input.presetIds])
  const localOnly = input.local.filter((item) => !input.presetIds.has(item.id))
  const byFp = new Map<string, string>()
  const byId = new Map(localOnly.map((item) => [item.id, item]))
  for (const group of localOnly) byFp.set(groupFingerprint(group), group.id)
  for (const presetId of input.presetIds) idMap[presetId] = presetId
  const next = [...localOnly]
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
    const existingFpId = byFp.get(fp)
    if (existingFpId) {
      idMap[incomingId] = existingFpId
      continue
    }
    if (byId.has(incomingId) || used.has(incomingId)) {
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

function rewriteMemberKey(memberKey: string | undefined, skillId: string): string {
  const order = String(memberKey ?? '').split(':')[0] || '0'
  return `${Number(order) || 0}:${skillId}`
}

function rewritePrepared(prepared: PreparedSkill, skillIdMap: Record<string, string>, groupIdMap: Record<string, string>): PreparedSkill {
  return {
    ...prepared,
    skillId: prepared.skillId ? mapId(skillIdMap, prepared.skillId) : prepared.skillId,
    skillGroupId: prepared.skillGroupId ? mapId(groupIdMap, prepared.skillGroupId) : prepared.skillGroupId,
    memberAgents: prepared.memberAgents
      ? prepared.memberAgents.map((item) => {
          const skillId = mapId(skillIdMap, item.skillId)
          return {
            ...item,
            skillId,
            memberKey: rewriteMemberKey(item.memberKey, skillId),
          }
        })
      : prepared.memberAgents,
  }
}

function rewriteOverride(
  override: FlowGroupMemberOverride,
  skillIdMap: Record<string, string>,
): FlowGroupMemberOverride {
  const skillId = mapId(skillIdMap, override.skillId)
  return {
    ...override,
    skillId,
    memberKey: rewriteMemberKey(override.memberKey, skillId),
  }
}

function rewriteFlow(flow: FlowEntry, skillIdMap: Record<string, string>): FlowEntry {
  flow = normalizeFlowEventElements(flow)
  return {
    ...flow,
    memberOverrides: flow.memberOverrides
      ? flow.memberOverrides.map((item) => rewriteOverride(item, skillIdMap))
      : flow.memberOverrides,
  }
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
  groupIdMap: Record<string, string>,
): DamageCalcHistoryEntry {
  const rewriteSlots = (slots: SchemeSlot[]) => slots.map((slot) => ({
    prepared: (slot.prepared ?? []).map((item) => rewritePrepared(item, skillIdMap, groupIdMap)),
    flow: (slot.flow ?? []).map((item) => rewriteFlow(item, skillIdMap)),
  }))
  const { slots, flowVariants, ...scheme } = isolateInvalidLegacyFlowOptions(entry)
  return {
    ...scheme, panelState: rewritePanelExtraGains(entry.panelState, skillIdMap),
    ...(flowVariants !== undefined ? { flowVariants: mapEditableFlowSlots(flowVariants, rewriteSlots) } : { slots: rewriteSlots(slots ?? []) }),
  }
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

export type SchemeMergeMatch =
  | { kind: 'added'; id: string }
  | { kind: 'identical'; ids: string[] }

export function mergeSchemeStores(input: {
  local: SchemeStore
  incomingDirs: Record<string, SchemeFolderMeta>
  incomingSchemes: Record<string, DamageCalcHistoryEntry>
  skillIdMap: Record<string, string>
  groupIdMap: Record<string, string>
}): {
  store: SchemeStore
  added: number
  renamed: number
  skippedIdentical: number
  skippedInvalid: number
  matchesByIncomingKey: Map<string, SchemeMergeMatch>
} {
  const store: SchemeStore = {
    version: input.local.version,
    dirs: { ...input.local.dirs },
    schemes: { ...input.local.schemes },
  }
  for (const [path, meta] of Object.entries(input.incomingDirs)) {
    const folder = normFolder(path)
    if (!folder) continue
    if (!store.dirs[folder]) store.dirs[folder] = meta
  }
  const namesByFolder = new Map<string, Set<string>>()
  const namesIn = (folder: string) => {
    let set = namesByFolder.get(folder)
    if (!set) {
      set = new Set(
        Object.values(store.schemes)
          .filter((item) => (item.folder || '') === folder)
          .map((item) => item.name),
      )
      namesByFolder.set(folder, set)
    }
    return set
  }
  let added = 0
  let renamed = 0
  let skippedIdentical = 0
  let skippedInvalid = 0
  const matchesByIncomingKey = new Map<string, SchemeMergeMatch>()
  for (const [rawKey, raw] of Object.entries(input.incomingSchemes)) {
    if (!raw || typeof raw !== 'object') {
      skippedInvalid++
      continue
    }
    const rewritten = rewriteScheme(raw, input.skillIdMap, input.groupIdMap)
    const path = schemeKeyToPath(rawKey)
    const folder = normFolder(rewritten.folder || parentFolder(path))
    let name = (rewritten.name || baseName(path)).trim()
    if (!name) {
      skippedInvalid++
      continue
    }
    const names = namesIn(folder)
    let key = schemeStorageKey(folder, name)
    const occupant = store.schemes[key]
    const incomingFp = schemeContentFingerprint({ ...rewritten, folder })
    const identicalIds = Object.values(store.schemes)
      .filter((item) => (item.folder || '') === folder && schemeContentFingerprint(item) === incomingFp)
      .map(item => item.id)
    if (identicalIds.length) {
      matchesByIncomingKey.set(rawKey, { kind: 'identical', ids: identicalIds })
      skippedIdentical++
      continue
    }
    if (occupant) {
      name = uniqueSchemeName(names, name)
      key = schemeStorageKey(folder, name)
      renamed++
    }
    store.schemes[key] = {
      ...rewritten,
      id: key,
      folder,
      name,
      order: typeof rewritten.order === 'number' ? rewritten.order : 0,
    }
    names.add(name)
    matchesByIncomingKey.set(rawKey, { kind: 'added', id: key })
    added++
  }
  return { store, added, renamed, skippedIdentical, skippedInvalid, matchesByIncomingKey }
}

export function applyOwnerGroupMap(
  skills: Skill[],
  groupIdMap: Record<string, string>,
  onlySkillIds?: Iterable<string>,
): Skill[] {
  const allow = onlySkillIds ? new Set([...onlySkillIds]) : null
  return skills.map((skill) => {
    if (allow && !allow.has(skill.id)) return skill
    const owner = skill.ownerGroupId
    if (!owner) return skill
    const mapped = groupIdMap[owner]
    if (!mapped || mapped === owner) return skill
    return { ...skill, ownerGroupId: mapped }
  })
}

export function groupsForCustomStore(groups: SkillGroup[], presetIds: Set<string>): SkillGroup[] {
  return groups
    .filter((item) => !presetIds.has(item.id))
    .map((item) => ({ ...item, source: 'custom' as const }))
}

export function countMissingCustomRefs(input: {
  schemes: Record<string, DamageCalcHistoryEntry>
  customSkills: Skill[]
  groups: SkillGroup[]
  presetGroupIds: Set<string>
}): { missingSkillCount: number; missingGroupCount: number } {
  const skillIds = new Set(input.customSkills.map((item) => item.id))
  const groupIds = new Set([...input.groups.map((item) => item.id), ...input.presetGroupIds])
  let missingSkillCount = 0
  let missingGroupCount = 0
  for (const entry of Object.values(input.schemes)) {
    for (const slot of allEditableSchemeSlots(entry)) {
      for (const prepared of slot.prepared ?? []) {
        const skillId = String(prepared.skillId ?? '').trim()
        const groupId = String(prepared.skillGroupId ?? '').trim()
        if (prepared.skillSource === 'custom' && skillId && !skillIds.has(skillId)) missingSkillCount++
        if (groupId && !groupIds.has(groupId)) missingGroupCount++
      }
    }
  }
  return { missingSkillCount, missingGroupCount }
}
