import { currentSkillDefinitionsFromRows } from './skillLibraryService.js'
import { addCatalogSkillIds, collectCatalogSkillIds, definitionId } from '../shared/skillFlowArchive.js'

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

export function readSchemePresets(db, packs, entries, options) {
  return readDefinitions(db, packs, collectCatalogSkillIds(entries), options)
}

export function readPreparedSchemePresets(db, prepared, options) {
  const ids = new Set()
  for (const { entry, archive } of prepared) addCatalogSkillIds(ids, entry, archive.variants)
  return readDefinitions(db, prepared.map(item => item.entry), ids, options)
}

async function readDefinitions(db, packs, ids, options) {
  for (const pack of packs) {
    if (!Array.isArray(pack?.customSkills)) continue
    for (const row of pack.customSkills) {
      const id = definitionId(row?.id)
      if (id) ids.add(id)
      const source = definitionId(row?.clonedFromSkillId)
      if (source) ids.add(source)
    }
  }
  return { definitions: await readPresetSkills(db, ids, options) }
}
