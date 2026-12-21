import { migrateSkillFormula } from '@shared/skillFormulaMigration.js'
import { defaultDirectSkillType } from '@shared/skillDefinition.js'
import type { SchemeFlowStorage } from '@/types/damageCalcHistory'
import { normalizeFlowVariantArchive, normalizeLegacyFlowSlots } from './skillFlowVariants'
import { makeQuarantineRecord, summarizeQuarantine, isSchemeRecord } from './schemeQuarantine'
import owners from './legacyFormulaOwners.json'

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

export function legacyFormulaBatch(raw: unknown, groups: unknown) {
  const invalid = new Map<string, string>()
  const converted = new Map<string, string>()
  const records = (Array.isArray(raw) ? raw : []).map((skill: unknown) => {
    if (!isSchemeRecord(skill) || !skill.id) return { value: skill }
    try {
      const next = convertOldSkill(skill)
      if (next !== skill) converted.set(String(skill.id), String(next.damageType))
      return { value: next }
    } catch (error) {
      invalid.set(String(skill.id), String(error))
      return { error: String(error) }
    }
  })
  const valid = records.flatMap(record => 'value' in record ? [record.value] : [])
  const groupMembers = new Map<string, string[]>()
  if (Array.isArray(groups)) for (const g of groups) {
    if (Array.isArray(g?.members)) groupMembers.set(g.id, g.members.map((m: {skillId?: string}) => m?.skillId))
  }
  function upgrade<T extends SchemeFlowStorage>(entry: T, label: string): T {
    if (!invalid.size && !converted.size) return entry
    const archive = entry.flowVariants === undefined
      ? normalizeLegacyFlowSlots(entry.slots) : normalizeFlowVariantArchive(entry.flowVariants)
    let changed = false
    const variants = archive.variants.map(v => {
      if (v.kind === 'isolated') return v
      const reasons: string[] = []
      v.slots.forEach((slot, i) => {
        slot.prepared.forEach(prep => {
          const ids = prep.skillGroupId ? groupMembers.get(prep.skillGroupId) ?? [] : [prep.skillId]
          ids.forEach((id, j) => {
            if (!id) return
            slot.flow.forEach((row, k) => {
              if (row.preparedId !== prep.id) return
              const team = (entry as {teamSlots?: {agentId?: string}[]}).teamSlots
              const owner = professions.get(team?.[i]?.agentId || row.ownerAgentId)
              const conflict = owner && converted.has(id) && converted.get(id) !== defaultDirectSkillType(owner)
              if (invalid.has(id) || conflict) reasons.push(
                label + ' / ' + v.name + ' 槽' + (i+1) + ' 行' + (k+1) + ' 成员' + (j+1) + ' ' +
                (invalid.get(id) ?? id + ' 跨持有者公式冲突'))
            })
          })
        })
      })
      if (!reasons.length) return v
      changed = true
      return { id: v.id, name: v.name, kind: 'isolated' as const, reason: reasons.join('、'),
        rawJson: JSON.stringify({ variant: v, customSkills: raw, skillGroups: groups }) }
    })
    if (!changed) return entry
    const result = { ...entry, flowVariants: normalizeFlowVariantArchive({ ...archive, variants }) }
    delete result.slots
    return result
  }
  return { records, valid, invalid, upgrade }
}

export async function upgradeBrowserFormulas(tx: IDBTransaction) {
  const all = (store: string) => new Promise<Record<string, unknown>[]>((resolve, reject) => {
    const req = tx.objectStore(store).getAll()
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  const [skills, groups, schemes, draft] = await Promise.all([
    all('customSkills'), all('customGroups'), all('schemes'), all('draft'),
  ])
  const batch = legacyFormulaBatch(skills, groups)
  for (const skill of skills) {
    const reason = batch.invalid.get(String(skill.id))
    if (reason) {
      const record = makeQuarantineRecord({ id: 't40:' + skill.id, sourceKey: reason, source: 'storage',
        reason: 'invalid-record', raw: skill })
      tx.objectStore('schemeQuarantine').add(record)
      tx.objectStore('schemeQuarantineList').add(summarizeQuarantine(record))
      tx.objectStore('customSkills').delete(String(skill.id))
    } else if (skill.damageType === 'direct') tx.objectStore('customSkills').put(convertOldSkill(skill))
  }
  function clean(value: Record<string, unknown>, label: string) {
    const next = batch.upgrade(value as SchemeFlowStorage, label) as Record<string, unknown>
    if (isSchemeRecord(next.panelState)) delete next.panelState.baseDamageSource
    return next
  }
  for (const row of schemes) if (isSchemeRecord(row.entry)) {
    row.entry = clean(row.entry, String(row.entry.name))
    tx.objectStore('schemes').put(row)
  }
  const body = draft.find(row => row.part === 'body')?.body
  for (const row of draft) {
    if (isSchemeRecord(row.body)) row.body = clean(row.body, '草稿')
    if (row.part === 'slots' && isSchemeRecord(body)) {
      const slots = clean({ ...row, teamSlots: body.teamSlots }, '草稿')
      delete slots.teamSlots
      tx.objectStore('draft').put(slots)
    } else if (row.part === 'body') tx.objectStore('draft').put(row)
  }
}
