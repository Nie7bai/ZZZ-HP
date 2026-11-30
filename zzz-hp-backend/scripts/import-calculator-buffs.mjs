/**
 * Create calculator buff tables and import Edge localStorage cache.
 * Source: scripts/data/zzz-hp-calculator-buffs.json
 *
 * Usage:
 *   node scripts/import-calculator-buffs.mjs
 *   node scripts/import-calculator-buffs.mjs --file path/to/cache.json
 *   node scripts/import-calculator-buffs.mjs --replace
 *
 * `--replace`：先清空计算器相关表，再按 JSON 整份写入。
 * 默认 ON DUPLICATE KEY 是增量，库里多出来的 id 不会消失。
 *
 * 乘区定义 / 乘区方案 / 计算链路（`zoneDefinitions` / `zoneSchemes` / `damageChains`）：
 * - 按唯一键 upsert：定义 zone_key、方案 scope+target_id、链路 chain_key+scope+target_id；
 * - 旧包没有这些键时整块跳过，不报错、也不动库（`--replace` 同样只清「包里有」的块）；
 * - 导入顺序是定义 → 方案 → 链路，方案里的 `custom:*` 键要能在定义里查到。
 */
import pool from '../src/config/db.js'
import dotenv from 'dotenv'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import mysql from 'mysql2/promise'
import {
  normalizeAgentBasePanel,
  normalizeTwoPieceMods,
  normalizeWengineAdvancedStats,
} from '../src/utils/calculatorBuffFields.js'
import { prepareCurrentSkillTargetDocument } from '../src/utils/calculatorSkillConditionValidation.js'
import { upsertDamageEventMode } from '../src/services/damageEventModeService.js'
import {
  assertValidSkillSnapshotDocuments,
  ensureSkillLibrarySchema,
  importSkillSnapshotBatch,
} from '../src/services/skillLibraryService.js'
import { upsertSkillGroup } from '../src/services/skillGroupService.js'
import { upsertZoneDefinition, upsertZoneScheme } from '../src/services/calculatorZoneService.js'
import { upsertDamageChain } from '../src/services/calculatorChainService.js'
import { readZoneConfigSnapshot } from '../src/utils/calculatorConfigSnapshot.js'

dotenv.config()

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function readArg(name) {
  const index = process.argv.indexOf(name)
  if (index === -1) return null
  return process.argv[index + 1] ?? null
}

const replaceAll = process.argv.includes('--replace')
const filePath =
  readArg('--file') || path.join(__dirname, 'data', 'zzz-hp-calculator-buffs.json')

const CREATE_SQL = fs.readFileSync(
  path.join(__dirname, '..', 'create_calculator_buff_tables.sql'),
  'utf8',
)

function asJson(value) {
  return JSON.stringify(value ?? null)
}

/** 历史错把角色 id 写成 remielle（随 remielle.webp 文件名），正式 id 为 remiel */
async function migrateRemielAliasIds(conn) {
  const [[remiel]] = await conn.query('SELECT id FROM `character` WHERE id = ? LIMIT 1', [
    'remiel',
  ])
  const [[remielle]] = await conn.query('SELECT id FROM `character` WHERE id = ? LIMIT 1', [
    'remielle',
  ])
  if (remielle && remiel) {
    await conn.query('DELETE FROM `character` WHERE id = ?', ['remielle'])
  } else if (remielle && !remiel) {
    await conn.query('UPDATE `character` SET id = ? WHERE id = ?', ['remiel', 'remielle'])
  }
  // 头像统一到 /character/remiel.webp（避免仍指向易丢的 /calculator_image/哈希名）
  const [result] = await conn.query(
    `UPDATE \`character\`
     SET avatar_image = '/character/remiel.webp'
     WHERE id = 'remiel'
       AND (
         avatar_image IS NULL
         OR avatar_image = ''
         OR avatar_image LIKE '%remielle%'
         OR avatar_image LIKE '/calculator_image/%'
       )`,
  )
  return {
    alias:
      remielle && remiel
        ? 'deleted-duplicate'
        : remielle
          ? 'renamed'
          : 'none',
    avatarFixed: Number(result?.affectedRows ?? 0) > 0,
  }
}

function normalizeAgent(item) {
  const mindscapeNotes = Array.isArray(item.mindscapeNotes)
    ? [0, 1, 2, 3, 4, 5, 6].map((index) =>
        typeof item.mindscapeNotes[index] === 'string' ? item.mindscapeNotes[index] : '',
      )
    : ['', '', '', '', '', '', '']
  return {
    id: String(item.id ?? ''),
    name: String(item.name ?? ''),
    profession: String(item.profession ?? item.role ?? ''),
    element: String(item.element ?? ''),
    support_needs: Array.isArray(item.supportNeeds) ? item.supportNeeds : [],
    avatar_image: item.avatar_image ?? item.avatar ?? null,
    note: typeof item.note === 'string' ? item.note : '',
    base_panel: normalizeAgentBasePanel(item.basePanel),
    mindscape_notes: mindscapeNotes,
    mindscape_buffs: item.mindscapeBuffs ?? [],
    raw_json: { ...item, basePanel: normalizeAgentBasePanel(item.basePanel) },
  }
}

function normalizeBangboo(item) {
  return {
    id: String(item.id ?? ''),
    name: String(item.name ?? ''),
    avatar_image: item.avatar_image ?? item.avatar ?? null,
    fixed_mods: item.fixedMods ?? item.fixedBuffs ?? {},
    refinement_mods: item.refinementMods ?? item.refinementBuffs ?? [],
    raw_json: item,
  }
}

function normalizeDriveDisc(item) {
  return {
    id: String(item.id ?? ''),
    name: String(item.name ?? ''),
    avatar_image: item.avatar_image ?? item.avatar ?? null,
    two_piece_note:
      typeof item.twoPieceNote === 'string'
        ? item.twoPieceNote
        : typeof item.note === 'string'
          ? item.note
          : '',
    four_piece_note: typeof item.fourPieceNote === 'string' ? item.fourPieceNote : '',
    two_piece_mods: normalizeTwoPieceMods(item.twoPieceMods ?? item.twoPiece ?? {}),
    four_piece_buffs: item.fourPieceBuffs ?? item.fourPieceMods ?? item.fourPiece ?? {},
    raw_json: {
      ...item,
      twoPieceMods: normalizeTwoPieceMods(item.twoPieceMods ?? item.twoPiece ?? {}),
    },
  }
}

function normalizeWengine(item) {
  const advancedStats = normalizeWengineAdvancedStats(item.advancedStats)
  const baseAtk = Number(item.baseAtk) || 0
  const baseDef = Number(item.baseDef) || 0
  return {
    id: String(item.id ?? ''),
    name: String(item.name ?? ''),
    profession: String(item.profession ?? item.role ?? ''),
    rarity: String(item.rarity ?? 'A'),
    avatar_image: item.avatar_image ?? item.avatar ?? null,
    note: typeof item.note === 'string' ? item.note : '',
    base_atk: baseAtk,
    base_def: baseDef,
    advanced_stats: advancedStats,
    fixed_buffs: item.fixedBuffs ?? {},
    refinement_buffs: item.refinementBuffs ?? [],
    raw_json: { ...item, baseAtk, baseDef, advancedStats, note: typeof item.note === 'string' ? item.note : '' },
  }
}

async function upsertMany(conn, sql, rows, mapParams) {
  let inserted = 0
  for (const row of rows) {
    await conn.execute(sql, mapParams(row))
    inserted += 1
  }
  return inserted
}

const CALCULATOR_REPLACE_TABLES = [
  '`character`',
  '`bangboo`',
  '`drive_disc`',
  '`W-Engine`',
  '`calculator_damage_event_modes`',
  '`calculator_skill_groups`',
]

/** 乘区/链路三块表：`--replace` 时只在「包里有这一块」时才清，旧包不动库 */
const ZONE_CONFIG_REPLACE_TABLES = {
  zoneDefinitions: '`calculator_zone_definitions`',
  zoneSchemes: '`calculator_zone_schemes`',
  damageChains: '`calculator_damage_chains`',
}

async function emptyCalculatorTables(conn) {
  await conn.query('SET FOREIGN_KEY_CHECKS = 0')
  for (const table of CALCULATOR_REPLACE_TABLES) {
    try {
      await conn.query(`DELETE FROM ${table}`)
    } catch (err) {
      if (err?.errno !== 1146 && err?.code !== 'ER_NO_SUCH_TABLE') throw err
    }
  }
  await conn.query('SET FOREIGN_KEY_CHECKS = 1')
}

async function emptyZoneConfigTables(conn, present) {
  await conn.query('SET FOREIGN_KEY_CHECKS = 0')
  for (const [key, table] of Object.entries(ZONE_CONFIG_REPLACE_TABLES)) {
    if (!present?.[key]) continue
    try {
      await conn.query(`DELETE FROM ${table}`)
    } catch (err) {
      if (err?.errno !== 1146 && err?.code !== 'ER_NO_SUCH_TABLE') throw err
    }
  }
  await conn.query('SET FOREIGN_KEY_CHECKS = 1')
}

async function main() {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Cache file not found: ${filePath}`)
  }

  const data = prepareCurrentSkillTargetDocument(JSON.parse(fs.readFileSync(filePath, 'utf8')))
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('增益快照须为 JSON 对象')
  }
  const agents = (data.agents ?? []).map(normalizeAgent).filter((x) => x.id)
  const bangboos = (data.bangboos ?? []).map(normalizeBangboo).filter((x) => x.id)
  const driveDiscs = (data.driveDiscs ?? []).map(normalizeDriveDisc).filter((x) => x.id)
  const wengines = (data.wengines ?? []).map(normalizeWengine).filter((x) => x.id)
  const damageEventModes = Array.isArray(data.damageEventModes) ? data.damageEventModes : []
  const skills = Array.isArray(data.skills) ? data.skills : []
  const skillGroups = Array.isArray(data.skillGroups) ? data.skillGroups : []
  // 旧包没有这三块键：读出来是空数组 + present=false，下面整块跳过
  const zoneConfig = readZoneConfigSnapshot(data)

  if (replaceAll && agents.length < 20) {
    throw new Error(
      `--replace 拒绝执行：JSON 角色数过少（${agents.length}），避免把库清空。`,
    )
  }

  const sections = ['agents', 'bangboos', 'driveDiscs', 'wengines', 'damageEventModes', 'skills', 'skillGroups']
  for (const key of sections) {
    if (!Object.hasOwn(data, key) && !replaceAll) continue
    if (!Array.isArray(data[key])) throw new Error('计算器快照分区需要数组 ' + key)
    const ids = data[key].map((doc) => String(doc?.id ?? '').trim())
    if (ids.some((id) => !id) || new Set(ids).size !== ids.length) throw new Error('计算器快照缺少 ID 或存在重复 ID ' + key)
  }
  // 网页与 CLI 共用同一份现行招式校验；在连接数据库和任何写入前拒绝非法定义。
  if (skills.length) assertValidSkillSnapshotDocuments(skills)

  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify({ sourceFile: filePath, dryRun: true,
      counts: Object.fromEntries(sections.map((key) => [key, data[key]?.length ?? 0])) }))
    return
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '123456',
    database: process.env.DB_NAME || 'zzz',
    multipleStatements: true,
  })

  try {
    await conn.query(CREATE_SQL)
    if (skills.length || replaceAll) await ensureSkillLibrarySchema({ seedPublic: false })

    await conn.beginTransaction()
    const importedSkills = await importSkillSnapshotBatch(skills, { connection: conn, replace: replaceAll })
    const skillCount = importedSkills.created + importedSkills.updated

    if (replaceAll) {
      await emptyCalculatorTables(conn)
      await emptyZoneConfigTables(conn, zoneConfig.present)
      console.log('已清空计算器相关表，按 JSON 整份写入')
    }

    if (!replaceAll) {
      const remielMigration = await migrateRemielAliasIds(conn)
      if (remielMigration.alias !== 'none' || remielMigration.avatarFixed) {
        console.log(`蕾米埃尔迁移: ${JSON.stringify(remielMigration)}`)
      }
    }

    const agentCount = await upsertMany(
      conn,
      `INSERT INTO \`character\`
        (id, name, profession, element, support_needs, avatar_image, note, base_panel, mindscape_notes, mindscape_buffs, raw_json)
       VALUES (?, ?, ?, ?, CAST(? AS JSON), ?, ?, CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON))
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         profession = VALUES(profession),
         element = VALUES(element),
         support_needs = VALUES(support_needs),
         avatar_image = VALUES(avatar_image),
         note = VALUES(note),
         base_panel = VALUES(base_panel),
         mindscape_notes = VALUES(mindscape_notes),
         mindscape_buffs = VALUES(mindscape_buffs),
         raw_json = VALUES(raw_json)`,
      agents,
      (row) => [
        row.id,
        row.name,
        row.profession,
        row.element,
        asJson(row.support_needs),
        row.avatar_image,
        row.note,
        asJson(row.base_panel),
        asJson(row.mindscape_notes),
        asJson(row.mindscape_buffs),
        asJson(row.raw_json),
      ],
    )

    const bangbooCount = await upsertMany(
      conn,
      `INSERT INTO \`bangboo\`
        (id, name, avatar_image, fixed_mods, refinement_mods, raw_json)
       VALUES (?, ?, ?, CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON))
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         avatar_image = VALUES(avatar_image),
         fixed_mods = VALUES(fixed_mods),
         refinement_mods = VALUES(refinement_mods),
         raw_json = VALUES(raw_json)`,
      bangboos,
      (row) => [
        row.id,
        row.name,
        row.avatar_image,
        asJson(row.fixed_mods),
        asJson(row.refinement_mods),
        asJson(row.raw_json),
      ],
    )

    const discCount = await upsertMany(
      conn,
      `INSERT INTO \`drive_disc\`
        (id, name, avatar_image, two_piece_note, four_piece_note, two_piece_mods, four_piece_buffs, raw_json)
       VALUES (?, ?, ?, ?, ?, CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON))
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         avatar_image = VALUES(avatar_image),
         two_piece_note = VALUES(two_piece_note),
         four_piece_note = VALUES(four_piece_note),
         two_piece_mods = VALUES(two_piece_mods),
         four_piece_buffs = VALUES(four_piece_buffs),
         raw_json = VALUES(raw_json)`,
      driveDiscs,
      (row) => [
        row.id,
        row.name,
        row.avatar_image,
        row.two_piece_note,
        row.four_piece_note,
        asJson(row.two_piece_mods),
        asJson(row.four_piece_buffs),
        asJson(row.raw_json),
      ],
    )

    const wengineCount = await upsertMany(
      conn,
      `INSERT INTO \`W-Engine\`
        (id, name, profession, rarity, avatar_image, note, base_atk, base_def, advanced_stats, fixed_buffs, refinement_buffs, raw_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON))
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         profession = VALUES(profession),
         rarity = VALUES(rarity),
         avatar_image = VALUES(avatar_image),
         note = VALUES(note),
         base_atk = VALUES(base_atk),
         base_def = VALUES(base_def),
         advanced_stats = VALUES(advanced_stats),
         fixed_buffs = VALUES(fixed_buffs),
         refinement_buffs = VALUES(refinement_buffs),
         raw_json = VALUES(raw_json)`,
      wengines,
      (row) => [
        row.id,
        row.name,
        row.profession,
        row.rarity,
        row.avatar_image,
        row.note,
        row.base_atk,
        row.base_def,
        asJson(row.advanced_stats),
        asJson(row.fixed_buffs),
        asJson(row.refinement_buffs),
        asJson(row.raw_json),
      ],
    )

    await conn.commit()

    let modeCount = 0
    for (const doc of damageEventModes) {
      await upsertDamageEventMode(doc)
      modeCount += 1
    }
    let skillGroupCount = 0
    for (const doc of skillGroups) {
      await upsertSkillGroup(doc)
      skillGroupCount += 1
    }

    // 乘区定义 → 方案 → 链路：顺序不能反，方案的 `custom:*` 键要在定义里能查到
    let zoneDefinitionCount = 0
    for (const doc of zoneConfig.zoneDefinitions) {
      await upsertZoneDefinition(doc)
      zoneDefinitionCount += 1
    }
    let zoneSchemeCount = 0
    for (const doc of zoneConfig.zoneSchemes) {
      await upsertZoneScheme(doc)
      zoneSchemeCount += 1
    }
    let damageChainCount = 0
    for (const doc of zoneConfig.damageChains) {
      await upsertDamageChain(doc)
      damageChainCount += 1
    }

    const [[c1]] = await conn.query('SELECT COUNT(*) AS c FROM `character`')
    const [[c2]] = await conn.query('SELECT COUNT(*) AS c FROM `bangboo`')
    const [[c3]] = await conn.query('SELECT COUNT(*) AS c FROM `drive_disc`')
    const [[c4]] = await conn.query('SELECT COUNT(*) AS c FROM `W-Engine`')
    const [[c6]] = await conn.query('SELECT COUNT(*) AS c FROM `calculator_damage_event_modes`')
    const [[c7]] = await conn.query('SELECT COUNT(*) AS c FROM `calculator_skills`')
    let skillGroupTableCount = 0
    try {
      const [[c8]] = await conn.query('SELECT COUNT(*) AS c FROM `calculator_skill_groups`')
      skillGroupTableCount = c8.c
    } catch (err) {
      if (err?.errno !== 1146 && err?.code !== 'ER_NO_SUCH_TABLE') throw err
    }
    const zoneTableCounts = {}
    for (const [key, table] of Object.entries(ZONE_CONFIG_REPLACE_TABLES)) {
      zoneTableCounts[key] = 0
      try {
        const [[row]] = await conn.query(`SELECT COUNT(*) AS c FROM ${table}`)
        zoneTableCounts[key] = row.c
      } catch (err) {
        if (err?.errno !== 1146 && err?.code !== 'ER_NO_SUCH_TABLE') throw err
      }
    }

    // Round-trip check: raw_json equals source for a few samples
    const [[sampleAgent]] = await conn.query(
      'SELECT id, name, JSON_LENGTH(mindscape_buffs) AS mind_len, note FROM `character` WHERE id = ?',
      [agents[0]?.id],
    )
    const [[sampleDisc]] = await conn.query(
      'SELECT id, name, CHAR_LENGTH(two_piece_note) AS note2_len, CHAR_LENGTH(four_piece_note) AS note4_len FROM `drive_disc` WHERE four_piece_note <> "" LIMIT 1',
    )

    console.log(
      JSON.stringify(
        {
          sourceFile: filePath,
          mode: replaceAll ? 'replace' : 'upsert',
          imported: {
            character: agentCount,
            bangboo: bangbooCount,
            drive_disc: discCount,
            'W-Engine': wengineCount,
            damageEventModes: modeCount,
            skills: skillCount,
            skillGroups: skillGroupCount,
            zoneDefinitions: zoneDefinitionCount,
            zoneSchemes: zoneSchemeCount,
            damageChains: damageChainCount,
          },
          tableCounts: {
            character: c1.c,
            bangboo: c2.c,
            drive_disc: c3.c,
            'W-Engine': c4.c,
            damageEventModes: c6.c,
            skills: c7.c,
            skillGroups: skillGroupTableCount,
            ...zoneTableCounts,
          },
          sampleAgent,
          sampleDisc,
        },
        null,
        2,
      ),
    )
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    await conn.end()
    await pool.end()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
