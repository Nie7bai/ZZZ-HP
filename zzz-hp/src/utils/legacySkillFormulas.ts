import { createLegacyFlowFormulaCheck, migrateSkillFormula } from '@shared/skillFormulaMigration.js'
import type { SchemeFlowStorage } from '@/types/damageCalcHistory'
import { inspectSchemeDefinitions } from '@shared/schemeValidation.js'
import { definitionId } from '@shared/skillFlowArchive.js'
import { inheritMissingDraftFlows } from './skillFlowVariants'
import { makeQuarantineRecord, summarizeQuarantine, isSchemeRecord, recoveryDefinitions } from './schemeQuarantine'
import owners from './legacyFormulaOwners.json'
import presetMembers from './legacyFormulaGroupMembers.json'

// GitHub 旧库 97754a05 的组成员快照。浏览器升级发生在业务库可用之前，实际提供的组优先。
// 只用于检查旧公式，不作为可用招式或组导入。
const fallbackGroups = Object.entries(presetMembers).map(([id, members]) => ({
  id, members: members.map(skillId => ({ skillId })),
}))

/** 所有导入都排除已判坏的成员。离线整包转换还要求每个成员都有可用来源。 */
export function unavailableGroupMembers(group: { members?: unknown }, invalid: ReadonlyMap<string, string>, available?: ReadonlySet<string>) {
  if (!Array.isArray(group.members)) return []
  return group.members.map(member => definitionId(member?.skillId))
    .filter(id => invalid.has(id) || (available && !available.has(id)))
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

export function legacyFormulaBatch(raw: unknown, groups: unknown, originals?: { customSkills?: unknown; skillGroups?: unknown }) {
  const invalid = new Map<string, string>()
  const converted = new Map<string, string>()
  const records = (Array.isArray(raw) ? raw : []).map((skill: unknown) => {
    if (!isSchemeRecord(skill) || !definitionId(skill.id)) return { value: skill }
    try {
      const next = convertOldSkill(skill)
      if (next !== skill) converted.set(definitionId(skill.id), String(next.damageType))
      return { value: next }
    } catch (error) {
      invalid.set(definitionId(skill.id), String(error))
      return { error: String(error) }
    }
  })
  const valid = records.flatMap(record => 'value' in record ? [record.value] : [])
  const supplied = Array.isArray(groups) ? groups : []
  const skillGroups = converted.size || invalid.size ? recoveryDefinitions(supplied, fallbackGroups) : supplied
  const check = createLegacyFlowFormulaCheck({
    customSkills: raw, skillGroups, converted, invalid, professions,
    originals: originals && {
      customSkills: originals.customSkills ?? raw, skillGroups: recoveryDefinitions(originals.skillGroups, skillGroups),
    },
  })
  function upgrade<T extends SchemeFlowStorage>(entry: T, label: string, groupIssue?: (id: string) => string): T {
    return check(entry, label, groupIssue) as T
  }
  function upgradeDraft<T extends SchemeFlowStorage>(draft: T, source?: SchemeFlowStorage): T {
    if (!invalid.size && !converted.size) return upgrade(draft, '草稿')
    const effective = inheritMissingDraftFlows(draft, source)
    const result = upgrade(effective, '草稿')
    // 任一方需隔离时，把草稿自己的结果写实，避免重开时继承另一方的判断。
    if (result !== effective || (source && effective !== draft && upgrade(source, '方案') !== source)) return result
    return draft
  }
  return { records, valid, invalid, upgrade, upgradeDraft }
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
  const definitions = inspectSchemeDefinitions({ customSkills: skills, skillGroups: groups }, { allowUnnamedGroups: true })
  if (definitions.issue || definitions.skillConflict) throw new Error(definitions.issue || definitions.skillConflict)
  const batch = upgradeFormulas ? legacyFormulaBatch(definitions.customSkills, definitions.skillGroups, { customSkills: skills, skillGroups: groups }) : undefined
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
    const unavailable = batch ? unavailableGroupMembers(group, batch.invalid) : []
    if (unavailable.length) {
      archive(quarantineUnavailableGroup('t40-group:' + group.id, unavailable, original, skills))
      tx.objectStore('customGroups').delete(group.id)
    } else if (group !== original) tx.objectStore('customGroups').put(group)
  }
  for (const [position, skill] of definitions.customSkills.entries()) {
    const index = definitions.originalSkillIndices.get(skill.id)
    const original = skills[index]!
    const result = batch?.records[position]
    if (result?.error) {
      archive(makeQuarantineRecord({ id: 't40:' + original.id, sourceKey: result.error, source: 'storage',
        reason: 'invalid-record', raw: original }))
      tx.objectStore('customSkills').delete(skill.id)
    } else if (original !== skill || (result && result.value !== original)) {
      const converted = isSchemeRecord(result?.value) ? result.value : skill
      tx.objectStore('customSkills').put({ ...converted, id: skill.id })
    }
  }
  if (!batch) return
  const [schemes, draft, meta] = await Promise.all([all('schemes'), all('draft'), all('meta')])
  function cleanPanel(value: Record<string, unknown>) {
    if (isSchemeRecord(value.panelState)) delete value.panelState.baseDamageSource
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
