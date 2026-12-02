/**
 * 一次性迁移：`calculator_skills` 里仍是旧倍率格式的行。
 *
 * #141 之后读取招式库要求现行定义（multiplier_mode / multiplier_correction_percent /
 * is_polar_disorder 已写、无 base_mult_factor 等退役字段），只要有一行旧格式就整批拒绝，
 * 表现是「招式库有 N 条未切换的旧记录」。离线转换脚本只处理文件，这里补 DB 侧写回。
 *
 * 用法：
 *   node scripts/migrate-legacy-skill-rows.mjs --dry
 *   node scripts/migrate-legacy-skill-rows.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pool from '../src/config/db.js'
import { findIncompatibleSkillMultiplierFields } from '../src/shared/skillDefinition.js'
import { resolveSkillConversion } from './skill-multiplier-offline-conversion.mjs'

const dryRun = process.argv.includes('--dry')

export function readJsonColumn(value) {
  if (value == null) return null
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch {
    return null
  }
}

/** 物理行 → 离线转换脚本认识的招式文档 */
export function rowToConversionDocument(row) {
  const intrinsicMultipliers = readJsonColumn(row.intrinsic_multipliers)
  const damagePercentage = row.damage_percentage == null ? null : Number(row.damage_percentage)
  const damagePercentageGrowth =
    row.damage_percentage_growth == null ? null : Number(row.damage_percentage_growth)
  return {
    id: String(row.id),
    damageType: String(row.damage_type ?? 'direct'),
    skillTypes: readJsonColumn(row.skill_types) ?? [],
    baseMult: Number(row.base_mult ?? 0),
    ...(row.base_mult_factor != null ? { baseMultFactor: Number(row.base_mult_factor) } : {}),
    ...(intrinsicMultipliers ? { intrinsicMultipliers } : {}),
    ...(row.mult_source ? { multSource: row.mult_source } : {}),
    ...(row.radiance_talent_key ? { radianceTalentKey: row.radiance_talent_key } : {}),
    ...(Number.isFinite(damagePercentage) ? { damagePercentage } : {}),
    ...(Number.isFinite(damagePercentageGrowth) ? { damagePercentageGrowth } : {}),
    ...(row.multiplier_mode ? { multiplierMode: row.multiplier_mode } : {}),
    ...(row.multiplier_talent_level_key
      ? { multiplierTalentLevelKey: row.multiplier_talent_level_key }
      : {}),
    ...(row.multiplier_correction_percent != null
      ? { multiplierCorrectionPercent: Number(row.multiplier_correction_percent) }
      : {}),
    ...(row.is_polar_disorder != null ? { isPolarDisorder: Number(row.is_polar_disorder) === 1 } : {}),
  }
}

/** 是否属于读取侧会拒绝的旧行 */
export function isLegacySkillRow(row, doc = rowToConversionDocument(row)) {
  if (row.multiplier_mode == null) return true
  if (row.multiplier_correction_percent == null) return true
  if (row.is_polar_disorder == null) return true
  const retirement = {}
  if (row.base_mult_factor != null && Number(row.base_mult_factor) !== 100) {
    retirement.baseMultFactor = row.base_mult_factor
  }
  if (doc.intrinsicMultipliers) retirement.intrinsicMultipliers = doc.intrinsicMultipliers
  return findIncompatibleSkillMultiplierFields(retirement).length > 0
}

async function main() {
  const [rows] = await pool.query('SELECT * FROM `calculator_skills`')
  const updates = []
  const blocked = []
  for (const row of rows) {
    const doc = rowToConversionDocument(row)
    if (!isLegacySkillRow(row, doc)) continue
    const result = resolveSkillConversion(doc)
    if (result.status !== 'accepted') {
      blocked.push({
        id: row.id,
        reasons: result.reasons?.map((r) => `${r.field}: ${r.reason}`).join('；') ?? '未知原因',
      })
      continue
    }
    const skill = result.skill
    updates.push({
      id: row.id,
      patch: {
        base_mult: skill.baseMult ?? 0,
        multiplier_mode: skill.multiplierMode,
        multiplier_talent_level_key: skill.multiplierTalentLevelKey ?? null,
        multiplier_correction_percent: skill.multiplierCorrectionPercent,
        is_polar_disorder: skill.isPolarDisorder ? 1 : 0,
        intrinsic_multipliers: skill.intrinsicMultipliers
          ? JSON.stringify(skill.intrinsicMultipliers)
          : null,
        damage_percentage: skill.damagePercentage ?? null,
        damage_percentage_growth: skill.damagePercentageGrowth ?? null,
        base_mult_factor: 100,
      },
    })
  }

  console.log(`招式共 ${rows.length} 行，旧格式 ${updates.length + blocked.length} 行`)
  console.log(`可迁移 ${updates.length} 行，无法折算 ${blocked.length} 行`)
  for (const item of blocked.slice(0, 10)) console.log(`  ✗ ${item.id} :: ${item.reasons}`)

  if (dryRun) {
    console.log('dry-run：未写库')
    await pool.end()
    return
  }
  if (!updates.length) {
    console.log('无需迁移')
    await pool.end()
    return
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const backupDir = path.resolve('scripts/data/backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const backupFile = path.join(backupDir, `calculator-skills.before-repair-${stamp}.json`)
  fs.writeFileSync(backupFile, JSON.stringify({ exportedAt: new Date().toISOString(), rows }, null, 2), 'utf8')
  console.log('已备份 →', backupFile)

  for (const item of updates) {
    const columns = Object.keys(item.patch)
    const sets = columns.map((column) => `\`${column}\` = ?`).join(', ')
    await pool.query(`UPDATE \`calculator_skills\` SET ${sets} WHERE \`id\` = ?`, [
      ...columns.map((column) => item.patch[column]),
      item.id,
    ])
  }
  console.log(`已更新 ${updates.length} 行`)
  await pool.end()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
