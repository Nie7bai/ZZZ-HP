/**
 * node scripts/migrate-skill-formulas.mjs --file old.json [--out new.json]
 * node scripts/migrate-skill-formulas.mjs --database zzz [--offline-write]
 * 切换前停写并备份。目标连接必须显式指定，不加载 .env。
 */
import fs from 'node:fs'
import { collectSchemeRefs, skillReferenceSourceConflicts } from '../src/shared/skillFlowArchive.js'
import { readSchemePresets } from '../src/services/schemePresets.js'
import { inspectSchemeDefinitions, presetDefinitionIssue } from '../src/shared/schemeValidation.js'
import mysql from 'mysql2/promise'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { createLegacyFlowFormulaCheck, migrateSkillCatalogue } from '../src/shared/skillFormulaMigration.js'

function convert(items, professions, location, report) {
  const result = migrateSkillCatalogue(items, professions)
  result.forEach((item, i) => report.push({ location, id: item.id, before: items[i].damageType, after: item.damageType }))
  return result
}

export function assertSafeUpgradeNumbers(value, location) {
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
    throw new Error(location + ' 存在非有限数值或超出安全整数范围的值，停止升级')
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) assertSafeUpgradeNumbers(child, location + '.' + key)
  }
}

export async function assertCanReplaceTable(db, table) {
  const [refs] = await db.query(
    `SELECT TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE (REFERENCED_TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = ?)
        OR (TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL)`,
    [table, table],
  )
  const [triggers] = await db.query('SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE = ?', [table])
  if (refs.length || triggers.length) throw new Error(table + ' 存在外键或触发器，停止切换')
  const [autoColumns] = await db.query(
    "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND EXTRA LIKE '%auto_increment%'",
    [table],
  )
  for (const column of autoColumns) {
    const [zeros] = await db.query('SELECT 1 FROM ?? WHERE ?? = 0 LIMIT 1', [table, column.name])
    if (zeros.length) throw new Error(table + '.' + column.name + ' 自增列中存在 0，复制时可能被重新编号，停止切换')
  }
}

export async function stageUpgradeTable(db, table) {
  await assertCanReplaceTable(db, table)
  // CREATE LIKE 不复制已删除行留下的序号。直接取 DDL 中的十进制串，避免缓存统计和 JS 数值舍入。
  const [[ddl]] = await db.query('SHOW CREATE TABLE ??', [table])
  const counter = ddl['Create Table'].match(/\) ENGINE=\w+.*?\bAUTO_INCREMENT=(\d+)\b/)?.[1]
  const next = table + '_t40_next'
  await db.query('CREATE TABLE ?? LIKE ??', [next, table])
  await db.query('INSERT INTO ?? SELECT * FROM ??', [next, table])
  if (counter) await db.query('ALTER TABLE ?? AUTO_INCREMENT=' + counter, [next])
  return next
}

export async function planSkillFormulas(db) {
  const report = []
  const [agents] = await db.query('SELECT id, profession FROM `character`')
  const professions = new Map(agents.map(a => [a.id, a.profession]))
  const [rows] = await db.query('SELECT id, agent_id agentId, damage_type damageType, clone_relation_mode cloneRelationMode, cloned_from_skill_id clonedFromSkillId FROM calculator_skills ORDER BY BINARY id')
  const skills = convert(rows, professions, 'calculator_skills', report)
  const [columns] = await db.query("SHOW COLUMNS FROM calculator_skills LIKE 'damage_type'")
  const [tables] = await db.query("SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema = DATABASE() AND TABLE_NAME = 'calculator_shared_scheme'")
  const updates = []
  if (tables.length) {
    // 早期表可能只有 dependencies，读取已存在的列并只回写变化的字段。
    const [shared] = await db.query('SELECT * FROM calculator_shared_scheme')
    const dependencies = shared.map(row => typeof row.dependencies === 'string' ? JSON.parse(row.dependencies) : row.dependencies)
    const payloads = shared.map(row => typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload)
    const presets = await readSchemePresets(db, dependencies, payloads, { historical: true })
    for (const [index, row] of shared.entries()) {
      const deps = dependencies[index]
      const payload = payloads[index]
      const label = 'calculator_shared_scheme/' + row.id
      const normalized = inspectSchemeDefinitions(deps, { allowUnnamedGroups: true })
      const issue = normalized.issue || normalized.skillConflict || presetDefinitionIssue(normalized, presets)
      if (issue) throw new Error(label + ' ' + issue)
      const skills = normalized.customSkills ?? []
      if (payload) {
        const refs = collectSchemeRefs([payload], { usedOnly: true })
        const [conflict] = skillReferenceSourceConflicts(refs, skills, presets.skills, { requireAvailable: true })
        if (conflict) throw new Error(label + ' ' + conflict.reason)
      }
      if (!deps) continue
      const next = convert(skills, professions, label, report)
      if (normalized.customSkills !== deps.customSkills || normalized.skillGroups !== deps.skillGroups ||
          next.some((item, i) => item !== skills[i])) {
        assertSafeUpgradeNumbers(deps, label + '.dependencies')
        assertSafeUpgradeNumbers(payload, label + '.payload')
        const converted = new Map(next.flatMap((skill, i) =>
          skills[i].damageType === 'direct' ? [[skill.id, skill.damageType]] : []))
        const check = createLegacyFlowFormulaCheck({
          customSkills: deps.customSkills, skillGroups: deps.skillGroups, converted, professions,
        })
        const checked = payload && check(payload, label)
        const fields = { dependencies: JSON.stringify({ ...deps, customSkills: normalized.customSkills && next, skillGroups: normalized.skillGroups }) }
        if (checked !== payload) fields.payload = JSON.stringify(checked)
        updates.push({ id: row.id, fields })
      }
    }
  }
  const changeSkills = columns[0].Default !== 'normal' || skills.some((s, i) => s.damageType !== rows[i].damageType)
  return { report, rows, skills, updates, changeSkills }
}

export async function writeSkillFormulas(db, target, { rows, skills }) {
  await db.query("ALTER TABLE ?? ALTER COLUMN damage_type SET DEFAULT 'normal'", [target])
  for (const [index, skill] of skills.entries()) {
    if (skill.damageType === rows[index].damageType) continue
    const [result] = await db.query('UPDATE ?? SET damage_type=?, updated_at=updated_at WHERE BINARY id=BINARY ? AND damage_type=?', [target, skill.damageType, skill.id, rows[index].damageType])
    if (result.affectedRows !== 1) throw new Error('迁移时数据发生变化：' + skill.id)
  }
  const [check] = await db.query('SELECT id,damage_type FROM ?? ORDER BY BINARY id', [target])
  if (check.length !== skills.length || check.some((x,i) => x.id !== skills[i].id || x.damage_type !== skills[i].damageType)) throw new Error('候选表核对失败')
}

export async function writeSharedFormulas(db, shared, { updates }) {
  for (const { fields, id } of updates) {
    const [result] = await db.query('UPDATE ?? SET ?, updated_at=updated_at WHERE id=?', [shared, fields, id])
    if (result.affectedRows !== 1) throw new Error('共用方案迁移失败：' + id)
  }
}

export function databaseOptions(name) {
  const { DB_HOST:host, DB_PORT:port, DB_NAME:database, DB_USER:user, DB_PASSWORD:password } = process.env
  if (!host || !(Number(port)>0) || !user || !password || !name || database !== name) throw new Error('必须指定完整目标连接且库名一致')
  return {host, port:Number(port), database, user, password}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    file: { type: 'string' }, out: { type: 'string' }, database: { type: 'string' },
    'offline-write': { type: 'boolean' },
  } })
  let report = []
  if (values.file && !values.database && !values['offline-write']) {
    const original = fs.readFileSync(values.file,'utf8')
    const input = JSON.parse(original.replace(/^\uFEFF/,''))
    assertSafeUpgradeNumbers(input, values.file)
    input.skills = convert(input.skills, new Map(input.agents.map(a => [a.id,a.profession])), values.file, report)
    if (values.out) fs.writeFileSync(values.out, JSON.stringify(input,null,2) + (original.endsWith('\n') ? '\n' : ''), {flag:'wx'})
  } else if (values.database && !values.file && !values.out) {
    const db = await mysql.createConnection(databaseOptions(values.database))
    try {
      const plan = await planSkillFormulas(db)
      report = plan.report
      if (values['offline-write'] && (plan.changeSkills || plan.updates.length)) {
        await writeSkillFormulas(db, await stageUpgradeTable(db, 'calculator_skills'), plan)
        let rename = 'RENAME TABLE calculator_skills TO calculator_skills_t40_before, calculator_skills_t40_next TO calculator_skills'
        if (plan.updates.length) {
          await writeSharedFormulas(db, await stageUpgradeTable(db, 'calculator_shared_scheme'), plan)
          rename += ', calculator_shared_scheme TO calculator_shared_scheme_t40_before, calculator_shared_scheme_t40_next TO calculator_shared_scheme'
        }
        await db.query(rename)
      }
    } finally { await db.end() }
  } else throw new Error('请明确选择 --file 或 --database')
  console.log(JSON.stringify(report,null,2))
}
