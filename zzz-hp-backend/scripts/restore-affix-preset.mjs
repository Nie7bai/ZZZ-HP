/**
 * 用 export-affix-preset.mjs 的 JSON 灌回官方预设（多方案）。
 *
 * 用法：
 *   node scripts/restore-affix-preset.mjs <backup.json> --dry
 *   node scripts/restore-affix-preset.mjs <backup.json>
 *
 * 支持两种来源格式：
 *   ① 独立导出文件：顶层 `{ kind, defaultScheme, schemes: [...] }`
 *   ② 主数据 JSON（zzz-hp-calculator-buffs.json）：`affixPresets.schemes`
 *
 * 语义：备份里的每一套方案整份替换写库；备份里没有的方案不删。
 * 迁移失败时先用备份灌回，再查。见方案 §5.1。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepareAffixPresetReplacement, replaceAffixPreset } from '../src/services/affixPresetService.js'
import pool from '../src/config/db.js'

function requireKey(value, label, maxLength = 64) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label}须为非空字符串`)
  }
  const key = value.trim()
  if ([...key].length > maxLength) throw new Error(`${label}超过 ${maxLength} 字符`)
  return key
}

// 主键可能使用不区分大小写或重音的排序规则，保守拒绝等价名字，避免后者覆盖前者。
const keyCollation = new Intl.Collator('und', { usage: 'search', sensitivity: 'base' })
function requireUnique(key, seen, label) {
  if (seen.some((earlier) => keyCollation.compare(key, earlier) === 0)) {
    throw new Error(`${label}重复：${key}`)
  }
  seen.push(key)
}

function validateNumber(value, label, { positive = false } = {}) {
  const allowedType = typeof value === 'number' || (typeof value === 'string' && value.trim())
  const number = allowedType ? Number(value) : NaN
  if (!Number.isFinite(number) || number < 0 || (positive && number === 0)) {
    throw new Error(`${label}须为${positive ? '正数' : '非负数'}`)
  }
}

export function prepareAffixPresetRestore(payload) {
  const schemes = payload?.affixPresets?.schemes ?? payload?.schemes
  if (!Array.isArray(schemes) || !schemes.length) {
    throw new Error('备份里没有可恢复的 schemes（顶层 schemes 或 affixPresets.schemes）')
  }

  const names = []
  return schemes.map((scheme, index) => {
    const label = `第 ${index + 1} 套方案`
    const name = requireKey(scheme?.name, `${label}名称`)
    requireUnique(name, names, '方案名称')
    for (const [field, keyField, description] of [
      ['entries', 'id', '条目'],
      ['groups', 'name', '分组'],
    ]) {
      if (!Array.isArray(scheme[field])) {
        throw new Error(`${label}「${name}」的 ${field} 须明确提供数组`)
      }
      const seen = []
      for (const [rowIndex, row] of scheme[field].entries()) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
          throw new Error(`${label}「${name}」第 ${rowIndex + 1} 个${description}不是对象`)
        }
        const key = requireKey(row[keyField], `${label}「${name}」第 ${rowIndex + 1} 个${description}的 ${keyField}`)
        requireUnique(key, seen, `${label}「${name}」的${description} ${keyField} `)
        const rowLabel = `${label}「${name}」的${description} ${key}`
        if (field === 'entries') {
          requireKey(row.label, `${rowLabel}名称`, 255)
          validateNumber(row.perRoll, `${rowLabel}每档数值`, { positive: true })
          if (row.rollCost != null) validateNumber(row.rollCost, `${rowLabel}每档占用`)
        }
        if (row.cap != null) validateNumber(row.cap, `${rowLabel}上限`)
      }
    }
    const { entries, groups, isDefault } = scheme
    try {
      prepareAffixPresetReplacement({ entries, groups })
    } catch (error) {
      throw new Error(`${label}「${name}」：${error.message}`, { cause: error })
    }
    return { scheme: name, entries, groups, isDefault }
  })
}

export async function runAffixPresetRestore(payload, { dryRun = false, replace = replaceAffixPreset, log = console.log } = {}) {
  const schemes = prepareAffixPresetRestore(payload)
  log(`方案 ${schemes.length} 套`)
  for (const { scheme, entries, groups, isDefault } of schemes) {
    log(`  ${isDefault ? '[默认] ' : '       '}${scheme} — 条目 ${entries.length} / 分组 ${groups.length}`)
  }
  if (dryRun) {
    log('\n--dry：未写库。')
    return
  }
  for (const { scheme, entries, groups } of schemes) {
    const after = await replace({ scheme, entries, groups })
    log(`已恢复「${after.scheme}」：${after.entries.length} 条 / ${after.groups.length} 组`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const fileArg = args.find((item) => !item.startsWith('--'))
  try {
    if (!fileArg) throw new Error('用法：node scripts/restore-affix-preset.mjs <backup.json> [--dry]')
    const sourceFile = path.resolve(fileArg)
    if (!fs.existsSync(sourceFile)) throw new Error(`找不到文件：${sourceFile}`)
    const payload = JSON.parse(fs.readFileSync(sourceFile, 'utf8'))
    console.log(`来源：${sourceFile}`)
    await runAffixPresetRestore(payload, { dryRun: args.includes('--dry') })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
