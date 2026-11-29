/**
 * 从 JSON 导入危局场地 Buff 多套 + 期数绑定
 * 源文件：scripts/data/field-buff-sets.json
 *
 * Usage:
 *   node scripts/import-field-buff-sets.mjs
 *   node scripts/import-field-buff-sets.mjs --file path/to/field-buff-sets.json
 *   node scripts/import-field-buff-sets.mjs --bindings-only --dry-run
 *
 * 匹配规则：
 *   - boss_info：按 boss_name
 *   - boss 绑定：按 version + phase + boss_name
 */
import dotenv from 'dotenv'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import pool from '../src/config/db.js'
import { prepareCurrentSkillTargetDocument } from '../src/utils/calculatorSkillConditionValidation.js'
import { ensureEnvironmentBuffSchema } from '../src/utils/environmentBuffSchema.js'

dotenv.config()

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function readArg(name) {
  const index = process.argv.indexOf(name)
  if (index === -1) return null
  return process.argv[index + 1] ?? null
}

const filePath =
  readArg('--file') || path.join(__dirname, 'data', 'field-buff-sets.json')

function asJsonColumn(value) {
  return value == null ? null : JSON.stringify(value)
}

if (!fs.existsSync(filePath)) {
  console.error(`文件不存在: ${filePath}`)
  process.exit(1)
}

const raw = prepareCurrentSkillTargetDocument(JSON.parse(fs.readFileSync(filePath, 'utf8')), '场地 Buff 快照')
if (!Array.isArray(raw?.bossInfo) && !Array.isArray(raw?.bossBindings)) {
  throw new Error('场地 Buff 快照缺少 bossInfo 或 bossBindings 数组')
}
const bindingsOnly = process.argv.includes('--bindings-only')
const bossInfo = bindingsOnly || !Array.isArray(raw.bossInfo) ? [] : raw.bossInfo
const bossBindings = Array.isArray(raw.bossBindings) ? raw.bossBindings : []
const infoRows = bossInfo.filter((item) => String(item?.bossName ?? '').trim())
const bindingRows = bossBindings.flatMap((item) => {
  const bossName = String(item?.bossName ?? '').trim()
  const version = String(item?.version ?? '').trim()
  const phase = String(item?.phase ?? '').trim()
  const setId = String(item?.fieldBuffSetId ?? '').trim()
  return bossName && version && phase && setId ? [[setId, bossName, version, phase]] : []
})

async function writeFieldBuffSets() {
  if (infoRows.length) await ensureEnvironmentBuffSchema()
  const conn = await pool.getConnection()
  let infoUpdated = 0
  let bindUpdated = 0
  try {
    await conn.beginTransaction()
    for (const item of infoRows) {
      const bossName = String(item.bossName).trim()
      const sets = item.fieldBuffSets ?? item.field_buff_sets ?? []
      const [result] = await conn.execute(
        `UPDATE boss_info
         SET field_buff_sets = ?, field_buff_name = ?, field_buff_text = ?,
             field_buff_image = ?, field_buff_effect_blocks = ?
         WHERE boss_name = ?`,
        [
          asJsonColumn(sets),
          item.fieldBuffName ?? null,
          item.fieldBuffText ?? null,
          item.fieldBuffImage ?? null,
          asJsonColumn(item.fieldBuffEffectBlocks ?? item.field_buff_effect_blocks),
          bossName,
        ],
      )
      if (result.affectedRows > 0) infoUpdated += 1
      else console.warn('[skip] boss_info 无此怪物: ' + bossName)
    }
    for (const params of bindingRows) {
      const [result] = await conn.execute(
        `UPDATE boss
         SET field_buff_set_id = ?
         WHERE boss_name = ? AND version = ? AND phase = ?`,
        params,
      )
      if (result.affectedRows > 0) bindUpdated += 1
      else console.warn('[skip] boss 无匹配行: ' + params.slice(1).join(' / '))
    }
    await conn.commit()
  } catch (error) {
    await conn.rollback()
    throw error
  } finally {
    conn.release()
  }
  console.log(
    `导入完成: bossInfo 更新 ${infoUpdated}/${infoRows.length}, 绑定更新 ${bindUpdated}/${bindingRows.length}`,
  )
}

if (process.argv.includes('--dry-run')) {
  console.log(JSON.stringify({
    dryRun: true,
    bindingsOnly,
    bossInfo: infoRows.length,
    bossBindings: bindingRows.length,
  }))
} else {
  try {
    await writeFieldBuffSets()
  } finally {
    await pool.end()
  }
}
