/**
 * 一次性数据迁移：#141 招式小类退役后，库内仍残留旧招式字段的记录。
 * 不迁移会直接让「导入 / 导出」500：词条 / 环境 Buff / 怪物图鉴 / 推演节点任一读即校验失败。
 *
 * 处理范围：buff / boss_info / deduction_node / calculator_shared_scheme
 * 规则（与快照口径一致）：
 *  - skillCategory + skillSubcategoryId（sub 均为 all-<category>-<hash>）→ skillTargets [{kind:'skillType', skillType}]
 *  - 旧 skillTargets [{category, subcategoryId}] → 新 [{kind:'skillType', skillType}]
 *  - 只有 subcategoryId 的（all-special-…）按前缀还原 category
 *  - 删除退役键：skillCategory / skillSubcategoryId / subcategoryId / buffAnchorId
 *
 * 用法：node scripts/migrate-legacy-skill-fields.mjs [--dry]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pool from '../src/config/db.js'

const dryRun = process.argv.includes('--dry')
const RETIRED = ['skillCategory', 'skillSubcategoryId', 'subcategoryId', 'buffAnchorId']

export const CATEGORY_MAP = Object.freeze({
  basic: 'basic',
  dodge: 'dodge',
  dash: 'dash',
  dodge_counter: 'dodgeCounter',
  dodgeCounter: 'dodgeCounter',
  assist: 'assist',
  special: 'special',
  special_basic: 'specialBasic',
  special_enhanced: 'specialEnhanced',
  chain: 'chain',
  ultimate: 'ultimate',
  follow_up: 'followUp',
  followUp: 'followUp',
  destruction: 'destruction',
})

const TARGET_TABLES = {
  // 计算器实体：角色影画 / 音擎精炼 / 驱动盘四件套 / 邦布改装
  character: ['mindscape_buffs', 'raw_json'],
  'W-Engine': ['fixed_buffs', 'refinement_buffs', 'raw_json'],
  drive_disc: ['two_piece_mods', 'four_piece_buffs', 'raw_json'],
  bangboo: ['fixed_mods', 'refinement_mods', 'raw_json'],
  // 词条预设与其它增益容器
  affix_preset_entry: ['raw_json', 'effect_json'],
  affix_preset_group: ['raw_json'],
  buff: ['effect_blocks'],
  boss_info: ['field_buff_sets', 'field_buff_effect_blocks'],
  deduction_node: ['buffs_json'],
  calculator_shared_scheme: ['payload', 'dependencies'],
  calculator_damage_event_modes: ['events_json'],
}

/** 各表主键列（affix_preset_group 用名字做主键） */
const PRIMARY_KEY = { affix_preset_group: 'name' }

/** all-special-xxxx / all-dodge-xxxx → 对应招式类型；非公共小类返回 null */
export function categoryFromSubcategory(sub) {
  const matched = /^all-([a-z_]+)-/.exec(String(sub ?? ''))
  if (!matched) return null
  return CATEGORY_MAP[matched[1]] ?? null
}

function normalizeCategory(value, subcategory) {
  return CATEGORY_MAP[value] ?? categoryFromSubcategory(subcategory) ?? null
}

/** 旧 skillTargets（{category, subcategoryId}）→ 现行 {kind:'skillType'|'skill'}，去重保序 */
export function toSkillTargets(value) {
  const list = Array.isArray(value) ? value : []
  const result = []
  const seen = new Set()
  const push = (target) => {
    const key = JSON.stringify(target)
    if (seen.has(key)) return
    seen.add(key)
    result.push(target)
  }
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.kind === 'skillType' || entry.kind === 'skill') {
      push(entry)
      continue
    }
    const skillType = normalizeCategory(entry.category, entry.subcategoryId)
    if (skillType) push({ kind: 'skillType', skillType })
  }
  return result
}

/**
 * 就地转换一棵 JSON 结构，返回被改动的对象个数。
 * 只处理对象节点，数组按元素递归；退役键一律删除。
 */
export function convertLegacySkillFields(root) {
  let changed = 0
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if ('skillTargets' in node) {
      const before = JSON.stringify(node.skillTargets)
      const next = toSkillTargets(node.skillTargets)
      if (before !== JSON.stringify(next)) {
        node.skillTargets = next
        changed += 1
      }
    }
    if (RETIRED.some((field) => field in node)) {
      const skillType =
        normalizeCategory(node.skillCategory, node.skillSubcategoryId) ??
        categoryFromSubcategory(node.subcategoryId)
      for (const field of RETIRED) delete node[field]
      if (skillType) {
        const list = Array.isArray(node.skillTargets) ? node.skillTargets : []
        if (!list.some((item) => item?.kind === 'skillType' && item.skillType === skillType)) {
          list.push({ kind: 'skillType', skillType })
        }
        node.skillTargets = list
      }
      changed += 1
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value)
    }
  }
  walk(root)
  return changed
}

function parseJson(value) {
  if (value == null) return null
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch {
    return null
  }
}

async function main() {
  const backup = { exportedAt: new Date().toISOString(), tables: {} }
  const updates = []

  for (const [table, columns] of Object.entries(TARGET_TABLES)) {
    const [rows] = await pool.query(`SELECT * FROM \`${table}\``)
    backup.tables[table] = rows
    let touched = 0
    for (const row of rows) {
      const patch = {}
      for (const column of columns) {
        const parsed = parseJson(row[column])
        if (parsed == null) continue
        const before = JSON.stringify(parsed)
        if (convertLegacySkillFields(parsed) === 0) continue
        if (JSON.stringify(parsed) === before) continue
        patch[column] = parsed
      }
      if (!Object.keys(patch).length) continue
      touched += 1
      updates.push({ table, id: row[PRIMARY_KEY[table] ?? 'id'], patch })
    }
    console.log(`${table}: ${rows.length} 行，待更新 ${touched} 行`)
  }

  if (dryRun) {
    console.log('dry-run：未写库')
    await pool.end()
    return
  }
  if (!updates.length) {
    console.log('无改动：库内已无旧招式字段')
    await pool.end()
    return
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const backupDir = path.resolve('scripts/data/backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const backupFile = path.join(backupDir, `legacy-skill-fields.before-repair-${stamp}.json`)
  fs.writeFileSync(backupFile, JSON.stringify(backup), 'utf8')
  console.log('已备份 →', backupFile)

  for (const item of updates) {
    const columns = Object.keys(item.patch)
    const sets = columns.map((column) => `\`${column}\` = ?`).join(', ')
    const values = columns.map((column) => JSON.stringify(item.patch[column]))
    const keyColumn = PRIMARY_KEY[item.table] ?? 'id'
    await pool.query(`UPDATE \`${item.table}\` SET ${sets} WHERE \`${keyColumn}\` = ?`, [...values, item.id])
  }
  console.log(`已更新 ${updates.length} 行`)
  await pool.end()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
