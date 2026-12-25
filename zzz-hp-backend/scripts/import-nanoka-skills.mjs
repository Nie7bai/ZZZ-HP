/**
 * 采集规则见 docs/guides/skill-parameters.md，与管理页共用 planAgentSkillImport。
 *
 * Usage:
 *   node scripts/import-nanoka-skills.mjs --agent claret
 *   node scripts/import-nanoka-skills.mjs --agent claret --write
 *   node scripts/import-nanoka-skills.mjs --all
 *   node scripts/import-nanoka-skills.mjs --all --write
 *   node scripts/import-nanoka-skills.mjs --all --level 12 --write
 *
 * 默认 dry-run；显式 --write 才写入 MySQL。
 * 回滚：用 scripts/data/backups/ 下备份跑 import-calculator-buffs.mjs。
 */
import dotenv from 'dotenv'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import pool from '../src/config/db.js'
import {
  fetchCharacterDetail,
  fetchCharacterIndex,
  findCharacterIndexEntry,
  resolveNanokaCharacterBuildTag,
} from '../src/services/nanoka/nanokaCharacterClient.js'
import { listSkills, writeReviewedNanokaSkill } from '../src/services/skillLibraryService.js'
import {
  computeBaseMultPercent,
  extractDamageSegments as extractDamageSegmentsFromMapper,
  planAgentSkillImport,
} from '../src/services/nanoka/nanokaSkillMapper.js'

dotenv.config()

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 可选硬编码覆盖（自动匹配失败或需钉死 nanokaId 时用） */
const AGENT_NANOKA_LOOKUP = {
  claret: { code: 'Claret', zh: '克拉蕾', nanokaId: '1611' },
}

function hasFlag(name) {
  return process.argv.includes(name)
}

function readArg(name) {
  const index = process.argv.indexOf(name)
  if (index === -1) return null
  return process.argv[index + 1] ?? null
}

export { computeBaseMultPercent }

/**
 * 从角色详情拆出倍率候选段（含异常类：异放 / 耀变 / 紊乱 / 乱流）。
 *
 * 口径与 `src/services/nanoka/nanokaSkillMapper.js` 的 `extractDamageSegments` 同源，
 * 这里只做转出，避免 CLI 与管理端两套解析各改一半。
 */
export function extractDamageSegments(detail, { level = 12 } = {}) {
  return extractDamageSegmentsFromMapper(detail, { level })
}

/** 去掉本库备注括号，便于对 nanoka 中文名 */
function stripAgentNameNoise(name) {
  return String(name ?? '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim()
}

function sameSkillTypes(a, b) {
  const left = [...(a ?? [])].map(String).sort()
  const right = [...(b ?? [])].map(String).sort()
  if (left.length !== right.length) return false
  return left.every((v, i) => v === right[i])
}

function sameOptionalNumber(a, b, eps = 1e-6) {
  const left = a == null || a === '' ? null : Number(a)
  const right = b == null || b === '' ? null : Number(b)
  if (left == null && right == null) return true
  if (left == null || right == null) return false
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false
  return Math.abs(left - right) < eps
}

async function loadAgentRows(agentIdFilter = null) {
  if (agentIdFilter) {
    const [rows] = await pool.query(
      'SELECT id, name, element, profession FROM `character` WHERE id = ? LIMIT 1',
      [agentIdFilter],
    )
    return rows
  }
  const [rows] = await pool.query('SELECT id, name, element, profession FROM `character` ORDER BY name ASC, id ASC')
  return rows
}

/**
 * @param {{ id: string, name: string }} agent
 * @param {Record<string, any>} index nanoka character.json
 */
function resolveNanokaId(agent, index) {
  const override = AGENT_NANOKA_LOOKUP[agent.id]
  if (override?.nanokaId) {
    return { nanokaId: String(override.nanokaId), via: 'hardcoded', meta: override }
  }
  const candidates = [
    override ? { code: override.code, zh: override.zh } : null,
    { zh: agent.name },
    { zh: stripAgentNameNoise(agent.name) },
    { code: agent.id },
  ].filter(Boolean)

  for (const c of candidates) {
    const hit = findCharacterIndexEntry(index, c)
    if (hit) return { nanokaId: hit.id, via: 'index', meta: hit }
  }
  return null
}

function buildCliReport(plan) {
  return {
    report: {
      create: plan.create.map((doc) => ({
        id: doc.id,
        name: doc.name,
        damageType: doc.damageType,
        baseMult: doc.baseMult,
        multiplierMode: doc.multiplierMode,
        multiplierTalentLevelKey: doc.multiplierTalentLevelKey,
        skillTypes: doc.skillTypes,
        element: doc.element,
      })),
      overwrite: plan.overwrite.map((item) => ({
        id: item.id,
        name: item.name,
        from: item.from,
        to: item.to,
        previousMultiplierMode: item.previousMultiplierMode,
        multiplierMode: item.doc?.multiplierMode,
        multiplierTalentLevelKey: item.doc?.multiplierTalentLevelKey,
        skillTypes: item.doc?.skillTypes,
        element: item.doc?.element,
        changed: item.changed,
      })),
      skipSame: plan.skipSame,
      existingManual: plan.existingManual,
      unmatchedLocal: plan.unmatchedLocal,
      unavailable: plan.unavailable,
      elementReviews: plan.elementReviews,
      pending: plan.pending,
    },
    planned: [
      ...plan.create.map((doc) => ({ action: 'create', doc })),
      ...plan.overwrite.map((item) => ({ action: 'overwrite', doc: item.doc, expect: item.expect })),
    ],
  }
}

/** 与服务端共用的纯计划；CLI 不提供人工确认，pending 只留在预检结果里，绝不写入。 */
export function planAgentImport({ agent, detail, existingSkills, level }) {
  return buildCliReport(planAgentSkillImport({ agent, detail, existingSkills, level }))
}

export { planAgentSkillImport, sameSkillTypes, sameOptionalNumber }

function printDetailReport(report, { verbose }) {
  for (const item of report.elementReviews) {
    console.log('  ? 元素待核对：' + item.name + ' · ' + item.reason + ' · 说明 ' + item.described.join('/') +
      ' · 索引 ' + (item.indexed.join('/') || '缺失') + (item.existing ? ' · 库值 ' + item.existing : ''))
  }
  for (const item of report.unavailable) console.log('  ! 无法采集，待核对：' + item.name + ' (' + item.reason + ')')
  const printRows = (title, rows, fmt) => {
    console.log(`\n=== ${title} (${rows.length}) ===`)
    const limit = verbose ? 40 : 8
    for (const row of rows.slice(0, limit)) console.log(fmt(row))
    if (rows.length > limit) console.log(`  … 另有 ${rows.length - limit} 条`)
  }

  printRows(
    '新建',
    report.create,
    (r) =>
      `  + ${r.name}  damageType=${r.damageType}  baseMult=${r.baseMult}  types=${(r.skillTypes || []).join('+')}  el=${r.element || '-'}  id=${r.id}`,
  )
  printRows(
    '覆盖',
    report.overwrite,
    (r) =>
      `  ~ ${r.name}  ${r.from} → ${r.to}  types=${(r.skillTypes || []).join('+')}  el=${r.element || '-'}  changed=${Object.entries(r.changed || {})
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(',') || 'none'}  id=${r.id}`,
  )
  printRows('跳过(同值)', report.skipSame, (r) => `  = ${r.name}  ${r.baseMult}`)
  printRows(
    '受保护招式',
    report.existingManual,
    (r) =>
      `  = ${r.name}  本库=${r.localBaseMult}  nanoka=${r.importedBaseMult}  id=${r.id}  ${r.reason}`,
  )
  printRows(
    '待人工确认(未写入)',
    report.pending,
    (r) =>
      `  ? ${r.name}  damageType=${r.damageType}  reason=${r.reason}  candidates=${(r.candidates || []).map((c) => c.id).join(',') || '-'}  id=${r.id}`,
  )
  printRows(
    '本库未匹配残留(不删)',
    report.unmatchedLocal,
    (r) => `  ! ${r.name}  baseMult=${r.baseMult}  id=${r.id}`,
  )
}

async function backupCalculatorBuffsJson() {
  const src = path.join(__dirname, 'data', 'zzz-hp-calculator-buffs.json')
  const backupDir = path.join(__dirname, 'data', 'backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const local = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const localStamp = `${local.getFullYear()}${pad(local.getMonth() + 1)}${pad(local.getDate())}-${pad(local.getHours())}${pad(local.getMinutes())}${pad(local.getSeconds())}`
  const dest = path.join(backupDir, `zzz-hp-calculator-buffs.${localStamp}.json`)
  fs.copyFileSync(src, dest)
  return dest
}

async function main() {
  const level = Number(readArg('--level') || 12)
  const doWrite = hasFlag('--write')
  const dryRun = !doWrite
  const allAgents = hasFlag('--all')
  const agentFilter = allAgents ? null : (readArg('--agent') || '').trim() || null
  const verbose = hasFlag('--verbose') || Boolean(agentFilter)

  if (!allAgents && !agentFilter) {
    console.error('请指定 --agent <id> 或 --all')
    process.exit(1)
  }

  console.log(
    `mode=${dryRun ? 'dry-run' : 'WRITE'} level=${level} scope=${allAgents ? 'ALL' : agentFilter}`,
  )

  const buildTag = await resolveNanokaCharacterBuildTag()
  console.log(`nanoka build=${buildTag}`)

  const index = await fetchCharacterIndex(buildTag)
  const agents = await loadAgentRows(agentFilter)
  if (!agents.length) {
    console.error(agentFilter ? `本库无角色：${agentFilter}` : '本库无角色')
    process.exit(1)
  }

  const existingSkills = await listSkills()

  if (doWrite && allAgents) {
    const backupPath = await backupCalculatorBuffsJson()
    console.log(`已备份种子 JSON → ${backupPath}`)
  }

  const totals = {
    agents: 0,
    unresolved: [],
    create: 0,
    overwrite: 0,
    skipSame: 0,
    unmatchedLocal: 0,
    pending: 0,
    segments: 0,
    written: 0,
  }
  const allPlanned = []

  for (const agent of agents) {
    const resolved = resolveNanokaId(agent, index)
    if (!resolved) {
      totals.unresolved.push({ id: agent.id, name: agent.name })
      console.log(`\n## ${agent.name} (${agent.id})  ✗ nanoka 未匹配`)
      continue
    }

    const detail = await fetchCharacterDetail(buildTag, resolved.nanokaId, 'zh')
    const segments = extractDamageSegments(detail, { level })
    const agentElement = String(agent.element ?? '').trim()
    const { report, planned } = planAgentImport({ agent, detail, existingSkills, level })

    totals.agents += 1
    totals.segments += segments.length
    totals.create += report.create.length
    totals.overwrite += report.overwrite.length
    totals.skipSame += report.skipSame.length
    totals.unmatchedLocal += report.unmatchedLocal.length
    totals.pending += report.pending.length
    if (!verbose && report.unavailable.length) console.log(agent.name + ' · 无法采集：' + report.unavailable.map(r => r.name).join('、'))
    allPlanned.push(...planned)

    const line = `## ${agent.name} (${agent.id})  nanoka=${resolved.nanokaId}/${detail?.code_name || '?'}  segs=${segments.length}  +${report.create.length} ~${report.overwrite.length} =${report.skipSame.length} !${report.unmatchedLocal.length} ?${report.pending.length}  el=${agentElement || '-'}`
    console.log(`\n${line}`)
    if (verbose) printDetailReport(report, { verbose: true })
    else if (report.elementReviews.length) console.log(agent.name + ' · 元素待核对：' + report.elementReviews.map(r => r.name).join('、'))
  }

  console.log('\n========== 汇总 ==========')
  console.log(
    `角色 ${totals.agents}/${agents.length} · 段 ${totals.segments} · 新建 ${totals.create} · 覆盖 ${totals.overwrite} · 跳过 ${totals.skipSame} · 残留 ${totals.unmatchedLocal} · 待确认 ${totals.pending}`,
  )
  if (totals.unresolved.length) {
    console.log('未匹配 nanoka：')
    for (const u of totals.unresolved) console.log(`  - ${u.name} (${u.id})`)
  }

  if (dryRun) {
    console.log('\n[dry-run] 未写入。加 --write 才落库。')
    return
  }

  for (const item of allPlanned) {
    await writeReviewedNanokaSkill(item)
    totals.written += 1
  }
  console.log(
    `\n已写入 ${totals.written} 条（新建 ${totals.create} · 覆盖 ${totals.overwrite}）`,
  )
}

const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('import-nanoka-skills.mjs')

if (isDirectRun) {
  try {
    await main()
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
