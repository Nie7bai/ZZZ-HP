import { createLegacyFlowFormulaCheck, migrateSkillFormula } from '@shared/skillFormulaMigration.js'
import type { SchemeFlowStorage } from '@/types/damageCalcHistory'
import { inspectStoredSchemeDefinitions, privateSkillOwnerConflicts } from '@shared/schemeValidation.js'
import { definitionId } from '@shared/skillFlowArchive.js'
import { inheritMissingDraftFlows } from './skillFlowVariants'
import { makeQuarantineRecord, summarizeQuarantine, isSchemeRecord } from './schemeQuarantine'
import owners from './legacyFormulaOwners.json'

/** 所有导入都排除已判坏的成员。离线整包转换还要求每个成员都有可用来源。 */
export function unavailableGroupMembers(group: { members?: unknown }, invalid: ReadonlyMap<string, string>, available?: ReadonlySet<string>) {
  if (!Array.isArray(group.members)) return []
  return group.members.map(member => definitionId(member?.skillId))
    .filter(id => invalid.has(id) || (available && !available.has(id)))
}

export function groupRecoveryIssues(group: { id: string; members?: unknown }, invalid: ReadonlyMap<string, string>,
  ownershipIssues: ReadonlyMap<string, string>) {
  const issues = unavailableGroupMembers(group, invalid)
  const unauthorized = ownershipIssues.get(group.id)
  if (unauthorized) issues.push(unauthorized)
  return issues
}

// T40 切换时的职业快照，仅用于历史定义。不依赖当前页面是否已加载角色。
const professions = new Map(Object.entries(owners))
export function downgradeSkillFormula(value: unknown) {
  if (!isSchemeRecord(value)) throw new Error('损坏的招式记录')
  const skill = convertOldSkill(value)
  if (!['normal','pierce','sharpen'].includes(String(skill.damageType))) return skill
  const old = { ...skill, damageType: 'direct' }
  if (convertOldSkill(old).damageType !== skill.damageType) throw new Error(String(skill.id) + ' 旧版本无法保留显式伤害类型，请保留原件')
  return old
}

export function convertOldSkill(raw: Record<string, unknown>) {
  return migrateSkillFormula(raw, professions) as Record<string, unknown>
}

export function legacyFormulaBatch(raw: unknown, groups: unknown, originals?: { customSkills?: unknown; skillGroups?: unknown },
  { upgradeFormulas = true } = {}) {
  const invalid = new Map<string, string>()
  const converted = new Map<string, string>()
  const skills: unknown[] = Array.isArray(raw) ? raw : []
  const records = skills.map((skill: unknown) => {
    if (!isSchemeRecord(skill) || !definitionId(skill.id)) return { value: skill }
    try {
      const next = upgradeFormulas ? convertOldSkill(skill) : skill
      if (next !== skill) converted.set(definitionId(skill.id), String(next.damageType))
      return { value: next }
    } catch (error) {
      invalid.set(definitionId(skill.id), String(error))
      return { error: String(error) }
    }
  })
  const usableGroups = (Array.isArray(groups) ? groups : []).filter(group =>
    isSchemeRecord(group) && !unavailableGroupMembers(group, invalid).length)
  const ownership = privateSkillOwnerConflicts(skills.filter(isSchemeRecord), usableGroups)
  for (const [id, reason] of ownership.skills) if (!invalid.has(id)) invalid.set(id, reason)
  skills.forEach((skill, index) => {
    const reason = isSchemeRecord(skill) && invalid.get(definitionId(skill.id))
    if (reason) records[index] = { error: reason }
  })
  const valid = records.flatMap(record => 'value' in record ? [record.value] : [])
  const check = createLegacyFlowFormulaCheck({
    customSkills: raw, skillGroups: groups, converted, invalid, professions,
    originals: originals && { customSkills: originals.customSkills ?? raw, skillGroups: originals.skillGroups ?? groups },
  })
  function upgrade<T extends SchemeFlowStorage>(entry: T, label: string): T {
    return check(entry, label) as T
  }
  function upgradeDraft<T extends SchemeFlowStorage>(draft: T, source?: SchemeFlowStorage): T {
    if (!invalid.size && !converted.size) return upgrade(draft, '草稿')
    const effective = inheritMissingDraftFlows(draft, source)
    const result = upgrade(effective, '草稿')
    // 任一方需隔离时，把草稿自己的结果写实，避免重开时继承另一方的判断。
    if (result !== effective || (source && effective !== draft && upgrade(source, '方案') !== source)) return result
    return draft
  }
  return { records, valid, invalid, ownership, upgrade, upgradeDraft }
}

export function quarantineUnavailableGroup(id: string, unavailable: string[], raw: unknown, customSkills: unknown[]) {
  return makeQuarantineRecord({ id, sourceKey: '成员招式无法转换：' + unavailable.join('、'),
    source: 'storage', reason: 'invalid-record', raw, customSkills })
}

// 同一版本事务内重建发生变化的键。v6 已转换过公式，只整理定义和成员引用。
export async function upgradeBrowserFormulas(tx: IDBTransaction, upgradeFormulas = true) {
  const all = (store: string) => new Promise<Record<string, unknown>[]>((resolve, reject) => {
    const req = tx.objectStore(store).getAll()
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  const [skills, groups] = await Promise.all([all('customSkills'), all('customGroups')])
  const definitions = inspectStoredSchemeDefinitions({ customSkills: skills, skillGroups: groups }, { allowUnnamedGroups: true })
  if (definitions.issue || definitions.skillConflict) throw new Error(definitions.issue || definitions.skillConflict)
  const batch = legacyFormulaBatch(definitions.customSkills, definitions.skillGroups,
    { customSkills: skills, skillGroups: groups }, { upgradeFormulas })
  const archive = (record: ReturnType<typeof makeQuarantineRecord>) => {
    tx.objectStore('schemeQuarantine').add(record)
    tx.objectStore('schemeQuarantineList').add(summarizeQuarantine(record))
  }
  function removeOldKeys(store: string, rows: Record<string, unknown>[]) {
    for (const row of rows) {
      if (row.id !== definitionId(row.id)) tx.objectStore(store).delete(row.id as IDBValidKey)
    }
  }
  removeOldKeys('customSkills', skills)
  removeOldKeys('customGroups', groups)
  for (const group of definitions.skillGroups) {
    const original = groups[definitions.originalGroupIndices.get(group.id)]!
    const unavailable = groupRecoveryIssues(group, batch.invalid, batch.ownership.groups)
    if (unavailable.length) {
      archive(quarantineUnavailableGroup('t40-group:' + group.id, unavailable, original, skills))
      tx.objectStore('customGroups').delete(group.id)
    } else if (group !== original) tx.objectStore('customGroups').put(group)
  }
  for (const [position, skill] of definitions.customSkills.entries()) {
    const index = definitions.originalSkillIndices.get(skill.id)
    const original = skills[index]!
    const result = batch.records[position]
    if (result?.error) {
      archive(makeQuarantineRecord({ id: 't40:' + original.id, sourceKey: result.error, source: 'storage',
        reason: 'invalid-record', raw: original }))
      tx.objectStore('customSkills').delete(skill.id)
    } else if (original !== skill || (result && result.value !== original)) {
      const converted = isSchemeRecord(result?.value) ? result.value : skill
      tx.objectStore('customSkills').put({ ...converted, id: skill.id })
    }
  }
  if (!upgradeFormulas && !batch.invalid.size) return
  const [schemes, draft, meta] = await Promise.all([all('schemes'), all('draft'), all('meta')])
  function cleanPanel(value: Record<string, unknown>) {
    if (upgradeFormulas && isSchemeRecord(value.panelState)) delete value.panelState.baseDamageSource
  }
  const bodyRecord = draft.find(row => row.part === 'body')
  if (bodyRecord && isSchemeRecord(bodyRecord.body)) {
    const body = bodyRecord.body
    const ref = body.loadedSchemeId ?? meta.find(row => row.key === 'currentSchemeId')?.value
    const source = schemes.find(row => row.id === ref)?.entry
    const stored = draft.find(row => row.part === 'slots' && row.present)
    const data = { ...body, ...stored } as SchemeFlowStorage
    const checked = batch.upgradeDraft(data, isSchemeRecord(source) ? source as SchemeFlowStorage : undefined)
    if (checked.slots !== undefined || checked.flowVariants !== undefined) {
      const flows = checked.flowVariants !== undefined ? { flowVariants: checked.flowVariants } : { slots: checked.slots }
      tx.objectStore('draft').put({ part: 'slots', present: true, ...flows })
      delete body.slots
      delete body.flowVariants
    }
    cleanPanel(body)
    tx.objectStore('draft').put(bodyRecord)
  }
  for (const row of schemes) if (isSchemeRecord(row.entry)) {
    cleanPanel(row.entry)
    row.entry = batch.upgrade(row.entry as SchemeFlowStorage, String(row.entry.name))
    tx.objectStore('schemes').put(row)
  }
}
