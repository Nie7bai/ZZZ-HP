/**
 * node scripts/migrate-skill-formulas.mjs --file old.json [--out new.json]
 * node scripts/migrate-skill-formulas.mjs --database zzz [--offline-write]
 * 切换前停写并备份。目标连接必须显式指定，不加载 .env。
 */
import fs from 'node:fs'
import mysql from 'mysql2/promise'
import { parseArgs } from 'node:util'
import { migrateSkillCatalogue } from '../src/shared/skillFormulaMigration.js'

const { values } = parseArgs({ options: {
  file: { type: 'string' }, out: { type: 'string' }, database: { type: 'string' },
  'offline-write': { type: 'boolean' },
} })
const report = []
function convert(items, professions, location) {
  const result = migrateSkillCatalogue(items, professions)
  result.forEach((item, i) => report.push({ location, id: item.id, before: items[i].damageType, after: item.damageType }))
  return result
}

async function stage(db, table) {
  const [refs] = await db.query('SELECT TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND (REFERENCED_TABLE_NAME = ? OR (TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL))', [table, table])
  const [triggers] = await db.query('SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE = ?', [table])
  if (refs.length || triggers.length) throw new Error(table + ' 存在外键或触发器，停止切换')
  const next = table + '_t40_next'
  await db.query('CREATE TABLE ?? LIKE ??', [next, table])
  await db.query('INSERT INTO ?? SELECT * FROM ??', [next, table])
  return next
}

async function migrateDatabase(db) {
  const [agents] = await db.query('SELECT id, profession FROM `character`')
  const professions = new Map(agents.map(a => [a.id, a.profession]))
  const [rows] = await db.query('SELECT id, agent_id agentId, damage_type damageType, clone_relation_mode cloneRelationMode, cloned_from_skill_id clonedFromSkillId FROM calculator_skills ORDER BY BINARY id')
  const skills = convert(rows, professions, 'calculator_skills')
  const [columns] = await db.query("SHOW COLUMNS FROM calculator_skills LIKE 'damage_type'")
  const [tables] = await db.query("SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema = DATABASE() AND TABLE_NAME = 'calculator_shared_scheme'")
  const updates = []
  if (tables.length) {
    const [shared] = await db.query('SELECT id, dependencies FROM calculator_shared_scheme')
    for (const row of shared) {
      const deps = typeof row.dependencies === 'string' ? JSON.parse(row.dependencies) : row.dependencies
      if (!deps?.customSkills) continue
      const next = convert(deps.customSkills, professions, 'calculator_shared_scheme/' + row.id)
      if (next.some((item, i) => item !== deps.customSkills[i])) updates.push([JSON.stringify({ ...deps, customSkills: next }), row.id])
    }
  }
  if (!values['offline-write'] || (columns[0].Default === 'normal' && report.every(x => x.before === x.after))) return
  const target = await stage(db, 'calculator_skills')
  await db.query("ALTER TABLE ?? ALTER COLUMN damage_type SET DEFAULT 'normal'", [target])
  for (const [index, skill] of skills.entries()) {
    if (skill.damageType === rows[index].damageType) continue
    const [result] = await db.query('UPDATE ?? SET damage_type=?, updated_at=updated_at WHERE BINARY id=BINARY ? AND damage_type=?', [target, skill.damageType, skill.id, rows[index].damageType])
    if (result.affectedRows !== 1) throw new Error('迁移时数据发生变化：' + skill.id)
  }
  const [check] = await db.query('SELECT id,damage_type FROM ?? ORDER BY BINARY id', [target])
  if (check.length !== skills.length || check.some((x,i) => x.id !== skills[i].id || x.damage_type !== skills[i].damageType)) throw new Error('候选表核对失败')
  let rename = 'RENAME TABLE calculator_skills TO calculator_skills_t40_before, calculator_skills_t40_next TO calculator_skills'
  if (updates.length) {
    const shared = await stage(db, 'calculator_shared_scheme')
    for (const [deps, id] of updates) {
      const [result] = await db.query('UPDATE ?? SET dependencies=?, updated_at=updated_at WHERE id=?', [shared, deps, id])
      if (result.affectedRows !== 1) throw new Error('共用方案迁移失败：' + id)
    }
    rename += ', calculator_shared_scheme TO calculator_shared_scheme_t40_before, calculator_shared_scheme_t40_next TO calculator_shared_scheme'
  }
  await db.query(rename)
}

if (values.file && !values.database && !values['offline-write']) {
  const original = fs.readFileSync(values.file,'utf8')
  const input = JSON.parse(original.replace(/^\uFEFF/,''))
  input.skills = convert(input.skills, new Map(input.agents.map(a => [a.id,a.profession])), values.file)
  if (values.out) fs.writeFileSync(values.out, JSON.stringify(input,null,2) + (original.endsWith('\n') ? '\n' : ''), {flag:'wx'})
} else if (values.database && !values.file && !values.out) {
  const { DB_HOST:host, DB_PORT:port, DB_NAME:database, DB_USER:user, DB_PASSWORD:password } = process.env
  if (!host || !(Number(port)>0) || !user || !password || database !== values.database) throw new Error('必须指定完整目标连接且库名一致')
  const db = await mysql.createConnection({host, port:Number(port), database, user, password})
  try { await migrateDatabase(db) } finally { await db.end() }
} else throw new Error('请明确选择 --file 或 --database')
console.log(JSON.stringify(report,null,2))
