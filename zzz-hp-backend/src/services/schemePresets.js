import { currentSkillDefinitionsFromRows } from './skillLibraryService.js'
import { collectSchemeRefs, definitionId } from '../shared/skillFlowArchive.js'
import { normalizedGroupMembers, schemePresetIndex } from '../shared/schemeValidation.js'

export function parseMembers(raw) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    return normalizedGroupMembers(parsed, true)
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

export async function readSchemePresets(db, packs, entries) {
  async function lookup(field, sql) {
    const ids = field === 'customSkills' ? collectSchemeRefs(entries).skillIds : new Set()
    for (const pack of packs) {
      if (!Array.isArray(pack?.[field])) continue
      for (const row of pack[field]) {
        const id = definitionId(row?.id)
        if (id) ids.add(id)
        if (field === 'customSkills' && row?.clonedFromSkillId) ids.add(row.clonedFromSkillId)
      }
    }
    if (!ids.size) return []
    const [rows] = await db.query(sql, [[...ids]])
    return rows
  }
  const query = 'SELECT * FROM calculator_skills WHERE id IN (?)'
  const rows = await lookup('customSkills', query)
  const loaded = new Set(rows.map(row => row.id))
  const sources = [...new Set(rows.map(row => row.cloned_from_skill_id).filter(id => id && !loaded.has(id)))]
  if (sources.length) rows.push(...(await db.query(query, [sources]))[0])
  const skills = currentSkillDefinitionsFromRows(rows)
  const groups = await lookup('skillGroups', 'SELECT id, agent_id, name, note, members FROM calculator_skill_groups WHERE id IN (?)')
  return schemePresetIndex(skills, groups.map(skillGroupFromRow))
}
