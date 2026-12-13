/**
 * 把 JSON 里的官方预设词条库灌进数据库（**覆盖式**，按方案整份替换）。
 *
 * 数据源：
 *   - 默认从 `zzz-hp-calculator-buffs.json` 的 `affixPresets` 键读取（与游戏主数据合并管理，单一真相源）；
 *   - 也可用 --file 指向任意独立预设 JSON（兼容旧 `affix-preset.seed.json` 单方案格式 `{entries, groups}`）。
 *
 * 口径（用户 2026-09-12 拍板）：官方预设的唯一来源＝数据库，用户侧只读。
 * 见 `dev-docs/affix-optimizer-impl-log.md` 步骤 33。
 *
 * ⚠️ 覆盖式：每套方案的现有条目与分组会被清掉换成这份。**id 一旦发布不可改名**
 *（前端用户本地的 enabledOverride / overrides / removedEntryIds 都按 id 索引）。
 * 故脚本在写入前会把现有内容备份到 scripts/data/backups/。
 */
import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'node:url'
import { prepareAffixPresetRestore } from './restore-affix-preset.mjs'
import pool from '../src/config/db.js'
import {
  DEFAULT_AFFIX_PRESET_SCHEME,
  listAffixSchemes,
  listAffixPreset,
  replaceAffixPreset,
} from '../src/services/affixPresetService.js'

export function prepareAffixPresetImport(payload) {
  const isObject = payload && typeof payload === 'object' && !Array.isArray(payload)
  if (!isObject) throw new Error('文件中找不到可导入的预设数据')

  const explicit = Object.hasOwn(payload, 'affixPresets') || Object.hasOwn(payload, 'schemes')
  // 旧平铺格式仍以字面方案名「默认」为目标，两份列表都必须有，避免漏字段清空旧数据。
  const prepared = prepareAffixPresetRestore(explicit ? payload : {
    schemes: [{ name: DEFAULT_AFFIX_PRESET_SCHEME, entries: payload.entries, groups: payload.groups }],
  })
  for (const { scheme, entries, groups } of prepared) {
    const groupNames = new Set(groups.map((item) => item.name.trim()))
    for (const entry of entries) {
      const group = String(entry.group ?? '').trim()
      if (group && !groupNames.has(group)) {
        throw new Error(`方案「${scheme}」的 ${entry.id}：分组「${group}」不在 groups 列表里`)
      }
    }
  }
  return prepared
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry')
  const fileArg = args.find((item) => !item.startsWith('--'))
  const sourceFile = fileArg
    ? path.resolve(fileArg)
    : path.resolve('scripts/data/zzz-hp-calculator-buffs.json')

  if (!fs.existsSync(sourceFile)) throw new Error(`找不到文件：${sourceFile}`)
  const payload = JSON.parse(fs.readFileSync(sourceFile, 'utf8'))
  const schemes = prepareAffixPresetImport(payload)
  for (const scheme of schemes) {
    const byGroup = new Map()
    for (const entry of scheme.entries) {
      const key = String(entry.group ?? '').trim() || '(未分组)'
      byGroup.set(key, (byGroup.get(key) ?? 0) + 1)
    }
    console.log(
      `\n方案「${scheme.scheme}」：待写入 ${scheme.entries.length} 条 / ${scheme.groups.length} 组`,
    )
    for (const [name, count] of byGroup) console.log(`  ${name}: ${count} 条`)
    console.log(`默认启用：${scheme.entries.filter((e) => e.enabledByDefault).length} 条`)
  }

  if (dryRun) {
    console.log('\n--dry：未写库。')
    return
  }

  // 写入前备份现有内容（按方案全量备份，覆盖式导入前的兜底）
  const backupDir = path.resolve('scripts/data/backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const existingSchemes = await listAffixSchemes()
  const backup = {
    exportedAt: new Date().toISOString(),
    schemes: [],
  }
  for (const meta of existingSchemes) {
    const full = await listAffixPreset(meta.name)
    backup.schemes.push({
      name: full.scheme,
      isDefault: meta.isDefault,
      sortOrder: meta.sortOrder,
      entries: full.entries,
      groups: full.groups,
    })
  }
  if (backup.schemes.length) {
    const backupFile = path.join(backupDir, `affix-preset.before-import-${stamp}.json`)
    fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2), 'utf8')
    console.log(`\n已备份现有内容 → ${backupFile}`)
  }

  for (const scheme of schemes) {
    const after = await replaceAffixPreset({
      scheme: scheme.scheme,
      entries: scheme.entries,
      groups: scheme.groups,
    })
    console.log(`方案「${scheme.scheme}」完成：库里现有 ${after.entries.length} 条 / ${after.groups.length} 组`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
