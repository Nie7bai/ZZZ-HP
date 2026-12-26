import { randomUUID } from 'node:crypto'
import { presetGroupIssue } from '../shared/presetSkillGroup.js'
import { buildSkillDirectory } from '../shared/skillFlowArchive.js'
import { readPresetSkills, skillGroupFromRow } from './schemePresets.js'
import pool from '../config/db.js'

const TABLE = '`calculator_skill_groups`'

let ensured = false

async function ensureTable() {
  if (ensured) return
  await pool.query(`
    CREATE TABLE IF NOT EXISTS calculator_skill_groups (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      agent_id VARCHAR(64) NOT NULL DEFAULT '',
      name VARCHAR(128) NOT NULL,
      note TEXT NULL,
      members TEXT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `)
  ensured = true
}

export async function listSkillGroups() {
  await ensureTable()
  const [rows] = await pool.query(
    `SELECT * FROM ${TABLE} ORDER BY agent_id ASC, sort_order ASC, name ASC, id ASC`,
  )
  return rows.map(skillGroupFromRow)
}

export { ensureTable as ensureSkillGroupTable }

export function assertSkillGroupSnapshot(groups, replacement) {
  if (!Array.isArray(groups)) throw new Error('技能组快照必须是数组')
  const ids = new Set()
  const directory = replacement && buildSkillDirectory(replacement.skills, [])
  const agents = replacement && new Map(replacement.agents.map(agent => [agent.id, agent]))
  for (const group of groups) {
    const id = group?.id
    if (typeof id !== 'string' || !id || id.trim() !== id || ids.has(id)) throw new Error('技能组编号无效或重复')
    ids.add(id)
    if (!String(group.name ?? '').trim()) throw new Error('技能组名称为必填项')
    const agentId = String(group.agentId ?? '').trim()
    if (agents && agentId && !agents.has(agentId)) throw new Error('技能组所属角色不存在 ' + agentId)
    const issue = presetGroupIssue(group, directory ? key => directory.available.get(key) : null, agentId, agents?.get(agentId)?.element)
    if (issue) throw new Error(issue)
  }
}

async function writeGroup(connection, doc, snapshot) {
  const suppliedId = String(doc.id ?? '').trim()
  const id = suppliedId || 'sg-' + randomUUID()
  const agentId = String(doc.agentId ?? '').trim()
  const name = String(doc.name ?? '').trim()
  const note = String(doc.note ?? '').trim()
  if (!name) throw new Error('技能组名称为必填项')
  const members = Array.isArray(doc.members) ? doc.members : []
  const ids = new Set(members.map(item => item?.skillId).filter(id => typeof id === 'string'))
  const definitions = await readPresetSkills(connection, ids, { lock: true })
  const { available } = buildSkillDirectory(definitions, [])
  const [agents] = agentId ? await connection.query('SELECT element FROM `character` WHERE id = ?', [agentId]) : [[]]
  const issue = presetGroupIssue({ ...doc, agentId }, id => available.get(id), agentId, agents[0]?.element)
  if (issue) throw new Error(issue)
  if (agentId && !agents.length) throw new Error('技能组所属角色不存在')
  const fields = [agentId, name, note || null, JSON.stringify(doc.members), id]
  const [existing] = suppliedId ? await connection.query(
    'SELECT id FROM calculator_skill_groups WHERE id = ? FOR UPDATE', [id],
  ) : [[]]
  if (existing.length) {
    await connection.query(
      'UPDATE calculator_skill_groups SET agent_id = ?, name = ?, note = ?, members = ? WHERE id = ?', fields,
    )
  } else {
    if (suppliedId && !snapshot) throw new Error('技能组已删除，请重新加载')
    await connection.query(
      'INSERT INTO calculator_skill_groups (agent_id, name, note, members, id) VALUES (?, ?, ?, ?, ?)', fields,
    )
  }
  if (snapshot) return { created: !existing.length }
  const [saved] = await connection.query(`SELECT * FROM ${TABLE} WHERE id = ? LIMIT 1`, [id])
  const result = skillGroupFromRow(saved[0])
  return { result, created: !existing.length }
}

export async function upsertSkillGroup(doc) {
  return withGroupTransaction(async connection => (await writeGroup(connection, doc, false)).result)
}

export async function importSkillGroupSnapshotBatch(groups, connection) {
  assertSkillGroupSnapshot(groups)
  const summary = { created: 0, updated: 0, skipped: 0, errors: [] }
  for (const group of groups) {
    const { created } = await writeGroup(connection, group, true)
    if (created) summary.created++
    else summary.updated++
  }
  return summary
}

export async function withGroupTransaction(write) {
  await ensureTable()
  const connection = await pool.getConnection()
  let discard = false
  try {
    await connection.beginTransaction()
    const result = await write(connection)
    await connection.commit()
    return result
  } catch (error) {
    try { await connection.rollback() }
    catch (rollbackError) {
      discard = true
      throw new AggregateError([error, rollbackError], '预设组保存失败，无法确认回滚')
    }
    throw error
  } finally {
    if (discard) connection.destroy()
    else connection.release()
  }
}

export async function deleteSkillGroup(id) {
  await ensureTable()
  const safeId = String(id ?? '').trim()
  if (!safeId) throw new Error('缺少技能组 ID')
  await pool.query(`DELETE FROM ${TABLE} WHERE id = ?`, [safeId])
  return { id: safeId }
}
