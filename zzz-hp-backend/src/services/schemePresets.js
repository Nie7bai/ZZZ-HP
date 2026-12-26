import { currentSkillDefinitionsFromRows } from './skillLibraryService.js'
import { collectSchemeRefs, definitionId } from '../shared/skillFlowArchive.js'
import { schemePresetIndex } from '../shared/schemeValidation.js'

export function parseMembers(raw) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function skillGroupFromRow(row) {
  return {
    id: String(row.id),
    agentId: String(row.agent_id ?? ''),
    name: String(row.name ?? ''),
    note: row.note == null ? '' : String(row.note),
    members: parseMembers(row.members),
  }
}

export async function readPresetSkills(db, ids, { lock = false } = {}) {
  if (!ids.size) return []
  const query = 'SELECT * FROM calculator_skills WHERE id IN (?)' + (lock ? ' FOR UPDATE' : '')
  const [rows] = await db.query(query, [[...ids]])
  const loaded = new Set(rows.map(row => row.id))
  const sources = [...new Set(rows.map(row => row.cloned_from_skill_id).filter(id => id && !loaded.has(id)))]
  if (sources.length) rows.push(...(await db.query(query, [sources]))[0])
  return currentSkillDefinitionsFromRows(rows)
}

export async function readSchemePresets(db, packs, entries, options) {
  function idsFor(field) {
    const ids = field === 'customSkills' ? collectSchemeRefs(entries, true).skillIds : new Set()
    for (const pack of packs) {
      if (!Array.isArray(pack?.[field])) continue
      for (const row of pack[field]) {
        const id = definitionId(row?.id)
        if (id) ids.add(id)
        const source = definitionId(row?.clonedFromSkillId)
        if (field === 'customSkills' && source) ids.add(source)
      }
    }
    return ids
  }
  const skills = await readPresetSkills(db, idsFor('customSkills'), options)
  const groupIds = idsFor('skillGroups')
  const [groups] = groupIds.size ? await db.query(
    'SELECT id, agent_id, name, note, members FROM calculator_skill_groups WHERE id IN (?)', [[...groupIds]],
  ) : [[]]
  return schemePresetIndex(skills, groups.map(skillGroupFromRow))
}
