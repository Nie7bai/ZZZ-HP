/**
 * 追加攻击招式类型一次性迁移。
 *
 * 背景：#141 下线了「追加攻击规则」（followUpSkillRules）与招式小类的 countsAsFollowUp，
 * 结算只认招式自身的 `skillTypes.includes('followUp')`；但库里 0 条招式带这个类型，
 * 于是「追加攻击」限定 Buff 变成空转。本脚本把下线前那 5 条规则（按角色 + 整大类）
 * 折算成对应招式上的 `followUp`，语义与下线前一致（整类视为追加攻击）。
 *
 * 纯函数入口 `applyFollowUpSkillTypes` 不读环境；CLI 只读写显式传入的文件。
 *
 * 用法：
 *   node scripts/migrate-followup-skill-types.mjs            # 就地改写仓库快照
 *   node scripts/migrate-followup-skill-types.mjs --dry-run  # 只打印将要改动
 *   node scripts/migrate-followup-skill-types.mjs --file <路径>
 */

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_FILE = path.join(__dirname, 'data', 'zzz-hp-calculator-buffs.json')

/** 从 #141 之前的快照里恢复的增量规则（角色 + 整大类视为追加攻击） */
export const RETIRED_FOLLOW_UP_RULES = Object.freeze([
  { agentId: 'orphie&magus', categoryId: 'chain' },
  { agentId: 'orphie&magus', categoryId: 'special' },
  { agentId: 'orphie&magus', categoryId: 'ultimate' },
  { agentId: 's0anby', categoryId: 'chain' },
  { agentId: 's0anby', categoryId: 'ultimate' },
])

function matchRule(skill) {
  const types = Array.isArray(skill.skillTypes) ? skill.skillTypes : []
  return (
    RETIRED_FOLLOW_UP_RULES.find(
      (rule) => rule.agentId === skill.agentId && types.includes(rule.categoryId),
    ) ?? null
  )
}

/**
 * 给匹配规则的招式补 `followUp`；已带的跳过，保证可重复执行。
 * @returns {{ snapshot: object, changes: Array<{ id: string, name: string, agentId: string, categoryId: string }> }}
 */
export function applyFollowUpSkillTypes(snapshot) {
  const skills = Array.isArray(snapshot?.skills) ? snapshot.skills : []
  const changes = []
  const nextSkills = skills.map((skill) => {
    const rule = matchRule(skill)
    if (!rule) return skill
    const types = Array.isArray(skill.skillTypes) ? skill.skillTypes : []
    if (types.includes('followUp')) return skill
    changes.push({
      id: String(skill.id ?? ''),
      name: String(skill.name ?? ''),
      agentId: String(skill.agentId ?? ''),
      categoryId: rule.categoryId,
    })
    return { ...skill, skillTypes: [...types, 'followUp'] }
  })
  return { snapshot: { ...snapshot, skills: nextSkills }, changes }
}

function readArg(name) {
  const index = process.argv.indexOf(name)
  return index > 0 ? process.argv[index + 1] : null
}

function main() {
  const file = readArg('--file') || DEFAULT_FILE
  const dryRun = process.argv.includes('--dry-run')
  const raw = readFileSync(file, 'utf8')
  const snapshot = JSON.parse(raw)
  const { snapshot: next, changes } = applyFollowUpSkillTypes(snapshot)

  if (!changes.length) {
    console.log('无改动：所有匹配招式都已有 followUp。')
    return
  }

  for (const change of changes) {
    console.log(`+ followUp  ${change.agentId} / ${change.categoryId}  ${change.name} (${change.id})`)
  }
  console.log(`共 ${changes.length} 条招式`)

  if (dryRun) {
    console.log('dry-run：未写入文件。')
    return
  }

  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  console.log(`已写回 ${file}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main()
}
